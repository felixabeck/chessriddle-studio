import type { Color } from "chessops";
import type {
    DatabaseHandle,
    GameListQuery,
    ListingCoverage,
    NormalizedGame,
    QueryResponse,
} from "@/bindings";
import { ReviewCacheCommandError } from "@/platform/coach";
import { normalizeError } from "@/platform/errors";
import type { BackgroundReviewNameSuggestion } from "@/state/atoms";
import { classifyOwnSides } from "@/state/ownGamesIdentity";
import { UnmatchedNameTally } from "./nameSuggestion";
import { computeGameContentId, computeReviewDateKey } from "./reviewDocuments";

export const LISTING_PAGE_SIZE = 100;
export const MAX_LISTING_GAMES = 5_000;

export function isCancelledError(error: unknown): boolean {
    if (error instanceof ReviewCacheCommandError) {
        return error.code === "cancelled";
    }
    if (error instanceof DOMException && error.name === "AbortError") {
        return true;
    }
    return normalizeError(error).category === "cancelled";
}

export function failureCodeOf(error: unknown): string {
    if (error instanceof ReviewCacheCommandError) {
        return error.code;
    }
    const normalized = normalizeError(error);
    return normalized.backendCategory ?? normalized.category;
}

export interface WalkSourceListingDeps {
    getGames(
        database: DatabaseHandle,
        query: GameListQuery,
        options?: { signal?: AbortSignal },
    ): Promise<QueryResponse<NormalizedGame[]>>;
}

export interface WalkSourceListingOptions {
    pageSize?: number;
    maxGames?: number;
    signal?: AbortSignal;
    isCancelled?: () => boolean;
    /** Optional player-name listing filter; omitted by the background reviewer. */
    playerName?: string;
    /** Only games of this day (`YYYY.MM.DD`). */
    day?: string;
}

export type WalkSourceListingOutcome =
    | {
          status: "ok";
          listingComplete: boolean;
          unreadableRows: number;
          /** The last unreadable row's failure, when there was one. */
          lastRowError?: unknown;
      }
    | { status: "cancelled" }
    | {
          status: "failed";
          code: string;
          error: unknown;
          unreadableRows: number;
          /** The source answered up to its last game; with `unreadableRows`, only games failed. */
          reachedEnd: boolean;
      };

/**
 * Walks a game source newest-first in pages, falling back to row-by-row reading on a failing page
 * and stopping immediately on cancellation or when `onGame` returns `"stop"` (O7, O9).
 */
export async function walkSourceListing(
    database: DatabaseHandle,
    deps: WalkSourceListingDeps,
    onGame: (game: NormalizedGame) => Promise<"continue" | "stop"> | "continue" | "stop",
    options: WalkSourceListingOptions = {},
): Promise<WalkSourceListingOutcome> {
    const pageSize = options.pageSize ?? LISTING_PAGE_SIZE;
    const maxGames = options.maxGames ?? MAX_LISTING_GAMES;
    const signal = options.signal;
    const isCancelled = () => Boolean(signal?.aborted || options.isCancelled?.());
    const filter: GameListQuery = {
        ...(options.playerName !== undefined ? { playerName: options.playerName } : {}),
        ...(options.day !== undefined ? { startDate: options.day, endDate: options.day } : {}),
    };

    let totalListed = 0;
    let unreadableRows = 0;
    let lastRowError: unknown;
    let page = 1;
    let listingComplete = false;

    while (totalListed < maxGames) {
        if (isCancelled()) return { status: "cancelled" };
        const remaining = maxGames - totalListed;
        // Keep one fixed pageSize for the whole listing so SQL OFFSET = (page - 1) * pageSize
        // never drifts; when approaching maxGames, slice only the needed rows.
        const query: GameListQuery = {
            options: {
                sort: "newest",
                direction: "desc",
                page,
                pageSize,
                skipCount: true,
            },
            ...filter,
        };

        try {
            const response = await deps.getGames(database, query, { signal });
            if (isCancelled()) return { status: "cancelled" };
            const games = response.data;
            const isShortOrEmpty = games.length < pageSize;
            const slice = games.slice(0, remaining);
            for (const game of slice) {
                if (isCancelled()) return { status: "cancelled" };
                totalListed += 1;
                const next = await onGame(game);
                if (next === "stop") {
                    return {
                        status: "ok",
                        listingComplete: false,
                        unreadableRows,
                        lastRowError,
                    };
                }
            }
            if (isShortOrEmpty && games.length <= remaining) {
                listingComplete = true;
                break;
            }
            page += 1;
        } catch (pageError) {
            if (isCancelledError(pageError) || isCancelled()) {
                return { status: "cancelled" };
            }

            // Page failed for a non-cancellation reason: read the page row by row.
            const startRowPage = (page - 1) * pageSize + 1;
            let readableInPage = 0;
            let reachedEndInRowByRow = false;
            let lastError: unknown = pageError;
            let lastErrorCode = failureCodeOf(pageError);

            for (let offset = 0; offset < pageSize; offset++) {
                if (totalListed >= maxGames) break;
                if (isCancelled()) return { status: "cancelled" };
                const rowQuery: GameListQuery = {
                    options: {
                        sort: "newest",
                        direction: "desc",
                        page: startRowPage + offset,
                        pageSize: 1,
                        skipCount: true,
                    },
                    ...filter,
                };
                try {
                    const rowResp = await deps.getGames(database, rowQuery, { signal });
                    if (isCancelled()) return { status: "cancelled" };
                    if (rowResp.data.length === 0) {
                        reachedEndInRowByRow = true;
                        break;
                    }
                    readableInPage += 1;
                    totalListed += 1;
                    const next = await onGame(rowResp.data[0]);
                    if (next === "stop") {
                        return {
                            status: "ok",
                            listingComplete: false,
                            unreadableRows,
                            lastRowError,
                        };
                    }
                } catch (rowError) {
                    if (isCancelledError(rowError) || isCancelled()) {
                        return { status: "cancelled" };
                    }
                    unreadableRows += 1;
                    lastRowError = rowError;
                    lastError = rowError;
                    lastErrorCode = failureCodeOf(rowError);
                }
            }

            if (readableInPage === 0) {
                return {
                    status: "failed",
                    code: lastErrorCode,
                    error: lastError,
                    unreadableRows,
                    reachedEnd: reachedEndInRowByRow,
                };
            }
            if (reachedEndInRowByRow) {
                listingComplete = true;
                break;
            }
            page += 1;
        }
    }

    return {
        status: "ok",
        listingComplete,
        unreadableRows,
        lastRowError,
    };
}

