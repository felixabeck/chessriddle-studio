import { resolveBoardLayoutKind } from "@/state/boardLayoutKind";
import { boardLayoutFamily } from "@/state/layoutStorage";
import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type {
    CollectionDescriptor,
    DatabaseHandle,
    GameListQuery,
    NormalizedGame,
    OpenedLinkedGame,
} from "@/bindings";
import { resolveSourceDatabase } from "@/utils/coach/gameSources";
import type { DatabaseList, ManagedDatabaseInfo } from "@/utils/db";
import {
    activeTabAtom,
    closingTabsAtom,
    focusLandingFamily,
    tabFamily,
    tabsAtom,
} from "@/state/atoms";
import type { StoredGameIdentity } from "@/utils/coach/gameIdentity";
import { computeAnalysisKeyFromRoot, computeGameContentId } from "@/utils/coach/reviewDocuments";
import type { Tab } from "@/utils/tabs";
import { tabStorage } from "@/state/store/tabStorage";
import { closeTreeStore, createTreeStore, getCachedTreeStore } from "@/state/store/tree";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { defaultTree, getBoardState } from "@/utils/treeReducer";
import {
    openReviewedGame,
    playerNameWithinQueryBounds,
    positionBeforeMove,
    type OpenReviewedGameDeps,
} from "./openReviewedGame";

const native = vi.hoisted(() => ({ resolveLinkedGame: vi.fn(), lexPgn: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: native }));

/** The tokens of `makeGame`'s moves, `1. e4 e5 2. Nf3 Nc6 1-0`. */
const GAME_TOKENS = [
    { type: "San", value: "e4" },
    { type: "San", value: "e5" },
    { type: "San", value: "Nf3" },
    { type: "San", value: "Nc6" },
    { type: "Outcome", value: "1-0" },
];
/** The position after 1. e4 e5, before 2. Nf3. */
const AFTER_E4_E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2";

