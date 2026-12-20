import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SuccessDatabaseInfo } from "@/utils/db";

vi.mock("@/i18n", () => ({
    default: { t: (key: string) => `translated:${key}` },
}));

import { getDefaultStore } from "jotai";
import type { GameSort } from "@/bindings";
import { gameListSortsAtom } from "@/state/atoms";
import { commitPageTabsAtom, PAGE_TABS_STORAGE_KEY, type PageTabsValue } from "@/state/pageTabs";
import {
    databaseTabStore,
    type DatabaseViewStore,
    type DatabaseViewStoreApi,
    gamesRevealStore,
    hasMoreOptionsGamesFilter,
    resetDatabaseTabStoresForTests,
} from "./database";
import { deserializeStorageValue } from "./debouncedStorage";
import { storageErrorCause } from "@/state/storageError";

const persistError = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock("@/state/persistError", () => ({ reportPersistError: persistError.report }));

const TAB = "8b0c8f0e-5f3a-4f0e-9d3e-111111111111";
const HANDLE = { id: { id: "selected" }, kind: "database" } as const;

/** A fresh database tab of the statically imported modules. */
function openTab(): DatabaseViewStoreApi {
    resetDatabaseTabStoresForTests();
    getDefaultStore().set(
        commitPageTabsAtom,
        () => ({ pages: [], databases: [{ id: TAB, database: HANDLE }] }),
        "failOpen",
    );
    return databaseTabStore(TAB)!;
}

let viewStore: DatabaseViewStoreApi;
beforeEach(() => {
    viewStore = openTab();
});

afterEach(() => {
    vi.restoreAllMocks();
    resetDatabaseTabStoresForTests();
    getDefaultStore().set(commitPageTabsAtom, () => ({ pages: [], databases: [] }), "failOpen");
    sessionStorage.clear();
});

const selectedDatabase = {
    type: "success",
    file: { id: { id: "selected" }, kind: "database" },
    title: "Selected database",
    filename: "selected.db3",
    description: "Stored metadata",
    player_count: 1,
    event_count: 2,
    game_count: 3,
    // Legacy persisted metadata supplies identity even while its size is still numeric.
    storage_size: 0,
    indexed: true,
};

/** A reload holding one database tab whose stored view is `view`; its store, freshly imported. */
async function hydrate(view?: unknown): Promise<DatabaseViewStoreApi> {
    sessionStorage.clear();
    // Plain JSON remains a supported stored form.
    sessionStorage.setItem(
        PAGE_TABS_STORAGE_KEY,
        JSON.stringify({
            pages: [],
            databases: [{ id: TAB, database: HANDLE, ...(view === undefined ? {} : { view }) }],
        }),
    );
    vi.resetModules();
    return (await import("./database")).databaseTabStore(TAB)!;
}

/** The stored view of the tab. */
function storedView(): unknown {
    return deserializeStorageValue<PageTabsValue>(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY)!)
        ?.databases[0]?.view;
}

/** A reload of what is stored now. */
async function reload(): Promise<DatabaseViewStoreApi> {
    return hydrate(storedView());
}

function persistedPart(state: DatabaseViewStore) {
    const { activeTab, games, players, tournaments } = state;
    return JSON.parse(JSON.stringify({ activeTab, games, players, tournaments }));
}

describe("database tab view hydration", () => {
    it("round trips the games player sort through the stored view", async () => {
        const store = await hydrate();
        store.getState().setPlayersQuery({
            ...store.getState().players.query,
            options: {
                ...store.getState().players.query.options,
                sort: "games",
                direction: "asc",
            },
        });
        const next = await reload();
        expect(next.getState().players.query.options.sort).toBe("games");
        expect(next.getState().players.query.options.direction).toBe("asc");
    });

    it("never takes database metadata from a stored view: the record's handle is the identity", async () => {
        const store = await hydrate({ database: selectedDatabase, activeTab: "players" });
        expect(store.getState().database).toBeUndefined();
        expect(store.getState().activeTab).toBe("players");
        store.getState().setActiveTab("games");
        expect(storedView()).not.toHaveProperty("database");
    });

    it.each([undefined, null, {}, { database: { file: "old.db3" } }])(
        "preserves live defaults and actions for absent or older state %j",
        async (state) => {
            const store = await hydrate(state);
            expect(store.getState()).toMatchObject({
                activeTab: "games",
                games: { isFilterExpanded: false, query: { options: { page: 1 } } },
                players: { activeTab: "overview" },
                tournaments: { activeTab: "games" },
            });
            expect(store.getState().database).toBeUndefined();
            const actions = Object.entries(store.getInitialState()).filter(
                ([, value]) => typeof value === "function",
            );
            for (const [key, action] of actions) {
                expect(store.getState()[key as keyof DatabaseViewStore]).toBe(action);
            }
        },
    );

    it("preserves result selections and live actions, ignoring stored actions", async () => {
        const initial = viewStore.getInitialState();
        const store = await hydrate({
            activeTab: "players",
            games: { ...initial.games, selectedGameId: 42 },
            players: { ...initial.players, selectedPlayer: 7, selectedPlayerName: "Carlsen" },
            tournaments: { ...initial.tournaments, selectedTournament: 9 },
            setDatabase: null,
            setGamesQuery: "stored action",
        });
        expect(store.getState()).toMatchObject({
            activeTab: "players",
            games: { selectedGameId: 42 },
            players: { selectedPlayer: 7, selectedPlayerName: "Carlsen" },
            tournaments: { selectedTournament: 9 },
        });
        store.getState().setGamesQuery(initial.games.query);
        expect(store.getState().games.selectedGameId).toBeUndefined();
        store.getState().setPlayersQuery({ ...initial.players.query, name: "Other" });
        expect(store.getState().players.selectedPlayer).toBeUndefined();
        expect(store.getState().players.selectedPlayerName).toBeUndefined();
    });

    it("bounds stored free text to 200 characters, by the setters and on hydration", async () => {
        const long = "x".repeat(500);
        const store = await hydrate();
        store.getState().setPlayersQuery({ ...store.getState().players.query, name: long });
        store.getState().setPlayersSelectedPlayer(3, long);
        expect(store.getState().players.query.name).toHaveLength(200);
        expect(store.getState().players.selectedPlayerName).toHaveLength(200);
        const initial = store.getInitialState();
        const tooLong = await hydrate({
            players: { ...initial.players, query: { ...initial.players.query, name: long } },
        });
        expect(tooLong.getState().players).toEqual(initial.players);
    });
});

