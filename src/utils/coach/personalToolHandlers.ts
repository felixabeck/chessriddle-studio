import { createEmptyCard, Rating } from "ts-fsrs";
import type {
    FileWorkspaceHandle,
    LibraryFolder,
    PersonalOverviewInput,
    PersonalRepertoireLink,
    PersonalToolCall,
    PersonalToolOutcome,
    RepertoireFileInput,
    WorkspaceEntry,
} from "@/bindings";
import { exactPlayer } from "@/components/databases/opponentLookup";
import { getCardStatus, getStats, inScopeCards } from "@/components/files/opening";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { coachLookupAtom, fileWorkspaceAtom, opponentLinksAtom, tabsAtom } from "@/state/atoms";
import { coachToolHostAtom } from "@/state/coachToolHost";
import { createFile } from "@/utils/files";
import { reconcileWorkspaceListing } from "@/utils/workspaceListing";
import { openingBooks } from "@/utils/coach/openingBooksTool";
import { ownGames } from "@/utils/coach/ownGamesTool";
import { openInStudio, studioSettings } from "@/utils/coach/studioTools";
import { trainOneMove } from "@/utils/coach/trainOneMoveTool";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Atoms } from "@/state/aiTurnController";
import { isLookupOn, lookupSourceOf } from "@/state/coachLookup";
import {
    loadPracticeReviews,
    PRACTICE_LOG_PAGE_SIZE,
    readPracticeDeckPositions,
    readPracticeEpoch,
    fileDeckKey,
} from "@/state/practiceStorage";
import {
    type IndexedRepertoireChapter,
    type IndexedRepertoireFile,
    type RepertoireSnapshot,
    onOwnMistakeLine,
    onPausedLine,
    repertoireContextWith,
    indexedChapterColor,
    indexedRepertoireColor,
    repertoireUnreadable,
    repertoireFilesNamed,
} from "@/state/repertoireIndex";
import { currentRepertoireDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { settledRepertoire } from "@/state/settledRepertoire";
import { trainablePositions, withSchedules } from "@/components/panels/practice/fileDeckSources";
import { filePauseState, type FilePauseState } from "@/utils/trainingPause";
import { localTodayCalendarDate } from "@/utils/coach/week";
import {
    clean,
    error,
    fittingLinks,
    MAX_TOOL_ANSWER_BYTES,
    ok,
} from "@/utils/coach/personalToolAnswer";
import { type OverviewFile, type OverviewSection, overviewText } from "@/utils/coach/overviewText";
import {
    chapterLabel,
    lineText,
    movesToNode,
    titleText,
    repertoireMark,
    type RepertoirePlace,
    repertoirePlaceOf,
} from "@/utils/coach/repertoireLinks";
import { confirmRepertoireMoves } from "@/utils/coach/confirmRepertoireMoves";
import {
    checkRepertoire,
    repertoireCheckResults,
    repertoireMoveLosses,
} from "@/utils/coach/repertoireCheckTools";
import { answerReviewTool } from "@/utils/coach/reviewRequestTools";
import { isCancelledError } from "@/utils/coach/sourceListing";
import { getDatabases } from "@/utils/db";
import { formatNumberedLine } from "@/utils/format";
import {
    DEFAULT_PREPARATION_MIN_GAMES,
    PREPARATION_MIN_GAMES_OPTIONS,
    type PreparationLine,
    type PreparationMinGames,
    type PreparationView,
    runOpponentPreparation,
} from "@/utils/opponentPreparation";
import { linkedOnlineSource } from "@/utils/opponentSource";
import type { Position } from "@/utils/practicePosition";
import { isInPracticeScope, isUserToMove } from "@/utils/practiceScope";
import { dueFrom } from "@/utils/trainingDay";
import { getBoardState } from "@/utils/treeReducer";

/** Most bytes of the overview; must match `MAX_OVERVIEW_BYTES` in `personal_overview.rs`. */
export const MAX_OVERVIEW_BYTES = 6 * 1024;
/** The renderer answers `tooSlow` itself before native code stops waiting (25 s). */
export const TOOL_DEADLINE_MS = 20_000;
/** Plies of a chapter's main line in the overview. */
const OVERVIEW_LINE_PLIES = 12;
/** Repertoire games `repertoire_lookup` reads again. */
const LOOKUP_GAMES = 6;
/** Room `repertoire_lookup` keeps beside the repertoire text for its practice lines. */
const LOOKUP_PRACTICE_BYTES = 4 * 1024;
/** Newest reviews read per deck for `practice_results`. */
const MAX_REVIEWS_PER_DECK = 500;
/** Lines, gaps and wrong positions an answer names at most. */
const MAX_LISTED = 12;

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
    /**
     * In-scope cards by position (`getBoardState`), for their schedule only: a card taken from the
     * index has the board state for its FEN and no answer.
     */
    cards: Map<string, Position>;
    /** With `documents`: whether its chapters' training is paused, as automatic training reads it. */
    pause?: FilePauseState;
};

