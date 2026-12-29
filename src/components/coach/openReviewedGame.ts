import type { Color } from "chessops";
import type { getDefaultStore } from "jotai";
import type {
    DatabaseHandle,
    GameListQuery,
    NormalizedGame,
    PersonalGameLink,
    QueryResponse,
} from "@/bindings";
import { tauri } from "@/platform/tauri";
import { activeTabAtom, type FocusLanding, focusLandingFamily, tabFamily } from "@/state/atoms";
import { nameSearchWords } from "@/state/ownGamesIdentity";
import type { RecentEntryInput } from "@/state/recentFiles";
import { selectStripTab } from "@/state/stripTab";
import type { Tab } from "@/state/workspaceTypes";
import { isCancelledError, walkSourceListing } from "@/utils/coach/sourceListing";
import {
    gameFitsIdentity,
    identityIsDecisive,
    type StoredGameIdentity,
} from "@/utils/coach/gameIdentity";
import type { ReviewedGameRef } from "@/utils/coach/insights";
import { computeGameContentId } from "@/utils/coach/reviewDocuments";
import { findOrOpenTab, openTabInBackground } from "@/utils/backgroundTab";
import { openDatabaseGame } from "@/utils/databaseGame";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { type createTab, type GameOrigin, openedGameOrigin, openTabOf } from "@/utils/tabs";
import { currentTabTreeState } from "@/utils/tabTree";
import {
    getBoardState,
    locateBoardState,
    locatePositionAt,
    type TreeNode,
} from "@/utils/treeReducer";

export interface ReviewedGameTarget extends ReviewedGameRef {
    /**
     * A mainline move (1 = the game's first move): the board lands on the position before it, with
     * the notation focused there. Used for the move that left the repertoire.
     */
    ply?: number;
    /**
     * Land on this position in the stored game's whole tree (main line first, then variations).
     * A miss is `positionMissing` before any tab opens or is activated. An already-open tab is
     * checked the same way: its current tree (cached, or the persisted tree BoardsPage hydrates
     * from) must still contain the position, or the tab is not activated.
     */
    landingFen?: string;
    /**
     * With `landingFen`, the absolute half-move count of the position: a position the game repeats
     * lands on this moment of it (`locatePositionAt`).
     */
    landingHalfMoves?: number;
    /**
     * When set and within player-name query bounds, the fallback listing walk is narrowed to this
     * name. Game notes and review links omit it.
     */
    narrowToPlayer?: string;
    /** Finds the game after an edit of its comments replaced `contentId`. */
    identity?: StoredGameIdentity;
}

/** What a game link of the Coach opens: the game as stored now, found again after a comment edit. */
export function gameLinkTarget(link: PersonalGameLink): ReviewedGameTarget {
    return {
        sourceId: link.sourceId,
        contentId: link.contentId,
        rowNumberHint: link.rowNumberHint,
        identity: {
            kind: "players",
            players: link.players,
            dateKey: link.dateKey,
            analysisKey: link.analysisKey,
        },
    };
}

export interface OpenReviewedGameDeps {
    resolveDatabase(sourceId: string): Promise<{
        database: DatabaseHandle;
        databaseTitle?: string;
    } | null>;
    getDbGame?: (
        database: DatabaseHandle,
        gameId: number,
        options?: { signal?: AbortSignal },
    ) => Promise<{ kind: "found"; game: NormalizedGame } | { kind: "missing" }>;
    getGames?: (
        database: DatabaseHandle,
        query: GameListQuery,
        options?: { signal?: AbortSignal },
    ) => Promise<QueryResponse<NormalizedGame[]>>;
    openGame?: (params: {
        game: NormalizedGame;
        database: DatabaseHandle;
        databaseTitle?: string;
        setTabs: Parameters<typeof createTab>[0]["setTabs"];
        addRecentFile: (entry: RecentEntryInput) => void;
        store: ReturnType<typeof getDefaultStore>;
        signal?: AbortSignal;
        background?: boolean;
        landing?: FocusLanding | null;
    }) => Promise<string | null>;
    setTabs: Parameters<typeof createTab>[0]["setTabs"];
    addRecentFile: (entry: RecentEntryInput) => void;
    store: ReturnType<typeof getDefaultStore>;
    navigateToBoard: () => void | Promise<unknown>;
    requestReviewerPass: (sourceId: string) => void;
    /**
     * Told the tab that shows the game, as soon as it does. The result comes too late for a caller
     * in a board panel: the switch to the tab unmounts it, which cancels the open.
     */
    onShown?: (tabId: string) => void;
    signal?: AbortSignal;
    /** Opens the game without showing it: the active tab and the page stay (`openTabInBackground`). */
    background?: boolean;
    listingPageSize?: number;
}