describe("database tab view durable admission", () => {
    const database: SuccessDatabaseInfo = {
        ...selectedDatabase,
        type: "success",
        file: { id: { id: "selected" }, kind: "database" },
        storage_size: "9007199254740993",
    };
    const mutations: [string, (store: DatabaseViewStoreApi) => boolean][] = [
        ["setDatabase", (store) => store.getState().setDatabase({ ...database, title: "Next" })],
        ["setActiveTab", (store) => store.getState().setActiveTab("players")],
        [
            "setGamesQuery",
            (store) =>
                store.getState().setGamesQuery({ ...store.getState().games.query, player1: 7 }),
        ],
        ["setGamesRecordsPerPage", (store) => store.getState().setGamesRecordsPerPage("all")],
        ["setGamesSelectedGameId", (store) => store.getState().setGamesSelectedGameId(43)],
        ["toggleGamesOpenedSettings", (store) => store.getState().toggleGamesOpenedSettings()],
        [
            "setPlayersQuery",
            (store) =>
                store
                    .getState()
                    .setPlayersQuery({ ...store.getState().players.query, name: "Next" }),
        ],
        ["setPlayersRecordsPerPage", (store) => store.getState().setPlayersRecordsPerPage("all")],
        ["setPlayersSelectedPlayer", (store) => store.getState().setPlayersSelectedPlayer(8)],
        ["setPlayersActiveTab", (store) => store.getState().setPlayersActiveTab("ratings")],
        [
            "setTournamentsQuery",
            (store) =>
                store
                    .getState()
                    .setTournamentsQuery({ ...store.getState().tournaments.query, name: "Next" }),
        ],
        [
            "setTournamentsRecordsPerPage",
            (store) => store.getState().setTournamentsRecordsPerPage("all"),
        ],
        [
            "setTournamentsSelectedTournament",
            (store) => store.getState().setTournamentsSelectedTournament(10),
        ],
        [
            "setTournamentsActiveTab",
            (store) => store.getState().setTournamentsActiveTab("leaderboard"),
        ],
        ["setState partial", (store) => store.setState({ activeTab: "players" })],
        [
            "setState function",
            (store) =>
                store.setState((state) => ({ games: { ...state.games, selectedGameId: 43 } })),
        ],
        [
            "setState replace",
            (store) => store.setState({ ...store.getState(), activeTab: "players" }, true),
        ],
        [
            "setState function replace",
            (store) => store.setState((state) => ({ ...state, activeTab: "players" }), true),
        ],
    ];

    it.each(mutations)(
        "refuses %s before publishing, then admits the same retry and reloads",
        async (_name, mutate) => {
            persistError.report.mockClear();
            const initial = viewStore.getInitialState();
            const previous = {
                activeTab: initial.activeTab,
                games: { ...initial.games, selectedGameId: 42 },
                players: { ...initial.players, selectedPlayer: 7 },
                tournaments: { ...initial.tournaments, selectedTournament: 9 },
            };
            const store = await hydrate(previous);
            store.getState().hydrateDatabase(database);
            const before = store.getState();
            const seeded = sessionStorage.getItem(PAGE_TABS_STORAGE_KEY);
            const treeKey = "11111111-1111-4111-8111-111111111111";
            const treeBytes = "unrelated tab-tree bytes";
            sessionStorage.setItem(treeKey, treeBytes);
            const subscriber = vi.fn();
            const unsubscribe = store.subscribe(subscriber);
            const cause = new DOMException("quota", "QuotaExceededError");
            const nativeSetItem = Storage.prototype.setItem;
            const refused = vi.fn(() => {
                expect(store.getState()).toBe(before);
                expect(subscriber).not.toHaveBeenCalled();
                expect(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY)).toBe(seeded);
                throw cause;
            });
            const setItem = vi
                .spyOn(Storage.prototype, "setItem")
                .mockImplementation(function (this: Storage, key, value) {
                    if (this === sessionStorage && key === PAGE_TABS_STORAGE_KEY) return refused();
                    return nativeSetItem.call(this, key, value);
                });
            try {
                expect(mutate(store)).toBe(false);
                expect(refused).toHaveBeenCalledOnce();
                expect(store.getState()).toBe(before);
                expect(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY)).toBe(seeded);
                expect(sessionStorage.getItem(treeKey)).toBe(treeBytes);
                expect(subscriber).not.toHaveBeenCalled();
                expect(persistError.report).toHaveBeenCalledExactlyOnceWith(
                    expect.objectContaining({ message: storageErrorCause(cause), cause }),
                );

                vi.resetModules();
                const refusedReload = (await import("./database")).databaseTabStore(TAB)!;
                expect(persistedPart(refusedReload.getState())).toEqual(persistedPart(before));
                expect(refused).toHaveBeenCalledOnce();
                expect(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY)).toBe(seeded);
            } finally {
                setItem.mockRestore();
                unsubscribe();
            }

            const published = vi.fn((state: DatabaseViewStore) => {
                expect(storedView()).toEqual(persistedPart(state));
            });
            const stop = store.subscribe(published);
            try {
                expect(mutate(store)).toBe(true);
                expect(published).toHaveBeenCalledOnce();
            } finally {
                stop();
            }
            const stored = sessionStorage.getItem(PAGE_TABS_STORAGE_KEY)!;
            const expected = persistedPart(store.getState());
            expect(storedView()).toEqual(expected);
            // Stored compressed, never as plain JSON.
            expect(() => JSON.parse(stored)).toThrow(SyntaxError);
            expect(sessionStorage.getItem(treeKey)).toBe(treeBytes);
            expect(persistError.report).toHaveBeenCalledOnce();

            vi.resetModules();
            const reloaded = (await import("./database")).databaseTabStore(TAB)!;
            expect(persistedPart(reloaded.getState())).toEqual(expected);
            expect(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY)).toBe(stored);
            expect(sessionStorage.getItem(treeKey)).toBe(treeBytes);
        },
    );

    it("preserves replacement and identity semantics of public setState", async () => {
        const store = await hydrate();
        const before = store.getState();
        const subscriber = vi.fn();
        const unsubscribe = store.subscribe(subscriber);
        expect(store.setState((state) => state)).toBe(true);
        expect(store.getState()).toBe(before);
        expect(subscriber).not.toHaveBeenCalled();
        const replacement = { ...before, activeTab: "players" as const };
        expect(store.setState(replacement, true)).toBe(true);
        expect(store.getState()).toBe(replacement);
        unsubscribe();
    });

    it("does not report a subscriber throw after a successful write as a refusal", async () => {
        persistError.report.mockClear();
        const store = await hydrate();
        const failure = new Error("subscriber failed");
        const unsubscribe = store.subscribe(() => {
            throw failure;
        });
        try {
            expect(() => store.getState().setActiveTab("players")).toThrow(failure);
            expect(store.getState().activeTab).toBe("players");
            expect(storedView()).toMatchObject({ activeTab: "players" });
            expect(persistError.report).not.toHaveBeenCalled();
        } finally {
            unsubscribe();
        }
    });
});

