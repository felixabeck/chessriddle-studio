import { type Draft, produce } from "immer";
import equal from "fast-deep-equal";
import { z } from "zod";
import { getDefaultStore } from "jotai";
import { createStore, useStore } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import type {
    GameListQuery,
    GameSort,
    PlayerQuery,
    PlayerSort,
    QueryOptions,
    SortDirection,
    TournamentQuery,
    TournamentSort,
} from "@/bindings";
import { gameListSortsAtom } from "@/state/atoms/database";
import {
    GAME_LIST_SORTS,
    gameListSortFor,
    isGameListSort,
    withGameListSort,
} from "@/state/gameListSort";
import { reportPersistError } from "@/state/persistError";
import { storageErrorCause } from "@/state/storageError";
import { ELO_FILTER_MAX, normalizeRange, type SuccessDatabaseInfo } from "@/utils/db";
import { capabilityKey, databaseHandleSchema } from "@/utils/pathCapabilities";
import { decodeCompressedOrJson, serializeStorageValue } from "./debouncedStorage";

// Hydrated selections supply identity only. DatabaseView gets display metadata from the
// fresh listing before rendering its children, so retain the stored metadata unchanged.
const persistedDatabaseSchema = z
    .object({
        type: z.literal("success"),
        file: databaseHandleSchema,
    })
    .passthrough();

export type ListDisplayMode = "paged" | "all";
export type RecordsPerPageChoice = number | "all";

export interface DatabaseViewStore {
    database?: SuccessDatabaseInfo;
    activeTab: "games" | "players" | "tournaments";
    games: {
        isFilterExpanded: boolean;
        query: GameListQuery;
        listMode: ListDisplayMode;
        selectedGameId?: number;
    };
    players: {
        query: PlayerQuery;
        listMode: ListDisplayMode;
        selectedPlayer?: number;
        activeTab: "overview" | "ratings" | "openings" | "preparation" | "tournaments";
    };
    tournaments: {
        query: TournamentQuery;
        listMode: ListDisplayMode;
        selectedTournament?: number;
        activeTab: "games" | "leaderboard";
    };

    /**
     * Resets the views to their defaults for `database`, with its games in their remembered
     * sort, and requests a reveal of its last opened game (marked, not selected).
     */
    setDatabase: (database: SuccessDatabaseInfo) => boolean;
    /**
     * The open database was rebuilt (a linked collection's new generation): swaps its info and
     * keeps every view's query, page, list mode and selection.
     */
    setDatabaseRevision: (database: SuccessDatabaseInfo) => boolean;
    clearDatabase: () => boolean;
    setActiveTab: (mode: DatabaseViewStore["activeTab"]) => boolean;

    setGamesQuery: (filter: GameListQuery) => boolean;
    setGamesRecordsPerPage: (choice: RecordsPerPageChoice) => boolean;
    setGamesSelectedGameId: (gameId?: number) => boolean;
    toggleGamesOpenedSettings: () => boolean;
    /**
     * Opens the Games tab on one tournament's games: every other filter is cleared, sort and page
     * size are kept, and the extra filters are expanded so the tournament filter is visible.
     */
    showTournamentGames: (tournamentId: number) => boolean;

    setPlayersQuery: (filter: PlayerQuery) => boolean;
    setPlayersRecordsPerPage: (choice: RecordsPerPageChoice) => boolean;
    setPlayersSelectedPlayer: (player?: number) => boolean;
    setPlayersActiveTab: (value: DatabaseViewStore["players"]["activeTab"]) => boolean;

    setTournamentsQuery: (query: TournamentQuery) => boolean;
    setTournamentsRecordsPerPage: (choice: RecordsPerPageChoice) => boolean;
    setTournamentsSelectedTournament: (tournament?: number) => boolean;
    setTournamentsActiveTab: (value: DatabaseViewStore["tournaments"]["activeTab"]) => boolean;
}

