import type { MosaicBranch, MosaicNode, MosaicParent } from "react-mosaic-component";

// Mosaic's row divider extends three pixels into each tile.
export const PANE_FLOOR_REM = 20;
export const MOSAIC_DIVIDER_ALLOWANCE_PX = 6;
/**
 * A pulled-out engine card's least width, the pane floor: its compact header
 * (BestMoves.module.css) fits there with depth shown and a few title characters.
 */
export const ENGINE_AREA_FLOOR_REM = PANE_FLOOR_REM;
/** The text and padding of a tab beside the board, which grow with the text size. */
const TAB_LINE_REM = 2.25;
/** The fixed rest: borders, padding and margins of the line (BoardTabList) and of its tile. */
const TAB_LINE_FRAME_PX = 25;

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

const HALF_DIVIDER_PX = MOSAIC_DIVIDER_ALLOWANCE_PX / 2;
// Percentages turned back into pixels lose a unit in the last place; a floor met within this
// many pixels is met.
const FLOOR_TOLERANCE_PX = 1e-6;

type Axis = MosaicParent<string>["direction"];
/** A leaf's pixels along an axis: its floor (0 for none), or the least it keeps when pushed. */
type LeafPixels<Leaf extends string> = (leaf: Leaf, axis: Axis) => number;
type PaneSize = { width: number; height: number };

/**
 * The least size along `axis` a subtree needs so that every leaf gets its `leafFloor` pixels.
 * Along a split each side with a floor also reserves its half of the divider, the same half that
 * `enforceLeafFloors` takes off that side's share.
 */
function floorSize<Leaf extends string>(
    node: MosaicNode<Leaf>,
    axis: Axis,
    leafFloor: LeafPixels<Leaf>,
): number {
    if (typeof node === "string") return leafFloor(node, axis);
    const first = floorSize(node.first, axis, leafFloor);
    const second = floorSize(node.second, axis, leafFloor);
    if (node.direction !== axis) return Math.max(first, second);
    const side = (floor: number) => (floor > 0 ? floor + HALF_DIVIDER_PX : 0);
    return side(first) + side(second);
}

/**
 * Moves each divider just far enough that every leaf of an arrangement of this size keeps its
 * `leafFloor` pixels. A split whose two sides cannot both fit keeps its divider, and so does every
 * split along an axis without a size (0). Untouched subtrees keep their identity, and so does the
 * whole tree when nothing moves.
 */
export function enforceLeafFloors<Leaf extends string>(
    node: MosaicNode<Leaf>,
    size: PaneSize,
    leafFloor: LeafPixels<Leaf>,
): MosaicNode<Leaf> {
    if (typeof node === "string") return node;
    const axis = node.direction;
    const length = axis === "row" ? size.width : size.height;
    const current = node.splitPercentage ?? 50;
    let split = current;
    if (length > 0) {
        const firstFloor = floorSize(node.first, axis, leafFloor);
        const secondFloor = floorSize(node.second, axis, leafFloor);
        const least = firstFloor > 0 ? ((firstFloor + HALF_DIVIDER_PX) / length) * 100 : 0;
        const most = secondFloor > 0 ? 100 - ((secondFloor + HALF_DIVIDER_PX) / length) * 100 : 100;
        if (least <= most + (FLOOR_TOLERANCE_PX / length) * 100) {
            // The tolerance may let a bound pass a hair outside 0-100, which Mosaic and storage
            // reject.
            const clamped = Math.min(Math.max(current, least), most);
            split = Math.min(Math.max(clamped, 0), 100);
        }
    }
    // Each side's own share excludes its half of this divider, as its floor did above.
    const firstLength = (length * split) / 100;
    const side = (child: MosaicNode<Leaf>, share: number) => {
        const own = Math.max(share - HALF_DIVIDER_PX, 0);
        return enforceLeafFloors(
            child,
            axis === "row" ? { ...size, width: own } : { ...size, height: own },
            leafFloor,
        );
    };
    const first = side(node.first, firstLength);
    const second = side(node.second, length - firstLength);
    if (first === node.first && second === node.second && split === current) return node;
    return { ...node, first, second, splitPercentage: split };
}

/** Least height a pane keeps while a divider pushes it: its title bar and the tile's margins. */
const PUSHED_PANE_HEIGHT_REM = 3;
/** Least width a pane keeps while a divider pushes it: the grip, icon and start of its title. */
const PUSHED_PANE_WIDTH_REM = 8;

/**
 * The least pixels each leaf keeps while a divider pushes it. `leafFloor` is the floor of
 * `enforceLeafFloors`, which a leaf with one keeps together with its dividers' allowance.
 */
function pushedPaneLeast<Leaf extends string>(
    rootFont: number,
    leafFloor: LeafPixels<Leaf>,
): LeafPixels<Leaf> {
    return (leaf, axis) => {
        const floor = leafFloor(leaf, axis);
        if (floor > 0) return floor + MOSAIC_DIVIDER_ALLOWANCE_PX;
        return (axis === "column" ? PUSHED_PANE_HEIGHT_REM : PUSHED_PANE_WIDTH_REM) * rootFont;
    };
}

function splitOf(node: MosaicParent<string>) {
    return node.splitPercentage ?? 50;
}