export type OpenReviewedGameResult =
    | { status: "opened"; tabId: string }
    | { status: "declined" }
    | { status: "changed" }
    | { status: "ambiguous" }
    | { status: "positionMissing" }
    | { status: "cancelled" }
    | { status: "failed"; error: unknown; tabOpened?: boolean };

/** Mirrors `bounded_player_name_words` in `src-tauri/src/db/queries.rs`. */
export const MAX_PLAYER_NAME_TOKENS = 16;
export const MAX_PLAYER_NAME_TOKEN_CHARS = 128;

/**
 * Whether `name` can be sent as `GameListQuery.playerName`: at most 16 tokens of 128 characters,
 * split on whitespace and commas. An empty name uses the default walk.
 */
export function playerNameWithinQueryBounds(name: string): boolean {
    const tokens = nameSearchWords(name);
    if (tokens.length === 0 || tokens.length > MAX_PLAYER_NAME_TOKENS) return false;
    return tokens.every((token) => Array.from(token).length <= MAX_PLAYER_NAME_TOKEN_CHARS);
}

/** Whether `error` ends an open because it was cancelled, not because it failed. */
export function isCancelled(error: unknown, signal?: AbortSignal): boolean {
    return Boolean(signal?.aborted) || isCancelledError(error);
}

export type FindReviewedGameDeps = Pick<
    OpenReviewedGameDeps,
    | "resolveDatabase"
    | "getDbGame"
    | "getGames"
    | "requestReviewerPass"
    | "signal"
    | "listingPageSize"
>;

export type FindReviewedGameResult =
    | {
          status: "found";
          game: NormalizedGame;
          database: DatabaseHandle;
          databaseTitle?: string;
      }
    | { status: "changed" }
    | { status: "ambiguous" }
    | { status: "cancelled" }
    | { status: "failed"; error: unknown };

/**
 * Finds a reviewed game in its source as it is stored now:
 * 1. Loads by `rowNumberHint` and verifies `computeGameContentId(game) === target.contentId`.
 * 2. If missing or different, walks the source's listing via `walkSourceListing` (the same helper
 *    the background reviewer uses) until the content id matches. `narrowToPlayer`, when set and
 *    within query bounds, is passed as `playerName` so the walk and a failed-page retry keep that
 *    filter.
 *    In both steps a game that fits a decisive `target.identity` (players, date and main line) is
 *    the game too: only its comments changed. An identity that does not name the main line counts
 *    only when the whole source was read and exactly one game fits, so a link never opens another
 *    game of the same players and day. A game whose headers fit but whose moves cannot be read
 *    may be the one: then only a certain match counts, and without one the result is `failed`.
 *    Two games that fit such an identity, with no certain match, return `ambiguous`.
 * 3. If the source or the game is gone, requests a reviewer pass and returns `changed`.
 * 4. On any other load or listing failure, returns `{ status: "failed", error }`.
 */