/** One of the player's own games in a source, with the identity its review is stored under. */
export interface ListedOwnGame {
    contentId: string;
    rowNumber: number;
    userSide: Color;
    game: NormalizedGame;
}

export type ListingOutcome =
    | {
          status: "ok";
          ownGames: ListedOwnGame[];
          /** Which games the listing would hold if they were still in the source. */
          coverage: ListingCoverage;
          unreadableRows: number;
          unmatchedGames: number;
          nameSuggestion: BackgroundReviewNameSuggestion | null;
      }
    | { status: "cancelled" }
    | { status: "failed"; code: string; unreadableRows: number };

function listingCoverage(
    { listingComplete, unreadableRows }: { listingComplete: boolean; unreadableRows: number },
    reachedDateKey: string | null,
): ListingCoverage {
    // A game that could not be read is not a missing one.
    if (unreadableRows > 0) return { kind: "unknown" };
    if (listingComplete) return { kind: "full" };
    return reachedDateKey === null
        ? { kind: "unknown" }
        : { kind: "newerThan", dateKey: reachedDateKey };
}

/** Whether an unlisted game of `dateKey` is gone from its source (`covers` in `review_cache.rs`). */
export function isCertainlyGone(coverage: ListingCoverage, dateKey: string): boolean {
    if (coverage.kind === "newerThan") return dateKey > coverage.dateKey;
    return coverage.kind === "full";
}

/**
 * The player's own games of one source, newest first, each content once: the one rule for which
 * games are the player's, shared by the background reviewer and the Coach's review tools. `wants`
 * leaves games out before their identity is computed; they are neither listed nor unmatched.
 */
export async function listOwnGames(
    database: DatabaseHandle,
    deps: WalkSourceListingDeps,
    ownNames: ReadonlySet<string>,
    {
        wants,
        ...options
    }: Omit<WalkSourceListingOptions, "playerName" | "day"> & {
        wants?: (game: NormalizedGame, userSide: Color) => boolean;
    } = {},
): Promise<ListingOutcome> {
    const ownGames: ListedOwnGame[] = [];
    const seenIds = new Set<string>();
    const unmatched = new UnmatchedNameTally();
    // Of any game, not only the player's. Undated games come last and move no bound.
    let reachedDateKey: string | null = null;

    const outcome = await walkSourceListing(
        database,
        deps,
        async (game): Promise<"continue"> => {
            reachedDateKey = computeReviewDateKey(game.date) ?? reachedDateKey;
            const userSide = classifyOwnSides(game.white, game.black, ownNames);
            // A game whose two players both carry one of the user's names has no side to
            // review, and no name the user could add would change that: it is skipped
            // without counting as unmatched.
            if (userSide === "both") return "continue";
            if (userSide === "none") {
                unmatched.addGame(game.white, game.black);
                return "continue";
            }
            if (wants && !wants(game, userSide)) return "continue";
            const contentId = await computeGameContentId(game);
            if (seenIds.has(contentId)) return "continue";
            seenIds.add(contentId);
            ownGames.push({ contentId, rowNumber: game.id, userSide, game });
            return "continue";
        },
        options,
    );

    if (outcome.status === "cancelled") return { status: "cancelled" };
    if (outcome.status === "failed") {
        return {
            status: "failed",
            code: outcome.code,
            unreadableRows: outcome.unreadableRows,
        };
    }
    return {
        status: "ok",
        ownGames,
        coverage: listingCoverage(outcome, reachedDateKey),
        unreadableRows: outcome.unreadableRows,
        unmatchedGames: unmatched.games,
        nameSuggestion: unmatched.suggestion(),
    };
}
