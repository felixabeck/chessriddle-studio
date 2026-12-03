import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, NormalizedGame, OpenedLinkedGame } from "@/bindings";
import { activeTabAtom, closingTabsAtom, tabFamily, tabsAtom } from "@/state/atoms";
import { computeGameContentId } from "@/utils/coach/reviewDocuments";
import type { Tab } from "@/utils/tabs";
import { openReviewedGame } from "./openReviewedGame";

const native = vi.hoisted(() => ({ resolveLinkedGame: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: native }));

beforeEach(() => {
    native.resolveLinkedGame.mockReset().mockResolvedValue(null);
});

const fakeDatabase = { id: "db-1" } as unknown as DatabaseHandle;

function makeGame(overrides: Partial<NormalizedGame> = {}): NormalizedGame {
    return {
        id: 1,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        event: "Casual",
        event_id: 1,
        site: "Local",
        site_id: 1,
        date: "2026.11.20",
        time: "14:00:00",
        round: "1",
        white: "Felix",
        white_id: 1,
        white_elo: null,
        black: "Opponent",
        black_id: 2,
        black_elo: null,
        result: "1-0",
        time_control: "300+0",
        eco: "C20",
        ply_count: 12,
        moves: "1. e4 e5 2. Nf3 Nc6 1-0",
        ...overrides,
    };
}