// Game number ascending is the order the games were imported in, i.e. the file's (book's) order.
const defaultGamesQueryOptions: QueryOptions<GameSort> = {
    sort: "id",
    direction: "asc",
    pageSize: 25,
    page: 1,
    skipCount: false,
};

/**
 * Which game list row a reveal brings into view: a game by id, a 0-based place in the shown
 * list, or the database's last opened game.
 */
export type GamesRevealTarget =
    | { kind: "game"; id: number }
    | { kind: "index"; index: number }
    | { kind: "lastOpened" };

/**
 * In-memory request to bring one row of the open database's game list into view: the page
 * holding it (paged) or the rows down to it (All), scrolled to, and selected when `select`.
 * Issued by an explicit open, a return to the database view, a saved edit, a delete and a
 * linked collection's rebuild; never persisted. Consumed by `useGamesReveal`.
 */
export type GamesRevealIntent = {
    database: string;
    target: GamesRevealTarget;
    select: boolean;
};
export const gamesRevealStore = createStore<{ intent: GamesRevealIntent | null }>(() => ({
    intent: null,
}));

/** Issues a reveal; a fresh object each time, so the same request twice reveals twice. */
export function requestGamesReveal(intent: GamesRevealIntent) {
    gamesRevealStore.setState({ intent: { ...intent } });
}

/**
 * The games selected in the open database's game list beyond the single selected row: explicit
 * rows, or every result of the search but some. In memory only (a selection can name 10,000
 * games, and a restored one would point at a list the user no longer sees). `database` and
 * `list` name the database and the search it was made in; a selection made for another one is
 * treated as none and cleared.
 */
export type GameSelectionGames =
    | { kind: "ids"; ids: readonly number[]; anchor: number | null }
    | { kind: "all"; except: readonly number[] };
export type StoredGameSelection = { database: string; list: string; games: GameSelectionGames };
export const gameSelectionStore = createStore<{ selection: StoredGameSelection | null }>(() => ({
    selection: null,
}));

/**
 * The identity of the game list a view shows, without its page: its filters, sort, page size and
 * mode. A page turn keeps it; any other change of the search makes a new one.
 */
export function gamesListIdentity(
    games: Pick<DatabaseViewStore["games"], "query" | "listMode">,
): string {
    const { options, ...filters } = games.query;
    if (!options) return JSON.stringify({ filters, listMode: games.listMode });
    const { page: _page, ...rest } = options;
    return JSON.stringify({ filters, options: rest, listMode: games.listMode });
}

export function clearGameSelection() {
    if (gameSelectionStore.getState().selection !== null)
        gameSelectionStore.setState({ selection: null });
}

export const defaultPlayersQueryOptions: QueryOptions<PlayerSort> = {
    page: 1,
    pageSize: 25,
    sort: "name",
    direction: "desc",
    skipCount: false,
};

const defaultTournamentsQueryOptions: QueryOptions<TournamentSort> = {
    page: 1,
    pageSize: 25,
    sort: "date",
    direction: "desc",
    skipCount: false,
};

/**
 * Records the Games tab's sort of `database` as the one it opens with next time. A sort no Games
 * tab column sets (`newest`) is not recorded.
 */
function rememberGameListSort(database: string, sort: GameSort, direction: SortDirection) {
    if (!isGameListSort(sort)) return;
    const store = getDefaultStore();
    const entries = store.get(gameListSortsAtom);
    const next = withGameListSort(entries, database, { sort, direction });
    if (next !== entries) store.set(gameListSortsAtom, next);
}

/** The Games tab's starting state for `database`: its remembered sort, else file order. */
function gamesStateFor(database: SuccessDatabaseInfo): DatabaseViewStore["games"] {
    const remembered = gameListSortFor(
        getDefaultStore().get(gameListSortsAtom),
        capabilityKey(database.file),
    );
    if (!remembered) return defaultGamesState;
    return {
        ...defaultGamesState,
        query: {
            ...defaultGamesState.query,
            options: { ...defaultGamesQueryOptions, ...remembered },
        },
    };
}

