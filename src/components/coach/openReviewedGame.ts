import type { getDefaultStore } from "jotai";
import type { DatabaseHandle, GameListQuery, NormalizedGame, QueryResponse } from "@/bindings";
import { tauri } from "@/platform/tauri";
import type { RecentEntryInput } from "@/state/recentFiles";
import { selectStripTab } from "@/state/stripTab";
import { isCancelledError, walkSourceListing } from "@/utils/coach/backgroundReviewer";
import { computeGameContentId } from "@/utils/coach/reviewDocuments";
import { openDatabaseGame } from "@/utils/databaseGame";
import type { createTab } from "@/utils/tabs";

export interface ReviewedGameTarget {
    sourceId: string;
    contentId: string;
    rowNumberHint: number;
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
    }) => Promise<string | null>;
    setTabs: Parameters<typeof createTab>[0]["setTabs"];
    addRecentFile: (entry: RecentEntryInput) => void;
    store: ReturnType<typeof getDefaultStore>;
    navigateToBoard: () => void | Promise<unknown>;
    requestReviewerPass: (sourceId: string) => void;
    signal?: AbortSignal;
    listingPageSize?: number;
}

export type OpenReviewedGameResult =
    | { status: "opened"; tabId: string }
    | { status: "declined" }
    | { status: "changed" }
    | { status: "cancelled" }
    | { status: "failed"; error: unknown };

function isCancelled(error: unknown, signal?: AbortSignal): boolean {
    return Boolean(signal?.aborted) || isCancelledError(error);
}

/**
 * Opens a reviewed game from the Coach page (O9):
 * 1. Loads by `rowNumberHint` and verifies `computeGameContentId(game) === target.contentId`.
 * 2. If missing or different, walks the source's listing via `walkSourceListing` (the same helper
 *    the background reviewer uses) until the content id matches.
 * 3. Opens the game in an analysis tab with the Review panel (`"report"`) in front.
 * 4. If not found, opens nothing, requests a reviewer pass, and deletes nothing.
 * 5. On any other load, listing, or open failure, returns `{ status: "failed", error }`.
 */
export async function openReviewedGame(
    target: ReviewedGameTarget,
    deps: OpenReviewedGameDeps,
): Promise<OpenReviewedGameResult> {
    const getDbGame =
        deps.getDbGame ??
        ((database, gameId, options) =>
            tauri.getDbGame(database, gameId, null, ...(options ? [options] : [])));
    const getGames =
        deps.getGames ??
        ((database, query, options) =>
            tauri.getGames(database, query, ...(options ? [options] : [])));
    const openGame = deps.openGame ?? ((params) => openDatabaseGame(params));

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
    let matchedGame: NormalizedGame | null = null;

    if (target.rowNumberHint > 0) {
        try {
            const loaded = await getDbGame(
                database,
                target.rowNumberHint,
                deps.signal ? { signal: deps.signal } : undefined,
            );
            if (loaded.kind === "found") {
                const loadedContentId = await computeGameContentId(loaded.game);
                if (loadedContentId === target.contentId) {
                    matchedGame = loaded.game;
                }
            }
        } catch (error) {
            if (isCancelled(error, deps.signal)) return { status: "cancelled" };
            return { status: "failed", error };
        }
    }

    if (!matchedGame) {
        const outcome = await walkSourceListing(
            database,
            { getGames },
            async (game) => {
                const id = await computeGameContentId(game);
                if (id === target.contentId) {
                    matchedGame = game;
                    return "stop";
                }
                return "continue";
            },
            {
                pageSize: deps.listingPageSize,
                signal: deps.signal,
            },
        );
        if (outcome.status === "cancelled") {
            return { status: "cancelled" };
        }
        if (outcome.status === "failed") {
            return { status: "failed", error: outcome.error };
        }
    }

    if (!matchedGame) {
        deps.requestReviewerPass(target.sourceId);
        return { status: "changed" };
    }

    try {
        const tabId = await openGame({
            game: matchedGame,
            database,
            databaseTitle,
            setTabs: deps.setTabs,
            addRecentFile: deps.addRecentFile,
            store: deps.store,
            signal: deps.signal,
        });
        if (tabId === null) {
            return { status: "declined" };
        }
        selectStripTab(deps.store, tabId, "report");
        await deps.navigateToBoard();
        return { status: "opened", tabId };
    } catch (error) {
        if (isCancelled(error, deps.signal)) return { status: "cancelled" };
        return { status: "failed", error };
    }
}
