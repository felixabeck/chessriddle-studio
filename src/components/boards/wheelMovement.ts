/** What a wheel event measures, shared by the boards and the book reader. */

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

/** A pause this long ends a wheel movement. */
export const WHEEL_PAUSE_MS = 200;
