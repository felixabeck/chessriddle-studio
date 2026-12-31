import { logFailureSafely, safeFailureContext, safeStack } from "@/platform/errors";

/** Leaves the player room to write below a prefilled message (`FEEDBACK_MAX_MESSAGE`). */
const MAX_CRASH_MESSAGE_CHARS = 1000;

/** What may be shown, copied or sent about a crash: redacted and shortened. */
export function describeCrash(error: unknown): { message: string; stack?: string } {
    const { message } = safeFailureContext(error);
    return {
        message: [...message].slice(0, MAX_CRASH_MESSAGE_CHARS).join(""),
        stack: safeStack(error),
    };
}

/**
 * Names the page shown at the crash by its route pattern, never by its address: an address can
 * hold the names of files and players.
 */
export function routePlace(matches: readonly { routeId: string }[]): string {
    return `page ${matches.at(-1)?.routeId ?? "unknown"}`;
}

/** Names a crashed board tab by its type, never by its title. */
export function boardTabPlace(tabType: string): string {
    return `board tab (${tabType})`;
}

/** Writes a crash to the native log. Call it from a catch handler, not while drawing. */
export function logCrash(error: unknown, place: string): void {
    const { message, stack } = describeCrash(error);
    void logFailureSafely(
        [`Crash on ${place}: ${message}`, stack].filter(Boolean).join("\n"),
        // The console fallback also names the category, so it takes the whole redacted failure.
        { operation: "crash", primaryFailure: safeFailureContext(error), item: place },
        "crash",
    );
}
