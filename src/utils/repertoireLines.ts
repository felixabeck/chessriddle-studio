import { hasMistakeNag } from "./annotation";
import { confirmationKey } from "@/state/repertoireConfirmations";
import { turnFromFen } from "./chessops";
import { isPrefix } from "./misc";
import type { LineMove } from "./namedPositionLines";
import {
    lineAlong,
    repertoireMovesAt,
    subtreeCountsFor,
    type RepertoireMove,
} from "./repertoireCounts";
import {
    boardStateAfterMove,
    getBoardState,
    getMemoizedBoardStateMap,
    getNodeAtPath,
    getResolvedPathLength,
    repertoireNodeSet,
    trainedNodes,
    type TreeNode,
} from "./treeReducer";

/** The whole tree: the moves held anywhere, before or outside Start too. */
const WHOLE_TREE: readonly number[] = [];

/**
 * The moves the Repertoire table lists at the position `path`: every move the tree holds there, on
 * either turn and also before or outside Start (d-20261202-87). With the position inside Start a
 * move held inside Start comes first (its coverage, lines and click stay inside Start); an
 * occurrence outside Start only adds the moves Start does not hold.
 */
export function tableMovesAt(
    root: TreeNode,
    path: readonly number[],
    startPath: readonly number[],
): RepertoireMove[] {
    const wholeTree = repertoireMovesAt(root, path, WHOLE_TREE);
    if (startPath.length === 0 || !isPrefix([...startPath], [...path])) return wholeTree;
    const insideStart = repertoireMovesAt(root, path, startPath);
    const held = new Set(insideStart.map((move) => move.san));
    return [...insideStart, ...wholeTree.filter((move) => !held.has(move.san))];
}

/**
 * At a position `path` where `color`'s opponent is to move, the moves among `sans` that the tree
 * holds no node of there but that lead into a position standing in the tree after another move
 * order (f-20261212-13); none at `color`'s own turn, where coverage counts only the replies the tree
 * holds (d-20261212-09). Each comes with that position's first occurrence in tree order
 * (d-20261201-15) as the node a click goes to. With the position inside Start an occurrence inside
 * Start is taken, as coverage counts only those; otherwise, or when Start holds none, the first
 * occurrence in the whole tree. A position held only below an own move marked as a mistake is not
 * held (`repertoireNodeSet`), as in the coverage.
 */
export function transposingMovesAt(
    root: TreeNode,
    path: readonly number[],
    startPath: readonly number[],
    color: "white" | "black",
    sans: Iterable<string>,
): RepertoireMove[] {
    if (getResolvedPathLength(root, [...path]) !== path.length) return [];
    const node = getNodeAtPath(root, [...path]);
    if (turnFromFen(node.fen) === color) return [];
    const held = new Set(tableMovesAt(root, path, startPath).map((move) => move.san));
    const insideStart =
        startPath.length > 0 && isPrefix([...startPath], [...path])
            ? getMemoizedBoardStateMap(root, [...startPath])
            : undefined;
    const wholeTree = getMemoizedBoardStateMap(root, [...WHOLE_TREE]);
    const nodes = repertoireNodeSet(root, color);
    const inRepertoire = (place: { node: TreeNode }) => nodes.has(place.node);
    const moves: RepertoireMove[] = [];
    for (const san of sans) {
        if (held.has(san)) continue;
        const after = boardStateAfterMove(node.fen, san);
        if (after === null) continue;
        const occurrence =
            insideStart?.[after]?.find(inRepertoire) ?? wholeTree[after]?.find(inRepertoire);
        if (!occurrence) continue;
        held.add(san);
        moves.push({ san, node: occurrence.node, path: occurrence.path, transposed: true });
    }
    return moves;
}

/**
 * The first moves of the lines from the position `path`: the table's moves, without a move whose
 * node lies on the path itself (a repetition reaches the position again below one of its
 * ancestors) and without a move whose node lies below another listed move. The remaining moves'
 * subtrees are disjoint and never contain the position's node or an ancestor of it.
 */
export function lineFirstMoves(
    root: TreeNode,
    path: readonly number[],
    startPath: readonly number[],
): RepertoireMove[] {
    const offPath = tableMovesAt(root, path, startPath).filter(
        (move) => !isPrefix(move.path, [...path]),
    );
    return offPath.filter(
        (move) => !offPath.some((other) => other !== move && isPrefix(other.path, move.path)),
    );
}

