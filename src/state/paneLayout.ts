import type { MosaicBranch, MosaicNode, MosaicParent, MosaicPath } from "react-mosaic-component";

// Mosaic's row divider extends three pixels into each tile.
export const PANE_FLOOR_REM = 20;
export const MOSAIC_DIVIDER_ALLOWANCE_PX = 6;
/**
 * A pulled-out engine card's least width, the pane floor: its compact header
 * (BestMoves.module.css) fits there with depth shown and a few title characters.
 */
export const ENGINE_AREA_WIDTH_FLOOR_REM = PANE_FLOOR_REM;
/** A pane's least height: its title bar and the tile's margins. */
export const AREA_HEIGHT_FLOOR_REM = 3;
/** The least width of a pane without a wider floor: the grip, icon and start of its title. */
export const AREA_WIDTH_FLOOR_REM = 8;
/** An engine card's title bar is higher than the others. */
export const ENGINE_AREA_HEIGHT_FLOOR_REM = 3.5;
/** The text and padding of a tab beside the board, which grow with the text size. */
const TAB_LINE_REM = 2.25;
/** The fixed rest: borders, padding and margins of the line (BoardTabList) and of its tile. */
const TAB_LINE_FRAME_PX = 28;

/** The least width of an engine card beside another pane: its floor and half the divider. */
export function engineAreaWidthFloor(rootFont: number) {
    return ENGINE_AREA_WIDTH_FLOOR_REM * rootFont + MOSAIC_DIVIDER_ALLOWANCE_PX / 2;
}

/** The least height of the tabs beside the board: their one line stays whole. */
export function tabsAreaFloor(rootFont: number) {
    return TAB_LINE_REM * rootFont + TAB_LINE_FRAME_PX;
}

/** The least width that gives each of `panes` side-by-side panes its floor. */
function paneFloorWidth(panes: number, rootFont: number) {
    return panes * PANE_FLOOR_REM * rootFont + (panes - 1) * MOSAIC_DIVIDER_ALLOWANCE_PX;
}

/** How many side-by-side panes an arrangement needs across its widest row. */
export function widthInPanes(node: MosaicNode<string>): number {
    if (typeof node === "string") return 1;
    const first = widthInPanes(node.first);
    const second = widthInPanes(node.second);
    return node.direction === "row" ? first + second : Math.max(first, second);
}

/** Whether an arrangement fits inside `width` pixels at `rootFont` pixels per rem. */
export function arrangementFitsWidth(
    node: MosaicNode<string>,
    width: number,
    rootFont: number,
): boolean {
    return width >= paneFloorWidth(widthInPanes(node), rootFont);
}

export function needsTwoPaneStack(width: number, rootFont: number) {
    return width < paneFloorWidth(2, rootFont);
}

// Percentages turned back into pixels lose a unit in the last place; a floor met within this
// many pixels is met.
const FLOOR_TOLERANCE_PX = 1e-6;
/** Decimals kept of a recomputed split, so that one that did not move keeps its stored value. */
const SPLIT_DECIMALS = 9;

type Axis = MosaicParent<string>["direction"];
/** The least pixels a leaf's tile keeps along an axis, its margins included. */
type LeafFloor<Leaf extends string> = (leaf: Leaf, axis: Axis) => number;
type PaneSize = { width: number; height: number };
/** A subtree's pixels along both axes. */
type AxisSizes = Record<Axis, number>;

function splitOf(node: MosaicParent<string>) {
    return node.splitPercentage ?? 50;
}

/** The size of one side of `node`, which is `size` large and split at `split` percent. */
function sideSize(
    node: MosaicParent<string>,
    branch: MosaicBranch,
    size: AxisSizes,
    split = splitOf(node),
): AxisSizes {
    const axis = node.direction;
    const firstSize = (size[axis] * split) / 100;
    return { ...size, [axis]: branch === "first" ? firstSize : size[axis] - firstSize };
}

