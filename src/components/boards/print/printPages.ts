/**
 * Pagination of the printed game. WebKit, which prints on Linux and macOS, lays a multi-column
 * flow out as one column on paper and has no page-margin boxes for page numbers (measured
 * 2026-12-15 with WebKitGTK 2.52), so Studio cuts the flow into column slices itself and prints
 * fixed-size page boxes that ask the print engine for nothing but a page break between them.
 */

/** CSS pixels per millimetre: the print and screen pixel is 1/96 inch. */
export const PX_PER_MM = 96 / 25.4;

/**
 * The printable area every page box takes: it fits inside both A4 (180 × 267 mm) and US Letter
 * (185.9 × 249.4 mm) at the 15 mm margins the stylesheet and the Linux page setup ask for, so
 * neither paper choice in the platform dialog splits or crowds a page.
 */
export const PAGE_WIDTH_MM = 180;
export const PAGE_HEIGHT_MM = 247;
/** The page margin on paper, as `@page` and the Linux page setup set it; the preview draws it. */
export const PAGE_MARGIN_MM = 15;
export const COLUMN_GAP_MM = 8;

/**
 * How much larger the paged document is laid out on screen, so that a CSS pixel of it is a whole
 * number of device pixels (PrintDocument.module.css says why). 1 on a display with a whole scale.
 */
export function screenZoom(): number {
    const pixelRatio = window.devicePixelRatio || 1;
    return Math.ceil(pixelRatio) / pixelRatio;
}

/** A vertical extent in the measured flow, in CSS pixels from the flow's top. */
export type Span = { top: number; bottom: number };

/** What the flow measurement reports: its height and every extent a cut must not cross. */
export type FlowMetrics = {
    height: number;
    /** Line boxes and atomic blocks (a diagram with its caption, the game end). */
    spans: Span[];
};

/** One column of one page: the flow slice `[start, end)`. */
export type ColumnSlice = { start: number; end: number };

export type PrintPage = { columns: ColumnSlice[] };

/** Slack for sub-pixel rounding between adjacent line boxes. */
const EPSILON = 0.5;

/**
 * Every y where the flow may be cut. A candidate is the bottom of a span that no other span
 * straddles; the cut sits in the middle of the gap below it, before the next span's top, so an
 * underline or a figurine that paints into the line's half-leading stays in its column.
 */
export function legalCuts({ height, spans }: FlowMetrics): number[] {
    // Sorted by top with a running maximum of the bottoms, so each candidate is one binary search.
    const sorted = [...spans].sort((a, b) => a.top - b.top);
    const tops = sorted.map((span) => span.top);
    const maxBottom: number[] = [];
    for (const [index, span] of sorted.entries()) {
        maxBottom.push(Math.max(span.bottom, index > 0 ? maxBottom[index - 1] : -Infinity));
    }
    /** How many spans start before `y`. */
    const startingBefore = (y: number) => {
        let low = 0;
        let high = tops.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (tops[middle] < y) low = middle + 1;
            else high = middle;
        }
        return low;
    };
    const cuts = new Set<number>([height]);
    for (const { bottom } of sorted) {
        if (bottom <= 0 || bottom >= height) continue;
        const before = startingBefore(bottom - EPSILON);
        if (before > 0 && maxBottom[before - 1] > bottom + EPSILON) continue;
        const nextTop = before < tops.length ? Math.min(tops[before], height) : height;
        cuts.add(Math.max(bottom, (bottom + nextTop) / 2));
    }
    return [...cuts].filter((y) => y > 0 && y <= height).sort((a, b) => a - b);
}

/**
 * Fills columns greedily: each column takes the longest slice that ends at a legal cut and fits
 * its height. A block taller than a column is cut at the column's height, so pagination always
 * progresses. The first page's columns are shorter by the game header above them.
 */
export function paginate(
    metrics: FlowMetrics,
    {
        columns,
        columnHeight,
        firstColumnHeight,
    }: { columns: number; columnHeight: number; firstColumnHeight: number },
): PrintPage[] {
    const cuts = legalCuts(metrics);
    const pages: PrintPage[] = [];
    let start = 0;
    // A page always exists, also for an empty flow: the header and the result print on it.
    do {
        const page: PrintPage = { columns: [] };
        const height = Math.max(1, pages.length === 0 ? firstColumnHeight : columnHeight);
        for (
            let column = 0;
            column < columns && (start < metrics.height || column === 0);
            column++
        ) {
            const limit = start + height;
            let end: number;
            if (metrics.height <= limit) {
                end = metrics.height;
            } else {
                end = start + height;
                for (let index = cuts.length - 1; index >= 0; index--) {
                    if (cuts[index] <= limit && cuts[index] > start) {
                        end = cuts[index];
                        break;
                    }
                }
            }
            page.columns.push({ start, end });
            start = end;
        }
        pages.push(page);
    } while (start < metrics.height);
    return pages;
}