export async function findReviewedGame(
    target: ReviewedGameRef & Pick<ReviewedGameTarget, "narrowToPlayer" | "identity">,
    deps: FindReviewedGameDeps,
): Promise<FindReviewedGameResult> {
    const getDbGame =
        deps.getDbGame ??
        ((database, gameId, options) =>
            tauri.getDbGame(database, gameId, null, ...(options ? [options] : [])));
    const getGames =
        deps.getGames ??
        ((database, query, options) =>
            tauri.getGames(database, query, ...(options ? [options] : [])));

    let resolved: { database: DatabaseHandle; databaseTitle?: string } | null;
    try {
        resolved = await deps.resolveDatabase(target.sourceId);
    } catch (error) {
        if (isCancelled(error, deps.signal)) return { status: "cancelled" };
        return { status: "failed", error };
    }

    if (!resolved) {
        deps.requestReviewerPass(target.sourceId);
        return { status: "changed" };
    }

    const { database, databaseTitle } = resolved;
    const { identity } = target;
    const decisive = identity !== undefined && identityIsDecisive(identity);
    let matchedGame: NormalizedGame | null = null;
    /** Two games fit an identity that does not name the main line: the link may mean either. */
    let ambiguous = false;
    /** The last failure to read the moves of a game whose headers fit: it may be the one. */
    let unread: { error: unknown } | null = null;
    /** Rejects only when cancelled. */
    const fits = async (game: NormalizedGame): Promise<boolean> => {
        if (!identity) return false;
        try {
            return await gameFitsIdentity(
                game,
                identity,
                deps.signal ? { signal: deps.signal } : undefined,
            );
        } catch (error) {
            if (isCancelled(error, deps.signal)) throw error;
            unread = { error };
            return false;
        }
    };

    if (target.rowNumberHint > 0) {
        try {
            const loaded = await getDbGame(
                database,
                target.rowNumberHint,
                deps.signal ? { signal: deps.signal } : undefined,
            );
            if (loaded.kind === "found") {
                const loadedContentId = await computeGameContentId(loaded.game);
                if (
                    loadedContentId === target.contentId ||
                    (decisive && (await fits(loaded.game)))
                ) {
                    matchedGame = loaded.game;
                }
            }
        } catch (error) {
            if (isCancelled(error, deps.signal)) return { status: "cancelled" };
            return { status: "failed", error };
        }
    }

    if (!matchedGame) {
        const playerName =
            target.narrowToPlayer !== undefined &&
            playerNameWithinQueryBounds(target.narrowToPlayer)
                ? target.narrowToPlayer
                : undefined;
        // Games that fit an identity without the main line; a second one makes it ambiguous.
        const candidates: NormalizedGame[] = [];
        const outcome = await walkSourceListing(
            database,
            { getGames },
            async (game) => {
                const id = await computeGameContentId(game);
                if (id === target.contentId) {
                    matchedGame = game;
                    return "stop";
                }
                if (candidates.length < 2 && (await fits(game))) {
                    if (decisive) {
                        matchedGame = game;
                        return "stop";
                    }
                    candidates.push(game);
                }
                return "continue";
            },
            {
                pageSize: deps.listingPageSize,
                signal: deps.signal,
                ...(playerName !== undefined ? { playerName } : {}),
            },
        );
        if (outcome.status === "cancelled") {
            return { status: "cancelled" };
        }
        if (outcome.status === "failed") {
            return { status: "failed", error: outcome.error };
        }
        ambiguous = candidates.length > 1;
        if (
            !matchedGame &&
            !unread &&
            candidates.length === 1 &&
            outcome.listingComplete &&
            outcome.unreadableRows === 0
        ) {
            matchedGame = candidates[0];
        }
    }

    if (!matchedGame) {
        if (ambiguous) return { status: "ambiguous" };
        const failure = unread as { error: unknown } | null;
        if (failure) return { status: "failed", error: failure.error };
        deps.requestReviewerPass(target.sourceId);
        return { status: "changed" };
    }

    return {
        status: "found",
        game: matchedGame,
        database,
        ...(databaseTitle !== undefined ? { databaseTitle } : {}),
    };
}

/** The position before a game's mainline move, and the side that plays the move. */
export type PositionBeforeMove = FocusLanding & { fen: string; side: Color };

/**
 * The position before mainline move `ply` (1 = the first move) of `game` as stored now, or `null`
 * when the mainline is shorter. Read from the same tree a database open builds, so its path is a
 * path of the opened tab's tree; the landing still checks the position before using the path.
 */
