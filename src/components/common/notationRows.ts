import { makeUci } from "chessops";
import { splitPgnComment } from "@/utils/pgnComment";
import { subtreeCountsFor, type SubtreeCount } from "@/utils/repertoireCounts";
import type { OpenVariationCheck } from "@/state/openVariations";
import type { LineComment } from "@/state/repertoireDocument";
import {
    getEffectiveGameEnd,
    isOneMoveSideLine,
    isVisibleContinuation,
    type TreeNode,
} from "@/utils/treeReducer";

/** The largest run mounted as one notation row. */
export const NOTATION_ROW_MAX_MOVES = 32;

/** The moves a folded side line still shows: enough to tell it from its siblings. */
export const FOLDED_LINE_PREVIEW_MOVES = 3;

export type NotationMove = {
    node: TreeNode;
    /** The move starts a line or follows an interruption, so a Black move repeats its number. */
    first: boolean;
    startingComment?: string;
    /** The move's comment when the notation shows another than its own (`lineComments`). */
    comment?: string;
    analysis?: boolean;
    /** A diagram row follows this move and carries its comment. */
    diagram?: boolean;
    /**
     * The notation frames this move: an open variation by the notation's `openVariations` check.
     * False for every move of a notation that marks none.
     */
    openVariation: boolean;
    /** The position name shown beside the move; absent where a fold row carries it instead. */
    positionName?: string;
    /** The move's comments are not shown: `commentsAt` names another move, or its line is folded. */
    commentsHidden?: true;
    /** A move played in Read beside the repertoire (`trial`): its place in the trial line, from 1. */
    trialPly?: number;
    /**
     * The prose of the move's hidden comments, for the marker that stands in for them. Absent
     * where they show or have no prose (an empty comment, or commands only).
     */
    hiddenComment?: string;
};

/**
 * One level of a row's guide lines: the segment of the block the row belongs to at that level,
 * starting at the block's first row and ending at its last (`computeGuides`).
 */
export type GuideSegment = { start: boolean; end: boolean };

/**
 * Placement of a row inside the blocks that enclose it. A block is one side line (an alternative
 * with everything nested in it) or the continuation under a heading. `depth` is the number of
 * enclosing blocks (the indentation), `blocks` their identities from the outside in, `guides` one
 * segment per level, and `sideLine` whether the row lies inside a side line and takes its look.
 */
export type BlockPlacement = {
    depth: number;
    blocks: readonly number[];
    guides: GuideSegment[];
    sideLine: boolean;
};

/**
 * What the first row of a side line carries: its first move, and its fold state. A line that has
 * nothing to hide (`canFoldLine`) has no state and no toggle.
 */
export type SideLineHead = {
    node: TreeNode;
    /** Absent for a line that does not fold. */
    folded?: boolean;
    /** Folded only: the moves and lines at and below `node`, for the summary. */
    count?: SubtreeCount;
};

export type InlineNotationRow = BlockPlacement & {
    type: "moves";
    moves: NotationMove[];
    variationParent?: TreeNode;
    /** Set on the first row of a side line only. Folded, this row is all the line shows. */
    lineHead?: SideLineHead;
};

export type TableNotationRow = {
    type: "table";
    moveNumber: number;
    white: NotationMove | null;
    black: NotationMove | null;
    splitRow: boolean;
};

/** A comment on its own row: the root's comment, or a main-line note of the table layout. */
export type CommentNotationRow = {
    type: "comment";
    depth: 0;
    comment: string;
    /** The node whose position the comment annotates: its move's node, or that move's parent. */
    annotatedNode: TreeNode;
    /** The Coach's comment on the move, shown after the player's. */
    coachComment?: string;
};

/**
 * Stands before the side lines of `parent` when a filter (e.g. opponent preparation) hides some of
 * them: how many, and the way to show them.
 */
export type HiddenVariationsNotationRow = BlockPlacement & {
    type: "hiddenVariations";
    parent: TreeNode;
    count: number;
};

/** The small board of a move that carries a diagram marker, with that move's comment below. */
export type DiagramNotationRow = BlockPlacement & {
    type: "diagram";
    node: TreeNode;
    comment: string;
    /** The Coach's comment on the move, shown under the board after the player's. */
    coachComment?: string;
};

/**
 * A named position with a continuation, directly below its move: its name, the lines below it and
 * a toggle. It heads the continuation, which follows one level deeper as its own block, before
 * the alternatives to the move. Folded, nothing below the position is rendered.
 */
export type FoldNotationRow = BlockPlacement & {
    type: "fold";
    node: TreeNode;
    name: string;
    lines: number;
    folded: boolean;
};

export type NotationRow =
    | InlineNotationRow
    | TableNotationRow
    | CommentNotationRow
    | DiagramNotationRow
    | HiddenVariationsNotationRow
    | GameEndNotationRow
    | FoldNotationRow;

export type GameEndNotationRow = BlockPlacement & {
    type: "gameEnd";
    hasAnalysis: boolean;
};

export type NodeLink = {
    parent: TreeNode | null;
    index: number;
};

/**
 * The tree index stores parent links, not paths. A path is derived when an action targets a
 * mounted move, and when a variation collapse key walks the move sequence from the root.
 */
export type NotationNodeIndex = {
    root: TreeNode;
    links: WeakMap<TreeNode, NodeLink>;
};

export type NotationRows = {
    rows: NotationRow[];
    index: NotationNodeIndex;
    rowForNode: Map<TreeNode, number>;
};

