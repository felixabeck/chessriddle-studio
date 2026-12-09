import { createStore } from "jotai";
import type { ScopedMutator } from "swr";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MAX_DATABASE_TABS, PAGE_TABS_STORAGE_KEY, readPageTabsValue } from "@/state/pageTabs";
import {
    databaseTabReturnStore,
    databaseTabStore,
    gameSelectionStore,
    gamesRevealStore,
    openedFromList,
    recordGameOpenedFrom,
    requestGamesReveal,
    setGameSelection,
} from "@/state/store/database";
import { readDatabaseTabs, resetDatabaseTabs } from "@/tests/databaseTabs";
import type { SuccessDatabaseInfo } from "@/utils/db";

const mocks = vi.hoisted(() => ({ notify: vi.fn(), report: vi.fn() }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/state/persistError", () => ({ reportPersistError: mocks.report }));
vi.mock("@/platform/tauri", () => ({ tauri: { clearGames: vi.fn() } }));

import {
    closeDatabaseTab,
    createDatabaseTab,
    openDatabaseTab,
    retargetDatabaseTabs,
} from "./openDatabaseTab";
import { forgetDeletedDatabase } from "./forgetDeletedDatabase";

const handle = (id: string) => ({ id: { id }, kind: "database" as const });
const listed = (id: string): SuccessDatabaseInfo => ({
    type: "success",
    file: handle(id),
    filename: `${id}.db3`,
    title: `Database ${id}`,
    description: "",
    player_count: 0,
    event_count: 0,
    game_count: 0,
    storage_size: "0",
    indexed: false,
});

beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    resetDatabaseTabs();
});
afterEach(() => {
    vi.restoreAllMocks();
    resetDatabaseTabs();
});

function refusePageTabWrites() {
    const native = Storage.prototype.setItem;
    return vi
        .spyOn(Storage.prototype, "setItem")
        .mockImplementation(function (this: Storage, key, value) {
            if (this === sessionStorage && key === PAGE_TABS_STORAGE_KEY)
                throw new DOMException("quota", "QuotaExceededError");
            return native.call(this, key, value);
        });
}

/** Gives tab `id` a pending reveal, a selection, a return mark and a return state. */
function giveTransients(id: string) {
    requestGamesReveal({ tabId: id, database: "a", target: { kind: "lastOpened" }, select: false });
    setGameSelection(id, { database: "a", list: "l", games: { kind: "all", except: [] } });
    openedFromList.add(id);
    recordGameOpenedFrom(id, `board-of-${id}`);
}

function hasTransients(id: string) {
    return (
        gamesRevealStore.getState().intents[id] !== undefined ||
        gameSelectionStore.getState().selections[id] !== undefined ||
        openedFromList.has(id) ||
        databaseTabReturnStore.getState().returns[id] !== undefined
    );
}

describe("opening database tabs", () => {
    test("every open is a new tab, opened as today's database view, and shown", () => {
        const navigate = vi.fn();
        expect(openDatabaseTab({ database: listed("a"), navigate })).toBe(true);
        expect(openDatabaseTab({ database: listed("a"), navigate })).toBe(true);
        const tabs = readDatabaseTabs();
        expect(tabs).toHaveLength(2);
        expect(tabs[0]!.id).not.toBe(tabs[1]!.id);
        expect(navigate.mock.calls).toEqual(
            tabs.map((tab) => [{ to: "/database-tabs/$tabId", params: { tabId: tab.id } }]),
        );
        for (const tab of tabs) {
            expect(databaseTabStore(tab.id)!.getState().database).toEqual(listed("a"));
            expect(gamesRevealStore.getState().intents[tab.id]?.target).toEqual({
                kind: "lastOpened",
            });
        }
    });

    test("two tabs of one database keep their own views", () => {
        const first = createDatabaseTab({ database: listed("a") })!;
        const second = createDatabaseTab({ database: listed("a") })!;
        databaseTabStore(first)!.getState().setActiveTab("players");
        databaseTabStore(first)!.getState().setPlayersSelectedPlayer(1, "Carlsen");
        databaseTabStore(second)!.getState().setActiveTab("players");
        databaseTabStore(second)!.getState().setPlayersSelectedPlayer(2, "Caruana");
        expect(databaseTabStore(first)!.getState().players.selectedPlayerName).toBe("Carlsen");
        expect(databaseTabStore(second)!.getState().players.selectedPlayerName).toBe("Caruana");
    });

    test("a bare handle opens when its tab meets the listing", () => {
        const id = createDatabaseTab({ database: handle("a") })!;
        expect(databaseTabStore(id)!.getState().openPending).toBe(true);
        expect(databaseTabStore(id)!.getState().database).toBeUndefined();
    });

    test(`at ${MAX_DATABASE_TABS} tabs the next open is refused with a notice`, () => {
        for (let index = 0; index < MAX_DATABASE_TABS; index++)
            expect(createDatabaseTab({ database: listed(`db-${index}`) })).not.toBeNull();
        const navigate = vi.fn();
        expect(openDatabaseTab({ database: listed("one-more"), navigate })).toBe(false);
        expect(readDatabaseTabs()).toHaveLength(MAX_DATABASE_TABS);
        expect(navigate).not.toHaveBeenCalled();
        expect(mocks.notify).toHaveBeenCalledOnce();
    });

    test("a refused write opens nothing and navigates nowhere; a retry opens", () => {
        const refusal = refusePageTabWrites();
        const navigate = vi.fn();
        expect(openDatabaseTab({ database: listed("a"), navigate })).toBe(false);
        expect(readDatabaseTabs()).toEqual([]);
        expect(navigate).not.toHaveBeenCalled();
        expect(mocks.report).toHaveBeenCalledOnce();
        refusal.mockRestore();
        expect(openDatabaseTab({ database: listed("a"), navigate })).toBe(true);
        expect(navigate).toHaveBeenCalledOnce();
    });

    test("a refused preparation closes the new tab again and navigates nowhere", () => {
        const navigate = vi.fn();
        expect(openDatabaseTab({ database: listed("a"), navigate, prepare: () => false })).toBe(
            false,
        );
        expect(readDatabaseTabs()).toEqual([]);
        expect(navigate).not.toHaveBeenCalled();
    });
});