describe("openReviewedGame", () => {
    test("loads by rowNumberHint, verifies content id, opens analysis tab with Review panel in front", async () => {
        const game = makeGame({ id: 42 });
        const contentId = await computeGameContentId(game);
        const store = createStore();
        const openGame = vi.fn().mockResolvedValue("tab-99");
        const navigateToBoard = vi.fn();
        const requestReviewerPass = vi.fn();

        const result = await openReviewedGame(
            { sourceId: "database:my.db3", contentId, rowNumberHint: 42 },
            {
                resolveDatabase: async () => ({
                    database: fakeDatabase,
                    databaseTitle: "My Games",
                }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard,
                requestReviewerPass,
            },
        );

        expect(result).toEqual({ status: "opened", tabId: "tab-99" });
        expect(openGame).toHaveBeenCalledOnce();
        expect(store.get(tabFamily("tab-99"))).toBe("report");
        expect(navigateToBoard).toHaveBeenCalledOnce();
        expect(requestReviewerPass).not.toHaveBeenCalled();
    });

    test("finds and opens a moved game by walking the listing, even when the game has no date", async () => {
        const targetGame = makeGame({ id: 77, date: null, time: null });
        const otherGame = makeGame({ id: 10, white: "Other", black: "Player" });
        const contentId = await computeGameContentId(targetGame);
        const store = createStore();
        const openGame = vi.fn().mockResolvedValue("tab-moved");
        const navigateToBoard = vi.fn();

        const result = await openReviewedGame(
            { sourceId: "collection:col-1", contentId, rowNumberHint: 10 },
            {
                resolveDatabase: async () => ({ database: fakeDatabase }),
                // Hint row now holds a different game.
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game: otherGame }),
                getGames: vi
                    .fn()
                    .mockResolvedValueOnce({ data: [otherGame], count: null })
                    .mockResolvedValueOnce({ data: [targetGame], count: null }),
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard,
                requestReviewerPass: vi.fn(),
                listingPageSize: 1,
            },
        );

        expect(result).toEqual({ status: "opened", tabId: "tab-moved" });
        expect(openGame).toHaveBeenCalledWith(expect.objectContaining({ game: targetGame }));
        expect(store.get(tabFamily("tab-moved"))).toBe("report");
        expect(navigateToBoard).toHaveBeenCalledOnce();
    });

    test("returns changed, opens nothing, requests a pass and deletes nothing when game is gone", async () => {
        const otherGame = makeGame({ id: 1, white: "Other" });
        const store = createStore();
        const openGame = vi.fn();
        const navigateToBoard = vi.fn();
        const requestReviewerPass = vi.fn();

        const result = await openReviewedGame(
            { sourceId: "database:my.db3", contentId: "f".repeat(64), rowNumberHint: 5 },
            {
                resolveDatabase: async () => ({ database: fakeDatabase }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "missing" }),
                getGames: vi.fn().mockResolvedValue({ data: [otherGame], count: null }),
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard,
                requestReviewerPass,
                listingPageSize: 10,
            },
        );

        expect(result).toEqual({ status: "changed" });
        expect(openGame).not.toHaveBeenCalled();
        expect(navigateToBoard).not.toHaveBeenCalled();
        expect(requestReviewerPass).toHaveBeenCalledWith("database:my.db3");
    });

    test("returns failed and opens nothing when loading fails for another reason", async () => {
        const store = createStore();
        const openGame = vi.fn();
        const requestReviewerPass = vi.fn();

        const result = await openReviewedGame(
            { sourceId: "database:my.db3", contentId: "e".repeat(64), rowNumberHint: 5 },
            {
                resolveDatabase: async () => ({ database: fakeDatabase }),
                getDbGame: vi.fn().mockRejectedValue(new Error("disk read failed")),
                getGames: vi.fn(),
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                requestReviewerPass,
            },
        );

        expect(result.status).toBe("failed");
        expect(openGame).not.toHaveBeenCalled();
        expect(requestReviewerPass).not.toHaveBeenCalled();
    });

    test("preserves the original error when walkSourceListing fails without claiming changed", async () => {
        const originalError = {
            category: "io",
            message: "Database file could not be read",
        };
        const store = createStore();
        const openGame = vi.fn();
        const requestReviewerPass = vi.fn();

        const result = await openReviewedGame(
            { sourceId: "database:my.db3", contentId: "d".repeat(64), rowNumberHint: 5 },
            {
                resolveDatabase: async () => ({ database: fakeDatabase }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "missing" }),
                getGames: vi.fn().mockRejectedValue(originalError),
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                requestReviewerPass,
                listingPageSize: 2,
            },
        );

        expect(result).toEqual({ status: "failed", error: originalError });
        expect(openGame).not.toHaveBeenCalled();
        expect(requestReviewerPass).not.toHaveBeenCalled();
    });

    test("returns declined without selecting Review tab or navigating when openGame returns null", async () => {
        const game = makeGame({ id: 42 });
        const contentId = await computeGameContentId(game);
        const store = createStore();
        const navigateToBoard = vi.fn();

        const result = await openReviewedGame(
            { sourceId: "database:my.db3", contentId, rowNumberHint: 42 },
            {
                resolveDatabase: async () => ({ database: fakeDatabase }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                openGame: vi.fn().mockResolvedValue(null),
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard,
                requestReviewerPass: vi.fn(),
            },
        );

        expect(result).toEqual({ status: "declined" });
        expect(navigateToBoard).not.toHaveBeenCalled();
    });

    test("returns cancelled when AbortSignal is aborted", async () => {
        const controller = new AbortController();
        controller.abort();
        const store = createStore();

        const result = await openReviewedGame(
            { sourceId: "database:my.db3", contentId: "c".repeat(64), rowNumberHint: 1 },
            {
                resolveDatabase: async () => {
                    throw new DOMException("Aborted", "AbortError");
                },
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                requestReviewerPass: vi.fn(),
                signal: controller.signal,
            },
        );

        expect(result).toEqual({ status: "cancelled" });
    });

    test("handles resolveDatabase returning null (changed + pass) and throwing (failed, no pass)", async () => {
        const store = createStore();
        const requestReviewerPass = vi.fn();

        const missingSource = await openReviewedGame(
            { sourceId: "database:gone.db3", contentId: "b".repeat(64), rowNumberHint: 1 },
            {
                resolveDatabase: async () => null,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                requestReviewerPass,
            },
        );
        expect(missingSource).toEqual({ status: "changed" });
        expect(requestReviewerPass).toHaveBeenCalledWith("database:gone.db3");

        requestReviewerPass.mockClear();
        const loadErr = new Error("sources failed");
        const failedSource = await openReviewedGame(
            { sourceId: "database:my.db3", contentId: "b".repeat(64), rowNumberHint: 1 },
            {
                resolveDatabase: async () => {
                    throw loadErr;
                },
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                requestReviewerPass,
            },
        );
        expect(failedSource).toEqual({ status: "failed", error: loadErr });
        expect(requestReviewerPass).not.toHaveBeenCalled();
    });
});