/** One line from a position: a path from one of its first moves down to a leaf. */
export type RepertoireLine = {
    /** The leaf's path: the line's identity (first-move subtrees are disjoint). */
    key: string;
    leafPath: number[];
    /** The leaf's node (a line's own folder and card positions are read along its path). */
    leaf: TreeNode;
    first: RepertoireMove;
    /** Moves from the first move to the leaf, both included. */
    moves: number;
    /** The deepest named position on the whole path from the root to the leaf. */
    name?: string;
    /** The leaf's position goes on elsewhere in the tree (a transposition). */
    continues: boolean;
};

/**
 * Every line from the position `path`, in tree order: the own moves' lines, then the transposed
 * ones, each move's leaves depth first. One pass over the subtrees below the first moves.
 */
export function linesFrom(
    root: TreeNode,
    path: readonly number[],
    startPath: readonly number[],
): RepertoireLine[] {
    const occurrences = getMemoizedBoardStateMap(root, []);
    // A move of another occurrence goes on from the leaf's position; a move back along the leaf's
    // own path (a repetition) does not.
    const continuesElsewhere = (leaf: TreeNode, leafPath: number[]) =>
        (occurrences[getBoardState(leaf.fen)] ?? []).some((occurrence) =>
            occurrence.node.children.some(
                (_, index) => !isPrefix([...occurrence.path, index], leafPath),
            ),
        );
    const lines: RepertoireLine[] = [];
    for (const first of lineFirstMoves(root, path, startPath)) {
        const nameAbove = deepestNameAbove(root, first.path);
        const stack: { node: TreeNode; path: number[]; name?: string }[] = [
            { node: first.node, path: first.path, name: first.node.positionName ?? nameAbove },
        ];
        while (stack.length > 0) {
            const frame = stack.pop()!;
            const { node } = frame;
            if (node.children.length === 0) {
                lines.push({
                    key: frame.path.join("."),
                    leafPath: frame.path,
                    leaf: node,
                    first,
                    moves: frame.path.length - first.path.length + 1,
                    name: frame.name,
                    continues: continuesElsewhere(node, frame.path),
                });
                continue;
            }
            for (let index = node.children.length - 1; index >= 0; index -= 1) {
                const child = node.children[index];
                stack.push({
                    node: child,
                    path: [...frame.path, index],
                    name: child.positionName ?? frame.name,
                });
            }
        }
    }
    return lines;
}

/** The deepest name on the path from the root down to the parent of the node at `path`. */
function deepestNameAbove(root: TreeNode, path: readonly number[]): string | undefined {
    let name: string | undefined;
    let node = root;
    for (const index of path.slice(0, -1)) {
        node = node.children[index];
        if (!node) break;
        if (node.positionName !== undefined) name = node.positionName;
    }
    return name;
}

/**
 * The moves of `line` from its first move to its leaf, numbered from the position the line is
 * listed at (`fromHalfMoves`, that node's ply): a transposed line keeps the numbers of here, not
 * those of the move order the tree holds it in (d-20261202-87).
 */
export function lineMovesFromHere(
    root: TreeNode,
    line: RepertoireLine,
    fromHalfMoves: number,
): LineMove[] {
    return lineAlong(root, line.leafPath)
        .slice(line.first.path.length - 1)
        .map((move, index) => ({ san: move.san, halfMoves: fromHalfMoves + 1 + index }));
}

/** What deleting a selection of lines removes. */
export type LineDeletion = {
    /** The highest nodes all of whose lines are selected: the subtrees to remove. */
    paths: number[][];
    /** Selected lines. */
    lines: number;
    /** Nodes in the removed subtrees. */
    moves: number;
    /** Selected lines whose first move is held after another move order. */
    transposed: number;
};

/**
 * The subtrees that deleting `selected` (lines of one `linesFrom` result of `root`) removes: for
 * each selected line the highest node on it, from its first move down, all of whose lines are
 * selected. Never a node above a line's first move, so never the position's node or an ancestor.
 */
