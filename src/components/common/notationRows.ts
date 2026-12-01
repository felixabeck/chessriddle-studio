import { makeUci } from "chessops";
import { splitPgnComment } from "@/utils/pgnComment";
import type { SubtreeCount } from "@/utils/repertoireCounts";
import { getEffectiveGameEnd, isOpenVariation, type TreeNode } from "@/utils/treeReducer";

/** The largest run mounted as one notation row. */
export const NOTATION_ROW_MAX_MOVES = 32;

export type NotationMove = {
    node: TreeNode;
    first: boolean;
    startingComment?: string;
    analysis?: boolean;
    /** A diagram row follows this move and carries its comment. */
    diagram?: boolean;
    /**
     * The notation frames this move: an open variation (`isOpenVariation`) in a notation that
     * marks them (`markOpenVariations`). False for every move of a notation that does not.
     */
    openVariation: boolean;
    /** The position name shown beside the move; absent where a fold row carries it instead. */
    positionName?: string;
};

export type InlineNotationRow = {
    type: "moves";
    depth: number;
    moves: NotationMove[];
    variationParent?: TreeNode;
};

export type TableNotationRow = {
    type: "table";
    moveNumber: number;
    white: NotationMove | null;
    black: NotationMove | null;
    splitRow: boolean;
};

export type CommentNotationRow = {
    type: "comment";
    depth: number;
    comment: string;
    /** The node whose position the comment annotates: its move's node, or that move's parent. */
    annotatedNode: TreeNode;
};

export type VariationNotationRow = {
    type: "variation";
    depth: number;
    parent: TreeNode;
    collapsed: boolean;
    /** Side lines of `parent` hidden by a filter (e.g. opponent preparation). */
    hiddenCount?: number;
};

/** The small board of a move that carries a diagram marker, with that move's comment below. */
export type DiagramNotationRow = {
    type: "diagram";
    depth: number;
    node: TreeNode;
    comment: string;
};

/** The line between the moves leading to the focused position and the tree below it. */
export type FocusBoundaryNotationRow = {
    type: "focusBoundary";
};

/**
 * A named position with a continuation, directly below its move: its name, the lines below it and
 * a toggle. Folded, nothing below the position is rendered, its main continuation included.
 */