/** How far `node`, now `size` pixels along `axis`, shrinks. A smaller leaf stays as it is. */
function leastSize<Leaf extends string>(
    node: MosaicNode<Leaf>,
    axis: Axis,
    size: number,
    leafLeast: LeafPixels<Leaf>,
): number {
    if (typeof node === "string") return Math.min(size, leafLeast(node, axis));
    if (node.direction !== axis) {
        return Math.max(
            leastSize(node.first, axis, size, leafLeast),
            leastSize(node.second, axis, size, leafLeast),
        );
    }
    const firstSize = (size * splitOf(node)) / 100;
    return (
        leastSize(node.first, axis, firstSize, leafLeast) +
        leastSize(node.second, axis, size - firstSize, leafLeast)
    );
}

/**
 * Resizes `node` from `from` to `to` pixels along `axis` by moving its `edge` side. The pane at
 * that edge takes the whole change. Once it is at its least size, the next pane gives way, and
 * below the sum of all least sizes they shrink together.
 */
function resizeAtEdge<Leaf extends string>(
    node: MosaicNode<Leaf>,
    axis: Axis,
    from: number,
    to: number,
    edge: MosaicBranch,
    leafLeast: LeafPixels<Leaf>,
): MosaicNode<Leaf> {
    if (typeof node === "string" || from === to || !(to > 0)) return node;
    const resizeChild = (child: MosaicNode<Leaf>, childFrom: number, childTo: number) =>
        resizeAtEdge(child, axis, childFrom, childTo, edge, leafLeast);
    if (node.direction !== axis) {
        const first = resizeChild(node.first, from, to);
        const second = resizeChild(node.second, from, to);
        return first === node.first && second === node.second ? node : { ...node, first, second };
    }
    const firstFrom = (from * splitOf(node)) / 100;
    const secondFrom = from - firstFrom;
    const [near, nearFrom, far, farFrom] =
        edge === "first"
            ? [node.first, firstFrom, node.second, secondFrom]
            : [node.second, secondFrom, node.first, firstFrom];
    const nearLeast = leastSize(near, axis, nearFrom, leafLeast);
    const farLeast = leastSize(far, axis, farFrom, leafLeast);
    let farTo = Math.min(farFrom, to - nearLeast);
    if (farTo < farLeast) farTo = (to * farLeast) / (nearLeast + farLeast);
    const firstTo = edge === "first" ? to - farTo : farTo;
    return {
        ...node,
        first: resizeChild(node.first, firstFrom, firstTo),
        second: resizeChild(node.second, secondFrom, to - firstTo),
        // Rounding may pass 0-100 by a hair, which Mosaic and storage reject.
        splitPercentage: Math.min(Math.max((firstTo / to) * 100, 0), 100),
    };
}

function moveDivider<Leaf extends string>(
    start: MosaicNode<Leaf>,
    shown: MosaicNode<Leaf>,
    next: MosaicNode<Leaf>,
    width: number,
    height: number,
    leafLeast: LeafPixels<Leaf>,
): MosaicNode<Leaf> | null {
    if (
        next === shown ||
        typeof start === "string" ||
        typeof shown === "string" ||
        typeof next === "string" ||
        start.direction !== next.direction
    ) {
        return null;
    }
    const axis = start.direction;
    const size = axis === "row" ? width : height;
    const from = (size * splitOf(start)) / 100;
    if (splitOf(next) !== splitOf(shown)) {
        const to = (size * splitOf(next)) / 100;
        return {
            ...start,
            // The moved divider is the first side's end and the second side's beginning.
            first: resizeAtEdge(start.first, axis, from, to, "second", leafLeast),
            second: resizeAtEdge(start.second, axis, size - from, size - to, "first", leafLeast),
            splitPercentage: splitOf(next),
        };
    }
    const move = (side: MosaicBranch, sideSize: number) =>
        moveDivider(
            start[side],
            shown[side],
            next[side],
            axis === "row" ? sideSize : width,
            axis === "row" ? height : sideSize,
            leafLeast,
        );
    const first = move("first", from);
    if (first) return { ...start, first };
    const second = move("second", size - from);
    return second && { ...start, second };
}

/**
 * The arrangement after a divider drag that resizes only the panes touching the divider.
 *
 * Mosaic nests pairs and stores one percentage per pair, so the split it reports for a drag
 * (`next`, against the `shown` arrangement it rendered) would scale every pane on both sides.
 * Sizes are taken from `start`, the arrangement when the drag began, so panes that were pushed
 * get their size back when the same drag returns. The result keeps every `leafFloor`, as after
 * `enforceLeafFloors`.
 */
export function resizeBesideDivider<Leaf extends string>(
    start: MosaicNode<Leaf>,
    shown: MosaicNode<Leaf>,
    next: MosaicNode<Leaf>,
    { width, height }: PaneSize,
    rootFont: number,
    leafFloor: LeafPixels<Leaf>,
): MosaicNode<Leaf> {
    // A divider stopped by a width floor must not move the panes behind it, so it stops first. One
    // that reaches a height floor passes the push on, as at a title bar.
    const stopped = enforceLeafFloors(next, { width, height: 0 }, leafFloor);
    if (!(width > 0 && height > 0)) return stopped;
    const leafLeast = pushedPaneLeast(rootFont, leafFloor);
    const resized = moveDivider(start, shown, stopped, width, height, leafLeast);
    return resized ? enforceLeafFloors(resized, { width, height }, leafFloor) : stopped;
}