export type NotationRowOptions = {
    showVariations: boolean;
    /** False leaves out the better lines a game report added (`TreeNode.reportLine`). */
    showEngineLines?: boolean;
    showComments: boolean;
    showDiagrams: boolean;
    tableView: boolean;
    /** Which side lines are folded, by the key of their first move (`variationCollapseKey`). */
    lineFolds?: FoldStates;
    /** Side-line root nodes (`parent.children[1..n]`) hidden by a filter. */
    hiddenVariations?: ReadonlySet<TreeNode>;
    /**
     * Flag open variations by this check (`createOpenVariationCheck`): for the notation of a
     * repertoire that is being built. Absent, no move is flagged.
     */
    openVariations?: OpenVariationCheck;
    /**
     * A node of the tree other than the root: the moves leading to it are shown as one plain line
     * with their comments and no side lines, then the complete tree below it.
     */
    focus?: TreeNode;
    /** Fold named positions below the focus (or anywhere, without one). */
    folds?: NotationFolds;
    /**
     * A node of the tree (a Read repertoire's current move): only the moves from the start to it
     * are shown, as one plain line with their comments (or only the current one's, `commentsAt`),
     * with no side lines and no later moves. Takes the place of `focus` and `folds`.
     */
    line?: TreeNode;
    /**
     * The comments shown for nodes of `line` in place of their own (a Read repertoire shows those of
     * the line's game). A node without an entry shows its own.
     */
    lineComments?: ReadonlyMap<TreeNode, LineComment>;
    /**
     * With `line`: only this node's comments show (the current move's, or the start comment at the
     * root); every other move of the line keeps a marker for its comments instead (sheet row 74).
     * Absent, every comment shows. Ignored without `line`.
     */
    commentsAt?: TreeNode;
    /**
     * With `line`: moves played beside the tree after the line's last node (a Read repertoire's
     * trial moves, row 75), shown after it as plain moves without comments. Ignored without `line`.
     */
    trial?: readonly TreeNode[];
};

/** The comment shown for `node`: the line game's (`lineComments`), else its own. */
function commentOf(node: TreeNode, options: NotationRowOptions): string {
    return options.lineComments?.get(node)?.comment ?? node.comment;
}

/** The starting comment shown for `node`: the line game's (`lineComments`), else its own. */
function startingCommentOf(node: TreeNode, options: NotationRowOptions): string | undefined {
    const line = options.lineComments?.get(node);
    return line ? line.startingComment : node.startingComment;
}

/** Whether `node`'s comments show: comments are on, and `commentsAt` names no other node. */
function commentsShown(node: TreeNode, options: NotationRowOptions): boolean {
    return (
        options.showComments &&
        (options.line === undefined ||
            options.commentsAt === undefined ||
            options.commentsAt === node)
    );
}

/** The prose of a comment, without its commands; "" when there is none. */
function commentProse(comment: string | undefined): string {
    return comment ? splitPgnComment(comment).text.trim() : "";
}

/** Whether text stands after `node`'s move: its own shown comment or the Coach's. */
function showsProseAfter(node: TreeNode, options: NotationRowOptions): boolean {
    return (
        commentsShown(node, options) &&
        (commentProse(commentOf(node, options)) !== "" || commentProse(node.coachComment) !== "")
    );
}

/** The longest prose a hidden-comment marker carries; the rest is cut with an ellipsis. */
const HIDDEN_COMMENT_MAX_LENGTH = 300;

/**
 * The prose of `node`'s comments (its starting comment, its own and the Coach's, in reading
 * order), cut for a marker; `undefined` when there is none.
 */
function hiddenCommentText(node: TreeNode, options: NotationRowOptions): string | undefined {
    const text = [startingCommentOf(node, options), commentOf(node, options), node.coachComment]
        .map(commentProse)
        .filter((comment) => comment.length > 0)
        .join(" ");
    if (text.length === 0) return undefined;
    // Cut by code points, so a character outside the BMP is never split.
    const characters = Array.from(text);
    return characters.length > HIDDEN_COMMENT_MAX_LENGTH
        ? `${characters
              .slice(0, HIDDEN_COMMENT_MAX_LENGTH - 1)
              .join("")
              .trimEnd()}…`
        : text;
}

/** Marks `move` when its comments are hidden, with their prose for the marker. */
function markHiddenComments(move: NotationMove, options: NotationRowOptions): void {
    if (!options.showComments || commentsShown(move.node, options)) return;
    move.commentsHidden = true;
    const hiddenComment = hiddenCommentText(move.node, options);
    if (hiddenComment !== undefined) move.hiddenComment = hiddenComment;
}

/** The fold states of one kind of fold point: side lines, or named positions. */
export type FoldStates = {
    /** Per fold key (`variationCollapseKey` of the node the point folds): true folded, false open. */
    states: ReadonlyMap<string, boolean>;
    /**
     * The state of a point without an entry: set for the document in which the kind was collapsed
     * (true) or expanded (false) as a whole. Absent, the kind's own default applies: a side line is
     * open, a named position is folded when the part shown (the tree below the focus, or the whole
     * tree) has more than `FOLD_BY_DEFAULT_ABOVE_NODES` nodes.
     */
    foldByDefault?: boolean;
};

/** Which named positions are folded, and the counts their fold rows show. */
export type NotationFolds = FoldStates & {
    /** Nodes and lines at and below each node of the tree (`countSubtrees`). */
    counts: ReadonlyMap<TreeNode, SubtreeCount>;
};

