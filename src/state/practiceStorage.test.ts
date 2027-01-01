import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ReviewLog } from "ts-fsrs";
import type { Position } from "@/utils/practicePosition";
import { failureSentence } from "@/components/files/notifyError";
import { beginFileStructureChange } from "./fileStructureChange";

const native = vi.hoisted(() => ({
    acknowledge: vi.fn(),
    load: vi.fn(),
    loadReviews: vi.fn(),
    record: vi.fn(),
    repair: vi.fn(),
    reset: vi.fn(),
    sync: vi.fn(),
    list: vi.fn(),
    epoch: vi.fn(),
}));
const persistError = vi.hoisted(() => ({ report: vi.fn() }));
const log = vi.hoisted(() => ({ warn: vi.fn() }));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        acknowledgePracticeOrphans: native.acknowledge,
        listPracticeDecks: native.list,
        loadPracticeDeck: native.load,
        practiceEpoch: native.epoch,
        loadPracticeReviews: native.loadReviews,
        recordPracticeReview: native.record,
        repairPracticeDeck: native.repair,
        resetPracticeDeck: native.reset,
        syncPracticePositions: native.sync,
    },
}));
vi.mock("@/platform/errors", async (original) => ({
    ...(await original<typeof import("@/platform/errors")>()),
    warnSafely: log.warn,
}));
vi.mock("./persistError", () => ({ reportPersistError: persistError.report }));
vi.mock("@/i18n", () => ({
    default: {
        t: (key: string) =>
            key === "Board.Practice.QueuedWriteNotSaved" ? "practice change not saved" : key,
    },
}));

import {
    acknowledgePracticeOrphans,
    createPracticeDeckAtom,
    clearPracticeFileFailures,
    fileDeckKey,
    ensurePracticeInventory,
    ensurePracticeFileReorderReady,
    practiceCarryReadiness,
    readPracticeDeckPositions,
    PRACTICE_MAX_CONFLICT_RETRIES,
    PRACTICE_SYNC_DEBOUNCE_MS,
    resetPracticeInventoryForTests,
    loadPracticeDeck,
    loadPracticeReviews,
    PRACTICE_FILE_DECK_ABSENT_EPOCH,
    readPracticeEpoch,
    recordPracticeReview,
    refreshPracticeInventory,
    repairPracticeDeck,
    resetPracticeDeck,
    syncPracticePositions,
    type PracticeDeckValue,
    type PracticeRatingMutation,
} from "./practiceStorage";

const firstFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const sameBoardDifferentFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 7 42";
const identityRefreshes = [
    { name: "clocks", raw: firstFen, refreshed: sameBoardDifferentFen },
    {
        name: "uncapturable EP",
        raw: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
        refreshed: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 7 42",
    },
    {
        name: "castling aliases",
        raw: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b HAha - 0 1",
        refreshed: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 7 42",
    },
];

function position(fen = firstFen, card = { due: "2026-09-22T00:00:00.000Z", reps: 0 }): Position {
    return { fen, answer: "e4", card: card as unknown as Position["card"] };
}

function snapshot(positions: Position[], overrides: Partial<PracticeDeckValue> = {}) {
    return {
        epoch: overrides.epoch ?? "no-map",
        deck: {
            positionsDocument: JSON.stringify({ positions }),
            revision: overrides.revision ?? 4,
            generation: overrides.generation ?? 2,
            migrated: true,
            unappliedReviews: overrides.unappliedReviews ?? 0,
            orphansAcknowledged: overrides.orphansAcknowledged ?? true,
        },
    };
}

async function waitForReady(
    store: ReturnType<typeof createStore>,
    atom: ReturnType<typeof createPracticeDeckAtom>,
) {
    await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
}

function mountDeck(file = "file-a") {
    const atom = createPracticeDeckAtom(fileDeckKey(file));
    const store = createStore();
    const unsubscribe = store.sub(atom, () => undefined);
    return { atom, store, unsubscribe };
}

function ratingMutation(
    positions: Position[],
    sourcePosition = positions[0],
): PracticeRatingMutation {
    return {
        type: "rating",
        positions,
        entry: { fen: sourcePosition.fen, rating: 3 } as ReviewLog & { fen: string },
        entryId: "entry-fixed",
        sourcePosition,
    };
}

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, reject, resolve };
}

beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    native.acknowledge.mockReset().mockResolvedValue(null);
    native.load
        .mockReset()
        .mockResolvedValue({ epoch: PRACTICE_FILE_DECK_ABSENT_EPOCH, deck: null });
    native.epoch.mockReset().mockResolvedValue({ epoch: "no-map", legacySuperseded: false });
    native.loadReviews.mockReset();
    native.record.mockReset().mockResolvedValue(5);
    native.repair.mockReset().mockResolvedValue(null);
    native.reset.mockReset().mockResolvedValue(5);
    native.sync.mockReset().mockResolvedValue(5);
    native.list.mockReset().mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
    persistError.report.mockReset();
    log.warn.mockReset();
    resetPracticeInventoryForTests();
});

afterEach(() => {
    vi.useRealTimers();
});

