import { Rating } from "ts-fsrs";
import type {
    DatabaseHandle,
    FileWorkspaceHandle,
    PersonalOverviewInput,
    PersonalToolCall,
    PersonalToolOutcome,
} from "@/bindings";
import { getCardStatus, getStats, inScopeCards } from "@/components/files/opening";
import { normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { coachLookupAtom, fileWorkspaceAtom, opponentLinksAtom } from "@/state/atoms";
import type { Atoms } from "@/state/aiTurnController";
import { isLookupOn, lookupSourceOf } from "@/state/coachLookup";
import { sanitizePageContextText } from "@/state/pageContext";
import { normalizeOpponentName } from "@/state/opponentLinks";
import {
    loadPracticeReviews,
    PRACTICE_LOG_PAGE_SIZE,
    readPracticeDeckPositions,
    readPracticeEpoch,
    fileDeckKey,
} from "@/state/practiceStorage";
import {
    chapterLabel,
    type IndexedRepertoireChapter,
    type IndexedRepertoireFile,
    readRepertoireIndex,
    refreshRepertoireIndex,
    type RepertoireSnapshot,
    repertoireContextWith,
    indexedRepertoireColor,
} from "@/state/repertoireIndex";
import { localTodayCalendarDate } from "@/utils/coach/week";
import { databaseHandleKey, getDatabases } from "@/utils/db";
import { formatNumberedMove, numberMoves } from "@/utils/format";
import {
    chapterOrientation,
    DEFAULT_PREPARATION_MIN_GAMES,
    movesToNode,
    PREPARATION_MIN_GAMES_OPTIONS,
    type PreparationLine,
    type PreparationMinGames,
    type PreparationView,
    runOpponentPreparation,
} from "@/utils/opponentPreparation";
import type { Position } from "@/utils/practicePosition";
import { isInPracticeScope, isUserToMove } from "@/utils/practiceScope";
import { getBoardState } from "@/utils/treeReducer";

/** Most bytes of an answer; must match `MAX_TOOL_ANSWER_BYTES` in `personal_bridge.rs`. */
export const MAX_TOOL_ANSWER_BYTES = 24 * 1024;
/** Most bytes of the overview; must match `MAX_OVERVIEW_BYTES` in `personal_overview.rs`. */
export const MAX_OVERVIEW_BYTES = 4 * 1024;
/** The renderer answers `tooSlow` itself before native code stops waiting (25 s). */
export const TOOL_DEADLINE_MS = 20_000;
/** Plies of a chapter's main line in the overview. */
const OVERVIEW_LINE_PLIES = 12;
/** Repertoire games `repertoire_lookup` reads again. */
const LOOKUP_GAMES = 6;
/** Room `repertoire_lookup` keeps beside the repertoire text for its practice lines. */
const LOOKUP_PRACTICE_BYTES = 4 * 1024;
/** Room an answer keeps for the line saying it was cut. */
const CUT_NOTE_BYTES = 64;
/** Newest reviews read per deck for `practice_results`. */
const MAX_REVIEWS_PER_DECK = 500;
/** Lines, gaps and wrong positions an answer names at most. */
const MAX_LISTED = 12;

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;

/**
 * A name from the player's files as one line of text: control characters (which native code
 * refuses in the overview) become spaces, line ends included.
 */
function clean(text: string): string {
    return sanitizePageContextText(text).replace(/\n/g, " ").trim();
}

/** Lines joined until `budget` bytes; `cut` when a line did not fit. */
function within(lines: readonly string[], budget: number): { text: string; cut: boolean } {
    const kept: string[] = [];
    let used = 0;
    for (const line of lines) {
        const size = bytes(line) + 1;
        if (used + size > budget) return { text: kept.join("\n"), cut: true };
        kept.push(line);
        used += size;
    }
    return { text: kept.join("\n"), cut: false };
}

/** SAN moves numbered from the ply after `startHalfMoves`, as a reader writes them. */
export function numberedLine(moves: readonly string[], startHalfMoves: number): string {
    return numberMoves(moves, startHalfMoves)
        .map((move) => formatNumberedMove(move))
        .join(" ");
}

function lineText(chapter: IndexedRepertoireChapter, nodeIndex: number): string {
    const { moves, startHalfMoves } = movesToNode(chapter.nodes, nodeIndex);
    return numberedLine(moves, startHalfMoves);
}

/** A chapter's colour: its own, else its file's (O2). */
function colorOf(chapter: IndexedRepertoireChapter, file: Pick<IndexedRepertoireFile, "chapters">) {
    return chapterOrientation(chapter.headers.orientation, indexedRepertoireColor(file));
}

/** The node index where the chapter's main line (first children only) ends within `plies`. */
function mainLineEnd(chapter: IndexedRepertoireChapter, plies: number): number {
    let last = -1;
    chapter.nodes.forEach((node, index) => {
        if (node.path.every((step) => step === 0) && node.path.length <= plies) last = index;
    });
    return last;
}

/** The board states of the moves from the chapter's start to node `nodeIndex`. */
function statesToNode(chapter: IndexedRepertoireChapter, nodeIndex: number): string[] {
    const states: string[] = [];
    for (let index = nodeIndex; index >= 0 && chapter.nodes[index].parent >= 0; ) {
        states.push(chapter.nodes[index].boardState);
        index = chapter.nodes[index].parent;
    }
    return states.reverse();
}

type FilePractice = {
    due: number;
    /** Cards practised at least once, the due ones included. */
    practisedOnce: number;
    never: number;
    total: number;
    /** The file's deck could not be read (its step failed). */
    unreadable: boolean;
    /** In-scope cards by position (`getBoardState`). */
    cards: Map<string, Position>;
};

/**
 * A chapter's own practice cards: user to move under the chapter's colour, a continuation, inside
 * its Start (A11). A subset of chapters counts these, not every position those chapters hold.
 */
function chapterCardStates(
    chapter: IndexedRepertoireChapter,
    file: Pick<IndexedRepertoireFile, "chapters">,
): Set<string> {
    const color = colorOf(chapter, file);
    const start = chapter.headers.start ?? [];
    const states = new Set<string>();
    for (const node of chapter.nodes) {
        if (
            isUserToMove(node.halfMoves, color) &&
            node.hasContinuation &&
            isInPracticeScope(node.path, start)
        ) {
            states.add(node.boardState);
        }
    }
    return states;
}

/**
 * The practice of one repertoire file from its file deck, read once through its deck step (A8).
 * With `chapters` (a colour split, a lookup) only those chapters' own cards count.
 */
async function readFilePractice(
    file: IndexedRepertoireFile,
    chapters?: readonly IndexedRepertoireChapter[],
    reads?: Map<string, Promise<Position[] | null>>,
): Promise<FilePractice> {
    const practice: FilePractice = {
        due: 0,
        practisedOnce: 0,
        never: 0,
        total: 0,
        unreadable: false,
        cards: new Map(),
    };
    // A caller that splits one file by colour reads its deck once (`reads`).
    let read = reads?.get(file.workspaceKey);
    if (!read) {
        read = readPracticeDeckPositions(fileDeckKey(file.workspaceKey)).catch(() => null);
        reads?.set(file.workspaceKey, read);
    }
    let positions = await read;
    if (positions === null) {
        practice.unreadable = true;
        return practice;
    }
    if (chapters) {
        const states = new Set(
            chapters.flatMap((chapter) => [...chapterCardStates(chapter, file)]),
        );
        positions = positions.filter((position) => states.has(getBoardState(position.fen)));
    }
    const stats = getStats(positions);
    practice.due = stats.due;
    practice.practisedOnce = stats.learned;
    practice.never = stats.unseen;
    practice.total = stats.total;
    for (const card of inScopeCards(positions)) {
        practice.cards.set(getBoardState(card.fen), card);
    }
    return practice;
}

function practiceText(practice: FilePractice): string {
    if (practice.unreadable) return "the file's practice could not be read";
    if (practice.total === 0) return "not practised";
    return `practice: ${practice.due} due, ${practice.practisedOnce} practised at least once, ${practice.never} never practised`;
}

/** The state of one practice card, as the Coach reads it; the due day is the player's local day. */
function cardText(card: Position): string {
    if (getCardStatus(card.card) === "unseen") return "never practised";
    const due = new Date(card.card.due);
    return `${due <= new Date() ? "due" : `due ${localTodayCalendarDate(due)}`}, ${card.card.reps} reviews, ${card.card.lapses} lapses`;
}

/** The repertoire index for the window's workspace, brought up to date. */
async function repertoireSnapshot(workspace: FileWorkspaceHandle | null) {
    if (!workspace) return null;
    await refreshRepertoireIndex(workspace);
    return readRepertoireIndex(workspace);
}

/** Whether the snapshot holds no readable chapter although files may exist. */
function unreadable(snapshot: RepertoireSnapshot | null): boolean {
    return (
        snapshot === null ||
        snapshot.partialReason === "listing-failed" ||
        (snapshot.partial && snapshot.files.every((file) => file.chapters.length === 0))
    );
}

/**
 * The overview the Coach knows without a look-up (step 18, C): per colour each repertoire file
 * with its chapters' main lines (or its named positions), its number of positions and its
 * practice state, within [`MAX_OVERVIEW_BYTES`].
 */
export async function buildCoachOverview(
    workspace: FileWorkspaceHandle | null,
): Promise<PersonalOverviewInput> {
    if (workspace === null) return { kind: "none" };
    let snapshot: RepertoireSnapshot | null;
    try {
        snapshot = await repertoireSnapshot(workspace);
    } catch {
        return { kind: "unavailable", reason: "repertoire" };
    }
    if (unreadable(snapshot)) return { kind: "unavailable", reason: "repertoire" };
    if (!snapshot || snapshot.files.length === 0) return { kind: "none" };
    const lines: string[] = [];
    // Each file's deck is read once, then counted per colour.
    const reads = new Map<string, Promise<Position[] | null>>();
    for (const color of ["white", "black"] as const) {
        const files = snapshot.files.filter((file) =>
            file.chapters.some((chapter) => colorOf(chapter, file) === color),
        );
        if (files.length === 0) continue;
        lines.push(`${color === "white" ? "White" : "Black"} repertoire:`);
        for (const file of files) {
            const chapters = file.chapters.filter((chapter) => colorOf(chapter, file) === color);
            // Games of one repertoire share their openings: a position counts once (O12).
            const positions = new Set(
                chapters.flatMap((chapter) => chapter.nodes.map((node) => node.boardState)),
            ).size;
            const practice = await readFilePractice(file, chapters, reads);
            lines.push(
                `- "${clean(file.file.name)}": ${chapters.length} chapter(s), ${positions} positions${file.partial ? " (read in part)" : ""}; ${practiceText(practice)}`,
            );
            const namedStates = new Set<string>();
            // The board states the lines listed so far reach.
            const reached = new Set<string>();
            for (const chapter of chapters) {
                const named = chapter.nodes
                    .map((node, index) => ({ node, index }))
                    .filter(({ node }) => node.name);
                if (named.length > 0) {
                    for (const { node, index } of named) {
                        if (namedStates.has(node.boardState)) continue;
                        namedStates.add(node.boardState);
                        for (const state of statesToNode(chapter, index)) reached.add(state);
                        lines.push(`  · ${clean(node.name ?? "")}: ${lineText(chapter, index)}`);
                    }
                } else {
                    const end = mainLineEnd(chapter, OVERVIEW_LINE_PLIES);
                    const states = end >= 0 ? statesToNode(chapter, end) : [];
                    if (states.length > 0 && states.every((state) => reached.has(state))) continue;
                    for (const state of states) reached.add(state);
                    lines.push(
                        `  · ${clean(chapterLabel(chapter, chapter.chapter))}: ${end >= 0 ? lineText(chapter, end) : ""}`,
                    );
                }
            }
        }
    }
    // Repertoire files without a chapter: nothing to tell, as without files.
    if (lines.length === 0) return { kind: "none" };
    const { text, cut } = within(lines, MAX_OVERVIEW_BYTES);
    return { kind: "text", text, partial: cut || snapshot.partial };
}

function error(code: Extract<PersonalToolOutcome, { kind: "error" }>["code"]): PersonalToolOutcome {
    return { kind: "error", code };
}

function ok(text: string): PersonalToolOutcome {
    const { text: shown, cut } = within(text.split("\n"), MAX_TOOL_ANSWER_BYTES - CUT_NOTE_BYTES);
    return { kind: "ok", text: cut ? `${shown}\n(cut to fit)` : shown };
}

/** The answer when the repertoire has nothing to read: unreadable, or no files at all. */
function noRepertoire(snapshot: RepertoireSnapshot | null): PersonalToolOutcome {
    return unreadable(snapshot) ? error("unavailable") : error("noRepertoire");
}

async function repertoireLookup(
    workspace: FileWorkspaceHandle | null,
    request: Extract<PersonalToolCall, { kind: "repertoireLookup" }>,
): Promise<PersonalToolOutcome> {
    if (!workspace) return error("noRepertoire");
    const snapshot = await repertoireSnapshot(workspace);
    if (unreadable(snapshot) || !snapshot || snapshot.files.length === 0) {
        return noRepertoire(snapshot);
    }
    const color = request.color ?? undefined;
    const context = await repertoireContextWith(request.fen, {
        maxGames: LOOKUP_GAMES,
        budget: MAX_TOOL_ANSWER_BYTES - LOOKUP_PRACTICE_BYTES,
        color,
        lineEnds: true,
        chapterTitles: true,
    });
    if (!context.text) {
        return ok(
            context.partial
                ? "The position was not found in the part of the repertoire that could be read."
                : "The position is not in the player's repertoire files.",
        );
    }
    // The practice state of the position in each file and colour where it occurs.
    const position = getBoardState(request.fen);
    const states: string[] = [];
    for (const file of snapshot.files) {
        const chapters = file.chapters.filter(
            (chapter) =>
                (color === undefined || colorOf(chapter, file) === color) &&
                chapter.nodes.some((node) => node.boardState === position),
        );
        if (chapters.length === 0) continue;
        const practice = await readFilePractice(file, chapters);
        const card = practice.cards.get(position);
        states.push(
            `"${clean(file.file.name)}": ${card ? `this position is a practice card (${cardText(card)})` : "this position is no practice card"}; ${practiceText(practice)}`,
        );
    }
    return ok(
        [
            context.text,
            ...(states.length > 0 ? ["", "Practice:", ...states] : []),
            ...(context.partial ? ["", "Partial: not every repertoire game could be read."] : []),
        ].join("\n"),
    );
}

async function exactPlayer(database: DatabaseHandle, name: string): Promise<number | null> {
    const response = await tauri.getPlayers(database, {
        options: { skipCount: true, page: 1, pageSize: 1, sort: "games", direction: "desc" },
        name,
        nameMatch: "exact",
    });
    return response.data[0]?.id ?? null;
}

/** The largest minimum the Preparation tab offers that does not exceed `requested`. */
function preparationMinGames(requested: number | null | undefined): PreparationMinGames {
    if (requested == null) return DEFAULT_PREPARATION_MIN_GAMES;
    const fitting = PREPARATION_MIN_GAMES_OPTIONS.filter((option) => option <= requested);
    return fitting.at(-1) ?? PREPARATION_MIN_GAMES_OPTIONS[0];
}

function preparationLineText(
    line: PreparationLine,
    cards: ReadonlyMap<string, FilePractice["cards"]>,
): string {
    // The practice card at the line's last position, when the player practises it.
    const card = cards.get(line.workspaceKey)?.get(line.boardState);
    const title = clean(line.chapterTitle.name ?? `Chapter ${line.chapter + 1}`);
    return `- "${clean(line.file.name)}", ${title}: ${numberedLine(line.moves, line.startHalfMoves)} — ${line.games} games, last ${line.lastPlayed ?? "unknown"}${card ? `; practice card: ${cardText(card)}` : ""}`;
}

function preparationText(
    view: PreparationView,
    cards: ReadonlyMap<string, FilePractice["cards"]>,
): string[] {
    const lines = [...view.lines].sort((a, b) => b.games - a.games).slice(0, MAX_LISTED);
    const gaps = [...view.gaps].sort((a, b) => b.games - a.games).slice(0, MAX_LISTED);
    return [
        `The opponent's games from the starting position: ${view.total}.`,
        "Most likely lines of the player's repertoire:",
        ...(lines.length > 0
            ? lines.map((line) => preparationLineText(line, cards))
            : ["- none reached"]),
        "Gaps (the opponent's moves the repertoire does not cover):",
        ...(gaps.length > 0
            ? gaps.map(
                  (gap) =>
                      `- "${clean(gap.file.name)}" after ${numberedLine(gap.moves, gap.startHalfMoves) || "the start"}: ${gap.move} — ${gap.games} games, last ${gap.lastPlayed ?? "unknown"}`,
              )
            : ["- none"]),
    ];
}

type OnlineSource = { file: DatabaseHandle; playerId: number };

/**
 * The opponent's linked online database, when it is a look-up database other than the one asked
 * for: the opponent's own online database asked for directly is not counted twice. `failed` when
 * the link exists but its database could not be listed or searched for the opponent's accounts;
 * an abort is passed on.
 */
async function linkedOnlineSource(
    atoms: Pick<Atoms, "get">,
    request: Extract<PersonalToolCall, { kind: "opponentPreparation" }>,
    signal: AbortSignal,
): Promise<{ source: OnlineSource | null; failed: boolean }> {
    const link = atoms
        .get(opponentLinksAtom)
        .find(
            (item) =>
                item.database &&
                normalizeOpponentName(item.playerName) === normalizeOpponentName(request.player),
        );
    if (!link?.database) return { source: null, failed: false };
    try {
        const listing = await getDatabases({ signal });
        const database = listing.databases.find((item) => item.filename === link.database);
        if (
            !database ||
            databaseHandleKey(database.file) === databaseHandleKey(request.database) ||
            !isLookupOn(atoms.get(coachLookupAtom), lookupSourceOf(database))
        ) {
            return { source: null, failed: false };
        }
        for (const account of link.accounts) {
            const id = await exactPlayer(database.file, account.username);
            if (id !== null)
                return { source: { file: database.file, playerId: id }, failed: false };
        }
    } catch (cause) {
        if (signal.aborted) throw cause;
        // The online games are an addition: without them the database's lines still answer, and
        // the answer says they could not be searched.
        return { source: null, failed: true };
    }
    return { source: null, failed: false };
}

async function opponentPreparation(
    atoms: Pick<Atoms, "get">,
    workspace: FileWorkspaceHandle | null,
    request: Extract<PersonalToolCall, { kind: "opponentPreparation" }>,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    if (!workspace) return error("noRepertoire");
    const playerId = await exactPlayer(request.database, request.player);
    if (playerId === null) return error("notFound");
    const { source: online, failed: onlineUnread } = await linkedOnlineSource(
        atoms,
        request,
        signal,
    );
    const result = await runOpponentPreparation({
        workspace,
        otb: { file: request.database, playerId },
        online,
        opponentColor: request.opponentColor,
        period: (request.periodYears ?? null) as 1 | 3 | 5 | null,
        minGames: preparationMinGames(request.minGames),
        signal,
        readOnly: true,
    });
    if (result === null) return error("tooSlow");
    switch (result.kind) {
        case "empty-repertoire":
            return error("noRepertoire");
        case "repertoire-failed":
            return error("unavailable");
        case "search-failed":
            return error(
                normalizeError(result.error).backendCategory === "not-indexed"
                    ? "notIndexed"
                    : "unavailable",
            );
        case "ready": {
            const cards = new Map<string, FilePractice["cards"]>();
            for (const file of result.files) {
                cards.set(file.workspaceKey, (await readFilePractice(file)).cards);
            }
            const view = (online && result.views.both) || result.views.otb;
            return ok(
                [
                    `Preparation for ${clean(request.player)} with ${request.opponentColor}, ${request.periodYears ? `last ${request.periodYears} year(s)` : "all games"}${online && result.views.both ? ", over-the-board and online games" : ""}:`,
                    ...preparationText(view, cards),
                    ...(result.onlineFailed || onlineUnread
                        ? ["The online games could not be searched."]
                        : []),
                    ...(result.partial ? ["Partial: the repertoire was read in part."] : []),
                ].join("\n"),
            );
        }
    }
}

type ReviewEntry = { fen: string; rating: number; review: string };

/** The reviews of a file's deck since `since`, newest first, up to [`MAX_REVIEWS_PER_DECK`]. */
async function fileReviews(
    file: IndexedRepertoireFile,
    since: number,
): Promise<{ reviews: ReviewEntry[]; cut: boolean }> {
    const identity = fileDeckKey(file.workspaceKey);
    const { epoch } = await readPracticeEpoch(identity);
    const reviews: ReviewEntry[] = [];
    let cursor: string | null = null;
    let read = 0;
    for (;;) {
        const page = await loadPracticeReviews(identity, cursor, PRACTICE_LOG_PAGE_SIZE, epoch);
        for (const entry of page.entries) {
            const review = JSON.parse(entry.entry) as ReviewEntry;
            if (new Date(review.review).getTime() < since) return { reviews, cut: false };
            reviews.push(review);
        }
        read += page.entries.length;
        if (!page.nextCursor) return { reviews, cut: false };
        if (read >= MAX_REVIEWS_PER_DECK) return { reviews, cut: true };
        cursor = page.nextCursor;
    }
}

async function practiceResults(
    workspace: FileWorkspaceHandle | null,
    request: Extract<PersonalToolCall, { kind: "practiceResults" }>,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    if (!workspace) return error("noRepertoire");
    const snapshot = await repertoireSnapshot(workspace);
    if (unreadable(snapshot) || !snapshot || snapshot.files.length === 0) {
        return noRepertoire(snapshot);
    }
    const files = request.file
        ? snapshot.files.filter((file) => file.file.name === request.file)
        : snapshot.files;
    if (files.length === 0) return error("notFound");
    const since = Date.now() - request.days * 24 * 60 * 60 * 1000;
    const out: string[] = [`Practice over the last ${request.days} days:`];
    for (const file of files) {
        if (file.chapters.length === 0) {
            out.push(`- "${clean(file.file.name)}": could not be read`);
            continue;
        }
        const practice = await readFilePractice(file);
        let reviews = 0;
        let right = 0;
        let cut = false;
        let failed = false;
        const wrong = new Map<string, number>();
        if (signal.aborted) return error("tooSlow");
        // Without a readable file deck (its step failed) its reviews cannot be read either.
        if (practice.unreadable) {
            failed = true;
        } else {
            try {
                const read = await fileReviews(file, since);
                cut = read.cut;
                for (const review of read.reviews) {
                    reviews += 1;
                    if (review.rating === Rating.Again) {
                        const state = getBoardState(review.fen);
                        wrong.set(state, (wrong.get(state) ?? 0) + 1);
                    } else {
                        right += 1;
                    }
                }
            } catch {
                failed = true;
            }
        }
        out.push(
            `- "${clean(file.file.name)}": ${practiceText(practice)}; ${reviews} reviews${reviews > 0 ? `, ${Math.round((100 * right) / reviews)}% answered right` : ""}${cut ? ` (the newest ${MAX_REVIEWS_PER_DECK} reviews of the file)` : ""}${failed ? "; the file's reviews could not be read" : ""}`,
        );
        const worst = [...wrong.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_LISTED);
        for (const [state, count] of worst) {
            let line = "a position no longer in the file";
            for (const chapter of file.chapters) {
                const index = chapter.nodes.findIndex((node) => node.boardState === state);
                if (index >= 0) {
                    line = lineText(chapter, index);
                    break;
                }
            }
            out.push(`  · wrong ${count}×: ${line}`);
        }
    }
    return ok(out.join("\n"));
}

/**
 * Answers one renderer-served tool call of the Coach (step 18, G) within [`TOOL_DEADLINE_MS`]:
 * a handler still running then is aborted and the answer is `tooSlow`. `signal` aborts it at once
 * (the turn ended or native code cancelled the call).
 */
export async function answerPersonalTool(
    atoms: Pick<Atoms, "get">,
    request: PersonalToolCall,
    signal: AbortSignal,
    deadlineMs = TOOL_DEADLINE_MS,
): Promise<PersonalToolOutcome> {
    const controller = new AbortController();
    const stop = () => controller.abort();
    signal.addEventListener("abort", stop, { once: true });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<PersonalToolOutcome>((resolve) => {
        timer = setTimeout(() => {
            controller.abort();
            resolve(error("tooSlow"));
        }, deadlineMs);
    });
    const workspace = atoms.get(fileWorkspaceAtom);
    const run = (async (): Promise<PersonalToolOutcome> => {
        try {
            switch (request.kind) {
                case "repertoireLookup":
                    return await repertoireLookup(workspace, request);
                case "opponentPreparation":
                    return await opponentPreparation(atoms, workspace, request, controller.signal);
                case "practiceResults":
                    return await practiceResults(workspace, request, controller.signal);
            }
        } catch (cause) {
            return normalizeError(cause).backendCategory === "not-indexed"
                ? error("notIndexed")
                : error("unavailable");
        }
    })();
    try {
        return await Promise.race([run, deadline]);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
    }
}
