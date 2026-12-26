/**
 * The longest single wait of a timer that watches the clock: timers stand still while the computer
 * sleeps, and waking does not always change the focus, so the clock is looked at again within a
 * minute of waking.
 */
export const MAX_CLOCK_WAIT_MS = 60_000;

/**
 * Calls `onReached` once, when the clock has passed `time` (epoch milliseconds): one timer, re-armed
 * until then, and a look at the clock whenever the player comes back to the window. Returns the
 * cleanup.
 */
export function onClockReached(time: number, onReached: () => void): () => void {
    let timer: ReturnType<typeof setTimeout>;
    const stopWatching = onWindowReturn(() => check());
    const stop = () => {
        clearTimeout(timer);
        stopWatching();
    };
    const check = () => {
        if (Date.now() < time) return false;
        stop();
        onReached();
        return true;
    };
    const arm = () => {
        const delay = Math.min(Math.max(time - Date.now() + 1, 1), MAX_CLOCK_WAIT_MS);
        timer = setTimeout(() => {
            if (!check()) arm();
        }, delay);
    };
    arm();
    return stop;
}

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
