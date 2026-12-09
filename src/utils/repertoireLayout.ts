import type { RepertoireChapterNode } from "@/state/repertoireIndex";
import type { GameHeaders } from "@/utils/treeReducer";

/**
 * The single-tree repertoire kind (decision T3 of the single-tree plan): a header tag of the game,
 * `[RepertoireLayout "tree"]`, carried through `headers.other` like any unknown tag, so it travels
 * with the PGN and is covered by the file's revision.
 */
const REPERTOIRE_LAYOUT_TAG = "RepertoireLayout";
const SINGLE_TREE_LAYOUT = "tree";

/** The game's `RepertoireLayout` tag as written, or `undefined` when it has none. */
export function repertoireLayoutOf(headers: Pick<GameHeaders, "other">): string | undefined {
    return headers.other?.[REPERTOIRE_LAYOUT_TAG];
}

/** `headers` marked as the one game of a single-tree repertoire. */
export function withSingleTreeLayout(headers: GameHeaders): GameHeaders {
    return {
        ...headers,
        other: { ...headers.other, [REPERTOIRE_LAYOUT_TAG]: SINGLE_TREE_LAYOUT },
    };
}

/**
 * Whether a file is a single-tree repertoire: its type is repertoire, it holds exactly one game and
 * that game's tag reads exactly `tree`. In every other case, any other tag value included, it is a
 * chapter repertoire; nothing is rewritten to repair a mismatch, so a second game that still
 * reaches the file only turns it back into a chapter repertoire and loses nothing.
 */
export function isSingleTreeRepertoire({
    type,
    games,
    layout,
}: {
    type: string;
    games: number;
    layout: string | undefined;
}): boolean {
    return type === "repertoire" && games === 1 && layout === SINGLE_TREE_LAYOUT;
}

/** The name of the nearest named node at or above `index` in `nodes`, or `undefined`. */
export function nearestPositionName(
    nodes: readonly RepertoireChapterNode[],
    index: number,
): string | undefined {
    for (let at = index; at >= 0 && at < nodes.length; at = nodes[at].parent) {
        const node = nodes[at];
        // The root never carries a name (O1).
        if (node.parent < 0) return undefined;
        if (node.name !== undefined) return node.name;
    }
    return undefined;
}