export function lineDeletion(
    root: TreeNode,
    lines: readonly RepertoireLine[],
    selected: ReadonlySet<string>,
): LineDeletion {
    const counts = subtreeCountsFor(root);
    const chosen = lines.filter((line) => selected.has(line.key));
    // Selected lines below each node from a first move down, keyed by the node's path.
    const selectedBelow = new Map<string, number>();
    for (const line of chosen) {
        for (let depth = line.first.path.length; depth <= line.leafPath.length; depth += 1) {
            const key = line.leafPath.slice(0, depth).join(".");
            selectedBelow.set(key, (selectedBelow.get(key) ?? 0) + 1);
        }
    }
    const roots = new Map<string, number[]>();
    let moves = 0;
    for (const line of chosen) {
        let node: TreeNode = line.first.node;
        for (let depth = line.first.path.length; depth <= line.leafPath.length; depth += 1) {
            if (depth > line.first.path.length) node = node.children[line.leafPath[depth - 1]];
            const path = line.leafPath.slice(0, depth);
            const key = path.join(".");
            const below = counts.get(node);
            if (below && selectedBelow.get(key) === below.lines) {
                if (!roots.has(key)) {
                    roots.set(key, path);
                    moves += below.nodes;
                }
                break;
            }
        }
    }
    return {
        paths: [...roots.values()],
        lines: chosen.length,
        moves,
        transposed: chosen.filter((line) => line.first.transposed).length,
    };
}

/** An own reply held at a position, where a click on it goes. */
export type HeldReply = {
    san: string;
    node: TreeNode;
    path: number[];
    /** In training at one of the places that hold it at least. */
    trained: boolean;
};

/** A position where the repertoire holds several own replies. */
export type SeveralRepliesEntry = {
    /** `confirmationKey` of the position and its replies. */
    key: string;
    /** The first occurrence in tree order (d-20261201-15). */
    path: number[];
    node: TreeNode;
    /** Its own replies, each once, first occurrence first; never one marked ?, ?? or ?!. */
    replies: HeldReply[];
    /** The deepest named position on the path from the root to the position, the position too. */
    name?: string;
};

/** Whether several of the entry's moves are in training, so practice asks and accepts more than one. */
export function trainsSeveral(entry: SeveralRepliesEntry): boolean {
    return entry.replies.filter((reply) => reply.trained).length > 1;
}

/** Whether the entry still asks for a choice: several moves in training the player did not confirm. */
export function isOpenEntry(entry: SeveralRepliesEntry, confirmed: ReadonlySet<string>): boolean {
    return trainsSeveral(entry) && !confirmed.has(entry.key);
}

/**
 * Every position of `root` where `color` is to move and the tree holds two or more own replies,
 * over all occurrences of the position in the repertoire (`repertoireNodeSet`: a reply marked ?, ?? or
 * ?! is a "why not" line, and neither it nor a position below it counts, d-20261202-79). One entry
 * per position at its first such occurrence, in tree order. A paused reply stays in the entry, not
 * `trained`; `inactive` nodes are not trained either (`nodesOfPausedChapters`).
 */
export function severalReplies(
    root: TreeNode,
    color: "white" | "black",
    inactive?: ReadonlySet<TreeNode>,
): SeveralRepliesEntry[] {
    const entries: SeveralRepliesEntry[] = [];
    const held = repertoireNodeSet(root, color);
    const trained = new Set<TreeNode>();
    for (const { node } of trainedNodes(root, color)) if (!inactive?.has(node)) trained.add(node);
    for (const [boardState, places] of Object.entries(getMemoizedBoardStateMap(root, []))) {
        const occurrences = places.filter((place) => held.has(place.node));
        const replies: HeldReply[] = [];
        const seen = new Map<string, HeldReply>();
        for (const occurrence of occurrences) {
            occurrence.node.children.forEach((child, index) => {
                if (child.san === null || hasMistakeNag(child.nags)) return;
                const known = seen.get(child.san);
                if (known) {
                    known.trained ||= trained.has(child);
                    return;
                }
                const reply = {
                    san: child.san,
                    node: child,
                    path: [...occurrence.path, index],
                    trained: trained.has(child),
                };
                seen.set(child.san, reply);
                replies.push(reply);
            });
        }
        if (replies.length < 2) continue;
        const first = occurrences[0];
        if (turnFromFen(first.node.fen) !== color) continue;
        entries.push({
            key: confirmationKey(
                boardState,
                replies.map((reply) => reply.san),
            ),
            path: first.path,
            node: first.node,
            replies,
            name: first.node.positionName ?? deepestNameAbove(root, first.path),
        });
    }
    return entries;
}