/** Fold points start folded when the part shown has more nodes than this. */
export const FOLD_BY_DEFAULT_ABOVE_NODES = 400;

/**
 * The path of a focus stored as its move tokens, resolved against the current tree: the deepest
 * node of the sequence that still exists. An empty path means no focus.
 */
export function resolveFocusPath(root: TreeNode, tokens: readonly string[]): number[] {
    const path: number[] = [];
    let node = root;
    for (const token of tokens) {
        const index = node.children.findIndex((child) => collapseMoveToken(child) === token);
        if (index < 0) break;
        path.push(index);
        node = node.children[index];
    }
    return path;
}

/**
 * The move tokens from the root along `path`, stopping at the first index that does not exist: the
 * stored form of a focus, and the parts of a collapse key.
 */
export function focusTokens(root: TreeNode, path: readonly number[]): string[] {
    const tokens: string[] = [];
    let node = root;
    for (const index of path) {
        const child = node.children[index];
        if (child === undefined) break;
        tokens.push(collapseMoveToken(child));
        node = child;
    }
    return tokens;
}

/**
 * The focus after the cursor moved to `position`: unchanged while the cursor is on the lead-in or
 * below the focus, otherwise the deepest common ancestor of both (the root means no focus).
 */
export function widenFocusToCursor(
    focus: readonly number[],
    position: readonly number[],
): number[] {
    let common = 0;
    while (common < focus.length && common < position.length && focus[common] === position[common])
        common += 1;
    if (common === focus.length || common === position.length) return [...focus];
    return focus.slice(0, common);
}

/**
 * The fold keys of every named position strictly above the end of `path` and strictly below the
 * first `focusLength` moves (the lead-in, which never folds), from the root down: the fold points
 * a cursor at `path` would be hidden by.
 */
export function foldKeysOnPath(root: TreeNode, path: readonly number[], focusLength = 0): string[] {
    const keys: string[] = [];
    let node = root;
    for (let depth = 0; depth < path.length - 1; depth += 1) {
        const child = node.children[path[depth]];
        if (child === undefined) break;
        if (depth >= focusLength && child.positionName !== undefined)
            keys.push(variationCollapseKey(root, path.slice(0, depth + 1)));
        node = child;
    }
    return keys;
}

/**
 * Whether the part below `part` (the focus, or the root) holds a fold point: a named move with a
 * continuation. The part's own node is the end of the lead-in and never folds.
 */
export function hasFoldPoint(part: TreeNode): boolean {
    const stack = [...part.children];
    while (stack.length > 0) {
        const node = stack.pop()!;
        if (node.positionName !== undefined && node.children.length > 0) return true;
        for (const child of node.children) stack.push(child);
    }
    return false;
}

export function collapseMoveToken(node: TreeNode): string {
    return node.san ?? (node.move ? makeUci(node.move) : "");
}

/**
 * Identity of a variation parent across sibling reorder: SAN (or UCI) of each node from the root
 * along `path`, joined by spaces. The root path is "". A deleted line no longer matches.
 */
export function variationCollapseKey(root: TreeNode, path: readonly number[]): string {
    return focusTokens(root, path).join(" ");
}

/**
 * The fold keys of every side line the path enters, outermost first: the lines whose folding hides
 * the move at `path` (or leaves only its line's first moves).
 */
export function lineKeysOnPath(root: TreeNode, path: readonly number[]): string[] {
    return sideLineStarts(path).map((depth) =>
        variationCollapseKey(root, path.slice(0, depth + 1)),
    );
}

/**
 * The key of each node the path leaves through a side line in `hidden`: the nodes whose hidden side
 * lines must show for the move at `path` to show.
 */
export function hiddenParentKeysOnPath(
    root: TreeNode,
    path: readonly number[],
    hidden: ReadonlySet<TreeNode>,
): string[] {
    if (hidden.size === 0) return [];
    const nodes = nodesOnPath(root, path);
    return sideLineStarts(path)
        .filter((depth) => nodes[depth] !== undefined && hidden.has(nodes[depth]))
        .map((depth) => variationCollapseKey(root, path.slice(0, depth)));
}

/** The depths at which `path` enters a side line. */
function sideLineStarts(path: readonly number[]): number[] {
    return path.flatMap((childIndex, depth) => (childIndex >= 1 ? [depth] : []));
}

/** One step of the way to a move: the main line, or the first move of a side line. */
export type LinePathPart = {
    /** Absent for the main line. */
    node?: TreeNode;
    path: number[];
};

/**
 * The lines the move at `path` lies in, outermost first: the main line (its path is the main-line
 * move the first side line replaces), then the first move of every side line entered. Empty on the
 * main line.
 */
export function linePath(root: TreeNode, path: readonly number[]): LinePathPart[] {
    const starts = sideLineStarts(path);
    if (starts.length === 0) return [];
    const nodes = nodesOnPath(root, path);
    return [
        { path: [...path.slice(0, starts[0]), 0] },
        ...starts
            .filter((depth) => nodes[depth] !== undefined)
            .map((depth) => ({ node: nodes[depth], path: path.slice(0, depth + 1) })),
    ];
}

/** Where rows are placed: the enclosing blocks and whether they lie inside a side line. */
type Placement = { blocks: readonly number[]; sideLine: boolean };

const MAIN_LINE: Placement = { blocks: [], sideLine: false };

type InlineTask = Placement & {
    parent: TreeNode;
    childIndex: number;
    first: boolean;
    variationParent?: TreeNode;
};