beforeEach(() => {
    native.resolveLinkedGame.mockReset().mockResolvedValue(null);
    native.lexPgn.mockReset().mockResolvedValue(GAME_TOKENS);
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

    describe("after an edit replaced the content id", () => {
        const annotated = { moves: "1. e4 { a comment } e5 2. Nf3 Nc6 1-0" };
        /** The moves `lexPgn` reads are the same for every game unless `other` marks them. */
        const readMoves = (other: string | null = null) =>
            native.lexPgn.mockImplementation(async (moves: string) =>
                moves === other ? GAME_TOKENS.slice(0, 2) : GAME_TOKENS,
            );
        const players = async (analysisKey: boolean): Promise<StoredGameIdentity> => ({
            kind: "players",
            players: "Felix – Opponent",
            dateKey: "20261120",
            analysisKey: analysisKey
                ? await computeAnalysisKeyFromRoot((await databaseGameToTree(makeGame())).root)
                : null,
        });
        async function open(
            identity: StoredGameIdentity,
            rows: NormalizedGame[],
            hint: NormalizedGame | null = null,
            listed: OpenReviewedGameDeps["getGames"] = async (_database, query) => ({
                data: query.options?.page === 1 ? rows : [],
                count: null,
            }),
            contentId = "f".repeat(64),
        ) {
            const openGame = vi.fn().mockResolvedValue("tab-1");
            const requestReviewerPass = vi.fn();
            const getGames = vi.fn(listed);
            const result = await openReviewedGame(
                {
                    sourceId: "database:my.db3",
                    contentId,
                    rowNumberHint: 5,
                    identity,
                },
                {
                    resolveDatabase: async () => ({ database: fakeDatabase }),
                    getDbGame: vi
                        .fn()
                        .mockResolvedValue(
                            hint ? { kind: "found", game: hint } : { kind: "missing" },
                        ),
                    getGames,
                    openGame,
                    setTabs: vi.fn(),
                    addRecentFile: vi.fn(),
                    store: createStore(),
                    navigateToBoard: vi.fn(),
                    requestReviewerPass,
                    listingPageSize: 10,
                },
            );
            return {
                status: result.status,
                id: openGame.mock.calls[0]?.[0].game.id ?? null,
                walked: getGames.mock.calls.length > 0,
                passes: requestReviewerPass.mock.calls.length,
            };
        }

        test("the same players, date and main line open the game, at its row or a new one", async () => {
            readMoves("other moves");
            const identity = await players(true);
            const edited = makeGame({ id: 5, ...annotated });
            expect(await open(identity, [], edited)).toEqual({
                status: "opened",
                id: 5,
                walked: false,
                passes: 0,
            });
            // The row now holds the day's other game against the same opponent.
            const otherGame = makeGame({ id: 5, moves: "other moves" });
            const moved = makeGame({ id: 8, ...annotated });
            expect(await open(identity, [otherGame, moved], otherGame)).toEqual({
                status: "opened",
                id: 8,
                walked: true,
                passes: 0,
            });
        });

        test("changed moves, another day or other players are another game", async () => {
            readMoves("other moves");
            const identity = await players(true);
            for (const other of [
                { moves: "other moves" },
                { ...annotated, date: "2026.11.21" },
                { ...annotated, white: "Felicitas" },
            ]) {
                const game = makeGame({ id: 5, ...other });
                expect(await open(identity, [game], game)).toMatchObject({ status: "changed" });
            }
        });

        test("a link saved without the main line opens only the one game it can mean", async () => {
            readMoves();
            const identity = await players(false);
            const edited = makeGame({ id: 5, ...annotated });
            expect(await open(identity, [edited], edited)).toMatchObject({
                status: "opened",
                id: 5,
            });
            const second = makeGame({ id: 6, time: "15:00:00" });
            expect(await open(identity, [edited, second], edited)).toEqual({
                status: "ambiguous",
                id: null,
                walked: true,
                passes: 0,
            });
            // The game's own content id still decides between them.
            const third = makeGame({ id: 7, time: "16:00:00" });
            const exact = await open(
                identity,
                [edited, second, third],
                edited,
                undefined,
                await computeGameContentId(third),
            );
            expect(exact).toMatchObject({ status: "opened", id: 7 });
        });

        test("a lesson opens its game by label and position", async () => {
            readMoves("other moves");
            const identity: StoredGameIdentity = {
                kind: "lesson",
                label: "Felix – Opponent, Casual 2026",
                positionFen: AFTER_E4_E5,
            };
            const edited = makeGame({ id: 5, ...annotated });
            expect(await open(identity, [edited])).toMatchObject({ status: "opened", id: 5 });
            // After 2. Nf3 is only in the game with the full moves.
            const afterNf3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
            const short = makeGame({ id: 6, moves: "other moves" });
            expect(
                await open({ ...identity, positionFen: afterNf3 }, [short, edited]),
            ).toMatchObject({ status: "opened", id: 5 });
            expect(await open(identity, [short, edited])).toMatchObject({ status: "ambiguous" });
            // The position alone is no match: another event's game does not count.
            const elsewhere = makeGame({ id: 7, event: "Club championship" });
            expect(await open(identity, [elsewhere])).toMatchObject({ status: "changed" });
            expect(await open(identity, [elsewhere, edited])).toMatchObject({
                status: "opened",
                id: 5,
            });
        });

        test("the only fitting game opens only when the whole source was read", async () => {
            readMoves();
            const identity = await players(false);
            const edited = makeGame({ id: 5, ...annotated });
            const others = Array.from({ length: 9 }, (_, i) =>
                makeGame({ id: 20 + i, white: "Other" }),
            );
            // A listing longer than the walk's bound.
            const endless = async () => ({ data: [edited, ...others], count: null });
            const oneFitInEndless = async (_database: unknown, query: GameListQuery) =>
                query.options?.page === 1
                    ? endless()
                    : { data: [...others, others[0]], count: null };
            expect(await open(identity, [], null, oneFitInEndless)).toMatchObject({
                status: "changed",
            });
            // A row that cannot be read.
            const brokenRow = async (_database: unknown, query: GameListQuery) => {
                if (query.options?.pageSize !== 1) throw new Error("unreadable page");
                if (query.options?.page === 2) throw new Error("unreadable row");
                return { data: query.options?.page === 1 ? [edited] : [], count: null };
            };
            expect(await open(identity, [], null, brokenRow)).toMatchObject({ status: "changed" });
        });

        test("a game whose moves cannot be read leaves only a certain match", async () => {
            readMoves();
            const identity = await players(true);
            const lesson: StoredGameIdentity = {
                kind: "lesson",
                label: "Felix – Opponent, Casual 2026",
                positionFen: AFTER_E4_E5,
            };
            native.lexPgn.mockImplementation(async (moves: string) => {
                if (moves === "broken") throw new Error("unreadable");
                return GAME_TOKENS;
            });
            const broken = makeGame({ id: 5, moves: "broken" });
            const edited = makeGame({ id: 8, ...annotated });
            expect(await open(identity, [broken, edited], broken)).toMatchObject({
                status: "opened",
                id: 8,
            });
            // It may be the game itself, or the second one of a lesson's label.
            expect(await open(identity, [broken], broken)).toMatchObject({ status: "failed" });
            expect(await open(lesson, [broken, edited])).toMatchObject({
                status: "failed",
                id: null,
            });
        });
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

    test("a failure after openGame returns a tab id reports tabOpened", async () => {
        const game = makeGame({ id: 42 });
        const contentId = await computeGameContentId(game);
        const store = createStore();
        const error = new Error("navigate failed");
        const result = await openReviewedGame(
            { sourceId: "database:my.db3", contentId, rowNumberHint: 42 },
            {
                resolveDatabase: async () => ({ database: fakeDatabase }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                openGame: vi.fn().mockResolvedValue("tab-99"),
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn().mockRejectedValue(error),
                requestReviewerPass: vi.fn(),
            },
        );
        expect(result).toEqual({ status: "failed", error, tabOpened: true });
    });
});

describe("openReviewedGame in the background", () => {
    async function openBehind(
        store: ReturnType<typeof createStore>,
        openGame: NonNullable<OpenReviewedGameDeps["openGame"]>,
        database: DatabaseHandle = fakeDatabase,
    ) {
        const game = makeGame({ id: 42 });
        const navigateToBoard = vi.fn();
        const onShown = vi.fn();
        const contentId = await computeGameContentId(game);
        const result = await openReviewedGame(
            { sourceId: "database:my.db3", contentId, rowNumberHint: 42 },
            {
                resolveDatabase: async () => ({ database }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard,
                requestReviewerPass: vi.fn(),
                onShown,
                background: true,
            },
        );
        expect(navigateToBoard).not.toHaveBeenCalled();
        expect(onShown).not.toHaveBeenCalled();
        return result;
    }

    test("puts Review in front of the new tab and leaves the shown board's layout alone", async () => {
        const store = createStore();
        const kind = resolveBoardLayoutKind(store, "tab-behind");
        store.set(boardLayoutFamily(kind), (layout) => ({ ...layout, tabsHidden: true }));
        const openGame = vi.fn().mockResolvedValue("tab-behind");
        expect(await openBehind(store, openGame)).toEqual({
            status: "opened",
            tabId: "tab-behind",
        });
        expect(openGame).toHaveBeenCalledWith(expect.objectContaining({ background: true }));
        expect(store.get(tabFamily("tab-behind"))).toBe("report");
        expect(store.get(boardLayoutFamily(kind)).tabsHidden).toBe(true);
    });

    test("leaves the panel of a tab that was open before as the player set it", async () => {
        const store = createStore();
        const database: DatabaseHandle = { id: { id: "db-1" }, kind: "database" };
        const gameOrigin = { kind: "database", database, gameId: 42 } as const;
        const held = { value: "held", name: "Held", type: "analysis", gameOrigin } as const;
        store.set(tabsAtom, [held]);
        store.set(tabFamily("held"), "info");
        const openGame = vi.fn();
        expect(await openBehind(store, openGame, database)).toEqual({
            status: "opened",
            tabId: "held",
        });
        expect(openGame).not.toHaveBeenCalled();
        expect(store.get(tabFamily("held"))).toBe("info");
    });

    test("tells an open that makes no tab from one that fails", async () => {
        const store = createStore();
        expect(await openBehind(store, vi.fn().mockResolvedValue(null))).toEqual({
            status: "declined",
        });
        const error = new Error("unreadable");
        expect(await openBehind(store, vi.fn().mockRejectedValue(error))).toEqual({
            status: "failed",
            error,
        });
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
        extra: {
            signal?: AbortSignal;
            navigateToBoard?: OpenReviewedGameDeps["navigateToBoard"];
        } = {},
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

    test("a failure after activating an already-open tab reports tabOpened", async () => {
        const game = makeGame({ id: 42 });
        const store = storeWith([databaseTab("tab-game", myDatabase, 42)], "tab-other");
        const error = new Error("navigate failed");
        const { result, openGame } = await openWith(store, game, {
            navigateToBoard: vi.fn().mockRejectedValue(error),
        });
        expect(openGame).not.toHaveBeenCalled();
        expect(result).toEqual({ status: "failed", error, tabOpened: true });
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

describe("landing on the move that left the repertoire (sheet row 58)", () => {
    const myDatabase: DatabaseHandle = { id: { id: "db-1" }, kind: "database" };

    test("positionBeforeMove names the position before the move and who plays it", async () => {
        const game = makeGame();
        expect(await positionBeforeMove(game, 3)).toEqual({
            path: [0, 0],
            boardState: getBoardState(AFTER_E4_E5),
            fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
            side: "white",
        });
        expect(await positionBeforeMove(game, 1)).toMatchObject({ path: [], side: "white" });
        expect(await positionBeforeMove(game, 4)).toMatchObject({
            path: [0, 0, 0],
            side: "black",
        });
        // The mainline has four moves: there is no fifth, and no move before the first.
        expect(await positionBeforeMove(game, 5)).toBeNull();
        expect(await positionBeforeMove(game, 0)).toBeNull();
    });

    async function openAt(
        store: ReturnType<typeof createStore>,
        ply: number,
        signal?: AbortSignal,
    ) {
        const game = makeGame({ id: 42 });
        const openGame = vi.fn().mockResolvedValue("tab-new");
        const result = await openReviewedGame(
            {
                sourceId: "database:my.db3",
                contentId: await computeGameContentId(game),
                rowNumberHint: 42,
                ply,
            },
            {
                resolveDatabase: async () => ({ database: myDatabase }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                requestReviewerPass: vi.fn(),
                ...(signal ? { signal } : {}),
            },
        );
        return { result, openGame };
    }

    test("a new tab lands on the position before the move, with the Review panel in front", async () => {
        const store = createStore();
        const { result } = await openAt(store, 3);
        expect(result).toEqual({ status: "opened", tabId: "tab-new" });
        expect(store.get(focusLandingFamily("tab-new"))).toEqual({
            path: [0, 0],
            boardState: getBoardState(AFTER_E4_E5),
        });
        expect(store.get(tabFamily("tab-new"))).toBe("report");
    });

    test("a tab that already holds the game lands there too", async () => {
        const store = createStore();
        store.set(tabsAtom, [
            {
                value: "tab-game",
                name: "tab-game",
                type: "analysis",
                gameOrigin: { kind: "database", database: myDatabase, gameId: 42 },
            } as Tab,
        ]);
        const { result, openGame } = await openAt(store, 3);
        expect(result).toEqual({ status: "opened", tabId: "tab-game" });
        expect(openGame).not.toHaveBeenCalled();
        expect(store.get(focusLandingFamily("tab-game"))).toEqual({
            path: [0, 0],
            boardState: getBoardState(AFTER_E4_E5),
        });
    });

    test("a move the stored game no longer has opens the game without a landing", async () => {
        const store = createStore();
        const { result } = await openAt(store, 9);
        expect(result).toEqual({ status: "opened", tabId: "tab-new" });
        expect(store.get(focusLandingFamily("tab-new"))).toBeNull();
    });

    test("a game whose moves cannot be read fails instead of opening without its landing", async () => {
        const failure = new Error("lexer refused");
        native.lexPgn.mockRejectedValue(failure);
        const store = createStore();
        const { result, openGame } = await openAt(store, 3);
        expect(result).toEqual({ status: "failed", error: failure });
        expect(openGame).not.toHaveBeenCalled();
    });

    test("a cancel while the moves are read answers cancelled and opens nothing", async () => {
        const controller = new AbortController();
        native.lexPgn.mockImplementation(async () => {
            controller.abort();
            throw new DOMException("aborted", "AbortError");
        });
        const { result, openGame } = await openAt(createStore(), 3, controller.signal);
        expect(result).toEqual({ status: "cancelled" });
        expect(openGame).not.toHaveBeenCalled();
    });

    test("without a move the open lands nowhere, as before", async () => {
        const store = createStore();
        const game = makeGame({ id: 42 });
        await openReviewedGame(
            {
                sourceId: "database:my.db3",
                contentId: await computeGameContentId(game),
                rowNumberHint: 42,
            },
            {
                resolveDatabase: async () => ({ database: myDatabase }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                openGame: vi.fn().mockResolvedValue("tab-new"),
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                requestReviewerPass: vi.fn(),
            },
        );
        expect(store.get(focusLandingFamily("tab-new"))).toBeNull();
        expect(native.lexPgn).not.toHaveBeenCalled();
    });
});

describe("openReviewedGame landingFen and listing walk after a rebuild", () => {
    const rebuiltHandle = { id: { id: "col-new" }, kind: "database" } as DatabaseHandle;
    const oldHandle = { id: { id: "col-old" }, kind: "database" } as DatabaseHandle;

    test("an origin stored before new handles and a rebuilt collection still opens at the lesson FEN", async () => {
        const stored = makeGame({ id: 77, white: "Capablanca" });
        const other = makeGame({ id: 10, white: "Other", black: "Player" });
        const contentId = await computeGameContentId(stored);
        const store = createStore();
        const openGame = vi.fn().mockResolvedValue("tab-lesson");
        const collection = {
            id: "col-1",
            name: "Capablanca",
            status: "ready",
            database: rebuiltHandle,
            account: { provider: "chesscom", account: "capablanca" },
        } as CollectionDescriptor;
        const listing: DatabaseList = {
            databases: [
                {
                    type: "success",
                    filename: "old.db3",
                    title: "Old copy",
                    file: oldHandle,
                } as ManagedDatabaseInfo,
                {
                    type: "success",
                    filename: "capablanca-rebuilt.db3",
                    title: "Capablanca",
                    file: rebuiltHandle,
                    collection,
                } as ManagedDatabaseInfo,
            ],
            folders: [],
            unread: [],
            workspaceFilenames: ["old.db3", "capablanca-rebuilt.db3"],
            root: { id: { id: "root" }, kind: "databaseRoot" } as DatabaseList["root"],
        };
        const getGames = vi.fn(async (database: DatabaseHandle) => {
            if (database !== rebuiltHandle) return { data: [], count: null };
            return { data: [stored], count: null };
        });

        const result = await openReviewedGame(
            {
                sourceId: "collection:col-1",
                contentId,
                rowNumberHint: 10,
                landingFen: AFTER_E4_E5,
                narrowToPlayer: "Capablanca",
            },
            {
                resolveDatabase: (sourceId) =>
                    resolveSourceDatabase(sourceId, {
                        listDatabases: async () => listing,
                    }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game: other }),
                getGames,
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                requestReviewerPass: vi.fn(),
            },
        );

        expect(result).toEqual({ status: "opened", tabId: "tab-lesson" });
        expect(openGame).toHaveBeenCalledWith(expect.objectContaining({ game: stored }));
        expect(getGames).toHaveBeenCalledWith(
            rebuiltHandle,
            expect.objectContaining({ playerName: "Capablanca" }),
            expect.anything(),
        );
        expect(store.get(focusLandingFamily("tab-lesson"))).toEqual({
            path: [0, 0],
            boardState: getBoardState(AFTER_E4_E5),
        });
    });

    test("a position the game repeats lands on the moment its half-move count names", async () => {
        // 1.Nf3 Nf6 2.Ng1 Ng8 3.Nf3: the position after 1.Nf3 again.
        const shuffle = ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3"];
        const game = makeGame({ id: 42 });
        native.lexPgn.mockResolvedValue(shuffle.map((value) => ({ type: "San", value })));
        const contentId = await computeGameContentId(game);
        const store = createStore();
        const AFTER_3_NF3 = "rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 5 3";
        const open = (landingHalfMoves: number) =>
            openReviewedGame(
                {
                    sourceId: "database:my.db3",
                    contentId,
                    rowNumberHint: 42,
                    landingFen: AFTER_3_NF3,
                    landingHalfMoves,
                },
                {
                    resolveDatabase: async () => ({ database: fakeDatabase }),
                    getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                    getGames: vi.fn(),
                    openGame: vi.fn().mockResolvedValue("tab-new"),
                    setTabs: vi.fn(),
                    addRecentFile: vi.fn(),
                    store,
                    navigateToBoard: vi.fn(),
                    requestReviewerPass: vi.fn(),
                },
            );
        // The game's last move, which has no position "before the next move" to land on.
        expect(await open(5)).toEqual({ status: "opened", tabId: "tab-new" });
        expect(store.get(focusLandingFamily("tab-new"))?.path).toEqual([0, 0, 0, 0, 0]);
        expect(await open(1)).toEqual({ status: "opened", tabId: "tab-new" });
        expect(store.get(focusLandingFamily("tab-new"))?.path).toEqual([0]);
        expect(await open(3)).toEqual({ status: "positionMissing" });
    });

    test("a position absent from the game is positionMissing and opens nothing", async () => {
        const game = makeGame({ id: 42 });
        const contentId = await computeGameContentId(game);
        const store = createStore();
        const openGame = vi.fn();
        const navigateToBoard = vi.fn();
        const setTabs = vi.fn();

        const result = await openReviewedGame(
            {
                sourceId: "database:my.db3",
                contentId,
                rowNumberHint: 42,
                landingFen: "8/8/8/8/8/8/8/4K2k w - - 0 1",
            },
            {
                resolveDatabase: async () => ({ database: fakeDatabase }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                openGame,
                setTabs,
                addRecentFile: vi.fn(),
                store,
                navigateToBoard,
                requestReviewerPass: vi.fn(),
            },
        );

        expect(result).toEqual({ status: "positionMissing" });
        expect(openGame).not.toHaveBeenCalled();
        expect(navigateToBoard).not.toHaveBeenCalled();
        expect(setTabs).not.toHaveBeenCalled();
    });

    test("an already-open tab whose current tree lost the position is not activated", async () => {
        const game = makeGame({ id: 42 });
        const contentId = await computeGameContentId(game);
        const myDatabase: DatabaseHandle = { id: { id: "db-1" }, kind: "database" };
        const otherDatabase: DatabaseHandle = { id: { id: "db-2" }, kind: "database" };
        const databaseTab = (value: string, database: DatabaseHandle, gameId: number): Tab =>
            ({
                value,
                name: value,
                type: "analysis",
                gameOrigin: { kind: "database", database, gameId },
            }) as Tab;
        const store = createStore();
        store.set(tabsAtom, [
            databaseTab("tab-edited", myDatabase, 42),
            databaseTab("tab-other", otherDatabase, 1),
        ]);
        store.set(activeTabAtom, "tab-other");
        createTreeStore("tab-edited", defaultTree());
        const openGame = vi.fn().mockResolvedValue("tab-new");
        const navigateToBoard = vi.fn();

        try {
            const result = await openReviewedGame(
                {
                    sourceId: "database:my.db3",
                    contentId,
                    rowNumberHint: 42,
                    landingFen: AFTER_E4_E5,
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
                },
            );
            expect(result).toEqual({ status: "positionMissing" });
            expect(openGame).not.toHaveBeenCalled();
            expect(navigateToBoard).not.toHaveBeenCalled();
            expect(store.get(activeTabAtom)).toBe("tab-other");
        } finally {
            closeTreeStore("tab-edited");
        }
    });

    test("a restored tab whose persisted tree lost the position is not activated", async () => {
        const game = makeGame({ id: 42 });
        const contentId = await computeGameContentId(game);
        const myDatabase: DatabaseHandle = { id: { id: "db-1" }, kind: "database" };
        const otherDatabase: DatabaseHandle = { id: { id: "db-2" }, kind: "database" };
        const databaseTab = (value: string, database: DatabaseHandle, gameId: number): Tab =>
            ({
                value,
                name: value,
                type: "analysis",
                gameOrigin: { kind: "database", database, gameId },
            }) as Tab;
        const store = createStore();
        store.set(tabsAtom, [
            databaseTab("tab-restored", myDatabase, 42),
            databaseTab("tab-other", otherDatabase, 1),
        ]);
        store.set(activeTabAtom, "tab-other");
        tabStorage.seed("tab-restored", defaultTree());
        expect(getCachedTreeStore("tab-restored")).toBeUndefined();
        const openGame = vi.fn().mockResolvedValue("tab-new");
        const navigateToBoard = vi.fn();

        try {
            const result = await openReviewedGame(
                {
                    sourceId: "database:my.db3",
                    contentId,
                    rowNumberHint: 42,
                    landingFen: AFTER_E4_E5,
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
                },
            );
            expect(result).toEqual({ status: "positionMissing" });
            expect(openGame).not.toHaveBeenCalled();
            expect(navigateToBoard).not.toHaveBeenCalled();
            expect(store.get(activeTabAtom)).toBe("tab-other");
        } finally {
            tabStorage.remove("tab-restored");
        }
    });

    test("an already-open tab whose persisted tree is unreadable or missing is opened without a landingFen check", async () => {
        const game = makeGame({ id: 42 });
        const contentId = await computeGameContentId(game);
        const myDatabase: DatabaseHandle = { id: { id: "db-1" }, kind: "database" };
        const otherDatabase: DatabaseHandle = { id: { id: "db-2" }, kind: "database" };
        const databaseTab = (value: string, database: DatabaseHandle, gameId: number): Tab =>
            ({
                value,
                name: value,
                type: "analysis",
                gameOrigin: { kind: "database", database, gameId },
            }) as Tab;

        for (const persist of ["unreadable", "missing"] as const) {
            const store = createStore();
            store.set(tabsAtom, [
                databaseTab("tab-restored", myDatabase, 42),
                databaseTab("tab-other", otherDatabase, 1),
            ]);
            store.set(activeTabAtom, "tab-other");
            if (persist === "unreadable") {
                sessionStorage.setItem("tab-restored", "not-a-tree");
            }
            expect(getCachedTreeStore("tab-restored")).toBeUndefined();
            expect(tabStorage.inspectTree("tab-restored", false).kind).not.toBe("available");
            const openGame = vi.fn().mockResolvedValue("tab-new");
            const navigateToBoard = vi.fn();

            try {
                const result = await openReviewedGame(
                    {
                        sourceId: "database:my.db3",
                        contentId,
                        rowNumberHint: 42,
                        landingFen: AFTER_E4_E5,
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
                    },
                );
                expect(result).toEqual({ status: "opened", tabId: "tab-restored" });
                expect(openGame).not.toHaveBeenCalled();
                expect(navigateToBoard).toHaveBeenCalledOnce();
                expect(store.get(activeTabAtom)).toBe("tab-restored");
            } finally {
                tabStorage.remove("tab-restored");
            }
        }
    });

    test("landingFen found only in a variation of the stored game opens and lands there", async () => {
        native.lexPgn.mockResolvedValue([
            { type: "San", value: "e4" },
            { type: "San", value: "e5" },
            { type: "ParenOpen" },
            { type: "San", value: "c5" },
            { type: "ParenClose" },
            { type: "San", value: "Nf3" },
            { type: "San", value: "Nc6" },
            { type: "Outcome", value: "1-0" },
        ]);
        const afterE4C5 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2";
        const game = makeGame({ id: 42 });
        const contentId = await computeGameContentId(game);
        const store = createStore();
        const openGame = vi.fn().mockResolvedValue("tab-variation");

        const result = await openReviewedGame(
            {
                sourceId: "database:my.db3",
                contentId,
                rowNumberHint: 42,
                landingFen: afterE4C5,
            },
            {
                resolveDatabase: async () => ({ database: fakeDatabase }),
                getDbGame: vi.fn().mockResolvedValue({ kind: "found", game }),
                getGames: vi.fn(),
                openGame,
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store,
                navigateToBoard: vi.fn(),
                requestReviewerPass: vi.fn(),
            },
        );

        expect(result).toEqual({ status: "opened", tabId: "tab-variation" });
        expect(openGame).toHaveBeenCalledOnce();
        expect(store.get(focusLandingFamily("tab-variation"))).toEqual({
            path: [0, 1],
            boardState: getBoardState(afterE4C5),
        });
    });

    test("an already-open tab that still contains the position is opened and landed, with no new tab", async () => {
        const game = makeGame({ id: 42 });
        const contentId = await computeGameContentId(game);
        const myDatabase: DatabaseHandle = { id: { id: "db-1" }, kind: "database" };
        const otherDatabase: DatabaseHandle = { id: { id: "db-2" }, kind: "database" };
        const databaseTab = (value: string, database: DatabaseHandle, gameId: number): Tab =>
            ({
                value,
                name: value,
                type: "analysis",
                gameOrigin: { kind: "database", database, gameId },
            }) as Tab;
        const store = createStore();
        store.set(tabsAtom, [
            databaseTab("tab-game", myDatabase, 42),
            databaseTab("tab-other", otherDatabase, 1),
        ]);
        store.set(activeTabAtom, "tab-other");
        const tree = await databaseGameToTree(game);
        createTreeStore("tab-game", tree);
        const openGame = vi.fn().mockResolvedValue("tab-new");
        const navigateToBoard = vi.fn();

        try {
            const result = await openReviewedGame(
                {
                    sourceId: "database:my.db3",
                    contentId,
                    rowNumberHint: 42,
                    landingFen: AFTER_E4_E5,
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
                },
            );
            expect(result).toEqual({ status: "opened", tabId: "tab-game" });
            expect(openGame).not.toHaveBeenCalled();
            expect(navigateToBoard).toHaveBeenCalledOnce();
            expect(store.get(activeTabAtom)).toBe("tab-game");
            expect(store.get(focusLandingFamily("tab-game"))).toEqual({
                path: [0, 0],
                boardState: getBoardState(AFTER_E4_E5),
            });
        } finally {
            closeTreeStore("tab-game");
        }
    });

    test("a player name outside query bounds walks without a playerName filter", async () => {
        expect(playerNameWithinQueryBounds("Capablanca")).toBe(true);
        expect(playerNameWithinQueryBounds("a ".repeat(17).trim())).toBe(false);
        expect(playerNameWithinQueryBounds("x".repeat(129))).toBe(false);

        const stored = makeGame({ id: 3, white: "Long" });
        const contentId = await computeGameContentId(stored);
        const getGames = vi.fn().mockResolvedValue({ data: [stored], count: null });
        await openReviewedGame(
            {
                sourceId: "database:my.db3",
                contentId,
                rowNumberHint: 0,
                narrowToPlayer: "x".repeat(129),
            },
            {
                resolveDatabase: async () => ({ database: fakeDatabase }),
                getDbGame: vi.fn(),
                getGames,
                openGame: vi.fn().mockResolvedValue("tab-new"),
                setTabs: vi.fn(),
                addRecentFile: vi.fn(),
                store: createStore(),
                navigateToBoard: vi.fn(),
                requestReviewerPass: vi.fn(),
            },
        );
        expect(getGames.mock.calls[0][1]).not.toHaveProperty("playerName");
    });
});