const defaults = openTab().getInitialState();
const validGames = {
    isFilterExpanded: true,
    listMode: "paged" as const,
    selectedGameId: 42,
    query: {
        ...defaults.games.query,
        player1: 7,
        player2: null,
        playerName: "Carlsen",
        tournamentId: -2,
        range1: [-100, 3500],
        range2: [2500, 1000],
        sides: "Any",
        outcome: "*",
        startDate: "2020.01.01",
        endDate: null,
        options: {
            skipCount: true,
            page: 2_147_483_647,
            pageSize: 1000,
            sort: "blackElo",
            direction: "asc",
        },
    },
};
const validPlayers = {
    activeTab: "ratings",
    listMode: "paged" as const,
    selectedPlayer: -7,
    query: {
        name: "Carlsen",
        range: [3500, -100],
        options: { skipCount: false, page: null, pageSize: null, sort: "elo", direction: "asc" },
    },
};
const validTournaments = {
    activeTab: "leaderboard",
    listMode: "paged" as const,
    selectedTournament: 9,
    query: { name: null, options: { skipCount: true, sort: "name", direction: "asc" } },
};

describe("database tab view panel hydration", () => {
    it("keeps the pattern filters of a stored games view", async () => {
        const customPattern = {
            whitePawns: { required: ["d4"], forbidden: ["c2", "e2"] },
            blackPawns: { required: [], forbidden: [] },
            white: {},
            black: { rooks: { min: 1, max: 1 } },
            bishops: null,
            pawnsOnBothWings: false,
            minPlies: 10,
        };
        const query = {
            ...validGames.query,
            patterns: ["whiteIqp", "checkmate"],
            customPattern,
            ecoFrom: "B20",
            ecoTo: "C99",
        };
        const store = await hydrate({ games: { ...validGames, query } });
        expect(store.getState().games).toEqual({ ...validGames, query });
    });

    it("degrades each invalid pattern field alone and keeps the rest of the view", async () => {
        const store = await hydrate({
            games: {
                ...validGames,
                query: {
                    ...validGames.query,
                    // A preset an update removed is dropped; the known one stays.
                    patterns: ["noSuchPreset", "checkmate"],
                    customPattern: { minPlies: 0 },
                    ecoFrom: "B2",
                    ecoTo: "C99",
                },
            },
        });
        const games = store.getState().games;
        expect(games.query.patterns).toEqual(["checkmate"]);
        expect(games.query.customPattern).toBeUndefined();
        expect(games.query.ecoFrom).toBeUndefined();
        expect(games.query.ecoTo).toBe("C99");
        expect(games.query.playerName).toBe(validGames.query.playerName);
        expect(games.query.options).toEqual(validGames.query.options);
    });

    it("keeps the comment and annotator filters, and clears only one that does not fit", async () => {
        const query = { ...validGames.query, comment: "minority attack", annotator: "Nunn" };
        const kept = await hydrate({ games: { ...validGames, query } });
        expect(kept.getState().games).toEqual({ ...validGames, query });
        for (const field of ["comment", "annotator"] as const) {
            for (const stored of ["x".repeat(201), 7]) {
                const degraded = await hydrate({
                    games: { ...validGames, query: { ...query, [field]: stored } },
                });
                expect(degraded.getState().games).toEqual({
                    ...validGames,
                    query: { ...query, [field]: undefined },
                });
            }
        }
    });

    it("deduplicates stored presets and drops an ECO range that ends before it starts", async () => {
        const store = await hydrate({
            games: {
                ...validGames,
                query: {
                    ...validGames.query,
                    patterns: Array.from({ length: 40 }, () => "whiteIqp"),
                    ecoFrom: "C50",
                    ecoTo: "B20",
                },
            },
        });
        const games = store.getState().games;
        expect(games.query.patterns).toEqual(["whiteIqp"]);
        expect(games.query.ecoFrom).toBeUndefined();
        expect(games.query.ecoTo).toBeUndefined();
        expect(games.query.playerName).toBe(validGames.query.playerName);
    });

    it("keeps a valid ECO bound when its partner is corrupt", async () => {
        const store = await hydrate({
            games: {
                ...validGames,
                query: { ...validGames.query, ecoFrom: "invalid", ecoTo: "C50" },
            },
        });
        expect(store.getState().games.query.ecoFrom).toBeUndefined();
        expect(store.getState().games.query.ecoTo).toBe("C50");
    });

    it("migrates legacy game query filters and the plies sort", async () => {
        const { playerName, tournamentId, startDate, endDate, ...query } = validGames.query;
        const store = await hydrate({
            games: {
                ...validGames,
                query: {
                    ...query,
                    player_name: playerName,
                    tournament_id: tournamentId,
                    start_date: startDate,
                    end_date: endDate,
                    wanted_result: "0-1",
                    exclude_fast_events: true,
                    position: { fen: "legacy", type_: "partial" },
                    options: { ...query.options, sort: "ply_count" },
                },
            },
        });
        expect(store.getState().games).toEqual({
            ...validGames,
            query: { ...validGames.query, options: { ...query.options, sort: "plyCount" } },
        });
    });

    it("prefers current game query keys over legacy keys, including null", async () => {
        const store = await hydrate({
            games: {
                ...validGames,
                query: {
                    ...validGames.query,
                    player_name: "Legacy player",
                    tournament_id: 123,
                    start_date: "1990.01.01",
                    end_date: "1999.12.31",
                    wanted_result: "1-0",
                    exclude_fast_events: false,
                },
            },
        });
        expect(store.getState().games).toEqual(validGames);
    });

    it("round trips current game query keys and the plies sort", async () => {
        const games = {
            ...validGames,
            query: {
                ...validGames.query,
                options: { ...validGames.query.options, sort: "plyCount" },
            },
        };
        const store = await hydrate({ games });
        expect(store.getState().games).toEqual(games);
        store.getState().toggleGamesOpenedSettings();
        store.getState().toggleGamesOpenedSettings();
        const next = await reload();
        expect(next.getState().games).toEqual(games);
    });

    it("drops a legacy game row index while preserving the rest of the games state", async () => {
        const games = { ...validGames, selectedGameId: undefined };
        const store = await hydrate({ games: { ...games, selectedGame: 0 } });
        expect(store.getState().games).toEqual(games);
        expect(store.getState().games).not.toHaveProperty("selectedGame");
    });

    it.each([-2_147_483_648, -1, 0, 2_147_483_647])(
        "preserves the signed game record ID %s",
        async (selectedGameId) => {
            const games = { ...validGames, selectedGameId };
            const store = await hydrate({ games });
            expect(store.getState().games).toEqual(games);
        },
    );

    it.each([
        "id",
        "date",
        "whiteElo",
        "blackElo",
        "plyCount",
        "white",
        "black",
        "result",
        "event",
        "site",
        "round",
        "timeControl",
    ])("preserves the supported game sort %s", async (sort) => {
        const games = {
            ...validGames,
            selectedGameId: 0,
            query: {
                ...validGames.query,
                options: { ...validGames.query.options, page: 1, pageSize: 1, sort },
            },
        };
        const store = await hydrate({ games });
        expect(store.getState().games).toEqual(games);
    });

    it.each(["name", "elo", "games"])("preserves the supported player sort %s", async (sort) => {
        const players = {
            ...validPlayers,
            activeTab: "openings",
            query: { ...validPlayers.query, options: { ...validPlayers.query.options, sort } },
        };
        const store = await hydrate({ players });
        expect(store.getState().players).toEqual(players);
    });

    it("falls back from the retired player ID sort to the default, most games first", async () => {
        const store = await hydrate({
            games: validGames,
            players: {
                ...validPlayers,
                query: {
                    ...validPlayers.query,
                    options: { ...validPlayers.query.options, sort: "id" },
                },
            },
            tournaments: validTournaments,
        });
        expect(store.getState().players).toEqual(store.getInitialState().players);
        expect(store.getState().players.query.options).toMatchObject({
            sort: "games",
            direction: "desc",
        });
        expect(store.getState().games).toEqual(validGames);
        expect(store.getState().tournaments).toEqual(validTournaments);
    });

    it.each(["name", "date", "players", "games", "avgElo"])(
        "preserves the supported tournament sort %s",
        async (sort) => {
            const tournaments = {
                ...validTournaments,
                query: {
                    ...validTournaments.query,
                    options: { ...validTournaments.query.options, sort },
                },
            };
            const store = await hydrate({ tournaments });
            expect(store.getState().tournaments).toEqual(tournaments);
        },
    );

    it("falls back from the retired ID sort to date descending independently", async () => {
        const store = await hydrate({
            games: validGames,
            players: validPlayers,
            tournaments: {
                ...validTournaments,
                query: {
                    ...validTournaments.query,
                    options: { ...validTournaments.query.options, sort: "id" },
                },
            },
        });
        expect(store.getState().tournaments).toEqual(store.getInitialState().tournaments);
        expect(store.getState().tournaments.query.options).toMatchObject({
            sort: "date",
            direction: "desc",
        });
        expect(store.getState().games).toEqual(validGames);
        expect(store.getState().players).toEqual(validPlayers);
    });

    it.each(["BlackWhite", "WhiteBlack", "Any"])(
        "preserves the supported side %s",
        async (sides) => {
            const games = {
                ...validGames,
                query: {
                    ...validGames.query,
                    sides,
                    player1: -2_147_483_648,
                    player2: 2_147_483_647,
                },
            };
            const store = await hydrate({ games });
            expect(store.getState().games).toEqual(games);
        },
    );

    it("discards obsolete search filters without losing valid list filters", async () => {
        const store = await hydrate({
            games: {
                ...validGames,
                query: {
                    ...validGames.query,
                    position: "obsolete",
                    wantedResult: [],
                    excludeFastEvents: "obsolete",
                    includeUnknownResults: true,
                    sampleOrder: "date",
                    wanted_result: "draw",
                    exclude_fast_events: true,
                },
            },
        });
        expect(store.getState().games).toEqual(validGames);
    });

    it("preserves supported filters, nulls, selections, backend bounds and the ratings tab", async () => {
        const store = await hydrate({
            activeTab: "tournaments",
            games: validGames,
            players: validPlayers,
            tournaments: validTournaments,
        });
        expect(store.getState()).toMatchObject({
            activeTab: "tournaments",
            games: validGames,
            players: validPlayers,
            tournaments: validTournaments,
        });
        const actions = Object.entries(store.getInitialState()).filter(
            ([, value]) => typeof value === "function",
        );
        for (const [key, action] of actions)
            expect(store.getState()[key as keyof DatabaseViewStore]).toBe(action);
    });

    it.each([
        undefined,
        null,
        {},
        { isFilterExpanded: true },
        { ...validGames, query: null },
        { ...validGames, query: 7 },
        { ...validGames, query: "query" },
        { ...validGames, query: [] },
    ])("resets incomplete games %j independently", async (games) => {
        const store = await hydrate({
            games,
            players: validPlayers,
            tournaments: validTournaments,
        });
        expect(store.getState().games).toEqual(store.getInitialState().games);
        expect(store.getState().players).toEqual(validPlayers);
        expect(store.getState().tournaments).toEqual(validTournaments);
    });

    it.each([
        { options: undefined },
        { options: null },
        { options: {} },
        { options: "options" },
        { options: [] },
        { options: { ...validGames.query.options, skipCount: "false" } },
        { options: { ...validGames.query.options, sort: "name" } },
        { options: { ...validGames.query.options, direction: "ascending" } },
        { options: { ...validGames.query.options, page: 0 } },
        { options: { ...validGames.query.options, page: 2_147_483_648 } },
        { options: { ...validGames.query.options, pageSize: 0 } },
        { options: { ...validGames.query.options, pageSize: 1001 } },
        { options: { ...validGames.query.options, pageSize: 1.5 } },
        { player1: "7" },
        { player2: 1.5 },
        { playerName: 7 },
        { tournamentId: -2_147_483_649 },
        { range1: [1000] },
        { range2: [0, 3000, 3500] },
        { range1: [0, "3000"] },
        { range1: [0, 2_147_483_648] },
        { sides: undefined },
        { sides: null },
        { sides: "Both" },
        { outcome: {} },
        { startDate: 2020 },
        { endDate: false },
    ])("rejects malformed game query fields %j", async (fields) => {
        const store = await hydrate({
            games: { ...validGames, query: { ...validGames.query, ...fields } },
            players: validPlayers,
        });
        expect(store.getState().games).toEqual(store.getInitialState().games);
        expect(store.getState().players).toEqual(validPlayers);
    });

    it.each([{ isFilterExpanded: "true" }, { selectedGameId: "42" }, { selectedGameId: 0.5 }])(
        "rejects malformed games panel fields %j",
        async (fields) => {
            const store = await hydrate({ games: { ...validGames, ...fields } });
            expect(store.getState().games).toEqual(store.getInitialState().games);
        },
    );

    it.each([
        undefined,
        null,
        {},
        { ...validPlayers, activeTab: "games" },
        { ...validPlayers, selectedPlayer: "7" },
        { ...validPlayers, query: null },
        { ...validPlayers, query: {} },
        { ...validPlayers, query: { ...validPlayers.query, name: 7 } },
        { ...validPlayers, query: { ...validPlayers.query, range: [0, 1.5] } },
        { ...validPlayers, query: { ...validPlayers.query, options: null } },
        {
            ...validPlayers,
            query: {
                ...validPlayers.query,
                options: { ...validPlayers.query.options, sort: "date" },
            },
        },
        {
            ...validPlayers,
            query: {
                ...validPlayers.query,
                options: { ...validPlayers.query.options, direction: 7 },
            },
        },
        {
            ...validPlayers,
            query: {
                ...validPlayers.query,
                options: { ...validPlayers.query.options, pageSize: -1 },
            },
        },
    ])("resets malformed players %j independently", async (players) => {
        const store = await hydrate({ games: validGames, players, tournaments: validTournaments });
        expect(store.getState().players).toEqual(store.getInitialState().players);
        expect(store.getState().games).toEqual(validGames);
        expect(store.getState().tournaments).toEqual(validTournaments);
    });

    it.each([
        undefined,
        null,
        {},
        { ...validTournaments, activeTab: "overview" },
        { ...validTournaments, selectedTournament: 0.5 },
        { ...validTournaments, query: 7 },
        { ...validTournaments, query: null },
        { ...validTournaments, query: {} },
        { ...validTournaments, query: { ...validTournaments.query, name: {} } },
        { ...validTournaments, query: { ...validTournaments.query, options: {} } },
        {
            ...validTournaments,
            query: {
                ...validTournaments.query,
                options: { ...validTournaments.query.options, sort: "elo" },
            },
        },
        {
            ...validTournaments,
            query: {
                ...validTournaments.query,
                options: { ...validTournaments.query.options, skipCount: 1 },
            },
        },
        {
            ...validTournaments,
            query: {
                ...validTournaments.query,
                options: { ...validTournaments.query.options, page: -1 },
            },
        },
    ])("resets malformed tournaments %j independently", async (tournaments) => {
        const store = await hydrate({ games: validGames, players: validPlayers, tournaments });
        expect(store.getState().tournaments).toEqual(store.getInitialState().tournaments);
        expect(store.getState().games).toEqual(validGames);
        expect(store.getState().players).toEqual(validPlayers);
    });

    it.each([undefined, null, "overview", "", 7, {}, []])(
        "resets invalid activeTab %j independently",
        async (activeTab) => {
            const store = await hydrate({
                activeTab,
                games: validGames,
                players: validPlayers,
                tournaments: validTournaments,
            });
            expect(store.getState().activeTab).toBe("games");
            expect(store.getState().games).toEqual(validGames);
            expect(store.getState().players).toEqual(validPlayers);
            expect(store.getState().tournaments).toEqual(validTournaments);
        },
    );

    it("preserves nullable filters the UI handles and normalizes absent row selections", async () => {
        const store = await hydrate({
            games: {
                ...validGames,
                selectedGameId: null,
                query: {
                    ...validGames.query,
                    player1: null,
                    range1: null,
                    range2: null,
                    outcome: null,
                    startDate: null,
                    playerName: null,
                },
            },
            players: {
                ...validPlayers,
                selectedPlayer: null,
                query: { ...validPlayers.query, name: null, range: null },
            },
            tournaments: { ...validTournaments, selectedTournament: null },
        });
        expect(store.getState().games.query).toMatchObject({
            player1: null,
            range1: null,
            range2: null,
            outcome: null,
            startDate: null,
            playerName: null,
        });
        expect(store.getState().players.query).toMatchObject({ name: null, range: null });
        expect(store.getState().games.selectedGameId).toBeUndefined();
        expect(store.getState().players.selectedPlayer).toBeUndefined();
        expect(store.getState().tournaments.selectedTournament).toBeUndefined();
    });
});

