import type { BestMovesPayload } from "@/bindings";
import { logFailureSafely, safeFailureContext } from "./errors";
import { tauri } from "./tauri";

type BestMovesListener = (event: { payload: BestMovesPayload }) => void;

/** How long the loop rests after a failed request, so a lasting failure does not fill the log. */
export const RETRY_MS = 1_000;

/**
 * Hands the engines' newest results to every listener. The page asks the native side for them in a
 * loop instead of receiving events: an event runs a script in the page, and in WebKitGTK that
 * starts full garbage collections which stop a moving piece (`src-tauri/src/engine/live_results.rs`).
 * One loop serves all listeners; it starts with the first and then runs as long as the page.
 */
export function createBestMovesFeed(
    /** Waits for results; `null` once this page is replaced, which ends its loop. */
    next: (reader: string) => Promise<BestMovesPayload[] | null>,
    onError: (error: unknown) => void,
) {
    const listeners = new Set<BestMovesListener>();
    let started = false;

    async function run() {
        const reader = crypto.randomUUID();
        for (;;) {
            try {
                const results = await next(reader);
                if (results === null) return;
                for (const payload of results) {
                    for (const listener of listeners) listener({ payload });
                }
            } catch (error) {
                onError(error);
                await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
            }
        }
    }

    return async (listener: BestMovesListener): Promise<() => void> => {
        listeners.add(listener);
        if (!started) {
            started = true;
            void run();
        }
        return () => void listeners.delete(listener);
    };
}

/** The engines' newest results; an engine's next one replaces a result that was not read in time. */
export const subscribeBestMoves = createBestMovesFeed(
    (reader) => tauri.nextBestMoves(reader),
    (cause) => {
        const primaryFailure = safeFailureContext(cause);
        void logFailureSafely(
            `BestMovesReadError: ${primaryFailure.category}: ${primaryFailure.message}`,
            { operation: "nextBestMoves", primaryFailure },
            "Engine results could not be read",
        );
    },
);
