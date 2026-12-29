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
import { positionFromFen } from "@/utils/chessops";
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
import { readChessDbAnswers, REQUEST_INTERVAL_MS } from "./repertoireChecker";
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

function ageText(askedAt: number, now: number): string {
    const days = Math.floor((now - askedAt) / DAY_MS);
    return days < 1 ? "today" : `${days} day(s) ago`;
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

const keptKey = (position: string, after: string) => `${position}|${after}`;

/** The moves kept on purpose; a notebook that cannot be read is no empty one. */
async function readKeptMoves(): Promise<KeptMoves | PersonalToolOutcome> {
    try {
        const kept = await tauri.notebookKeptRepertoireMoves();
        return new Map(kept.map((move) => [keptKey(move.position, move.after), move]));
    } catch (cause) {
        if (cause instanceof NotebookCommandError) return error("keptMovesUnavailable");
        throw cause;
    }
}

/** Whether a kept move still loses no more than the player agreed to. */
function staysKept({ kept, known }: Row): boolean {
    return kept !== null && known !== null && known.lossCp <= kept.lossCp + kept.againIfWorseByCp;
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

function rowText(row: Row, games: ReadonlyMap<string, number> | null, now: number): string {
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
    return `- ${lineText(row.move.places[0].chapter, row.move.places[0].nodeIndex)}${verdict}${kept}${count}; asked ${ageText(row.askedAt, now)}; ${placesText(row.move.places)}`;
}

/** What the stored answers say about a part of the repertoire. */
export async function repertoireCheckResults(
    atoms: Pick<Atoms, "get">,
    workspace: FileWorkspaceHandle | null,
    query: RepertoireCheckQuery,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    const part = await readPart(workspace, query.part);
    if ("kind" in part) return part;
    const { positions, unusableChapters, partial } = checkedRepertoire(part.files, part.scope);
    const answers = await answersOf(positions);
    if (!(answers instanceof Map)) return answers;
    const readsKept = query.list === "worse" || query.list === "kept";
    const keptMoves = readsKept ? await readKeptMoves() : new Map<string, KeptRepertoireMove>();
    if (!(keptMoves instanceof Map)) return keptMoves;
    const now = Date.now();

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
                kept: keptMoves.get(keptKey(position.position, move.after)) ?? null,
                askedAt: answer.askedAt,
                best: verdict?.best ?? null,
                known: verdict?.moves[index].known ?? null,
            });
        }
    }
    const compared = rows.filter(({ known }) => known !== null);
    const unknownMoves = rows.filter(({ best, known }) => best !== null && known === null);
    const kept = rows.filter((row) => row.kept !== null);
    const judged = compared.filter((row) => !staysKept(row));
    const answered = positions.filter(({ position }) => answers.has(position)).length;
    const head = [
        `ChessDB on ${scopeText(part.scope)}: ${answered} of ${positions.length} positions have an answer${answered < positions.length ? `, ${positions.length - answered} were not asked yet` : ""}. ${compared.length} moves are compared, ${unknownMoves.length} moves have no evaluation, ${unknownPositions} positions are unknown to ChessDB. What is unknown is no mistake.`,
        ...(compared.length > judged.length
            ? [
                  `${compared.length - judged.length} move(s) the player keeps on purpose are left out of worse; list kept names them.`,
              ]
            : []),
        ...(atoms.get(repertoireCheckAtom) ? [statusText(atoms)] : []),
        ...partNotes(unusableChapters, partial || part.snapshot.partial),
    ];
    if (query.list === "worse" && query.minLossCp === null) {
        return ok([...head, ...lossCounts(judged)].join("\n"));
    }

    const lists: Record<RepertoireCheckQuery["list"], () => Row[]> = {
        worse: () => judged.filter(({ known }) => known!.lossCp >= (query.minLossCp ?? 0)),
        unknownMove: () => unknownMoves,
        unknownPosition: () => rows.filter(({ best }) => best === null),
        kept: () => kept,
    };
    let listed = lists[query.list]();
    listed.sort((a, b) => (b.known?.lossCp ?? 0) - (a.known?.lossCp ?? 0));
    let games: Map<string, number> | null = null;
    if (query.games) {
        const asked = [...new Set(listed.map(({ position }) => position))];
        if (asked.length > MAX_COUNTED_POSITIONS) {
            return ok(
                [
                    ...head,
                    `${listed.length} moves match, too many to count their games at once (at most ${MAX_COUNTED_POSITIONS} positions). Ask for one file, some chapters or a larger min_loss, or leave database out.`,
                ].join("\n"),
            );
        }
        const counted = await gamesOf(asked, query.games, signal);
        if (!(counted instanceof Map)) return counted;
        games = counted;
        const { minGames } = query.games;
        listed = listed.filter(({ position }) => (counted.get(position) ?? 0) >= minGames);
        if (query.sort === "games") {
            listed.sort((a, b) => (counted.get(b.position) ?? 0) - (counted.get(a.position) ?? 0));
        }
    }
    const shown = listed.slice(query.offset, query.offset + query.limit);
    const left = listed.length - query.offset - shown.length;
    return ok(
        [
            ...head,
            `${listed.length} move(s) match${shown.length > 0 ? `, ${query.offset + 1} to ${query.offset + shown.length} here` : ""}; evaluations are from the player's side:`,
            ...shown.map((row) => rowText(row, games, now)),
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
