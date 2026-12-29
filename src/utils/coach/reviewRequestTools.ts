import type {
    NormalizedGame,
    PersonalToolCall,
    PersonalToolOutcome,
    SettledGame,
} from "@/bindings";
import type { Atoms } from "@/state/aiTurnController";
import {
    backgroundReviewPausedAtom,
    backgroundReviewSettingsAtom,
    backgroundReviewStateAtom,
    backgroundReviewTriggerAtom,
    enginesAtom,
    ownGamesIdentityAtom,
    reviewRequestsAtom,
    sessionsAtom,
} from "@/state/atoms";
import { effectiveOwnNames, nameSearchWords } from "@/state/ownGamesIdentity";
import {
    MAX_REVIEW_REQUESTS,
    type ReviewRequest,
    type ReviewRequestIdentity,
    reviewRequestKey,
    withReviewRequests,
} from "@/state/reviewRequests";
import { tauri } from "@/platform/tauri";
import { ReviewCacheCommandError } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { parsePGN } from "@/utils/chess";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { loadGameSources, resolveGameSourceCatalog } from "./gameSources";
import { shortGameId } from "./gamesDigest";
import { clean, error, ok } from "./personalToolAnswer";
import {
    computeReviewDateKey,
    computeStoredAnalysisKey,
    isWithinReviewWindow,
    truncateUtf8CodePoints,
} from "./reviewDocuments";
import { failureCodeOf, type ListedOwnGame, listOwnGames } from "./sourceListing";
import { comparableName } from "./trackingSheet";
import { daysInMonth } from "./week";

type ReviewAtoms = Pick<Atoms, "get" | "set">;
type UnreviewedGamesCall = Extract<PersonalToolCall, { kind: "unreviewedGames" }>;
type RequestReviewsCall = Extract<PersonalToolCall, { kind: "requestReviews" }>;

/** One of the player's games with the source it is reviewed from, and every source that lists it. */
type OwnGame = ListedOwnGame & { sourceId: string; listedIn: string[] };

type OwnGamesListing = {
    /** Each content once, newest first within its source. */
    games: OwnGame[];
    /** Sources of which some games could not be listed, by their titles. */
    incomplete: string[];
    activeSources: number;
    ownNames: number;
};

/** Names and titles come from PGN files, at any length. */
const MAX_NAME_BYTES = 96;

function name(text: string): string {
    return truncateUtf8CodePoints(clean(text), MAX_NAME_BYTES);
}

/** The player's own games of the chosen sources, or `null` when `signal` ended the listing. */
async function ownGamesOfSources(
    atoms: ReviewAtoms,
    wants: ((game: NormalizedGame, side: ListedOwnGame["userSide"]) => boolean) | undefined,
    signal: AbortSignal,
): Promise<OwnGamesListing | null> {
    const identity = atoms.get(ownGamesIdentityAtom);
    const sessions = atoms.get(sessionsAtom);
    const ownNames = effectiveOwnNames(identity.names, sessions);
    const loaded = await loadGameSources();
    const sources = resolveGameSourceCatalog({ ...loaded, sessions, identity }).filter(
        (source) => source.active,
    );
    const games = new Map<string, OwnGame>();
    const incomplete: string[] = [];
    for (const source of sources) {
        if (signal.aborted) return null;
        if (source.status !== "ready" || !source.database) {
            incomplete.push(source.title);
            continue;
        }
        const listing = await listOwnGames(
            source.database,
            { getGames: (database, query, options) => tauri.getGames(database, query, options) },
            ownNames,
            { signal, wants },
        );
        if (listing.status === "cancelled") return null;
        if (listing.status === "failed") {
            incomplete.push(source.title);
            continue;
        }
        if (listing.coverage.kind !== "full") incomplete.push(source.title);
        for (const game of listing.ownGames) {
            const known = games.get(game.contentId);
            if (known) known.listedIn.push(source.sourceId);
            else {
                games.set(game.contentId, {
                    ...game,
                    sourceId: source.sourceId,
                    listedIn: [source.sourceId],
                });
            }
        }
    }
    return {
        games: Array.from(games.values()),
        incomplete,
        activeSources: sources.length,
        ownNames: ownNames.size,
    };
}