describe("closing, retargeting and deleting", () => {
    test("closing a tab forgets its store and every in-memory trace of it", () => {
        const id = createDatabaseTab({ database: listed("a") })!;
        const other = createDatabaseTab({ database: listed("a") })!;
        giveTransients(id);
        giveTransients(other);
        closeDatabaseTab(id);
        expect(readDatabaseTabs().map((tab) => tab.id)).toEqual([other]);
        expect(databaseTabStore(id)).toBeNull();
        expect(hasTransients(id)).toBe(false);
        expect(hasTransients(other)).toBe(true);
    });

    test("a refused close still closes the tab for this session", () => {
        const id = createDatabaseTab({ database: listed("a") })!;
        refusePageTabWrites();
        closeDatabaseTab(id);
        expect(readDatabaseTabs()).toEqual([]);
    });

    test("a retarget moves every tab of a database, clearing ids and in-memory traces", () => {
        const first = createDatabaseTab({ database: listed("a") })!;
        const second = createDatabaseTab({ database: listed("a") })!;
        const unrelated = createDatabaseTab({ database: listed("b") })!;
        databaseTabStore(first)!.getState().setGamesSelectedGameId(5);
        databaseTabStore(second)!.getState().setActiveTab("players");
        databaseTabStore(second)!.getState().setPlayersSelectedPlayer(3, "Carlsen");
        giveTransients(first);

        retargetDatabaseTabs(handle("a"), handle("a2"));

        expect(readDatabaseTabs().map((tab) => tab.database)).toEqual([
            handle("a2"),
            handle("a2"),
            handle("b"),
        ]);
        expect(databaseTabStore(first)!.getState().games.selectedGameId).toBeUndefined();
        expect(databaseTabStore(second)!.getState().activeTab).toBe("players");
        expect(databaseTabStore(second)!.getState().players.selectedPlayer).toBeUndefined();
        expect(databaseTabStore(second)!.getState().players.selectedPlayerName).toBeUndefined();
        expect(hasTransients(first)).toBe(false);
        expect(databaseTabStore(unrelated)!.getState().database).toEqual(listed("b"));
        // The new handle and the cleared ids are stored together.
        const stored = readPageTabsValue(sessionStorage).databases.find(
            (record) => record.id === first,
        );
        expect(stored?.database).toEqual(handle("a2"));
        const view = stored!.view as { games: { selectedGameId?: number } };
        expect(view.games.selectedGameId).toBeUndefined();
    });

    test("deleting a database closes its tabs; an opponent's replacement retargets them", () => {
        const jotai = createStore();
        const mutate = vi.fn() as unknown as ScopedMutator;
        createDatabaseTab({ database: listed("a") });
        createDatabaseTab({ database: listed("a") });
        const kept = createDatabaseTab({ database: listed("b") })!;
        forgetDeletedDatabase(handle("a"), jotai, mutate);
        expect(readDatabaseTabs().map((tab) => tab.id)).toEqual([kept]);

        createDatabaseTab({ database: listed("c") });
        forgetDeletedDatabase(handle("c"), jotai, mutate, { replacedBy: handle("c2") });
        expect(readDatabaseTabs().map((tab) => tab.database)).toEqual([handle("b"), handle("c2")]);
    });
});