/** The least size along `axis` a subtree needs so that every leaf keeps its `leafFloor` pixels. */
function leastSize<Leaf extends string>(
    node: MosaicNode<Leaf>,
    axis: Axis,
    leafFloor: LeafFloor<Leaf>,
): number {
    if (typeof node === "string") return leafFloor(node, axis);
    const first = leastSize(node.first, axis, leafFloor);
    const second = leastSize(node.second, axis, leafFloor);
    return node.direction === axis ? first + second : Math.max(first, second);
}

/**
 * Moves each divider just far enough that every leaf of an arrangement of this size keeps its
 * `leafFloor` pixels. Where they cannot all fit, they share the size in proportion to their
 * floors, so none disappears. Splits along an axis without a size (0) stay. Untouched subtrees
 * keep their identity, and so does the whole tree when nothing moves.
 */
export function enforceLeafFloors<Leaf extends string>(
    root: MosaicNode<Leaf>,
    { width, height }: PaneSize,
    leafFloor: LeafFloor<Leaf>,
): MosaicNode<Leaf> {
    const enforce = (node: MosaicNode<Leaf>, size: AxisSizes): MosaicNode<Leaf> => {
        if (typeof node === "string") return node;
        const axis = node.direction;
        const length = size[axis];
        // A divider dragged past its pair is reported outside 0-100, which storage rejects.
        let split = Math.min(Math.max(splitOf(node), 0), 100);
        if (length > 0) {
            const firstLeast = leastSize(node.first, axis, leafFloor);
            const secondLeast = leastSize(node.second, axis, leafFloor);
            const needed = firstLeast + secondLeast;
            if (needed > length + FLOOR_TOLERANCE_PX) {
                split = (firstLeast / needed) * 100;
            } else {
                const minSplit = (firstLeast / length) * 100;
                const maxSplit = 100 - (secondLeast / length) * 100;
                const bounded = Math.min(Math.max(split, minSplit), maxSplit);
                // The tolerance may let a bound pass a hair outside 0-100.
                split = Math.min(Math.max(bounded, 0), 100);
            }
        }
        const first = enforce(node.first, sideSize(node, "first", size, split));
        const second = enforce(node.second, sideSize(node, "second", size, split));
        if (first === node.first && second === node.second && split === splitOf(node)) return node;
        return { ...node, first, second, splitPercentage: split };
    };
    return enforce(root, { row: width, column: height });
}

/**
 * One pane of a stack. Mosaic nests stacked panes as pairs in pairs, in an order that depends on
 * where each pane was dropped. Dragging reads a stack flat, so that order makes no difference.
 */
interface StackPane<Leaf extends string> {
    /** A leaf, or a split across the stack's axis. */
    node: MosaicNode<Leaf>;
    size: number;
    least: number;
}

function stackPanes<Leaf extends string>(
    node: MosaicNode<Leaf>,
    axis: Axis,
    size: number,
    leafFloor: LeafFloor<Leaf>,
): StackPane<Leaf>[] {
    if (typeof node === "string" || node.direction !== axis) {
        // In a window too small for every floor, a pane already below its own stays as it is.
        const least = Math.min(size, leastSize(node, axis, leafFloor));
        return [{ node, size, least }];
    }
    const firstSize = (size * splitOf(node)) / 100;
    return [
        ...stackPanes(node.first, axis, firstSize, leafFloor),
        ...stackPanes(node.second, axis, size - firstSize, leafFloor),
    ];
}