export async function positionBeforeMove(
    game: NormalizedGame,
    ply: number,
    signal?: AbortSignal,
): Promise<PositionBeforeMove | null> {
    if (!Number.isInteger(ply) || ply < 1) return null;
    const tree = await databaseGameToTree(game, undefined, signal ? { signal } : undefined);
    let node = tree.root;
    const path: number[] = [];
    for (let index = 1; index < ply; index += 1) {
        const next = node.children[0];
        if (!next) return null;
        node = next;
        path.push(0);
    }
    const move = node.children[0];
    if (!move) return null;
    return {
        path,
        boardState: getBoardState(node.fen),
        fen: node.fen,
        side: move.halfMoves % 2 === 1 ? "white" : "black",
    };
}

/**
 * Opens a reviewed game from the Coach page (O9):
 * 1. Finds the game as it is stored now (`findReviewedGame`).
 * 2. `landingFen` must be locatable in the stored game's whole tree (main line first) or the
 *    result is `positionMissing` before any tab opens or is activated. An already-open tab is
 *    checked against its current tree: the cached store when mounted, otherwise a read-only peek
 *    of the persisted tree BoardsPage hydrates from. A readable tree without the position is
 *    `positionMissing` and the tab is not activated; a missing or unreadable persisted tree
 *    cannot be checked and the usual landing toast handles it.
 * 3. When an open tab already holds the game (the origin a fresh open would give it, a linked
 *    collection's file chapter included), makes that tab active and leaves its panels, position
 *    and unsaved changes as they are (plan 13, T3), apart from the landing of step 2. Otherwise
 *    opens the game in an analysis tab with the Review panel (`"report"`) in front.
 * 4. With `target.ply`, either tab then lands on the position before that move.
 * 5. If not found, opens nothing, requests a reviewer pass, and deletes nothing.
 *    `ambiguous` opens nothing either, and requests no pass: the source is unchanged.
 * 6. On any other load, listing, or open failure, returns `{ status: "failed", error }`.
 */
export async function openReviewedGame(
    target: ReviewedGameTarget,
    deps: OpenReviewedGameDeps,
): Promise<OpenReviewedGameResult> {
    const openGame = deps.openGame ?? ((params) => openDatabaseGame(params));

    const found = await findReviewedGame(target, deps);
    if (found.status !== "found") return found;
    const { game: matchedGame, database, databaseTitle } = found;

    // Where the board lands. `landingFen` must be in the stored tree or the open is
    // `positionMissing` before any tab opens. A ply the stored game no longer has opens the game
    // at its usual position; a game whose moves cannot be read is a failed open, not a silent one.
    const locateLanding = (root: TreeNode, path: number[], boardState: string) =>
        target.landingFen !== undefined && target.landingHalfMoves !== undefined
            ? locatePositionAt(root, target.landingFen, target.landingHalfMoves)
            : (locateBoardState(root, path, boardState)?.position ?? null);
    let landing: FocusLanding | null = null;
    if (target.landingFen !== undefined) {
        try {
            const tree = await databaseGameToTree(
                matchedGame,
                undefined,
                deps.signal ? { signal: deps.signal } : undefined,
            );
            if (deps.signal?.aborted) return { status: "cancelled" };
            const boardState = getBoardState(target.landingFen);
            const path = locateLanding(tree.root, [], boardState);
            if (!path) return { status: "positionMissing" };
            landing = { path, boardState };
        } catch (error) {
            if (isCancelled(error, deps.signal)) return { status: "cancelled" };
            return { status: "failed", error };
        }
    } else if (target.ply !== undefined) {
        try {
            const before = await positionBeforeMove(matchedGame, target.ply, deps.signal);
            if (before) landing = { path: before.path, boardState: before.boardState };
        } catch (error) {
            if (isCancelled(error, deps.signal)) return { status: "cancelled" };
            return { status: "failed", error };
        }
    }

    // The origin a fresh open would give the game's tab. A lookup that fails for another reason
    // than a cancel opens as before: the open path asks the same and reports its own failure.
    let origin: GameOrigin | null;
    try {
        origin = await openedGameOrigin(database, matchedGame, deps.signal);
    } catch {
        // `openedGameOrigin` throws nothing but a cancellation.
        return { status: "cancelled" };
    }
    if (deps.signal?.aborted) return { status: "cancelled" };

    if (target.landingFen !== undefined && landing && origin) {
        const { path: hint, boardState } = landing;
        const path = locateInOpenTab(deps.store, origin, (root) =>
            locateLanding(root, hint, boardState),
        );
        if (path === null) return { status: "positionMissing" };
        if (path) landing = { path, boardState };
    }

    return activateOrOpenTab({
        store: deps.store,
        origin,
        landing,
        open: () =>
            openGame({
                game: matchedGame,
                database,
                databaseTitle,
                setTabs: deps.setTabs,
                addRecentFile: deps.addRecentFile,
                store: deps.store,
                signal: deps.signal,
                ...(deps.background ? { background: true, landing } : {}),
            }),
        onOpened: (tabId) => {
            // Behind the shown tab only the new tab's own choice changes: `selectStripTab` would also
            // unfold the shown board's tab strip or bring the second window to the front.
            if (deps.background) deps.store.set(tabFamily(tabId), "report");
            else selectStripTab(deps.store, tabId, "report");
        },
        onShown: deps.onShown,
        navigateToBoard: deps.navigateToBoard,
        signal: deps.signal,
        background: deps.background,
    });
}

