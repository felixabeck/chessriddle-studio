import type { RepertoireChapterNode } from "@/state/repertoireIndex";
import type { LineMove } from "@/utils/namedPositionLines";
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

/** A named position of an indexed tree, as the Library card lists it. */
export type IndexedNamedPosition = {
    /** Child-index path from the root. */
    path: number[];
    boardState: string;
    name: string;
    /** Its moves from the chapter's start, each ply anchored to the chapter's start position. */
    line: () => readonly LineMove[];
    /** Named positions above it on its path: its indent. */
    depth: number;
    /** Lines ending at or below it (its leaves). */
    lines: number;
};

/**
 * Every named position of an indexed tree (`nodes` in pre-order with parent indices) in tree
 * order, with its nesting and line count. Two linear passes, no recursion.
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
    const depth = new Array<number>(nodes.length).fill(0);
    const named: IndexedNamedPosition[] = [];
    for (let index = 0; index < nodes.length; index += 1) {
        const node = nodes[index];
        const parent = node.parent;
        // A stray name on the root is neither listed nor counted as an ancestor.
        const parentNamed =
            parent >= 0 && nodes[parent].parent >= 0 && nodes[parent].name !== undefined;
        const above = parent >= 0 ? depth[parent] + (parentNamed ? 1 : 0) : 0;
        depth[index] = above;
        // The root never carries a name (O1); a stray one is not listed.
        if (node.name === undefined || parent < 0) continue;
        named.push({
            path: node.path,
            boardState: node.boardState,
            name: node.name,
            line: () => indexedLine(nodes, index),
            depth: above,
            lines: lines[index],
        });
    }
    return named;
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
