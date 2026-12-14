import type { MosaicNode } from "react-mosaic-component";

// Mosaic's row divider extends three pixels into each tile.
export const PANE_FLOOR_REM = 20;
export const MOSAIC_DIVIDER_ALLOWANCE_PX = 6;
/**
 * A pulled-out engine card's least width, the pane floor: its compact header
 * (BestMoves.module.css) fits there with depth shown and a few title characters.
 */
export const ENGINE_AREA_FLOOR_REM = PANE_FLOOR_REM;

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

/**
 * The least width a subtree needs so that every leaf gets its `leafFloor` pixels. Inside a row
 * each side with a floor also reserves its half of the row's divider, the same half that
 * `enforceLeafFloors` takes off that side's share.
 */
function floorWidth<Leaf extends string>(
    node: MosaicNode<Leaf>,
    leafFloor: (leaf: Leaf) => number,
): number {
    if (typeof node === "string") return leafFloor(node);
    const first = floorWidth(node.first, leafFloor);
    const second = floorWidth(node.second, leafFloor);
    if (node.direction === "column") return Math.max(first, second);
    const side = (floor: number) => (floor > 0 ? floor + HALF_DIVIDER_PX : 0);
    return side(first) + side(second);
}

/**
 * Moves each row divider just far enough that every leaf of a `width`-pixel arrangement keeps
 * its `leafFloor` pixels (0 for no floor). A row whose two sides cannot both fit keeps its
 * divider. Untouched subtrees keep their identity, and so does the whole tree when nothing moves.
 */
export function enforceLeafFloors<Leaf extends string>(
    node: MosaicNode<Leaf>,
    width: number,
    leafFloor: (leaf: Leaf) => number,
): MosaicNode<Leaf> {
    if (typeof node === "string" || !(width > 0)) return node;
    if (node.direction === "column") {
        const first = enforceLeafFloors(node.first, width, leafFloor);
        const second = enforceLeafFloors(node.second, width, leafFloor);
        return first === node.first && second === node.second ? node : { ...node, first, second };
    }
    const current = node.splitPercentage ?? 50;
    let split = current;
    const firstFloor = floorWidth(node.first, leafFloor);
    const secondFloor = floorWidth(node.second, leafFloor);
    const least = firstFloor > 0 ? ((firstFloor + HALF_DIVIDER_PX) / width) * 100 : 0;
    const most = secondFloor > 0 ? 100 - ((secondFloor + HALF_DIVIDER_PX) / width) * 100 : 100;
    if (least <= most + (FLOOR_TOLERANCE_PX / width) * 100) {
        // The tolerance may let a bound pass a hair outside 0-100, which Mosaic and storage reject.
        const clamped = Math.min(Math.max(current, least), most);
        split = Math.min(Math.max(clamped, 0), 100);
    }
    // Each side's own share excludes its half of this row's divider, as its floor did above.
    const firstWidth = (width * split) / 100;
    const first = enforceLeafFloors(node.first, firstWidth - HALF_DIVIDER_PX, leafFloor);
    const second = enforceLeafFloors(node.second, width - firstWidth - HALF_DIVIDER_PX, leafFloor);
    if (first === node.first && second === node.second && split === current) return node;
    return { ...node, first, second, splitPercentage: split };
}
