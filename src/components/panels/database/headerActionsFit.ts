import { COMPACT_MOVE_COLUMN_WIDTH, MOVE_COLUMN_WIDTH } from "./OpeningsTable";

/**
 * Room one small header icon takes at the end of the sources line, its gap included; two icons
 * give the collapsed caption line's 3.5rem reserve.
 */
const HEADER_ACTION_RESERVE_REM = 1.75;
/** The narrowest a source cell may become beside the icons and still show its select. */
const MIN_SOURCE_CELL_REM = 7;
/** `--explorer-scrollbar-size` in `DatabasePanel.module.css`, reserved after several sources. */
const SCROLLBAR_STRIP_PX = 12;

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
    const columnWidthPx =
        sourceCount > 1
            ? (wrapperWidthPx -
                  SCROLLBAR_STRIP_PX -
                  (sourceCount > 2 ? COMPACT_MOVE_COLUMN_WIDTH : MOVE_COLUMN_WIDTH)) /
              sourceCount
            : wrapperWidthPx;
    const neededPx = (headerActionsReserveRem(iconCount) + MIN_SOURCE_CELL_REM) * rootFontPx;
    return columnWidthPx >= neededPx ? "overlay" : "line";
}