describe("database result-set state", () => {
    it("shows one tournament's games with every other filter cleared in one admission", () => {
        const store = viewStore;
        store.getState().setActiveTab("tournaments");
        const options = store.getState().games.query.options!;
        store.getState().setGamesQuery({
            ...store.getState().games.query,
            player1: 7,
            outcome: "1-0",
            startDate: "2020.01.01",
            range1: [1800, 2200],
            options: { ...options, sort: "date", direction: "desc", pageSize: 50, page: 4 },
        });
        store.getState().setGamesSelectedGameId(42);
        const setItem = vi.spyOn(Storage.prototype, "setItem");

        expect(store.getState().showTournamentGames(9)).toBe(true);

        expect(setItem).toHaveBeenCalledTimes(1);
        const state = store.getState();
        expect(state.activeTab).toBe("games");
        expect(state.games.isFilterExpanded).toBe(true);
        expect(state.games.selectedGameId).toBeUndefined();
        expect(state.games.query).toMatchObject({
            tournamentId: 9,
            player1: undefined,
            outcome: undefined,
            sides: "WhiteBlack",
            options: { sort: "date", direction: "desc", pageSize: 50, page: 1 },
        });
        expect(state.games.query.startDate).toBeUndefined();
        expect(state.games.query.range1).toEqual([0, 3000]);
        expect(hasMoreOptionsGamesFilter(state.games.query)).toBe(true);
    });

    it("leaves every state unchanged when the tournament switch cannot be saved", () => {
        const store = viewStore;
        const before = store.getState();
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new DOMException("full", "QuotaExceededError");
        });
        expect(store.getState().showTournamentGames(9)).toBe(false);
        expect(store.getState()).toBe(before);
    });

    it.each([
        [{}, false],
        [{ range1: [0, 3000] as [number, number], range2: null }, false],
        [{ player1: 4, sides: "Any" as const }, false],
        [{ tournamentId: 0 }, true],
        [{ range1: [1200, 3000] as [number, number] }, true],
        [{ startDate: "2020.01.01" }, true],
        [{ range2: [1000, 3000] as [number, number] }, true],
        [{ outcome: "1/2-1/2" }, true],
        [{ endDate: "2024.12.31" }, true],
        [{ ecoFrom: "B20" }, true],
        [{ ecoTo: "C99" }, true],
        [{ comment: "minority attack" }, true],
        [{ annotator: "Nunn" }, true],
        // Pattern filters show as chips, not behind More options.
        [{ patterns: ["whiteIqp" as const] }, false],
    ])("hidden-filter detection for %o is %s", (query, expected) => {
        expect(hasMoreOptionsGamesFilter({ ...query })).toBe(expected);
    });

    it("cuts a comment or annotator filter to what the stored view and the native list take", () => {
        viewStore.getState().setGamesQuery({
            ...viewStore.getState().games.query,
            comment: "x".repeat(300),
            annotator: "y".repeat(300),
        });
        const { comment, annotator } = viewStore.getState().games.query;
        expect(comment).toBe("x".repeat(200));
        expect(annotator).toBe("y".repeat(200));
    });

    it("clears a games selection when the query is replaced", () => {
        viewStore.getState().setGamesSelectedGameId(42);
        viewStore.getState().setGamesQuery({
            ...viewStore.getState().games.query,
            player1: 7,
        });
        expect(viewStore.getState().games.selectedGameId).toBeUndefined();
    });

    it("resets the games page when a player filter changes", () => {
        const store = viewStore;
        const options = store.getState().games.query.options!;
        store.getState().setGamesQuery({
            ...store.getState().games.query,
            options: { ...options, page: 40 },
        });
        expect(store.getState().games.query.options?.page).toBe(40);
        store.getState().setGamesQuery({
            ...store.getState().games.query,
            player1: 7,
        });
        expect(store.getState().games.query.options?.page).toBe(1);
        expect(store.getState().games.query.player1).toBe(7);
    });

    it("resets the games page when the page size changes", () => {
        const store = viewStore;
        const options = store.getState().games.query.options!;
        store.getState().setGamesQuery({
            ...store.getState().games.query,
            options: { ...options, page: 40 },
        });
        store.getState().setGamesQuery({
            ...store.getState().games.query,
            options: { ...store.getState().games.query.options!, pageSize: 50 },
        });
        expect(store.getState().games.query.options?.page).toBe(1);
        expect(store.getState().games.query.options?.pageSize).toBe(50);
    });

    it("keeps the requested games page when only the page changes", () => {
        const store = viewStore;
        const options = store.getState().games.query.options!;
        store.getState().setGamesQuery({
            ...store.getState().games.query,
            options: { ...options, page: 40 },
        });
        expect(store.getState().games.query.options?.page).toBe(40);
        store.getState().setGamesQuery({
            ...store.getState().games.query,
            options: { ...store.getState().games.query.options!, page: 3 },
        });
        expect(store.getState().games.query.options?.page).toBe(3);
    });

    it("resets the players page when a name filter changes", () => {
        const store = viewStore;
        const options = store.getState().players.query.options;
        store.getState().setPlayersQuery({
            ...store.getState().players.query,
            options: { ...options, page: 40 },
        });
        expect(store.getState().players.query.options.page).toBe(40);
        store.getState().setPlayersQuery({
            ...store.getState().players.query,
            name: "Carlsen",
        });
        expect(store.getState().players.query.options.page).toBe(1);
        expect(store.getState().players.query.name).toBe("Carlsen");
    });

    it("resets the players page when the page size changes", () => {
        const store = viewStore;
        const options = store.getState().players.query.options;
        store.getState().setPlayersQuery({
            ...store.getState().players.query,
            options: { ...options, page: 40 },
        });
        store.getState().setPlayersQuery({
            ...store.getState().players.query,
            options: { ...store.getState().players.query.options, pageSize: 50 },
        });
        expect(store.getState().players.query.options.page).toBe(1);
        expect(store.getState().players.query.options.pageSize).toBe(50);
    });

    it("keeps the requested players page when only the page changes", () => {
        const store = viewStore;
        const options = store.getState().players.query.options;
        store.getState().setPlayersQuery({
            ...store.getState().players.query,
            options: { ...options, page: 40 },
        });
        expect(store.getState().players.query.options.page).toBe(40);
        store.getState().setPlayersQuery({
            ...store.getState().players.query,
            options: { ...store.getState().players.query.options, page: 3 },
        });
        expect(store.getState().players.query.options.page).toBe(3);
    });

    it("resets the tournaments page when a name filter changes", () => {
        const store = viewStore;
        const options = store.getState().tournaments.query.options;
        store.getState().setTournamentsQuery({
            ...store.getState().tournaments.query,
            options: { ...options, page: 40 },
        });
        expect(store.getState().tournaments.query.options.page).toBe(40);
        store.getState().setTournamentsQuery({
            ...store.getState().tournaments.query,
            name: "Candidates",
        });
        expect(store.getState().tournaments.query.options.page).toBe(1);
        expect(store.getState().tournaments.query.name).toBe("Candidates");
    });

    it("resets the tournaments page when the page size changes", () => {
        const store = viewStore;
        const options = store.getState().tournaments.query.options;
        store.getState().setTournamentsQuery({
            ...store.getState().tournaments.query,
            options: { ...options, page: 40 },
        });
        store.getState().setTournamentsQuery({
            ...store.getState().tournaments.query,
            options: { ...store.getState().tournaments.query.options, pageSize: 50 },
        });
        expect(store.getState().tournaments.query.options.page).toBe(1);
        expect(store.getState().tournaments.query.options.pageSize).toBe(50);
    });

    it("keeps the requested tournaments page when only the page changes", () => {
        const store = viewStore;
        const options = store.getState().tournaments.query.options;
        store.getState().setTournamentsQuery({
            ...store.getState().tournaments.query,
            options: { ...options, page: 40 },
        });
        expect(store.getState().tournaments.query.options.page).toBe(40);
        store.getState().setTournamentsQuery({
            ...store.getState().tournaments.query,
            options: { ...store.getState().tournaments.query.options, page: 3 },
        });
        expect(store.getState().tournaments.query.options.page).toBe(3);
    });

    it("clears player and tournament selections with their result set", () => {
        viewStore.getState().setPlayersSelectedPlayer(12);
        viewStore.getState().setTournamentsSelectedTournament(5);
        viewStore.getState().setPlayersQuery({
            ...viewStore.getState().players.query,
            name: "Carlsen",
        });
        viewStore.getState().setTournamentsQuery({
            ...viewStore.getState().tournaments.query,
            name: "Candidates",
        });
        expect(viewStore.getState().players.selectedPlayer).toBeUndefined();
        expect(viewStore.getState().tournaments.selectedTournament).toBeUndefined();
    });

    it.each(["preparation", "tournaments"] as const)(
        "accepts and rehydrates '%s' as players.activeTab into a fresh store",
        async (tab) => {
            const store = await hydrate();
            store.getState().setPlayersActiveTab(tab);
            expect(store.getState().players.activeTab).toBe(tab);
            const stored = storedView();

            expect((await hydrate()).getState().players.activeTab).toBe("overview");
            const fresh = await hydrate(stored);
            expect(fresh.getState().players.activeTab).toBe(tab);
        },
    );

    it("round-trips 'all' listMode per list through sessionStorage without adding it to QueryOptions", async () => {
        const store = await hydrate();
        expect(store.getState().setGamesRecordsPerPage("all")).toBe(true);
        expect(store.getState().setPlayersRecordsPerPage("all")).toBe(true);
        expect(store.getState().setTournamentsRecordsPerPage("all")).toBe(true);

        expect(store.getState().games.listMode).toBe("all");
        expect(store.getState().players.listMode).toBe("all");
        expect(store.getState().tournaments.listMode).toBe("all");
        expect(store.getState().games.query.options).not.toHaveProperty("listMode");
        expect(store.getState().games.query.options).not.toHaveProperty("mode");
        expect(store.getState().players.query.options).not.toHaveProperty("listMode");
        expect(store.getState().tournaments.query.options).not.toHaveProperty("listMode");

        const reloaded = await reload();
        expect(reloaded.getState().games.listMode).toBe("all");
        expect(reloaded.getState().players.listMode).toBe("all");
        expect(reloaded.getState().tournaments.listMode).toBe("all");
    });

    it.each([undefined, null, "infinite", "", 42, {}, []])(
        "hydrates absent or malformed listMode %j to paged while preserving the slice",
        async (listMode) => {
            const store = await hydrate({
                games: { ...validGames, listMode },
                players: { ...validPlayers, listMode },
                tournaments: { ...validTournaments, listMode },
            });
            expect(store.getState().games).toEqual({ ...validGames, listMode: "paged" });
            expect(store.getState().players).toEqual({ ...validPlayers, listMode: "paged" });
            expect(store.getState().tournaments).toEqual({
                ...validTournaments,
                listMode: "paged",
            });
        },
    );

    it("switching to 'all' and back to a page size resets page to 1 and clears selection across all lists", async () => {
        const pagedStore = await hydrate({
            games: {
                ...validGames,
                listMode: "paged",
                selectedGameId: 42,
                query: {
                    ...validGames.query,
                    options: { ...validGames.query.options, page: 5, pageSize: 50 },
                },
            },
            players: {
                ...validPlayers,
                listMode: "paged",
                selectedPlayer: 7,
                query: {
                    ...validPlayers.query,
                    options: { ...validPlayers.query.options, page: 5, pageSize: 50 },
                },
            },
            tournaments: {
                ...validTournaments,
                listMode: "paged",
                selectedTournament: 9,
                query: {
                    ...validTournaments.query,
                    options: { ...validTournaments.query.options, page: 4, pageSize: 50 },
                },
            },
        });

        expect(pagedStore.getState().setGamesRecordsPerPage("all")).toBe(true);
        expect(pagedStore.getState().games.listMode).toBe("all");
        expect(pagedStore.getState().games.query.options?.page).toBe(1);
        expect(pagedStore.getState().games.selectedGameId).toBeUndefined();

        expect(pagedStore.getState().setPlayersRecordsPerPage("all")).toBe(true);
        expect(pagedStore.getState().players.listMode).toBe("all");
        expect(pagedStore.getState().players.query.options.page).toBe(1);
        expect(pagedStore.getState().players.selectedPlayer).toBeUndefined();

        expect(pagedStore.getState().setTournamentsRecordsPerPage("all")).toBe(true);
        expect(pagedStore.getState().tournaments.listMode).toBe("all");
        expect(pagedStore.getState().tournaments.query.options.page).toBe(1);
        expect(pagedStore.getState().tournaments.selectedTournament).toBeUndefined();

        const store = await hydrate({
            games: {
                ...validGames,
                listMode: "all",
                selectedGameId: 42,
                query: {
                    ...validGames.query,
                    options: { ...validGames.query.options, page: 5, pageSize: 50 },
                },
            },
            players: {
                ...validPlayers,
                listMode: "all",
                selectedPlayer: 7,
                query: {
                    ...validPlayers.query,
                    options: { ...validPlayers.query.options, page: 5, pageSize: 50 },
                },
            },
            tournaments: {
                ...validTournaments,
                listMode: "all",
                selectedTournament: 9,
                query: {
                    ...validTournaments.query,
                    options: { ...validTournaments.query.options, page: 4, pageSize: 50 },
                },
            },
        });

        expect(store.getState().setGamesRecordsPerPage(25)).toBe(true);
        expect(store.getState().games.listMode).toBe("paged");
        expect(store.getState().games.query.options?.pageSize).toBe(25);
        expect(store.getState().games.query.options?.page).toBe(1);
        expect(store.getState().games.selectedGameId).toBeUndefined();

        expect(store.getState().setPlayersRecordsPerPage(10)).toBe(true);
        expect(store.getState().players.listMode).toBe("paged");
        expect(store.getState().players.query.options.pageSize).toBe(10);
        expect(store.getState().players.query.options.page).toBe(1);
        expect(store.getState().players.selectedPlayer).toBeUndefined();

        expect(store.getState().setTournamentsRecordsPerPage(50)).toBe(true);
        expect(store.getState().tournaments.listMode).toBe("paged");
        expect(store.getState().tournaments.query.options.pageSize).toBe(50);
        expect(store.getState().tournaments.query.options.page).toBe(1);
        expect(store.getState().tournaments.selectedTournament).toBeUndefined();
    });
});

