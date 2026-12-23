import { BOOK_PAGE_UNITS, type PageArea } from "@/utils/book";
import { MAX_BOOK_ZOOM, MIN_BOOK_ZOOM } from "@/state/bookView";

/**
 * Where a book's pages stand in the Book panel, and what a wheel does to them. Pure functions and
 * one small state machine; the components hold the elements.
 */

/** Room between two pages of the list, in pixels. */
export const PAGE_GAP = 8;
/** Room around a single page, in pixels. */
export const PAGE_MARGIN = 8;
/** Scroll positions are whole pixels in some webviews. */
export const SCROLL_SLACK = 1;

/** What − and + step through. */
const ZOOM_LEVELS = [MIN_BOOK_ZOOM, 0.67, 0.8, 1, 1.25, 1.5, 2, 2.5, 3, MAX_BOOK_ZOOM];
/** A zoom this close to a level counts as that level. */
const SAME_ZOOM = 0.01;
/** Zoom per wheel pixel, as an exponent: one notch (about 120 px) is a fifth larger. */
const ZOOM_PER_PIXEL = 0.0015;
const MAX_ZOOM_WHEEL_PIXELS = 120;
/** A wheel zoom this close to the fit shows the fit itself, where a wheel turns whole pages. */
const FIT_SNAP = 0.05;

/** The next level above (`1`) or below (`-1`), or `null` at the end. */
export function zoomStep(zoom: number, direction: 1 | -1): number | null {
    const levels = direction === 1 ? ZOOM_LEVELS : ZOOM_LEVELS.toReversed();
    return (
        levels.find((level) =>
            direction === 1 ? level > zoom + SAME_ZOOM : level < zoom - SAME_ZOOM,
        ) ?? null
    );
}

/** The zoom a wheel of `pixels` leads to, before it snaps to the fit. */
export function wheelZoom(zoom: number, pixels: number): number {
    const delta = Math.min(Math.max(pixels, -MAX_ZOOM_WHEEL_PIXELS), MAX_ZOOM_WHEEL_PIXELS);
    const next = zoom * Math.exp(-delta * ZOOM_PER_PIXEL);
    return Math.min(Math.max(next, MIN_BOOK_ZOOM), MAX_BOOK_ZOOM);
}

export function snappedZoom(zoom: number): number {
    return Math.abs(zoom - 1) < FIT_SNAP ? 1 : zoom;
}

const safeRatio = (ratio: number | undefined) => (ratio !== undefined && ratio > 0 ? ratio : 1);

export interface PageSize {
    width: number;
    height: number;
}

export function sizeAt(width: number, ratio: number | undefined): PageSize {
    return { width, height: width / safeRatio(ratio) };
}

/** A page's size when the whole of it fits into `box` at zoom 1. */
export function fittedPage(box: PageSize, ratio: number | undefined, zoom: number): PageSize {
    const width = Math.max(
        0,
        Math.min(box.width - 2 * PAGE_MARGIN, (box.height - 2 * PAGE_MARGIN) * safeRatio(ratio)),
    );
    return sizeAt(width * zoom, ratio);
}

/** Cumulative top offsets of every page in the list (and the total height at the end). */
export function pageOffsets(ratios: readonly number[], width: number): number[] {
    const offsets = [0];
    for (const ratio of ratios) {
        offsets.push(offsets[offsets.length - 1]! + sizeAt(width, ratio).height + PAGE_GAP);
    }
    return offsets;
}

/** The 1-based page whose span holds `y`. */
export function pageAt(offsets: readonly number[], y: number): number {
    let low = 0;
    let high = offsets.length - 2;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (offsets[mid]! <= y) low = mid;
        else high = mid - 1;
    }
    return low + 1;
}

/** Where the list of pages stands. */
export interface ListPosition {
    /** The page offsets `top` was read in; with other ones it says nothing. */
    offsets: readonly number[];
    top: number;
    /** The page the list was brought to, or `null` once the player has scrolled. */
    page: number | null;
}

/** The list after it was moved to show `page`, which counts as long as any of it is in view. */
export function listPlacedAt(
    offsets: readonly number[],
    top: number,
    viewHeight: number,
    page: number,
): ListPosition {
    const inView = page >= pageAt(offsets, top) && page <= pageAt(offsets, top + viewHeight);
    return { offsets, top, page: inView ? page : null };
}