/**
 * How each game is settled, by content identifier; a review in any source counts, because
 * `read_game` finds a game by its content. Rejects when the store of reviews cannot be read.
 */
async function settledStates(
    games: readonly OwnGame[],
    signal: AbortSignal,
): Promise<Map<string, SettledGame["state"]>> {
    const bySource = new Map<string, string[]>();
    for (const game of games) {
        for (const sourceId of game.listedIn) {
            const ids = bySource.get(sourceId) ?? [];
            ids.push(game.contentId);
            bySource.set(sourceId, ids);
        }
    }
    const states = new Map<string, SettledGame["state"]>();
    for (const [sourceId, contentIds] of bySource) {
        if (signal.aborted) break;
        const settled = await tauri.reviewCacheSettledGames(
            sourceId,
            REVIEW_RULES_VERSION,
            contentIds,
        );
        for (const game of settled) {
            if (states.get(game.contentId) !== "reviewed") states.set(game.contentId, game.state);
        }
    }
    return states;
}

/** What the background review is doing, as the Coach tells it. */
function reviewerLine(atoms: ReviewAtoms): string {
    const { phase } = atoms.get(backgroundReviewStateAtom);
    const engines = atoms.get(enginesAtom) ?? [];
    if (!engines.some((engine) => engine.type === "local")) {
        return "No chess engine is installed, so no game can be reviewed: the player can add one on the Engines page. Requested games wait until then.";
    }
    if (phase === "storeUnavailable") {
        return "Studio's store of reviews is not available, so no game can be reviewed until Studio is started again.";
    }
    if (phase === "startFailed") {
        return "The background review could not start; starting Studio again may help.";
    }
    if (phase === "engineFailed") {
        return "The engine failed several times, so reviews have stopped: the player can press Resume on the Coach page.";
    }
    if (atoms.get(backgroundReviewPausedAtom)) {
        return "The player paused reviews: they go on when the player presses Resume on the Coach page.";
    }
    if (phase === "waitingForUserReport") {
        return "Reviews wait for a game report the player is running.";
    }
    return atoms.get(backgroundReviewSettingsAtom).enabled
        ? "Automatic review is on and runs in the background while Studio is open."
        : "Automatic review is off; requested games are reviewed all the same.";
}

function listingNotes(listing: OwnGamesListing): string[] {
    const notes: string[] = [];
    if (listing.activeSources === 0) {
        notes.push(
            "No game source is chosen: the player chooses the databases with their own games on the Coach page.",
        );
    }
    if (listing.ownNames === 0) {
        notes.push(
            "Studio does not know the player's name: the player adds it on the Coach page, so that their games are recognised.",
        );
    }
    if (listing.incomplete.length > 0) {
        notes.push(
            `Not every game of these sources could be listed, so a game may be missing here: ${listing.incomplete.map((title) => `"${name(title)}"`).join(", ")}.`,
        );
    }
    return notes;
}

function gameLine(game: OwnGame, reason: string): string {
    const { white, black, date, result } = game.game;
    return `- [${shortGameId(game.contentId)}] ${name(date ?? "") || "no date"}, ${name(white)} – ${name(black)}, ${result} (the player had ${game.userSide}): ${reason}`;
}

/** Why a game without a review has none. */
function openReason(atoms: ReviewAtoms, game: OwnGame, now: Date): string {
    const settings = atoms.get(backgroundReviewSettingsAtom);
    const dateKey = computeReviewDateKey(game.game.date);
    if (dateKey === null && !settings.includeOlderGames) {
        return "it has no usable date, so automatic review leaves it out";
    }
    if (!isWithinReviewWindow(dateKey, settings.includeOlderGames, now)) {
        return "it is older than the 12 months automatic review covers";
    }
    if (!settings.enabled) return "automatic review is off";
    return "it waits for automatic review";
}