describe("carrying progress into a combined deck", () => {
    test("a trusted inventory is writable", async () => {
        await expect(practiceCarryReadiness()).resolves.toEqual({ writable: true });
    });

    test("failing files leave the settled inventory writable; no further one starts", async () => {
        native.list.mockResolvedValue({
            decks: [],
            fileDecks: [],
            anomalies: [
                { kind: "DamagedDeck", leaf: "a.json", fileId: "file-a", game: 1, epoch: "e" },
                { kind: "DamagedDeck", leaf: "b.json", fileId: "file-b", game: null, epoch: "e" },
            ],
        });
        const first = await practiceCarryReadiness();
        expect(first.writable).toBe(true);
        const reports = persistError.report.mock.calls.length;
        // Asked again (another run), the same inventory answers: no new one, no new notice.
        await practiceCarryReadiness();
        expect(native.list).toHaveBeenCalledOnce();
        expect(persistError.report.mock.calls.length).toBe(reports);
    });

    test("a failed inventory stays not writable, without trying again", async () => {
        native.list.mockRejectedValueOnce(new Error("inventory unavailable"));
        await expect(practiceCarryReadiness()).resolves.toEqual({ writable: false });
        await expect(practiceCarryReadiness()).resolves.toEqual({ writable: false });
        expect(native.list).toHaveBeenCalledOnce();
    });

    test("a file deck that exists is read without its creation step", async () => {
        native.load.mockResolvedValueOnce(snapshot([position()]));
        await expect(readPracticeDeckPositions(fileDeckKey("file-a"))).resolves.toHaveLength(1);
        // Only the startup inventory listed the store.
        expect(native.list).toHaveBeenCalledOnce();
    });
});

describe("taking the inventory again", () => {
    const unreadable = {
        decks: [],
        fileDecks: [],
        anomalies: [
            {
                kind: "Unreadable" as const,
                leaf: "a.json",
                fileId: "file-a",
                game: 0,
                epoch: "e",
                fileDeck: false,
            },
        ],
    };
    const clean = { decks: [], fileDecks: [], anomalies: [] };

    test("a refresh lists the store anew and every later caller uses its result", async () => {
        await expect(ensurePracticeInventory()).resolves.toEqual(clean);
        native.list.mockResolvedValue(unreadable);
        await expect(refreshPracticeInventory()).resolves.toEqual(unreadable);
        await expect(ensurePracticeInventory()).resolves.toEqual(unreadable);
        expect(native.list).toHaveBeenCalledTimes(2);
    });

    test("a refresh waits for an inventory still running, whose older records do not stand", async () => {
        const older = deferred<typeof unreadable>();
        native.list.mockReturnValueOnce(older.promise);
        const first = ensurePracticeInventory();
        const refreshed = refreshPracticeInventory();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(native.list).toHaveBeenCalledOnce();
        older.resolve(unreadable);
        await expect(first).resolves.toEqual(unreadable);
        await expect(refreshed).resolves.toEqual(clean);
        await expect(ensurePracticeFileReorderReady("file-a")).resolves.toBeUndefined();
    });

    test("a failed inventory logs its cause and shows its own text", async () => {
        const cause = { tag: "backend-error", category: "io", message: "disk unavailable" };
        native.list.mockRejectedValueOnce(cause);
        await expect(ensurePracticeInventory()).resolves.toBeNull();
        expect(log.warn).toHaveBeenCalledExactlyOnceWith(
            "Practice inventory failed (io): disk unavailable",
        );
        const [reported] = persistError.report.mock.calls[0] as [Error];
        expect(reported.message).toBe("Board.Practice.InventoryFailed");
        expect(reported.cause).toMatchObject({ backendCategory: "io" });
    });

    test("a problem the newer inventory no longer finds stops blocking the reorder", async () => {
        native.list.mockResolvedValueOnce(unreadable);
        await expect(ensurePracticeFileReorderReady("file-a")).rejects.toThrow(
            "Board.Practice.InventoryUnreadable",
        );
        // The refusal made the next attempt list the store again, and the deck is readable now.
        await expect(ensurePracticeFileReorderReady("file-a")).resolves.toBeUndefined();
    });
});

