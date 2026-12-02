import type { Position } from "./practicePosition";
import { isValidPositionName, normalizePositionName } from "./pgnComment";
import { hasMistakeNag } from "./annotation";
import { isUserToMove } from "./practiceScope";
import {
    getBoardState,
    MAX_POSITION_NAME_LENGTH,
    practiceCardNodes,
    type TreeNode,
    type TreeState,
    treeIterator,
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
    /**
     * The chapter's comment before its first move, held back from the combined root
     * (`placeChapterComments`); absent when it has none or it stayed on its anchor.
     */
    comment?: string;
    /** The replies the chapter itself plays (`chapterMainReplies`), for `keepTrainedReplies`. */
    mainReplies?: readonly MainReply[];
};

/** A reply a chapter plays at one of its positions, both by board state. */
export type MainReply = { position: string; reply: string };

/**
 * The replies `game` plays for `color`: at the first occurrence in tree order of each position
 * with `color` to move, its first reply. The game's root counts (a chapter from another start
 * position anchors below the combined root); the game's Start is ignored.
 */
export function chapterMainReplies(game: TreeState, color: "white" | "black"): MainReply[] {
    const replies: MainReply[] = [];
    const seen = new Set<string>();
    for (const { node } of treeIterator(game.root)) {
        const reply = node.children[0];
        if (!reply || !isUserToMove(node.halfMoves, color)) continue;
        const position = getBoardState(node.fen);
        if (seen.has(position)) continue;
        seen.add(position);
        replies.push({ position, reply: getBoardState(reply.fen) });
    }
    return replies;
}

/**
 * Keeps, in the combined tree, every reply some chapter played (`PlacedChapter.mainReplies`) that
 * stands beside the tree's answer at a card node (`practiceCardNodes`, never the root): it gets the
 * keep mark and loses a review mark, so practice accepts it as it did in its file. A mistake
 * (`hasMistakeNag`) is never kept. Returns how many replies it kept.
 */
export function keepTrainedReplies(
    root: TreeNode,
    chapters: readonly PlacedChapter[],
    color: "white" | "black",
): number {
    const trained = new Map<string, Set<string>>();
    for (const chapter of chapters) {
        for (const { position, reply } of chapter.mainReplies ?? []) {
            const replies = trained.get(position) ?? new Set<string>();
            replies.add(reply);
            trained.set(position, replies);
        }
    }
    let kept = 0;
    for (const { node, boardState } of practiceCardNodes(root, color, [])) {
        const replies = trained.get(boardState);
        if (!replies) continue;
        node.children.forEach((child, index) => {
            if (index === 0 || child.keepBoth || hasMistakeNag(child.nags)) return;
            if (!replies.has(getBoardState(child.fen))) return;
            child.keepBoth = true;
            delete child.reviewMark;
            kept += 1;
        });
    }
    return kept;
}

/** The main line of `game` from its root, for `PlacedChapter.mainLine`. */
export function chapterMainLine(game: TreeState): MainLineMove[] {
    const line: MainLineMove[] = [];
    for (let node = game.root.children[0]; node; node = node.children[0]) {
        line.push({ fen: node.fen });
    }
    return line;
}

/** Characters after which a prefix shared by every file name may be cut. */
const LABEL_PREFIX_END = /^(.*[_\-–:.]\s*)/u;

/**
 * File labels without the leading text all of them share ("Weiß_Caro Kann", "Weiß_Bird" →
 * "Caro Kann", "Bird"). Cut only after `_ - – : .` (a cut at a space would turn "Caro Kann" and
 * "Caro Advance" into "Kann" and "Advance"), and only when every label keeps some text. One label
 * is returned unchanged.
 */