/** The side lines of `parent`, emitted when popped: deferred behind a heading's continuation. */
type VariationsTask = Placement & { type: "variations"; parent: TreeNode };

type GameEndTask = Placement & { type: "gameEnd"; hasAnalysis: boolean };

type RowBuildOptions = NotationRowOptions & {
    gameEnd?: TreeNode;
    analysisNodes: WeakSet<TreeNode>;
    index: NotationNodeIndex;
    /** The state of a fold point without an entry in `folds.states`. */
    defaultFolded: boolean;
    /** The next block identity. */
    nextBlock: { value: number };
};

function placed(placement: Placement): BlockPlacement {
    return {
        depth: placement.blocks.length,
        blocks: placement.blocks,
        guides: [],
        sideLine: placement.sideLine,
    };
}

/** A new block one level below `placement`. */
function openBlock(placement: Placement, options: RowBuildOptions, sideLine: boolean): Placement {
    const id = options.nextBlock.value;
    options.nextBlock.value += 1;
    return { blocks: [...placement.blocks, id], sideLine };
}

/**
 * Whether `node` is folded (true), unfolded (false) or no fold point (undefined). Only called for
 * moves below the focus: the lead-in is built apart and never folds.
 */
function foldState(node: TreeNode, options: RowBuildOptions): boolean | undefined {
    const folds = options.folds;
    if (!folds || node.positionName === undefined || node.children.length === 0) return undefined;
    const path = pathForNotationNode(options.index, node);
    if (path === undefined) return undefined;
    return (
        folds.states.get(variationCollapseKey(options.index.root, path)) ?? options.defaultFolded
    );
}

function addFoldRow(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    placement: Placement,
    node: TreeNode,
    folded: boolean,
    options: RowBuildOptions,
): void {
    addRow(rows, rowForNode, {
        type: "fold",
        ...placed(placement),
        node,
        name: node.positionName ?? "",
        lines: options.folds?.counts.get(node)?.lines ?? 0,
        folded,
    });
}

/** A move cell's shown name: a fold point's name is on its fold row instead. */
function shownPositionName(node: TreeNode, fold: boolean | undefined): string | undefined {
    return fold === undefined ? node.positionName : undefined;
}

type RowTask = InlineTask | VariationsTask | GameEndTask;

export function createNotationNodeIndex(root: TreeNode): NotationNodeIndex {
    const links = new WeakMap<TreeNode, NodeLink>();
    links.set(root, { parent: null, index: -1 });

    const stack: { node: TreeNode; parent: TreeNode; index: number }[] = [];
    for (let index = root.children.length - 1; index >= 0; index -= 1) {
        stack.push({ node: root.children[index], parent: root, index });
    }

    while (stack.length > 0) {
        const item = stack.pop()!;
        links.set(item.node, { parent: item.parent, index: item.index });
        for (let index = item.node.children.length - 1; index >= 0; index -= 1) {
            stack.push({ node: item.node.children[index], parent: item.node, index });
        }
    }

    return { root, links };
}

export function pathForNotationNode(
    index: NotationNodeIndex,
    node: TreeNode,
): number[] | undefined {
    if (node === index.root) return [];

    const path: number[] = [];
    let current: TreeNode | null = node;
    while (current && current !== index.root) {
        const link = index.links.get(current);
        if (!link || link.parent === null) return undefined;
        path.push(link.index);
        current = link.parent;
    }

    if (current !== index.root) return undefined;
    path.reverse();
    return path;
}

function addRow(rows: NotationRow[], rowForNode: Map<TreeNode, number>, row: NotationRow): void {
    const rowIndex = rows.length;
    rows.push(row);

    if (row.type === "moves") {
        for (const move of row.moves) rowForNode.set(move.node, rowIndex);
    } else if (row.type === "table") {
        if (row.white) rowForNode.set(row.white.node, rowIndex);
        if (row.black) rowForNode.set(row.black.node, rowIndex);
    }
}

function addComment(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    comment: string,
    annotatedNode: TreeNode,
): void {
    addRow(rows, rowForNode, { type: "comment", depth: 0, comment, annotatedNode });
}

/** A move's own comment shows: the player's, the Coach's, or both. */
function hasMoveComment(node: TreeNode, options: NotationRowOptions): boolean {
    return (
        commentsShown(node, options) &&
        (commentOf(node, options).length > 0 || node.coachComment !== undefined)
    );
}

function showsDiagram(node: TreeNode, options: NotationRowOptions): boolean {
    return options.showDiagrams && node.diagram === true;
}

function addDiagram(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    placement: Placement,
    node: TreeNode,
    options: NotationRowOptions,
): void {
    addRow(rows, rowForNode, {
        type: "diagram",
        ...placed(placement),
        node,
        comment: commentsShown(node, options) ? commentOf(node, options) : "",
        ...(commentsShown(node, options) && node.coachComment !== undefined
            ? { coachComment: node.coachComment }
            : {}),
    });
}

/**
 * The comment row of a table-view mainline move, or its diagram row, which carries the comment.
 */
function addTableMoveNote(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    node: TreeNode,
    options: NotationRowOptions,
): void {
    if (showsDiagram(node, options)) addDiagram(rows, rowForNode, MAIN_LINE, node, options);
    else if (hasMoveComment(node, options))
        addRow(rows, rowForNode, {
            type: "comment",
            depth: 0,
            comment: commentOf(node, options),
            annotatedNode: node,
            ...(node.coachComment !== undefined ? { coachComment: node.coachComment } : {}),
        });
}