describe("practice epoch authority", () => {
    test("reorder waits for the startup inventory", async () => {
        const inventory = deferred<{ decks: never[]; fileDecks: never[]; anomalies: never[] }>();
        native.list.mockReturnValueOnce(inventory.promise);
        let ready = false;
        const gate = ensurePracticeFileReorderReady("file-a").then(() => {
            ready = true;
        });
        await Promise.resolve();
        expect(ready).toBe(false);
        inventory.resolve({ decks: [], fileDecks: [], anomalies: [] });
        await gate;
        expect(ready).toBe(true);
    });

    test("reorder refuses a failed inventory and can retry", async () => {
        native.list.mockRejectedValueOnce(new Error("inventory unavailable"));
        await expect(ensurePracticeFileReorderReady("file-a")).rejects.toThrow(
            "Board.Practice.InventoryFailed",
        );
        expect(persistError.report).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ message: "Board.Practice.InventoryFailed" }),
        );
        await expect(ensurePracticeFileReorderReady("file-a")).resolves.toBeUndefined();
        expect(native.list).toHaveBeenCalledTimes(2);
    });

    test.each([null, 3])(
        "reorder refuses every damaged deck or map in its file, including game %s",
        async (game) => {
            native.list.mockResolvedValue({
                decks: [],
                fileDecks: [],
                anomalies: [
                    {
                        kind: "DamagedDeck",
                        leaf: "bad-state.json",
                        fileId: "file-a",
                        game,
                        epoch: "epoch",
                    },
                ],
            });
            await expect(ensurePracticeFileReorderReady("file-a")).rejects.toThrow(
                "Board.Practice.InventoryDamaged",
            );
            await expect(ensurePracticeFileReorderReady("file-b")).resolves.toBeUndefined();
        },
    );

    test.each([
        ["load", () => loadPracticeDeck({ file: "file-a", game: 0 })],
        ["loadReviews", () => loadPracticeReviews(fileDeckKey("file-a"), null, 10, "old")],
        ["epoch", () => readPracticeEpoch({ file: "file-a", game: 0 })],
        ["sync", () => syncPracticePositions(fileDeckKey("file-a"), 1, 2, "{}", "old")],
        ["reset", () => resetPracticeDeck(fileDeckKey("file-a"), 1, 2, "{}", "old")],
        ["acknowledge", () => acknowledgePracticeOrphans(fileDeckKey("file-a"), 1, 2, "old")],
        [
            "record",
            () => recordPracticeReview(fileDeckKey("file-a"), 1, 2, 2, "{}", "{}", "id", "old"),
        ],
        ["repair", () => repairPracticeDeck({ file: "file-a", game: 0 }, "old")],
    ] as const)("%s waits for an in-progress file delete", async (method, call) => {
        const end = beginFileStructureChange("file-a");
        const waiting = call();
        try {
            await Promise.resolve();
            expect(native[method]).not.toHaveBeenCalled();
            expect(native.epoch).not.toHaveBeenCalled();
            await loadPracticeDeck({ file: "file-b", game: 0 });
            expect(native.load).toHaveBeenCalledWith("file-b", { kind: "game", ordinal: 0 });
        } finally {
            end();
        }
        await waiting;
        expect(native[method].mock.calls.some(([file]) => file === "file-a")).toBe(true);
    });

    test("repair waits with its supplied epoch without reading a new one", async () => {
        const end = beginFileStructureChange("file-a");
        const repair = repairPracticeDeck({ file: "file-a", game: 0 }, "old");
        try {
            await Promise.resolve();
            expect(native.epoch).not.toHaveBeenCalled();
            expect(native.repair).not.toHaveBeenCalled();
        } finally {
            end();
        }
        await repair;
        expect(native.repair).toHaveBeenCalledExactlyOnceWith(
            "file-a",
            { kind: "game", ordinal: 0 },
            "old",
        );
    });

    test.each(["sync", "reset"] as const)(
        "a dropped %s explicitly selects the existing queued-write notice",
        async (type) => {
            native.load
                .mockResolvedValueOnce(snapshot([position()], { epoch: "old" }))
                .mockResolvedValueOnce(snapshot([position()], { epoch: "new" }));
            native[type].mockRejectedValueOnce({
                tag: "backend-error",
                category: "conflict",
                message: "epoch changed",
            });
            const mounted = mountDeck();
            await waitForReady(mounted.store, mounted.atom);
            vi.useFakeTimers();
            const write = mounted.store.set(mounted.atom, { type, positions: [position()] });
            await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
            await write;
            expect(persistError.report).toHaveBeenCalledExactlyOnceWith(
                expect.objectContaining({
                    noticeKind: "queued-write",
                    message: "practice change not saved",
                }),
            );
            expect(mounted.store.get(mounted.atom)).toMatchObject({
                status: "ready",
                epoch: "new",
            });
            mounted.unsubscribe();
        },
    );

    test("sends the rating snapshot as one write argument alongside its epoch", async () => {
        const document = JSON.stringify({ positions: [position()] });
        const entry = JSON.stringify({ fen: firstFen, rating: 3 });
        await recordPracticeReview(
            fileDeckKey("file-a"),
            4,
            9,
            7,
            document,
            entry,
            "rating-id",
            "epoch-a",
        );
        expect(native.record).toHaveBeenCalledExactlyOnceWith("file-a", "epoch-a", {
            generation: 4,
            revision: 9,
            baseRevision: 7,
            positionsDocument: document,
            entry,
            entryId: "rating-id",
        });
    });

    test("rehydrates an epoch-conflicted rating without resubmitting it or a queued rating", async () => {
        const source = position();
        native.load
            .mockResolvedValueOnce(snapshot([source], { epoch: "old" }))
            .mockResolvedValueOnce(snapshot([source], { epoch: "new" }));
        const first = deferred<number>();
        native.record.mockImplementationOnce(() => first.promise);
        const mounted = mountDeck();
        await waitForReady(mounted.store, mounted.atom);
        const one = mounted.store.set(mounted.atom, ratingMutation([source]));
        const two = mounted.store.set(mounted.atom, {
            ...ratingMutation([source]),
            entryId: "queued",
        });
        first.reject({ tag: "backend-error", category: "conflict", message: "epoch changed" });
        await Promise.all([one, two]);
        expect(native.record).toHaveBeenCalledOnce();
        expect(native.record.mock.calls[0][1]).toBe("old");
        expect(mounted.store.get(mounted.atom)).toMatchObject({ epoch: "new", status: "ready" });
        expect(persistError.report.mock.calls[0][0]).toMatchObject({
            noticeKind: "rating",
            message: "Board.Practice.RatingDropped",
        });
        mounted.unsubscribe();
    });
});

