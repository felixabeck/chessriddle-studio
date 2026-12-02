import { describe, expect, test, vi } from "vitest";
import { CoachCommandError } from "@/platform/coach";
import { createCoachCallQueue } from "./coachCallQueue";

/** A call whose command settles only when the test says so, also after an abort. */
function pendingCall() {
    let settle: (answer: string) => void = () => {};
    let fail: (cause: unknown) => void = () => {};
    const started = vi.fn();
    const call = (signal: AbortSignal) => {
        started(signal);
        return new Promise<string>((resolve, reject) => {
            settle = resolve;
            fail = reject;
        });
    };
    return {
        call,
        started,
        settle: (answer: string) => settle(answer),
        fail: (cause: unknown) => fail(cause),
    };
}

const flush = async () => {
    for (let tick = 0; tick < 4; tick += 1) await Promise.resolve();
};

describe("the dialog's call queue", () => {
    test("by default one call runs at a time, in the order queued", async () => {
        const queue = createCoachCallQueue();
        const first = pendingCall();
        const second = pendingCall();
        const answers: string[] = [];
        queue(new AbortController(), first.call, (a) => answers.push(a), vi.fn(), vi.fn());
        queue(new AbortController(), second.call, (a) => answers.push(a), vi.fn(), vi.fn());
        expect(first.started).toHaveBeenCalledTimes(1);
        expect(second.started).not.toHaveBeenCalled();
        first.settle("one");
        await flush();
        expect(second.started).toHaveBeenCalledTimes(1);
        second.settle("two");
        await flush();
        expect(answers).toEqual(["one", "two"]);
    });

    test("never more than three shared calls run, counting aborted calls whose command has not settled", async () => {
        const queue = createCoachCallQueue(3);
        const calls = Array.from({ length: 5 }, pendingCall);
        const controllers = calls.map(() => new AbortController());
        const onAnswer = vi.fn();
        const onFailure = vi.fn();
        const onSettled = vi.fn();
        calls.forEach((call, index) =>
            queue(controllers[index], call.call, onAnswer, onFailure, onSettled),
        );
        expect(calls.map((call) => call.started.mock.calls.length)).toEqual([1, 1, 1, 0, 0]);
        // Aborting does not free a place: the command still holds the window's native place.
        controllers[0].abort();
        await flush();
        expect(calls[3].started).not.toHaveBeenCalled();
        calls[0].fail(new CoachCommandError("cancelled"));
        await flush();
        expect(calls[3].started).toHaveBeenCalledTimes(1);
        expect(calls[4].started).not.toHaveBeenCalled();
        // The aborted call's end reaches nobody but `onSettled`.
        expect(onAnswer).not.toHaveBeenCalled();
        expect(onFailure).not.toHaveBeenCalled();
        expect(onSettled).toHaveBeenCalledTimes(1);
        // Neither does an answer that arrives after the abort.
        controllers[2].abort();
        calls[2].settle("late");
        await flush();
        expect(onAnswer).not.toHaveBeenCalled();
        expect(onSettled).toHaveBeenCalledTimes(2);
        calls[1].settle("b");
        await flush();
        expect(onAnswer).toHaveBeenCalledWith("b");
        expect(calls[4].started).toHaveBeenCalledTimes(1);
        calls[3].fail(new CoachCommandError("network"));
        await flush();
        expect(onFailure).toHaveBeenCalledWith("network");
    });

    test("an exclusive call waits for every shared call, and a later shared call waits for it", async () => {
        const queue = createCoachCallQueue(3);
        const part = pendingCall();
        const compare = pendingCall();
        const after = pendingCall();
        const partController = new AbortController();
        queue(partController, part.call, vi.fn(), vi.fn(), vi.fn());
        queue(new AbortController(), compare.call, vi.fn(), vi.fn(), vi.fn(), "exclusive");
        queue(new AbortController(), after.call, vi.fn(), vi.fn(), vi.fn());
        expect(compare.started).not.toHaveBeenCalled();
        // An aborted part still holds its place until its command settles.
        partController.abort();
        await flush();
        expect(compare.started).not.toHaveBeenCalled();
        part.fail(new CoachCommandError("cancelled"));
        await flush();
        expect(compare.started).toHaveBeenCalledTimes(1);
        expect(after.started).not.toHaveBeenCalled();
        compare.settle("compared");
        await flush();
        expect(after.started).toHaveBeenCalledTimes(1);
    });

    test("a shared call queued after an aborted, unsettled exclusive call starts only once it settled", async () => {
        const queue = createCoachCallQueue(3);
        const compare = pendingCall();
        const compareController = new AbortController();
        queue(compareController, compare.call, vi.fn(), vi.fn(), vi.fn(), "exclusive");
        compareController.abort();
        const part = pendingCall();
        queue(new AbortController(), part.call, vi.fn(), vi.fn(), vi.fn());
        await flush();
        expect(part.started).not.toHaveBeenCalled();
        compare.fail(new CoachCommandError("cancelled"));
        await flush();
        expect(part.started).toHaveBeenCalledTimes(1);
    });

    test("a call aborted before its turn never starts", async () => {
        const queue = createCoachCallQueue();
        const first = pendingCall();
        const skipped = pendingCall();
        const last = pendingCall();
        const skippedController = new AbortController();
        const onSettled = vi.fn();
        queue(new AbortController(), first.call, vi.fn(), vi.fn(), vi.fn());
        queue(skippedController, skipped.call, vi.fn(), vi.fn(), onSettled);
        queue(new AbortController(), last.call, vi.fn(), vi.fn(), vi.fn());
        skippedController.abort();
        first.settle("one");
        await flush();
        expect(skipped.started).not.toHaveBeenCalled();
        expect(onSettled).not.toHaveBeenCalled();
        expect(last.started).toHaveBeenCalledTimes(1);
    });
});