/**
 * The prose of a comment that precedes a move: a variation's opening comment, which stays on its
 * move when the variation is promoted. Commands are never shown.
 */
function startingCommentText(node: TreeNode, options: NotationRowOptions): string {
    const startingComment = startingCommentOf(node, options);
    if (!commentsShown(node, options) || !startingComment) return "";
    return splitPgnComment(startingComment).text;
}

function addInlineVariationRows(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    parent: TreeNode,
    options: RowBuildOptions,
): void {
    const stack: RowTask[] = [];
    queueVariationTasks(rows, rowForNode, parent, MAIN_LINE, options, stack);
    appendInlineTasks(rows, rowForNode, stack, options);
}

/** Whether side lines beside `parent`'s main continuation show, or stand behind a hidden count. */
function hasSideLines(parent: TreeNode, options: NotationRowOptions): boolean {
    if (!options.showVariations) return false;
    for (let index = 1; index < parent.children.length; index += 1)
        if (isVisibleContinuation(parent.children[index], index, options.showEngineLines !== false))
            return true;
    return false;
}

function queueVariationTasks(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    parent: TreeNode,
    placement: Placement,
    options: RowBuildOptions,
    stack: RowTask[],
): void {
    const hiddenVariations = options.hiddenVariations;
    let hiddenCount = 0;
    const visibleChildren: number[] = [];
    for (let childIndex = 1; childIndex < parent.children.length; childIndex += 1) {
        const child = parent.children[childIndex];
        if (!isVisibleContinuation(child, childIndex, options.showEngineLines !== false)) continue;
        if (hiddenVariations?.has(child)) {
            hiddenCount += 1;
        } else {
            visibleChildren.push(childIndex);
        }
    }
    if (hiddenCount > 0) {
        addRow(rows, rowForNode, {
            type: "hiddenVariations",
            // It stands for side lines: it takes their look wherever it stands.
            ...placed({ ...placement, sideLine: true }),
            parent,
            count: hiddenCount,
        });
    }
    // Each side line is its own block. Blocks are numbered in emission order: the stack pops them
    // first to last.
    const blocks = visibleChildren.map(() => openBlock(placement, options, true));
    for (let index = visibleChildren.length - 1; index >= 0; index -= 1) {
        stack.push({
            parent,
            childIndex: visibleChildren[index],
            ...blocks[index],
            first: true,
            variationParent: parent,
        });
    }
}

/**
 * Whether folding the side line that starts with `node` would hide anything: more moves than the
 * preview, or a note, a side line or a heading among those.
 */
function canFoldLine(node: TreeNode, options: RowBuildOptions): boolean {
    let move: TreeNode | undefined = node;
    for (let shown = 0; shown < FOLDED_LINE_PREVIEW_MOVES; shown += 1) {
        if (move === undefined) return false;
        if (
            hasMoveComment(move, options) ||
            startingCommentText(move, options) !== "" ||
            showsDiagram(move, options) ||
            move.children.length > 1 ||
            foldState(move, options) !== undefined
        )
            return true;
        move = move.children[0];
    }
    return move !== undefined;
}

/** The head of the side line that starts with `node`: its fold state, and its size when folded. */
function sideLineHead(node: TreeNode, options: RowBuildOptions): SideLineHead {
    // A line that starts at a named position folds at that position's heading, not twice.
    if (foldState(node, options) !== undefined || !canFoldLine(node, options)) return { node };
    const folds = options.lineFolds;
    let folded = folds?.foldByDefault ?? false;
    if (folds && folds.states.size > 0) {
        const path = pathForNotationNode(options.index, node);
        if (path !== undefined)
            folded = folds.states.get(variationCollapseKey(options.index.root, path)) ?? folded;
    }
    if (!folded) return { node, folded };
    return { node, folded, count: subtreeCountsFor(options.index.root).get(node) };
}

/** A folded side line: its first moves without their notes, on the one row that stands for it. */
function addFoldedLine(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    task: InlineTask,
    lineHead: SideLineHead,
    options: RowBuildOptions,
): void {
    const moves: NotationMove[] = [];
    let node: TreeNode | undefined = lineHead.node;
    while (node !== undefined && moves.length < FOLDED_LINE_PREVIEW_MOVES) {
        const move: NotationMove = {
            node,
            first: moves.length === 0,
            analysis: options.analysisNodes.has(node),
            openVariation:
                moves.length === 0 && isOpenVariation(task.parent, task.childIndex, options),
            commentsHidden: true,
        };
        if (node.positionName !== undefined) move.positionName = node.positionName;
        moves.push(move);
        node = node.children[0];
    }
    addRow(rows, rowForNode, {
        type: "moves",
        ...placed(task),
        moves,
        variationParent: task.variationParent,
        lineHead,
    });
}

function isOpenVariation(parent: TreeNode, childIndex: number, options: RowBuildOptions): boolean {
    return (
        options.openVariations !== undefined &&
        // The structural test first: it is cheap, and the path walk is not.
        isOneMoveSideLine(parent, childIndex) &&
        options.openVariations(
            parent,
            childIndex,
            pathForNotationNode(options.index, parent.children[childIndex]) ?? [],
        )
    );
}

