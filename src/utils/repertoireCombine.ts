import type { Position } from "./practicePosition";
import { isValidPositionName, normalizePositionName } from "./pgnComment";
import {
    getBoardState,
    MAX_POSITION_NAME_LENGTH,
    type TreeNode,
    type TreeState,
} from "./treeReducer";

/**
 * Combining repertoire files into one tree (O7 of the single-tree plan): which merged node each
 * chapter names, and which practice schedule each card of the new tree carries. Pure: the
 * pipeline in `createRepertoireFromPgn.ts` reads, merges, writes and reports.
 */

/** One step of a chapter's main line: the position the source game reached with it. */
type MainLineMove = { fen: string };

/** A chapter of a ticked file that was merged into the tree. */
export type PlacedChapter = {
    /** Index of its file among the run's files. */
    file: number;
    /** The chapter title (its White, else its Event header), absent when it has none. */
    title: string | undefined;
    /** The chapter's main line from its own start position. */
    mainLine: readonly MainLineMove[];
    /** The merged node the chapter's start position was anchored to. */
    anchor: TreeNode;
};

/** The main line of `game` from its root, for `PlacedChapter.mainLine`. */
export function chapterMainLine(game: TreeState): MainLineMove[] {
    const line: MainLineMove[] = [];
    for (let node = game.root.children[0]; node; node = node.children[0]) {
        line.push({ fen: node.fen });
    }
    return line;
}

/** Every node's parent in `root`, without recursion. */
function parentMap(root: TreeNode): Map<TreeNode, TreeNode> {
    const parents = new Map<TreeNode, TreeNode>();
    const stack = [root];
    while (stack.length > 0) {
        const node = stack.pop()!;
        for (const child of node.children) {
            parents.set(child, node);
            stack.push(child);
        }
    }
    return parents;
}

/** The nodes from below the root down to `chapter`'s last main-line move in the merged tree. */
function chapterPath(chapter: PlacedChapter, parents: Map<TreeNode, TreeNode>): TreeNode[] {
    const above: TreeNode[] = [];
    for (let node = chapter.anchor; parents.has(node); node = parents.get(node)!) {
        above.push(node);
    }
    const path = above.reverse();
    let node = chapter.anchor;
    for (const step of chapter.mainLine) {
        // By the position reached, so every spelling of one move (castling as O-O, e1g1 or e1h1)
        // follows the node the merger made of it.
        const target = getBoardState(step.fen);
        const next = node.children.find((child) => getBoardState(child.fen) === target);
        // The merger put every main-line move into the tree; a miss ends the line where it is.
        if (!next) break;
        path.push(next);
        node = next;
    }
    return path;
}

function sharedPrefix(a: readonly TreeNode[], b: readonly TreeNode[]): number {
    let length = 0;
    while (length < a.length && length < b.length && a[length] === b[length]) length += 1;
    return length;
}

/** `text` as a stored position name: normalised and cut to the name length, or `undefined`. */
function positionNameOf(text: string | undefined): string | undefined {
    if (text === undefined) return undefined;
    const name = normalizePositionName(
        [...normalizePositionName(text)].slice(0, MAX_POSITION_NAME_LENGTH).join(""),
    );
    return isValidPositionName(name) ? name : undefined;
}

/**
 * Names the combined tree from the chapters that were merged into it, in merge order, and
 * returns how many names it set. A node that already has a name keeps it; the root is never
 * named.
 *
 * - A chapter names the first node of its main line after the longest prefix its line (from the
 *   root) shares with the line of any other merged chapter; when its line is wholly a prefix of
 *   another, its last node. When it is the only merged chapter of the run, nothing.
 * - The name is the chapter title; a chapter without a title names nothing, except that the single
 *   merged chapter of a file takes the file's name.
 * - A file with two or more merged chapters also names the deepest position their lines share,
 *   when that is not the root, with the file's name.
 */
export function nameCombinedTree(
    root: TreeNode,
    chapters: readonly PlacedChapter[],
    fileNames: readonly string[],
): number {
    const parents = parentMap(root);
    const paths = chapters.map((chapter) => chapterPath(chapter, parents));
    const chaptersOfFile = new Map<number, number[]>();
    chapters.forEach((chapter, index) => {
        const list = chaptersOfFile.get(chapter.file) ?? [];
        list.push(index);
        chaptersOfFile.set(chapter.file, list);
    });
    let created = 0;
    const name = (node: TreeNode | undefined, text: string | undefined) => {
        const value = positionNameOf(text);
        if (!node || node === root || node.positionName !== undefined || value === undefined) {
            return;
        }
        node.positionName = value;
        created += 1;
    };

    if (chapters.length >= 2) {
        chapters.forEach((chapter, index) => {
            const path = paths[index];
            if (path.length === 0) return;
            let shared = 0;
            paths.forEach((other, otherIndex) => {
                if (otherIndex !== index) shared = Math.max(shared, sharedPrefix(path, other));
            });
            const target = shared < path.length ? path[shared] : path[path.length - 1];
            const single = chaptersOfFile.get(chapter.file)?.length === 1;
            name(target, chapter.title ?? (single ? fileNames[chapter.file] : undefined));
        });
    }

    for (const [file, indexes] of chaptersOfFile) {
        if (indexes.length < 2) continue;
        let common = paths[indexes[0]];
        for (const index of indexes.slice(1)) {
            common = common.slice(0, sharedPrefix(common, paths[index]));
        }
        if (common.length > 0) name(common[common.length - 1], fileNames[file]);
    }
    return created;
}

function reviewTime(position: Position): number | null {
    const last = (position.card as { last_review?: unknown }).last_review;
    if (last === undefined || last === null) return null;
    const time = new Date(last as string | number | Date).getTime();
    return Number.isFinite(time) ? time : null;
}

/**
 * The deck of the combined tree: for every card of `positions` (built from the new tree), the
 * schedule of the source card of the same position that was reviewed most recently; a position no
 * source has reviewed stays new. Review logs are not part of a deck and are not copied.
 */
export function carryPracticeProgress(
    positions: readonly Position[],
    sources: readonly (readonly Position[])[],
): { positions: Position[]; carried: number } {
    const latest = new Map<string, { time: number; position: Position }>();
    for (const deck of sources) {
        for (const position of deck) {
            const time = reviewTime(position);
            if (time === null) continue;
            const key = getBoardState(position.fen);
            const known = latest.get(key);
            if (!known || time > known.time) latest.set(key, { time, position });
        }
    }
    let carried = 0;
    const carriedPositions = positions.map((position) => {
        const source = latest.get(getBoardState(position.fen));
        if (!source) return position;
        carried += 1;
        return { ...position, card: { ...source.position.card } };
    });
    return { positions: carriedPositions, carried };
}
