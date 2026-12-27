import type { CardStatus } from "@/components/files/opening";
import type { FolderMarkChange } from "@/state/store/tree";
import { isInPracticeScope } from "./practiceScope";
import { placePracticeCards } from "./repertoireCounts";
import { lineDeletion, linesFrom, type RepertoireLine } from "./repertoireLines";
import {
    getBoardState,
    getResolvedPathLength,
    isTrainedMove,
    MAIN_FOLDER,
    type TreeNode,
} from "./treeReducer";

/**
 * The Folders view of a repertoire (f-20261212-06): a folder is a mark on a move
 * (`TreeNode.folder`, `[%crfolder …]`) that covers every line through it unless a deeper mark says
 * otherwise. A line is a path to a leaf, as in "Lines from here"; lines without a mark, or below a
 * Main mark, are in the Main folder (`MAIN_FOLDER`). There is no stored folder list: a folder
 * exists while a line is in it.
 */

/** Each leaf's folder and every folder name of a tree, from one pass. */
type FolderIndex = {
    /** The folder of the line ending at each leaf. */
    leafFolders: ReadonlyMap<TreeNode, string>;
    /** Every folder name some line of the tree is in, Main excluded, in `compareFolders` order. */
    names: readonly string[];
};

const folderIndexCache = new WeakMap<TreeNode, FolderIndex>();

/**
 * The folder index of `root`, computed once per tree (a tree is never changed in place: every edit
 * makes a new root). A line's folder is the mark of the deepest move on its path that has one.
 */
function folderIndex(root: TreeNode): FolderIndex {
    let index = folderIndexCache.get(root);
    if (index) return index;
    const leafFolders = new Map<TreeNode, string>();
    const names = new Set<string>();
    const stack: { node: TreeNode; folder: string }[] = [{ node: root, folder: MAIN_FOLDER }];
    while (stack.length > 0) {
        const { node, folder: above } = stack.pop()!;
        // The root never carries a mark (tab storage and the parser keep it off).
        const folder = node === root ? above : (node.folder ?? above);
        if (node.children.length === 0) {
            leafFolders.set(node, folder);
            if (folder !== MAIN_FOLDER) names.add(folder);
            continue;
        }
        for (const child of node.children) stack.push({ node: child, folder });
    }
    index = { leafFolders, names: [...names].sort(compareFolders) };
    folderIndexCache.set(root, index);
    return index;
}

/** Folder order of the view: Main first, then by name. */
export function compareFolders(a: string, b: string): number {
    if (a === b) return 0;
    if (a === MAIN_FOLDER) return -1;
    if (b === MAIN_FOLDER) return 1;
    return a.localeCompare(b);
}

/** The folder of `line` (a line of `root`). */
export function lineFolder(root: TreeNode, line: RepertoireLine): string {
    return folderIndex(root).leafFolders.get(line.leaf) ?? MAIN_FOLDER;
}

/** Every folder name of `root` that holds a line, Main excluded, in `compareFolders` order. */
export function folderNames(root: TreeNode): readonly string[] {
    return folderIndex(root).names;
}

/** One folder of the Folders view: its name and its lines, in the order they were listed. */
export type FolderGroup = { folder: string; lines: RepertoireLine[] };

/**
 * `lines` (one `linesFrom` result of `root`) grouped by folder: Main first, then by name. A folder
 * none of the lines is in is not listed.
 */
export function groupLinesByFolder(
    root: TreeNode,
    lines: readonly RepertoireLine[],
): FolderGroup[] {
    const groups = new Map<string, RepertoireLine[]>();
    for (const line of lines) {
        const folder = lineFolder(root, line);
        const group = groups.get(folder);
        if (group) group.push(line);
        else groups.set(folder, [line]);
    }
    return [...groups.entries()]
        .sort(([a], [b]) => compareFolders(a, b))
        .map(([folder, grouped]) => ({ folder, lines: grouped }));
}

/**
 * The folder marks that put the `selected` lines (of one `linesFrom` result `lines` of `root`) into
 * `folder` and no other line anywhere: for each highest move all of whose lines are selected (the
 * subtrees a deletion of the selection would remove, `lineDeletion`), its own mark becomes `folder`,
 * or goes when the folder it inherits from above already is `folder`, and every mark below it goes.
 * Empty when every selected line already is in `folder`.
 */