describe("remembered game-list sort and rebuilt database", () => {
    const other = {
        ...selectedDatabase,
        file: { id: { id: "other" }, kind: "database" },
        title: "Other database",
    } as unknown as SuccessDatabaseInfo;
    const selected = selectedDatabase as unknown as SuccessDatabaseInfo;

    afterEach(() => {
        getDefaultStore().set(gameListSortsAtom, []);
        gamesRevealStore.setState({ intents: {} });
        localStorage.clear();
    });

    const sortBy = (sort: GameSort, direction: "asc" | "desc") => {
        const state = viewStore.getState();
        return state.setGamesQuery({
            ...state.games.query,
            options: { ...state.games.query.options!, sort, direction },
        });
    };

    it("opens each database with the sort last chosen in its Games tab, else file order", () => {
        viewStore.getState().setDatabase(selected);
        expect(sortBy("date", "desc")).toBe(true);
        viewStore.getState().setDatabase(other);
        expect(viewStore.getState().games.query.options).toMatchObject({
            sort: "id",
            direction: "asc",
        });
        viewStore.getState().setDatabase(selected);
        expect(viewStore.getState().games.query.options).toMatchObject({
            sort: "date",
            direction: "desc",
            page: 1,
        });
        expect(JSON.parse(localStorage.getItem("database-game-sort")!)).toEqual([
            { database: "selected", sort: "date", direction: "desc" },
        ]);
    });

    it("records neither a filter change nor a sort the session store refused", () => {
        viewStore.getState().setDatabase(selected);
        const state = viewStore.getState();
        state.setGamesQuery({ ...state.games.query, outcome: "1-0" });
        expect(getDefaultStore().get(gameListSortsAtom)).toEqual([]);
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage) {
            if (this === sessionStorage) throw new DOMException("full", "QuotaExceededError");
        });
        expect(sortBy("white", "asc")).toBe(false);
        expect(getDefaultStore().get(gameListSortsAtom)).toEqual([]);
    });

    it("a rebuilt database keeps the view and brings the shown selection back into view", () => {
        viewStore.getState().setDatabase(selected);
        sortBy("date", "desc");
        viewStore.getState().setGamesRecordsPerPage(50);
        const state = viewStore.getState();
        state.setGamesQuery({
            ...state.games.query,
            options: { ...state.games.query.options!, page: 4 },
        });
        viewStore.getState().setGamesSelectedGameId(77);
        gamesRevealStore.setState({ intents: {} });

        const rebuilt = { ...selected, title: "Rebuilt" };
        expect(viewStore.getState().setDatabaseRevision(rebuilt)).toBe(true);
        const after = viewStore.getState();
        expect(after.database).toBe(rebuilt);
        expect(after.games.selectedGameId).toBe(77);
        expect(after.games.query.options).toMatchObject({ sort: "date", pageSize: 50, page: 4 });
        expect(after.games.listMode).toBe("paged");
        expect(gamesRevealStore.getState().intents[TAB]).toEqual({
            tabId: TAB,
            database: "selected",
            target: { kind: "game", id: 77 },
            select: true,
        });
    });

    it("a rebuild leaves a pending reveal alone and reveals nothing behind another tab", () => {
        viewStore.getState().setDatabase(selected);
        viewStore.getState().setGamesSelectedGameId(77);
        const pending = gamesRevealStore.getState().intents[TAB];
        expect(pending?.target).toEqual({ kind: "lastOpened" });
        viewStore.getState().setDatabaseRevision({ ...selected, title: "Rebuilt" });
        expect(gamesRevealStore.getState().intents[TAB]).toBe(pending);

        gamesRevealStore.setState({ intents: {} });
        viewStore.getState().setActiveTab("tournaments");
        viewStore.getState().setDatabaseRevision({ ...selected, title: "Again" });
        expect(gamesRevealStore.getState().intents[TAB]).toBeUndefined();
        expect(viewStore.getState().games.selectedGameId).toBe(77);
    });
});
