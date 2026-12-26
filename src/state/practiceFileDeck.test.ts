import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { PracticeDeckInventory, PracticeStoreAnomaly } from "@/bindings";
import type { Position } from "@/utils/practicePosition";
import {
    PRACTICE_FILE_DECK_EXPECTED,
    PRACTICE_FILE_DECK_SOURCES,
} from "@/state/tests/practiceFileDeckFixture";

const native = vi.hoisted(() => ({
    acknowledge: vi.fn(),
    create: vi.fn(),
    epoch: vi.fn(),
    list: vi.fn(),
    load: vi.fn(),
    loadReviews: vi.fn(),
    migrate: vi.fn(),
    record: vi.fn(),
    repair: vi.fn(),
    reset: vi.fn(),
    sync: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        acknowledgePracticeOrphans: native.acknowledge,
        createPracticeFileDeck: native.create,
        listPracticeDecks: native.list,
        loadPracticeDeck: native.load,
        loadPracticeReviews: native.loadReviews,
        migratePracticeDeck: native.migrate,
        practiceEpoch: native.epoch,
        recordPracticeReview: native.record,
        repairPracticeDeck: native.repair,
        resetPracticeDeck: native.reset,
        syncPracticePositions: native.sync,
    },
}));
vi.mock("./persistError", () => ({ reportPersistError: vi.fn() }));
vi.mock("@/i18n", () => ({ default: { t: (key: string) => key } }));

import {
    createPracticeDeckAtom,
    ensureFileDeck,
    ensurePracticeFileReorderReady,
    ensurePracticeMigration,
    fileDeckKey,
    PRACTICE_FILE_DECK_ABSENT_EPOCH,
    PRACTICE_SYNC_DEBOUNCE_MS,
    readPracticeDeckPositions,
    resetPracticeMigrationForTests,
} from "./practiceStorage";
import { deckAtomFamily } from "./atoms";
import { invalidateFileStructureCaches } from "./fileStructureEffects";

const FILE = "repertoire";

function inventory(overrides: Partial<PracticeDeckInventory> = {}): PracticeDeckInventory {
    return { decks: [], fileDecks: [], anomalies: [], ...overrides };
}

function perGameInventory(games = [0, 1, 2]): PracticeDeckInventory {
    return inventory({ decks: games.map((game) => ({ fileId: FILE, game })) });
}

function load(positions: readonly Position[], epoch = "no-map", revision = 3, generation = 1) {
    return {
        epoch,
        deck: {
            positionsDocument: JSON.stringify({ positions }),
            revision,
            generation,
            migrated: false,
            unappliedReviews: 0,
            orphansAcknowledged: true,
        },
    };
}

function anomaly(overrides: Partial<PracticeStoreAnomaly>): PracticeStoreAnomaly {
    return {
        kind: "DamagedDeck",
        leaf: "leaf.json",
        fileId: FILE,
        game: null,
        epoch: null,
        fileDeck: false,
        ...overrides,
    };
}

/** Per-game loads answer from the fixture; the file deck from `fileDeck`. */
function answerLoads(fileDeck: ReturnType<typeof load> | { epoch: string; deck: null }) {
    native.load.mockImplementation(
        async (_file: string, deck: { kind: "game"; ordinal: number } | { kind: "file" }) =>
            deck.kind === "file"
                ? fileDeck
                : load(PRACTICE_FILE_DECK_SOURCES[deck.ordinal], "no-map", 3 + deck.ordinal, 1),
    );
}

function conflict() {
    return { tag: "backend-error", category: "conflict", message: "race" };
}

function createdPositions(call = 0): Position[] {
    return JSON.parse(native.create.mock.calls[call][3] as string).positions as Position[];
}

function mountFileDeck() {
    const atom = createPracticeDeckAtom(fileDeckKey(FILE));
    const store = createStore();
    const unsubscribe = store.sub(atom, () => undefined);
    return { atom, store, unsubscribe };
}

