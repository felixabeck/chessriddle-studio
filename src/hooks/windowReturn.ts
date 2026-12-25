/**
 * The longest single wait of a timer that watches the clock: timers stand still while the computer
 * sleeps, and waking does not always change the focus, so the clock is looked at again within a
 * minute of waking.
 */
export const MAX_CLOCK_WAIT_MS = 60_000;

/**
 * Calls `refresh` whenever the player comes back to the window: it regains focus or becomes
 * visible. Timers stand still while the computer sleeps, so what depends on the clock is read
 * again here. Returns the cleanup.
 */
export function onWindowReturn(refresh: () => void): () => void {
    const refreshWhenVisible = () => {
        if (document.visibilityState === "visible") refresh();
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
        window.removeEventListener("focus", refresh);
        document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
}
