import { createStore, getDefaultStore } from "jotai";
import type { ScopedMutator } from "swr";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, ErrorPayload } from "@/bindings";
import { opponentLinksAtom } from "@/state/atoms";
import { defaultOpponentFilter, type OpponentLink } from "@/state/opponentLinks";
import { commitPageTabsAtom, databaseTabsAtom } from "@/state/pageTabs";
import { databaseTabStore, resetDatabaseTabStoresForTests } from "@/state/store/database";
import { catalogueI18n } from "@/tests/catalogues";
import type { DatabaseList, SuccessDatabaseInfo } from "@/utils/db";
import type { DatabaseTabTarget as DatabaseRouteTarget } from "./openDatabaseTab";

const mocks = vi.hoisted(() => ({
    publishDatabaseList: vi.fn(),
    opponentPlayers: vi.fn(),
    notify: vi.fn(),
    notifyError: vi.fn(),
    reportPersist: vi.fn(),
    warn: vi.fn(),
    translate: (key: string, options?: Record<string, unknown>) =>
        String(options?.defaultValue ?? key),
}));

vi.mock("@/hooks/useDatabaseList", () => ({
    publishDatabaseList: mocks.publishDatabaseList,
}));
vi.mock("./opponentLookup", () => ({
    opponentPlayers: mocks.opponentPlayers,
}));
vi.mock("@mantine/notifications", () => ({
    notifications: { show: mocks.notify },
}));
vi.mock("@/components/files/notifyError", () => ({
    notifyUnlessCancelled: mocks.notifyError,
    notifyListenerError: mocks.reportPersist,
}));
vi.mock("@/platform/errors", async (original) => ({
    ...(await original<typeof import("@/platform/errors")>()),
    warnSafely: mocks.warn,
}));
vi.mock("@/i18n", async (original) => ({
    ...(await original<typeof import("@/i18n")>()),
    default: {
        t: (key: string, options?: Record<string, unknown>) => mocks.translate(key, options),
    },
}));

import { openOpponentCard } from "./openOpponentCard";

const ID = "11111111-1111-4111-8111-111111111111";
const DATABASE = `opponent-${ID}-0a1b2c3d.db3`;
const FILE: DatabaseHandle = { id: { id: "opponent-db-1" }, kind: "database" };
const ACCOUNT = { provider: "lichess", username: "DrNykterstein" } as const;

const DATABASE_INFO: SuccessDatabaseInfo = {
    type: "success",
    file: FILE,
    filename: DATABASE,
    title: "DrNykterstein (online)",
    description: "",
    player_count: 2,
    event_count: 1,
    game_count: 12,
    storage_size: "1024",
    indexed: false,
};

function makeLink(overrides: Partial<OpponentLink> = {}): OpponentLink {
    return {
        id: ID,
        playerName: "DrNykterstein",
        accounts: [ACCOUNT],
        filter: defaultOpponentFilter(),
        database: DATABASE,
        ...overrides,
    };
}

let store: ReturnType<typeof createStore>;
let navigate: ReturnType<typeof vi.fn<(target: DatabaseRouteTarget) => unknown>>;
let mutateCache: ScopedMutator;

beforeEach(async () => {
    vi.clearAllMocks();
    const i18n = await catalogueI18n("en-US");
    mocks.translate = (key, options) => i18n.t(key, options);
    localStorage.clear();
    sessionStorage.clear();
    resetTabs();
    store = createStore();
    navigate = vi.fn<(target: DatabaseRouteTarget) => unknown>();
    mutateCache = vi.fn() as unknown as ScopedMutator;
    store.set(opponentLinksAtom, [makeLink()]);
    mocks.publishDatabaseList.mockResolvedValue({
        databases: [DATABASE_INFO],
        unread: [],
        folders: [],
        workspaceFilenames: [DATABASE],
        root: { id: { id: "root-1" }, kind: "databaseRoot" },
    } satisfies DatabaseList);
    mocks.opponentPlayers.mockResolvedValue([{ id: 42, name: "DrNykterstein" }]);
});

afterEach(() => {
    vi.restoreAllMocks();
    resetTabs();
});

function resetTabs() {
    resetDatabaseTabStoresForTests();
    getDefaultStore().set(commitPageTabsAtom, () => ({ pages: [], databases: [] }), "failOpen");
}

const openTabs = () => getDefaultStore().get(databaseTabsAtom);

