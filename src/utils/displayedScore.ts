import type { Score } from "@/bindings";
import { type EngineScores, KEY_SEPARATOR } from "@/utils/engineScores";
import type { TreeNode } from "@/utils/treeReducer";

// Beside `engineScores.ts` rather than in it: only the lazily loaded board views resolve scores, and
// the store's half is in the entry bundle.

type NodeScores = ReadonlyMap<TreeNode, Score>;
const resolvedScores = new WeakMap<EngineScores, { root: TreeNode; nodes: NodeScores }>();

/** The nodes of the tree that have a live score; the last tree asked for is remembered. */
function nodeScores(root: TreeNode, scores: EngineScores): NodeScores {
    const cached = resolvedScores.get(scores);
    if (cached?.root === root) return cached.nodes;
    // Lines share their beginnings, so each prefix is looked up once. A PGN can hold the same move
    // twice beside each other; both nodes are the same position.
    const found = new Map<string, readonly TreeNode[]>([[root.fen, [root]]]);
    const nodesAt = (key: string): readonly TreeNode[] => {
        const suffixes: string[] = [];
        let known = key;
        while (!found.has(known)) {
            const end = known.lastIndexOf(KEY_SEPARATOR);
            // Another start position.
            if (end === -1) return [];
            suffixes.push(known.slice(end + 1));
            known = known.slice(0, end);
        }
        let nodes = found.get(known)!;
        for (const san of suffixes.reverse()) {
            nodes = nodes.flatMap((node) => node.children.filter((child) => child.san === san));
            known += KEY_SEPARATOR + san;
            found.set(known, nodes);
        }
        return nodes;
    };
    const nodes = new Map<TreeNode, Score>();
    for (const [key, score] of Object.entries(scores)) {
        for (const node of nodesAt(key)) nodes.set(node, score);
    }
    resolvedScores.set(scores, { root, nodes });
    return nodes;
}

/**
 * The evaluation to show for `node` of the tree `root`: the live engine's when present, otherwise
 * the game's.
 */
export function displayedScore(
    root: TreeNode,
    scores: EngineScores | undefined,
    node: TreeNode,
): Score | null {
    return (scores && nodeScores(root, scores).get(node)) ?? node.score;
}