beforeEach(() => {
    localStorage.clear();
    for (const mock of Object.values(native)) mock.mockReset();
    native.list.mockResolvedValue(inventory());
    native.load.mockResolvedValue({ epoch: PRACTICE_FILE_DECK_ABSENT_EPOCH, deck: null });
    native.create.mockResolvedValue({ status: "created", epoch: "file-epoch" });
    native.repair.mockResolvedValue(null);
    native.sync.mockResolvedValue(2);
    native.reset.mockResolvedValue(2);
    resetPracticeMigrationForTests();
});

describe("the file deck's creation step", () => {
    test("the fixture's three per-game decks become one card per position, most recent review first", async () => {
        native.list.mockResolvedValue(perGameInventory());
        answerLoads({ epoch: "file-epoch", deck: null });

        await ensureFileDeck(FILE);

        expect(native.create).toHaveBeenCalledOnce();
        const [file, mapEpoch, sources] = native.create.mock.calls[0];
        expect([file, mapEpoch]).toEqual([FILE, "no-map"]);
        expect(sources).toEqual([
            { ordinal: 0, generation: 1, revision: 3 },
            { ordinal: 1, generation: 1, revision: 4 },
            { ordinal: 2, generation: 1, revision: 5 },
        ]);
        // One card per distinct position, with the most recent schedule; a position one game
        // holds in scope stays in scope.
        expect(createdPositions()).toEqual(PRACTICE_FILE_DECK_EXPECTED);
        // The per-game decks were only read.
        expect(native.sync).not.toHaveBeenCalled();
        expect(native.reset).not.toHaveBeenCalled();
        expect(native.repair).not.toHaveBeenCalled();

        // Once listed, a second step reads and writes nothing.
        native.list.mockResolvedValue(inventory({ fileDecks: [{ fileId: FILE }] }));
        native.load.mockClear();
        await ensureFileDeck(FILE);
        expect(native.create).toHaveBeenCalledOnce();
        expect(native.load).not.toHaveBeenCalled();
    });

    test("a race reruns once from a fresh inventory; a second race fails", async () => {
        native.list.mockResolvedValue(perGameInventory());
        answerLoads({ epoch: "file-epoch", deck: null });
        native.create.mockRejectedValueOnce(conflict());
        await ensureFileDeck(FILE);
        expect(native.create).toHaveBeenCalledTimes(2);
        expect(native.list).toHaveBeenCalledTimes(3); // migration pass + two step attempts

        native.create.mockReset().mockRejectedValue(conflict());
        await expect(ensureFileDeck(FILE)).rejects.toMatchObject({ backendCategory: "conflict" });
        expect(native.create).toHaveBeenCalledTimes(2);
    });

    test("loads that disagree on the map epoch restart the step once, sharing the one rerun", async () => {
        native.list.mockResolvedValue(perGameInventory([0, 1]));
        let round = 0;
        native.load.mockImplementation(async (_file: string, deck: { ordinal: number }) => {
            if (deck.ordinal === 0) round += 1;
            const epoch = round === 1 && deck.ordinal === 1 ? "after-reorder" : "no-map";
            return load(PRACTICE_FILE_DECK_SOURCES[deck.ordinal], epoch);
        });
        await ensureFileDeck(FILE);
        expect(native.create).toHaveBeenCalledOnce();
        // The restart read a fresh inventory: the migration pass, then two step attempts.
        expect(native.list).toHaveBeenCalledTimes(3);

        // A mismatch, then a race at the commit: the one rerun is spent, no third attempt.
        round = 0;
        native.create.mockReset().mockRejectedValue(conflict());
        native.list.mockClear();
        await expect(ensureFileDeck(FILE)).rejects.toMatchObject({ backendCategory: "conflict" });
        expect(native.create).toHaveBeenCalledOnce();
        expect(native.list).toHaveBeenCalledTimes(2);

        round = 0;
        native.create.mockReset().mockResolvedValue({ status: "created", epoch: "file-epoch" });
        native.load.mockImplementation(async (_file: string, deck: { ordinal: number }) =>
            load(PRACTICE_FILE_DECK_SOURCES[deck.ordinal], deck.ordinal === 1 ? "other" : "no-map"),
        );
        await expect(ensureFileDeck(FILE)).rejects.toMatchObject({ backendCategory: "conflict" });
        expect(native.create).not.toHaveBeenCalled();
    });

    test("a per-game deck whose load holds no positions is not a source", async () => {
        native.list.mockResolvedValue(perGameInventory([0, 1]));
        native.load.mockImplementation(async (_file: string, deck: { ordinal: number }) =>
            deck.ordinal === 0
                ? { epoch: "no-map", deck: null }
                : load(PRACTICE_FILE_DECK_SOURCES[1]),
        );
        await ensureFileDeck(FILE);
        expect(native.create.mock.calls[0][2]).toEqual([
            { ordinal: 1, generation: 1, revision: 3 },
        ]);
    });

    test("an untrusted migration pass fails closed", async () => {
        native.list.mockRejectedValueOnce(new Error("listing failed"));
        await expect(ensureFileDeck(FILE)).rejects.toThrow("Board.Practice.MigrationScanFailed");
        expect(native.create).not.toHaveBeenCalled();
    });

    test("a legacy deck of the file whose migration failed blocks the step", async () => {
        localStorage.setItem(`deck-${FILE}-0`, "{ not json");
        native.epoch.mockResolvedValue({ epoch: "no-map", legacySuperseded: false });
        await expect(ensureFileDeck(FILE)).rejects.toBeTruthy();
        expect(native.create).not.toHaveBeenCalled();
    });

    test("a reader of an absent file deck runs the step and reads the new deck", async () => {
        native.list.mockResolvedValue(perGameInventory());
        answerLoads({ epoch: PRACTICE_FILE_DECK_ABSENT_EPOCH, deck: null });
        native.create.mockImplementation(async () => {
            answerLoads(load(PRACTICE_FILE_DECK_EXPECTED, "file-epoch", 1, 0));
            return { status: "created", epoch: "file-epoch" };
        });
        await expect(readPracticeDeckPositions(fileDeckKey(FILE))).resolves.toEqual(
            PRACTICE_FILE_DECK_EXPECTED,
        );
        expect(native.create).toHaveBeenCalledOnce();
    });
});

