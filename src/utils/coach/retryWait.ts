/** Waiting out a failure that passes, for work that runs in the background. */

export const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60 * 1000;

/** The pause after one of `previous` failed again. */
export function nextRetryMs(previous: number): number {
    return Math.min(previous * 2, MAX_RETRY_MS);
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
export function abortableWait(ms: number, signal: AbortSignal): Promise<void> {
    if (ms <= 0 || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const end = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", end);
            resolve();
        };
        const timer = setTimeout(end, ms);
        signal.addEventListener("abort", end, { once: true });
    });
}