export function folderMoveChanges(
    root: TreeNode,
    lines: readonly RepertoireLine[],
    selected: ReadonlySet<string>,
    folder: string,
): FolderMarkChange[] {
    const chosen = lines.filter((line) => selected.has(line.key));
    if (chosen.every((line) => lineFolder(root, line) === folder)) return [];
    const changes: FolderMarkChange[] = [];
    for (const path of lineDeletion(root, lines, selected).paths) {
        let node = root;
        let inherited = MAIN_FOLDER;
        for (const index of path) {
            // The folder a move inherits comes from the moves above it, not from itself.
            if (node !== root && node.folder !== undefined) inherited = node.folder;
            node = node.children[index];
        }
        const own = inherited === folder ? undefined : folder;
        if (node.folder !== own) changes.push({ path, folder: own });
        const stack: { node: TreeNode; path: number[] }[] = node.children.map((child, index) => ({
            node: child,
            path: [...path, index],
        }));
        while (stack.length > 0) {
            const frame = stack.pop()!;
            if (frame.node.folder !== undefined)
                changes.push({ path: frame.path, folder: undefined });
            frame.node.children.forEach((child, index) =>
                stack.push({ node: child, path: [...frame.path, index] }),
            );
        }
    }
    return changes;
}

/**
 * Each leaf's card positions: for every move on its path in practice scope (`isInPracticeScope`
 * with `start`) whose board state is a card of the tree (a value of `placed`, from
 * `placePracticeCards` for the same tree), that board state, once per line. A position the tree
 * holds after another move order is a card position of every line through it; Practice asks it at
 * its first occurrence (d-20261201-15). Below an own move marked as a mistake a line has none, as
 * practice asks nothing there. One pass over the tree.
 */
export function lineCardPositions(
    root: TreeNode,
    color: "white" | "black",
    placed: ReadonlyMap<TreeNode, string>,
    start: readonly number[],
): Map<TreeNode, readonly string[]> {
    const cards = new Set(placed.values());
    const startPath = [...start];
    const byLeaf = new Map<TreeNode, readonly string[]>();
    const stack: { node: TreeNode; path: number[]; keys: readonly string[]; held: boolean }[] = [
        { node: root, path: [], keys: [], held: true },
    ];
    while (stack.length > 0) {
        const { node, path, keys, held } = stack.pop()!;
        let here = keys;
        if (held && isInPracticeScope(path, startPath)) {
            const boardState = getBoardState(node.fen);
            if (cards.has(boardState) && !keys.includes(boardState)) here = [...keys, boardState];
        }
        if (node.children.length === 0) {
            byLeaf.set(node, here);
            continue;
        }
        node.children.forEach((child, index) =>
            stack.push({
                node: child,
                path: [...path, index],
                keys: here,
                held: held && isTrainedMove(node, child, color),
            }),
        );
    }
    return byLeaf;
}

/** What one folder of the Folders view shows and trains. */
export type FolderFigures = {
    lines: number;
    /** Lines whose every card position was reviewed; `null` while the deck is unavailable. */
    learned: number | null;
    /** Lines with at least one due card position; `null` while the deck is unavailable. */
    due: number | null;
    /** The card positions on the folder's lines: what training the folder asks. */
    keys: ReadonlySet<string>;
    /** Of `keys`, the ones due or never practised; `null` while the deck is unavailable. */
    trainable: number | null;
};

/**
 * The figures of a folder's `lines` from each line's card positions (`lineCardPositions`) and the
 * deck's card statuses (`cardStatuses` of `repertoireCounts`; `null` while the deck loads or cannot be read). A card
 * position absent from the deck has not been practised. A line without a card position counts as
 * learned.
 */
export function folderFigures(
    lines: readonly RepertoireLine[],
    cardsByLeaf: ReadonlyMap<TreeNode, readonly string[]>,
    statuses: ReadonlyMap<string, CardStatus> | null,
): FolderFigures {
    const keys = new Set<string>();
    let learned = 0;
    let due = 0;
    for (const line of lines) {
        const lineKeys = cardsByLeaf.get(line.leaf) ?? [];
        let unseen = false;
        let lineDue = false;
        for (const key of lineKeys) {
            keys.add(key);
            const status = statuses?.get(key) ?? "unseen";
            if (status === "unseen") unseen = true;
            else if (status === "due") lineDue = true;
        }
        if (!unseen) learned += 1;
        if (lineDue) due += 1;
    }
    let trainable = 0;
    for (const key of keys) {
        if ((statuses?.get(key) ?? "unseen") !== "practiced") trainable += 1;
    }
    return {
        lines: lines.length,
        learned: statuses ? learned : null,
        due: statuses ? due : null,
        keys,
        trainable: statuses ? trainable : null,
    };
}

/**
 * What training `folder` from the position `path` asks: the card positions on the folder's lines
 * below that position, for `root` under `color` and `start` (the Folders view's `keys` for that
 * folder). Empty when the path no longer resolves or the folder holds no line there.
 */
export function folderCardKeys(
    root: TreeNode,
    color: "white" | "black",
    start: number[],
    path: readonly number[],
    folder: string,
): ReadonlySet<string> {
    if (getResolvedPathLength(root, [...path]) !== path.length) return new Set();
    const lines = linesFrom(root, path, start).filter((line) => lineFolder(root, line) === folder);
    if (lines.length === 0) return new Set();
    const cards = lineCardPositions(root, color, placePracticeCards(root, color, start), start);
    return folderFigures(lines, cards, null).keys;
}
