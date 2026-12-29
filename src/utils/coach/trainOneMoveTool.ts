import { makeSan } from "chessops/san";
import type {
    ChapterPauses,
    FileWorkspaceHandle,
    PauseMove,
    PersonalToolOutcome,
    TrainOneMoveRequest,
} from "@/bindings";
import type { Atoms } from "@/state/aiTurnController";
import { confirmedRepliesAtom } from "@/state/atoms";
import { warnSafely } from "@/platform/errors";
import { currentRepertoireDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { bytes, error, fittingText, ok } from "@/utils/coach/personalToolAnswer";
import { parseSanOrUci, positionFromFen } from "@/utils/chessops";
import { formatNumberedLine } from "@/utils/format";
import {
    decideOneReply,
    firstMovePositions,
    nodesOfPausedChapters,
    type OneReplyDecision,
    type OneReplyRequest,
    type PauseChange,
    pauseChangesFor,
} from "@/utils/oneReplyTraining";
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
/** Positions one `list` names. */
export const LISTED_POSITIONS = 40;
/** Decided positions `apply` names; the rest is counted. */
const NAMED_DECISIONS = 20;
/** Chapters named beside a move. */
const NAMED_CHAPTERS = 5;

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

/** The move of one chapter at `path` as native code names it: its main-line move and the line from there. */
function moveReference(root: TreeNode, { path, paused }: PauseChange): PauseMove {
    const forked = path.findIndex((index) => index !== 0);
    const depth = forked < 0 ? path.length - 1 : forked;
    const before = getNodeAtPath(root, path.slice(0, depth));
    const line =
        forked < 0
            ? []
            : path
                  .slice(depth)
                  .map((_, step) => getNodeAtPath(root, path.slice(0, depth + step + 1)).san!);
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
};

function readRepertoire(document: TreeDocument, confirmed: readonly string[]): Repertoire {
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
    };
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
    const { root, request, entries, open, firstMoves } = repertoire;
    if (open.size === 0) {
        return ok(
            "No position has several own moves in training that the player has not confirmed.",
        );
    }
    if (offset >= open.size) return ok(`offset must be from 0 to ${open.size - 1} for this file.`);
    // Apart, as apply leaves first moves out: settled together, they would hide the positions below
    // the first moves that leave training.
    const decided = [true, false].flatMap((first) =>
        decideOneReply(root, {
            ...request,
            decides: (position) => open.has(position) && firstMoves.has(position) === first,
        }),
    );
    const main = new Map(decided.map(({ boardState, kept }) => [boardState, kept.san]));
    const page = [...open].slice(offset, offset + LISTED_POSITIONS);
    const lines = page.map((position) => {
        const entry = entries.get(position)!;
        const moves = entry.replies
            .filter((reply) => reply.trained)
            .map((reply) => {
                const holders = chaptersTraining(repertoire, position, reply.san);
                const chapters = holders.slice(0, NAMED_CHAPTERS).map((index) => index + 1);
                const more = holders.length > chapters.length ? ", …" : "";
                return `${reply.san} (${main.get(position) === reply.san ? "main, " : ""}chapter ${chapters.join(", ")}${more})`;
            });
        const note = firstMoves.has(position)
            ? "; the player's first move, left as it is unless keep names it"
            : main.has(position)
              ? ""
              : "; reached only after a move that would be paused";
        return `- ${lineTo(root, entry.path)}: ${moves.join(", ")}${note}; FEN ${entry.node.fen}`;
    });
    const end = offset + page.length;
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
    const { document, root, request, entries, open, firstMoves } = repertoire;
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
    const decisions = decideOneReply(root, {
        ...request,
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
    if (chapters.length === 0) return ok("Nothing to write: every position is settled already.");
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
        text: decidedText(repertoire, decisions, left, choices),
        chapters,
    };
}

function decidedText(
    { root, open, entries, firstMoves }: Repertoire,
    decisions: readonly OneReplyDecision[],
    left: ReadonlySet<string>,
    choices: ReadonlyMap<string, string>,
): string {
    const named = decisions
        .slice(0, NAMED_DECISIONS)
        .map(
            ({ path, kept, paused }) =>
                `${lineTo(root, path)}: ${kept.san} kept, ${paused.join(", ") || "nothing"} paused`,
        );
    if (decisions.length > named.length)
        named.push(`${decisions.length - named.length} more positions`);
    const first = [...open].filter(
        (position) => firstMoves.has(position) && !left.has(position) && !choices.has(position),
    );
    for (const position of first.slice(0, NAMED_DECISIONS)) {
        named.push(
            `${lineTo(root, entries.get(position)!.path)}: the first moves were left as they are`,
        );
    }
    return fittingText(named.join("\n"));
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
    const repertoire = readRepertoire({ ...document, tree }, atoms.get(confirmedRepliesAtom));
    return request.action === "list"
        ? listPositions(repertoire, request.offset)
        : applyChoices(repertoire, request);
}