const defaultGamesState: DatabaseViewStore["games"] = {
    isFilterExpanded: false,
    listMode: "paged",
    selectedGameId: undefined,
    query: {
        player1: undefined,
        range1: [0, ELO_FILTER_MAX],
        player2: undefined,
        range2: [0, ELO_FILTER_MAX],
        sides: "WhiteBlack",
        outcome: undefined,
        options: defaultGamesQueryOptions,
    },
};

/** Whether a filter of the collapsible More-options section (event, Elo, result, dates) is set. */
export function hasMoreOptionsGamesFilter(query: GameListQuery): boolean {
    return (
        query.tournamentId != null ||
        normalizeRange(query.range1) !== undefined ||
        normalizeRange(query.range2) !== undefined ||
        Boolean(query.outcome) ||
        Boolean(query.startDate) ||
        Boolean(query.endDate)
    );
}

/**
 * Change detector for paginated database-view queries: every field except
 * `options.page` counts. Returns `next` unchanged when the only difference is
 * `options.page`; otherwise returns `next` with `options.page` set to 1.
 * `defaultOptions` fills a missing `options` object on reset; without it a
 * missing `options` is left as-is.
 */
function withPageResetUnlessOnlyPageChanged<
    Q extends { options?: { page?: number | null } | null },
>(previous: Q, next: Q, defaultOptions?: NonNullable<Q["options"]>): Q {
    if (equal(queryWithoutPage(previous), queryWithoutPage(next))) {
        return next;
    }
    const options = next.options ?? defaultOptions;
    if (options == null) {
        return next;
    }
    return {
        ...next,
        options: { ...options, page: 1 },
    };
}

function queryWithoutPage<Q extends { options?: { page?: number | null } | null }>(query: Q): Q {
    if (query.options == null) {
        return query;
    }
    const { page: _page, ...optionsWithoutPage } = query.options;
    return { ...query, options: optionsWithoutPage as Q["options"] };
}

function applyRecordsPerPage<S>(
    slice: { listMode: ListDisplayMode; query: { options?: QueryOptions<S> | null } },
    defaultOptions: QueryOptions<S>,
    choice: RecordsPerPageChoice,
) {
    const options = slice.query.options ?? defaultOptions;
    if (choice === "all") {
        slice.listMode = "all";
        slice.query.options = { ...options, page: 1 };
    } else {
        slice.listMode = "paged";
        slice.query.options = { ...options, pageSize: choice, page: 1 };
    }
}

const defaultPlayersState: DatabaseViewStore["players"] = {
    activeTab: "overview",
    listMode: "paged",
    query: {
        name: undefined,
        range: undefined,
        options: defaultPlayersQueryOptions,
    },
};

const defaultTournamentState: DatabaseViewStore["tournaments"] = {
    activeTab: "games",
    listMode: "paged",
    query: {
        name: "",
        options: defaultTournamentsQueryOptions,
    },
};

// Match Rust's i32 DTOs and pagination_limit_offset in db/mod.rs. Filter ranges
// have no backend ordering/ELO bound, and nullable pagination uses consumer defaults.
const queryIntegerSchema = z.number().int().min(-2_147_483_648).max(2_147_483_647);
const queryRangeSchema = z.tuple([queryIntegerSchema, queryIntegerSchema]).nullish();
// Matches MAX_PAGE_SIZE in src-tauri/src/db/mod.rs.
const MAX_PAGE_SIZE = 1000;

function createQueryOptionsSchema<Sort extends string>(sorts: readonly [Sort, ...Sort[]]) {
    return z.object({
        skipCount: z.boolean(),
        page: queryIntegerSchema.min(1).nullish(),
        pageSize: queryIntegerSchema.min(1).max(MAX_PAGE_SIZE).nullish(),
        sort: z.enum(sorts),
        direction: z.enum(["asc", "desc"]),
    });
}

