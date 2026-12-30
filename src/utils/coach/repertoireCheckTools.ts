import { makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import type {
    ChessDbAnswer,
    FileWorkspaceHandle,
    KeptRepertoireMove,
    PersonalToolCall,
    PersonalToolOutcome,
    RepertoireCheckGames,
    RepertoireCheckPart,
    RepertoireCheckQuery,
    RepertoireMoveLoss,
} from "@/bindings";
import { NotebookCommandError, RepertoireCheckCommandError } from "@/platform/coach";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type { Atoms } from "@/state/aiTurnController";
import {
    chessDbNoticeAcceptedAtom,
    repertoireCheckAtom,
    repertoireCheckProgressAtom,
    repertoireCheckResumeAtom,
    wantedRepertoireCheckAtom,
} from "@/state/atoms/repertoireCheck";
import {
    isStoppedPhase,
    type RepertoireCheck,
    type RepertoireCheckPhase,
    type RepertoireCheckScope,
    sameCheckScope,
} from "@/state/repertoireCheck";
import {
    type IndexedRepertoireFile,
    type RepertoireSnapshot,
    repertoireUnreadable,
} from "@/state/repertoireIndex";
import { settledRepertoire } from "@/state/settledRepertoire";
import { CHESSDB_FRESH_MS } from "@/utils/chessdb/api";
import { positionFromFen } from "@/utils/chessops";
import { localTimestamp } from "@/utils/format";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { fetchBatchStatistics } from "@/utils/repertoire";
import { formatScore } from "@/utils/score";
import { getBoardState } from "@/utils/treeReducer";
import { clean, error, ok } from "./personalToolAnswer";
import {
    type CheckedPosition,
    checkedRepertoire,
    type CheckPlace,
    type CheckScore,
    filesInScope,
    type MoveVerdict,
    type OwnMove,
    positionVerdict,
} from "./repertoireCheck";
import {
    appAnswerDeps,
    askAgain,
    type AskedAgain,
    readChessDbAnswers,
    REQUEST_INTERVAL_MS,
} from "./repertoireChecker";
import { chapterLabel, lineText, repertoireMark } from "./repertoireLinks";

type CheckCall = Extract<PersonalToolCall, { kind: "checkRepertoire" }>;

const DAY_MS = 24 * 60 * 60 * 1000;
const SECONDS_PER_MINUTE = 60;
/** Positions whose games one answer counts: a few seconds in a large database. */
export const MAX_COUNTED_POSITIONS = 300;
/** Places of one move an answer links. */
const MAX_PLACES = 3;
/** The sizes the losses are counted in, in centipawns: a neutral picture, no judgement. */
const LOSS_STEPS_CP = [10, 20, 30, 50, 100, 200];
/** A move this close below min_loss or below the loss it is kept with may be beyond it by now. */
const NEAR_LIMIT_CP = 5;
/** ChessDB is asked again until this much of the call's 20 seconds (`TOOL_DEADLINE_MS`). */
const ASK_AGAIN_UNTIL_MS = 14_000;

type Part = {
    scope: RepertoireCheckScope;
    files: readonly IndexedRepertoireFile[];
    snapshot: RepertoireSnapshot;
};

/** The repertoire files a call is about, as they are now. */
async function readPart(
    workspace: FileWorkspaceHandle | null,
    part: RepertoireCheckPart,
): Promise<Part | PersonalToolOutcome> {
    if (!workspace) return error("noRepertoire");
    const snapshot = await settledRepertoire(workspace);
    if (!snapshot || repertoireUnreadable(snapshot)) return error("unavailable");
    if (snapshot.files.length === 0) return error("noRepertoire");
    let paths: string[] | null = null;
    if (part.file) {
        const key = fileWorkspaceKey(part.file);
        const file = snapshot.files.find(({ workspaceKey }) => workspaceKey === key);
        if (!file) return error("notFound");
        paths = [file.path];
    }
    const scope = { files: paths, chapters: part.chapters, color: part.color };
    const files = filesInScope(snapshot, scope);
    return files ? { scope, files, snapshot } : error("notFound");
}

/** How the Coach names what a check covers. */
function scopeText({ files, chapters, color }: RepertoireCheckScope): string {
    const what = files
        ? files.map((path) => `"${clean(path)}"`).join(", ")
        : "all repertoire files";
    const which = chapters ? `, chapter(s) ${chapters.join(", ")}` : "";
    return `${what}${which}${color ? `, only ${color}` : ""}`;
}

const PHASE_TEXT: Record<RepertoireCheckPhase, string> = {
    asking: "It runs in the background.",
    limited: "ChessDB takes no more questions at the moment; Studio waits and goes on by itself.",
    offline: "There is no connection to ChessDB; Studio waits and goes on by itself.",
    serverError: "ChessDB reports an error; Studio waits and goes on by itself.",
    unreadableAnswers: "It stopped: ChessDB's answers could not be read. resume tries again.",
    storeFailed:
        "It stopped: the answers on this computer could not be read or saved. resume tries again.",
    repertoireUnavailable:
        "It stopped: its part of the repertoire cannot be read or is no longer there. resume tries again.",
    startFailed: "It could not start. resume tries again.",
    storeClosed: "It stopped: answers cannot be saved until the player starts Studio again.",
};

/** The check there is, how far it is and what stands in its way. */
function statusText(atoms: Pick<Atoms, "get">): string {
    const check = atoms.get(repertoireCheckAtom);
    const wanted = atoms.get(wantedRepertoireCheckAtom);
    const waiting = wanted
        ? `A check of ${scopeText(wanted.scope)} waits: Studio shows the player a notice about what is sent to ChessDB, and nothing is sent before they accept it there.`
        : null;
    if (!check) return waiting ?? "There is no check.";
    const progress = atoms.get(repertoireCheckProgressAtom);
    const current = progress?.id === check.id ? progress : null;
    const count =
        current?.total == null ? "" : ` ${current.done} of ${current.total} positions are done.`;
    const state =
        check.status === "paused"
            ? "It is paused."
            : check.status === "finished"
              ? `It is finished.${check.failed > 0 ? ` ${check.failed} position(s) got no usable answer.` : ""}${check.partial ? " A part of the repertoire could not be read and was not checked." : ""}`
              : current
                ? PHASE_TEXT[current.phase]
                : "It is starting.";
    return [`Check of ${scopeText(check.scope)}: ${state}${count}`, waiting]
        .filter(Boolean)
        .join("\n");
}

async function startCheck(
    atoms: Pick<Atoms, "get" | "set">,
    workspace: FileWorkspaceHandle | null,
    request: Extract<CheckCall["request"], { action: "start" }>,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    const part = await readPart(workspace, request.part);
    if ("kind" in part) return part;
    const now = Date.now();
    const next: RepertoireCheck = {
        version: 1,
        id: crypto.randomUUID(),
        workspace: fileWorkspaceKey(workspace!),
        scope: part.scope,
        startedAt: now,
        reuseSince: now - request.reuseDays * DAY_MS,
        status: "running",
        failed: 0,
        partial: false,
    };
    const { positions, unusableChapters, partial } = checkedRepertoire(part.files, part.scope);
    if (positions.length === 0) {
        return ok("Nothing to check: this part of the repertoire holds no move of the player.");
    }
    const answers = await answersOf(positions);
    if (!(answers instanceof Map)) return answers;
    // Nothing is started for a call that was stopped: its answer reaches nobody.
    if (signal.aborted) return error("tooSlow");
    const present = atoms.get(repertoireCheckAtom);
    if (present && present.status !== "finished") {
        if (!sameCheckScope(present, next)) {
            return ok(
                `Not started: there is one check at a time.\n${statusText(atoms)}\nAsk the player whether to stop it first.`,
            );
        }
        resumeCheck(atoms, present);
        return ok(`This check is there already.\n${statusText(atoms)}`);
    }
    const open = positions.filter(({ position }) => {
        const answer = answers.get(position);
        return !answer || answer.askedAt < next.reuseSince;
    }).length;
    const minutes = Math.ceil((open * REQUEST_INTERVAL_MS) / 1000 / SECONDS_PER_MINUTE);
    if (atoms.get(chessDbNoticeAcceptedAtom)) atoms.set(repertoireCheckAtom, next);
    else atoms.set(wantedRepertoireCheckAtom, next);
    return ok(
        [
            statusText(atoms),
            `${positions.length} positions in which the player is to move; ${positions.length - open} have an answer that is reused, ${open} are asked, about ${minutes} minute(s) while Studio is open.`,
            ...partNotes(unusableChapters, partial || part.snapshot.partial),
        ].join("\n"),
    );
}

function partNotes(unusableChapters: number, partial: boolean): string[] {
    return [
        ...(unusableChapters > 0
            ? [`${unusableChapters} chapter(s) are left out: Studio cannot use them as repertoire.`]
            : []),
        ...(partial
            ? ["Partial: a part of the repertoire could not be read and is not included."]
            : []),
    ];
}

function resumeCheck(atoms: Pick<Atoms, "get" | "set">, check: RepertoireCheck) {
    const progress = atoms.get(repertoireCheckProgressAtom);
    const stopped = progress?.id === check.id && isStoppedPhase(progress.phase);
    if (check.status === "paused") atoms.set(repertoireCheckAtom, { ...check, status: "running" });
    if (check.status === "paused" || stopped) {
        atoms.set(repertoireCheckProgressAtom, null);
        atoms.set(repertoireCheckResumeAtom, (count) => count + 1);
    }
}

/** Starts, pauses, resumes or stops the check, or tells how far it is. */
export async function checkRepertoire(
    atoms: Pick<Atoms, "get" | "set">,
    workspace: FileWorkspaceHandle | null,
    { request }: CheckCall,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    if (request.action === "start") return startCheck(atoms, workspace, request, signal);
    const check = atoms.get(repertoireCheckAtom);
    if (request.action === "stop") {
        atoms.set(wantedRepertoireCheckAtom, null);
        atoms.set(repertoireCheckAtom, null);
        return ok(
            check
                ? "The check is stopped. The answers it got stay on the computer and can be read."
                : "There is no check any more.",
        );
    }
    if (check && request.action === "pause" && check.status === "running") {
        atoms.set(repertoireCheckAtom, { ...check, status: "paused" });
    }
    if (check && request.action === "resume") resumeCheck(atoms, check);
    return ok(statusText(atoms));
}

/** The stored answers of the positions; a store that cannot be read is no empty one. */
async function answersOf(
    positions: readonly Pick<CheckedPosition, "position">[],
): Promise<Map<string, ChessDbAnswer> | PersonalToolOutcome> {
    try {
        return await readChessDbAnswers(positions.map(({ position }) => position));
    } catch (cause) {
        if (cause instanceof RepertoireCheckCommandError) return error("checkAnswersUnavailable");
        throw cause;
    }
}

const pawns = (cp: number) => (cp / 100).toFixed(2);

/** An evaluation from the player's side: they are to move in every checked position. */
export function scoreText({ cp, decisive }: CheckScore): string {
    if (decisive) return cp > 0 ? "winning" : "lost";
    return formatScore({ type: "cp", value: cp });
}

/** The first places of a move, each with the mark that opens the board after it. */
function placesText(places: readonly CheckPlace[]): string {
    const named = places
        .slice(0, MAX_PLACES)
        .map(
            ({ file, chapter, nodeIndex }) =>
                `"${clean(file.label)}", ${clean(chapterLabel(chapter))} ${repertoireMark(file.workspaceKey, chapter, nodeIndex)}`,
        )
        .join("; ");
    const more = places.length - MAX_PLACES;
    const paused = places.every((place) => place.paused) ? " (training paused)" : "";
    return `${named}${more > 0 ? `; and ${more} more place(s)` : ""}${paused}`;
}

type KeptMoves = Map<string, KeptRepertoireMove>;

const moveKey = (position: string, after: string) => `${position}|${after}`;

/** The moves kept on purpose; a notebook that cannot be read is no empty one. */
async function readKeptMoves(): Promise<KeptMoves | PersonalToolOutcome> {
    try {
        const kept = await tauri.notebookKeptRepertoireMoves();
        return new Map(kept.map((move) => [moveKey(move.position, move.after), move]));
    } catch (cause) {
        if (cause instanceof NotebookCommandError) return error("keptMovesUnavailable");
        throw cause;
    }
}

/** Whether a kept move still loses no more than the player agreed to, or `marginCp` less. */
function staysKept({ kept, known }: Row, marginCp = 0): boolean {
    return (
        kept !== null &&
        known !== null &&
        known.lossCp <= kept.lossCp + kept.againIfWorseByCp - marginCp
    );
}

type Row = {
    /** Set when the player keeps the move on purpose. */
    kept: KeptRepertoireMove | null;
    position: string;
    move: OwnMove;
    askedAt: number;
    best: { san: string; score: CheckScore } | null;
    known: MoveVerdict["known"];
};

/** How many games reach each position, or why that cannot be told. */
async function gamesOf(
    positions: readonly string[],
    { database, startDate }: RepertoireCheckGames,
    signal: AbortSignal,
): Promise<Map<string, number> | PersonalToolOutcome> {
    try {
        const stats = await fetchBatchStatistics(
            positions,
            database,
            startDate ? { startDate } : null,
            signal,
            undefined,
            true,
        );
        return new Map(
            positions.map((position) => [
                position,
                (stats.get(position) ?? []).reduce(
                    (sum, { white, draw, black }) => sum + white + draw + black,
                    0,
                ),
            ]),
        );
    } catch (cause) {
        if (signal.aborted) return error("tooSlow");
        const { backendCategory, message } = normalizeError(cause);
        if (backendCategory === "not-indexed") return error("notIndexed");
        warnSafely(`personal Coach: games of repertoire positions were not counted: ${message}`);
        return error("unavailable");
    }
}

function lossCounts(rows: readonly Row[]): string[] {
    const losses = rows.flatMap(({ known }) => (known ? [known.lossCp] : []));
    const steps = [0, ...LOSS_STEPS_CP];
    const counts = steps.map((from, index) => {
        const to = steps[index + 1] ?? Number.POSITIVE_INFINITY;
        const count = losses.filter((loss) => loss >= from && loss < to).length;
        const range = Number.isFinite(to)
            ? `${pawns(from)} to below ${pawns(to)}`
            : `${pawns(from)} or more`;
        return `- ${range}: ${count}`;
    });
    return [
        "The repertoire's moves by what they lose against ChessDB's best move, in pawns:",
        ...counts,
        "Ask the player from which loss on a move matters to them, then ask again with min_loss.",
    ];
}

function rowText(row: Row, games: ReadonlyMap<string, number> | null): string {
    const verdict =
        row.known && row.best
            ? `: ${scoreText(row.known.score)}; best ${row.best.san} ${scoreText(row.best.score)}; loses ${pawns(row.known.lossCp)}`
            : row.best
              ? `: no evaluation of this move; best ${row.best.san} ${scoreText(row.best.score)}`
              : "";
    const kept = row.kept
        ? `; kept on purpose when it lost ${pawns(row.kept.lossCp)}, to be listed again beyond ${pawns(row.kept.lossCp + row.kept.againIfWorseByCp)}`
        : "";
    const count = games ? `; ${games.get(row.position) ?? 0} games reach the position` : "";
    return `- ${lineText(row.move.places[0].chapter, row.move.places[0].nodeIndex)}${verdict}${kept}${count}; asked ${localTimestamp(row.askedAt)}; ${placesText(row.move.places)}`;
}

/** The repertoire's moves in the positions that have an answer, compared with it. */
function comparedRows(
    positions: readonly CheckedPosition[],
    answers: ReadonlyMap<string, ChessDbAnswer>,
    keptMoves: KeptMoves,
): { rows: Row[]; unknownPositions: number } {
    const rows: Row[] = [];
    let unknownPositions = 0;
    for (const position of positions) {
        const answer = answers.get(position.position);
        if (!answer) continue;
        const verdict = positionVerdict(position, answer.moves);
        if (!verdict) unknownPositions += 1;
        for (const [index, move] of position.moves.entries()) {
            rows.push({
                position: position.position,
                move,
                kept: keptMoves.get(moveKey(position.position, move.after)) ?? null,
                askedAt: answer.askedAt,
                best: verdict?.best ?? null,
                known: verdict?.moves[index].known ?? null,
            });
        }
    }
    return { rows, unknownPositions };
}

const byLoss = (a: Row, b: Row) => (b.known?.lossCp ?? 0) - (a.known?.lossCp ?? 0);

const uniquePositions = (rows: readonly Row[]) => [
    ...new Set(rows.map(({ position }) => position)),
];

/** The moves that lose at least `lossCp`, without those the player keeps on purpose. */
const worseRows = (rows: readonly Row[], lossCp: number) =>
    rows.filter((row) => row.known !== null && row.known.lossCp >= lossCp && !staysKept(row));

/** The moves that miss `worseRows` by so little that a new answer may add them; closest first. */
const nearRows = (rows: readonly Row[], lossCp: number) => {
    const listed = new Set(worseRows(rows, lossCp));
    // A move that loses nothing is ChessDB's best: with a small min_loss all of them were near.
    const from = Math.max(1, lossCp - NEAR_LIMIT_CP);
    return rows
        .filter(
            (row) =>
                row.known !== null &&
                row.known.lossCp >= from &&
                !listed.has(row) &&
                !staysKept(row, NEAR_LIMIT_CP),
        )
        .sort(byLoss);
};

/** Why ChessDB is not asked again, or `null` when it may be. */
function askingAgainBlocked(atoms: Pick<Atoms, "get">): string | null {
    if (!atoms.get(chessDbNoticeAcceptedAtom)) {
        return "the player has not accepted Studio's notice about ChessDB, which a start of the check shows";
    }
    const check = atoms.get(repertoireCheckAtom);
    if (!check) {
        return "there is no check; when the player asks for it, start one of this part with reuse_days 0";
    }
    if (check.status === "paused") return "the check is paused; resume goes on";
    const progress = atoms.get(repertoireCheckProgressAtom);
    if (check.status === "running" && progress?.id === check.id && progress.phase !== "asking") {
        return "the running check waits or has stopped, as its state above says";
    }
    return null;
}

/** What asking again changed, and why what is still open is open. */
function askedAgainText(
    before: readonly Row[],
    after: readonly Row[],
    open: number,
    { answers, unusable, stopped }: AskedAgain,
    blocked: string | null,
): string[] {
    const keys = (rows: readonly Row[]) =>
        new Set(rows.map(({ position, move }) => moveKey(position, move.after)));
    const [old, now] = [keys(before), keys(after)];
    const left = [...old].filter((key) => !now.has(key)).length;
    const joined = [...now].filter((key) => !old.has(key)).length;
    const texts: string[] = [];
    if (answers.size > 0) {
        texts.push(
            `ChessDB was asked again just now about ${answers.size} position(s) with an older answer: ${left} move(s) left the list, ${joined} joined it.`,
        );
    }
    if (open > 0) {
        const goesOn = !stopped && answers.size > 0 && open > unusable;
        const next = blocked
            ? `They are not asked again: ${blocked}.`
            : goesOn
              ? "Call again with the same arguments before you go through the list: that asks about the next ones."
              : "They could not be asked again in this call: say how old the figures are.";
        texts.push(
            `${open} position(s) at or just below the limit have an answer older than an hour, and ChessDB's evaluations change. ${next}`,
        );
    }
    return texts;
}

/** What the stored answers say about a part of the repertoire; what is about to be named is asked again. */
export async function repertoireCheckResults(
    atoms: Pick<Atoms, "get">,
    workspace: FileWorkspaceHandle | null,
    query: RepertoireCheckQuery,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    const calledAt = Date.now();
    const part = await readPart(workspace, query.part);
    if ("kind" in part) return part;
    const { positions, unusableChapters, partial } = checkedRepertoire(part.files, part.scope);
    const answers = await answersOf(positions);
    if (!(answers instanceof Map)) return answers;
    const readsKept = query.list === "worse" || query.list === "kept";
    const keptMoves = readsKept ? await readKeptMoves() : new Map<string, KeptRepertoireMove>();
    if (!(keptMoves instanceof Map)) return keptMoves;
    let { rows, unknownPositions } = comparedRows(positions, answers, keptMoves);
    const head = () => {
        const compared = rows.filter(({ known }) => known !== null);
        const unknownMoves = rows.filter(({ best, known }) => best !== null && known === null);
        const keptCount = compared.filter((row) => staysKept(row)).length;
        const answered = positions.filter(({ position }) => answers.has(position)).length;
        return [
            `ChessDB on ${scopeText(part.scope)}: ${answered} of ${positions.length} positions have an answer${answered < positions.length ? `, ${positions.length - answered} were not asked yet` : ""}. ${compared.length} moves are compared, ${unknownMoves.length} moves have no evaluation, ${unknownPositions} positions are unknown to ChessDB. What is unknown is no mistake.`,
            ...(keptCount > 0
                ? [
                      `${keptCount} move(s) the player keeps on purpose are left out of worse; list kept names them.`,
                  ]
                : []),
            ...(atoms.get(repertoireCheckAtom) ? [statusText(atoms)] : []),
            ...partNotes(unusableChapters, partial || part.snapshot.partial),
        ];
    };
    const minLossCp = query.list === "worse" ? query.minLossCp : null;
    if (query.list === "worse" && minLossCp === null) {
        return ok([...head(), ...lossCounts(worseRows(rows, 0))].join("\n"));
    }

    const lists: Record<RepertoireCheckQuery["list"], () => Row[]> = {
        worse: () => worseRows(rows, minLossCp ?? 0),
        unknownMove: () => rows.filter(({ best, known }) => best !== null && known === null),
        unknownPosition: () => rows.filter(({ best }) => best === null),
        kept: () => rows.filter((row) => row.kept !== null),
    };
    const isOld = ({ askedAt }: Row) => calledAt - askedAt >= CHESSDB_FRESH_MS;
    const matching = lists[query.list]();
    const near = minLossCp === null ? [] : nearRows(rows, minLossCp).filter(isOld);
    let uncounted = 0;
    let games: Map<string, number> | null = null;
    if (query.games) {
        const asked = uniquePositions(matching);
        if (asked.length > MAX_COUNTED_POSITIONS) {
            return ok(
                [
                    ...head(),
                    `${matching.length} moves match, too many to count their games at once (at most ${MAX_COUNTED_POSITIONS} positions). Ask for one file, some chapters or a larger min_loss, or leave database out.`,
                ].join("\n"),
            );
        }
        const wanted = uniquePositions([...matching, ...near]);
        const counted = await gamesOf(wanted.slice(0, MAX_COUNTED_POSITIONS), query.games, signal);
        if (!(counted instanceof Map)) return counted;
        games = counted;
        uncounted = Math.max(0, wanted.length - MAX_COUNTED_POSITIONS);
    }
    const occursEnough = ({ position }: Row) =>
        !query.games || (games?.get(position) ?? 0) >= query.games.minGames;
    const list = () => {
        const listed = lists[query.list]().filter(occursEnough).sort(byLoss);
        if (query.games && query.sort === "games") {
            listed.sort((a, b) => (games?.get(b.position) ?? 0) - (games?.get(a.position) ?? 0));
        }
        return listed;
    };
    let listed = list();
    const askedAgain: string[] = [];
    if (minLossCp !== null) {
        const page = listed.slice(query.offset, query.offset + query.limit);
        // The moves this answer names first, then those that may join them, then the later pages.
        const old = uniquePositions(
            [...page, ...near.filter(occursEnough), ...listed].filter(isOld),
        );
        const again = await askAgain(
            old,
            calledAt + ASK_AGAIN_UNTIL_MS,
            { ...appAnswerDeps, mayAsk: () => askingAgainBlocked(atoms) === null },
            signal,
        );
        if (signal.aborted) return error("tooSlow");
        for (const [position, answer] of again.answers) answers.set(position, answer);
        ({ rows, unknownPositions } = comparedRows(positions, answers, keptMoves));
        const before = listed;
        listed = list();
        askedAgain.push(
            ...askedAgainText(
                before,
                listed,
                old.length - again.answers.size,
                again,
                askingAgainBlocked(atoms),
            ),
            ...(uncounted > 0
                ? [
                      `${uncounted} more position(s) just below the limit are not looked at: too many to count their games at once.`,
                  ]
                : []),
        );
    }
    const shown = listed.slice(query.offset, query.offset + query.limit);
    const left = listed.length - query.offset - shown.length;
    return ok(
        [
            ...head(),
            ...askedAgain,
            `${listed.length} move(s) match${shown.length > 0 ? `, ${query.offset + 1} to ${query.offset + shown.length} here` : ""}; evaluations are from the player's side:`,
            ...shown.map((row) => rowText(row, games)),
            ...(left > 0
                ? [`${left} more: go on with offset ${query.offset + shown.length}.`]
                : []),
        ].join("\n"),
    );
}

/**
 * What repertoire moves lose by ChessDB's stored answers, and the keys they are kept under: the
 * answer to `keep_repertoire_moves`, one entry per move, in order.
 */
export async function repertoireMoveLosses({
    moves,
}: Extract<PersonalToolCall, { kind: "repertoireMoveLosses" }>): Promise<PersonalToolOutcome> {
    const named = moves.flatMap(({ fen, san }) => {
        const [chess] = positionFromFen(fen);
        const move = chess && parseSan(chess, san);
        if (!move) return [];
        chess.play(move);
        const after = getBoardState(makeFen(chess.toSetup()));
        return [{ position: getBoardState(fen), moves: [{ after, san, places: [] }] }];
    });
    // Native code sends legal moves only; anything else would shift the answers.
    if (named.length < moves.length) return error("unavailable");
    const answers = await answersOf(named);
    if (!(answers instanceof Map)) return answers;
    return {
        kind: "repertoireMoveLosses",
        moves: named.map((asked): RepertoireMoveLoss => {
            const answer = answers.get(asked.position);
            const verdict = answer && positionVerdict(asked, answer.moves);
            const [{ after, san }] = asked.moves;
            const lossCp = verdict?.moves[0].known?.lossCp ?? null;
            return { position: asked.position, after, san, lossCp };
        }),
    };
}