export type FoldNotationRow = {
    type: "fold";
    depth: number;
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
    | VariationNotationRow
    | GameEndNotationRow
    | FocusBoundaryNotationRow
    | FoldNotationRow;

export type GameEndNotationRow = {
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
    showComments: boolean;
    showDiagrams: boolean;
    tableView: boolean;
    collapsedVariations?: ReadonlySet<string>;
    /** Side-line root nodes (`parent.children[1..n]`) hidden by a filter. */
    hiddenVariations?: ReadonlySet<TreeNode>;
    /** Flag side lines one move long: for the notation of a tree that is being built. */
    markOpenVariations?: boolean;
    /**
     * A node of the tree other than the root: the moves leading to it are shown as one plain line
     * with their comments and no side lines, then a boundary, then the complete tree below it.
     */
    focus?: TreeNode;
    /** Fold named positions below the focus (or anywhere, without one). */
    folds?: NotationFolds;
};

/** Which named positions are folded, and the counts their fold rows show. */
export type NotationFolds = {
    /** Nodes and lines at and below each node of the tree (`countSubtrees`). */
    counts: ReadonlyMap<TreeNode, SubtreeCount>;
    /**
     * Per fold key (`variationCollapseKey` of the named node): true folded, false unfolded. A fold
     * point without an entry starts folded when the part shown (the tree below the focus, or the
     * whole tree) has more than `FOLD_BY_DEFAULT_ABOVE_NODES` nodes.
     */
    states: ReadonlyMap<string, boolean>;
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
 * The collapse keys of every variation toggle that can hide the move at `path`: one per side line
 * the path enters, keyed by the node that side line branches from, as `queueVariationTasks` keys it.
 * When `onlyNodes` is given, only side-line roots present in `onlyNodes` are included.
 */
export function collapseKeysOnPath(
    root: TreeNode,
    path: number[],
    onlyNodes?: ReadonlySet<TreeNode>,
): string[] {
    if (onlyNodes && onlyNodes.size === 0) return [];
    const keys: string[] = [];
    let node: TreeNode | undefined = root;
    for (let depth = 0; depth < path.length; depth += 1) {
        const childIndex = path[depth];
        const child: TreeNode | undefined = node?.children[childIndex];
        if (childIndex >= 1 && (!onlyNodes || (child !== undefined && onlyNodes.has(child)))) {
            keys.push(variationCollapseKey(root, path.slice(0, depth)));
        }
        node = child;
    }
    return keys;
}

type InlineTask = {
    parent: TreeNode;
    childIndex: number;
    depth: number;
    first: boolean;
    variationParent?: TreeNode;
};

type RowBuildOptions = NotationRowOptions & {
    gameEnd?: TreeNode;
    analysisNodes: WeakSet<TreeNode>;
    index: NotationNodeIndex;
    collapseKeys: Map<TreeNode, string>;
    /** The state of a fold point without an entry in `folds.states`. */
    defaultFolded: boolean;
};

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
    depth: number,
    node: TreeNode,
    folded: boolean,
    options: RowBuildOptions,
): void {
    addRow(rows, rowForNode, {
        type: "fold",
        depth,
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

type RowTask = InlineTask | GameEndNotationRow;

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
    depth: number,
    comment: string,
    annotatedNode: TreeNode,
): void {
    addRow(rows, rowForNode, { type: "comment", depth, comment, annotatedNode });
}

function showsDiagram(node: TreeNode, options: NotationRowOptions): boolean {
    return options.showDiagrams && node.diagram === true;
}

function addDiagram(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    depth: number,
    node: TreeNode,
    options: NotationRowOptions,
): void {
    addRow(rows, rowForNode, {
        type: "diagram",
        depth,
        node,
        comment: options.showComments ? node.comment : "",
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
    if (showsDiagram(node, options)) addDiagram(rows, rowForNode, 0, node, options);
    else if (options.showComments && node.comment.length > 0)
        addComment(rows, rowForNode, 0, node.comment, node);
}

/**
 * The prose of a comment that precedes a move: a variation's opening comment, which stays on its
 * move when the variation is promoted. Commands are never shown.
 */
function startingCommentText(node: TreeNode, options: NotationRowOptions): string {
    if (!options.showComments || !node.startingComment) return "";
    return splitPgnComment(node.startingComment).text;
}

function addInlineVariationRows(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    parent: TreeNode,
    depth: number,
    options: RowBuildOptions,
): void {
    const stack: RowTask[] = [];
    queueVariationTasks(rows, rowForNode, parent, depth, options, stack);
    appendInlineTasks(rows, rowForNode, stack, options);
}

function queueVariationTasks(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    parent: TreeNode,
    depth: number,
    options: RowBuildOptions,
    stack: RowTask[],
): void {
    let key = options.collapseKeys.get(parent);
    if (key === undefined) {
        const path = pathForNotationNode(options.index, parent);
        if (path !== undefined) {
            key = variationCollapseKey(options.index.root, path);
            options.collapseKeys.set(parent, key);
        }
    }
    const collapsed = key !== undefined && (options.collapsedVariations?.has(key) ?? false);
    const hiddenVariations = options.hiddenVariations;
    let hiddenCount = 0;
    const visibleChildren: number[] = [];
    for (let childIndex = 1; childIndex < parent.children.length; childIndex += 1) {
        if (hiddenVariations?.has(parent.children[childIndex])) {
            hiddenCount += 1;
        } else {
            visibleChildren.push(childIndex);
        }
    }
    const row: VariationNotationRow = {
        type: "variation",
        depth,
        parent,
        collapsed,
    };
    if (hiddenCount > 0) row.hiddenCount = hiddenCount;
    addRow(rows, rowForNode, row);
    if (collapsed) return;
    for (let index = visibleChildren.length - 1; index >= 0; index -= 1) {
        stack.push({
            parent,
            childIndex: visibleChildren[index],
            depth: depth + 1,
            first: true,
            variationParent: parent,
        });
    }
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
            addRow(rows, rowForNode, task);
            continue;
        }
        let parent = task.parent;
        let childIndex = task.childIndex;
        let first = task.first;
        const moves: NotationMove[] = [];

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
                openVariation:
                    options.markOpenVariations === true && isOpenVariation(parent, childIndex),
            };
            const positionName = shownPositionName(node, fold);
            if (positionName !== undefined) move.positionName = positionName;
            moves.push(move);
            first = false;

            const variationParent = parent;
            const hasVariations =
                options.showVariations && childIndex === 0 && variationParent.children.length > 1;
            const reachedLimit = moves.length >= NOTATION_ROW_MAX_MOVES;

            const isGameEnd = node === options.gameEnd;
            if (hasVariations || reachedLimit || isGameEnd || diagram || fold !== undefined) {
                addRow(rows, rowForNode, {
                    type: "moves",
                    depth: task.depth,
                    moves: moves.splice(0),
                    variationParent: task.variationParent,
                });
                // Directly below its move, before that move's alternatives.
                if (diagram) addDiagram(rows, rowForNode, task.depth, node, options);
                if (fold !== undefined)
                    addFoldRow(rows, rowForNode, task.depth, node, fold, options);

                if (node.children.length > 0 && fold !== true) {
                    stack.push({
                        parent: node,
                        childIndex: 0,
                        depth: task.depth,
                        first: hasVariations || diagram || fold !== undefined,
                        variationParent: task.variationParent,
                    });
                }
                if (isGameEnd)
                    stack.push({ type: "gameEnd", hasAnalysis: node.children.length > 0 });
                if (hasVariations) {
                    queueVariationTasks(
                        rows,
                        rowForNode,
                        variationParent,
                        task.depth,
                        options,
                        stack,
                    );
                }
                break;
            }

            if (node.children.length === 0) {
                addRow(rows, rowForNode, {
                    type: "moves",
                    depth: task.depth,
                    moves: moves.splice(0),
                    variationParent: task.variationParent,
                });
                break;
            }

            parent = node;
            childIndex = 0;
        }
    }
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
        [{ parent: root, childIndex: 0, depth: 0, first: true }],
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
    return move;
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
    let current = root;

    while (current.children.length > 0) {
        const child = current.children[0];
        const isWhite = child.halfMoves % 2 === 1;
        const moveNumber = Math.ceil(child.halfMoves / 2);
        const variations = current.children.slice(1);
        const childFold = foldState(child, options);

        const childStarting = startingCommentText(child, options);
        if (childStarting) addComment(rows, rowForNode, 0, childStarting, current);

        if (!isWhite) {
            const hasVariations = options.showVariations && variations.length > 0;
            addTableRow(rows, rowForNode, moveNumber, null, child, false, options, {
                black: childFold,
            });
            addTableMoveNote(rows, rowForNode, child, options);
            if (childFold !== undefined) addFoldRow(rows, rowForNode, 0, child, childFold, options);
            if (hasVariations) addInlineVariationRows(rows, rowForNode, current, 0, options);
            if (child === options.gameEnd)
                addRow(rows, rowForNode, {
                    type: "gameEnd",
                    hasAnalysis: child.children.length > 0,
                });
            if (childFold === true) return;
            current = child;
            continue;
        }

        const black = child.children[0]?.halfMoves % 2 === 0 ? child.children[0] : null;
        const blackFold = black ? foldState(black, options) : undefined;
        const blackVariations = black ? child.children.slice(1) : [];
        const whiteHasNote =
            (options.showComments && child.comment.length > 0) || showsDiagram(child, options);
        const whiteHasVariations = options.showVariations && variations.length > 0;
        const blackHasVariations = options.showVariations && blackVariations.length > 0;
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
            if (childFold !== undefined) addFoldRow(rows, rowForNode, 0, child, childFold, options);
            if (whiteHasVariations) addInlineVariationRows(rows, rowForNode, current, 0, options);
            if (child === options.gameEnd)
                addRow(rows, rowForNode, {
                    type: "gameEnd",
                    hasAnalysis: child.children.length > 0,
                });
            if (childFold === true) return;

            if (black) {
                if (blackStarting) addComment(rows, rowForNode, 0, blackStarting, child);
                addTableRow(rows, rowForNode, moveNumber, null, black, false, options, {
                    black: blackFold,
                });
                addTableMoveNote(rows, rowForNode, black, options);
                if (blackFold !== undefined)
                    addFoldRow(rows, rowForNode, 0, black, blackFold, options);
                if (blackHasVariations) addInlineVariationRows(rows, rowForNode, child, 0, options);
            }
        } else {
            addTableRow(rows, rowForNode, moveNumber, child, black, false, options, {
                black: blackFold,
            });
            if (black) addTableMoveNote(rows, rowForNode, black, options);
            if (black && blackFold !== undefined)
                addFoldRow(rows, rowForNode, 0, black, blackFold, options);
            if (blackHasVariations) addInlineVariationRows(rows, rowForNode, child, 0, options);
        }

        if (black && black === options.gameEnd)
            addRow(rows, rowForNode, { type: "gameEnd", hasAnalysis: black.children.length > 0 });
        if (blackFold === true) return;

        current = black ?? child;
    }
}

