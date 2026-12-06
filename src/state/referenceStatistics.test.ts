import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { errorUnlessCancelled } from "@/platform/errors";

const mocks = vi.hoisted(() => ({ searchPositionsStats: vi.fn() }));
vi.mock("@/platform/tauri", async (original) => {
    const actual = await original<typeof import("@/platform/tauri")>();
    return { ...actual, tauri: { searchPositionsStats: mocks.searchPositionsStats } };
});

import {
    heldReferenceStatistics,
    REFERENCE_STATISTICS_BOUND,
    referenceStatisticsIdentity,
    requestReferenceStatistics,
    resetReferenceStatisticsForTests,
} from "./referenceStatistics";

const database: DatabaseHandle = { id: { id: "reference" }, kind: "database" };
const identity = referenceStatisticsIdentity("reference", "g1", 0);

function heldReferenceEntry(requested: string, fen: string) {
    return heldReferenceStatistics(requested, [fen])?.get(fen);
}

type Call = {
    fens: string[];
    progress: string;
    signal: AbortSignal;
    resolve: () => void;
    reject: (error: unknown) => void;
};
let calls: Call[];
let held: boolean;

function reply(fens: string[]) {
    return fens.map((fen) => ({
        fen,
        openings: [{ move: "e4", white: fen.length, draw: 0, black: 0 } as never],
    }));
}

beforeEach(() => {
    resetReferenceStatisticsForTests();
    calls = [];
    held = false;
    mocks.searchPositionsStats.mockReset();
    mocks.searchPositionsStats.mockImplementation(
        (
            _db: DatabaseHandle,
            fens: string[],
            _filter: unknown,
            _readOnly: boolean,
            progress: string,
            { signal }: { signal: AbortSignal },
        ) =>
            new Promise((resolve, reject) => {
                const call: Call = {
                    fens,
                    progress,
                    signal,
                    resolve: () => resolve(reply(fens)),
                    reject,
                };
                // A cancelled call stays open until the test answers it: a late reply after a
                // cancellation must reach the store's own guard.
                calls.push(call);
                if (!held) call.resolve();
            }),
    );
});

afterEach(() => resetReferenceStatisticsForTests());

function request(
    fens: string[],
    options: {
        signal?: AbortSignal;
        priority?: boolean;
        onFailure?: (error: unknown) => void;
        identity?: string;
    } = {},
) {
    return requestReferenceStatistics({
        identity: options.identity ?? identity,
        database,
        fens,
        signal: options.signal ?? new AbortController().signal,
        priority: options.priority,
        onFailure: options.onFailure ?? (() => undefined),
    });
}

async function flush() {
    for (let i = 0; i < 5; i++) await Promise.resolve();
}

test("a second request for the same positions makes no call", async () => {
    const first = await request(["a", "b"]);
    expect(first.get("a")?.total).toBe(1);
    expect(calls).toHaveLength(1);
    const second = await request(["a", "b"]);
    expect(calls).toHaveLength(1);
    expect(second.get("b")).toBe(first.get("b"));
    expect(heldReferenceStatistics(identity, ["a", "b"])?.size).toBe(2);
});

test("after an edit only the positions not held are requested", async () => {
    await request(["a", "b"]);
    await request(["a", "b", "cc"]);
    expect(calls.map((call) => call.fens)).toEqual([["a", "b"], ["cc"]]);
});

test("positions a reply carries beyond the request are not held", async () => {
    // The reply also answers "b", which this call did not ask for.
    mocks.searchPositionsStats.mockImplementationOnce(async () => reply(["a", "b"]));
    const result = await request(["a"]);
    expect([...result.keys()]).toEqual(["a"]);
    expect(heldReferenceStatistics(identity, ["b"])).toBeNull();
    // "b" is asked for in its own call when it is needed.
    await request(["b"]);
    expect(mocks.searchPositionsStats).toHaveBeenCalledTimes(2);
});

test("a position without a reply is held as one without games", async () => {
    mocks.searchPositionsStats.mockImplementationOnce(async () => []);
    const result = await request(["a"]);
    expect(result.get("a")).toEqual({ moves: [], total: 0 });
    await request(["a"]);
    expect(mocks.searchPositionsStats).toHaveBeenCalledTimes(1);
});

