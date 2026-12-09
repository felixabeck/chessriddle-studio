import {
    type CardStatus,
    firstPracticeCards,
    getCardStatus,
    inScopeCards,
} from "@/components/files/opening";
import { isPrefix } from "./misc";
import type { RepertoireChapterNode } from "@/state/repertoireIndex";
import type { LineMove } from "./namedPositionLines";
import { nestNamedPositions, type NestingNode } from "./namedPositionNesting";
import type { Position } from "./practicePosition";
import { getBoardState, getMemoizedBoardStateMap, type TreeNode } from "./treeReducer";

/** What lies at and below one node of a tree. */
export type SubtreeCount = {
    /** Nodes of the subtree, the node itself included. */
    nodes: number;
    /** Lines ending in the subtree: its leaves (a node without a continuation counts as one). */
    lines: number;
};

/**
 * Visits every node of `root` after all of its children, without recursion, so a 20,000-move line
 * cannot exhaust the stack.
 */
function forEachPostOrder(root: TreeNode, visit: (node: TreeNode) => void): void {
    const stack: { node: TreeNode; expanded: boolean }[] = [{ node: root, expanded: false }];
    while (stack.length > 0) {
        const frame = stack[stack.length - 1];
        if (!frame.expanded) {
            frame.expanded = true;
            for (let index = frame.node.children.length - 1; index >= 0; index -= 1) {
                stack.push({ node: frame.node.children[index], expanded: false });
            }
            continue;
        }
        stack.pop();
        visit(frame.node);
    }
}

/**
 * One post-order pass over `root` that counts, for every node, the nodes and lines at and below it.
 * Keyed by node identity, so a result belongs to the tree it was computed from.
 */
export function countSubtrees(root: TreeNode): Map<TreeNode, SubtreeCount> {
    const counts = new Map<TreeNode, SubtreeCount>();
    forEachPostOrder(root, (node) => {
        let nodes = 1;
        let lines = node.children.length === 0 ? 1 : 0;
        for (const child of node.children) {
            // Post-order: every child was counted before its parent.
            const below = counts.get(child);
            nodes += below?.nodes ?? 0;
            lines += below?.lines ?? 0;
        }
        counts.set(node, { nodes, lines });
    });
    return counts;
}

/** A move the repertoire holds at a position, and the node a click on it goes to. */
export type RepertoireMove = {
    san: string;
    /** The move's node: the current node's own child, or the child of another occurrence. */
    node: TreeNode;
    path: number[];
    /** Held only at another occurrence of the same position (a transposition). */
    transposed: boolean;
};

/**
 * The moves the repertoire holds at the position of the node at `path`, each once: the node's own
 * children in tree order (only when the node lies at or below `startPath`), then the moves held
 * only at other occurrences of the same board state at or below `startPath`, in tree order, the
 * first occurrence of each move (where a transposed position comes first, d-20261201-15).
 */
export function repertoireMovesAt(
    root: TreeNode,
    path: readonly number[],
    startPath: readonly number[] = [],
): RepertoireMove[] {
    let node = root;
    for (const index of path) {
        const child = node.children[index];
        if (!child) return [];
        node = child;
    }
    const moves: RepertoireMove[] = [];
    const seen = new Set<string>();
    const add = (owner: TreeNode, ownerPath: readonly number[], transposed: boolean) => {
        owner.children.forEach((child, index) => {
            if (child.san === null || seen.has(child.san)) return;
            seen.add(child.san);
            moves.push({ san: child.san, node: child, path: [...ownerPath, index], transposed });
        });
    };
    if (isPrefix([...startPath], [...path])) add(node, path, false);
    const occurrences =
        getMemoizedBoardStateMap(root, [...startPath])[getBoardState(node.fen)] ?? [];
    for (const occurrence of occurrences) {
        if (occurrence.node !== node) add(occurrence.node, occurrence.path, true);
    }
    return moves;
}

const subtreeCountCache = new WeakMap<TreeNode, Map<TreeNode, SubtreeCount>>();

/**
 * `countSubtrees` of `root`, computed once per tree: the notation's headings and the opening tree
 * read the same figures. A tree is never changed in place (every edit makes a new root).
 */
export function subtreeCountsFor(root: TreeNode): ReadonlyMap<TreeNode, SubtreeCount> {
    let counts = subtreeCountCache.get(root);
    if (!counts) {
        counts = countSubtrees(root);
        subtreeCountCache.set(root, counts);
    }
    return counts;
}

/** What a part of a repertoire (a node and everything below it) holds for practice. */
export type PartCount = {
    /** Lines ending in the part. */
    lines: number;
    /** Cards whose owning node (`firstPracticeCards`) lies in the part. */
    cards: number;
    /** Of those, cards due now. */
    due: number;
    /** Of those, cards never practised (or not in the deck yet). */
    unseen: number;
    /** Of those, cards practised and not due (`getCardStatus` "practiced"). */
    practiced: number;
};

export type PartCountInput = {
    /** The deck; a card's status comes from its in-scope position here. */
    positions: readonly Position[];
    now?: Date;
};

/**
 * Where the cards of `root` belong: each card's owning node (`firstPracticeCards`, the way deck
 * construction places them) with the card's board state. It depends on the tree, the colour and
 * Start only, so it is computed once per tree while the deck changes around it.
 */
export function placePracticeCards(
    root: TreeNode,
    color: "white" | "black",
    start: number[],
): Map<TreeNode, string> {
    const placed = new Map<TreeNode, string>();
    for (const card of firstPracticeCards(root, color, start)) {
        placed.set(card.frame.node, card.boardState);
    }
    return placed;
}

/**
 * Lines, cards and card states for every node of `root`, each card counted once at its owning
 * node (`placed`, from `placePracticeCards` for the same tree): one post-order pass to sum.
 */