describe("how many inventories opening file decks costs", () => {
    const files = ["one", "two", "three"];

    test("healthy decks need only the migration pass's", async () => {
        native.load.mockResolvedValue(load(PRACTICE_FILE_DECK_EXPECTED, "file-epoch", 1, 0));
        await ensurePracticeMigration();
        await Promise.all(files.map((file) => readPracticeDeckPositions(fileDeckKey(file))));
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
        expect(native.list).toHaveBeenCalledOnce();
        // One load per opened deck.
        expect(native.load).toHaveBeenCalledTimes(files.length + 1);
        unsubscribe();
    });

    test("absent decks opened together share one more, and each is loaded once", async () => {
        await ensurePracticeMigration();
        await Promise.all(files.map((file) => readPracticeDeckPositions(fileDeckKey(file))));
        expect(native.list).toHaveBeenCalledTimes(2);
        expect(native.load).toHaveBeenCalledTimes(files.length);
    });

    test("a deck found absent while an inventory runs waits for one that starts afterwards", async () => {
        await ensurePracticeMigration();
        let release!: () => void;
        native.list.mockImplementationOnce(
            () => new Promise((resolve) => (release = () => resolve(inventory()))),
        );
        const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
        const first = readPracticeDeckPositions(fileDeckKey("one"));
        await vi.waitFor(() => expect(native.list).toHaveBeenCalledTimes(2));
        // Only the later inventory knows the second file's per-game decks.
        native.list.mockResolvedValue(perGameInventory());
        answerLoads({ epoch: PRACTICE_FILE_DECK_ABSENT_EPOCH, deck: null });
        const second = readPracticeDeckPositions(fileDeckKey(FILE));
        await settle();
        const third = readPracticeDeckPositions(fileDeckKey("three"));
        await settle();
        // Both wait: no second inventory runs beside the first.
        expect(native.list).toHaveBeenCalledTimes(2);
        release();
        await Promise.all([first, second, third]);
        expect(native.create.mock.calls.map(([file]) => file)).toEqual([FILE]);
        expect(native.list).toHaveBeenCalledTimes(3);
    });

    test("a failed shared inventory fails its waiters and not the next request", async () => {
        await ensurePracticeMigration();
        native.list.mockRejectedValueOnce(new Error("listing failed"));
        const settled = await Promise.allSettled([ensureFileDeck("one"), ensureFileDeck("two")]);
        expect(settled.map(({ status }) => status)).toEqual(["rejected", "rejected"]);
        await expect(ensureFileDeck("one")).resolves.toBe(false);
        expect(native.list).toHaveBeenCalledTimes(3);
    });
});