/** `stack` with its panes replaced by `panes`, which are in the same order. */
function withStackPanes<Leaf extends string>(
    stack: MosaicNode<Leaf>,
    axis: Axis,
    panes: StackPane<Leaf>[],
): MosaicNode<Leaf> {
    let next = 0;
    const rebuild = (node: MosaicNode<Leaf>): { node: MosaicNode<Leaf>; size: number } => {
        if (typeof node === "string" || node.direction !== axis) return panes[next++];
        const first = rebuild(node.first);
        const second = rebuild(node.second);
        const size = first.size + second.size;
        const splitPercentage =
            size > 0 ? Number(((first.size / size) * 100).toFixed(SPLIT_DECIMALS)) : splitOf(node);
        return {
            node: { ...node, first: first.node, second: second.node, splitPercentage },
            size,
        };
    };
    return rebuild(stack).node;
}

/**
 * Grows (`change` > 0) or shrinks the panes on one side of a line; `edge` is their side that faces
 * it. The pane at the line takes a growth whole. A shrinking pane stops at its least size and
 * passes the rest to the next one.
 */
function resizePanes<Leaf extends string>(
    panes: StackPane<Leaf>[],
    axis: Axis,
    change: number,
    edge: MosaicBranch,
    leafFloor: LeafFloor<Leaf>,
): StackPane<Leaf>[] {
    let remaining = change;
    const resize = (pane: StackPane<Leaf>): StackPane<Leaf> => {
        const own = remaining > 0 ? remaining : Math.max(remaining, pane.least - pane.size);
        if (own === 0) return pane;
        remaining -= own;
        return {
            ...pane,
            node: resizeAtEdge(pane.node, axis, pane.size, own, edge, leafFloor),
            size: pane.size + own,
        };
    };
    if (edge === "first") return panes.map(resize);
    return [...panes].reverse().map(resize).reverse();
}

/** Resizes the panes inside `node` along `axis` as its `edge` side moves by `change` pixels. */
function resizeAtEdge<Leaf extends string>(
    node: MosaicNode<Leaf>,
    axis: Axis,
    size: number,
    change: number,
    edge: MosaicBranch,
    leafFloor: LeafFloor<Leaf>,
): MosaicNode<Leaf> {
    if (typeof node === "string") return node;
    if (node.direction === axis) {
        const panes = stackPanes(node, axis, size, leafFloor);
        return withStackPanes(node, axis, resizePanes(panes, axis, change, edge, leafFloor));
    }
    const first = resizeAtEdge(node.first, axis, size, change, edge, leafFloor);
    const second = resizeAtEdge(node.second, axis, size, change, edge, leafFloor);
    return first === node.first && second === node.second ? node : { ...node, first, second };
}

function sameShape(a: MosaicNode<string>, b: MosaicNode<string>): boolean {
    if (typeof a === "string" || typeof b === "string") return a === b;
    return (
        a.direction === b.direction && sameShape(a.first, b.first) && sameShape(a.second, b.second)
    );
}

/** The path to the split whose percentage differs between two arrangements of the same shape. */
function movedSplitPath(shown: MosaicNode<string>, next: MosaicNode<string>): MosaicPath | null {
    if (shown === next || typeof shown === "string" || typeof next === "string") return null;
    if (splitOf(shown) !== splitOf(next)) return [];
    for (const branch of ["first", "second"] as const) {
        const rest = movedSplitPath(shown[branch], next[branch]);
        if (rest) return [branch, ...rest];
    }
    return null;
}

function nodeAt<Leaf extends string>(node: MosaicNode<Leaf>, path: MosaicPath): MosaicNode<Leaf> {
    return path.reduce((at, branch) => (typeof at === "string" ? at : at[branch]), node);
}

function replaceAt<Leaf extends string>(
    node: MosaicNode<Leaf>,
    path: MosaicPath,
    replacement: MosaicNode<Leaf>,
): MosaicNode<Leaf> {
    if (path.length === 0 || typeof node === "string") return replacement;
    const [branch, ...rest] = path;
    return { ...node, [branch]: replaceAt(node[branch], rest, replacement) };
}

function paneCount(node: MosaicNode<string>, axis: Axis): number {
    if (typeof node === "string" || node.direction !== axis) return 1;
    return paneCount(node.first, axis) + paneCount(node.second, axis);
}