function appendInlineTasks(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    stack: RowTask[],
    options: RowBuildOptions,
): void {
    while (stack.length > 0) {
        const task = stack.pop()!;
        if ("type" in task) {
            if (task.type === "variations") {
                queueVariationTasks(rows, rowForNode, task.parent, task, options, stack);
            } else {
                addRow(rows, rowForNode, {
                    type: "gameEnd",
                    ...placed(task),
                    hasAnalysis: task.hasAnalysis,
                });
            }
            continue;
        }
        let parent = task.parent;
        let childIndex = task.childIndex;
        let first = task.first;
        const moves: NotationMove[] = [];
        // A task that starts beside the first child starts a side line; its first row heads it.
        let lineHead =
            childIndex >= 1 ? sideLineHead(parent.children[childIndex], options) : undefined;
        if (lineHead?.folded) {
            addFoldedLine(rows, rowForNode, task, lineHead, options);
            continue;
        }
        const addMovesRow = () => {
            addRow(rows, rowForNode, {
                type: "moves",
                ...placed(task),
                moves: moves.splice(0),
                variationParent: task.variationParent,
                ...(lineHead ? { lineHead } : {}),
            });
            lineHead = undefined;
        };

        while (parent.children[childIndex]) {
            const node = parent.children[childIndex];
            const starting = startingCommentText(node, options);
            const diagram = showsDiagram(node, options);
            const fold = foldState(node, options);
            const move: NotationMove = {
                node,
                first: first || !!starting,
                startingComment: starting,
                analysis: options.analysisNodes.has(node),
                diagram,
                openVariation: isOpenVariation(parent, childIndex, options),
            };
            const positionName = shownPositionName(node, fold);
            if (positionName !== undefined) move.positionName = positionName;
            moves.push(move);
            // Text after a move interrupts the line as a side line does.
            first = showsProseAfter(node, options);

            const variationParent = parent;
            const hasVariations = childIndex === 0 && hasSideLines(variationParent, options);
            const reachedLimit = moves.length >= NOTATION_ROW_MAX_MOVES;

            const isGameEnd = node === options.gameEnd;
            if (hasVariations || reachedLimit || isGameEnd || diagram || fold !== undefined) {
                addMovesRow();
                // Directly below its move: its diagram, then its heading.
                if (diagram) addDiagram(rows, rowForNode, task, node, options);
                if (fold !== undefined) addFoldRow(rows, rowForNode, task, node, fold, options);

                // The stack pops in reverse: game end, continuation, then side lines. Below a
                // heading the side lines wait until its continuation, the block it folds, is
                // done; elsewhere they follow the move at once.
                if (hasVariations && fold !== undefined) {
                    stack.push({
                        type: "variations",
                        parent: variationParent,
                        ...placementOf(task),
                    });
                }
                if (node.children.length > 0 && fold !== true) {
                    const continuation =
                        fold === undefined
                            ? placementOf(task)
                            : openBlock(task, options, task.sideLine);
                    stack.push({
                        parent: node,
                        childIndex: 0,
                        ...continuation,
                        first: first || hasVariations || isGameEnd || diagram || fold !== undefined,
                        variationParent: task.variationParent,
                    });
                }
                if (isGameEnd) {
                    stack.push({
                        type: "gameEnd",
                        ...placementOf(task),
                        hasAnalysis: node.children.length > 0,
                    });
                }
                if (hasVariations && fold === undefined) {
                    queueVariationTasks(rows, rowForNode, variationParent, task, options, stack);
                }
                break;
            }

            if (node.children.length === 0) {
                addMovesRow();
                break;
            }

            parent = node;
            childIndex = 0;
        }
    }
}

function placementOf(placement: Placement): Placement {
    return { blocks: placement.blocks, sideLine: placement.sideLine };
}

function appendMainlineInlineRows(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    root: TreeNode,
    options: RowBuildOptions,
): void {
    appendInlineTasks(
        rows,
        rowForNode,
        [{ parent: root, childIndex: 0, ...MAIN_LINE, first: true }],
        options,
    );
}

function tableMove(
    node: TreeNode,
    options: RowBuildOptions,
    fold: boolean | undefined,
): NotationMove {
    // Table rows hold main-line moves only, and a continuation is never an open variation.
    const move: NotationMove = {
        node,
        first: true,
        analysis: options.analysisNodes.has(node),
        openVariation: false,
    };
    const positionName = shownPositionName(node, fold);
    if (positionName !== undefined) move.positionName = positionName;
    markHiddenComments(move, options);
    markTrialMove(move, options);
    return move;
}

/** Flags a trial move (`trial`) with its place in the trial line. */
function markTrialMove(move: NotationMove, options: RowBuildOptions): void {
    const index = options.line ? (options.trial?.indexOf(move.node) ?? -1) : -1;
    if (index !== -1) move.trialPly = index + 1;
}

function addTableRow(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    moveNumber: number,
    white: TreeNode | null,
    black: TreeNode | null,
    splitRow: boolean,
    options: RowBuildOptions,
    folds: { white?: boolean; black?: boolean } = {},
): void {
    addRow(rows, rowForNode, {
        type: "table",
        moveNumber,
        white: white ? tableMove(white, options, folds.white) : null,
        black: black ? tableMove(black, options, folds.black) : null,
        splitRow,
    });
}

