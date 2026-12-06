import { createStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle, RenumberResult } from "@/bindings";
import { lastOpenedAtom, recentFilesAtom, tabsAtom } from "@/state/atoms";
import { databaseGameOpenedKey } from "@/state/lastOpened";
import { serializeStorageValue } from "@/state/store/debouncedStorage";
import { TREE_STORAGE_VERSION } from "@/state/store/tabStorage";
import { closeTreeStore, getOrCreateTreeStore } from "@/state/store/tree";
import type { Tab } from "@/state/workspaceTypes";
import { defaultTree } from "@/utils/treeReducer";
import { applyGameRenumbering, trackedDatabaseGames } from "./gameSelectionActions";

vi.mock("@/platform/native", () => ({
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
}));

const database: DatabaseHandle = { id: { id: "club" }, kind: "database" } as DatabaseHandle;
const other: DatabaseHandle = { id: { id: "other" }, kind: "database" } as DatabaseHandle;
const stamp = (digit: string) => digit.repeat(64);

function databaseTab(value: string, gameId: number, extra: Partial<Tab> = {}): Tab {
    return {
        name: `Game ${gameId}`,
        value,
        type: "analysis",
        gameOrigin: { kind: "database", database, gameId },
        ...extra,
    } as Tab;
}

function seedTree(key: string, sourceStamp: string) {
    const tree = { ...defaultTree(), sourceStamp };
    sessionStorage.setItem(
        key,
        serializeStorageValue({ version: TREE_STORAGE_VERSION, state: tree }),
    );
}

const tabA = "11111111-1111-4111-8111-111111111111";
const tabB = "22222222-2222-4222-8222-222222222222";
const treeKeyB = "33333333-3333-4333-8333-333333333333";

let store: ReturnType<typeof createStore>;

beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    store = createStore();
});

afterEach(() => {
    closeTreeStore(tabA);
    closeTreeStore(tabB);
    sessionStorage.clear();
    localStorage.clear();
});

test("tracked games carry an open tab's stamp, read under its own tree key, even when also recent", () => {
    seedTree(tabA, stamp("a"));
    seedTree(treeKeyB, stamp("b"));
    store.set(tabsAtom, [databaseTab(tabA, 5), databaseTab(tabB, 7, { treeKey: treeKeyB })], tabA);
    store.set(recentFilesAtom, [
        { kind: "database", name: "x", database, gameId: 5, lastOpened: 1 },
        { kind: "database", name: "y", database: other, gameId: 9, lastOpened: 1 },
    ]);
    store.set(lastOpenedAtom, { [databaseGameOpenedKey(database, 7)]: 1 });

    const tracked = trackedDatabaseGames(store, database, 12);

    expect(tracked).toEqual([
        { id: 5, stamp: stamp("a") },
        { id: 7, stamp: stamp("b") },
        { id: 12 },
    ]);
});

