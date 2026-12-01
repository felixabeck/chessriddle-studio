import type { TreeNode } from "./treeReducer";

/** What lies at and below one node of a tree. */
export type SubtreeCount = {
    /** Nodes of the subtree, the node itself included. */
    nodes: number;
    /** Lines ending in the subtree: its leaves (a node without a continuation counts as one). */
    lines: number;
};

/**
 * One iterative post-order pass over `root` that counts, for every node, the nodes and lines at and
 * below it. Keyed by node identity, so a result belongs to the tree it was computed from.
 */
export function countSubtrees(root: TreeNode): Map<TreeNode, SubtreeCount> {
    const counts = new Map<TreeNode, SubtreeCount>();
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
        let nodes = 1;
        let lines = frame.node.children.length === 0 ? 1 : 0;
        for (const child of frame.node.children) {
            // Post-order: every child was counted before its parent.
            const below = counts.get(child);
            nodes += below?.nodes ?? 0;
            lines += below?.lines ?? 0;
        }
        counts.set(frame.node, { nodes, lines });
    }
    return counts;
}