function appendTableRows(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    root: TreeNode,
    options: RowBuildOptions,
): void {
    // The side lines of a named main-line move wait until the rest of the main line, the block its
    // heading folds, is done: last in, first out, also when a folded heading ends the main line.
    const deferred: TreeNode[] = [];
    const addVariations = (parent: TreeNode, fold: boolean | undefined) => {
        if (fold === undefined) addInlineVariationRows(rows, rowForNode, parent, options);
        else deferred.push(parent);
    };
    const addGameEnd = (node: TreeNode) =>
        addRow(rows, rowForNode, {
            type: "gameEnd",
            ...placed(MAIN_LINE),
            hasAnalysis: node.children.length > 0,
        });
    let current = root;

    while (current.children.length > 0) {
        const child = current.children[0];
        const isWhite = child.halfMoves % 2 === 1;
        const moveNumber = Math.ceil(child.halfMoves / 2);
        const childFold = foldState(child, options);

        const childStarting = startingCommentText(child, options);
        if (childStarting) addComment(rows, rowForNode, childStarting, current);

        if (!isWhite) {
            const hasVariations = hasSideLines(current, options);
            // A White focus ends the lead-in with its own row: Black's reply completes it, unless
            // text, a diagram or the end of the game stands between them.
            const above = rows.at(-1);
            if (
                above?.type === "table" &&
                above.white?.node === current &&
                !above.black &&
                current !== options.gameEnd
            ) {
                above.black = tableMove(child, options, childFold);
                above.splitRow = false;
                rowForNode.set(child, rows.length - 1);
            } else {
                addTableRow(rows, rowForNode, moveNumber, null, child, false, options, {
                    black: childFold,
                });
            }
            addTableMoveNote(rows, rowForNode, child, options);
            if (childFold !== undefined)
                addFoldRow(rows, rowForNode, MAIN_LINE, child, childFold, options);
            if (hasVariations) addVariations(current, childFold);
            if (child === options.gameEnd) addGameEnd(child);
            if (childFold === true) break;
            current = child;
            continue;
        }

        const black = child.children[0]?.halfMoves % 2 === 0 ? child.children[0] : null;
        const blackFold = black ? foldState(black, options) : undefined;
        const whiteHasNote = hasMoveComment(child, options) || showsDiagram(child, options);
        const whiteHasVariations = hasSideLines(current, options);
        const blackHasVariations = black !== null && hasSideLines(child, options);
        const blackStarting = black ? startingCommentText(black, options) : "";
        const whiteBoundary =
            whiteHasNote ||
            whiteHasVariations ||
            blackStarting.length > 0 ||
            child === options.gameEnd ||
            childFold !== undefined;
        if (whiteBoundary) {
            addTableRow(rows, rowForNode, moveNumber, child, null, !!black && !childFold, options, {
                white: childFold,
            });
            addTableMoveNote(rows, rowForNode, child, options);
            if (childFold !== undefined)
                addFoldRow(rows, rowForNode, MAIN_LINE, child, childFold, options);
            if (whiteHasVariations) addVariations(current, childFold);
            if (child === options.gameEnd) addGameEnd(child);
            if (childFold === true) break;

            if (black) {
                if (blackStarting) addComment(rows, rowForNode, blackStarting, child);
                addTableRow(rows, rowForNode, moveNumber, null, black, false, options, {
                    black: blackFold,
                });
                addTableMoveNote(rows, rowForNode, black, options);
                if (blackFold !== undefined)
                    addFoldRow(rows, rowForNode, MAIN_LINE, black, blackFold, options);
                if (blackHasVariations) addVariations(child, blackFold);
            }
        } else {
            addTableRow(rows, rowForNode, moveNumber, child, black, false, options, {
                black: blackFold,
            });
            if (black) addTableMoveNote(rows, rowForNode, black, options);
            if (black && blackFold !== undefined)
                addFoldRow(rows, rowForNode, MAIN_LINE, black, blackFold, options);
            if (blackHasVariations) addVariations(child, blackFold);
        }

        if (black && black === options.gameEnd) addGameEnd(black);
        if (blackFold === true) break;

        current = black ?? child;
    }

    while (deferred.length > 0) addInlineVariationRows(rows, rowForNode, deferred.pop()!, options);
}

/** The nodes from the root's child down to the end of `path`, in order, as far as they exist. */
export function nodesOnPath(root: TreeNode, path: readonly number[]): TreeNode[] {
    const nodes: TreeNode[] = [];
    let node = root;
    for (const childIndex of path) {
        const child = node.children[childIndex];
        if (child === undefined) break;
        nodes.push(child);
        node = child;
    }
    return nodes;
}

/**
 * The moves from the root to a node (the focus, or a Read line's current move) as one plain
 * line: every move with its comment (in Read with `commentsAt`, only the current move's, the
 * others marked), no side lines, no fold points. Table view pairs a White move
 * with Black's reply as the main line does. With `continues`, more moves follow below the last one.
 */
