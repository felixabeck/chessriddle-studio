import type { CoachError } from "@/bindings";
import { coachErrorCode } from "@/platform/coach";

/**
 * Runs a dialog's model calls one after another (Coach 5a, 5b). An ended call keeps the window's
 * native slot until its command returns, so the next call (in the same dialog or in one opened
 * again) waits for it instead of meeting `busy`: the newest unsettled call is kept past the
 * dialog's unmount. An answer or failure after `controller` was aborted changes nothing;
 * `onSettled` runs either way.
 */
export function createCoachCallQueue() {
    let unsettled: Promise<void> = Promise.resolve();
    return function queueCoachCall<T>(
        controller: AbortController,
        call: (signal: AbortSignal) => Promise<T>,
        onAnswer: (result: T) => void,
        onFailure: (error: CoachError) => void,
        onSettled: () => void,
    ) {
        unsettled = unsettled.then(async () => {
            if (controller.signal.aborted) return;
            try {
                const result = await call(controller.signal);
                if (!controller.signal.aborted) onAnswer(result);
            } catch (cause) {
                if (!controller.signal.aborted) onFailure(coachErrorCode(cause));
            } finally {
                onSettled();
            }
        });
    };
}