/**
 * Shows a game from the Coach page: in the open tab, not one that is closing, that already holds
 * `origin`, leaving its panels and unsaved changes as they are; otherwise in the tab `open`
 * creates, after which `onOpened` runs. Either tab lands on `landing` when one is given and is told
 * to `onShown`, then the board is shown. A switch the workspace refuses, or an open that creates no
 * tab, is `declined`. With `background` neither the active tab nor the page changes
 * (`openTabInBackground`), so `onShown` is not told; `open` must then create its tab in the
 * background too, standing at `landing`.
 */
export async function activateOrOpenTab(params: {
    store: OpenReviewedGameDeps["store"];
    origin: GameOrigin | null;
    landing: FocusLanding | null;
    open: () => Promise<string | null>;
    onOpened?: (tabId: string) => void;
    onShown?: (tabId: string) => void;
    navigateToBoard: () => void | Promise<unknown>;
    signal?: AbortSignal;
    background?: boolean;
}): Promise<OpenReviewedGameResult> {
    const { store, landing, origin, open, signal } = params;
    let tabOpened = false;
    try {
        if (params.background) {
            const opened = await openTabInBackground({ store, origin, landing, open });
            if (!opened) return { status: "declined" };
            tabOpened = true;
            if (opened.created) params.onOpened?.(opened.tabId);
            return { status: "opened", tabId: opened.tabId };
        }
        const found = await findOrOpenTab(store, origin, open);
        if (!found) return { status: "declined" };
        const { tabId, created } = found;
        if (!created) {
            // Waiting for another open of the game gives a newer click time to take over.
            if (signal?.aborted) return { status: "cancelled" };
            if (!store.set(activeTabAtom, tabId)) return { status: "declined" };
        }
        tabOpened = true;
        if (landing) store.set(focusLandingFamily(tabId), landing);
        params.onShown?.(tabId);
        if (created) params.onOpened?.(tabId);
        await params.navigateToBoard();
        return { status: "opened", tabId };
    } catch (error) {
        if (isCancelled(error, signal)) return { status: "cancelled" };
        return tabOpened
            ? { status: "failed", error, tabOpened: true }
            : { status: "failed", error };
    }
}

/**
 * Where `locate` finds a landing in the current tree of the open tab that holds `origin`:
 * `undefined` when no such tab is open or its tree cannot be read (the usual landing toast handles
 * it), `null` when its tree no longer has the position.
 */
export function locateInOpenTab(
    store: OpenReviewedGameDeps["store"],
    origin: GameOrigin,
    locate: (root: TreeNode) => number[] | null,
): number[] | null | undefined {
    const openTab = openTabOf(store, origin);
    const root = openTab ? currentTreeRootOf(openTab) : null;
    return root ? locate(root) : undefined;
}

/**
 * The tab's current tree root: the mounted store, or a read-only peek of the persisted tree
 * BoardsPage hydrates from. `null` when there is no cached store and the persisted tree is
 * missing or unreadable (the landing cannot be checked here).
 */
export function currentTreeRootOf(tab: Tab): TreeNode | null {
    return currentTabTreeState(tab)?.root ?? null;
}