test("two concurrent requests for the same positions share one call", async () => {
    held = true;
    const first = request(["a", "b"]);
    const second = request(["b", "a"]);
    await flush();
    expect(calls).toHaveLength(1);
    calls[0].resolve();
    const [left, right] = await Promise.all([first, second]);
    expect(left.get("a")).toBe(right.get("a"));
});

test("the call is cancelled only when its last waiter aborts", async () => {
    held = true;
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = request(["a"], { signal: firstController.signal });
    const second = request(["a"], { signal: secondController.signal });
    await flush();
    expect(calls).toHaveLength(1);
    firstController.abort();
    await expect(first).rejects.toMatchObject({ message: "Cancellation" });
    expect(calls[0].signal.aborted).toBe(false);
    secondController.abort();
    await expect(second).rejects.toMatchObject({ message: "Cancellation" });
    expect(calls[0].signal.aborted).toBe(true);
    // A late reply for the cancelled call stores nothing.
    calls[0].resolve();
    await flush();
    expect(heldReferenceEntry(identity, "a")).toBeUndefined();
});

test("a failed call stores nothing, rejects every waiter, is reported once, and a retry requests again", async () => {
    held = true;
    const onFailure = vi.fn();
    const failure = new Error("index gone");
    const first = request(["a", "b"], { onFailure });
    const second = request(["a", "b"], { onFailure });
    await flush();
    expect(calls).toHaveLength(1);
    calls[0].reject(failure);
    await expect(first).rejects.toBe(failure);
    await expect(second).rejects.toBe(failure);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(failure);
    expect(heldReferenceEntry(identity, "a")).toBeUndefined();

    held = false;
    await expect(request(["a", "b"], { onFailure })).resolves.toHaveProperty("size", 2);
    expect(calls).toHaveLength(2);
});

test.each([
    ["another database", referenceStatisticsIdentity("other", "g1", 0)],
    ["a new generation", referenceStatisticsIdentity("reference", "g2", 0)],
    ["a write revision", referenceStatisticsIdentity("reference", "g1", 1)],
])(
    "%s discards the content, cancels the running call without a report and keeps no late reply",
    async (_name, next) => {
        await request(["a"]);
        held = true;
        const onFailure = vi.fn();
        const running = request(["b"], { onFailure });
        await flush();
        expect(calls).toHaveLength(2);

        held = false;
        const fresh = request(["a"], { identity: next, onFailure });
        const rejection = await running.catch((error: unknown) => error);
        expect(errorUnlessCancelled(rejection)).toBeNull();
        expect(calls[1].signal.aborted).toBe(true);
        await fresh;
        // The old identity's content is gone: the new one requested "a" again.
        expect(calls.map((call) => call.fens)).toEqual([["a"], ["b"], ["a"]]);
        calls[1].resolve();
        await flush();
        expect(heldReferenceEntry(next, "b")).toBeUndefined();
        expect(heldReferenceEntry(identity, "a")).toBeUndefined();
        expect(onFailure).not.toHaveBeenCalled();
    },
);

test("a tree request waits for a running cursor read and does not send its answered position", async () => {
    held = true;
    const cursor = request(["c"], { priority: true });
    const tree = request(["a", "b", "c"]);
    await flush();
    expect(calls.map((call) => call.fens)).toEqual([["c"]]);
    calls[0].resolve();
    await cursor;
    await flush();
    expect(calls.map((call) => call.fens)).toEqual([["c"], ["a", "b"]]);
    calls[1].resolve();
    expect((await tree).get("c")).toEqual(heldReferenceEntry(identity, "c"));
});

test("a tree request sends a position whose cursor read failed (CR-1)", async () => {
    held = true;
    const cursor = request(["c"], { priority: true });
    const tree = request(["a", "c"]);
    await flush();
    calls[0].reject(new Error("busy"));
    await expect(cursor).rejects.toThrow("busy");
    await flush();
    expect(calls.map((call) => call.fens)).toEqual([["c"], ["a", "c"]]);
    calls[1].resolve();
    expect((await tree).has("c")).toBe(true);
});

test("a cursor read does not wait for a running tree batch that holds its position", async () => {
    held = true;
    const tree = request(["a", "b"]);
    await flush();
    const cursor = request(["b"], { priority: true });
    await flush();
    expect(calls.map((call) => call.fens)).toEqual([["a", "b"], ["b"]]);
    calls[1].resolve();
    await expect(cursor).resolves.toHaveProperty("size", 1);
    calls[0].resolve();
    await tree;
});

