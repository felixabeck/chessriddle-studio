import { expect, test } from "vitest";
import { inTurn, type Turns } from "./inTurn";

function heldTask(started: string[], name: string) {
    let finish!: () => void;
    let fail!: (error: Error) => void;
    const held = new Promise<void>((resolve, reject) => {
        finish = resolve;
        fail = reject;
    });
    const task = () => {
        started.push(name);
        return held;
    };
    return { task, finish, fail };
}

test("the first task of a key starts within the call, and other keys do not wait for it", async () => {
    const turns: Turns = new Map();
    const started: string[] = [];
    const a = heldTask(started, "a");
    const b = heldTask(started, "b");
    const runs = [inTurn(turns, "a", a.task), inTurn(turns, "b", b.task)];
    expect(started).toEqual(["a", "b"]);
    a.finish();
    b.finish();
    await Promise.all(runs);
});

test("tasks of a key run one at a time in the order of the calls, also after a failure", async () => {
    const turns: Turns = new Map();
    const started: string[] = [];
    const first = heldTask(started, "first");
    const second = heldTask(started, "second");
    const firstRun = inTurn(turns, "a", first.task);
    const secondRun = inTurn(turns, "a", second.task);
    const thirdRun = inTurn(turns, "a", async () => void started.push("third"));
    // Joins as soon as the first call has ended, behind the ones that waited.
    const lateRun = firstRun.catch(() => inTurn(turns, "a", async () => void started.push("late")));
    await new Promise((resolve) => setTimeout(resolve));
    expect(started).toEqual(["first"]);
    first.fail(new Error("no"));
    await expect(firstRun).rejects.toThrow("no");
    await new Promise((resolve) => setTimeout(resolve));
    expect(started).toEqual(["first", "second"]);
    second.finish();
    await Promise.all([secondRun, thirdRun, lateRun]);
    expect(started).toEqual(["first", "second", "third", "late"]);
});

test("a call from inside the start of a task waits for that task", async () => {
    const turns: Turns = new Map();
    const order: string[] = [];
    let nested!: Promise<void>;
    await inTurn(turns, "a", async () => {
        nested = inTurn(turns, "a", async () => void order.push("nested"));
        await Promise.resolve();
        order.push("outer");
    });
    await nested;
    expect(order).toEqual(["outer", "nested"]);
});

test("a key leaves the map with its last task, also when that task throws at once", async () => {
    const turns: Turns = new Map();
    const run = inTurn(turns, "a", () => {
        throw new Error("no");
    });
    await expect(run).rejects.toThrow("no");
    expect(turns.size).toBe(0);
    const runs = [inTurn(turns, "a", async () => 1), inTurn(turns, "a", async () => 2)];
    expect(await Promise.all(runs)).toEqual([1, 2]);
    expect(turns.size).toBe(0);
});