describe("the real practice deck atom", () => {
    test("a deck hydration starts and waits for the startup inventory", async () => {
        const inventory = deferred<{ decks: never[]; fileDecks: never[]; anomalies: never[] }>();
        native.list.mockReturnValueOnce(inventory.promise);
        const first = position();
        native.load.mockResolvedValue(snapshot([first]));

        const mounted = mountDeck();
        expect(mounted.store.get(mounted.atom).status).toBe("loading");
        await vi.waitFor(() => expect(native.list).toHaveBeenCalledOnce());
        expect(native.load).not.toHaveBeenCalled();

        inventory.resolve({ decks: [], fileDecks: [], anomalies: [] });
        await waitForReady(mounted.store, mounted.atom);
        expect(mounted.store.get(mounted.atom).positions).toEqual([first]);
        mounted.unsubscribe();

        native.load.mockResolvedValue(snapshot([position(sameBoardDifferentFen)], { revision: 9 }));
        const reloaded = mountDeck();
        await waitForReady(reloaded.store, reloaded.atom);
        expect(native.load).toHaveBeenCalledTimes(2);
        expect(reloaded.store.get(reloaded.atom).revision).toBe(9);
        reloaded.unsubscribe();
        expect(await ensurePracticeInventory()).toEqual({
            decks: [],
            fileDecks: [],
            anomalies: [],
        });
    });

    test("does not call native storage for an empty tab identity", async () => {
        const { atom, store, unsubscribe } = mountDeck("");
        expect(store.get(atom).status).toBe("ready");
        await store.set(atom, { type: "sync", positions: [position()] });
        expect(native.load).not.toHaveBeenCalled();
        expect(native.sync).not.toHaveBeenCalled();
        unsubscribe();
    });

    test("reports a write failure, retains the pending value, and blocks later writes", async () => {
        const initial = position();
        native.load.mockResolvedValue(snapshot([initial]));
        const { atom, store, unsubscribe } = mountDeck();
        await waitForReady(store, atom);
        native.sync.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "disk unavailable",
        });

        const next = position(sameBoardDifferentFen);
        vi.useFakeTimers();
        const write = store.set(atom, { type: "sync", positions: [next] });
        await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
        await write;

        expect(store.get(atom).status).toBe("write-blocked");
        expect(store.get(atom).positions).toEqual([next]);
        expect(persistError.report).toHaveBeenCalledOnce();
        await store.set(atom, { type: "sync", positions: [initial] });
        await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
        expect(native.sync).toHaveBeenCalledOnce();
        unsubscribe();
    });

    test("keeps a read failure distinct from an empty deck and blocks initialization", async () => {
        native.load.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "practice read failed",
        });
        const { atom, store, unsubscribe } = mountDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("read-failed"));

        expect(store.get(atom).positions).toEqual([]);
        await store.set(atom, { type: "sync", positions: [position()] });
        await vi.waitFor(() => expect(native.load).toHaveBeenCalledOnce());
        expect(native.sync).not.toHaveBeenCalled();
        expect(persistError.report).not.toHaveBeenCalled();
        unsubscribe();
    });

    test("a load refusal the inventory did not classify as damage offers no repair", async () => {
        native.load.mockRejectedValueOnce({
            tag: "backend-error",
            category: "invalid-input",
            message: "file is not authorized for reading",
        });
        const { atom, store, unsubscribe } = mountDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("read-failed"));
        expect(store.get(atom).repairable).toBe(false);
        unsubscribe();
    });

    test("adopts the committed reset revision after partial removal", async () => {
        const initial = position();
        const resetPosition = position(sameBoardDifferentFen);
        native.load.mockResolvedValue(snapshot([initial], { revision: 4, generation: 2 }));
        native.reset.mockRejectedValueOnce({
            tag: "backend-error",
            category: "partial-removal",
            message: "partially removed: practice deck",
        });
        const mounted = mountDeck();
        await waitForReady(mounted.store, mounted.atom);

        await mounted.store.set(mounted.atom, { type: "reset", positions: [resetPosition] });

        const value = mounted.store.get(mounted.atom);
        expect(value.status).toBe("write-blocked");
        expect(value.positions).toEqual([resetPosition]);
        expect(value.revision).toBe(5);
        expect(value.generation).toBe(3);
        expect(value.error?.category).toBe("applied-despite-error");
        mounted.unsubscribe();
    });

    test.each(identityRefreshes)(
        "merges a committed rating into a later $name sync",
        async ({ raw, refreshed }) => {
            const source = position(raw);
            const syncPosition = position(refreshed);
            const rated = position(raw, {
                due: "2026-10-01T00:00:00.000Z",
                reps: 1,
            });
            native.load.mockResolvedValue(snapshot([source], { revision: 4, generation: 2 }));
            native.record.mockResolvedValueOnce(5);
            native.sync.mockResolvedValueOnce(6);
            const { atom, store, unsubscribe } = mountDeck();
            await waitForReady(store, atom);
            vi.useFakeTimers();

            const syncWrite = store.set(atom, { type: "sync", positions: [syncPosition] });
            const ratingWrite = store.set(atom, {
                ...ratingMutation([rated], source),
                entryId: "before-sync",
            });
            await ratingWrite;
            await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
            await syncWrite;

            expect(native.sync).toHaveBeenCalledOnce();
            expect(native.sync.mock.calls[0][2]).toBe(5);
            expect(JSON.parse(native.sync.mock.calls[0][3]).positions).toEqual([
                { ...rated, fen: refreshed },
            ]);
            expect(JSON.parse(native.record.mock.calls[0][2].entry).fen).toBe(raw);
            expect(native.record.mock.calls[0][2].entryId).toBe("before-sync");
            unsubscribe();
        },
    );

    test("a stale debounced sync failure blocks a deck after a newer rating succeeds", async () => {
        const source = position();
        const rated = position(firstFen, { due: "2026-10-01T00:00:00.000Z", reps: 1 });
        native.load.mockResolvedValue(snapshot([source]));
        native.sync.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "disk unavailable",
        });
        const { atom, store, unsubscribe } = mountDeck();
        await waitForReady(store, atom);
        vi.useFakeTimers();

        const syncWrite = store.set(atom, { type: "sync", positions: [source] });
        await store.set(atom, ratingMutation([rated], source));
        expect(store.get(atom).status).toBe("ready");
        expect(native.record).toHaveBeenCalledOnce();
        expect(native.sync).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
        await syncWrite;

        expect(native.sync).toHaveBeenCalledOnce();
        expect(store.get(atom)).toMatchObject({
            status: "write-blocked",
            positions: [rated],
            revision: 5,
            error: { backendCategory: "io" },
        });
        unsubscribe();
    });

    test.each(identityRefreshes)(
        "debounced $name sync retains the last committed equivalent card without merging histories",
        async ({ raw, refreshed }) => {
            const first = position(raw, { due: "2026-10-01T00:00:00.000Z", reps: 4 });
            const last = position(refreshed, { due: "2026-11-01T00:00:00.000Z", reps: 9 });
            native.load.mockResolvedValue(snapshot([first, last]));
            const { atom, store, unsubscribe } = mountDeck();
            await waitForReady(store, atom);
            vi.useFakeTimers();
            const pending = store.set(atom, { type: "sync", positions: [position(raw)] });
            await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
            await pending;
            expect(JSON.parse(native.sync.mock.calls[0][3]).positions).toEqual([
                { ...first, card: last.card },
            ]);
            expect(store.get(atom).positions).toEqual([{ ...first, card: last.card }]);
            unsubscribe();
        },
    );

    test("drops a debounced sync computed before a reset", async () => {
        const initial = position();
        const staleSync = position(sameBoardDifferentFen);
        const resetPosition = position("8/8/8/8/8/8/8/8 w - - 0 1");
        native.load.mockResolvedValue(snapshot([initial], { revision: 4, generation: 2 }));
        native.reset.mockResolvedValueOnce(6);
        const { atom, store, unsubscribe } = mountDeck();
        await waitForReady(store, atom);
        vi.useFakeTimers();

        const syncWrite = store.set(atom, { type: "sync", positions: [staleSync] });
        const resetWrite = store.set(atom, { type: "reset", positions: [resetPosition] });
        await resetWrite;
        await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
        await syncWrite;

        expect(native.reset).toHaveBeenCalledOnce();
        expect(native.sync).not.toHaveBeenCalled();
        expect(store.get(atom).generation).toBe(3);
        unsubscribe();
    });

    test("chains a rating behind an in-flight sync using the post-sync revision", async () => {
        const source = position();
        const synced = position(sameBoardDifferentFen);
        const rated = position(sameBoardDifferentFen, {
            due: "2026-10-01T00:00:00.000Z",
            reps: 1,
        });
        native.load.mockResolvedValue(snapshot([source], { revision: 4, generation: 2 }));
        const syncResult = deferred<number>();
        native.sync.mockImplementationOnce(() => syncResult.promise);
        native.record.mockResolvedValueOnce(6);
        const { atom, store, unsubscribe } = mountDeck();
        await waitForReady(store, atom);
        vi.useFakeTimers();

        const syncWrite = store.set(atom, { type: "sync", positions: [synced] });
        await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
        await vi.waitFor(() => expect(native.sync).toHaveBeenCalledOnce());
        const ratingWrite = store.set(atom, {
            ...ratingMutation([rated], synced),
            entryId: "after-sync",
        });

        syncResult.resolve(5);
        await Promise.all([syncWrite, ratingWrite]);

        expect(native.record).toHaveBeenCalledOnce();
        expect(native.record.mock.calls[0][2].revision).toBe(5);
        expect(native.record.mock.calls[0][2].baseRevision).toBe(5);
        expect(native.record.mock.calls[0][2].entryId).toBe("after-sync");
        unsubscribe();
    });

    test("chains back-to-back ratings in order with the returned revision", async () => {
        const source = position();
        const first = position(firstFen, { due: "2026-10-01T00:00:00.000Z", reps: 1 });
        const second = position(firstFen, { due: "2026-11-01T00:00:00.000Z", reps: 2 });
        native.load.mockResolvedValue(snapshot([source], { revision: 4, generation: 2 }));
        const firstResult = deferred<number>();
        const secondResult = deferred<number>();
        native.record
            .mockImplementationOnce(() => firstResult.promise)
            .mockImplementationOnce(() => secondResult.promise);
        const { atom, store, unsubscribe } = mountDeck();
        await waitForReady(store, atom);

        const firstWrite = store.set(atom, {
            ...ratingMutation([first], source),
            entryId: "first-rating",
        });
        const secondWrite = store.set(atom, {
            ...ratingMutation([second], first),
            entryId: "second-rating",
        });
        await vi.waitFor(() => expect(native.record).toHaveBeenCalledOnce());
        firstResult.resolve(5);
        await vi.waitFor(() => expect(native.record).toHaveBeenCalledTimes(2));
        expect(native.record.mock.calls[1][2].revision).toBe(5);
        expect(native.record.mock.calls[1][2].entryId).toBe("second-rating");
        secondResult.resolve(6);
        await Promise.all([firstWrite, secondWrite]);
        unsubscribe();
    });

    test.each(identityRefreshes)(
        "reports and adopts a rating whose $name-equivalent conflicted card already changed",
        async ({ raw, refreshed }) => {
            const source = position(raw);
            const rated = position(raw, { due: "2026-10-01T00:00:00.000Z", reps: 1 });
            const reloaded = position(refreshed, { due: "2026-10-02T00:00:00.000Z", reps: 2 });
            native.load
                .mockResolvedValueOnce(snapshot([source], { revision: 4, generation: 2 }))
                .mockResolvedValueOnce(snapshot([reloaded], { revision: 5, generation: 2 }));
            native.record.mockRejectedValueOnce({
                tag: "backend-error",
                category: "conflict",
                message: "revision conflict",
            });
            const { atom, store, unsubscribe } = mountDeck();
            await waitForReady(store, atom);

            await store.set(atom, {
                ...ratingMutation([rated], source),
                entryId: "dropped-rating",
            });

            expect(persistError.report).toHaveBeenCalledOnce();
            expect(store.get(atom).status).toBe("ready");
            expect(store.get(atom).positions).toEqual([reloaded]);

            native.record.mockResolvedValueOnce(6);
            await store.set(atom, {
                ...ratingMutation(
                    [position(refreshed, { due: "2026-12-01T00:00:00.000Z", reps: 3 })],
                    reloaded,
                ),
                entryId: "after-drop",
            });
            expect(native.record).toHaveBeenCalledTimes(2);
            expect(persistError.report).toHaveBeenCalledOnce();
            unsubscribe();
        },
    );

    test("reports an already-queued rating as not saved after an earlier write fails", async () => {
        const source = position();
        const first = position(firstFen, { due: "2026-10-01T00:00:00.000Z", reps: 1 });
        const second = position(firstFen, { due: "2026-11-01T00:00:00.000Z", reps: 2 });
        native.load.mockResolvedValue(snapshot([source], { revision: 4, generation: 2 }));
        native.record.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "write failed",
        });
        const { atom, store, unsubscribe } = mountDeck();
        await waitForReady(store, atom);

        const firstWrite = store.set(atom, {
            ...ratingMutation([first], source),
            entryId: "failed-rating",
        });
        const secondWrite = store.set(atom, {
            ...ratingMutation([second], first),
            entryId: "queued-rating",
        });
        await Promise.all([firstWrite, secondWrite]);

        expect(native.record).toHaveBeenCalledOnce();
        expect(persistError.report).toHaveBeenCalledTimes(2);
        expect(persistError.report.mock.calls[1][0].message).toContain("not saved");
        expect(store.get(atom).status).toBe("write-blocked");
        expect(store.get(atom).positions).toEqual([second]);
        unsubscribe();
    });

    test.each(identityRefreshes)(
        "retries a $name conflict by board identity with the same entry and base revision",
        async ({ raw, refreshed }) => {
            const source = position(raw);
            const changed = position(raw, { due: "2026-10-01T00:00:00.000Z", reps: 1 });
            const second = position(raw, { due: "2026-12-01T00:00:00.000Z", reps: 9 });
            native.load
                .mockResolvedValueOnce(snapshot([source], { revision: 4, generation: 2 }))
                .mockResolvedValueOnce(
                    snapshot([position(refreshed), second], { revision: 5, generation: 2 }),
                );
            native.record.mockRejectedValueOnce({
                tag: "backend-error",
                category: "conflict",
                message: "revision conflict",
            });
            native.record.mockResolvedValueOnce(6);
            const { atom, store, unsubscribe } = mountDeck();
            await waitForReady(store, atom);

            await store.set(atom, {
                ...ratingMutation([changed], source),
                positions: [changed],
            });

            expect(native.record).toHaveBeenCalledTimes(2);
            expect(native.record.mock.calls[0][2].baseRevision).toBe(4);
            expect(native.record.mock.calls[1][2].baseRevision).toBe(4);
            expect(native.record.mock.calls[0][2].entryId).toBe("entry-fixed");
            expect(native.record.mock.calls[1][2].entryId).toBe("entry-fixed");
            expect(JSON.parse(native.record.mock.calls[1][2].positionsDocument).positions).toEqual([
                { ...changed, fen: refreshed },
                second,
            ]);
            expect(JSON.parse(native.record.mock.calls[1][2].entry).fen).toBe(raw);
            expect(store.get(atom).status).toBe("ready");
            unsubscribe();
        },
    );

    test("branches on backendCategory rather than the renderer validation category", async () => {
        const source = position();
        const changed = position(firstFen, { due: "2026-10-01T00:00:00.000Z", reps: 1 });
        native.load
            .mockResolvedValueOnce(snapshot([source]))
            .mockResolvedValueOnce(snapshot([source], { revision: 5 }));
        native.record.mockRejectedValueOnce(
            Object.assign(new Error("conflict"), {
                category: "validation",
                backendCategory: "conflict",
            }),
        );
        native.record.mockResolvedValueOnce(6);
        const { atom, store, unsubscribe } = mountDeck();
        await waitForReady(store, atom);

        await store.set(atom, { ...ratingMutation([changed], source), positions: [changed] });

        expect(native.record).toHaveBeenCalledTimes(2);
        expect(persistError.report).not.toHaveBeenCalled();
        unsubscribe();
    });

    test("stops after the maximum conflict retries and blocks the deck", async () => {
        const source = position();
        const changed = position(firstFen, { due: "2026-10-01T00:00:00.000Z", reps: 1 });
        native.load.mockResolvedValue(snapshot([source]));
        native.record.mockRejectedValue({
            tag: "backend-error",
            category: "conflict",
            message: "revision conflict",
        });
        native.load.mockResolvedValue(snapshot([source], { revision: 5 }));
        const { atom, store, unsubscribe } = mountDeck();
        await waitForReady(store, atom);

        await store.set(atom, { ...ratingMutation([changed], source), positions: [changed] });

        expect(native.record).toHaveBeenCalledTimes(PRACTICE_MAX_CONFLICT_RETRIES + 1);
        expect(native.load).toHaveBeenCalledTimes(PRACTICE_MAX_CONFLICT_RETRIES + 1);
        expect(store.get(atom).status).toBe("write-blocked");
        expect(persistError.report).toHaveBeenCalledOnce();
        unsubscribe();
    });

    test("drops a hydration result that belongs to an unmounted request", async () => {
        let releaseFirst!: (value: ReturnType<typeof snapshot>) => void;
        native.load.mockImplementationOnce(
            () => new Promise((resolve) => (releaseFirst = resolve)),
        );
        native.load.mockResolvedValueOnce(snapshot([position(sameBoardDifferentFen)]));
        const first = mountDeck();
        await vi.waitFor(() => expect(native.load).toHaveBeenCalledOnce());
        first.unsubscribe();

        const second = mountDeck();
        await waitForReady(second.store, second.atom);
        releaseFirst(snapshot([position()]));
        await Promise.resolve();
        expect(second.store.get(second.atom).positions[0]?.fen).toBe(sameBoardDifferentFen);
        second.unsubscribe();
    });

    test("an older hydration rejection cannot block writes after retry succeeds", async () => {
        const older = deferred<ReturnType<typeof snapshot>>();
        native.load.mockImplementationOnce(() => older.promise);
        native.load.mockResolvedValueOnce(snapshot([position(sameBoardDifferentFen)]));
        const mounted = mountDeck();
        await vi.waitFor(() => expect(native.load).toHaveBeenCalledOnce());

        await mounted.store.set(mounted.atom, { type: "retry" });
        await waitForReady(mounted.store, mounted.atom);
        older.reject(new Error("superseded read failed"));
        await older.promise.catch(() => undefined);
        await Promise.resolve();

        vi.useFakeTimers();
        const write = mounted.store.set(mounted.atom, {
            type: "sync",
            positions: [position()],
        });
        await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
        await write;

        expect(native.sync).toHaveBeenCalledOnce();
        expect(mounted.store.get(mounted.atom).status).toBe("ready");
        mounted.unsubscribe();
    });

    test("an older hydration success cannot replace the committed state a retry loaded", async () => {
        const older = deferred<ReturnType<typeof snapshot>>();
        native.load.mockImplementationOnce(() => older.promise);
        native.load.mockResolvedValueOnce(snapshot([position()], { revision: 7 }));
        const mounted = mountDeck();
        await vi.waitFor(() => expect(native.load).toHaveBeenCalledOnce());

        await mounted.store.set(mounted.atom, { type: "retry" });
        await waitForReady(mounted.store, mounted.atom);
        older.resolve(snapshot([position()], { revision: 1 }));
        await older.promise;
        await Promise.resolve();

        vi.useFakeTimers();
        const write = mounted.store.set(mounted.atom, {
            type: "sync",
            positions: [position(sameBoardDifferentFen)],
        });
        await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
        await write;

        expect(native.sync.mock.calls[0]?.[2]).toBe(7);
        mounted.unsubscribe();
    });
});