test("a renumber moves tabs, stamps, recents, marks and the selection, and drops deleted games", () => {
    seedTree(tabA, stamp("a"));
    seedTree(treeKeyB, stamp("b"));
    const listed = {
        query: { options: { skipCount: true, sort: "id" as const, direction: "asc" as const } },
        position: 4,
        count: 10,
    };
    const dated = {
        query: { options: { skipCount: true, sort: "date" as const, direction: "asc" as const } },
        position: 2,
        count: 10,
    };
    store.set(
        tabsAtom,
        [
            databaseTab(tabA, 5, {
                gameOrigin: { kind: "database", database, gameId: 5, list: listed },
            } as Partial<Tab>),
            databaseTab(tabB, 7, {
                treeKey: treeKeyB,
                gameOrigin: { kind: "database", database, gameId: 7, list: dated },
            } as Partial<Tab>),
        ],
        tabA,
    );
    store.set(recentFilesAtom, [
        { kind: "database", name: "five", database, gameId: 5, lastOpened: 2 },
        { kind: "database", name: "gone", database, gameId: 8, lastOpened: 1 },
    ]);
    store.set(lastOpenedAtom, {
        [databaseGameOpenedKey(database, 7)]: 3,
        [databaseGameOpenedKey(database, 8)]: 2,
        [databaseGameOpenedKey(other, 7)]: 1,
    });
    const tracked = trackedDatabaseGames(store, database, 7);
    const result: RenumberResult = {
        games: 9,
        renumbered: [
            { old: 5, new: 1, stamp: stamp("c") },
            { old: 7, new: 2, stamp: null },
        ],
    };

    const selected = applyGameRenumbering(store, database, tracked, result, 7);

    expect(selected).toBe(2);
    const [first, second] = store.get(tabsAtom);
    expect(first!.gameOrigin).toEqual({
        kind: "database",
        database,
        gameId: 1,
        list: { query: listed.query },
    });
    expect(second!.gameOrigin).toEqual({ kind: "database", database, gameId: 2, list: dated });
    expect(getOrCreateTreeStore(tabA).getState().sourceStamp).toBe(stamp("c"));
    expect(getOrCreateTreeStore(tabB, undefined, treeKeyB).getState().sourceStamp).toBe(stamp("b"));
    expect(store.get(recentFilesAtom).map((recent) => "gameId" in recent && recent.gameId)).toEqual(
        [1],
    );
    expect(store.get(lastOpenedAtom)).toEqual({
        [databaseGameOpenedKey(database, 2)]: 3,
        [databaseGameOpenedKey(other, 7)]: 1,
    });
});

test("a linked collection's tabs and recent games keep their locators", () => {
    const linked = {
        collection: "44444444-4444-4444-8444-444444444444",
        generation: "g",
        ordinal: 0,
        stamp: stamp("d"),
    };
    store.set(
        tabsAtom,
        [
            databaseTab(tabA, 5, {
                gameOrigin: { kind: "database", database, gameId: 5, linked },
            } as Partial<Tab>),
        ],
        tabA,
    );
    const signature = { white: "A", black: "B", event: null, site: null, date: null, round: null };
    store.set(recentFilesAtom, [
        {
            kind: "database",
            name: "linked",
            database,
            gameId: 5,
            linked: { locator: linked, signature },
            lastOpened: 1,
        },
    ]);
    const tracked = trackedDatabaseGames(store, database, undefined);
    expect(tracked).toEqual([]);
    applyGameRenumbering(
        store,
        database,
        tracked,
        {
            games: 1,
            renumbered: [{ old: 5, new: 1, stamp: null }],
        },
        undefined,
    );
    expect(store.get(tabsAtom)[0]!.gameOrigin).toMatchObject({ gameId: 5, linked });
    expect(store.get(recentFilesAtom)[0]).toMatchObject({ gameId: 5 });
});

test("a tab whose game was saved during the renumber keeps its newer stamp; a list without a sort counts as by number", () => {
    seedTree(tabA, stamp("a"));
    store.set(
        tabsAtom,
        [
            databaseTab(tabA, 5, {
                gameOrigin: {
                    kind: "database",
                    database,
                    gameId: 5,
                    list: { query: {}, position: 4, count: 10 },
                },
            } as Partial<Tab>),
        ],
        tabA,
    );
    const tracked = trackedDatabaseGames(store, database, undefined);
    // Saved while the renumber ran: the tab now holds a stamp the native side never saw.
    getOrCreateTreeStore(tabA).getState().setSourceStamp(stamp("e"));

    applyGameRenumbering(
        store,
        database,
        tracked,
        { games: 9, renumbered: [{ old: 5, new: 1, stamp: stamp("c") }] },
        undefined,
    );

    expect(store.get(tabsAtom)[0]!.gameOrigin).toEqual({
        kind: "database",
        database,
        gameId: 1,
        list: { query: {} },
    });
    expect(getOrCreateTreeStore(tabA).getState().sourceStamp).toBe(stamp("e"));
});
