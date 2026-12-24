import type { Score } from "@/bindings";
import type { TreeNode } from "@/utils/treeReducer";

/**
 * The live engine's latest evaluation of positions in a tab's game, by `engineScoreKey`, oldest
 * write first. View-only and kept beside the tree, never in it: a score is no edit, so it must not
 * give the tree a new `root` (f-20261224-02). It never marks the tab unsaved and is never
 * serialized into the PGN (f-20261115-24).
 */
export type EngineScores = Readonly<Record<string, Score>>;

/** Neither a FEN nor a SAN contains it. */
export const KEY_SEPARATOR = ">";

/**
 * Characters all keys of one tab may hold together; the oldest entries go first. Every position of
 * a 600-ply game fits, longer than the longest tournament game.
 */
export const MAX_ENGINE_SCORE_KEY_CHARS = 1_000_000;

type MoveNode = Pick<TreeNode, "fen" | "san">;

/**
 * The key of the last node of `line`, the nodes from the root on: the start position and the moves
 * played. A path would name another line after a delete or promote, and an edit replaces the node
 * objects. The moves are SAN: castling has two UCI spellings, and nodes hold either.
 */
export function engineScoreKey(line: readonly MoveNode[]): string {
    return line
        .map((node, index) => (index === 0 ? node.fen : (node.san ?? "")))
        .join(KEY_SEPARATOR);
}

/** The key of the node at `position` in the tree, or of the last one before a step that is gone. */
export function engineScoreKeyAt(root: TreeNode, position: readonly number[]): string {
    const line = [root];
    for (const index of position) {
        const child = line[line.length - 1].children[index];
        if (!child) break;
        line.push(child);
    }
    return engineScoreKey(line);
}

/** `scores` without its oldest entries where the keys exceed the bound. */
export function boundEngineScores(scores: EngineScores): EngineScores {
    const entries = Object.entries(scores);
    let chars = 0;
    let first = entries.length;
    while (first > 0 && chars + entries[first - 1][0].length <= MAX_ENGINE_SCORE_KEY_CHARS) {
        first -= 1;
        chars += entries[first][0].length;
    }
    return first === 0 ? scores : Object.fromEntries(entries.slice(first));
}

/** `scores` with `score` as the newest entry. */
export function withEngineScore(
    scores: EngineScores | undefined,
    key: string,
    score: Score,
): EngineScores {
    const { [key]: _replaced, ...others } = scores ?? {};
    return boundEngineScores({ ...others, [key]: score });
}

/** `scores` without the entries under `keys`. */
export function withoutEngineScores(
    scores: EngineScores | undefined,
    keys: ReadonlySet<string>,
): EngineScores | undefined {
    if (!scores) return undefined;
    return Object.fromEntries(Object.entries(scores).filter(([key]) => !keys.has(key)));
}