describe("openReviewedGame with the game already open (plan 13, T3)", () => {
    const myDatabase: DatabaseHandle = { id: { id: "db-1" }, kind: "database" };
    const otherDatabase: DatabaseHandle = { id: { id: "db-2" }, kind: "database" };
    const linkedFile = { id: { id: "file-1" }, kind: "fileWorkspace" as const };

    function databaseTab(value: string, database: DatabaseHandle, gameId: number): Tab {
        return {
            value,
            name: value,
            type: "analysis",
            gameOrigin: { kind: "database", database, gameId },
        } as Tab;
    }

    async function openWith(
        store: ReturnType<typeof createStore>,
        game: NormalizedGame,
        extra: { signal?: AbortSignal } = {},
    ) {
        const openGame = vi.fn().mockResolvedValue("tab-new");
        const navigateToBoard = vi.fn();
        const result = await openReviewedGame(
            {
                sourceId: "database:my.db3",
                contentId: await computeGameContentId(game),
                rowNumberHint: game.id,
            },
            {
                resolveDatabase: async () => ({ database: myDatabase }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard,
                requestReviewerPass: vi.fn(),
                ...extra,
            },
        );
        return { result, openGame, navigateToBoard };
    }

    function storeWith(tabs: Tab[], active: string) {
        const store = createStore();
        store.set(tabsAtom, tabs);
        store.set(activeTabAtom, active);
        return store;
    }

    test("an open tab of the same database game becomes active; nothing opens and its panel stays", async () => {
        const game = makeGame({ id: 42 });
        const store = storeWith(
            [databaseTab("tab-game", myDatabase, 42), databaseTab("tab-other", myDatabase, 7)],
            "tab-other",
        );
        store.set(tabFamily("tab-game"), "analysis");
        const { result, openGame, navigateToBoard } = await openWith(store, game);
        expect(result).toEqual({ status: "opened", tabId: "tab-game" });
        expect(openGame).not.toHaveBeenCalled();
        expect(store.get(activeTabAtom)).toBe("tab-game");
        // The Review panel is not pushed to the front of a tab the player arranged.
        expect(store.get(tabFamily("tab-game"))).toBe("analysis");
        expect(store.get(tabsAtom)).toHaveLength(2);
        expect(navigateToBoard).toHaveBeenCalledOnce();
    });

    test("a game of a linked collection open as its file chapter is found through the linked lookup", async () => {
        const game = makeGame({ id: 42 });
        native.resolveLinkedGame.mockResolvedValue({
            locator: {},
            file: linkedFile,
            name: "Games.pgn",
            ordinal: 3,
            game: { pgn: "", stamp: "s" },
            purpose: "game",
            numGames: 5,
        } as unknown as OpenedLinkedGame);
        const fileTab = {
            value: "tab-file",
            name: "Games",
            type: "analysis",
            gameOrigin: {
                kind: "file",
                gameNumber: 3,
                file: {
                    type: "file",
                    handle: linkedFile,
                    name: "Games.pgn",
                    numGames: 5,
                    metadata: { type: "game", tags: [] },
                    lastModified: 1,
                },
            },
        } as Tab;
        const store = storeWith([fileTab, databaseTab("tab-other", myDatabase, 7)], "tab-other");
        const { result, openGame } = await openWith(store, game);
        expect(native.resolveLinkedGame).toHaveBeenCalledWith(myDatabase, 42, null);
        expect(result).toEqual({ status: "opened", tabId: "tab-file" });
        expect(openGame).not.toHaveBeenCalled();
        expect(store.get(activeTabAtom)).toBe("tab-file");
    });

    test("another game, the same game id in another database and a draft open a new tab", async () => {
        const game = makeGame({ id: 42 });
        const draft = {
            value: "tab-draft",
            name: "Draft",
            type: "analysis",
            gameOrigin: { kind: "databaseDraft", database: myDatabase },
        } as Tab;
        const store = storeWith(
            [
                databaseTab("tab-7", myDatabase, 7),
                databaseTab("tab-elsewhere", otherDatabase, 42),
                draft,
            ],
            "tab-7",
        );
        const { result, openGame } = await openWith(store, game);
        expect(result).toEqual({ status: "opened", tabId: "tab-new" });
        expect(openGame).toHaveBeenCalledOnce();
        expect(store.get(tabFamily("tab-new"))).toBe("report");
    });

    test("a matching tab that is closing is no candidate: a new tab opens", async () => {
        const game = makeGame({ id: 42 });
        const store = storeWith([databaseTab("tab-game", myDatabase, 42)], "tab-game");
        store.set(closingTabsAtom, new Set(["tab-game"]));
        const { result, openGame } = await openWith(store, game);
        expect(result).toEqual({ status: "opened", tabId: "tab-new" });
        expect(openGame).toHaveBeenCalledOnce();
    });

    test("a signal aborted during the lookup answers cancelled; nothing is switched or opened", async () => {
        const game = makeGame({ id: 42 });
        const store = storeWith(
            [databaseTab("tab-game", myDatabase, 42), databaseTab("tab-other", myDatabase, 7)],
            "tab-other",
        );
        const controller = new AbortController();
        native.resolveLinkedGame.mockImplementation(async () => {
            controller.abort();
            return null;
        });
        const { result, openGame, navigateToBoard } = await openWith(store, game, {
            signal: controller.signal,
        });
        expect(result).toEqual({ status: "cancelled" });
        expect(store.get(activeTabAtom)).toBe("tab-other");
        expect(openGame).not.toHaveBeenCalled();
        expect(navigateToBoard).not.toHaveBeenCalled();
    });

    test("the lookup gets the call's signal, and a cancelled lookup answers cancelled", async () => {
        const game = makeGame({ id: 42 });
        const store = storeWith([databaseTab("tab-other", myDatabase, 7)], "tab-other");
        const controller = new AbortController();
        native.resolveLinkedGame.mockRejectedValue(
            new DOMException("The read was cancelled.", "AbortError"),
        );
        const { result, openGame, navigateToBoard } = await openWith(store, game, {
            signal: controller.signal,
        });
        expect(native.resolveLinkedGame).toHaveBeenCalledWith(myDatabase, 42, null, {
            signal: controller.signal,
        });
        // The signal itself was never aborted: the lookup's own cancellation decides.
        expect(result).toEqual({ status: "cancelled" });
        expect(openGame).not.toHaveBeenCalled();
        expect(navigateToBoard).not.toHaveBeenCalled();
    });

    test("a switch the workspace refuses answers declined and goes nowhere", async () => {
        const game = makeGame({ id: 42 });
        const store = storeWith(
            [databaseTab("tab-game", myDatabase, 42), databaseTab("tab-other", myDatabase, 7)],
            "tab-other",
        );
        const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        });
        try {
            const { result, openGame, navigateToBoard } = await openWith(store, game);
            expect(result).toEqual({ status: "declined" });
            expect(openGame).not.toHaveBeenCalled();
            expect(navigateToBoard).not.toHaveBeenCalled();
        } finally {
            refuse.mockRestore();
        }
        expect(store.get(activeTabAtom)).toBe("tab-other");
    });

    test("a linked lookup that fails opens a new tab as before", async () => {
        const game = makeGame({ id: 42 });
        native.resolveLinkedGame.mockRejectedValue(new Error("index unavailable"));
        const store = storeWith([databaseTab("tab-game", myDatabase, 42)], "tab-game");
        const { result, openGame } = await openWith(store, game);
        expect(result).toEqual({ status: "opened", tabId: "tab-new" });
        expect(openGame).toHaveBeenCalledOnce();
    });
});