describe("inventory failures seen from a file deck", () => {
    test("an unreadable map is named where its failure is shown", async () => {
        native.list.mockResolvedValue({
            decks: [],
            fileDecks: [],
            anomalies: [
                {
                    kind: "Unreadable",
                    leaf: "file-a-map.json",
                    fileId: "file-a",
                    game: null,
                    epoch: null,
                    fileDeck: false,
                },
            ],
        });
        const { store, atom, unsubscribe } = mountDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("read-failed"));
        const { error } = store.get(atom);
        expect(error?.backendCategory).toBe("io");
        expect(failureSentence(error)).toBe("Board.Practice.InventoryUnreadable");
        unsubscribe();
    });

    test("a damaged map offers its Repair and keeps other files usable", async () => {
        native.list.mockResolvedValue({
            decks: [],
            fileDecks: [],
            anomalies: [
                {
                    kind: "DamagedDeck",
                    leaf: "file-a-map.json",
                    fileId: "file-a",
                    game: null,
                    epoch: null,
                    fileDeck: false,
                },
            ],
        });
        const damaged = mountDeck();
        const other = mountDeck("file-b");
        await waitForReady(other.store, other.atom);
        const repairOffered = {
            status: "read-failed",
            repairable: true,
            repairTarget: { kind: "map" },
        };
        await vi.waitFor(() =>
            expect(damaged.store.get(damaged.atom)).toMatchObject(repairOffered),
        );
        // Retry reruns the inventory; the map is still damaged, so the offer stands.
        await damaged.store.set(damaged.atom, { type: "retry" });
        expect(damaged.store.get(damaged.atom)).toMatchObject(repairOffered);
        native.list.mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
        await damaged.store.set(damaged.atom, { type: "repair" });
        expect(native.repair).toHaveBeenCalledExactlyOnceWith(
            "file-a",
            { kind: "game", ordinal: 0 },
            null,
        );
        await waitForReady(damaged.store, damaged.atom);
        damaged.unsubscribe();
        other.unsubscribe();
    });

    test("Repair of a damaged source deck clears its problem for the file and its reorder", async () => {
        native.list.mockResolvedValue(damagedSourceInventory());
        const mounted = mountDeck();
        await vi.waitFor(() =>
            expect(mounted.store.get(mounted.atom)).toMatchObject({
                status: "read-failed",
                repairable: true,
                repairTarget: { kind: "game", ordinal: 1, epoch: "before-delete" },
            }),
        );
        await expect(ensurePracticeFileReorderReady("file-a")).rejects.toBeInstanceOf(Error);
        native.list.mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
        await mounted.store.set(mounted.atom, { type: "repair" });
        expect(native.repair).toHaveBeenCalledExactlyOnceWith(
            "file-a",
            { kind: "game", ordinal: 1 },
            "before-delete",
        );
        await waitForReady(mounted.store, mounted.atom);
        await expect(ensurePracticeFileReorderReady("file-a")).resolves.toBeUndefined();
        mounted.unsubscribe();
    });

    test("a source deck that stays damaged stays repairable after Retry", async () => {
        native.list.mockResolvedValue(damagedSourceInventory());
        const mounted = mountDeck();
        const offered = {
            status: "read-failed",
            repairable: true,
            repairTarget: { kind: "game", ordinal: 1, epoch: "before-delete" },
        };
        await vi.waitFor(() => expect(mounted.store.get(mounted.atom)).toMatchObject(offered));
        await mounted.store.set(mounted.atom, { type: "retry" });
        expect(mounted.store.get(mounted.atom)).toMatchObject(offered);
        // The rerun recorded the problem again: the file's reorder is still refused.
        await expect(ensurePracticeFileReorderReady("file-a")).rejects.toBeInstanceOf(Error);
        mounted.unsubscribe();
    });

    test("a Reset of the file deck leaves the file's damaged-map record in place", async () => {
        native.list.mockResolvedValue({
            decks: [],
            fileDecks: [{ fileId: "file-a" }],
            anomalies: [
                {
                    kind: "DamagedDeck",
                    leaf: "file-a-map.json",
                    fileId: "file-a",
                    game: null,
                    epoch: null,
                    fileDeck: false,
                },
            ],
        });
        native.load.mockResolvedValue(snapshot([position()], { epoch: "file-epoch" }));
        const mounted = mountDeck();
        // The map damage does not keep an existing file deck from loading.
        await waitForReady(mounted.store, mounted.atom);
        await mounted.store.set(mounted.atom, { type: "reset", positions: [position()] });
        expect(native.reset).toHaveBeenCalledOnce();
        // Resetting the file's cards repairs nothing in its map: the reorder stays refused.
        await expect(ensurePracticeFileReorderReady("file-a")).rejects.toBeInstanceOf(Error);
        mounted.unsubscribe();
    });

    function damagedSourceInventory() {
        return {
            decks: [{ fileId: "file-a", game: 1 }],
            fileDecks: [],
            anomalies: [
                {
                    kind: "DamagedDeck" as const,
                    leaf: "file-a-1-positions.json",
                    fileId: "file-a",
                    game: 1,
                    epoch: "before-delete",
                    fileDeck: false,
                },
            ],
        };
    }

    test("a Repair refused for a changed epoch rehydrates the file deck and says the write was dropped", async () => {
        native.list.mockResolvedValue(damagedSourceInventory());
        const mounted = mountDeck();
        await vi.waitFor(() =>
            expect(mounted.store.get(mounted.atom)).toMatchObject({
                status: "read-failed",
                repairTarget: { kind: "game", ordinal: 1, epoch: "before-delete" },
            }),
        );
        native.repair.mockRejectedValueOnce({
            tag: "backend-error",
            category: "conflict",
            message: "epoch changed",
        });
        // Meanwhile another session repaired the deck: the rerun inventory is clean.
        native.list.mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
        native.load.mockResolvedValue(snapshot([position()], { epoch: "file-epoch" }));
        persistError.report.mockClear();
        await mounted.store.set(mounted.atom, { type: "repair" });
        expect(native.repair).toHaveBeenCalledExactlyOnceWith(
            "file-a",
            { kind: "game", ordinal: 1 },
            "before-delete",
        );
        expect(persistError.report).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                noticeKind: "queued-write",
                message: "practice change not saved",
                cause: expect.objectContaining({ backendCategory: "conflict" }),
            }),
        );
        await waitForReady(mounted.store, mounted.atom);
        expect(mounted.store.get(mounted.atom).positions).toEqual([position()]);
        await expect(ensurePracticeFileReorderReady("file-a")).resolves.toBeUndefined();
        mounted.unsubscribe();
    });

    test("a Repair that fails otherwise keeps the problem and its Repair offer", async () => {
        native.list.mockResolvedValue(damagedSourceInventory());
        const mounted = mountDeck();
        const offered = {
            status: "read-failed",
            repairable: true,
            repairTarget: { kind: "game", ordinal: 1, epoch: "before-delete" },
        };
        await vi.waitFor(() => expect(mounted.store.get(mounted.atom)).toMatchObject(offered));
        native.repair.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "repair failed",
        });
        const inventoryReads = native.list.mock.calls.length;
        await mounted.store.set(mounted.atom, { type: "repair" });
        expect(native.repair).toHaveBeenCalledOnce();
        expect(mounted.store.get(mounted.atom)).toMatchObject({
            repairable: true,
            repairTarget: { kind: "game", ordinal: 1, epoch: "before-delete" },
            error: { backendCategory: "io" },
        });
        expect(mounted.store.get(mounted.atom).status).not.toBe("ready");
        // The failed Repair forgot nothing and ran no new inventory.
        expect(native.list).toHaveBeenCalledTimes(inventoryReads);
        // Nothing was forgotten: the file's reorder is still refused.
        await expect(ensurePracticeFileReorderReady("file-a")).rejects.toBeInstanceOf(Error);
        mounted.unsubscribe();
    });

    test("a Retry during an inventory still in flight forgets only after that one recorded", async () => {
        let releaseFirst!: (inventory: unknown) => void;
        native.list
            .mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        releaseFirst = resolve;
                    }),
            )
            .mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
        const mounted = mountDeck();
        await vi.waitFor(() => expect(native.list).toHaveBeenCalledOnce());
        // Retry while the first inventory runs; the second one finds no problem.
        const retry = mounted.store.set(mounted.atom, { type: "retry" });
        // The first inventory then reports a problem it saw before the Retry.
        releaseFirst({
            decks: [],
            fileDecks: [],
            anomalies: [
                {
                    kind: "Unreadable",
                    leaf: "file-a-0-positions.json",
                    fileId: "file-a",
                    game: 0,
                    epoch: "e",
                    fileDeck: false,
                },
            ],
        });
        await retry;
        await waitForReady(mounted.store, mounted.atom);
        await expect(ensurePracticeFileReorderReady("file-a")).resolves.toBeUndefined();
        mounted.unsubscribe();
    });

    test("forgetting a file's records after a delete keeps every other file's, also a prefix", async () => {
        native.list.mockResolvedValue({
            decks: [],
            fileDecks: [],
            anomalies: ["file-a", "file-ab", "file-b"].map((fileId) => ({
                kind: "Unreadable" as const,
                leaf: `${fileId}-positions.json`,
                fileId,
                game: 0,
                epoch: "e",
                fileDeck: false,
            })),
        });
        await ensurePracticeInventory();
        clearPracticeFileFailures("file-a");
        await expect(ensurePracticeFileReorderReady("file-a")).resolves.toBeUndefined();
        await expect(ensurePracticeFileReorderReady("file-ab")).rejects.toBeInstanceOf(Error);
        await expect(ensurePracticeFileReorderReady("file-b")).rejects.toBeInstanceOf(Error);
    });
});