const activeTabSchema = z.enum(["games", "players", "tournaments"]);
const persistedListModeSchema: z.ZodType<ListDisplayMode, z.ZodTypeDef, unknown> = z.preprocess(
    (value) => (value === "paged" || value === "all" ? value : "paged"),
    z.enum(["paged", "all"]),
);

function migrateGamesQuery(value: unknown): unknown {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const query = { ...value } as Record<string, unknown>;
    const legacyKeys = {
        player_name: "playerName",
        tournament_id: "tournamentId",
        start_date: "startDate",
        end_date: "endDate",
    } as const;
    for (const [legacy, current] of Object.entries(legacyKeys)) {
        if (!Object.hasOwn(query, current) && Object.hasOwn(query, legacy)) {
            query[current] = query[legacy];
        }
        delete query[legacy];
    }
    if (query.options && typeof query.options === "object" && !Array.isArray(query.options)) {
        const options = { ...query.options } as Record<string, unknown>;
        if (options.sort === "ply_count") options.sort = "plyCount";
        query.options = options;
    }
    return query;
}

// GameListQuery's optional/null options and sides are an API convenience. Persisted UI
// panels need complete options for table edits and a side value for SideInput.
const persistedGamesSchema: z.ZodType<DatabaseViewStore["games"], z.ZodTypeDef, unknown> = z.object(
    {
        isFilterExpanded: z.boolean(),
        listMode: persistedListModeSchema,
        selectedGameId: queryIntegerSchema.nullish().transform((value) => value ?? undefined),
        query: z.preprocess(
            migrateGamesQuery,
            z.object({
                options: createQueryOptionsSchema(GAME_LIST_SORTS),
                player1: queryIntegerSchema.nullish(),
                player2: queryIntegerSchema.nullish(),
                playerName: z.string().nullish(),
                tournamentId: queryIntegerSchema.nullish(),
                startDate: z.string().nullish(),
                endDate: z.string().nullish(),
                range1: queryRangeSchema,
                range2: queryRangeSchema,
                sides: z.enum(["BlackWhite", "WhiteBlack", "Any"]),
                outcome: z.string().nullish(),
            }),
        ),
    },
);

const persistedPlayersSchema: z.ZodType<DatabaseViewStore["players"], z.ZodTypeDef, unknown> =
    z.object({
        activeTab: z.enum(["overview", "ratings", "openings", "preparation", "tournaments"]),
        listMode: persistedListModeSchema,
        selectedPlayer: queryIntegerSchema.nullish().transform((value) => value ?? undefined),
        query: z.object({
            options: createQueryOptionsSchema(["name", "elo", "games"]),
            name: z.string().nullish(),
            range: queryRangeSchema,
        }),
    });

const persistedTournamentsSchema: z.ZodType<
    DatabaseViewStore["tournaments"],
    z.ZodTypeDef,
    unknown
> = z.object({
    activeTab: z.enum(["games", "leaderboard"]),
    listMode: persistedListModeSchema,
    selectedTournament: queryIntegerSchema.nullish().transform((value) => value ?? undefined),
    query: z.object({
        options: createQueryOptionsSchema(["name", "date", "players", "games", "avgElo"]),
        name: z.string().nullable(),
    }),
});

type DatabaseViewSetState = {
    (
        partial:
            | DatabaseViewStore
            | Partial<DatabaseViewStore>
            | ((state: DatabaseViewStore) => DatabaseViewStore | Partial<DatabaseViewStore>),
        replace?: false,
    ): boolean;
    (
        state: DatabaseViewStore | ((state: DatabaseViewStore) => DatabaseViewStore),
        replace: true,
    ): boolean;
};