const FAILED_REASON = "its review failed several times";
const SKIPPED_REASON = "it is too short or too long to be reviewed";

/** `is_apostrophe` in `same_game.rs`. */
const APOSTROPHES = "'’‘ʼ`´";
const APOSTROPHE = new RegExp(`[${APOSTROPHES}]`, "g");
const SPELLABLE = new RegExp(`^[\\p{L}\\p{N}\\s${APOSTROPHES},:-]*$`, "u");

/** A comparable name without apostrophes and with one space for every other sign. */
const withoutSigns = (name: string) =>
    name
        .replace(APOSTROPHE, "")
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();

/**
 * Whether a name holds `query` as one text, or all its words in any order; apostrophes and
 * punctuation count only when `query` has a sign no spelling of a name explains (`%`). The rule of
 * `NameSearchText` in `search_text.rs`.
 */
function nameSearch(query: string): (name: string) => boolean {
    const wanted = comparableName(query);
    const texts = [wanted, ...nameSearchWords(wanted)].map((text) => ({
        text,
        plain: SPELLABLE.test(text) ? withoutSigns(text) : "",
    }));
    return (name) => {
        const stored = comparableName(name);
        const storedPlain = withoutSigns(stored);
        const [whole, ...words] = texts.map(
            ({ text, plain }) =>
                stored.includes(text) || (plain !== "" && storedPlain.includes(plain)),
        );
        return whole || (words.length > 0 && words.every(Boolean));
    };
}

/**
 * Whether the day, month or year `dateKey` names lies wholly inside the inclusive full-date bounds;
 * without a date key only when there is no bound. The rule of `SHEET_FILTER_SQL` in
 * `review_cache.rs`.
 */
function isDateKeyInRange(
    dateKey: string | null,
    startDateKey: string | null | undefined,
    endDateKey: string | null | undefined,
): boolean {
    if (!startDateKey && !endDateKey) return true;
    if (dateKey === null) return false;
    const year = dateKey.slice(0, 4);
    const month = dateKey.slice(4, 6);
    let first = dateKey;
    let last = dateKey;
    if (month === "00") {
        first = `${year}0101`;
        last = `${year}1231`;
    } else if (dateKey.endsWith("00")) {
        first = `${year}${month}01`;
        last = `${year}${month}${daysInMonth(Number(year), Number(month))}`;
    }
    return (!startDateKey || first >= startDateKey) && (!endDateKey || last <= endDateKey);
}

async function unreviewedGames(
    atoms: ReviewAtoms,
    request: UnreviewedGamesCall,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    const { startDateKey, endDateKey, opponentLower } = request;
    const isOpponent = nameSearch(opponentLower ?? "");
    const listing = await ownGamesOfSources(
        atoms,
        (game, side) => {
            if (!isDateKeyInRange(computeReviewDateKey(game.date), startDateKey, endDateKey))
                return false;
            return isOpponent(side === "white" ? game.black : game.white);
        },
        signal,
    );
    if (!listing) return error("tooSlow");
    const states = await settledStates(listing.games, signal);
    if (signal.aborted) return error("tooSlow");
    const requested = new Set(atoms.get(reviewRequestsAtom).map(reviewRequestKey));
    const now = new Date();
    const open = listing.games
        .filter((game) => states.get(game.contentId) !== "reviewed")
        .map((game) => ({ game, dateKey: computeReviewDateKey(game.game.date) ?? "" }))
        .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
        .map(({ game }) => {
            const state = states.get(game.contentId);
            if (requested.has(reviewRequestKey(game))) {
                return gameLine(game, "a review is requested and waits");
            }
            if (state === "skipped") return gameLine(game, SKIPPED_REASON);
            if (state === "failed") return gameLine(game, FAILED_REASON);
            return gameLine(game, openReason(atoms, game, now));
        });
    const shown = open.slice(0, request.limit);
    const text = [
        `${listing.games.length} of the player's own games match; ${listing.games.length - open.length} of them are reviewed (find_games finds those), ${open.length} are not.`,
        ...shown,
        ...(open.length > shown.length
            ? [
                  `${open.length - shown.length} more are not listed; a date or an opponent narrows the search.`,
              ]
            : []),
        ...listingNotes(listing),
        reviewerLine(atoms),
    ].join("\n");
    return ok(text);
}

