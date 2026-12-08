import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { cancellationError } from "@/platform/tauri";

const mocks = vi.hoisted(() => ({ searchPositionsCounts: vi.fn() }));
vi.mock("@/platform/tauri", async (original) => {
    const actual = await original<typeof import("@/platform/tauri")>();
    return { ...actual, tauri: { searchPositionsCounts: mocks.searchPositionsCounts } };
});

import {
    heldReferenceStatistics,
    MAX_DEFER_MS,
    QUIET_MS,
    REFERENCE_STATISTICS_BOUND,
    referenceStatisticsIdentity,
    resetReferenceStatisticsForTests,
    retryStatistics,
    setStatisticsDemand,
    statisticsDemandState,
    type StatisticsDemandKind,
} from "./referenceStatistics";

const database: DatabaseHandle = { id: { id: "reference" }, kind: "database" };
const identity = referenceStatisticsIdentity("reference", "g1", 0);

type Call = {
    fens: string[];
    progress: string;
    signal: AbortSignal;
    resolve: () => void;
    reject: (error: unknown) => void;
};
let calls: Call[];
/** While true, calls stay open until a test answers them. */
let held: boolean;

function reply(fens: string[]) {
    return fens.map((fen) => ({
        fen,
        moves: [{ move: "e4", white: fen.length, draw: 0, black: 0 }],
    }));
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    resetReferenceStatisticsForTests();
    calls = [];
    held = true;
    mocks.searchPositionsCounts.mockReset();
    mocks.searchPositionsCounts.mockImplementation(
        (
            _db: DatabaseHandle,
            fens: string[],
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

afterEach(() => {
    resetReferenceStatisticsForTests();
    vi.useRealTimers();
});

async function flush() {
    for (let i = 0; i < 10; i++) await Promise.resolve();
}

type Options = {
    kind?: StatisticsDemandKind;
    document?: string | null;
    identity?: string;
    onFailure?: (error: unknown) => void;
};

/** The positions and identity each consumer demanded last: its state is read for exactly those. */
const lastDemand = new Map<object, { identity: string; fens: string[] }>();
const stateOf = (consumer: object) => {
    const last = lastDemand.get(consumer);
    return statisticsDemandState(consumer, last?.identity ?? identity, last?.fens ?? []);
};

function demand(consumer: object, fens: string[], options: Options = {}) {
    lastDemand.set(consumer, { identity: options.identity ?? identity, fens });
    setStatisticsDemand(consumer, {
        identity: options.identity ?? identity,
        database,
        fens,
        kind: options.kind ?? "tree",
        document: options.document ?? "doc-1",
        onFailure: options.onFailure ?? (() => undefined),
    });
}

/** Loads `fens` completely for `consumer`, so its later changes are edits, not a first load. */
async function loaded(consumer: object, fens: string[], options: Options = {}) {
    demand(consumer, fens, options);
    await flush();
    calls.at(-1)!.resolve();
    await flush();
    expect(heldReferenceStatistics(options.identity ?? identity, fens)).not.toBeNull();
}

async function answer(call: Call) {
    call.resolve();
    await flush();
}

const fensOf = () => calls.map((call) => call.fens);

test("a first load is sent at once; the same positions again make no call", async () => {
    const tree = {};
    demand(tree, ["a", "b"]);
    await flush();
    expect(fensOf()).toEqual([["a", "b"]]);
    await answer(calls[0]);
    expect(heldReferenceStatistics(identity, ["a", "b"])?.get("a")?.total).toBe(1);
    demand(tree, ["b", "a"]);
    await vi.advanceTimersByTimeAsync(MAX_DEFER_MS);
    expect(calls).toHaveLength(1);
});

test("an edit's new position waits for quiet demands, then only it is sent", async () => {
    const tree = {};
    await loaded(tree, ["a", "b"]);
    demand(tree, ["a", "b", "cc"]);
    await flush();
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(QUIET_MS - 1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fensOf()).toEqual([["a", "b"], ["cc"]]);
});

test("edits during a running batch do not cancel it; what they added goes in one later batch", async () => {
    const tree = {};
    await loaded(tree, ["a"]);
    demand(tree, ["a", "b"]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(fensOf()).toEqual([["a"], ["b"]]);
    const running = calls[1];
    // Three more edits while "b" is scanned.
    demand(tree, ["a", "b", "c"]);
    demand(tree, ["a", "b", "c", "d"]);
    demand(tree, ["a", "b", "c", "d", "e"]);
    await vi.advanceTimersByTimeAsync(MAX_DEFER_MS);
    expect(running.signal.aborted).toBe(false);
    expect(calls).toHaveLength(2);
    await answer(running);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(fensOf()).toEqual([["a"], ["b"], ["c", "d", "e"]]);
    expect(heldReferenceStatistics(identity, ["b"])).not.toBeNull();
});

test("continuous edits still send by the cap", async () => {
    const tree = {};
    await loaded(tree, ["a"]);
    const fens = ["a"];
    // An edit every 600 ms never leaves the demands quiet for QUIET_MS.
    for (let step = 0; step * 600 < MAX_DEFER_MS; step++) {
        fens.push(`p${step}`);
        demand(tree, [...fens]);
        await vi.advanceTimersByTimeAsync(600);
    }
    expect(calls).toHaveLength(2);
    expect(calls[1].fens.length).toBeGreaterThan(1);
});

test("a second document under the same identity is a first load, sent at once", async () => {
    const tree = {};
    await loaded(tree, ["a"], { document: "chapter-1" });
    demand(tree, ["x", "y"], { document: "chapter-2" });
    await flush();
    expect(fensOf()).toEqual([["a"], ["x", "y"]]);
});

test("a batch nobody wants any more is cancelled and its late reply keeps nothing", async () => {
    const tree = {};
    demand(tree, ["a"]);
    await flush();
    setStatisticsDemand(tree, null);
    await flush();
    expect(calls[0].signal.aborted).toBe(true);
    await answer(calls[0]);
    expect(heldReferenceStatistics(identity, ["a"])).toBeNull();
});

test("a demand removed and another added in the same task keep the running batch", async () => {
    const repertoire = {};
    const practice = {};
    demand(repertoire, ["a", "b"]);
    await flush();
    // A panel switch: one consumer unmounts, the other mounts in the same commit.
    setStatisticsDemand(repertoire, null);
    demand(practice, ["a", "b"]);
    await flush();
    expect(calls).toHaveLength(1);
    expect(calls[0].signal.aborted).toBe(false);
    await answer(calls[0]);
    expect(heldReferenceStatistics(identity, ["a", "b"])).not.toBeNull();
});

test("removing the last demand clears a waiting edit's timer", async () => {
    const tree = {};
    await loaded(tree, ["a"]);
    demand(tree, ["a", "b"]);
    await flush();
    // The edit's position waits on a timer.
    expect(vi.getTimerCount()).toBe(1);
    setStatisticsDemand(tree, null);
    await flush();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(MAX_DEFER_MS * 2);
    expect(calls).toHaveLength(1);
});

test.each([
    ["another database", referenceStatisticsIdentity("other", "g1", 0)],
    ["a new generation", referenceStatisticsIdentity("reference", "g2", 0)],
    ["a write revision", referenceStatisticsIdentity("reference", "g1", 1)],
])(
    "%s discards the content, cancels the running call and its timer without a report",
    async (_name, next) => {
        const tree = {};
        const onFailure = vi.fn();
        await loaded(tree, ["a"], { onFailure });
        demand(tree, ["a", "b"], { onFailure });
        await vi.advanceTimersByTimeAsync(QUIET_MS);
        const running = calls[1];
        demand(tree, ["a", "b", "c"], { onFailure });
        await flush();
        // "c" waits on a timer behind the running batch.
        expect(vi.getTimerCount()).toBe(1);
        demand(tree, ["a"], { identity: next, onFailure });
        expect(vi.getTimerCount()).toBe(0);
        await flush();
        expect(running.signal.aborted).toBe(true);
        // The new identity's first load asks for "a" again; the old wait is gone.
        expect(fensOf()).toEqual([["a"], ["b"], ["a"]]);
        await answer(running);
        await vi.advanceTimersByTimeAsync(MAX_DEFER_MS);
        expect(calls).toHaveLength(3);
        expect(heldReferenceStatistics(next, ["b"])).toBeNull();
        expect(heldReferenceStatistics(identity, ["a"])).toBeNull();
        expect(onFailure).not.toHaveBeenCalled();
    },
);

test("one batch scans at a time: a cursor read waits behind an edit's batch, then rides with the due tree positions", async () => {
    const tree = {};
    const cursor = {};
    await loaded(tree, ["a"]);
    demand(tree, ["a", "b"]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    const running = calls[1];
    // The cursor reaches a new position and the tree gains another while "b" is scanned.
    demand(tree, ["a", "b", "c", "d"]);
    demand(cursor, ["c"], { kind: "cursor" });
    await flush();
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(calls).toHaveLength(2);
    await answer(running);
    expect(fensOf()).toEqual([["a"], ["b"], ["c", "d"]]);
});

test("a cursor read is sent at once and takes the tree's missing positions along", async () => {
    const tree = {};
    const cursor = {};
    await loaded(tree, ["a"]);
    demand(tree, ["a", "b", "c"]);
    demand(cursor, ["b"], { kind: "cursor" });
    await flush();
    // One scan for both: the cursor's position and the tree's other new one.
    expect(fensOf()).toEqual([["a"], ["b", "c"]]);
    await answer(calls[1]);
    await vi.advanceTimersByTimeAsync(MAX_DEFER_MS);
    expect(calls).toHaveLength(2);
    expect(heldReferenceStatistics(identity, ["a", "b", "c"])).not.toBeNull();
});

test("on a first load the cursor's position is read alone first, and a later cursor read runs beside the tree's batch", async () => {
    const tree = {};
    const cursor = {};
    demand(cursor, ["a"], { kind: "cursor" });
    demand(tree, ["a", "b", "c"]);
    await flush();
    expect(fensOf()).toEqual([["a"]]);
    await answer(calls[0]);
    expect(fensOf()).toEqual([["a"], ["b", "c"]]);
    // The cursor moves to a position inside the running first load: read beside it.
    demand(cursor, ["c"], { kind: "cursor" });
    await flush();
    expect(fensOf()).toEqual([["a"], ["b", "c"], ["c"]]);
    expect(calls[1].signal.aborted).toBe(false);
});

test("a cursor move keeps the running cursor read of a position the tree still wants", async () => {
    const tree = {};
    const cursor = {};
    await loaded(tree, ["a"]);
    demand(tree, ["a", "b", "c"]);
    demand(cursor, ["b"], { kind: "cursor" });
    await flush();
    const reading = calls[1];
    // The cursor moves on to "c", which the running read carries already.
    demand(cursor, ["c"], { kind: "cursor" });
    await flush();
    expect(reading.signal.aborted).toBe(false);
    expect(calls).toHaveLength(2);
    await answer(reading);
    expect(heldReferenceStatistics(identity, ["b", "c"])).not.toBeNull();
    await vi.advanceTimersByTimeAsync(MAX_DEFER_MS);
    expect(calls).toHaveLength(2);
});

test("a cursor read of a position nobody wants any more is cancelled", async () => {
    const cursor = {};
    demand(cursor, ["outside"], { kind: "cursor" });
    await flush();
    demand(cursor, ["elsewhere"], { kind: "cursor" });
    await flush();
    expect(calls[0].signal.aborted).toBe(true);
    expect(fensOf()).toEqual([["outside"], ["elsewhere"]]);
});

test("a failed tree batch notifies once, sends nothing more until Retry, and Retry from another consumer sends at once", async () => {
    const repertoire = {};
    const practice = {};
    const onFailure = vi.fn();
    await loaded(repertoire, ["a"], { onFailure });
    await loaded(practice, ["a"], { onFailure });
    demand(repertoire, ["a", "b"], { onFailure });
    demand(practice, ["a", "b"], { onFailure });
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    const failure = new Error("index gone");
    calls[1].reject(failure);
    await flush();
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure).toHaveBeenCalledWith(failure);
    expect(stateOf(repertoire).failed).toBe(true);
    expect(stateOf(practice).failed).toBe(true);
    // Edits keep coming: nothing is sent while the database fails.
    demand(repertoire, ["a", "b", "c"], { onFailure });
    await vi.advanceTimersByTimeAsync(MAX_DEFER_MS * 2);
    expect(calls).toHaveLength(2);
    // Retry, whichever panel offers it, clears both and sends at once.
    retryStatistics();
    await flush();
    expect(stateOf(practice).failed).toBe(false);
    expect(fensOf()).toEqual([["a"], ["b"], ["b", "c"]]);
    await answer(calls[2]);
    expect(heldReferenceStatistics(identity, ["a", "b", "c"])).not.toBeNull();
    expect(onFailure).toHaveBeenCalledTimes(1);
});

test("on a first load a failed cursor read is the cursor's own: the tree still sends the position (CR-1)", async () => {
    const tree = {};
    const cursor = {};
    const onTree = vi.fn();
    const onCursor = vi.fn();
    demand(cursor, ["a"], { kind: "cursor", onFailure: onCursor });
    demand(tree, ["a", "b"], { onFailure: onTree });
    await flush();
    expect(fensOf()).toEqual([["a"]]);
    calls[0].reject(new Error("read failed"));
    await flush();
    expect(onCursor).toHaveBeenCalledTimes(1);
    expect(onTree).not.toHaveBeenCalled();
    expect(stateOf(cursor).failed).toBe(true);
    expect(stateOf(tree).failed).toBe(false);
    // The tree's first load goes on and sends "a" too; the cursor read is not repeated.
    expect(fensOf()).toEqual([["a"], ["a", "b"]]);
    await answer(calls[1]);
    expect(stateOf(cursor).failed).toBe(false);
    expect(heldReferenceStatistics(identity, ["a", "b"])).not.toBeNull();
});

test("a failed read of an edit's new position stops the tree too, with one notice and no resend until Retry", async () => {
    const tree = {};
    const cursor = {};
    const onTree = vi.fn();
    const onCursor = vi.fn();
    await loaded(tree, ["a"], { onFailure: onTree });
    demand(tree, ["a", "b"], { onFailure: onTree });
    demand(cursor, ["b"], { kind: "cursor", onFailure: onCursor });
    await flush();
    expect(fensOf()).toEqual([["a"], ["b"]]);
    calls[1].reject(new Error("index gone"));
    await flush();
    expect(onTree).toHaveBeenCalledTimes(1);
    expect(onCursor).not.toHaveBeenCalled();
    expect(stateOf(tree).failed).toBe(true);
    expect(stateOf(cursor).failed).toBe(true);
    await vi.advanceTimersByTimeAsync(MAX_DEFER_MS * 2);
    expect(calls).toHaveLength(2);
    retryStatistics();
    await flush();
    expect(fensOf()).toEqual([["a"], ["b"], ["b"]]);
});

test("a failed combined batch marks both kinds and notifies once, through the tree's consumer", async () => {
    const tree = {};
    const cursor = {};
    const onTree = vi.fn();
    const onCursor = vi.fn();
    await loaded(tree, ["a"], { onFailure: onTree });
    demand(tree, ["a", "b"], { onFailure: onTree });
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    const running = calls[1];
    demand(tree, ["a", "b", "c", "d"], { onFailure: onTree });
    demand(cursor, ["c"], { kind: "cursor", onFailure: onCursor });
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    await answer(running);
    expect(fensOf()).toEqual([["a"], ["b"], ["c", "d"]]);
    calls[2].reject(new Error("index gone"));
    await flush();
    expect(onTree).toHaveBeenCalledTimes(1);
    expect(onCursor).not.toHaveBeenCalled();
    expect(stateOf(tree).failed).toBe(true);
    expect(stateOf(cursor).failed).toBe(true);
    await vi.advanceTimersByTimeAsync(MAX_DEFER_MS);
    expect(calls).toHaveLength(3);
});

test("a failure stops only the consumers that want a failed position", async () => {
    const left = {};
    const right = {};
    await loaded(left, ["a"]);
    await loaded(right, ["x"]);
    demand(left, ["a", "b"]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    calls.at(-1)!.reject(new Error("index gone"));
    await flush();
    expect(stateOf(left).failed).toBe(true);
    // The other consumer's new position is still sent.
    demand(right, ["x", "y"]);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(calls.at(-1)!.fens).toEqual(["y"]);
    expect(stateOf(right).failed).toBe(false);
});

test("a position answered beside a batch that then fails is held, not failed, and the consumer goes on", async () => {
    const tree = {};
    const cursor = {};
    // A first load: the tree's batch runs; the cursor's read of "b" runs beside it.
    demand(tree, ["a", "b"]);
    await flush();
    demand(cursor, ["b"], { kind: "cursor" });
    await flush();
    expect(fensOf()).toEqual([["a", "b"], ["b"]]);
    await answer(calls[1]);
    calls[0].reject(new Error("index gone"));
    await flush();
    expect(stateOf(tree).failed).toBe(true);
    // Without "a" the tree wants the held "b" and a new "c": not failed, and "c" is sent.
    demand(tree, ["b", "c"]);
    await flush();
    expect(stateOf(tree).failed).toBe(false);
    await vi.advanceTimersByTimeAsync(QUIET_MS);
    expect(fensOf()).toEqual([["a", "b"], ["b"], ["c"]]);
});

test("leaving an identity and coming back is a first load again", async () => {
    const tree = {};
    await loaded(tree, ["a"]);
    const other = referenceStatisticsIdentity("other", "g1", 0);
    demand(tree, ["a"], { identity: other });
    await flush();
    demand(tree, ["a"]);
    await flush();
    // Sent at once, not after QUIET_MS: the store holds nothing for it any more.
    expect(fensOf()).toEqual([["a"], ["a"], ["a"]]);
});

test("a batch that fails after another answered all its positions gives no notice", async () => {
    const tree = {};
    const cursor = {};
    const onTree = vi.fn();
    const onCursor = vi.fn();
    demand(tree, ["b"], { onFailure: onTree });
    await flush();
    demand(cursor, ["b"], { kind: "cursor", onFailure: onCursor });
    await flush();
    // The first load's batch and the cursor's read beside it carry the same position.
    expect(fensOf()).toEqual([["b"], ["b"]]);
    await answer(calls[1]);
    calls[0].reject(new Error("index gone"));
    await flush();
    expect(onTree).not.toHaveBeenCalled();
    expect(onCursor).not.toHaveBeenCalled();
    expect(stateOf(tree).failed).toBe(false);
});

test("another identity clears the failures: switching away from a failing database recovers", async () => {
    const tree = {};
    demand(tree, ["a"]);
    await flush();
    calls[0].reject(new Error("index gone"));
    await flush();
    expect(stateOf(tree).failed).toBe(true);
    const other = referenceStatisticsIdentity("other", "g1", 0);
    demand(tree, ["a"], { identity: other });
    await flush();
    expect(stateOf(tree).failed).toBe(false);
    expect(fensOf()).toEqual([["a"], ["a"]]);
    // Back to the first database: a fresh start, not the old failure.
    demand(tree, ["a"]);
    await flush();
    expect(stateOf(tree).failed).toBe(false);
    expect(fensOf()).toEqual([["a"], ["a"], ["a"]]);
});

test("a demand's state is idle for positions or a reference the store does not hold its demand for", async () => {
    const tree = {};
    const fens = ["a"];
    setStatisticsDemand(tree, {
        identity,
        database,
        fens,
        kind: "tree",
        document: "doc-1",
        onFailure: () => undefined,
    });
    await flush();
    calls[0].reject(new Error("index gone"));
    await flush();
    expect(statisticsDemandState(tree, identity, fens).failed).toBe(true);
    // The render that changes the positions or the reference, before the new demand is declared.
    expect(statisticsDemandState(tree, identity, ["a"])).toEqual({
        failed: false,
        progressId: null,
    });
    const other = referenceStatisticsIdentity("other", "g1", 0);
    expect(statisticsDemandState(tree, other, fens)).toEqual({ failed: false, progressId: null });
});

test("another identity clears a cursor's failure too", async () => {
    const cursor = {};
    demand(cursor, ["a"], { kind: "cursor" });
    await flush();
    calls[0].reject(new Error("read failed"));
    await flush();
    expect(stateOf(cursor).failed).toBe(true);
    demand(cursor, ["a"], {
        kind: "cursor",
        identity: referenceStatisticsIdentity("other", "g1", 0),
    });
    await flush();
    expect(stateOf(cursor).failed).toBe(false);
    expect(fensOf()).toEqual([["a"], ["a"]]);
});

test("a failed first-load cursor read notifies nobody once the cursor moved on", async () => {
    const tree = {};
    const cursor = {};
    const onTree = vi.fn();
    const onCursor = vi.fn();
    demand(cursor, ["a"], { kind: "cursor", onFailure: onCursor });
    demand(tree, ["a", "b"], { onFailure: onTree });
    await flush();
    expect(fensOf()).toEqual([["a"]]);
    // The cursor moves to "b"; the read of "a" goes on, the tree still wants it.
    demand(cursor, ["b"], { kind: "cursor", onFailure: onCursor });
    await flush();
    expect(calls[0].signal.aborted).toBe(false);
    calls[0].reject(new Error("read failed"));
    await flush();
    expect(onCursor).not.toHaveBeenCalled();
    expect(onTree).not.toHaveBeenCalled();
});

test("a native cancellation the store did not cause is a failure without a notice", async () => {
    const tree = {};
    const onFailure = vi.fn();
    demand(tree, ["a"], { onFailure });
    await flush();
    calls[0].reject(cancellationError());
    await flush();
    expect(stateOf(tree).failed).toBe(true);
    expect(onFailure).not.toHaveBeenCalled();
    retryStatistics();
    await flush();
    expect(calls).toHaveLength(2);
});

test("a demand's state names the running batch that carries its positions", async () => {
    const tree = {};
    demand(tree, ["a", "b"]);
    await flush();
    expect(stateOf(tree).progressId).toBe(calls[0].progress);
    await answer(calls[0]);
    expect(stateOf(tree)).toEqual({ failed: false, progressId: null });
});

test("a position without a reply is held as one without games; a reply's extra positions are not", async () => {
    mocks.searchPositionsCounts.mockImplementationOnce(async () => reply(["b"]));
    const tree = {};
    demand(tree, ["a"]);
    await flush();
    expect(heldReferenceStatistics(identity, ["a"])?.get("a")).toEqual({ moves: [], total: 0 });
    expect(heldReferenceStatistics(identity, ["b"])).toBeNull();
});

test("the bound drops unwanted positions first and keeps wanted ones above it, with no re-send", async () => {
    held = false;
    const old = {};
    const fresh = {};
    const oldFens = Array.from({ length: REFERENCE_STATISTICS_BOUND }, (_, i) => `o${i}`);
    demand(old, oldFens);
    await flush();
    setStatisticsDemand(old, null);
    await flush();
    const freshFens = ["n1", "n2"];
    demand(fresh, freshFens);
    await flush();
    expect(heldReferenceStatistics(identity, freshFens)).not.toBeNull();
    expect(heldReferenceStatistics(identity, ["o0"])).toBeNull();

    // An answer for a position no longer wanted is not kept once past the bound.
    demand(old, oldFens);
    await flush();
    expect(heldReferenceStatistics(identity, oldFens)).not.toBeNull();
    held = true;
    const narrowed = {};
    demand(narrowed, ["p", "q"]);
    await flush();
    const both = calls.at(-1)!;
    demand(narrowed, ["p"]);
    await flush();
    expect(both.signal.aborted).toBe(false);
    await answer(both);
    expect(heldReferenceStatistics(identity, ["p"])).not.toBeNull();
    expect(heldReferenceStatistics(identity, ["q"])).toBeNull();
    setStatisticsDemand(old, null);
    setStatisticsDemand(narrowed, null);
    await flush();
    held = false;

    // Wanted positions alone above the bound are all kept: nothing is sent again.
    const big = {};
    const bigFens = Array.from({ length: REFERENCE_STATISTICS_BOUND + 5 }, (_, i) => `b${i}`);
    demand(big, bigFens);
    await flush();
    const sent = calls.length;
    expect(heldReferenceStatistics(identity, bigFens)).not.toBeNull();
    demand(big, [...bigFens]);
    await vi.advanceTimersByTimeAsync(MAX_DEFER_MS);
    expect(calls).toHaveLength(sent);
});
