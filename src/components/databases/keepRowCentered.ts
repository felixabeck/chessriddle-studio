/** How long a revealed row is kept in the middle while the table's layout settles. */
export const ROW_CENTERING_MS = 1500;

const USER_SCROLL_EVENTS = ["wheel", "pointerdown", "touchstart", "keydown"] as const;

/**
 * Scrolls the row `findRow` returns to the middle of `viewport`, and again whenever the table in
 * the viewport changes size (a pane width measured after mount wraps cells and makes rows taller),
 * for at most `ROW_CENTERING_MS`. The user scrolling, pressing or typing in the viewport ends it
 * at once. Returns the release, which ends it too; it is safe to call more than once.
 */
export function keepRowCentered(
    viewport: HTMLElement,
    findRow: () => HTMLElement | null,
): () => void {
    const center = () => findRow()?.scrollIntoView?.({ block: "center" });
    center();
    const table = viewport.querySelector("table");
    if (!table || typeof ResizeObserver === "undefined") return () => {};
    let released = false;
    const observer = new ResizeObserver(() => {
        if (!released) center();
    });
    observer.observe(table);
    const release = () => {
        if (released) return;
        released = true;
        observer.disconnect();
        window.clearTimeout(timer);
        for (const event of USER_SCROLL_EVENTS) viewport.removeEventListener(event, release);
    };
    const timer = window.setTimeout(release, ROW_CENTERING_MS);
    for (const event of USER_SCROLL_EVENTS) {
        viewport.addEventListener(event, release, { passive: true });
    }
    return release;
}