test("the bound holds: an insert that would pass it drops the positions nobody asked for", async () => {
    const first = Array.from({ length: REFERENCE_STATISTICS_BOUND - 1 }, (_, i) => `p${i}`);
    await request(first);
    await request(["x", "y"]);
    expect(heldReferenceEntry(identity, "x")).toBeDefined();
    expect(heldReferenceEntry(identity, "p0")).toBeUndefined();
    expect(heldReferenceStatistics(identity, ["x", "y"])?.size).toBe(2);
});

test("a request right after the last waiter aborted sends its positions instead of joining the cancelled batch", async () => {
    held = true;
    const controller = new AbortController();
    const first = request(["a", "b"], { signal: controller.signal });
    await flush();
    controller.abort();
    const second = request(["a", "b"]);
    await expect(first).rejects.toMatchObject({ message: "Cancellation" });
    await flush();
    expect(calls).toHaveLength(2);
    expect(calls[1].signal.aborted).toBe(false);
    calls[1].resolve();
    await expect(second).resolves.toHaveProperty("size", 2);
});

test("the bound keeps the positions the waiting request asked for", async () => {
    const first = Array.from({ length: REFERENCE_STATISTICS_BOUND - 1 }, (_, i) => `p${i}`);
    await request(first);
    await request(["p0", "x", "y"]);
    expect(heldReferenceStatistics(identity, ["p0", "x", "y"])?.size).toBe(3);
    expect(heldReferenceEntry(identity, "p1")).toBeUndefined();
});

test("a reply larger than the bound is returned and not kept", async () => {
    const fens = Array.from({ length: REFERENCE_STATISTICS_BOUND + 1 }, (_, i) => `q${i}`);
    const result = await request(fens);
    expect(result.size).toBe(REFERENCE_STATISTICS_BOUND + 1);
    expect(heldReferenceEntry(identity, "q0")).toBeUndefined();
});

test("a tree request aborted while it waits for a cursor read ends at once and sends nothing", async () => {
    held = true;
    const cursor = request(["c"], { priority: true });
    const controller = new AbortController();
    const tree = request(["a", "b"], { signal: controller.signal });
    await flush();
    controller.abort();
    await expect(tree).rejects.toMatchObject({ message: "Cancellation" });
    calls[0].resolve();
    await cursor;
    await flush();
    expect(calls.map((call) => call.fens)).toEqual([["c"]]);
});

test("a cursor read that starts while a tree request waits is waited for too", async () => {
    held = true;
    const first = request(["c"], { priority: true });
    const tree = request(["a", "b"]);
    await flush();
    const second = request(["d"], { priority: true });
    await flush();
    calls[0].resolve();
    await first;
    await flush();
    expect(calls.map((call) => call.fens)).toEqual([["c"], ["d"]]);
    calls[1].resolve();
    await second;
    await flush();
    expect(calls.map((call) => call.fens)).toEqual([["c"], ["d"], ["a", "b"]]);
    calls[2].resolve();
    await tree;
});

test("when one awaited batch fails, the request's other batch nobody waits for is cancelled", async () => {
    held = true;
    const onFailure = vi.fn();
    const first = request(["a"], { onFailure });
    await flush();
    const second = request(["a", "b"], { onFailure });
    await flush();
    expect(calls.map((call) => call.fens)).toEqual([["a"], ["b"]]);
    calls[0].reject(new Error("broken"));
    await expect(first).rejects.toThrow("broken");
    await expect(second).rejects.toThrow("broken");
    expect(calls[1].signal.aborted).toBe(true);
    calls[1].reject(new Error("broken too"));
    await flush();
    expect(onFailure).toHaveBeenCalledTimes(1);
});

test("the progress id reported is the one of the largest batch the request waits for", async () => {
    held = true;
    const first = request(["a"]);
    await flush();
    const onProgressId = vi.fn();
    const second = requestReferenceStatistics({
        identity,
        database,
        fens: ["a", "b", "c", "d"],
        signal: new AbortController().signal,
        onFailure: () => undefined,
        onProgressId,
    });
    await flush();
    expect(calls.map((call) => call.fens)).toEqual([["a"], ["b", "c", "d"]]);
    expect(onProgressId).toHaveBeenCalledExactlyOnceWith(calls[1].progress);
    calls[0].resolve();
    calls[1].resolve();
    await Promise.all([first, second]);
});