/**
 * The positions `chapters` of the file ask as practice cards, as `practiceCardNodes` places them:
 * the player to move under the chapter's colour, inside its Start (A11), with a reply that is no
 * marked mistake, outside the lines whose training is paused. Paused chapters ask theirs too; an unusable one asks none. `continued` are the
 * same positions whatever their replies: an index read in part may lack the reply that counts.
 */
function askedPositions(
    chapters: readonly IndexedRepertoireChapter[],
    file: Pick<IndexedRepertoireFile, "chapters">,
): { asked: Set<string>; continued: Set<string> } {
    const asked = new Set<string>();
    const continued = new Set<string>();
    for (const chapter of chapters) {
        if (chapter.usable === false) continue;
        const { nodes } = chapter;
        const color = indexedChapterColor(chapter, file);
        const start = chapter.headers.start ?? [];
        const mistakeLine = onOwnMistakeLine(nodes, color);
        const paused = onPausedLine(nodes);
        const trained = nodes.map((_, index) => !mistakeLine[index] && !paused[index]);
        const continues = nodes.map(
            (node, index) =>
                node.hasContinuation &&
                trained[index] &&
                isUserToMove(node.halfMoves, color) &&
                isInPracticeScope(node.path, start),
        );
        for (const [index, { boardState, parent }] of nodes.entries()) {
            if (continues[index]) continued.add(boardState);
            if (continues[parent] && trained[index]) asked.add(nodes[parent].boardState);
        }
    }
    return { asked, continued };
}

/**
 * The cards the file's indexed chapters ask (only those of `chapters`, when given) with the
 * schedules of the stored deck: the deck follows the file only while its Practice panel is shown.
 * An index read in part cannot tell that a card is gone, so the deck's cards then stay: all of them
 * for the whole file, for `chapters` those at a position these continue.
 */
function indexedCards(
    file: IndexedRepertoireFile,
    deck: readonly Position[],
    chapters?: readonly IndexedRepertoireChapter[],
): Position[] {
    const { asked, continued } = askedPositions(chapters ?? file.chapters, file);
    const cards = withSchedules(
        Array.from(asked, (boardState) => ({
            fen: boardState,
            answer: "",
            card: createEmptyCard(),
        })),
        deck,
    );
    if (!file.partial) return cards;
    const kept = deck.filter(({ fen }) => {
        const boardState = getBoardState(fen);
        return !asked.has(boardState) && (!chapters || continued.has(boardState));
    });
    return [...cards, ...kept];
}

/**
 * The practice of one repertoire file: the cards the file asks now, with the schedules of its deck,
 * read once through its deck step (A8). With `chapters` (a colour split, a lookup) only those
 * chapters' own cards count. With `documents` (the overview) the cards are what automatic training
 * offers (`trainablePositions`), without paused chapters. Look-ups and results tell paused cards
 * too and read no document: their cards come from the index (`indexedCards`).
 */