/**
 * The moves from the root to the focus as one plain line: every move with its comment, no side
 * lines, no fold points. Table view pairs a White move with Black's reply as the main line does.
 */
function appendLeadInRows(
    rows: NotationRow[],
    rowForNode: Map<TreeNode, number>,
    leadIn: TreeNode[],
    options: RowBuildOptions,
): void {
    if (options.tableView) {
        for (let i = 0; i < leadIn.length; i += 1) {
            const node = leadIn[i];
            const parent = i === 0 ? options.index.root : leadIn[i - 1];
            const starting = startingCommentText(node, options);
            if (starting) addComment(rows, rowForNode, 0, starting, parent);
            const moveNumber = Math.ceil(node.halfMoves / 2);
            const next = leadIn[i + 1];
            const isWhite = node.halfMoves % 2 === 1;
            const pairs =
                isWhite &&
                next !== undefined &&
                next.halfMoves % 2 === 0 &&
                !(options.showComments && node.comment.length > 0) &&
                !showsDiagram(node, options) &&
                startingCommentText(next, options) === "";
            if (pairs) {
                addTableRow(rows, rowForNode, moveNumber, node, next, false, options);
                addTableMoveNote(rows, rowForNode, next, options);
                i += 1;
            } else if (isWhite) {
                addTableRow(rows, rowForNode, moveNumber, node, null, next !== undefined, options);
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
        if (moves.length > 0) addRow(rows, rowForNode, { type: "moves", depth: 0, moves });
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
        if (node.positionName !== undefined) move.positionName = node.positionName;
        moves.push(move);
        first = diagram;
        if (diagram) {
            flush();
            addDiagram(rows, rowForNode, 0, node, options);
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
        collapseKeys: new Map(),
        defaultFolded: partNodes - 1 > FOLD_BY_DEFAULT_ABOVE_NODES,
    };

    if (showsDiagram(root, options)) {
        addDiagram(rows, rowForNode, 0, root, options);
    } else if (options.showComments && root.comment.length > 0) {
        addComment(rows, rowForNode, 0, root.comment, root);
    }

    const focusPath = focus ? pathForNotationNode(index, focus) : undefined;
    if (focus && focusPath !== undefined) {
        const leadIn: TreeNode[] = [];
        let node = root;
        for (const childIndex of focusPath) {
            node = node.children[childIndex];
            leadIn.push(node);
        }
        appendLeadInRows(rows, rowForNode, leadIn, buildOptions);
        addRow(rows, rowForNode, { type: "focusBoundary" });
        if (options.tableView) {
            appendTableRows(rows, rowForNode, focus, buildOptions);
        } else {
            appendInlineTasks(
                rows,
                rowForNode,
                [{ parent: focus, childIndex: 0, depth: 0, first: true }],
                buildOptions,
            );
        }
    } else if (options.tableView) {
        appendTableRows(rows, rowForNode, root, buildOptions);
    } else {
        appendMainlineInlineRows(rows, rowForNode, root, buildOptions);
    }

    return { rows, index, rowForNode };
}