function appendLeadInRows(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    leadIn: TreeNode[],
    options: RowBuildOptions,
    continues = false,
): void {
    if (options.tableView) {
        for (let i = 0; i < leadIn.length; i += 1) {
            const node = leadIn[i];
            const parent = i === 0 ? options.index.root : leadIn[i - 1];
            const starting = startingCommentText(node, options);
            if (starting) addComment(rows, rowForNode, starting, parent);
            const moveNumber = Math.ceil(node.halfMoves / 2);
            const next = leadIn[i + 1];
            const isWhite = node.halfMoves % 2 === 1;
            const pairs =
                isWhite &&
                next !== undefined &&
                next.halfMoves % 2 === 0 &&
                !hasMoveComment(node, options) &&
                !showsDiagram(node, options) &&
                startingCommentText(next, options) === "";
            if (pairs) {
                addTableRow(rows, rowForNode, moveNumber, node, next, false, options);
                addTableMoveNote(rows, rowForNode, next, options);
                i += 1;
            } else if (isWhite) {
                const splitRow = next !== undefined || continues;
                addTableRow(rows, rowForNode, moveNumber, node, null, splitRow, options);
                addTableMoveNote(rows, rowForNode, node, options);
            } else {
                addTableRow(rows, rowForNode, moveNumber, null, node, false, options);
                addTableMoveNote(rows, rowForNode, node, options);
            }
        }
        return;
    }
    let moves: NotationMove[] = [];
    let first = true;
    const flush = () => {
        if (moves.length > 0)
            addRow(rows, rowForNode, { type: "moves", ...placed(MAIN_LINE), moves });
        moves = [];
    };
    for (const node of leadIn) {
        const starting = startingCommentText(node, options);
        const diagram = showsDiagram(node, options);
        const move: NotationMove = {
            node,
            first: first || !!starting,
            startingComment: starting,
            analysis: options.analysisNodes.has(node),
            diagram,
            openVariation: false,
        };
        const line = options.lineComments?.get(node);
        if (line) move.comment = line.comment;
        markHiddenComments(move, options);
        markTrialMove(move, options);
        if (node.positionName !== undefined) move.positionName = node.positionName;
        moves.push(move);
        first = diagram || showsProseAfter(node, options);
        if (diagram) {
            flush();
            addDiagram(rows, rowForNode, MAIN_LINE, node, options);
        } else if (moves.length >= NOTATION_ROW_MAX_MOVES) {
            flush();
        }
    }
    flush();
}

export function buildNotationRows(root: TreeNode, options: NotationRowOptions): NotationRows {
    const rows: NotationRow[] = [];
    const rowForNode = new Map<TreeNode, number>();
    const index = createNotationNodeIndex(root);
    const gameEnd = getEffectiveGameEnd(root)?.node;
    const analysisNodes = new WeakSet<TreeNode>();
    const stack = [...(gameEnd?.children ?? [])];
    while (stack.length > 0) {
        const node = stack.pop()!;
        analysisNodes.add(node);
        for (const child of node.children) stack.push(child);
    }
    const focus = options.focus !== undefined && options.focus !== root ? options.focus : null;
    const partNodes = options.folds?.counts.get(focus ?? root)?.nodes ?? 1;
    const buildOptions: RowBuildOptions = {
        ...options,
        gameEnd,
        analysisNodes,
        index,
        defaultFolded: options.folds?.foldByDefault ?? partNodes - 1 > FOLD_BY_DEFAULT_ABOVE_NODES,
        nextBlock: { value: 0 },
    };

    if (showsDiagram(root, options)) {
        addDiagram(rows, rowForNode, MAIN_LINE, root, options);
    } else if (commentsShown(root, options) && root.comment.length > 0) {
        addComment(rows, rowForNode, root.comment, root);
    }

    const focusPath = focus && !options.line ? pathForNotationNode(index, focus) : undefined;
    if (options.line) {
        const linePath = pathForNotationNode(index, options.line) ?? [];
        appendLeadInRows(
            rows,
            rowForNode,
            [...nodesOnPath(root, linePath), ...(options.trial ?? [])],
            buildOptions,
        );
    } else if (focus && focusPath !== undefined) {
        appendLeadInRows(
            rows,
            rowForNode,
            nodesOnPath(root, focusPath),
            buildOptions,
            focus.children.length > 0,
        );
        if (options.tableView) {
            appendTableRows(rows, rowForNode, focus, buildOptions);
        } else {
            appendInlineTasks(
                rows,
                rowForNode,
                [{ parent: focus, childIndex: 0, ...MAIN_LINE, first: true }],
                buildOptions,
            );
        }
    } else if (options.tableView) {
        appendTableRows(rows, rowForNode, root, buildOptions);
    } else {
        appendMainlineInlineRows(rows, rowForNode, root, buildOptions);
    }

    computeGuides(rows);
    return { rows, index, rowForNode };
}

const NO_BLOCKS: readonly number[] = [];

function rowBlocks(row: NotationRow | undefined): readonly number[] {
    return row !== undefined && "blocks" in row ? row.blocks : NO_BLOCKS;
}

/**
 * One guide segment per level of every placed row: a block's line starts at its first row and
 * ends at its last, so two blocks one after the other at the same level show two lines.
 */
function computeGuides(rows: NotationRow[]): void {
    for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index];
        if (!("blocks" in row)) continue;
        const before = rowBlocks(rows[index - 1]);
        const after = rowBlocks(rows[index + 1]);
        row.guides = row.blocks.map((block, level) => ({
            start: before[level] !== block,
            end: after[level] !== block,
        }));
    }
}

/**
 * A move path's indices as one comparable value: the cursor and the focus compared across tree
 * writes that replace the node objects but move neither (an annotation, a report).
 */
export function movePathKey(path: readonly number[]): string {
    return path.join(",");
}

/**
 * The row that shows `current`, or the row of its nearest ancestor the model lists (a folded
 * heading or a collapsed side line hides the move itself).
 */
export function notationRowFor(
    model: NotationRows,
    current: TreeNode,
): { node: TreeNode; rowIndex: number } | null {
    let node: TreeNode | null = current;
    while (node) {
        const rowIndex = model.rowForNode.get(node);
        if (rowIndex !== undefined) return { node, rowIndex };
        node = model.index.links.get(node)?.parent ?? null;
    }
    return null;
}
