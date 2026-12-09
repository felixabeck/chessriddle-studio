import { COMPACT_MOVE_COLUMN_WIDTH, MOVE_COLUMN_WIDTH } from "./OpeningsTable";

/**
 * Room one small header icon takes at the end of the sources line, its gap included; two icons
 * give the collapsed caption line's 3.5rem reserve.
 */
const HEADER_ACTION_RESERVE_REM = 1.75;
/**
 * Overlay or line (`headerActionsPlacement`): the narrowest a source cell may become beside the
 * icons and still show its select.
 */
const MIN_CELL_BESIDE_ICONS_REM = 7;
/**
 * Stacked or side by side (`sourcesStacked`): the narrowest table column a source can keep beside
 * the others, since its controls wrap or cut their labels short down to one small icon button and
 * the cell's padding.
 */
const MIN_UNSTACKED_COLUMN_REM = 4;
/** `--explorer-scrollbar-size` in `DatabasePanel.module.css`, reserved after several sources. */
const SCROLLBAR_STRIP_PX = 12;

/** The width of one source's column when `sourceCount` sources line up with the move table. */
function sourceColumnWidthPx(wrapperWidthPx: number, sourceCount: number): number {
    if (sourceCount <= 1) return wrapperWidthPx;
    const moveColumnPx = sourceCount > 2 ? COMPACT_MOVE_COLUMN_WIDTH : MOVE_COLUMN_WIDTH;
    return (wrapperWidthPx - SCROLLBAR_STRIP_PX - moveColumnPx) / sourceCount;
}

/**
 * Whether several sources stack, each over the header's full width, instead of lining up with
 * the move table's columns: a column narrower than `MIN_UNSTACKED_COLUMN_REM` cannot hold its
 * controls even when they wrap. An unmeasured wrapper (width 0) counts as fitting.
 */
export function sourcesStacked({
    wrapperWidthPx,
    sourceCount,
    rootFontPx,
}: {
    wrapperWidthPx: number;
    sourceCount: number;
    rootFontPx: number;
}): boolean {
    if (sourceCount <= 1 || wrapperWidthPx <= 0) return false;
    return sourceColumnWidthPx(wrapperWidthPx, sourceCount) < MIN_UNSTACKED_COLUMN_REM * rootFontPx;
}

/** The inline-end room the last source cell keeps free for `iconCount` header icons. */
export function headerActionsReserveRem(iconCount: number): number {
    return iconCount * HEADER_ACTION_RESERVE_REM;
}

/**
 * Whether the header's icons sit over the end of the sources line (`"overlay"`) or on their own
 * line above it (`"line"`), because the last source cell would be too narrow beside them.
 * The collapsed captions always overlay, and an unmeasured wrapper (width 0) counts as fitting.
 */
export function headerActionsPlacement({
    collapsed,
    wrapperWidthPx,
    sourceCount,
    iconCount,
    rootFontPx,
}: {
    collapsed: boolean;
    wrapperWidthPx: number;
    sourceCount: number;
    iconCount: number;
    rootFontPx: number;
}): "overlay" | "line" {
    if (collapsed || wrapperWidthPx <= 0) return "overlay";
    const columnWidthPx = sourceColumnWidthPx(wrapperWidthPx, sourceCount);
    const neededPx = (headerActionsReserveRem(iconCount) + MIN_CELL_BESIDE_ICONS_REM) * rootFontPx;
    return columnWidthPx >= neededPx ? "overlay" : "line";
}