export function shortenFileLabels(labels: readonly string[]): string[] {
    if (labels.length < 2) return [...labels];
    let shared = labels[0];
    for (const label of labels) {
        let length = 0;
        while (
            length < shared.length &&
            length < label.length &&
            shared[length] === label[length]
        ) {
            length += 1;
        }
        shared = shared.slice(0, length);
    }
    const cut = LABEL_PREFIX_END.exec(shared)?.[1];
    if (!cut) return [...labels];
    const shortened = labels.map((label) => label.slice(cut.length).trim());
    return shortened.some((label) => label === "") ? [...labels] : shortened;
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

/** Where the chapters of a run lie in the merged tree, and which name each chapter carries. */
type ChapterLayout = {
    paths: TreeNode[][];
    /** For every node on a chapter's path, the chapters whose paths pass through it. */
    passing: Map<TreeNode, number[]>;
    /** The chapter's group name (`nameCombinedTree`), absent for a chapter that names nothing. */
    groupNames: (string | undefined)[];
    /** The indexes of each file's merged chapters, in merge order. */
    chaptersOfFile: Map<number, number[]>;
};

function chapterLayout(
    root: TreeNode,
    chapters: readonly PlacedChapter[],
    fileNames: readonly string[],
): ChapterLayout {
    const parents = parentMap(root);
    const paths = chapters.map((chapter) => chapterPath(chapter, parents));
    const passing = new Map<TreeNode, number[]>();
    paths.forEach((path, index) => {
        for (const node of path) {
            const list = passing.get(node) ?? [];
            list.push(index);
            passing.set(node, list);
        }
    });
    const chaptersOfFile = new Map<number, number[]>();
    chapters.forEach((chapter, index) => {
        const list = chaptersOfFile.get(chapter.file) ?? [];
        list.push(index);
        chaptersOfFile.set(chapter.file, list);
    });
    const groupNames = chapters.map((chapter) =>
        positionNameOf(
            chapter.title ??
                (chaptersOfFile.get(chapter.file)!.length === 1
                    ? fileNames[chapter.file]
                    : undefined),
        ),
    );
    return { paths, passing, groupNames, chaptersOfFile };
}

/** The first node of `path` that only chapters accepted by `belongs` pass through. */
function firstOwnNode(
    layout: ChapterLayout,
    path: readonly TreeNode[],
    belongs: (chapter: number) => boolean,
): TreeNode | undefined {
    return path.find((node) => layout.passing.get(node)!.every(belongs));
}

/**
 * The node `chapter`'s group name goes on: the first node of its main line that only chapters of
 * its group pass through, else its last node; `undefined` for a chapter without moves or without
 * a group name.
 */
function groupNode(layout: ChapterLayout, chapter: number): TreeNode | undefined {
    const name = layout.groupNames[chapter];
    const path = layout.paths[chapter];
    if (name === undefined || path.length === 0) return undefined;
    return (
        firstOwnNode(layout, path, (other) => layout.groupNames[other] === name) ??
        path[path.length - 1]
    );
}

/**
 * Names the combined tree from the chapters that were merged into it, in merge order, and
 * returns how many names it set. A node that already has a name keeps it; the root is never
 * named. `fileNames` are the labels as shown (`shortenFileLabels`).
 *
 * - Chapters carrying the same title form one group; an untitled chapter that is its file's only
 *   merged chapter belongs to the group of its file's name; any other untitled chapter is a group
 *   of its own that names nothing. A group's title goes once on each node where one of its
 *   chapters first leaves every chapter of another group (the first node of its main line that
 *   only its group's chapters pass through); a chapter wholly shared with other groups names its
 *   last node. With one merged chapter in the run nothing is named.
 * - A file with two or more merged chapters: its chapters are grouped by the first node of their
 *   main line that only the file's chapters pass through; every such group of two or more chapters
 *   names the deepest node they all share with the file's name. A node another file's chapter
 *   passes through never takes a file's name.
 */
export function nameCombinedTree(
    root: TreeNode,
    chapters: readonly PlacedChapter[],
    fileNames: readonly string[],
): number {
    const layout = chapterLayout(root, chapters, fileNames);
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
        chapters.forEach((_, index) => name(groupNode(layout, index), layout.groupNames[index]));
    }

    for (const [file, indexes] of layout.chaptersOfFile) {
        if (indexes.length < 2) continue;
        const entries = new Map<TreeNode, number[]>();
        for (const index of indexes) {
            const entry = firstOwnNode(
                layout,
                layout.paths[index],
                (other) => chapters[other].file === file,
            );
            if (!entry) continue;
            const group = entries.get(entry) ?? [];
            group.push(index);
            entries.set(entry, group);
        }
        for (const group of entries.values()) {
            if (group.length < 2) continue;
            let common = layout.paths[group[0]];
            for (const index of group.slice(1)) {
                common = common.slice(0, sharedPrefix(common, layout.paths[index]));
            }
            name(common[common.length - 1], fileNames[file]);
        }
    }
    return created;
}

/**
 * Puts each chapter's held-back comment (`PlacedChapter.comment`) on the position named after the
 * chapter, after `nameCombinedTree`: the node that carries its group's name; when that node took
 * another name or the chapter names nothing, the first node of its main line no other chapter
 * passes through, else its last node; a chapter without moves gives it to the root. The text goes
 * before the node's own comment, joined by a space and left out where the node already contains
 * it, so chapters of one group that carry the same comment add it once. No text is dropped.
 */
export function placeChapterComments(
    root: TreeNode,
    chapters: readonly PlacedChapter[],
    fileNames: readonly string[],
): void {
    const layout = chapterLayout(root, chapters, fileNames);
    chapters.forEach((chapter, index) => {
        const text = chapter.comment?.trim();
        if (!text) return;
        const named = groupNode(layout, index);
        const path = layout.paths[index];
        const target =
            (named && named.positionName === layout.groupNames[index] ? named : undefined) ??
            firstOwnNode(layout, path, (other) => other === index) ??
            path[path.length - 1] ??
            root;
        const existing = target.comment.trim();
        if (existing.includes(text)) return;
        target.comment = existing === "" ? text : `${text} ${existing}`;
    });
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
