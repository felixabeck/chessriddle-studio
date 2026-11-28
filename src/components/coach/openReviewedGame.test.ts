import { createStore } from "jotai";
import { describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import { tabFamily } from "@/state/atoms";
import { computeGameContentId } from "@/utils/coach/reviewDocuments";
import { openReviewedGame } from "./openReviewedGame";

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