export function countRepertoireParts(
    root: TreeNode,
    placed: ReadonlyMap<TreeNode, string>,
    { positions, now = new Date() }: PartCountInput,
): Map<TreeNode, PartCount> {
    const statusByBoardState = new Map<string, CardStatus>();
    for (const position of inScopeCards(positions)) {
        statusByBoardState.set(getBoardState(position.fen), getCardStatus(position.card, now));
    }
    const counts = new Map<TreeNode, PartCount>();
    forEachPostOrder(root, (node) => {
        const boardState = placed.get(node);
        const status =
            boardState === undefined ? undefined : (statusByBoardState.get(boardState) ?? "unseen");
        const count: PartCount = {
            lines: node.children.length === 0 ? 1 : 0,
            cards: status ? 1 : 0,
            due: status === "due" ? 1 : 0,
            unseen: status === "unseen" ? 1 : 0,
            practiced: status === "practiced" ? 1 : 0,
        };
        for (const child of node.children) {
            // Post-order: every child was counted before its parent.
            const below = counts.get(child);
            if (!below) continue;
            count.lines += below.lines;
            count.cards += below.cards;
            count.due += below.due;
            count.unseen += below.unseen;
            count.practiced += below.practiced;
        }
        counts.set(node, count);
    });
    return counts;
}

/** A named position of the tree, for the named-position list. */
export type NamedPosition = {
    node: TreeNode;
    path: number[];
    name: string;
    /** Named positions it is listed below: its indent in the list. */
    depth: number;
};

/**
 * Every named position of `root` in list order, each indented below the named position it belongs
 * to, by its own path or by a line that transposes into it (`nestNamedPositions`).
 */
export function collectNamedPositions(root: TreeNode): NamedPosition[] {
    const flat: { node: TreeNode; path: number[] }[] = [];
    const nodes: NestingNode[] = [];
    const stack: { node: TreeNode; path: number[]; parent: number }[] = [
        { node: root, path: [], parent: -1 },
    ];
    while (stack.length > 0) {
        const frame = stack.pop();
        if (!frame) break;
        const { node, path, parent } = frame;
        const index = nodes.length;
        flat.push({ node, path });
        nodes.push({
            parent,
            boardState: getBoardState(node.fen),
            hasContinuation: node.children.length > 0,
            name: node.positionName,
        });
        for (let child = node.children.length - 1; child >= 0; child -= 1) {
            stack.push({ node: node.children[child], path: [...path, child], parent: index });
        }
    }
    return nestNamedPositions(nodes).map(({ index, depth }) => ({
        node: flat[index].node,
        path: flat[index].path,
        name: nodes[index].name!,
        depth,
    }));
}

/**
 * A named position of an indexed tree, as the Library card lists it. It lives here, not beside the
 * layout tag the entry loads, so the nesting rule stays out of the entry bundle.
 */
export type IndexedNamedPosition = {
    /** Child-index path from the root. */
    path: number[];
    boardState: string;
    name: string;
    /** Its moves from the chapter's start, each ply anchored to the chapter's start position. */
    line: () => readonly LineMove[];
    /** Named positions it is listed below: its indent. */
    depth: number;
    /** Lines ending at or below it (its leaves). */
    lines: number;
};

/**
 * Every named position of an indexed tree (`nodes` in pre-order with parent indices) in list order,
 * nested as `nestNamedPositions` decides, with its line count.
 */
export function indexedNamedPositions(
    nodes: readonly RepertoireChapterNode[],
): IndexedNamedPosition[] {
    const lines = new Array<number>(nodes.length).fill(0);
    // Pre-order puts every child after its parent, so a backward pass sums children first.
    for (let index = nodes.length - 1; index >= 0; index -= 1) {
        if (lines[index] === 0) lines[index] = 1;
        const parent = nodes[index].parent;
        if (parent >= 0) lines[parent] += lines[index];
    }
    return nestNamedPositions(nodes).map(({ index, depth }) => {
        const node = nodes[index];
        return {
            path: node.path,
            boardState: node.boardState,
            name: node.name!,
            line: () => indexedLine(nodes, index),
            depth,
            lines: lines[index],
        };
    });
}

/**
 * The moves from the chapter's start to `nodes[index]`, following the parent indices. Pre-order
 * puts every parent before its child, so the walk only ever steps to a smaller index and ends.
 */
function indexedLine(nodes: readonly RepertoireChapterNode[], index: number): LineMove[] {
    const line: LineMove[] = [];
    for (let at = index; at >= 0 && at < nodes.length; ) {
        const { san, halfMoves, parent } = nodes[at];
        if (san !== null) line.push({ san, halfMoves });
        if (parent >= at) break;
        at = parent;
    }
    return line.reverse();
}

/** The moves from `root` along `path`, each with the ply it completes. */
export function lineAlong(root: TreeNode, path: readonly number[]): LineMove[] {
    const line: LineMove[] = [];
    let node = root;
    for (const index of path) {
        const child = node.children[index];
        if (!child) break;
        if (child.san !== null) line.push({ san: child.san, halfMoves: child.halfMoves });
        node = child;
    }
    return line;
}

/**
 * The cards of the part below `partPath` (the node itself included): every card whose owning node
 * (`firstPracticeCards`) lies there, by board state. The same cards `countRepertoireParts` counts
 * for that node.
 */
export function partCardKeys(
    root: TreeNode,
    color: "white" | "black",
    start: number[],
    partPath: number[],
): Set<string> {
    const keys = new Set<string>();
    for (const card of firstPracticeCards(root, color, start)) {
        if (isPrefix(partPath, card.frame.position)) keys.add(card.boardState);
    }
    return keys;
}