/** The list after a scroll event, which the list's own moves send too. */
export function listScrolledTo(position: ListPosition, top: number): ListPosition {
    if (Math.abs(top - position.top) <= SCROLL_SLACK) return position;
    return { offsets: position.offsets, top, page: null };
}

/**
 * The page the player is on: the one the list was brought to, and after scrolling the page a third
 * down the view, or the last one once its end is in view.
 */
export function pageInList({ offsets, top, page }: ListPosition, viewHeight: number): number {
    if (page !== null) return page;
    const pageCount = offsets.length - 1;
    const end = offsets[pageCount]! - PAGE_GAP;
    if (top + viewHeight >= end - SCROLL_SLACK) return pageCount;
    return pageAt(offsets, top + viewHeight / 3);
}

/** A page where it stands in the scrolled content. */
export interface PagePlace extends PageSize {
    page: number;
    left: number;
    top: number;
}

/**
 * A point of a page (a share of its size) and where it is in the view, in pixels. A point in the
 * room around the page lies outside 0..1.
 */
export interface ViewAnchor {
    page: number;
    x: number;
    y: number;
    viewX: number;
    viewY: number;
}

const share = (value: number, size: number) => (size > 0 ? value / size : 0);

export function anchorOf(
    place: PagePlace,
    scroll: { left: number; top: number },
    view: { x: number; y: number },
): ViewAnchor {
    return {
        page: place.page,
        x: share(scroll.left + view.x - place.left, place.width),
        y: share(scroll.top + view.y - place.top, place.height),
        viewX: view.x,
        viewY: view.y,
    };
}

/** The scroll position that puts `anchor` back where it was in the view. */
export function scrollFor(anchor: ViewAnchor, place: PagePlace): { left: number; top: number } {
    return {
        left: Math.max(0, place.left + anchor.x * place.width - anchor.viewX),
        top: Math.max(0, place.top + anchor.y * place.height - anchor.viewY),
    };
}

/** The scroll position that shows a box of a page, a third down the view with what comes before it. */
export function scrollToArea(
    area: PageArea,
    place: PagePlace,
    view: PageSize,
): { left: number; top: number } {
    const x = place.left + ((area.x0 + area.x1) / 2 / BOOK_PAGE_UNITS) * place.width;
    const y = place.top + (area.y0 / BOOK_PAGE_UNITS) * place.height;
    return { left: Math.max(0, x - view.width / 2), top: Math.max(0, y - view.height / 3) };
}

/** `WheelEvent.DOM_DELTA_LINE` and `DOM_DELTA_PAGE`, and what a line counts in pixels. */
const DELTA_LINES = 1;
const DELTA_PAGES = 2;
const LINE_PIXELS = 20;

/** A wheel event's vertical distance in pixels; 0 when it goes sideways. */
export function wheelPixels(
    event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode">,
    viewHeight: number,
): number {
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) return 0;
    if (event.deltaMode === DELTA_LINES) return event.deltaY * LINE_PIXELS;
    if (event.deltaMode === DELTA_PAGES) return event.deltaY * viewHeight;
    return event.deltaY;
}

/** Wheel pixels that turn a page: less than any mouse notch, more than a touched trackpad. */
const TURN_PIXELS = 30;
/** The least time between two turns, so a trackpad's stream does not run through the book. */
const TURN_INTERVAL_MS = 200;
/** A pause this long ends a wheel movement. */
const WHEEL_PAUSE_MS = 200;

/**
 * Decides when a wheel turns the page. `edge` says whether the page is already at its start and
 * end: before that the page scrolls by itself, and the movement that reached the edge never turns
 * the page; the next one does.
 */
export function createPageTurner() {
    let gathered = 0;
    let last = Number.NEGATIVE_INFINITY;
    let turned = Number.NEGATIVE_INFINITY;
    let scrolling = false;
    return (pixels: number, edge: { start: boolean; end: boolean }, time: number): -1 | 0 | 1 => {
        if (pixels === 0) return 0;
        if (time - last > WHEEL_PAUSE_MS) {
            gathered = 0;
            scrolling = false;
        }
        last = time;
        if (!(pixels > 0 ? edge.end : edge.start)) {
            gathered = 0;
            scrolling = true;
            return 0;
        }
        if (scrolling || time - turned < TURN_INTERVAL_MS) return 0;
        if (Math.sign(pixels) !== Math.sign(gathered)) gathered = 0;
        gathered += pixels;
        if (Math.abs(gathered) < TURN_PIXELS) return 0;
        gathered = 0;
        turned = time;
        return pixels > 0 ? 1 : -1;
    };
}
