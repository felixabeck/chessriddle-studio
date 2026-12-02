import type { CoachError } from "@/bindings";
import { coachErrorCode } from "@/platform/coach";

/** One queued call and what its end reports. */
type QueuedCall = {
    controller: AbortController;
    exclusive: boolean;
    run: () => Promise<void>;
};

/**
 * Runs a dialog's model calls in the order they were queued (Coach 5a, 5b): up to `shared` calls at
 * the same time, or one exclusive call alone (step 11a, R5: the notes import reads three parts at a
 * time and compares alone). An exclusive call waits until no call is running, and a later call waits
 * while an exclusive one runs, the same rule as the window's native pool. A call counts as running
 * until its command has settled, also after `controller` was aborted, and the queue outlives the
 * dialog's unmount, so a call of the same dialog or of one opened again never meets the window's
 * unsettled call as `busy`. A call whose controller was aborted before its turn never starts. An
 * answer or failure after `controller` was aborted changes nothing; `onSettled` runs either way once
 * the call has started.
 */
export function createCoachCallQueue(shared = 1) {
    const waiting: QueuedCall[] = [];
    let running = 0;
    let exclusiveRunning = false;

    const pump = () => {
        while (waiting.length > 0) {
            const head = waiting[0];
            if (head.controller.signal.aborted) {
                waiting.shift();
                continue;
            }
            const admitted = head.exclusive ? running === 0 : !exclusiveRunning && running < shared;
            if (!admitted) return;
            waiting.shift();
            running += 1;
            exclusiveRunning = head.exclusive;
            void head.run().finally(() => {
                running -= 1;
                if (head.exclusive) exclusiveRunning = false;
                pump();
            });
        }
    };

    return function queueCoachCall<T>(
        controller: AbortController,
        call: (signal: AbortSignal) => Promise<T>,
        onAnswer: (result: T) => void,
        onFailure: (error: CoachError) => void,
        onSettled: () => void,
        kind: "shared" | "exclusive" = "shared",
    ) {
        waiting.push({
            controller,
            exclusive: kind === "exclusive",
            run: async () => {
                try {
                    const result = await call(controller.signal);
                    if (!controller.signal.aborted) onAnswer(result);
                } catch (cause) {
                    if (!controller.signal.aborted) onFailure(coachErrorCode(cause));
                } finally {
                    onSettled();
                }
            },
        });
        pump();
    };
}