describe("openOpponentCard", () => {
    test("opens a new database tab on the player's Preparation card and shows it", async () => {
        const opened = await openOpponentCard(store, navigate, mutateCache, ID);

        expect(opened).toBe(true);
        expect(mocks.publishDatabaseList).toHaveBeenCalledExactlyOnceWith(mutateCache);
        expect(mocks.opponentPlayers).toHaveBeenCalledExactlyOnceWith(FILE, [ACCOUNT]);
        const [tab] = openTabs();
        expect(tab?.database).toEqual(FILE);
        expect(navigate).toHaveBeenCalledExactlyOnceWith({
            to: "/database-tabs/$tabId",
            params: { tabId: tab!.id },
        });
        const state = databaseTabStore(tab!.id)!.getState();
        expect(state.database).toEqual(DATABASE_INFO);
        expect(state.activeTab).toBe("players");
        expect(state.players.query).toEqual({
            name: "DrNykterstein",
            range: undefined,
            options: { page: 1, pageSize: 25, sort: "games", direction: "desc", skipCount: false },
        });
        expect(state.players.selectedPlayer).toBe(42);
        expect(state.players.selectedPlayerName).toBe("DrNykterstein");
        expect(state.players.activeTab).toBe("preparation");
        expect(mocks.notify).not.toHaveBeenCalled();
        expect(mocks.notifyError).not.toHaveBeenCalled();
    });

    test("asks for the accounts the games were downloaded for", async () => {
        const remaining = { provider: "chesscom", username: "MagnusCarlsen" } as const;
        const downloadedAccounts = [ACCOUNT, remaining];
        store.set(opponentLinksAtom, [makeLink({ accounts: [remaining], downloadedAccounts })]);

        expect(await openOpponentCard(store, navigate, mutateCache, ID)).toBe(true);
        expect(mocks.opponentPlayers).toHaveBeenCalledExactlyOnceWith(FILE, downloadedAccounts);
    });

    test("a second open makes a second tab", async () => {
        await openOpponentCard(store, navigate, mutateCache, ID);
        await openOpponentCard(store, navigate, mutateCache, ID);
        expect(openTabs()).toHaveLength(2);
        expect(navigate).toHaveBeenCalledTimes(2);
    });

    test("into an open tab it shows the card there and opens no other tab", async () => {
        await openOpponentCard(store, navigate, mutateCache, ID);
        const [tab] = openTabs();
        databaseTabStore(tab!.id)!.getState().setActiveTab("games");
        navigate.mockClear();

        const opened = await openOpponentCard(store, navigate, mutateCache, ID, {
            intoTab: tab!.id,
        });

        expect(opened).toBe(true);
        expect(openTabs()).toHaveLength(1);
        expect(databaseTabStore(tab!.id)!.getState().players.activeTab).toBe("preparation");
        expect(databaseTabStore(tab!.id)!.getState().activeTab).toBe("players");
        expect(navigate).toHaveBeenCalledExactlyOnceWith({
            to: "/database-tabs/$tabId",
            params: { tabId: tab!.id },
        });
    });

    test("into an open tab a refused step leaves that tab open on what was admitted", async () => {
        await openOpponentCard(store, navigate, mutateCache, ID);
        const [tab] = openTabs();
        const view = databaseTabStore(tab!.id)!;
        view.getState().setActiveTab("games");
        const nativeSetItem = Storage.prototype.setItem;
        let writes = 0;
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(
            function (this: Storage, key, value) {
                // The first step is admitted, the query is refused.
                if (this === sessionStorage && ++writes > 1)
                    throw new DOMException("quota", "QuotaExceededError");
                return nativeSetItem.call(this, key, value);
            },
        );

        const opened = await openOpponentCard(store, navigate, mutateCache, ID, {
            intoTab: tab!.id,
        });

        expect(opened).toBe(false);
        expect(mocks.reportPersist).toHaveBeenCalledOnce();
        expect(openTabs().map((record) => record.id)).toEqual([tab!.id]);
        expect(view.getState().activeTab).toBe("players");
    });

    test("reports a failing listing and sets nothing and does not navigate", async () => {
        const error = new Error("listing failed");
        mocks.publishDatabaseList.mockRejectedValue(error);

        const opened = await openOpponentCard(store, navigate, mutateCache, ID);

        expect(opened).toBe(false);
        expect(mocks.notifyError).toHaveBeenCalledExactlyOnceWith("Error", error, "database");
        expect(mocks.notify).not.toHaveBeenCalled();
        expect(openTabs()).toHaveLength(0);
        expect(navigate).not.toHaveBeenCalled();
    });

    test("a cancelled listing is silent, sets nothing and does not navigate", async () => {
        const cancelled: ErrorPayload = {
            tag: "backend-error",
            category: "cancellation",
            message: "Cancellation",
        };
        mocks.publishDatabaseList.mockRejectedValue(cancelled);
        // Real notifyUnlessCancelled suppresses cancellations; verify it was delegated with the error.
        mocks.notifyError.mockImplementation(() => {});

        const opened = await openOpponentCard(store, navigate, mutateCache, ID);

        expect(opened).toBe(false);
        expect(mocks.notifyError).toHaveBeenCalledExactlyOnceWith("Error", cancelled, "database");
        expect(mocks.notify).not.toHaveBeenCalled();
        expect(openTabs()).toHaveLength(0);
        expect(navigate).not.toHaveBeenCalled();
    });

    test.each([
        ["unknown link", [], { databases: [DATABASE_INFO], unread: [] }],
        [
            "link without database",
            [makeLink({ database: undefined })],
            { databases: [DATABASE_INFO], unread: [] },
        ],
        ["missing database", [makeLink()], { databases: [], unread: [] }],
        [
            "unread database",
            [makeLink()],
            { databases: [], unread: [{ filename: DATABASE, error: "permission denied" }] },
        ],
        [
            "unreadable database",
            [makeLink()],
            {
                databases: [
                    {
                        type: "error" as const,
                        file: FILE,
                        filename: DATABASE,
                        indexed: false,
                        error: "corrupt",
                    },
                ],
                unread: [],
            },
        ],
    ])("reports OnlineUnavailable for %s and opens nothing", async (_label, links, listing) => {
        store.set(opponentLinksAtom, links);
        mocks.publishDatabaseList.mockResolvedValue(listing);

        const opened = await openOpponentCard(store, navigate, mutateCache, ID);

        expect(opened).toBe(false);
        expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                color: "danger",
                title: "Error",
                message: "The online games could not be read.",
            }),
        );
        expect(mocks.opponentPlayers).not.toHaveBeenCalled();
        expect(openTabs()).toHaveLength(0);
        expect(navigate).not.toHaveBeenCalled();
    });

    test("logs and reports OnlineUnavailable when player lookup fails", async () => {
        mocks.opponentPlayers.mockRejectedValue(new Error("unable to open /private/opponent.db3"));

        const opened = await openOpponentCard(store, navigate, mutateCache, ID);

        expect(opened).toBe(false);
        expect(mocks.warn).toHaveBeenCalledOnce();
        expect(mocks.warn.mock.calls[0][0]).toMatch(
            /^The players of an opponent's online games could not be read: /,
        );
        expect(mocks.warn.mock.calls[0][0]).not.toContain("/private/opponent.db3");
        expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                color: "danger",
                title: "Error",
                message: "The online games could not be read.",
            }),
        );
        expect(openTabs()).toHaveLength(0);
        expect(navigate).not.toHaveBeenCalled();
    });

    test("reports OnlineUnavailable when player lookup returns no players", async () => {
        mocks.opponentPlayers.mockResolvedValue([]);

        const opened = await openOpponentCard(store, navigate, mutateCache, ID);

        expect(opened).toBe(false);
        expect(mocks.warn).not.toHaveBeenCalled();
        expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                color: "danger",
                title: "Error",
                message: "The online games could not be read.",
            }),
        );
        expect(openTabs()).toHaveLength(0);
        expect(navigate).not.toHaveBeenCalled();
    });

    test("is silent when player lookup is cancelled", async () => {
        mocks.opponentPlayers.mockRejectedValue({
            tag: "backend-error",
            category: "cancellation",
            message: "Cancellation",
        } satisfies ErrorPayload);

        const opened = await openOpponentCard(store, navigate, mutateCache, ID);

        expect(opened).toBe(false);
        expect(mocks.warn).not.toHaveBeenCalled();
        expect(mocks.notify).not.toHaveBeenCalled();
        expect(mocks.notifyError).not.toHaveBeenCalled();
        expect(openTabs()).toHaveLength(0);
        expect(navigate).not.toHaveBeenCalled();
    });
});
