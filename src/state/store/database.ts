import { type Draft, produce } from "immer";
import equal from "fast-deep-equal";
import { z } from "zod";
import { getDefaultStore } from "jotai";
import { createStore, type StoreApi, useStore } from "zustand";
import type {
    DatabaseHandle,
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
import { type CommitMode, commitPageTabsAtom, databaseTabsAtom } from "@/state/pageTabs";
import { ELO_FILTER_MAX, normalizeRange, type SuccessDatabaseInfo } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import {
    ecoCodeSchema,
    ecoRangeInOrder,
    gamePatternPresetsSchema,
    gamePatternSchema,
    isGamePatternPreset,
} from "@/state/gamePatterns";

export type ListDisplayMode = "paged" | "all";
export type RecordsPerPageChoice = number | "all";

export interface DatabaseViewStore {
    /** The database tab this view belongs to. */
    id: string;
    /**
     * The listing's metadata of the tab's database, in memory only: the tab's database identity
     * is its record's handle. Set by `setDatabase` (an open), `hydrateDatabase` (a restored or
     * retargeted tab meeting the listing) and `setDatabaseRevision`.
     */
    database?: SuccessDatabaseInfo;
    /** Opened from a bare handle: the first listing match is an open (`setDatabase`). */
    openPending: boolean;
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
        /** The selected player's name, for the tab's label. */
        selectedPlayerName?: string;
        activeTab: "overview" | "ratings" | "openings" | "preparation" | "tournaments";
    };
    tournaments: {
        query: TournamentQuery;
        listMode: ListDisplayMode;
        selectedTournament?: number;
        /** The selected tournament's name, for the tab's label. */
        selectedTournamentName?: string;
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
    /** A restored or retargeted tab meets the listing: sets `database`, keeps every view. */
    hydrateDatabase: (database: SuccessDatabaseInfo) => void;
    /**
     * The tab now shows `database` instead (a linked collection's or an opponent's replacement):
     * stores the new handle with the view's game, player and tournament ids and names cleared in
     * one write, and forgets the tab's in-memory reveal, selection and return state. Published even
     * when the write is refused (reported), so it never repeats.
     */
    retargetDatabase: (database: DatabaseHandle) => void;
    /**
     * The open database's whole content was replaced (a Library sync download, a restored
     * version), which numbers its games, players and tournaments anew: clears the view's ids and
     * names, and its in-memory reveal, selection and return state. Published even when the write
     * is refused.
     */
    forgetDatabaseIds: () => void;
    setActiveTab: (mode: DatabaseViewStore["activeTab"]) => boolean;

    setGamesQuery: (filter: GameListQuery) => boolean;
    setGamesRecordsPerPage: (choice: RecordsPerPageChoice) => boolean;
    /**
     * Selects a row. `failOpen` is for a number that stopped naming the selected game (a delete, a
     * renumber): it must not stay selected when the write is refused.
     */
    setGamesSelectedGameId: (gameId?: number, mode?: CommitMode) => boolean;
    toggleGamesOpenedSettings: () => boolean;
    /**
     * Opens the Games tab on one tournament's games: every other filter is cleared, sort and page
     * size are kept, and the extra filters are expanded so the tournament filter is visible.
     */
    showTournamentGames: (tournamentId: number) => boolean;

    setPlayersQuery: (filter: PlayerQuery) => boolean;
    setPlayersRecordsPerPage: (choice: RecordsPerPageChoice) => boolean;
    setPlayersSelectedPlayer: (player?: number, name?: string) => boolean;
    setPlayersActiveTab: (value: DatabaseViewStore["players"]["activeTab"]) => boolean;

    setTournamentsQuery: (query: TournamentQuery) => boolean;
    setTournamentsRecordsPerPage: (choice: RecordsPerPageChoice) => boolean;
    setTournamentsSelectedTournament: (tournament?: number, name?: string) => boolean;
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
 * In-memory request to bring one row of a database tab's game list into view: the page
 * holding it (paged) or the rows down to it (All), scrolled to, and selected when `select`.
 * Issued by an explicit open, a return to the database tab, a saved edit, a delete and a
 * linked collection's rebuild; never persisted. Consumed by `useGamesReveal` of the tab `tabId`.
 * One pending intent per database tab, deleted with the tab.
 */
export type GamesRevealIntent = {
    tabId: string;
    database: string;
    target: GamesRevealTarget;
    select: boolean;
};
export const gamesRevealStore = createStore<{
    intents: Readonly<Record<string, GamesRevealIntent>>;
}>(() => ({ intents: {} }));

/** Issues a reveal; a fresh object each time, so the same request twice reveals twice. */
export function requestGamesReveal(intent: GamesRevealIntent) {
    gamesRevealStore.setState((state) => ({
        intents: { ...state.intents, [intent.tabId]: { ...intent } },
    }));
}

/** The pending reveal of database tab `tabId`, if any. */
export function pendingGamesReveal(tabId: string): GamesRevealIntent | undefined {
    return gamesRevealStore.getState().intents[tabId];
}

/** Ends `intent` if it is still its tab's pending intent. */
export function finishGamesReveal(intent: GamesRevealIntent) {
    gamesRevealStore.setState((state) => {
        if (state.intents[intent.tabId] !== intent) return state;
        const { [intent.tabId]: _ended, ...rest } = state.intents;
        return { intents: rest };
    });
}

function forgetGamesReveal(tabId: string) {
    if (gamesRevealStore.getState().intents[tabId] === undefined) return;
    gamesRevealStore.setState((state) => {
        const { [tabId]: _forgotten, ...rest } = state.intents;
        return { intents: rest };
    });
}

/**
 * The games selected in a database tab's game list beyond the single selected row: explicit
 * rows, or every result of the search but some. In memory only (a selection can name 10,000
 * games, and a restored one would point at a list the user no longer sees). One per database
 * tab, deleted with the tab. `database` and `list` name the database and the search it was made
 * in; a selection made for another one is treated as none and cleared.
 */
export type GameSelectionGames =
    | { kind: "ids"; ids: readonly number[]; anchor: number | null }
    | { kind: "all"; except: readonly number[] };
export type StoredGameSelection = { database: string; list: string; games: GameSelectionGames };
export const gameSelectionStore = createStore<{
    selections: Readonly<Record<string, StoredGameSelection>>;
}>(() => ({ selections: {} }));

/** Records (or with `null` clears) the selection of database tab `tabId`. */
export function setGameSelection(tabId: string, selection: StoredGameSelection | null) {
    if (selection === null) {
        clearGameSelection(tabId);
        return;
    }
    gameSelectionStore.setState((state) => ({
        selections: { ...state.selections, [tabId]: selection },
    }));
}

/**
 * The identity of the game list a database tab shows, without its page: its filters, sort, page
 * size and mode. A page turn keeps it; any other change of the search makes a new one.
 */
export function gamesListIdentity(
    games: Pick<DatabaseViewStore["games"], "query" | "listMode">,
): string {
    const { options, ...filters } = games.query;
    if (!options) return JSON.stringify({ filters, listMode: games.listMode });
    const { page: _page, ...rest } = options;
    return JSON.stringify({ filters, options: rest, listMode: games.listMode });
}

export function clearGameSelection(tabId: string) {
    if (gameSelectionStore.getState().selections[tabId] === undefined) return;
    gameSelectionStore.setState((state) => {
        const { [tabId]: _cleared, ...rest } = state.selections;
        return { selections: rest };
    });
}

/**
 * Where a database tab's list returns to after games were opened from it: `originBoards` are the
 * open board tabs of games opened from the list, latest last; `returnedGame` is the game the
 * latest of them showed when it closed. In memory only, one entry per database tab, deleted with
 * the tab; a board tab belongs to at most one database tab.
 */
export type DatabaseTabReturn = { originBoards: readonly string[]; returnedGame?: number };
export const databaseTabReturnStore = createStore<{
    returns: Readonly<Record<string, DatabaseTabReturn>>;
}>(() => ({ returns: {} }));

/** A game was opened from database tab `tabId`'s list into board tab `board`. */
export function recordGameOpenedFrom(tabId: string, board: string) {
    databaseTabReturnStore.setState((state) => {
        const returns: Record<string, DatabaseTabReturn> = {};
        for (const [id, entry] of Object.entries(state.returns)) {
            const originBoards = entry.originBoards.filter((other) => other !== board);
            returns[id] = originBoards === entry.originBoards ? entry : { ...entry, originBoards };
        }
        const previous = returns[tabId] ?? { originBoards: [] };
        returns[tabId] = { ...previous, originBoards: [...previous.originBoards, board] };
        return { returns };
    });
}

/**
 * Board tab `board` closes showing database game `game`: it leaves its database tab's origin
 * boards, and when it was the latest of them that tab keeps `game` as the one to return to.
 * Returns that database tab's id, if any.
 */
export function releaseOriginBoard(board: string, game: number | undefined): string | null {
    const entry = Object.entries(databaseTabReturnStore.getState().returns).find(([, value]) =>
        value.originBoards.includes(board),
    );
    if (!entry) return null;
    const [tabId, value] = entry;
    const latest = value.originBoards[value.originBoards.length - 1] === board;
    const next: DatabaseTabReturn = {
        originBoards: value.originBoards.filter((other) => other !== board),
        returnedGame: latest ? game : value.returnedGame,
    };
    databaseTabReturnStore.setState((state) => ({ returns: { ...state.returns, [tabId]: next } }));
    return tabId;
}

function forgetDatabaseTabReturn(tabId: string) {
    if (databaseTabReturnStore.getState().returns[tabId] === undefined) return;
    databaseTabReturnStore.setState((state) => {
        const { [tabId]: _forgotten, ...rest } = state.returns;
        return { returns: rest };
    });
}

/**
 * Database tabs whose game list was left right after it opened a game. The next mount of that
 * tab's list consumes the mark and brings the returned game into view. In memory only: a reload
 * is not a return from a game. Bounded by the open database tabs.
 */
export const openedFromList = new Set<string>();

/**
 * Forgets every in-memory trace of database tab `tabId` — its pending reveal, selection, return
 * state and return mark. Run when the tab closes and when it is retargeted to another database.
 */
export function forgetDatabaseTabTransients(tabId: string) {
    forgetGamesReveal(tabId);
    clearGameSelection(tabId);
    forgetDatabaseTabReturn(tabId);
    openedFromList.delete(tabId);
}

export const defaultPlayersQueryOptions: QueryOptions<PlayerSort> = {
    page: 1,
    pageSize: 25,
    // The most-played players first (Felix, 2026-12-18).
    sort: "games",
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

/** Whether a filter of the collapsible More-options section (event, Elo, result, dates, ECO, comment, annotator) is set. */
export function hasMoreOptionsGamesFilter(query: GameListQuery): boolean {
    return (
        query.tournamentId != null ||
        Boolean(query.ecoFrom) ||
        Boolean(query.ecoTo) ||
        Boolean(query.comment) ||
        Boolean(query.annotator) ||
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

/**
 * Longest free text a stored view keeps (a search name, a date, a result, a label name). Bounds
 * each database tab's stored view so `MAX_DATABASE_TABS` views stay a few tens of KB. The native
 * game list refuses a longer comment or annotator filter (`MAX_TEXT_FILTER_CHARS` in
 * db/queries.rs).
 */
export const MAX_VIEW_TEXT = 200;
const viewTextSchema = z.string().max(MAX_VIEW_TEXT);

function clampText<T extends string | null | undefined>(value: T): T {
    return (
        typeof value === "string" && value.length > MAX_VIEW_TEXT
            ? value.slice(0, MAX_VIEW_TEXT)
            : value
    ) as T;
}

/** `query` with each named free-text field cut to `MAX_VIEW_TEXT`; untouched when none is longer. */
function clampFields<Q extends object>(query: Q, fields: readonly (keyof Q)[]): Q {
    let clamped: Q | null = null;
    for (const field of fields) {
        const value = query[field];
        if (typeof value === "string" && value.length > MAX_VIEW_TEXT) {
            clamped ??= { ...query };
            clamped[field] = value.slice(0, MAX_VIEW_TEXT) as Q[keyof Q];
        }
    }
    return clamped ?? query;
}

function clampGamesQuery(query: GameListQuery): GameListQuery {
    return clampFields(query, [
        "playerName",
        "startDate",
        "endDate",
        "outcome",
        "comment",
        "annotator",
    ]);
}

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
    // The native search refuses an ECO range that ends before it starts; drop such a pair.
    if (!ecoRangeInOrder(query.ecoFrom, query.ecoTo)) {
        delete query.ecoFrom;
        delete query.ecoTo;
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
                playerName: viewTextSchema.nullish(),
                tournamentId: queryIntegerSchema.nullish(),
                startDate: viewTextSchema.nullish(),
                endDate: viewTextSchema.nullish(),
                range1: queryRangeSchema,
                range2: queryRangeSchema,
                sides: z.enum(["BlackWhite", "WhiteBlack", "Any"]),
                outcome: viewTextSchema.nullish(),
                // Each content filter degrades on its own: an unknown preset (one an update
                // removed) is dropped, an invalid pattern, ECO code or text is cleared, and the
                // rest of the stored view stays.
                patterns: z.preprocess(
                    (value) =>
                        Array.isArray(value)
                            ? [...new Set(value.filter(isGamePatternPreset))]
                            : undefined,
                    gamePatternPresetsSchema.optional().catch(undefined),
                ),
                customPattern: gamePatternSchema.nullish().catch(undefined),
                ecoFrom: ecoCodeSchema.nullish().catch(undefined),
                ecoTo: ecoCodeSchema.nullish().catch(undefined),
                comment: viewTextSchema.nullish().catch(undefined),
                annotator: viewTextSchema.nullish().catch(undefined),
            }),
        ),
    },
);

const persistedPlayersSchema: z.ZodType<DatabaseViewStore["players"], z.ZodTypeDef, unknown> =
    z.object({
        activeTab: z.enum(["overview", "ratings", "openings", "preparation", "tournaments"]),
        listMode: persistedListModeSchema,
        selectedPlayer: queryIntegerSchema.nullish().transform((value) => value ?? undefined),
        selectedPlayerName: viewTextSchema.nullish().transform((value) => value ?? undefined),
        query: z.object({
            options: createQueryOptionsSchema(["name", "elo", "games"]),
            name: viewTextSchema.nullish(),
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
    selectedTournamentName: viewTextSchema.nullish().transform((value) => value ?? undefined),
    query: z.object({
        options: createQueryOptionsSchema(["name", "date", "players", "games", "avgElo"]),
        name: viewTextSchema.nullable(),
    }),
});

const activeTabSchema = z.enum(["games", "players", "tournaments"]);

/** What a database tab stores of its view: everything but the in-memory database metadata. */
export type PersistedDatabaseView = Pick<
    DatabaseViewStore,
    "activeTab" | "games" | "players" | "tournaments"
>;

function persistedView(state: DatabaseViewStore): PersistedDatabaseView {
    return {
        activeTab: state.activeTab,
        games: state.games,
        players: state.players,
        tournaments: state.tournaments,
    };
}

/**
 * A stored view read back: each part that is absent, corrupt or of an older shape falls back to
 * its default on its own.
 */
export function hydratePersistedView(stored: unknown): PersistedDatabaseView {
    const view =
        stored && typeof stored === "object" ? (stored as Partial<PersistedDatabaseView>) : {};
    const activeTab = activeTabSchema.safeParse(view.activeTab);
    const games = persistedGamesSchema.safeParse(view.games);
    const players = persistedPlayersSchema.safeParse(view.players);
    const tournaments = persistedTournamentsSchema.safeParse(view.tournaments);
    return {
        activeTab: activeTab.success ? activeTab.data : "games",
        games: games.success ? games.data : defaultGamesState,
        players: players.success ? players.data : defaultPlayersState,
        tournaments: tournaments.success ? tournaments.data : defaultTournamentState,
    };
}

/**
 * Stores a database tab's view, with its record's new database handle for a retarget. Returns
 * whether the change may be published: a refused `refuse` write returns false.
 */
export type SaveDatabaseView = (
    view: PersistedDatabaseView,
    options?: { database?: DatabaseHandle; mode?: CommitMode },
) => boolean;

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

export type DatabaseViewStoreApi = Omit<StoreApi<DatabaseViewStore>, "setState"> & {
    setState: DatabaseViewSetState;
};

/** Clears every id of the database a view holds, with the names shown for them. */
function clearDatabaseIds(state: Draft<DatabaseViewStore>) {
    state.games.selectedGameId = undefined;
    state.games.query.tournamentId = undefined;
    state.games.query.player1 = undefined;
    state.games.query.player2 = undefined;
    state.players.selectedPlayer = undefined;
    state.players.selectedPlayerName = undefined;
    state.tournaments.selectedTournament = undefined;
    state.tournaments.selectedTournamentName = undefined;
}

/**
 * One database tab's view. Every change of the stored part is written through `save` before it is
 * published (d-20261028-01): a refused write is not published and the action returns false. The
 * in-memory part (`database`, `openPending`) publishes without a write.
 */
export function createDatabaseViewStore({
    id,
    initial,
    save,
}: {
    id: string;
    initial?: unknown;
    save: SaveDatabaseView;
}): DatabaseViewStoreApi {
    const store = createStore<DatabaseViewStore>()((publish, get) => {
        const admit = (
            change: (state: Draft<DatabaseViewStore>) => void,
            options?: { database?: DatabaseHandle; mode?: CommitMode },
        ): boolean => {
            const current = get();
            const candidate = produce(current, change);
            if (candidate === current && !options?.database) return true;
            const stored =
                options?.database !== undefined ||
                !equal(persistedView(candidate), persistedView(current));
            if (stored && !save(persistedView(candidate), options)) return false;
            // Subscriber failures after publication are not storage refusals.
            publish(candidate, true);
            return true;
        };
        const publishMemory = (change: (state: Draft<DatabaseViewStore>) => void) => {
            publish(produce(get(), change), true);
        };

        return {
            id,
            openPending: false,
            ...hydratePersistedView(initial),

            setDatabase: (database: SuccessDatabaseInfo) => {
                const admitted = admit((state) => {
                    state.database = database;
                    state.openPending = false;
                    state.activeTab = "games";
                    state.games = gamesStateFor(database);
                    state.players = defaultPlayersState;
                    state.tournaments = defaultTournamentState;
                });
                if (admitted) {
                    clearGameSelection(id);
                    requestGamesReveal({
                        tabId: id,
                        database: capabilityKey(database.file),
                        target: { kind: "lastOpened" },
                        select: false,
                    });
                }
                return admitted;
            },
            hydrateDatabase: (database: SuccessDatabaseInfo) => {
                publishMemory((state) => {
                    state.database = database;
                });
            },
            retargetDatabase: (database: DatabaseHandle) => {
                forgetDatabaseTabTransients(id);
                admit(
                    (state) => {
                        state.database = undefined;
                        clearDatabaseIds(state);
                    },
                    { database, mode: "failOpen" },
                );
            },
            forgetDatabaseIds: () => {
                forgetDatabaseTabTransients(id);
                admit(clearDatabaseIds, { mode: "failOpen" });
            },
            setDatabaseRevision: (database: SuccessDatabaseInfo) => {
                // A rebuilt linked collection numbers its games anew: selected numbers would name
                // other games.
                clearGameSelection(id);
                publishMemory((state) => {
                    state.database = database;
                });
                const selected = get().games.selectedGameId;
                const key = capabilityKey(database.file);
                // The rebuilt list re-reads its rows; the shown Games tab brings the selection back
                // into view, unless a reveal (a delete's, an edit's) is already on its way.
                if (
                    selected !== undefined &&
                    get().activeTab === "games" &&
                    pendingGamesReveal(id)?.database !== key
                ) {
                    requestGamesReveal({
                        tabId: id,
                        database: key,
                        target: { kind: "game", id: selected },
                        select: true,
                    });
                }
                return true;
            },
            setActiveTab: (mode: DatabaseViewStore["activeTab"]) =>
                admit((state) => {
                    state.activeTab = mode;
                }),
            setGamesQuery: (query) => {
                const before = get();
                const admitted = admit((state) => {
                    state.games.query = withPageResetUnlessOnlyPageChanged(
                        state.games.query,
                        clampGamesQuery(query),
                        defaultGamesQueryOptions,
                    );
                    // A filter/sort change can make the old row either absent or refer to
                    // a different page. Selection belongs to the result set, never to a
                    // bare game ID surviving an unrelated query.
                    state.games.selectedGameId = undefined;
                });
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
            setGamesRecordsPerPage: (choice) =>
                admit((state) => {
                    applyRecordsPerPage(state.games, defaultGamesQueryOptions, choice);
                    state.games.selectedGameId = undefined;
                }),
            setGamesSelectedGameId: (gameId, mode) =>
                admit(
                    (state) => {
                        state.games.selectedGameId = gameId;
                    },
                    { mode },
                ),
            toggleGamesOpenedSettings: () =>
                admit((state) => {
                    state.games.isFilterExpanded = !state.games.isFilterExpanded;
                }),
            showTournamentGames: (tournamentId) =>
                admit((state) => {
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

            setPlayersQuery: (query: PlayerQuery) =>
                admit((state) => {
                    state.players.query = withPageResetUnlessOnlyPageChanged(
                        state.players.query,
                        clampFields(query, ["name"]),
                        defaultPlayersQueryOptions,
                    );
                    state.players.selectedPlayer = undefined;
                    state.players.selectedPlayerName = undefined;
                }),
            setPlayersRecordsPerPage: (choice) =>
                admit((state) => {
                    applyRecordsPerPage(state.players, defaultPlayersQueryOptions, choice);
                    state.players.selectedPlayer = undefined;
                    state.players.selectedPlayerName = undefined;
                }),
            setPlayersActiveTab: (value: DatabaseViewStore["players"]["activeTab"]) =>
                admit((state) => {
                    state.players.activeTab = value;
                }),
            setPlayersSelectedPlayer: (player?: number, name?: string) =>
                admit((state) => {
                    state.players.selectedPlayer = player;
                    state.players.selectedPlayerName =
                        player === undefined ? undefined : clampText(name);
                }),

            setTournamentsQuery: (query: TournamentQuery) =>
                admit((state) => {
                    state.tournaments.query = withPageResetUnlessOnlyPageChanged(
                        state.tournaments.query,
                        clampFields(query, ["name"]),
                        defaultTournamentsQueryOptions,
                    );
                    state.tournaments.selectedTournament = undefined;
                    state.tournaments.selectedTournamentName = undefined;
                }),
            setTournamentsRecordsPerPage: (choice) =>
                admit((state) => {
                    applyRecordsPerPage(state.tournaments, defaultTournamentsQueryOptions, choice);
                    state.tournaments.selectedTournament = undefined;
                    state.tournaments.selectedTournamentName = undefined;
                }),
            setTournamentsSelectedTournament: (tournament?: number, name?: string) =>
                admit((state) => {
                    state.tournaments.selectedTournament = tournament;
                    state.tournaments.selectedTournamentName =
                        tournament === undefined ? undefined : clampText(name);
                }),
            setTournamentsActiveTab: (value: DatabaseViewStore["tournaments"]["activeTab"]) =>
                admit((state) => {
                    state.tournaments.activeTab = value;
                }),
        };
    });
    const api = store as unknown as DatabaseViewStoreApi;
    const publishRaw = store.setState;
    // The public `setState` follows the same admission as the named actions.
    api.setState = ((partial: unknown, replace?: boolean) => {
        const current = store.getState();
        const next =
            typeof partial === "function"
                ? (partial as (state: DatabaseViewStore) => Partial<DatabaseViewStore>)(current)
                : (partial as Partial<DatabaseViewStore>);
        if (Object.is(next, current)) return true;
        const candidate = replace ? (next as DatabaseViewStore) : Object.assign({}, current, next);
        if (
            !equal(persistedView(candidate), persistedView(current)) &&
            !save(persistedView(candidate))
        ) {
            return false;
        }
        publishRaw(candidate, true);
        return true;
    }) as DatabaseViewSetState;
    return api;
}

/** A view store kept in memory only (the Accounts page's personal card). */
export function createMemoryDatabaseViewStore(id: string): DatabaseViewStoreApi {
    return createDatabaseViewStore({ id, save: () => true });
}

const databaseTabStores = new Map<string, DatabaseViewStoreApi>();

function jotai() {
    return getDefaultStore();
}

function saveTabView(id: string): SaveDatabaseView {
    return (view, options) => {
        let found = false;
        const admitted = jotai().set(
            commitPageTabsAtom,
            (value) => {
                const databases = value.databases.map((record) => {
                    if (record.id !== id) return record;
                    found = true;
                    return options?.database
                        ? { ...record, database: options.database, view }
                        : { ...record, view };
                });
                return found ? { ...value, databases } : value;
            },
            options?.mode ?? "refuse",
        );
        return found && admitted;
    };
}

/**
 * The view store of open database tab `id`, created from its record on first use; `null` when no
 * such tab is open. The registry holds one store per open record (at most `MAX_DATABASE_TABS`).
 */
export function databaseTabStore(id: string): DatabaseViewStoreApi | null {
    const existing = databaseTabStores.get(id);
    if (existing) return existing;
    const record = jotai()
        .get(databaseTabsAtom)
        .find((candidate) => candidate.id === id);
    if (!record) return null;
    const store = createDatabaseViewStore({ id, initial: record.view, save: saveTabView(id) });
    databaseTabStores.set(id, store);
    return store;
}

/** Drops the view store of a closed database tab and every in-memory trace of it. */
export function dropDatabaseTabStore(id: string) {
    databaseTabStores.delete(id);
    forgetDatabaseTabTransients(id);
}

/** Test hook: forgets every database tab store. */
export function resetDatabaseTabStoresForTests() {
    for (const id of [...databaseTabStores.keys()]) dropDatabaseTabStore(id);
}

/** Reads one database tab store's state in a component. */
export function useDatabaseViewStore<T>(
    store: DatabaseViewStoreApi,
    selector: (state: DatabaseViewStore) => T,
): T {
    return useStore(store, selector);
}