test("a file deck read started earlier that settles after a later one does not stand", async () => {
    let releaseFirst!: (value: ReturnType<typeof load>) => void;
    const first = new Promise<ReturnType<typeof load>>((resolve) => {
        releaseFirst = resolve;
    });
    const older = PRACTICE_FILE_DECK_EXPECTED.slice(0, 1);
    native.load
        .mockImplementationOnce(() => first)
        .mockImplementationOnce(async () => load(PRACTICE_FILE_DECK_EXPECTED, "file-epoch", 2, 0));
    const { atom, store, unsubscribe } = mountFileDeck();
    await vi.waitFor(() => expect(native.load).toHaveBeenCalledOnce());
    // A retry starts a later read, which settles first.
    await store.set(atom, { type: "retry" });
    await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
    expect(store.get(atom).positions).toEqual(PRACTICE_FILE_DECK_EXPECTED);
    // The earlier read settles last: its older deck is not taken.
    releaseFirst(load(older, "file-epoch", 1, 0));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.get(atom).positions).toEqual(PRACTICE_FILE_DECK_EXPECTED);
    unsubscribe();
});

describe("a failure of the step", () => {
    test("a damaged file deck refuses the step itself, not only a mounted deck", async () => {
        native.list.mockResolvedValue(inventory({ anomalies: [anomaly({ fileDeck: true })] }));
        await expect(ensureFileDeck(FILE)).rejects.toMatchObject({
            target: { kind: "file-deck" },
        });
        await expect(readPracticeDeckPositions(fileDeckKey(FILE))).rejects.toBeTruthy();
        expect(native.create).not.toHaveBeenCalled();
    });

    test("a source damaged after the listing is named from a fresh inventory", async () => {
        native.list
            .mockResolvedValueOnce(perGameInventory([0, 1]))
            .mockResolvedValueOnce(perGameInventory([0, 1]))
            .mockResolvedValue(
                inventory({
                    decks: [
                        { fileId: FILE, game: 0 },
                        { fileId: FILE, game: 1 },
                    ],
                    anomalies: [anomaly({ game: 1, epoch: "map-epoch" })],
                }),
            );
        answerLoads({ epoch: PRACTICE_FILE_DECK_ABSENT_EPOCH, deck: null });
        native.create.mockRejectedValue({
            tag: "backend-error",
            category: "invalid-input",
            message: "damaged",
        });
        await expect(ensureFileDeck(FILE)).rejects.toMatchObject({
            target: { kind: "game", ordinal: 1, epoch: "map-epoch" },
        });
    });

    test("a failure the inventory proves no damage for names no repair target", async () => {
        native.list.mockResolvedValue(perGameInventory([0]));
        answerLoads({ epoch: PRACTICE_FILE_DECK_ABSENT_EPOCH, deck: null });
        native.create.mockRejectedValue({ tag: "backend-error", category: "io", message: "disk" });
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("read-failed"));
        expect(store.get(atom)).toMatchObject({ repairable: false, repairTarget: undefined });
        unsubscribe();
    });
});