const databaseViewStore = createStore<DatabaseViewStore>()<[["zustand/persist", unknown]]>((
    publish,
    get,
    api,
) => {
    const admit: DatabaseViewSetState = (
        partial:
            | DatabaseViewStore
            | Partial<DatabaseViewStore>
            | ((state: DatabaseViewStore) => DatabaseViewStore | Partial<DatabaseViewStore>),
        replace?: boolean,
    ) => {
        const current = get();
        const next = typeof partial === "function" ? partial(current) : partial;
        const candidate = Object.is(next, current)
            ? current
            : (replace ?? (typeof next !== "object" || next === null))
              ? (next as DatabaseViewStore)
              : Object.assign({}, current, next);
        try {
            sessionStorage.setItem(
                "database-view",
                serializeStorageValue({ state: candidate, version: 0 }),
            );
        } catch (cause) {
            reportPersistError(new Error(storageErrorCause(cause), { cause }));
            return false;
        }
        // Subscriber failures after publication are not storage refusals.
        publish(candidate, true);
        return true;
    };
    const state = persist<DatabaseViewStore>(
        () => ({
            activeTab: "games",
            games: defaultGamesState,
            players: defaultPlayersState,
            tournaments: defaultTournamentState,

            setDatabase: (database: SuccessDatabaseInfo) => {
                const admitted = admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.database = database;
                        state.games = gamesStateFor(database);
                        state.players = defaultPlayersState;
                        state.tournaments = defaultTournamentState;
                    }),
                );
                if (admitted) {
                    clearGameSelection();
                    requestGamesReveal({
                        database: capabilityKey(database.file),
                        target: { kind: "lastOpened" },
                        select: false,
                    });
                }
                return admitted;
            },
            setDatabaseRevision: (database: SuccessDatabaseInfo) => {
                // A rebuilt linked collection numbers its games anew: selected numbers would name
                // other games.
                clearGameSelection();
                const admitted = admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.database = database;
                    }),
                );
                const selected = get().games.selectedGameId;
                const key = capabilityKey(database.file);
                // The rebuilt list re-reads its rows; the shown Games tab brings the selection back
                // into view, unless a reveal (a delete's, an edit's) is already on its way.
                if (
                    admitted &&
                    selected !== undefined &&
                    get().activeTab === "games" &&
                    gamesRevealStore.getState().intent?.database !== key
                ) {
                    requestGamesReveal({
                        database: key,
                        target: { kind: "game", id: selected },
                        select: true,
                    });
                }
                return admitted;
            },
            clearDatabase: () => {
                clearGameSelection();
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.database = undefined;
                        state.games = defaultGamesState;
                        state.players = defaultPlayersState;
                        state.tournaments = defaultTournamentState;
                        state.activeTab = "games";
                    }),
                );
            },

            setActiveTab: (mode: DatabaseViewStore["activeTab"]) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.activeTab = mode;
                    }),
                );
            },
            setGamesQuery: (query) => {
                const before = get();
                const admitted = admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.games.query = withPageResetUnlessOnlyPageChanged(
                            state.games.query,
                            query,
                            defaultGamesQueryOptions,
                        );
                        // A filter/sort change can make the old row either absent or refer to
                        // a different page. Selection belongs to the result set, never to a
                        // bare game ID surviving an unrelated query.
                        state.games.selectedGameId = undefined;
                    }),
                );
                const database = before.database?.file;
                const previous = before.games.query.options;
                const next = query.options;
                if (
                    admitted &&
                    database &&
                    next &&
                    (next.sort !== previous?.sort || next.direction !== previous?.direction)
                ) {
                    rememberGameListSort(capabilityKey(database), next.sort, next.direction);
                }
                return admitted;
            },
            setGamesRecordsPerPage: (choice) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        applyRecordsPerPage(state.games, defaultGamesQueryOptions, choice);
                        state.games.selectedGameId = undefined;
                    }),
                );
            },
            setGamesSelectedGameId: (gameId) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.games.selectedGameId = gameId;
                    }),
                );
            },
            toggleGamesOpenedSettings: () => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.games.isFilterExpanded = !state.games.isFilterExpanded;
                    }),
                );
            },
            showTournamentGames: (tournamentId) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        const options = state.games.query.options ?? defaultGamesQueryOptions;
                        state.activeTab = "games";
                        state.games.query = {
                            ...defaultGamesState.query,
                            tournamentId,
                            options: { ...options, page: 1 },
                        };
                        state.games.selectedGameId = undefined;
                        state.games.isFilterExpanded = true;
                    }),
                );
            },

            setPlayersQuery: (query: PlayerQuery) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.players.query = withPageResetUnlessOnlyPageChanged(
                            state.players.query,
                            query,
                            defaultPlayersQueryOptions,
                        );
                        state.players.selectedPlayer = undefined;
                    }),
                );
            },
            setPlayersRecordsPerPage: (choice) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        applyRecordsPerPage(state.players, defaultPlayersQueryOptions, choice);
                        state.players.selectedPlayer = undefined;
                    }),
                );
            },
            setPlayersActiveTab: (value: DatabaseViewStore["players"]["activeTab"]) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.players.activeTab = value;
                    }),
                );
            },
            setPlayersSelectedPlayer: (player?: number) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.players.selectedPlayer = player;
                    }),
                );
            },

            setTournamentsQuery: (query: TournamentQuery) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.tournaments.query = withPageResetUnlessOnlyPageChanged(
                            state.tournaments.query,
                            query,
                            defaultTournamentsQueryOptions,
                        );
                        state.tournaments.selectedTournament = undefined;
                    }),
                );
            },
            setTournamentsRecordsPerPage: (choice) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        applyRecordsPerPage(
                            state.tournaments,
                            defaultTournamentsQueryOptions,
                            choice,
                        );
                        state.tournaments.selectedTournament = undefined;
                    }),
                );
            },
            setTournamentsSelectedTournament: (tournament?: number) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.tournaments.selectedTournament = tournament;
                    }),
                );
            },
            setTournamentsActiveTab: (value: DatabaseViewStore["tournaments"]["activeTab"]) => {
                return admit(
                    produce((state: Draft<DatabaseViewStore>) => {
                        state.tournaments.activeTab = value;
                    }),
                );
            },
        }),
        {
            name: "database-view",
            storage: createJSONStorage(() => ({
                getItem: (name) => {
                    const value = decodeCompressedOrJson(sessionStorage.getItem(name));
                    return value === null ? null : JSON.stringify(value);
                },
                setItem: (name, value) =>
                    sessionStorage.setItem(name, serializeStorageValue(JSON.parse(value))),
                removeItem: (name) => sessionStorage.removeItem(name),
            })),
            merge: (persistedState, currentState) => {
                const stored =
                    persistedState && typeof persistedState === "object"
                        ? (persistedState as Partial<DatabaseViewStore>)
                        : {};
                const parsed = persistedDatabaseSchema.safeParse(stored.database);
                const activeTab = activeTabSchema.safeParse(stored.activeTab);
                const games = persistedGamesSchema.safeParse(stored.games);
                const players = persistedPlayersSchema.safeParse(stored.players);
                const tournaments = persistedTournamentsSchema.safeParse(stored.tournaments);
                return {
                    ...currentState,
                    database: parsed.success ? (parsed.data as SuccessDatabaseInfo) : undefined,
                    activeTab: activeTab.success ? activeTab.data : currentState.activeTab,
                    games: games.success ? games.data : currentState.games,
                    players: players.success ? players.data : currentState.players,
                    tournaments: tournaments.success ? tournaments.data : currentState.tournaments,
                };
            },
        },
    )(publish, get, api);
    api.setState = admit;
    return state;
});

export const activeDatabaseViewStore = databaseViewStore as Omit<
    typeof databaseViewStore,
    "setState"
> & {
    setState: DatabaseViewSetState;
};

export function useActiveDatabaseViewStore(): DatabaseViewStore;
export function useActiveDatabaseViewStore<T>(selector: (state: DatabaseViewStore) => T): T;
export function useActiveDatabaseViewStore<T>(selector?: (state: DatabaseViewStore) => T) {
    return useStore(activeDatabaseViewStore, selector!);
}