/** The divider of one split, seen in the whole stack it belongs to. */
interface StackLine {
    /** The path to the stack's root, the outermost of a run of nested splits along one axis. */
    stackPath: MosaicPath;
    stackSize: number;
    axis: Axis;
    /** How many of the stack's panes are before the line. */
    panesBefore: number;
    /** The line's pixels from the stack's beginning. */
    position: number;
}

/** The line of the split at `path`, or where it would be with that split at `split` percent. */
function stackLine(
    root: MosaicNode<string>,
    path: MosaicPath,
    { width, height }: PaneSize,
    split?: number,
): StackLine | null {
    let node = root;
    let size: AxisSizes = { row: width, column: height };
    let stackSizes = size;
    let stackDepth = 0;
    let panesBefore = 0;
    let offset = 0;
    for (const [depth, branch] of path.entries()) {
        if (typeof node === "string") return null;
        const child = node[branch];
        const childSize = sideSize(node, branch, size);
        if (typeof child !== "string" && child.direction !== node.direction) {
            stackSizes = childSize;
            stackDepth = depth + 1;
            panesBefore = 0;
            offset = 0;
        } else if (branch === "second") {
            panesBefore += paneCount(node.first, node.direction);
            offset += (size[node.direction] * splitOf(node)) / 100;
        }
        node = child;
        size = childSize;
    }
    if (typeof node === "string") return null;
    const axis = node.direction;
    return {
        stackPath: path.slice(0, stackDepth),
        stackSize: stackSizes[axis],
        axis,
        panesBefore: panesBefore + paneCount(node.first, axis),
        position: offset + (size[axis] * (split ?? splitOf(node))) / 100,
    };
}

/**
 * The arrangement after a divider drag. The pane on one side of the line grows. The pane on the
 * other side gives way down to its `leafFloor` and then pushes the next one, up to the end of the
 * stack the line belongs to. The line stops when no pane there can give more.
 *
 * Mosaic nests stacked panes in pairs and reports a drag (`next`, against the `shown` arrangement
 * it rendered) as a percentage of one pair, so the pointer may lie outside 0-100. Sizes are taken
 * from `start`, the arrangement when the drag began, so panes that were pushed get their size
 * back when the same drag returns.
 */
export function resizeBesideDivider<Leaf extends string>(
    start: MosaicNode<Leaf>,
    shown: MosaicNode<Leaf>,
    next: MosaicNode<Leaf>,
    size: PaneSize,
    leafFloor: LeafFloor<Leaf>,
): MosaicNode<Leaf> {
    const path = movedSplitPath(shown, next);
    const moved = path && nodeAt(next, path);
    if (!path || !moved || typeof moved === "string" || !(size.width > 0 && size.height > 0)) {
        return enforceLeafFloors(next, size, leafFloor);
    }
    const from = sameShape(start, shown) ? start : shown;
    const line = stackLine(from, path, size);
    const pointer = stackLine(shown, path, size, splitOf(moved));
    if (!line || !pointer) return shown;
    const { stackPath, stackSize, axis, panesBefore } = line;
    const distance = pointer.position - line.position;
    // A pair without any pixels has no position to report.
    if (!Number.isFinite(distance)) return shown;

    const stackNode = nodeAt(from, stackPath);
    const panes = stackPanes(stackNode, axis, stackSize, leafFloor);
    const before = panes.slice(0, panesBefore);
    const after = panes.slice(panesBefore);
    const room = (distance > 0 ? after : before).reduce(
        (sum, pane) => sum + pane.size - pane.least,
        0,
    );
    const change = Math.min(Math.max(distance, -room), room);
    if (change === 0) return from;
    const resized = [
        ...resizePanes(before, axis, change, "second", leafFloor),
        ...resizePanes(after, axis, -change, "first", leafFloor),
    ];
    return replaceAt(from, stackPath, withStackPanes(stackNode, axis, resized));
}