describe("a file deck's problem state and Repair", () => {
    const cases = [
        {
            name: "its own damage",
            anomalies: [anomaly({ fileDeck: true })],
            wire: [{ kind: "file" }, null],
        },
        {
            name: "its map's damage",
            anomalies: [anomaly({})],
            wire: [{ kind: "game", ordinal: 0 }, null],
        },
        {
            name: "a damaged per-game source deck",
            anomalies: [anomaly({ game: 1, epoch: "map-epoch" })],
            wire: [{ kind: "game", ordinal: 1 }, "map-epoch"],
        },
    ] as const;

    test.each(cases)(
        "$name names the repair target and Repair sends its wire form",
        async ({ anomalies, wire }) => {
            native.list.mockResolvedValue(inventory({ anomalies: [...anomalies] }));
            const { atom, store, unsubscribe } = mountFileDeck();
            await vi.waitFor(() => expect(store.get(atom).status).toBe("read-failed"));
            expect(store.get(atom).repairable).toBe(true);
            expect(native.create).not.toHaveBeenCalled();

            native.list.mockResolvedValue(inventory());
            const listed = native.list.mock.calls.length;
            await store.set(atom, { type: "repair" });
            expect(native.repair).toHaveBeenCalledExactlyOnceWith(FILE, ...wire);
            // The step runs again against a fresh inventory.
            expect(native.list.mock.calls.length).toBeGreaterThan(listed);
            await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
            unsubscribe();
        },
    );

    test("an unreadable file deck is not repairable", async () => {
        native.list.mockResolvedValue(
            inventory({ anomalies: [anomaly({ fileDeck: true, kind: "Unreadable" })] }),
        );
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("read-failed"));
        expect(store.get(atom).repairable).toBe(false);
        unsubscribe();
    });

    test("a damaged file deck without per-game decks is a problem, not an absent deck", async () => {
        native.list.mockResolvedValue(inventory({ anomalies: [anomaly({ fileDeck: true })] }));
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("read-failed"));
        unsubscribe();
    });

    test("map damage does not block a file deck that exists", async () => {
        native.list.mockResolvedValue(
            inventory({ fileDecks: [{ fileId: FILE }], anomalies: [anomaly({})] }),
        );
        native.load.mockResolvedValue(load(PRACTICE_FILE_DECK_EXPECTED, "file-epoch", 1, 0));
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
        expect(store.get(atom).positions).toEqual(PRACTICE_FILE_DECK_EXPECTED);
        unsubscribe();
    });
});