async function readFilePractice(
    file: IndexedRepertoireFile,
    chapters?: readonly IndexedRepertoireChapter[],
    reads?: Map<string, Promise<Position[] | null>>,
    documents?: Map<string, Promise<RepertoireDocument | null>>,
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
    if (documents) {
        let document = documents.get(file.workspaceKey);
        if (!document) {
            document = currentRepertoireDocument(file.file.handle).catch(() => null);
            documents.set(file.workspaceKey, document);
        }
        const loaded = await document;
        practice.pause = filePauseState(loaded);
        positions = trainablePositions(loaded, positions);
        if (chapters) {
            const { asked } = askedPositions(chapters, file);
            positions = positions.filter((position) => asked.has(getBoardState(position.fen)));
        }
    } else {
        positions = indexedCards(file, positions, chapters);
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
    const status = getCardStatus(card.card);
    if (status === "unseen") return "never practised";
    return `${status === "due" ? "due" : `due ${localTodayCalendarDate(dueFrom(card.card))}`}, ${card.card.reps} reviews, ${card.card.lapses} lapses`;
}

/**
 * The overview the Coach knows without a look-up (step 18, C): per colour each repertoire file
 * with its chapters' main lines (or its named positions), its number of positions and its
 * practice state, within [`MAX_OVERVIEW_BYTES`]; `cut` when it had to be shortened to fit.
 */
export async function buildCoachOverview(
    workspace: FileWorkspaceHandle | null,
): Promise<PersonalOverviewInput> {
    if (workspace === null) return { kind: "none" };
    let snapshot: RepertoireSnapshot | null;
    try {
        snapshot = await settledRepertoire(workspace);
    } catch {
        return { kind: "unavailable", reason: "repertoire" };
    }
    if (repertoireUnreadable(snapshot)) return { kind: "unavailable", reason: "repertoire" };
    if (!snapshot || snapshot.files.length === 0) return { kind: "none" };
    const sections: OverviewSection[] = [];
    // Each file's deck and document are read once, then counted per colour.
    const reads = new Map<string, Promise<Position[] | null>>();
    const documents = new Map<string, Promise<RepertoireDocument | null>>();
    for (const color of ["white", "black"] as const) {
        const files = snapshot.files.filter((file) =>
            file.chapters.some((chapter) => indexedChapterColor(chapter, file) === color),
        );
        if (files.length === 0) continue;
        const entries: OverviewFile[] = [];
        for (const file of files) {
            const chapters = file.chapters.filter(
                (chapter) => indexedChapterColor(chapter, file) === color,
            );
            // Games of one repertoire share their openings: a position counts once (O12).
            const positions = new Set(
                chapters.flatMap((chapter) => chapter.nodes.map((node) => node.boardState)),
            ).size;
            // A file the index read in part is counted whole and never called paused: its paused
            // chapters could be named wrongly.
            const practice = await readFilePractice(
                file,
                chapters,
                reads,
                file.partial ? undefined : documents,
            );
            const pause = practice.pause;
            const pausedNames =
                pause === "partly"
                    ? chapters.filter((chapter) => chapter.trainingPaused).map(chapterLabel)
                    : [];
            // A wholly paused file trains nothing automatically; its kept progress is not "not
            // practised".
            const practiceState =
                pause === "all"
                    ? "training paused: left out of Train openings and preparations"
                    : practiceText(practice);
            const fileLine = `- "${clean(file.label)}" ${repertoireMark(file.workspaceKey)}: ${chapters.length} chapter(s), ${positions} positions${file.partial ? " (read in part)" : ""}; ${practiceState}`;
            const chapterLines: string[] = [];
            const withPaused = (paused: string) =>
                pausedNames.length > 0 ? `${fileLine}; training paused for ${paused}` : fileLine;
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
                        chapterLines.push(
                            `  · ${clean(node.name ?? "")}: ${lineText(chapter, index)}`,
                        );
                    }
                } else {
                    const end = mainLineEnd(chapter, OVERVIEW_LINE_PLIES);
                    const states = end >= 0 ? statesToNode(chapter, end) : [];
                    if (states.length > 0 && states.every((state) => reached.has(state))) continue;
                    for (const state of states) reached.add(state);
                    chapterLines.push(
                        `  · ${clean(chapterLabel(chapter))} ${repertoireMark(file.workspaceKey, chapter)}: ${end >= 0 ? lineText(chapter, end) : ""}`,
                    );
                }
            }
            entries.push({
                line: withPaused(pausedNames.map((name) => `"${clean(name)}"`).join(", ")),
                shortLine: withPaused(`${pausedNames.length} of these chapter(s)`),
                chapterLines,
            });
        }
        sections.push({
            heading: `${color === "white" ? "White" : "Black"} repertoire:`,
            files: entries,
        });
    }
    // Repertoire files without a chapter: nothing to tell, as without files.
    if (sections.length === 0) return { kind: "none" };
    return {
        kind: "text",
        ...overviewText(sections, MAX_OVERVIEW_BYTES),
        partial: snapshot.partial,
    };
}

