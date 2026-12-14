import { getVariationLine } from "@/utils/chess";
import { getNodeAtPath, type TreeNode } from "@/utils/treeReducer";
import type { ReadLine, TreeStoreState } from "./tree";

/*
 * The position on the board of a tree tab. In Read, moves the repertoire does not hold are shown
 * beside the document (row 75, `TreeStoreState.readLine`): the board, the engine and the Coach
 * follow them, while `root` and `position` stay the document and its cursor.
 */

/** The trial move shown on the board, or `null` when the board shows a node of the document. */
export function shownTrialNode(state: Pick<TreeStoreState, "readLine">): TreeNode | null {
    const line = state.readLine;
    return line && line.ply > 0 ? line.nodes[line.ply - 1] : null;
}

/** The node on the board: the shown trial move, else the document node at the cursor. */
export function shownNode(state: Pick<TreeStoreState, "root" | "position" | "readLine">): TreeNode {
    return shownTrialNode(state) ?? getNodeAtPath(state.root, state.position);
}

/** A tree and a path to the node on the board, for the engine, the Coach and the board's line. */
export type ShownTree = { root: TreeNode; position: number[] };

const shownTrees = new WeakMap<ReadLine, { root: TreeNode; ply: number; tree: ShownTree }>();

/**
 * The document with the shown trial moves as a new last line below their anchor, and the path to
 * the last of them; the store's own `root` and `position` when no trial move is shown. A value
 * for display only: it is never installed in the store and never saved.
 */
export function shownTree(
    state: Pick<TreeStoreState, "root" | "position" | "readLine">,
): ShownTree {
    const line = state.readLine;
    if (!line || line.ply === 0) return { root: state.root, position: state.position };
    const cached = shownTrees.get(line);
    if (cached && cached.root === state.root && cached.ply === line.ply) return cached.tree;
    let chain: TreeNode | undefined;
    for (const node of line.nodes.slice(0, line.ply).reverse()) {
        chain = { ...node, children: chain ? [chain] : [] };
    }
    const graft = (node: TreeNode, depth: number): TreeNode =>
        depth === line.anchor.length
            ? { ...node, children: [...node.children, chain!] }
            : {
                  ...node,
                  children: node.children.map((child, index) =>
                      index === line.anchor[depth] ? graft(child, depth + 1) : child,
                  ),
              };
    const anchorNode = getNodeAtPath(state.root, line.anchor);
    const tree: ShownTree = {
        root: graft(state.root, 0),
        position: [
            ...line.anchor,
            anchorNode.children.length,
            ...Array.from({ length: line.ply - 1 }, () => 0),
        ],
    };
    shownTrees.set(line, { root: state.root, ply: line.ply, tree });
    return tree;
}

/** The UCI moves from the start to the node on the board (`getVariationLine` of `shownTree`). */
export function shownLine(state: Pick<TreeStoreState, "root" | "position" | "readLine">): string[] {
    const tree = shownTree(state);
    return getVariationLine(tree.root, tree.position);
}