describe("a file deck that does not exist yet", () => {
    test("its first sync creates it with no sources and adopts the new deck", async () => {
        vi.useFakeTimers();
        try {
            const { atom, store, unsubscribe } = mountFileDeck();
            await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
            expect(store.get(atom).epoch).toBe(PRACTICE_FILE_DECK_ABSENT_EPOCH);

            const first = store.set(atom, {
                type: "sync",
                positions: [PRACTICE_FILE_DECK_EXPECTED[0]],
            });
            await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
            await first;
            expect(native.create).toHaveBeenCalledExactlyOnceWith(
                FILE,
                null,
                [],
                JSON.stringify({ positions: [PRACTICE_FILE_DECK_EXPECTED[0]] }),
            );
            expect(native.sync).not.toHaveBeenCalled();
            expect(store.get(atom)).toMatchObject({
                epoch: "file-epoch",
                revision: 1,
                generation: 0,
            });

            const second = store.set(atom, {
                type: "sync",
                positions: [...PRACTICE_FILE_DECK_EXPECTED],
            });
            await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
            await second;
            expect(native.sync).toHaveBeenCalledOnce();
            const [, deck, generation, revision, , epoch] = native.sync.mock.calls[0];
            expect([deck, generation, revision, epoch]).toEqual([
                { kind: "file" },
                0,
                1,
                "file-epoch",
            ]);
            unsubscribe();
        } finally {
            vi.useRealTimers();
        }
    });

    test("a deck someone else created meanwhile is reloaded and the sync goes on against it", async () => {
        vi.useFakeTimers();
        try {
            const { atom, store, unsubscribe } = mountFileDeck();
            await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
            native.create.mockResolvedValue({ status: "exists", epoch: "theirs" });
            native.load.mockResolvedValue(load(PRACTICE_FILE_DECK_EXPECTED, "theirs", 6, 2));
            const run = store.set(atom, {
                type: "sync",
                positions: [...PRACTICE_FILE_DECK_EXPECTED],
            });
            await vi.advanceTimersByTimeAsync(PRACTICE_SYNC_DEBOUNCE_MS);
            await run;
            const [, , generation, revision, , epoch] = native.sync.mock.calls[0];
            expect([generation, revision, epoch]).toEqual([2, 6, "theirs"]);
            unsubscribe();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe("a file deck that does not exist yet, written by Reset or a rating", () => {
    test("Reset creates it with the reset's cards and writes no reset on top", async () => {
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
        await store.set(atom, { type: "reset", positions: [...PRACTICE_FILE_DECK_EXPECTED] });
        expect(native.create).toHaveBeenCalledExactlyOnceWith(
            FILE,
            null,
            [],
            JSON.stringify({ positions: PRACTICE_FILE_DECK_EXPECTED }),
        );
        expect(native.reset).not.toHaveBeenCalled();
        expect(store.get(atom)).toMatchObject({ epoch: "file-epoch", generation: 0 });
        unsubscribe();
    });

    test("Reset of a deck created meanwhile resets the reloaded deck", async () => {
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
        native.create.mockResolvedValue({ status: "exists", epoch: "theirs" });
        native.load.mockResolvedValue(load(PRACTICE_FILE_DECK_EXPECTED, "theirs", 6, 2));
        await store.set(atom, { type: "reset", positions: [...PRACTICE_FILE_DECK_EXPECTED] });
        const [, deck, generation, revision, , epoch] = native.reset.mock.calls[0];
        expect([deck, generation, revision, epoch]).toEqual([{ kind: "file" }, 2, 6, "theirs"]);
        unsubscribe();
    });

    test("a rating creates the deck from the cards before it, then records the rating", async () => {
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
        const before = PRACTICE_FILE_DECK_EXPECTED[0];
        const rated = { ...before, card: { ...before.card, reps: 9 } as Position["card"] };
        await store.set(atom, {
            type: "rating",
            positions: [rated],
            entry: { fen: before.fen, rating: 3 } as never,
            entryId: "first-rating",
            sourcePosition: before,
        });
        expect(native.create).toHaveBeenCalledExactlyOnceWith(
            FILE,
            null,
            [],
            JSON.stringify({ positions: [before] }),
        );
        expect(native.record).toHaveBeenCalledOnce();
        const [, deck, epoch, write] = native.record.mock.calls[0];
        expect([deck, epoch, write.revision, write.baseRevision]).toEqual([
            { kind: "file" },
            "file-epoch",
            1,
            1,
        ]);
        unsubscribe();
    });

    test("a rating on a deck created meanwhile is dropped, not written over it", async () => {
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("ready"));
        native.create.mockResolvedValue({ status: "exists", epoch: "theirs" });
        native.load.mockResolvedValue(load(PRACTICE_FILE_DECK_EXPECTED, "theirs", 6, 2));
        const before = PRACTICE_FILE_DECK_EXPECTED[0];
        await store.set(atom, {
            type: "rating",
            positions: [before],
            entry: { fen: before.fen, rating: 3 } as never,
            entryId: "dropped",
            sourcePosition: before,
        });
        expect(native.record).not.toHaveBeenCalled();
        expect(store.get(atom).epoch).toBe("theirs");
        unsubscribe();
    });
});

test("a file deck's Retry drops a per-game problem the rerun inventory no longer finds", async () => {
    // At startup one game's deck could not be read: the file's reorder is refused.
    native.list.mockResolvedValue(
        inventory({
            decks: [{ fileId: FILE, game: 1 }],
            anomalies: [anomaly({ kind: "Unreadable", game: 0 })],
        }),
    );
    const { atom, store, unsubscribe } = mountFileDeck();
    await vi.waitFor(() => expect(store.get(atom).status).toBe("read-failed"));
    await expect(ensurePracticeFileReorderReady(FILE)).rejects.toBeInstanceOf(Error);
    // The cause is fixed; Retry on the file's deck reruns the inventory, which is clean now.
    native.list.mockResolvedValue(inventory({ decks: [{ fileId: FILE, game: 1 }] }));
    await store.set(atom, { type: "retry" });
    await vi.waitFor(() => expect(store.get(atom).status).not.toBe("loading"));
    await expect(ensurePracticeFileReorderReady(FILE)).resolves.toBeUndefined();
    unsubscribe();
});

test("a file deck's damage blocks no reorder", async () => {
    native.list.mockResolvedValue(
        inventory({ anomalies: [anomaly({ fileId: "kept", fileDeck: true })] }),
    );
    await ensurePracticeMigration();
    await expect(ensurePracticeFileReorderReady("kept")).resolves.toBeUndefined();
});

describe("the step around a legacy migration and blocked writes", () => {
    test("a failed legacy deck does not matter once the file deck exists", async () => {
        localStorage.setItem(`deck-${FILE}-0`, "{ not json");
        native.epoch.mockResolvedValue({ epoch: "no-map", legacySuperseded: false });
        native.list.mockResolvedValue(inventory({ fileDecks: [{ fileId: FILE }] }));
        await expect(ensureFileDeck(FILE)).resolves.toBe(true);
    });

    test("a failed legacy deck whose native deck was proven damaged keeps that repair target", async () => {
        localStorage.setItem(
            `deck-${FILE}-0`,
            JSON.stringify({ positions: [PRACTICE_FILE_DECK_EXPECTED[0]], logs: [] }),
        );
        native.epoch.mockResolvedValue({ epoch: "no-map", legacySuperseded: false });
        native.migrate.mockRejectedValue({
            tag: "backend-error",
            category: "invalid-input",
            message: "damaged",
        });
        native.list
            .mockResolvedValueOnce(inventory({ anomalies: [anomaly({ game: 0, epoch: "e" })] }))
            .mockResolvedValue(inventory());
        await expect(ensureFileDeck(FILE)).rejects.toMatchObject({
            target: { kind: "game", ordinal: 0, epoch: "e" },
        });
        expect(native.create).not.toHaveBeenCalled();
    });

    test("while practice writes are blocked no repair is offered, even for proven damage", async () => {
        native.list
            .mockRejectedValueOnce(new Error("listing failed"))
            .mockResolvedValue(inventory({ anomalies: [anomaly({ fileDeck: true })] }));
        const { atom, store, unsubscribe } = mountFileDeck();
        await vi.waitFor(() => expect(store.get(atom).status).toBe("read-failed"));
        expect(store.get(atom)).toMatchObject({ repairable: false, repairTarget: undefined });
        unsubscribe();
    });

    test("a file deck that fails to load is classified from a fresh inventory", async () => {
        native.list.mockResolvedValue(inventory({ fileDecks: [{ fileId: FILE }] }));
        native.load.mockRejectedValue({
            tag: "backend-error",
            category: "invalid-input",
            message: "damaged since",
            rootFailure: "unusable",
        });
        const proven = mountFileDeck();
        await vi.waitFor(() => expect(proven.store.get(proven.atom).status).toBe("read-failed"));
        // No anomaly in the inventory: nothing is proven damaged, so nothing is offered.
        expect(proven.store.get(proven.atom)).toMatchObject({ repairable: false });
        proven.unsubscribe();

        native.list.mockResolvedValue(
            inventory({ fileDecks: [{ fileId: FILE }], anomalies: [anomaly({ fileDeck: true })] }),
        );
        const named = mountFileDeck();
        await vi.waitFor(() => expect(named.store.get(named.atom).status).toBe("read-failed"));
        expect(named.store.get(named.atom)).toMatchObject({
            repairable: true,
            repairTarget: { kind: "file-deck" },
        });
        named.unsubscribe();
    });
});

test("a game delete or reorder keeps the file deck's atom", () => {
    const fileAtom = deckAtomFamily(fileDeckKey("structure"));
    invalidateFileStructureCaches("structure");
    expect(deckAtomFamily(fileDeckKey("structure"))).toBe(fileAtom);
});
