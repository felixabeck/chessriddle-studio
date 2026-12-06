import { expect, test } from "vitest";
import { createConcurrencyLimit } from "./concurrency";

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

const tick = () => new Promise((done) => setTimeout(done, 0));

test("callers sharing one runner stay within the limit together and start in arrival order", async () => {
    const run = createConcurrencyLimit(3);
    const pending = Array.from({ length: 10 }, () => deferred<number>());
    let inFlight = 0;
    let maxInFlight = 0;
    const started: number[] = [];
    const task = (index: number) => async () => {
        started.push(index);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
            return await pending[index].promise;
        } finally {
            inFlight -= 1;
        }
    };
    // Two independent callers, as two loaded ranges of one list are.
    const first = Promise.all([0, 1, 2, 3, 4].map((index) => run(task(index))));
    const second = Promise.all([5, 6, 7, 8, 9].map((index) => run(task(index))));
    await tick();
    expect(started).toEqual([0, 1, 2]);
    // Each finished task hands its place to the longest waiter, across both callers.
    for (let index = 0; index < pending.length; index += 1) {
        pending[index].resolve(index * 10);
        await tick();
        expect(started).toEqual(
            Array.from({ length: Math.min(index + 4, pending.length) }, (_, i) => i),
        );
    }
    await expect(first).resolves.toEqual([0, 10, 20, 30, 40]);
    await expect(second).resolves.toEqual([50, 60, 70, 80, 90]);
    expect(maxInFlight).toBe(3);
});

test("a failed task frees its place for the next waiter", async () => {
    const run = createConcurrencyLimit(1);
    const failing = run(async () => {
        throw new Error("task failed");
    });
    const next = run(async () => "ran");
    await expect(failing).rejects.toThrow("task failed");
    await expect(next).resolves.toBe("ran");
    // The single place is free again once both have settled.
    await expect(run(async () => "again")).resolves.toBe("again");
});

test.each([0, -1, 1.5, Number.NaN])("refuses the limit %s", (limit) => {
    expect(() => createConcurrencyLimit(limit)).toThrow(RangeError);
});