/** The most repertoire files a turn names, as native code bounds them. */
const MAX_REPERTOIRE_FILES = 64;

/**
 * The player's repertoire files as a turn names them (d-20261220-20): none when the Library has no
 * folder or its repertoire cannot be read.
 */
export async function coachRepertoireFiles(
    workspace: FileWorkspaceHandle | null,
): Promise<RepertoireFileInput[]> {
    if (workspace === null) return [];
    const snapshot = await settledRepertoire(workspace).catch((cause: unknown) => {
        warnSafely(`personal Coach: the repertoire failed: ${normalizeError(cause).message}`);
        return null;
    });
    if (!snapshot || repertoireUnreadable(snapshot)) {
        warnSafely("personal Coach: the repertoire files could not be read for the turn");
        return [];
    }
    return snapshot.files.slice(0, MAX_REPERTOIRE_FILES).map((file) => ({
        handle: file.file.handle,
        name: file.label,
        color: indexedRepertoireColor(file),
        chapters: file.file.numGames,
    }));
}

/**
 * Creates the repertoire file native code built, in the Library's root, through the same path as
 * creating one by hand; the Library's listing is refreshed. A taken name creates nothing.
 */
async function createRepertoire(
    atoms: Pick<Atoms, "get">,
    workspace: FileWorkspaceHandle | null,
    request: Extract<PersonalToolCall, { kind: "createRepertoire" }>,
): Promise<PersonalToolOutcome> {
    const listingCache = atoms.get(coachToolHostAtom)?.listingCache;
    if (!workspace || !listingCache) return error("unavailable");
    const created = await createFile({
        filename: request.name,
        filetype: "repertoire",
        content: { kind: "text", pgn: request.pgn },
        workspace,
        parent: workspace,
        listingCache,
    });
    if (created.isErr) {
        const failure = normalizeError(created.error);
        if (failure.nameTaken === true) return error("nameTaken");
        // A refused name made nothing; any other failure may have left the file, such as one
        // whose clean-up failed, so the Coach looks before trying again.
        return failure.backendCategory === "invalid-input"
            ? error("unavailable")
            : error("unconfirmed");
    }
    // The Library shows the new file, as after making one by hand; the file is made either way.
    await reconcileWorkspaceListing(workspace, listingCache).catch((cause: unknown) =>
        warnSafely(
            `personal Coach: the Library's listing was not refreshed: ${normalizeError(cause).message}`,
        ),
    );
    return ok(created.value.name);
}

/** A repertoire file of the Library by its handle, as the turn named it. */
async function repertoireFileOf(
    workspace: FileWorkspaceHandle | null,
    handle: FileWorkspaceHandle,
): Promise<IndexedRepertoireFile | null> {
    if (workspace === null) return null;
    const key = fileWorkspaceKey(handle);
    const snapshot = await settledRepertoire(workspace);
    // An unreadable repertoire is not a missing file: the answer is then `unavailable`.
    if (!snapshot || repertoireUnreadable(snapshot))
        throw new Error("the repertoire could not be read");
    return snapshot.files.find((file) => fileWorkspaceKey(file.file.handle) === key) ?? null;
}

/** The answer when the repertoire has nothing to read: unreadable, or no files at all. */
function noRepertoire(snapshot: RepertoireSnapshot | null): PersonalToolOutcome {
    return repertoireUnreadable(snapshot) ? error("unavailable") : error("noRepertoire");
}

