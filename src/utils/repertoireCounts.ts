import {
    type CardStatus,
    firstPracticeCards,
    getCardStatus,
    inScopeCards,
} from "@/components/files/opening";
import { isPrefix } from "./misc";
import type { Position } from "./practicePosition";
import { getBoardState, type TreeNode } from "./treeReducer";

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
    color: "white" | "black";
    /** The tree's Start path; cards outside it are no cards. */
    start: number[];
    /** The deck; a card's status comes from its in-scope position here. */
    positions: readonly Position[];
    now?: Date;
};

/**
 * Lines, cards and card states for every node of `root`, each card counted once at its owning
 * node: one pass to place the cards the way deck construction does, one post-order pass to sum.
 */
export function countRepertoireParts(
    root: TreeNode,
    { color, start, positions, now = new Date() }: PartCountInput,
): Map<TreeNode, PartCount> {
    const statusByBoardState = new Map<string, CardStatus>();
    for (const position of inScopeCards(positions)) {
        statusByBoardState.set(getBoardState(position.fen), getCardStatus(position.card, now));
    }
    const owned = new Map<TreeNode, CardStatus>();
    for (const card of firstPracticeCards(root, color, start)) {
        owned.set(card.frame.node, statusByBoardState.get(card.boardState) ?? "unseen");
    }

    const counts = new Map<TreeNode, PartCount>();
    forEachPostOrder(root, (node) => {
        const status = owned.get(node);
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
    /** Named positions above it on its path: its indent in the list. */
    depth: number;
};

/** Every named position of `root` in tree order, with its nesting below other named positions. */
export function collectNamedPositions(root: TreeNode): NamedPosition[] {
    const named: NamedPosition[] = [];
    const stack: { node: TreeNode; path: number[]; depth: number }[] = [];
    for (let index = root.children.length - 1; index >= 0; index -= 1) {
        stack.push({ node: root.children[index], path: [index], depth: 0 });
    }
    while (stack.length > 0) {
        const frame = stack.pop();
        if (!frame) break;
        const { node, path, depth } = frame;
        const name = node.positionName;
        if (name !== undefined) named.push({ node, path, name, depth });
        const childDepth = name !== undefined ? depth + 1 : depth;
        for (let index = node.children.length - 1; index >= 0; index -= 1) {
            stack.push({ node: node.children[index], path: [...path, index], depth: childDepth });
        }
    }
    return named;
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
