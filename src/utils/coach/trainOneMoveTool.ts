import { makeSan } from "chessops/san";
import type {
    ChapterPauses,
    FileWorkspaceHandle,
    PauseMove,
    PersonalToolOutcome,
    TrainOneMoveRequest,
} from "@/bindings";
import type { Atoms } from "@/state/aiTurnController";
import { confirmedRepliesAtom, fileWorkspaceAtom } from "@/state/atoms";
import { warnSafely } from "@/platform/errors";
import { currentRepertoireDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import {
    type IndexedRepertoireFile,
    onOwnMistakeLine,
    onPausedLine,
} from "@/state/repertoireIndex";
import { settledRepertoire } from "@/state/settledRepertoire";
import {
    bytes,
    clean,
    error,
    fittingText,
    MAX_TOOL_ANSWER_BYTES,
    ok,
} from "@/utils/coach/personalToolAnswer";
import { repertoireMark, titleText } from "@/utils/coach/repertoireLinks";
import { parseSanOrUci, positionFromFen } from "@/utils/chessops";
import { formatNumberedLine } from "@/utils/format";
import { lineTitleOf } from "@/utils/lineTitle";
import {
    decideMainMoves,
    decideOneReply,
    firstMovePositions,
    type MainLineMoves,
    mainLineMoves,
    nodesOfPausedChapters,
    type OneReplyDecision,
    type OneReplyRequest,
    type PauseChange,
    pauseChangesFor,
} from "@/utils/oneReplyTraining";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { lineAlong } from "@/utils/repertoireCounts";
import { isOpenEntry, severalReplies, type SeveralRepliesEntry } from "@/utils/repertoireLines";
import {
    getBoardState,
    getMemoizedBoardStateMap,
    getNodeAtPath,
    type TreeNode,
} from "@/utils/treeReducer";

/** Most bytes of the chapters as JSON; must match `MAX_PAUSE_CHAPTERS_BYTES` in `personal_bridge.rs`. */
const MAX_PAUSE_CHAPTERS_BYTES = 1024 * 1024;
/** Chapters one answer may write; must match `MAX_COACH_GAME_CHANGES_PER_TURN` in `coach_changes.rs`. */
export const MAX_WRITTEN_CHAPTERS = 60;
/** Positions one `list` names at most; fewer when their lines are long. */
export const LISTED_POSITIONS = 40;
/** Decided positions `apply` names; the rest is counted. */
const NAMED_DECISIONS = 20;
/** Chapters named beside a move. */
const NAMED_CHAPTERS = 5;
/** Most characters of a chapter's title in an answer. */
const MAX_SHOWN_TITLE_CHARS = 80;
/** Room a list keeps for its head: the count and the offset it goes on from. */
const LIST_HEAD_BYTES = 256;

type ReadyDocument = Extract<RepertoireDocument, { status: "ready" }>;
type TreeDocument = ReadyDocument & { tree: NonNullable<ReadyDocument["tree"]> };

const nothingWritten = (reason: string) => ok(`Nothing was written: ${reason}`);

/** The moves to the position at `path`, numbered; the start position has none. */
function lineTo(root: TreeNode, path: readonly number[]): string {
    const moves = lineAlong(root, [...path]).map((move) => move.san);
    return moves.length === 0
        ? "the start position"
        : `after ${formatNumberedLine(moves, root.halfMoves)}`;
}

/**
 * The move at `path` as a step of a line: its SAN, numbered among its siblings with the same move
 * (`MoveRef` in `game_comment_edit.rs`), which stand in the order of the chapter's text.
 */
function stepAt(root: TreeNode, path: readonly number[]): string {
    const { san } = getNodeAtPath(root, [...path]);
    const index = path[path.length - 1];
    const same = getNodeAtPath(root, path.slice(0, -1)).children.flatMap((move, at) =>
        move.san === san ? [at] : [],
    );
    return same.length > 1 ? `${san}[${same.indexOf(index) + 1}]` : san!;
}

/** The move of one chapter at `path` as native code names it: its main-line move and the line from there. */
function moveReference(root: TreeNode, { path, paused }: PauseChange): PauseMove {
    const forked = path.findIndex((index) => index !== 0);
    const depth = forked < 0 ? path.length - 1 : forked;
    const before = getNodeAtPath(root, path.slice(0, depth));
    const line =
        forked < 0
            ? []
            : path.slice(depth).map((_, step) => stepAt(root, path.slice(0, depth + step + 1)));
    return {
        moveNumber: Math.floor(before.halfMoves / 2) + 1,
        side: before.halfMoves % 2 === 0 ? "white" : "black",
        move: before.children[0].san!,
        line,
        paused,
    };
}

type Repertoire = {
    document: TreeDocument;
    root: TreeNode;
    request: OneReplyRequest;
    /** Every position with several own moves, by its board state. */
    entries: ReadonlyMap<string, SeveralRepliesEntry>;
    /** The ones with several moves in training that the player did not confirm. */
    open: ReadonlySet<string>;
    firstMoves: ReadonlySet<string>;
    mainLines: MainLineMoves;
    /** The file in the repertoire's index, for the links to its places; absent when it is not read. */
    indexed: IndexedRepertoireFile | undefined;
};

function readRepertoire(
    document: TreeDocument,
    confirmed: readonly string[],
    indexed: IndexedRepertoireFile | undefined,
): Repertoire {
    const { root } = document.tree;
    const inactive = nodesOfPausedChapters(root, document);
    const keys = new Set(confirmed);
    const entries = new Map(
        severalReplies(root, document.color, inactive).map((entry) => [
            getBoardState(entry.node.fen),
            entry,
        ]),
    );
    const open = new Set(
        [...entries].filter(([, entry]) => isOpenEntry(entry, keys)).map(([position]) => position),
    );
    return {
        document,
        root,
        request: { color: document.color, inactive },
        entries,
        open,
        firstMoves: firstMovePositions(root, document.color),
        mainLines: mainLineMoves(document),
        indexed,
    };
}

/**
 * The mark of the place where chapter `index` (from 0) trains the move `san` at `position`; empty
 * when the repertoire's index does not hold it.
 */
function positionMark(
    { document, indexed }: Repertoire,
    index: number | undefined,
    position: string,
    san: string,
): string {
    const chapter = indexed?.chapters.find((held) => held.chapter === index);
    if (!indexed || !chapter) return "";
    const { nodes } = chapter;
    const paused = onPausedLine(nodes);
    const mistake = onOwnMistakeLine(nodes, document.color);
    const move = nodes.find(
        (node, at) =>
            node.san === san &&
            !paused[at] &&
            !mistake[at] &&
            nodes[node.parent]?.boardState === position,
    );
    return move ? repertoireMark(indexed.workspaceKey, chapter, move.parent) : "";
}

/** The moves a decision would pause although a chapter's main line plays them, each with its chapters. */
function cutMainLines(repertoire: Repertoire, { boardState, paused }: OneReplyDecision): string {
    const { document, mainLines } = repertoire;
    const played = mainLines.get(boardState);
    const cut = paused.flatMap((san) => {
        const chapters = played?.get(san);
        if (!chapters) return [];
        const named = chapters.slice(0, NAMED_CHAPTERS).map((index) => {
            const headers = document.games.find((game) => game.index === index)!.tree!.headers;
            const title = clean(titleText(lineTitleOf(headers), index)).slice(
                0,
                MAX_SHOWN_TITLE_CHARS,
            );
            const mark = positionMark(repertoire, index, boardState, san);
            return `chapter ${index + 1} "${title}"${mark && ` ${mark}`}`;
        });
        const more = chapters.length > named.length ? ", …" : "";
        return [`${san} is the main line of ${named.join(", ")}${more}`];
    });
    return cut.join("; ");
}

/** The active chapters that hold the move `san` at a position, by any move order, ascending. */
function chaptersTraining({ document, root }: Repertoire, position: string, san: string): number[] {
    const paused = new Set(
        document.games.filter((game) => game.trainingPaused).map((game) => game.index),
    );
    const holders = new Set<number>();
    for (const { node } of getMemoizedBoardStateMap(root, [])[position] ?? []) {
        const child = node.children.find((move) => move.san === san);
        for (const index of (child && document.membership?.get(child)) ?? []) {
            if (!paused.has(index)) holders.add(index);
        }
    }
    return [...holders].sort((a, b) => a - b);
}

function listPositions(repertoire: Repertoire, offset: number): PersonalToolOutcome {
    const { root, request, entries, open, firstMoves, mainLines } = repertoire;
    if (open.size === 0) {
        return ok(
            "No position has several own moves in training that the player has not confirmed.",
        );
    }
    if (offset >= open.size) return ok(`offset must be from 0 to ${open.size - 1} for this file.`);
    // Apart, as apply leaves first moves out: settled together, they would hide the positions below
    // the first moves that leave training.
    const first = decideOneReply(root, {
        ...request,
        decides: (position) => open.has(position) && firstMoves.has(position),
    });
    const { decisions, conflicts } = decideMainMoves(root, {
        ...request,
        mainLines,
        decides: (position) => open.has(position) && !firstMoves.has(position),
    });
    const main = new Map(
        [...first, ...decisions, ...conflicts.values()].map(({ boardState, kept }) => [
            boardState,
            kept.san,
        ]),
    );
    const page = [...open].slice(offset, offset + LISTED_POSITIONS);
    const lines = page.map((position) => {
        const entry = entries.get(position)!;
        const places = entry.replies
            .filter((reply) => reply.trained)
            .map(({ san }) => ({ san, holders: chaptersTraining(repertoire, position, san) }));
        const moves = places.map(({ san, holders }) => {
            const chapters = holders.slice(0, NAMED_CHAPTERS).map((index) => index + 1);
            const more = holders.length > chapters.length ? ", …" : "";
            return `${san} (${main.get(position) === san ? "main, " : ""}chapter ${chapters.join(", ")}${more})`;
        });
        const conflict = conflicts.get(position);
        const note = firstMoves.has(position)
            ? "; the player's first move, left as it is unless keep names it"
            : conflict
              ? `; ${cutMainLines(repertoire, conflict)}: left as it is unless keep names it`
              : main.has(position)
                ? ""
                : "; reached only after a move that would be paused";
        const [{ san, holders }] = places;
        const mark = holders.reduce(
            (found, index) => found || positionMark(repertoire, index, position, san),
            "",
        );
        return `- ${lineTo(root, entry.path)}${mark && ` ${mark}`}: ${moves.join(", ")}${note}; FEN ${entry.node.fen}`;
    });
    // Whole lines only, so that the offset it goes on from skips none.
    let room = MAX_TOOL_ANSWER_BYTES - LIST_HEAD_BYTES;
    const cutAt = lines.findIndex((line) => (room -= bytes(line) + 1) < 0);
    if (cutAt >= 0) lines.length = Math.max(cutAt, 1);
    const end = offset + lines.length;
    return ok(
        [
            `Positions with several own moves in training, ${offset + 1} to ${end} of ${open.size}:`,
            ...(end < open.size ? [`(More: list with offset ${end}.)`] : []),
            ...lines,
        ].join("\n"),
    );
}

/** The position a FEN of the call names, or why it names none. */
function namedPosition(
    repertoire: Repertoire,
    fen: string,
): { position: string } | { refusal: string } {
    const [setup] = positionFromFen(fen);
    const position = setup ? getBoardState(fen) : null;
    return position !== null && repertoire.entries.has(position)
        ? { position }
        : {
              refusal: `"${fen}" is no position of this file with several own moves. Take the FENs from list.`,
          };
}

function applyChoices(
    repertoire: Repertoire,
    { keep, leave }: Extract<TrainOneMoveRequest, { action: "apply" }>,
): PersonalToolOutcome {
    const { document, root, request, entries, open, firstMoves, mainLines } = repertoire;
    const left = new Set<string>();
    for (const fen of leave) {
        const named = namedPosition(repertoire, fen);
        if ("refusal" in named) return nothingWritten(named.refusal);
        left.add(named.position);
    }
    const choices = new Map<string, string>();
    for (const { fen, move } of keep) {
        const named = namedPosition(repertoire, fen);
        if ("refusal" in named) return nothingWritten(named.refusal);
        const { position } = named;
        const where = lineTo(root, entries.get(position)!.path);
        if (left.has(position)) return nothingWritten(`${where} stands in keep and in leave.`);
        const chess = positionFromFen(fen)[0]!;
        const parsed = parseSanOrUci(chess, move);
        const san = parsed ? makeSan(chess, parsed) : move;
        if (!entries.get(position)!.replies.some((reply) => reply.san === san)) {
            return nothingWritten(`the repertoire holds no ${move} ${where}.`);
        }
        if ((choices.get(position) ?? san) !== san) {
            return nothingWritten(`keep names two moves ${where}.`);
        }
        choices.set(position, san);
    }
    const { decisions, conflicts } = decideMainMoves(root, {
        ...request,
        mainLines,
        choices,
        decides: (position) =>
            choices.has(position) ||
            (open.has(position) && !firstMoves.has(position) && !left.has(position)),
    });
    const kept = new Map(decisions.map((decision) => [decision.boardState, decision.kept.san]));
    const trainedSomewhere = new Set<string>();
    const chapters: ChapterPauses[] = [];
    for (const game of document.games) {
        if (!game.inTree || game.trainingPaused || !game.tree) continue;
        const marks = pauseChangesFor(game.tree.root, document.color, decisions);
        for (const position of marks.kept) trainedSomewhere.add(position);
        if (marks.changes.length === 0) continue;
        const { root: chapterRoot } = game.tree;
        chapters.push({
            chapter: game.index + 1,
            stamp: game.stamp,
            moves: marks.changes.map((change) => moveReference(chapterRoot, change)),
        });
    }
    const unreachable =
        [...choices].find(([position, san]) => kept.get(position) !== san)?.[0] ??
        decisions.find(({ boardState }) => !trainedSomewhere.has(boardState))?.boardState;
    if (unreachable !== undefined) {
        const san = choices.get(unreachable) ?? kept.get(unreachable);
        return nothingWritten(
            `${san} ${lineTo(root, entries.get(unreachable)!.path)} would not be trained: it stands only in a paused chapter or after a move that is paused. Keep another move there, or have the player resume that line first.`,
        );
    }
    const undecided = [...open].filter(
        (position) => !kept.has(position) && !conflicts.has(position),
    );
    const byRequest = undecided.filter((position) => left.has(position));
    const first = undecided.filter((position) => firstMoves.has(position) && !left.has(position));
    const leftOut = leftOutText(repertoire, conflicts, first);
    const settled = decisions.filter(({ boardState }) => open.has(boardState)).length;
    const totals = totalsText(decisions, chapters.length, {
        settled,
        notOpen: decisions.length - settled,
        conflicts: conflicts.size,
        byRequest: byRequest.length,
        first: first.length,
        // What remains has one own move at most left in training: a pause earlier in the line took
        // the position or its other moves out.
        pausedBefore: undecided.length - byRequest.length - first.length,
    });
    if (chapters.length === 0) {
        const reason = open.size > 0 ? "no other position is open" : "every position is settled";
        return ok([`Nothing to write: ${reason}.`, totals, ...leftOut].join("\n"));
    }
    if (chapters.length > MAX_WRITTEN_CHAPTERS) {
        return nothingWritten(
            `this changes ${chapters.length} chapters, and one answer may write ${MAX_WRITTEN_CHAPTERS}. The player can do it in one step: open the repertoire, "Positions with several moves of yours", "Train only the main moves".`,
        );
    }
    if (bytes(JSON.stringify(chapters)) > MAX_PAUSE_CHAPTERS_BYTES) {
        return nothingWritten("these are too many moves for one call; leave some positions.");
    }
    // A kept move's resume goes ahead of the pauses that rely on it.
    const resumes = ({ moves }: ChapterPauses) => moves.some((move) => !move.paused);
    chapters.sort((a, b) => Number(resumes(b)) - Number(resumes(a)));
    return {
        kind: "trainingPauses",
        text: decidedText(root, decisions, totals, leftOut),
        chapters,
    };
}

/** The open positions the call leaves as they are, for a chapter's main line or as first moves. */
function leftOutText(
    repertoire: Repertoire,
    conflicts: ReadonlyMap<string, OneReplyDecision>,
    first: readonly string[],
): string[] {
    const { root, entries } = repertoire;
    const named = [...conflicts.values()]
        .slice(0, NAMED_DECISIONS)
        .map(
            (decision) =>
                `${lineTo(root, decision.path)}: left as it is, ${cutMainLines(repertoire, decision)}, and the main move is ${decision.kept.san}`,
        );
    const more = conflicts.size - named.length;
    if (more > 0) named.push(`${more} more positions left as they are for a chapter's main line`);
    for (const position of first.slice(0, NAMED_DECISIONS)) {
        named.push(
            `${lineTo(root, entries.get(position)!.path)}: the first moves were left as they are`,
        );
    }
    return named;
}

/** The positions that were open, each counted once, and the ones `keep` names beyond them. */
type PositionCounts = {
    settled: number;
    pausedBefore: number;
    conflicts: number;
    byRequest: number;
    first: number;
    notOpen: number;
};

/** One line that accounts for every position that was open. */
function totalsText(
    decisions: readonly OneReplyDecision[],
    chapters: number,
    { settled, pausedBefore, conflicts, byRequest, first, notOpen }: PositionCounts,
): string {
    const moves = decisions.reduce((sum, { paused }) => sum + paused.length, 0);
    const beyond = notOpen > 0 ? `; positions keep names that were not open ${notOpen}` : "";
    return `In all: positions settled ${settled}, moves paused ${moves}, chapters to change ${chapters}, positions settled by a pause before them ${pausedBefore}; positions left for a chapter's main line ${conflicts}, left because leave names them ${byRequest}, left as first moves ${first}${beyond}.`;
}

function decidedText(
    root: TreeNode,
    decisions: readonly OneReplyDecision[],
    totals: string,
    leftOut: readonly string[],
): string {
    const named = decisions
        .slice(0, NAMED_DECISIONS)
        .map(
            ({ path, kept, paused }) =>
                `${lineTo(root, path)}: ${kept.san} kept, ${paused.join(", ") || "nothing"} paused`,
        );
    if (decisions.length > named.length)
        named.push(`${decisions.length - named.length} more positions`);
    // What the player still has to decide goes first: a long text is cut at its end.
    return fittingText([totals, ...leftOut, ...named].join("\n"));
}

/** The file in the repertoire's index, or `undefined` when that cannot be read now. */
async function indexedFile(
    atoms: Pick<Atoms, "get">,
    file: FileWorkspaceHandle,
): Promise<IndexedRepertoireFile | undefined> {
    const workspace = atoms.get(fileWorkspaceAtom);
    const snapshot = workspace && (await settledRepertoire(workspace));
    const key = fileWorkspaceKey(file);
    return snapshot?.files.find((indexed) => indexed.workspaceKey === key);
}

/**
 * `train_one_move`: which own move each position of a repertoire file keeps in training, by the
 * rules of the Repertoire panel's list. The window only decides; native code writes the marks.
 */
export async function trainOneMove(
    atoms: Pick<Atoms, "get">,
    file: FileWorkspaceHandle,
    request: TrainOneMoveRequest,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    const document = await currentRepertoireDocument(file);
    if (signal.aborted) return error("tooSlow");
    if (document.status !== "ready") {
        warnSafely(`personal Coach: trainOneMove read no document: ${document.error.message}`);
        return error("unavailable");
    }
    const { tree } = document;
    if (!tree) {
        return nothingWritten(
            document.noTree?.reason === "starts"
                ? "the file's chapters start from different positions, so they form no single tree."
                : "the file is too large to be read as one tree.",
        );
    }
    const indexed = await indexedFile(atoms, file);
    if (signal.aborted) return error("tooSlow");
    const repertoire = readRepertoire(
        { ...document, tree },
        atoms.get(confirmedRepliesAtom),
        indexed,
    );
    return request.action === "list"
        ? listPositions(repertoire, request.offset)
        : applyChoices(repertoire, request);
}