async function repertoireLookup(
    workspace: FileWorkspaceHandle | null,
    request: Extract<PersonalToolCall, { kind: "repertoireLookup" }>,
): Promise<PersonalToolOutcome> {
    if (!workspace) return error("noRepertoire");
    const snapshot = await settledRepertoire(workspace);
    if (repertoireUnreadable(snapshot) || !snapshot || snapshot.files.length === 0) {
        return noRepertoire(snapshot);
    }
    const color = request.color ?? undefined;
    const context = await repertoireContextWith(request.fen, {
        maxGames: LOOKUP_GAMES,
        budget: MAX_TOOL_ANSWER_BYTES - LOOKUP_PRACTICE_BYTES,
        color,
        lineEnds: true,
    });
    if (!context.text) {
        return ok(
            context.partial
                ? "The position was not found in the part of the repertoire that could be read."
                : "No line of the player's repertoire files reaches this position. That alone does not mean the player is unprepared: the notes or arrows at the position before may cover the last move. Look that position up before you call a move unprepared.",
        );
    }
    // The practice state of the position in each file and colour where it occurs.
    const position = getBoardState(request.fen);
    const states: string[] = [];
    for (const file of snapshot.files) {
        const chapters = file.chapters.filter(
            (chapter) =>
                (color === undefined || indexedChapterColor(chapter, file) === color) &&
                chapter.nodes.some((node) => node.boardState === position),
        );
        if (chapters.length === 0) continue;
        const practice = await readFilePractice(file, chapters);
        const card = practice.cards.get(position);
        states.push(
            `"${clean(file.label)}": ${card ? `this position is a practice card (${cardText(card)})` : "this position is no practice card"}; ${practiceText(practice)}`,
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

/** What a link of an answer needs to name, preview and find `place` again later. */
function linkOf({ file, chapter }: RepertoirePlace): PersonalRepertoireLink {
    const link = { fileKey: file.workspaceKey, fileName: file.label };
    if (!chapter) return { ...link, chapter: null };
    const { indexed, nodeIndex } = chapter;
    const { boardState, halfMoves, path } = indexed.nodes[nodeIndex];
    return {
        ...link,
        chapter: {
            number: indexed.chapter + 1,
            title: chapterLabel(indexed),
            line: movesToNode(indexed.nodes, nodeIndex).moves,
            path: [...path],
            halfMoves,
            fen: `${boardState} 0 ${Math.floor(halfMoves / 2) + 1}`,
            orientation: indexedChapterColor(indexed, file),
        },
    };
}

/**
 * The repertoire places the codes of a finished answer name, as the repertoire is now. A code that
 * names nothing is left out, and so are the last links of an answer over the native bound.
 */
async function repertoireLinks(
    workspace: FileWorkspaceHandle | null,
    codes: readonly string[],
): Promise<PersonalToolOutcome> {
    if (!workspace) return error("noRepertoire");
    const snapshot = await settledRepertoire(workspace);
    if (!snapshot || repertoireUnreadable(snapshot)) return error("unavailable");
    const links = codes.flatMap((code) => {
        const place = repertoirePlaceOf(snapshot.files, code);
        return place ? [{ code, link: linkOf(place) }] : [];
    });
    return { kind: "repertoireLinks", links: fittingLinks("repertoire", links) };
}

/** The largest minimum the Preparation tab offers that does not exceed `requested`. */
function preparationMinGames(requested: number | null | undefined): PreparationMinGames {
    if (requested == null) return DEFAULT_PREPARATION_MIN_GAMES;
    const fitting = PREPARATION_MIN_GAMES_OPTIONS.filter((option) => option <= requested);
    return fitting.at(-1) ?? PREPARATION_MIN_GAMES_OPTIONS[0];
}

function chanceText(chance: number): string {
    const percent = Math.round(chance * 100);
    return percent < 1 ? "below 1 %" : `${percent} %`;
}

function preparationLineText(
    line: PreparationLine,
    cards: ReadonlyMap<string, FilePractice["cards"]>,
): string {
    // The practice card at the line's last position, when the player practises it.
    const card = cards.get(line.workspaceKey)?.get(line.boardState);
    const title = clean(titleText(line.chapterTitle, line.chapter));
    return `- "${clean(line.label)}", ${title}: ${formatNumberedLine(line.moves, line.startHalfMoves)} — chance ${chanceText(line.chance)}, ${line.games} games, last ${line.lastPlayed ?? "unknown"}${card ? `; practice card: ${cardText(card)}` : ""}`;
}

/** Behind the heading of a list, how many of its entries are shown when it is cut. */
function cutText(total: number): string {
    return total > MAX_LISTED ? `, only the first ${MAX_LISTED} of ${total}` : "";
}

function preparationText(
    view: PreparationView,
    cards: ReadonlyMap<string, FilePractice["cards"]>,
): string[] {
    const lines = view.lines.slice(0, MAX_LISTED);
    const gaps = view.gaps.slice(0, MAX_LISTED);
    return [
        `The opponent's games from the starting position: ${view.total}.`,
        `The player's repertoire lines, most likely first${cutText(view.lines.length)} (the chance assumes the player plays the repertoire; newer games count more):`,
        ...(lines.length > 0
            ? lines.map((line) => preparationLineText(line, cards))
            : ["- none reached"]),
        `Gaps, most likely first${cutText(view.gaps.length)} (the opponent's moves the repertoire has no line for or, where it says so, no reply to; notes or arrows at the position before, or after a move without a reply, may still cover one):`,
        ...(gaps.length > 0
            ? gaps.map(
                  (gap) =>
                      `- "${clean(gap.label)}" after ${formatNumberedLine(gap.moves, gap.startHalfMoves) || "the start"}: ${gap.move}${gap.kind === "noReply" ? " (in the repertoire, but without a reply)" : ""} — chance ${chanceText(gap.chance)}, ${gap.games} games, last ${gap.lastPlayed ?? "unknown"}`,
              )
            : ["- none"]),
    ];
}

async function opponentPreparation(
    atoms: Pick<Atoms, "get">,
    workspace: FileWorkspaceHandle | null,
    request: Extract<PersonalToolCall, { kind: "opponentPreparation" }>,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    if (!workspace) return error("noRepertoire");
    const player = await exactPlayer(request.database, request.player);
    if (player === null) return error("notFound");
    const { source: online, failed: onlineUnread } = await linkedOnlineSource({
        links: atoms.get(opponentLinksAtom),
        playerName: request.player,
        database: request.database,
        listing: () => getDatabases({ signal }),
        signal,
        // The Coach reads only the databases it was given.
        allowed: (database) => isLookupOn(atoms.get(coachLookupAtom), lookupSourceOf(database)),
    });
    const result = await runOpponentPreparation({
        workspace,
        otb: { file: request.database, playerId: player.id },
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
            return error(result.reason === "paused" ? "repertoirePaused" : "noRepertoire");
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
    const snapshot = await settledRepertoire(workspace);
    if (repertoireUnreadable(snapshot) || !snapshot || snapshot.files.length === 0) {
        return noRepertoire(snapshot);
    }
    const files = request.file
        ? repertoireFilesNamed(snapshot.files, request.file)
        : snapshot.files;
    if (files.length === 0) return error("notFound");
    if (request.file && files.length > 1) {
        const labels = files.map((file) => `"${clean(file.label)}"`).join(", ");
        return ok(
            `Several repertoire files are called "${clean(request.file)}": ${labels}. Ask again with one of these names.`,
        );
    }
    const since = Date.now() - request.days * 24 * 60 * 60 * 1000;
    const out: string[] = [`Practice over the last ${request.days} days:`];
    for (const file of files) {
        if (file.chapters.length === 0) {
            out.push(`- "${clean(file.label)}": could not be read`);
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
            `- "${clean(file.label)}": ${practiceText(practice)}; ${reviews} reviews${reviews > 0 ? `, ${Math.round((100 * right) / reviews)}% answered right` : ""}${cut ? ` (the newest ${MAX_REVIEWS_PER_DECK} reviews of the file)` : ""}${failed ? "; the file's reviews could not be read" : ""}`,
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
        if (wrong.size > worst.length) {
            out.push(`  · ${wrong.size - worst.length} more position(s) answered wrong`);
        }
    }
    return ok(out.join("\n"));
}

/** The folders of the player's PGN files by their names on disk, for `rename_folder`. */
async function libraryFolders(workspace: FileWorkspaceHandle | null): Promise<PersonalToolOutcome> {
    if (workspace === null) return error("unavailable");
    const { entries } = await tauri.listFileWorkspace(workspace);
    const below = (children: readonly WorkspaceEntry[], parent: string): LibraryFolder[] =>
        children.flatMap((entry) => {
            if (entry.kind !== "directory") return [];
            const path = `${parent}${entry.name}`;
            return [{ folder: entry.handle, path }, ...below(entry.children, `${path}/`)];
        });
    return { kind: "libraryFolders", workspace, folders: below(entries, "") };
}

/**
 * Answers one renderer-served tool call of the Coach (step 18, G) within [`TOOL_DEADLINE_MS`]:
 * a handler still running then is aborted and the answer is `tooSlow`. `signal` aborts it at once
 * (the turn ended or native code cancelled the call).
 */
export async function answerPersonalTool(
    atoms: Atoms,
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
                case "repertoireLinks":
                    return await repertoireLinks(workspace, request.codes);
                case "opponentPreparation":
                    return await opponentPreparation(atoms, workspace, request, controller.signal);
                case "practiceResults":
                    return await practiceResults(workspace, request, controller.signal);
                case "openingBooks":
                    return await openingBooks(atoms, request, controller.signal);
                case "unreviewedGames":
                case "requestReviews":
                    return await answerReviewTool(atoms, request, controller.signal);
                case "createRepertoire":
                    return await createRepertoire(atoms, workspace, request);
                case "trainOneMove":
                    return await trainOneMove(
                        atoms,
                        request.file,
                        request.request,
                        controller.signal,
                    );
                case "openInStudio":
                    return await openInStudio(atoms, request.target, controller.signal, (handle) =>
                        repertoireFileOf(workspace, handle),
                    );
                case "studioSettings":
                    return await studioSettings(atoms, request.request, controller.signal);
                case "studioHelp": {
                    // Only a question about Studio needs the topics and the settings' texts.
                    const { studioHelp } = await import("@/utils/coach/studioHelp");
                    return await studioHelp(atoms, request);
                }
                case "studioLinks": {
                    const { studioLinks } = await import("@/utils/coach/studioHelp");
                    return studioLinks(atoms, request.targets);
                }
                case "ownGames":
                    return await ownGames(atoms, request.request, controller.signal);
                case "checkRepertoire":
                    return await checkRepertoire(atoms, workspace, request, controller.signal);
                case "repertoireCheckResults":
                    return await repertoireCheckResults(
                        atoms,
                        workspace,
                        request.query,
                        controller.signal,
                    );
                case "repertoireMoveLosses":
                    return await repertoireMoveLosses(request);
                case "libraryFolders":
                    return await libraryFolders(workspace);
                case "busyGames": {
                    // Loaded with the turn already, which reads the board's stored game with it.
                    const { busyGames } = await import("@/state/coachGameTabs");
                    const games = busyGames(atoms.get(tabsAtom));
                    return games ? { kind: "busyGames", games } : error("unavailable");
                }
                case "confirmRepertoireMoves":
                    return await confirmRepertoireMoves(atoms, request, controller.signal);
            }
        } catch (cause) {
            // A handler stopped by the deadline or the turn: no failure to report.
            if (controller.signal.aborted || isCancelledError(cause)) return error("tooSlow");
            const failure = normalizeError(cause);
            if (failure.backendCategory === "not-indexed") return error("notIndexed");
            warnSafely(`personal Coach: ${request.kind} failed: ${failure.message}`);
            return error("unavailable");
        }
    })();
    try {
        return await Promise.race([run, deadline]);
    } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
    }
}