/** What finds the game again after an edit; `null` when its moves cannot be read. */
async function requestIdentity(
    game: OwnGame,
    signal: AbortSignal,
): Promise<ReviewRequestIdentity | null> {
    try {
        const { root } = await parsePGN(game.game.moves, game.game.fen, { signal });
        return {
            rowNumber: game.rowNumber,
            dateKey: computeReviewDateKey(game.game.date),
            storedAnalysisKey: await computeStoredAnalysisKey(root),
        };
    } catch (cause) {
        // The request is queued all the same; only an edit before the review would end it.
        if (!signal.aborted) {
            warnSafely(
                `personal Coach: a requested game could not be read, ${shortGameId(game.contentId)} (${failureCodeOf(cause)})`,
            );
        }
        return null;
    }
}

async function requestReviews(
    atoms: ReviewAtoms,
    request: RequestReviewsCall,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    const listing = await ownGamesOfSources(atoms, undefined, signal);
    if (!listing) return error("tooSlow");
    const named = request.games.map((id) => ({
        id,
        game: listing.games.find((game) => shortGameId(game.contentId) === id),
    }));
    const states = await settledStates(
        named.flatMap(({ game }) => (game ? [game] : [])),
        signal,
    );
    const open = named.flatMap(({ game }) => {
        const state = game && states.get(game.contentId);
        return game && state !== "reviewed" && state !== "skipped" ? [game] : [];
    });
    const requestedAt = Date.now();
    const added = await Promise.all(
        open.map(async (game): Promise<ReviewRequest> => {
            const { sourceId, contentId } = game;
            const identity = await requestIdentity(game, signal);
            return { sourceId, contentId, requestedAt, ...(identity ? { identity } : {}) };
        }),
    );
    // Nothing is queued for a call that was stopped: its answer reaches nobody.
    if (signal.aborted) return error("tooSlow");

    const waiting = atoms.get(reviewRequestsAtom);
    const before = new Set(waiting.map(reviewRequestKey));
    const next = withReviewRequests(waiting, added);
    const after = new Set(next.map(reviewRequestKey));
    if (next.length > waiting.length) {
        atoms.set(reviewRequestsAtom, next);
        // Starts a reviewer that has not started yet (Studio opened a moment ago).
        atoms.set(backgroundReviewTriggerAtom, (n) => n + 1);
    }

    const lines = named.map(({ id, game }) => {
        if (!game) return `- [${id}]: not found among the player's own games`;
        const state = states.get(game.contentId);
        if (state === "reviewed") return gameLine(game, "already reviewed; read_game reads it");
        if (state === "skipped") return gameLine(game, SKIPPED_REASON);
        const key = reviewRequestKey(game);
        if (before.has(key)) return gameLine(game, "already requested; it waits");
        if (after.has(key)) return gameLine(game, "requested");
        return gameLine(game, `not requested: ${MAX_REVIEW_REQUESTS} requested games already wait`);
    });
    const text = [...lines, ...listingNotes(listing), reviewerLine(atoms)].join("\n");
    return ok(text);
}

/**
 * The Coach's two review tools: which own games have no review and why, and the
 * request for one. A store of reviews that cannot be read is its own error, and nothing is queued.
 */
export async function answerReviewTool(
    atoms: ReviewAtoms,
    request: UnreviewedGamesCall | RequestReviewsCall,
    signal: AbortSignal,
): Promise<PersonalToolOutcome> {
    try {
        return request.kind === "unreviewedGames"
            ? await unreviewedGames(atoms, request, signal)
            : await requestReviews(atoms, request, signal);
    } catch (cause) {
        if (cause instanceof ReviewCacheCommandError) {
            return error("reviewsUnavailable");
        }
        throw cause;
    }
}
