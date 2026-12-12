import type { Color } from "chessops";
import type { createStore } from "jotai";
import type {
    DatabaseHandle,
    EngineOption,
    GameAnalysis,
    GameListQuery,
    GameSheetWrite,
    NormalizedGame,
    PutGameSummaryInput,
    QueryResponse,
    ReconcileSourceResult,
    ReviewCacheCounts,
    SeenGameInput,
} from "@/bindings";
import { normalizeEngineOptions } from "@/components/engines/engineOptions";
import { ReviewCacheCommandError, reviewCacheErrorCode } from "@/platform/coach";
import { subscribeDatabaseWrites } from "@/platform/databaseWrites";
import { normalizeError, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
    activeUserReportsAtom,
    type BackgroundReviewNameSuggestion,
    type BackgroundReviewPhase,
    backgroundReviewPausedAtom,
    backgroundReviewResumeAtom,
    backgroundReviewSettingsAtom,
    type BackgroundReviewSourceStatus,
    type BackgroundReviewState,
    backgroundReviewStateAtom,
    backgroundReviewTriggerAtom,
    enginesAtom,
    fileWorkspaceAtom,
    INITIAL_BACKGROUND_REVIEW_STATE,
    ownGamesIdentityAtom,
    reportSettingsAtom,
    sessionsAtom,
} from "@/state/atoms";
import {
    BACKGROUND_REVIEW_STARTUP_DELAY_MS,
    type BackgroundReviewSettings,
} from "@/state/backgroundReviewSettings";
import {
    classifyOwnSides,
    effectiveOwnNames,
    markedGameSourceKey,
    type OwnGamesIdentity,
} from "@/state/ownGamesIdentity";
import {
    readRepertoireIndex,
    refreshRepertoireIndex,
    type RepertoireSnapshot,
} from "@/state/repertoireIndex";
import { pickReportEngine, type ReportGoMode, type ReportSettings } from "@/state/reportSettings";
import { getMainLine, isNoOpeningFound, openingLineFens, parsePGN } from "@/utils/chess";
import {
    type Engine,
    type EngineSettings,
    type LocalEngine,
    withWinDrawLoss,
} from "@/utils/engines";
import { type DerivedReport, deriveReport, REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { capabilityKey } from "@/utils/pathCapabilities";
import type { Session } from "@/utils/session";
import { type TreeState, treeIteratorMainLine } from "@/utils/treeReducer";
import {
    type LoadedGameSources,
    loadGameSources,
    resolveActiveSources,
    type ResolvedReviewSource,
    sessionAccounts,
} from "./gameSources";
import { UnmatchedNameTally } from "./nameSuggestion";
import {
    boundOptionalDisplayText,
    buildFailedGameSummary,
    buildReviewedGameSummary,
    buildSkippedGameSummary,
    buildStoredAnalysisDocument,
    computeAnalysisKeyFromRoot,
    computeGameContentId,
    computeReviewDateKey,
    isWithinReviewWindow,
    MAX_REVIEW_MAINLINE_PLIES,
    MAX_STORED_GAME_TIME_BYTES,
    MIN_REVIEW_MAINLINE_PLIES,
    parseUsableStoredAnalysis,
} from "./reviewDocuments";
import { buildGameSheet, GAME_SHEET_VERSION, type SheetAnalysisSource } from "./gameSheet";
import { shortGameId } from "./gamesDigest";
import { reviewGameFacts } from "./reviewGameFacts";

export const BACKGROUND_REVIEW_TAB = "background-review";
export const BACKGROUND_ANALYSIS_GO_MODE: ReportGoMode = { t: "Time", c: 500 };
export const BACKGROUND_MAX_HASH_MIB = 128;
export const AFTER_ENGINE_GAME_DELAY_MS = 2_000;
export const IDLE_POLL_INTERVAL_MS = 10 * 60 * 1000;
export const LISTING_PAGE_SIZE = 100;
export const MAX_LISTING_GAMES = 5_000;
export const NO_ENGINE_BATCH_SIZE = 5;
const MAX_CONSECUTIVE_ENGINE_FAILURES = 3;

export interface BackgroundReviewerStore {
    getSettings(): BackgroundReviewSettings;
    getPaused(): boolean;
    getActiveUserReports(): number;
    getReportSettings(): ReportSettings;
    getEngines(): readonly Engine[] | null | undefined;
    getIdentity(): OwnGamesIdentity;
    getSessions(): readonly Session[];
    getState(): BackgroundReviewState;
    setState(state: BackgroundReviewState): void;
    subscribe(listener: () => void): () => void;
    subscribeResume(listener: () => void): () => void;
    subscribeTrigger(listener: () => void): () => void;
}

export interface BackgroundReviewerNative {
    listSources(): Promise<LoadedGameSources>;
    getGames(
        database: DatabaseHandle,
        query: GameListQuery,
        options?: { signal?: AbortSignal },
    ): Promise<QueryResponse<NormalizedGame[]>>;
    getDbGame(
        database: DatabaseHandle,
        gameId: number,
        options?: { signal?: AbortSignal },
    ): Promise<NormalizedGame | null>;
    prepareAnalysis(tab: string, options?: { signal?: AbortSignal }): Promise<string>;
    analyzeGame(
        id: string,
        tab: string,
        engine: LocalEngine["handle"],
        engineId: string,
        goMode: ReportGoMode,
        options: {
            fen: string;
            moves: string[];
            annotateNovelties: boolean;
            referenceDb: DatabaseHandle | null;
        },
        uciOptions: EngineOption[],
    ): Promise<GameAnalysis>;
    cancelAnalysis(id: string): Promise<void>;
    reconcileSource(
        sourceId: string,
        rulesVersion: number,
        sheetVersion: number,
        seen: SeenGameInput[],
        listingComplete: boolean,
    ): Promise<ReconcileSourceResult>;
    pruneSources(activeSourceIds: string[], rulesVersion: number): Promise<ReviewCacheCounts>;
    getAnalysis(analysisKey: string, rulesVersion: number): Promise<string | null>;
    putAnalysis(analysisKey: string, rulesVersion: number, document: string): Promise<void>;
    putGameSummary(input: PutGameSummaryInput): Promise<ReviewCacheCounts>;
    reportInvalid(
        kind: "analysis" | "gameSummary",
        key: string,
        sourceId: string | null,
    ): Promise<void>;
    readRepertoireSnapshot(): Promise<RepertoireSnapshot | null>;
    /**
     * The name of the deepest named position of a line (`get_opening_from_fens`), or `null` when
     * no position is named (`NoOpeningFound`, the normal answer for an unusual opening).
     */
    getOpeningName(fens: string[]): Promise<string | null>;
    subscribeDatabaseWrites(listener: () => void): () => void;
    parsePgn(
        pgn: string,
        initialFen?: string,
        options?: { signal?: AbortSignal },
    ): Promise<TreeState>;
}

export interface BackgroundReviewerTimers {
    now(): Date;
    setTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout>;
    clearTimeout(id: ReturnType<typeof setTimeout>): void;
    yieldToUi(): Promise<void>;
}

export interface BackgroundReviewerOptions {
    startupDelayMs?: number;
    afterEngineGameDelayMs?: number;
    idlePollIntervalMs?: number;
    listingPageSize?: number;
    maxListingGames?: number;
    noEngineBatchSize?: number;
}

/**
 * Normalizes engine UCI options for background review (O7): keeps the engine's own options,
 * forces `Threads` to `1`, caps `Hash` at `128` MiB, and switches `UCI_ShowWDL` on
 * (`withWinDrawLoss`).
 */
export function buildBackgroundEngineOptions(
    settings: EngineSettings | null | undefined,
): EngineOption[] {
    const normalized = normalizeEngineOptions(settings ?? []);
    const result: EngineOption[] = [];
    let hasThreads = false;
    let hasHash = false;

    for (const option of normalized) {
        const lower = option.name.toLowerCase();
        if (lower === "threads") {
            if (!hasThreads) {
                result.push({ type: "string", name: option.name, value: "1" });
                hasThreads = true;
            }
            continue;
        }
        if (lower === "hash") {
            if (!hasHash) {
                const rawVal = option.type === "string" ? option.value : "";
                const parsed = Number(rawVal);
                const capped =
                    Number.isFinite(parsed) && parsed > 0
                        ? Math.min(Math.floor(parsed), BACKGROUND_MAX_HASH_MIB)
                        : BACKGROUND_MAX_HASH_MIB;
                result.push({ type: "string", name: option.name, value: String(capped) });
                hasHash = true;
            }
            continue;
        }
        result.push(option);
    }

    if (!hasThreads) {
        result.push({ type: "string", name: "Threads", value: "1" });
    }
    if (!hasHash) {
        result.push({ type: "string", name: "Hash", value: String(BACKGROUND_MAX_HASH_MIB) });
    }
    return withWinDrawLoss(result);
}

/**
 * Full identity fingerprint for a selected local engine: includes immutable id, binary handle
 * identity (so an in-place upgrade counts as a change), display name, and effective UCI options.
 */
function engineFingerprint(engine: LocalEngine | null): string | null {
    if (!engine) return null;
    let handleKey: string;
    try {
        handleKey = capabilityKey(engine.handle);
    } catch {
        handleKey = JSON.stringify(engine.handle);
    }
    return JSON.stringify([
        engine.id,
        handleKey,
        engine.name,
        buildBackgroundEngineOptions(engine.settings),
    ]);
}

/** What a pass reads from the store once, when it starts (the engine is tracked on its own). */
interface PassInputs {
    identity: OwnGamesIdentity;
    sessions: readonly Session[];
    ownNames: ReadonlySet<string>;
    includeOlderGames: boolean;
    fingerprint: string;
}

/**
 * Fingerprint of what decides which games a pass reviews: the effective own names, the sources
 * marked by hand, the account sources switched off, the accounts the source catalog looks
 * databases up by, and whether older games count. It is built from what the pass itself computes
 * with, so the order of an entry list or a session field no pass reads (a credential handle,
 * account statistics, `updatedAt`) never changes it.
 */
function passInputsFingerprint(
    identity: OwnGamesIdentity,
    sessions: readonly Session[],
    ownNames: ReadonlySet<string>,
    includeOlderGames: boolean,
): string {
    return JSON.stringify([
        Array.from(ownNames).sort(),
        identity.sources.map(markedGameSourceKey).sort(),
        identity.excluded.map(markedGameSourceKey).sort(),
        sessionAccounts(sessions)
            .map(({ site, username }) => `${site}:${username}`)
            .sort(),
        includeOlderGames,
    ]);
}

export function isCancelledError(error: unknown): boolean {
    if (error instanceof ReviewCacheCommandError) {
        return error.code === "cancelled";
    }
    if (error instanceof DOMException && error.name === "AbortError") {
        return true;
    }
    return normalizeError(error).category === "cancelled";
}

function isEngineRetiredError(error: unknown): boolean {
    return normalizeError(error).backendCategory === "engine-retired";
}

function failureCodeOf(error: unknown): string {
    if (error instanceof ReviewCacheCommandError) {
        return error.code;
    }
    const normalized = normalizeError(error);
    return normalized.backendCategory ?? normalized.category;
}

/**
 * One line when a game's sheet cannot be built (step 4b L3): the game's identifier, the failure
 * code and the error's kind (such as `GameSheetTooLargeError`); never the game's text or names.
 */
function logSheetBuildFailure(contentId: string, error: unknown): void {
    const kind = error instanceof Error ? `, ${error.name}` : "";
    warnSafely(
        `background reviewer: game sheet could not be built for ${shortGameId(contentId)} (${failureCodeOf(error)}${kind})`,
    );
}

type OpeningLookup =
    | { status: "ok"; name: string | null }
    | { status: "failed"; error: unknown }
    | { status: "cancelled" };

function logDocumentBuildFailure(kind: "skipped" | "analysis" | "reviewed", error: unknown): void {
    const code = failureCodeOf(error);
    const { message } = normalizeError(error);
    warnSafely(`background reviewer: failed to build ${kind} document (${code}): ${message}`);
}

type CacheErrorAction = "cancelled" | "storeUnavailable" | "gameError";

function classifyCacheError(error: unknown): CacheErrorAction {
    const code = reviewCacheErrorCode(error);
    if (code === "cancelled") return "cancelled";
    if (code === "tooLarge" || code === "invalidInput") return "gameError";
    return "storeUnavailable";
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
    | { status: "failed"; code: string; error: unknown; unreadableRows: number };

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
            ...(options.playerName !== undefined ? { playerName: options.playerName } : {}),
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
                    ...(options.playerName !== undefined ? { playerName: options.playerName } : {}),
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
                return { status: "failed", code: lastErrorCode, error: lastError, unreadableRows };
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

interface ListedOwnGame {
    contentId: string;
    rowNumber: number;
    userSide: Color;
    game: NormalizedGame;
}

type ListingOutcome =
    | {
          status: "ok";
          ownGames: ListedOwnGame[];
          listingComplete: boolean;
          unreadableRows: number;
          unmatchedGames: number;
          nameSuggestion: BackgroundReviewNameSuggestion | null;
      }
    | { status: "cancelled" }
    | { status: "failed"; code: string; unreadableRows: number };

type GameOutcome =
    | { status: "done"; usedEngine: boolean }
    | { status: "stop" }
    | { status: "retryLater" }
    | { status: "sourceFailed"; code: string };

export class BackgroundReviewer {
    private readonly startupDelayMs: number;
    private readonly afterEngineGameDelayMs: number;
    private readonly idlePollIntervalMs: number;
    private readonly listingPageSize: number;
    private readonly maxListingGames: number;
    private readonly noEngineBatchSize: number;

    private disposed = false;
    private started = false;
    private runToken = 0;
    private activeRunPromise: Promise<void> | null = null;
    private activeAbort: AbortController | null = null;
    private activeOperationId: string | null = null;
    private activeEngineFingerprint: string | null = null;
    /** Fingerprint of the inputs the running pass started with; `null` while no pass has read them. */
    private activePassInputsFingerprint: string | null = null;
    private lastSelectedEngineFingerprint: string | null = null;
    private pendingPassRequested = false;
    private consecutiveEngineFailures = 0;
    private engineFailed = false;
    private storeUnavailable = false;
    private pendingTimer: ReturnType<typeof setTimeout> | null = null;
    private unsubscribers: (() => void)[] = [];

    constructor(
        private readonly store: BackgroundReviewerStore,
        private readonly native: BackgroundReviewerNative,
        private readonly timers: BackgroundReviewerTimers,
        options: BackgroundReviewerOptions = {},
    ) {
        this.startupDelayMs = options.startupDelayMs ?? BACKGROUND_REVIEW_STARTUP_DELAY_MS;
        this.afterEngineGameDelayMs = options.afterEngineGameDelayMs ?? AFTER_ENGINE_GAME_DELAY_MS;
        this.idlePollIntervalMs = options.idlePollIntervalMs ?? IDLE_POLL_INTERVAL_MS;
        this.listingPageSize = options.listingPageSize ?? LISTING_PAGE_SIZE;
        this.maxListingGames = options.maxListingGames ?? MAX_LISTING_GAMES;
        this.noEngineBatchSize = options.noEngineBatchSize ?? NO_ENGINE_BATCH_SIZE;
    }

    start(): void {
        if (this.started || this.disposed) return;
        this.started = true;
        this.lastSelectedEngineFingerprint = engineFingerprint(this.pickCurrentEngine());

        this.unsubscribers.push(
            this.store.subscribe(() => this.onStoreChanged()),
            this.store.subscribeResume(() => this.onResumeRequested()),
            this.store.subscribeTrigger(() => this.requestPassNow()),
            this.native.subscribeDatabaseWrites(() => this.requestPassNow()),
        );

        this.syncBlockedPhase();
        if (this.startupDelayMs <= 0) {
            this.requestPassNow();
        } else {
            this.scheduleNextPass(this.startupDelayMs);
        }
    }

    async dispose(): Promise<void> {
        if (this.disposed) return;
        this.disposed = true;
        this.pendingPassRequested = false;
        this.clearTimer();
        for (const unsub of this.unsubscribers) unsub();
        this.unsubscribers = [];
        await this.stopActiveRun();
    }

    /** Exposed for deterministic tests and Coach page trigger. */
    requestPassNow(): void {
        if (this.disposed || !this.started) return;
        if (this.getBlockedPhase() !== null) {
            this.syncBlockedPhase();
            return;
        }
        if (this.activeRunPromise) {
            this.pendingPassRequested = true;
            return;
        }
        this.clearTimer();
        this.launchPass();
    }

    /** Wait for any currently running pass (and any queued follow-up) to finish. */
    async waitForIdle(): Promise<void> {
        while (this.activeRunPromise) {
            await this.activeRunPromise;
        }
    }

    private pickCurrentEngine(): LocalEngine | null {
        return pickReportEngine(this.store.getReportSettings().engine, this.store.getEngines());
    }

    private readPassInputs(): PassInputs {
        const identity = this.store.getIdentity();
        const sessions = this.store.getSessions();
        const ownNames = effectiveOwnNames(identity.names, sessions);
        const includeOlderGames = this.store.getSettings().includeOlderGames;
        return {
            identity,
            sessions,
            ownNames,
            includeOlderGames,
            fingerprint: passInputsFingerprint(identity, sessions, ownNames, includeOlderGames),
        };
    }

    private getBlockedPhase(): BackgroundReviewPhase | null {
        if (!this.store.getSettings().enabled) return "off";
        if (this.storeUnavailable) return "storeUnavailable";
        if (this.store.getPaused()) return "paused";
        if (this.engineFailed) return "engineFailed";
        if (this.store.getActiveUserReports() > 0) return "waitingForUserReport";
        if (this.pickCurrentEngine() === null) return "noEngine";
        return null;
    }

    private syncBlockedPhase(): void {
        const blocked = this.getBlockedPhase();
        const prev = this.store.getState();
        if (blocked !== null) {
            if (prev.phase !== blocked || prev.currentGame !== null) {
                this.store.setState({ ...prev, phase: blocked, currentGame: null });
            }
        } else if (
            prev.phase === "off" ||
            prev.phase === "paused" ||
            prev.phase === "noEngine" ||
            prev.phase === "waitingForUserReport" ||
            prev.phase === "engineFailed"
        ) {
            this.store.setState({ ...prev, phase: "idle", currentGame: null });
        }
    }

    private onResumeRequested(): void {
        if (this.disposed) return;
        if (this.engineFailed) {
            this.engineFailed = false;
            this.consecutiveEngineFailures = 0;
        }
        this.syncBlockedPhase();
        this.requestPassNow();
    }

    private onStoreChanged(): void {
        if (this.disposed) return;

        const currentEngineFp = engineFingerprint(this.pickCurrentEngine());
        const engineChanged = currentEngineFp !== this.lastSelectedEngineFingerprint;
        if (engineChanged) {
            this.lastSelectedEngineFingerprint = currentEngineFp;
            if (this.engineFailed) {
                this.engineFailed = false;
                this.consecutiveEngineFailures = 0;
            }
        }

        const blocked = this.getBlockedPhase();
        const runningEngineRemovedOrChanged =
            this.activeRunPromise !== null &&
            this.activeEngineFingerprint !== null &&
            this.activeEngineFingerprint !== currentEngineFp;

        // A pass reads its inputs once, when it starts, and can run for hours. A change of them
        // must not wait for it to finish: the pass stops and a new one starts with the new choice.
        // The game under analysis is cancelled without a record and analysed again.
        const runningInputsChanged =
            this.activeRunPromise !== null &&
            this.activePassInputsFingerprint !== null &&
            this.activePassInputsFingerprint !== this.readPassInputs().fingerprint;

        if (blocked !== null || runningEngineRemovedOrChanged || runningInputsChanged) {
            this.clearTimer();
            this.pendingPassRequested = false;
            void this.stopActiveRun().then(() => {
                if (this.disposed) return;
                this.syncBlockedPhase();
                if (this.getBlockedPhase() === null) {
                    this.launchPass();
                }
            });
            return;
        }

        this.syncBlockedPhase();
        if (this.activeRunPromise !== null) {
            this.pendingPassRequested = true;
        } else {
            this.requestPassNow();
        }
    }

    private clearTimer(): void {
        if (this.pendingTimer !== null) {
            this.timers.clearTimeout(this.pendingTimer);
            this.pendingTimer = null;
        }
    }

    private scheduleNextPass(delayMs: number): void {
        if (this.disposed) return;
        this.clearTimer();
        this.pendingTimer = this.timers.setTimeout(() => {
            this.pendingTimer = null;
            this.requestPassNow();
        }, delayMs);
    }

    private async stopActiveRun(): Promise<void> {
        this.runToken += 1;
        const abort = this.activeAbort;
        this.activeAbort = null;
        if (abort) abort.abort();
        // The pass this call stops. Read before the first `await`: the pass can end, and another
        // one start, while the cancellation below is still being confirmed.
        const running = this.activeRunPromise;

        const opId = this.activeOperationId;
        this.activeOperationId = null;
        if (opId !== null) {
            try {
                await this.native.cancelAnalysis(opId);
            } catch (error) {
                if (!isCancelledError(error)) {
                    warnSafely(`background reviewer: cancelAnalysis failed: ${String(error)}`);
                }
            }
        }

        if (running) {
            await running;
        }
    }

    private isTokenCurrent(token: number): boolean {
        return !this.disposed && token === this.runToken && !this.storeUnavailable;
    }

    private launchPass(): void {
        if (this.disposed || this.activeRunPromise) return;
        this.pendingPassRequested = false;
        const token = ++this.runToken;
        const abort = new AbortController();
        this.activeAbort = abort;

        let run: Promise<void> | null = null;
        run = (async () => {
            try {
                await this.runPass(token, abort.signal);
            } catch (error) {
                warnSafely(`background reviewer: unexpected pass failure: ${String(error)}`);
                if (this.isTokenCurrent(token)) {
                    this.finishPassToIdle(token);
                }
            } finally {
                if (this.activeRunPromise === run) {
                    this.activeRunPromise = null;
                    this.activeEngineFingerprint = null;
                    this.activePassInputsFingerprint = null;
                }
                if (this.activeAbort === abort) {
                    this.activeAbort = null;
                }
            }

            // If another pass was requested while this one ran, start it immediately instead of
            // sleeping for the 10-minute idle poll interval.
            if (
                this.pendingPassRequested &&
                !this.disposed &&
                this.activeRunPromise === null &&
                this.getBlockedPhase() === null
            ) {
                this.clearTimer();
                this.launchPass();
            }
        })();
        this.activeRunPromise = run;
    }

    private finishPassToIdle(token: number): void {
        if (!this.isTokenCurrent(token)) return;
        const blocked = this.getBlockedPhase();
        if (blocked !== null) {
            this.syncBlockedPhase();
            return;
        }
        this.updateState({ phase: "idle", currentGame: null }, token);
        if (!this.pendingPassRequested) {
            this.scheduleNextPass(this.idlePollIntervalMs);
        }
    }

    private async sleepCancellable(ms: number, token: number): Promise<boolean> {
        if (ms <= 0) return this.isTokenCurrent(token);
        return new Promise<boolean>((resolve) => {
            let settled = false;
            const finish = (ok: boolean) => {
                if (settled) return;
                settled = true;
                resolve(ok);
            };
            const timer = this.timers.setTimeout(() => finish(this.isTokenCurrent(token)), ms);
            const signal = this.activeAbort?.signal;
            if (signal) {
                if (signal.aborted) {
                    this.timers.clearTimeout(timer);
                    finish(false);
                    return;
                }
                signal.addEventListener(
                    "abort",
                    () => {
                        this.timers.clearTimeout(timer);
                        finish(false);
                    },
                    { once: true },
                );
            }
        });
    }

    private updateState(patch: Partial<BackgroundReviewState>, token: number): void {
        if (!this.isTokenCurrent(token)) return;
        const prev = this.store.getState();
        this.store.setState({ ...prev, ...patch });
    }

    private markStoreUnavailable(): void {
        this.storeUnavailable = true;
        this.pendingPassRequested = false;
        this.runToken += 1;
        const prev = this.store.getState();
        this.store.setState({
            ...prev,
            phase: "storeUnavailable",
            currentGame: null,
        });
    }

    private markEngineFailed(): void {
        this.engineFailed = true;
        this.pendingPassRequested = false;
        this.runToken += 1;
        const prev = this.store.getState();
        this.store.setState({
            ...prev,
            phase: "engineFailed",
            currentGame: null,
        });
    }

    private async runPass(token: number, signal: AbortSignal): Promise<void> {
        const blocked = this.getBlockedPhase();
        if (blocked !== null) {
            this.syncBlockedPhase();
            return;
        }
        const initialEngine = this.pickCurrentEngine();
        if (!initialEngine) {
            this.syncBlockedPhase();
            return;
        }
        this.activeEngineFingerprint = engineFingerprint(initialEngine);
        this.updateState({ phase: "lookingForGames", currentGame: null }, token);

        // Read once: a later change of any of it restarts the pass through `onStoreChanged`.
        const inputs = this.readPassInputs();
        this.activePassInputsFingerprint = inputs.fingerprint;

        let sourceData: Awaited<ReturnType<BackgroundReviewerNative["listSources"]>>;
        try {
            sourceData = await this.native.listSources();
        } catch (error) {
            if (!this.isTokenCurrent(token)) return;
            if (!isCancelledError(error)) {
                warnSafely(`background reviewer: listSources failed: ${String(error)}`);
            }
            this.finishPassToIdle(token);
            return;
        }
        if (!this.isTokenCurrent(token)) return;

        const resolvedSources = resolveActiveSources({
            collectionsSupported: sourceData.collectionsSupported,
            collections: sourceData.collections,
            databases: sourceData.databases,
            unread: sourceData.unread,
            sessions: inputs.sessions,
            identity: inputs.identity,
        });

        const nextSourceStatuses: Record<string, BackgroundReviewSourceStatus> = {};
        for (const missingId of resolvedSources.missing) {
            nextSourceStatuses[missingId] = { kind: "missing" };
        }

        // Always prune dropped sources (including when allKnownSourceIds is empty) so dropped
        // sources' summaries are deleted and counts are refreshed.
        try {
            const counts = await this.native.pruneSources(
                resolvedSources.allKnownSourceIds,
                REVIEW_RULES_VERSION,
            );
            if (!this.isTokenCurrent(token)) return;
            this.updateState(
                {
                    reviewedCount: counts.reviewed,
                    failedCount: counts.failed,
                    sources: nextSourceStatuses,
                },
                token,
            );
        } catch (error) {
            const action = classifyCacheError(error);
            if (action === "storeUnavailable") {
                this.markStoreUnavailable();
                return;
            }
            if (!this.isTokenCurrent(token)) return;
            if (action === "cancelled") {
                this.finishPassToIdle(token);
                return;
            }
            warnSafely(
                `background reviewer: pruneSources rejected (${reviewCacheErrorCode(error)})`,
            );
            this.updateState({ sources: nextSourceStatuses }, token);
        }

        if (resolvedSources.resolved.length === 0) {
            this.finishPassToIdle(token);
            return;
        }

        let repertoireSnapshot: RepertoireSnapshot | null = null;
        try {
            repertoireSnapshot = await this.native.readRepertoireSnapshot();
        } catch {
            repertoireSnapshot = null;
        }
        if (!this.isTokenCurrent(token)) return;

        for (const source of resolvedSources.resolved) {
            if (!this.isTokenCurrent(token)) return;

            this.updateState({ phase: "lookingForGames", currentGame: null }, token);
            const listing = await this.listSource(source.database, inputs.ownNames, token, signal);
            if (!this.isTokenCurrent(token)) return;
            if (listing.status === "cancelled") {
                this.finishPassToIdle(token);
                return;
            }

            if (listing.status === "failed") {
                nextSourceStatuses[source.sourceId] = {
                    kind: "failed",
                    code: listing.code,
                    unreadableRows: listing.unreadableRows,
                };
                this.updateState({ sources: { ...nextSourceStatuses } }, token);
                continue;
            }

            let reconcile: ReconcileSourceResult;
            try {
                reconcile = await this.native.reconcileSource(
                    source.sourceId,
                    REVIEW_RULES_VERSION,
                    GAME_SHEET_VERSION,
                    listing.ownGames.map((g) => ({
                        contentId: g.contentId,
                        rowNumber: g.rowNumber,
                        ...reviewGameFacts(g.game, g.userSide),
                    })),
                    listing.listingComplete,
                );
            } catch (error) {
                const action = classifyCacheError(error);
                if (action === "storeUnavailable") {
                    this.markStoreUnavailable();
                    return;
                }
                if (!this.isTokenCurrent(token)) return;
                if (action === "cancelled") {
                    this.finishPassToIdle(token);
                    return;
                }
                nextSourceStatuses[source.sourceId] = {
                    kind: "failed",
                    code: failureCodeOf(error),
                    unreadableRows: listing.unreadableRows,
                };
                this.updateState({ sources: { ...nextSourceStatuses } }, token);
                continue;
            }
            if (!this.isTokenCurrent(token)) return;

            nextSourceStatuses[source.sourceId] = {
                kind: "ok",
                unreadableRows: listing.unreadableRows,
                unmatchedGames: listing.unmatchedGames,
                ...(listing.nameSuggestion ? { nameSuggestion: listing.nameSuggestion } : {}),
            };
            this.updateState(
                {
                    reviewedCount: reconcile.counts.reviewed,
                    failedCount: reconcile.counts.failed,
                    sources: { ...nextSourceStatuses },
                },
                token,
            );

            // Build work queue: pending games inside the review window.
            const listedById = new Map(listing.ownGames.map((g) => [g.contentId, g]));
            const now = this.timers.now();
            const workQueue: { item: ListedOwnGame; priorFailedAttempts: number }[] = [];
            for (const pending of reconcile.pending) {
                const listed = listedById.get(pending.contentId);
                if (!listed) continue;
                const dateKey = computeReviewDateKey(listed.game.date);
                if (!isWithinReviewWindow(dateKey, inputs.includeOlderGames, now)) continue;
                workQueue.push({
                    item: listed,
                    priorFailedAttempts: pending.priorFailedAttempts,
                });
            }

            let noEngineSinceYield = 0;
            for (let idx = 0; idx < workQueue.length; idx++) {
                if (!this.isTokenCurrent(token)) return;
                const currentEngine = this.pickCurrentEngine();
                if (!currentEngine) {
                    this.syncBlockedPhase();
                    return;
                }
                this.activeEngineFingerprint = engineFingerprint(currentEngine);

                const { item, priorFailedAttempts } = workQueue[idx];
                this.updateState(
                    {
                        phase: "reviewing",
                        currentGame: {
                            white: item.game.white,
                            black: item.game.black,
                            date: item.game.date ?? null,
                            completedInPass: idx,
                            totalInPass: workQueue.length,
                        },
                    },
                    token,
                );

                const outcome = await this.processOneGame(
                    source,
                    item,
                    priorFailedAttempts,
                    currentEngine,
                    repertoireSnapshot,
                    token,
                    signal,
                );
                if (!this.isTokenCurrent(token)) return;

                if (outcome.status === "stop") {
                    return;
                }
                if (outcome.status === "retryLater") {
                    this.finishPassToIdle(token);
                    return;
                }
                if (outcome.status === "sourceFailed") {
                    nextSourceStatuses[source.sourceId] = {
                        kind: "failed",
                        code: outcome.code,
                        unreadableRows: listing.unreadableRows,
                    };
                    this.updateState({ sources: { ...nextSourceStatuses } }, token);
                    break;
                }

                if (outcome.usedEngine) {
                    noEngineSinceYield = 0;
                    const ok = await this.sleepCancellable(this.afterEngineGameDelayMs, token);
                    if (!ok) return;
                } else {
                    noEngineSinceYield += 1;
                    if (noEngineSinceYield >= this.noEngineBatchSize) {
                        noEngineSinceYield = 0;
                        await this.timers.yieldToUi();
                        if (!this.isTokenCurrent(token)) return;
                    }
                }
            }
        }

        if (!this.isTokenCurrent(token)) return;
        this.updateState({ sources: { ...nextSourceStatuses } }, token);
        this.finishPassToIdle(token);
    }

    private async listSource(
        database: DatabaseHandle,
        ownNames: ReadonlySet<string>,
        token: number,
        signal: AbortSignal,
    ): Promise<ListingOutcome> {
        const ownGames: ListedOwnGame[] = [];
        const seenIds = new Set<string>();
        const unmatched = new UnmatchedNameTally();

        const outcome = await walkSourceListing(
            database,
            this.native,
            async (game): Promise<"continue" | "stop"> => {
                const userSide = classifyOwnSides(game.white, game.black, ownNames);
                // A game whose two players both carry one of the user's names has no side to
                // review, and no name the user could add would change that: it is skipped
                // without counting as unmatched.
                if (userSide === "both") return "continue";
                if (userSide === "none") {
                    unmatched.addGame(game.white, game.black);
                    return "continue";
                }
                const contentId = await computeGameContentId(game);
                if (seenIds.has(contentId)) return "continue";
                seenIds.add(contentId);
                ownGames.push({
                    contentId,
                    rowNumber: game.id,
                    userSide,
                    game,
                });
                return "continue";
            },
            {
                pageSize: this.listingPageSize,
                maxGames: this.maxListingGames,
                signal,
                isCancelled: () => !this.isTokenCurrent(token),
            },
        );

        if (outcome.status === "cancelled") {
            return { status: "cancelled" };
        }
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
            listingComplete: outcome.listingComplete,
            unreadableRows: outcome.unreadableRows,
            unmatchedGames: unmatched.games,
            nameSuggestion: unmatched.suggestion(),
        };
    }

    private async storeFailedSummary(
        source: ResolvedReviewSource,
        item: ListedOwnGame,
        code: string,
        attempts: number,
        token: number,
    ): Promise<"ok" | "stop" | "retryLater"> {
        const failedDoc = buildFailedGameSummary({
            code,
            attempts,
            rulesVersion: REVIEW_RULES_VERSION,
        });
        const input: PutGameSummaryInput = {
            sourceId: source.sourceId,
            contentId: item.contentId,
            state: "failed",
            rulesVersion: REVIEW_RULES_VERSION,
            dateKey: computeReviewDateKey(item.game.date),
            gameTime: boundOptionalDisplayText(item.game.time, MAX_STORED_GAME_TIME_BYTES),
            timeClass: null,
            userSide: item.userSide,
            rowNumberHint: item.rowNumber,
            failedAttempts: attempts,
            document: JSON.stringify(failedDoc),
            ...reviewGameFacts(item.game, item.userSide),
        };
        try {
            const counts = await this.native.putGameSummary(input);
            if (!this.isTokenCurrent(token)) return "stop";
            this.updateState({ reviewedCount: counts.reviewed, failedCount: counts.failed }, token);
            return "ok";
        } catch (error) {
            const action = classifyCacheError(error);
            if (action === "storeUnavailable") {
                this.markStoreUnavailable();
                return "stop";
            }
            if (!this.isTokenCurrent(token)) return "stop";
            if (action === "cancelled") return "retryLater";
            warnSafely(
                `background reviewer: failed to store failed summary (${reviewCacheErrorCode(error)})`,
            );
            return "ok";
        }
    }

    private async recordGameFailure(
        source: ResolvedReviewSource,
        item: ListedOwnGame,
        code: string,
        attempts: number,
        usedEngine: boolean,
        token: number,
    ): Promise<GameOutcome> {
        const stored = await this.storeFailedSummary(source, item, code, attempts, token);
        if (stored === "stop") return { status: "stop" };
        if (stored === "retryLater") return { status: "retryLater" };
        return { status: "done", usedEngine };
    }

    private async handleGameCacheError(
        error: unknown,
        source: ResolvedReviewSource,
        item: ListedOwnGame,
        priorFailedAttempts: number,
        usedEngine: boolean,
        token: number,
    ): Promise<GameOutcome> {
        const action = classifyCacheError(error);
        if (action === "storeUnavailable") {
            this.markStoreUnavailable();
            return { status: "stop" };
        }
        if (!this.isTokenCurrent(token)) return { status: "stop" };
        if (action === "cancelled") return { status: "retryLater" };
        return this.recordGameFailure(
            source,
            item,
            reviewCacheErrorCode(error),
            priorFailedAttempts + 1,
            usedEngine,
            token,
        );
    }

    /**
     * The opening's name for the main line of `root`. `getOpeningName` already answers a line
     * without a named position (`NoOpeningFound`) as `null`; any other rejection is a failure.
     */
    private async lookUpOpening(root: TreeState["root"], plyCount: number): Promise<OpeningLookup> {
        try {
            const name = await this.native.getOpeningName(
                openingLineFens(root, new Array<number>(plyCount).fill(0)),
            );
            return { status: "ok", name };
        } catch (error) {
            if (isCancelledError(error)) return { status: "cancelled" };
            return { status: "failed", error };
        }
    }

    private async processOneGame(
        source: ResolvedReviewSource,
        item: ListedOwnGame,
        priorFailedAttempts: number,
        engine: LocalEngine,
        repertoireSnapshot: RepertoireSnapshot | null,
        token: number,
        signal: AbortSignal,
    ): Promise<GameOutcome> {
        // 1. Load game and verify content id matches listing.
        let loaded: NormalizedGame | null;
        try {
            loaded = await this.native.getDbGame(source.database, item.rowNumber, { signal });
        } catch (error) {
            if (!this.isTokenCurrent(token)) return { status: "stop" };
            if (isCancelledError(error)) return { status: "retryLater" };
            return { status: "sourceFailed", code: failureCodeOf(error) };
        }
        if (!this.isTokenCurrent(token)) return { status: "stop" };
        if (!loaded) {
            return { status: "done", usedEngine: false };
        }

        const loadedContentId = await computeGameContentId(loaded);
        if (!this.isTokenCurrent(token)) return { status: "stop" };
        if (loadedContentId !== item.contentId) {
            return { status: "done", usedEngine: false };
        }

        // 2. Parse the game.
        let parsed: TreeState;
        try {
            parsed = await this.native.parsePgn(loaded.moves, loaded.fen, { signal });
        } catch (error) {
            if (!this.isTokenCurrent(token)) return { status: "stop" };
            if (isCancelledError(error)) return { status: "retryLater" };
            return this.recordGameFailure(
                source,
                item,
                "parseFailed",
                priorFailedAttempts + 1,
                false,
                token,
            );
        }
        if (!this.isTokenCurrent(token)) return { status: "stop" };

        const mainlineNodes = Array.from(treeIteratorMainLine(parsed.root)).map((e) => e.node);
        const plyCount = Math.max(0, mainlineNodes.length - 1);

        // 3. Check ply bounds (10..=400).
        if (plyCount < MIN_REVIEW_MAINLINE_PLIES || plyCount > MAX_REVIEW_MAINLINE_PLIES) {
            let skippedJson: string;
            try {
                skippedJson = JSON.stringify(
                    buildSkippedGameSummary({
                        plyCount,
                        rulesVersion: REVIEW_RULES_VERSION,
                    }),
                );
            } catch (error) {
                logDocumentBuildFailure("skipped", error);
                return this.recordGameFailure(
                    source,
                    item,
                    "invalidInput",
                    priorFailedAttempts + 1,
                    false,
                    token,
                );
            }
            try {
                const counts = await this.native.putGameSummary({
                    sourceId: source.sourceId,
                    contentId: item.contentId,
                    state: "skipped",
                    rulesVersion: REVIEW_RULES_VERSION,
                    dateKey: computeReviewDateKey(loaded.date),
                    gameTime: boundOptionalDisplayText(loaded.time, MAX_STORED_GAME_TIME_BYTES),
                    timeClass: null,
                    userSide: item.userSide,
                    rowNumberHint: item.rowNumber,
                    failedAttempts: 0,
                    document: skippedJson,
                    ...reviewGameFacts(loaded, item.userSide),
                });
                if (!this.isTokenCurrent(token)) return { status: "stop" };
                this.updateState(
                    { reviewedCount: counts.reviewed, failedCount: counts.failed },
                    token,
                );
                return { status: "done", usedEngine: false };
            } catch (error) {
                return this.handleGameCacheError(
                    error,
                    source,
                    item,
                    priorFailedAttempts,
                    false,
                    token,
                );
            }
        }

        // 4. Look up existing analysis in cache.
        const analysisKey = await computeAnalysisKeyFromRoot(parsed.root);
        if (!this.isTokenCurrent(token)) return { status: "stop" };

        // The analysis the review is built from, and where it came from (the sheet names it).
        let stored: { derived: DerivedReport; source: SheetAnalysisSource } | null = null;
        let usedEngine = false;
        try {
            const cachedRaw = await this.native.getAnalysis(analysisKey, REVIEW_RULES_VERSION);
            if (!this.isTokenCurrent(token)) return { status: "stop" };
            if (cachedRaw !== null) {
                const parsedDoc = parseUsableStoredAnalysis(
                    cachedRaw,
                    mainlineNodes.length,
                    REVIEW_RULES_VERSION,
                );
                if (parsedDoc) {
                    stored = {
                        derived: parsedDoc.derived,
                        source: {
                            engine: parsedDoc.engine,
                            goMode: parsedDoc.goMode,
                            analyzedAt: parsedDoc.analyzedAt,
                        },
                    };
                } else {
                    await this.native.reportInvalid("analysis", analysisKey, null);
                    if (!this.isTokenCurrent(token)) return { status: "stop" };
                }
            }
        } catch (error) {
            return this.handleGameCacheError(
                error,
                source,
                item,
                priorFailedAttempts,
                false,
                token,
            );
        }

        // 5. Run engine analysis when no valid cached analysis exists.
        if (stored === null) {
            let operationId: string;
            try {
                operationId = await this.native.prepareAnalysis(BACKGROUND_REVIEW_TAB, { signal });
            } catch (error) {
                if (!this.isTokenCurrent(token)) return { status: "stop" };
                if (isCancelledError(error) || isEngineRetiredError(error)) {
                    return { status: "retryLater" };
                }
                return this.recordGameFailure(
                    source,
                    item,
                    failureCodeOf(error),
                    priorFailedAttempts + 1,
                    false,
                    token,
                );
            }

            if (!this.isTokenCurrent(token)) {
                try {
                    await this.native.cancelAnalysis(operationId);
                } catch {
                    // Best-effort cleanup of superseded reservation.
                }
                return { status: "stop" };
            }

            this.activeOperationId = operationId;
            usedEngine = true;
            const uciOptions = buildBackgroundEngineOptions(engine.settings);
            let analysisResult: GameAnalysis;
            try {
                analysisResult = await this.native.analyzeGame(
                    operationId,
                    BACKGROUND_REVIEW_TAB,
                    engine.handle,
                    engine.id,
                    BACKGROUND_ANALYSIS_GO_MODE,
                    {
                        fen: parsed.root.fen,
                        moves: getMainLine(parsed.root),
                        annotateNovelties: false,
                        referenceDb: null,
                    },
                    uciOptions,
                );
            } catch (error) {
                if (this.activeOperationId === operationId) {
                    this.activeOperationId = null;
                }
                if (!this.isTokenCurrent(token)) return { status: "stop" };
                if (isCancelledError(error) || isEngineRetiredError(error)) {
                    return { status: "retryLater" };
                }

                this.consecutiveEngineFailures += 1;
                const failedWrite = await this.storeFailedSummary(
                    source,
                    item,
                    failureCodeOf(error),
                    priorFailedAttempts + 1,
                    token,
                );
                if (failedWrite === "stop") return { status: "stop" };
                if (failedWrite === "retryLater") return { status: "retryLater" };

                if (this.consecutiveEngineFailures >= MAX_CONSECUTIVE_ENGINE_FAILURES) {
                    this.markEngineFailed();
                    return { status: "stop" };
                }
                return { status: "done", usedEngine: true };
            }

            if (this.activeOperationId === operationId) {
                this.activeOperationId = null;
            }
            if (!this.isTokenCurrent(token)) {
                return { status: "stop" };
            }

            this.consecutiveEngineFailures = 0;
            const derived = deriveReport(analysisResult.positions, mainlineNodes);
            const analysisSource: SheetAnalysisSource = {
                engine: engine.name,
                goMode: BACKGROUND_ANALYSIS_GO_MODE,
                analyzedAt: this.timers.now().getTime(),
            };
            let analysisJson: string;
            try {
                const analysisDoc = buildStoredAnalysisDocument({
                    derived,
                    engine: analysisSource.engine,
                    goMode: analysisSource.goMode,
                    analyzedAt: analysisSource.analyzedAt,
                    rulesVersion: REVIEW_RULES_VERSION,
                });
                analysisJson = JSON.stringify(analysisDoc);
            } catch (error) {
                logDocumentBuildFailure("analysis", error);
                return this.recordGameFailure(
                    source,
                    item,
                    "invalidInput",
                    priorFailedAttempts + 1,
                    true,
                    token,
                );
            }

            try {
                await this.native.putAnalysis(analysisKey, REVIEW_RULES_VERSION, analysisJson);
                if (!this.isTokenCurrent(token)) return { status: "stop" };
            } catch (error) {
                return this.handleGameCacheError(
                    error,
                    source,
                    item,
                    priorFailedAttempts,
                    true,
                    token,
                );
            }
            stored = { derived, source: analysisSource };
        }
        const { derived, source: analysisSource } = stored;

        // 6. Compute and store reviewed game summary on the driver's private parsed copy.
        let summaryDoc: ReturnType<typeof buildReviewedGameSummary>;
        const timeControls = {
            time_control: loaded.time_control ?? parsed.headers.time_control,
            white_time_control: parsed.headers.white_time_control,
            black_time_control: parsed.headers.black_time_control,
        };
        try {
            summaryDoc = buildReviewedGameSummary({
                game: loaded,
                root: parsed.root,
                headers: timeControls,
                userSide: item.userSide,
                analysisKey,
                derived,
                repertoireSnapshot,
                rulesVersion: REVIEW_RULES_VERSION,
            });
        } catch (error) {
            logDocumentBuildFailure("reviewed", error);
            return this.recordGameFailure(
                source,
                item,
                "invalidInput",
                priorFailedAttempts + 1,
                usedEngine,
                token,
            );
        }

        // 7. The game sheet (step 4b): built from the same game, tree and analysis; a sheet that
        // cannot be built does not fail the game, the summary carries the mark instead.
        const facts = reviewGameFacts(loaded, item.userSide);
        const opening = await this.lookUpOpening(parsed.root, plyCount);
        if (!this.isTokenCurrent(token)) return { status: "stop" };
        if (opening.status === "cancelled") return { status: "retryLater" };
        let sheet: GameSheetWrite = { kind: "failed", sheetVersion: GAME_SHEET_VERSION };
        if (opening.status === "failed") {
            logSheetBuildFailure(item.contentId, opening.error);
        } else {
            try {
                sheet = {
                    kind: "sheet",
                    sheetVersion: GAME_SHEET_VERSION,
                    sheet: buildGameSheet({
                        game: loaded,
                        root: parsed.root,
                        timeControls,
                        userSide: item.userSide,
                        summary: summaryDoc,
                        facts,
                        derived,
                        analysis: analysisSource,
                        analysisKey,
                        repertoireSnapshot,
                        openingName: opening.name,
                    }),
                };
            } catch (error) {
                logSheetBuildFailure(item.contentId, error);
            }
        }

        const summaryInput: PutGameSummaryInput = {
            sourceId: source.sourceId,
            contentId: item.contentId,
            state: "reviewed",
            rulesVersion: REVIEW_RULES_VERSION,
            dateKey: summaryDoc.dateKey,
            gameTime: summaryDoc.time,
            timeClass: summaryDoc.timeClass,
            userSide: summaryDoc.userSide,
            rowNumberHint: item.rowNumber,
            failedAttempts: 0,
            document: JSON.stringify(summaryDoc),
            ...facts,
            sheet,
        };
        try {
            let counts: ReviewCacheCounts;
            try {
                counts = await this.native.putGameSummary(summaryInput);
            } catch (error) {
                // The native side refuses a sheet out of its bounds as invalid input of the sheet
                // only: the summary is written again with the mark.
                if (sheet.kind !== "sheet" || reviewCacheErrorCode(error) !== "invalidInput") {
                    throw error;
                }
                logSheetBuildFailure(item.contentId, error);
                if (!this.isTokenCurrent(token)) return { status: "stop" };
                counts = await this.native.putGameSummary({
                    ...summaryInput,
                    sheet: { kind: "failed", sheetVersion: GAME_SHEET_VERSION },
                });
            }
            if (!this.isTokenCurrent(token)) return { status: "stop" };
            this.updateState({ reviewedCount: counts.reviewed, failedCount: counts.failed }, token);
            return { status: "done", usedEngine };
        } catch (error) {
            return this.handleGameCacheError(
                error,
                source,
                item,
                priorFailedAttempts,
                usedEngine,
                token,
            );
        }
    }
}

type JotaiStore = ReturnType<typeof createStore>;

export function createJotaiBackgroundReviewerStore(atomStore: JotaiStore): BackgroundReviewerStore {
    return {
        getSettings: () => atomStore.get(backgroundReviewSettingsAtom),
        getPaused: () => atomStore.get(backgroundReviewPausedAtom),
        getActiveUserReports: () => atomStore.get(activeUserReportsAtom),
        getReportSettings: () => atomStore.get(reportSettingsAtom),
        getEngines: () => atomStore.get(enginesAtom) ?? null,
        getIdentity: () => atomStore.get(ownGamesIdentityAtom),
        getSessions: () => atomStore.get(sessionsAtom),
        getState: () => atomStore.get(backgroundReviewStateAtom),
        setState: (state) => atomStore.set(backgroundReviewStateAtom, state),
        subscribe: (listener) => {
            const unsubs = [
                atomStore.sub(backgroundReviewSettingsAtom, listener),
                atomStore.sub(backgroundReviewPausedAtom, listener),
                atomStore.sub(activeUserReportsAtom, listener),
                atomStore.sub(reportSettingsAtom, listener),
                atomStore.sub(enginesAtom, listener),
                atomStore.sub(ownGamesIdentityAtom, listener),
                atomStore.sub(sessionsAtom, listener),
            ];
            return () => {
                for (const unsub of unsubs) unsub();
            };
        },
        subscribeResume: (listener) => atomStore.sub(backgroundReviewResumeAtom, listener),
        subscribeTrigger: (listener) => atomStore.sub(backgroundReviewTriggerAtom, listener),
    };
}

export function createProductionBackgroundReviewerNative(
    atomStore: JotaiStore,
): BackgroundReviewerNative {
    return {
        listSources: loadGameSources,
        getGames: (database, query, options) => tauri.getGames(database, query, options),
        getDbGame: async (database, gameId, options) => {
            const lookup = await tauri.getDbGame(database, gameId, null, options);
            return lookup.kind === "found" ? lookup.game : null;
        },
        prepareAnalysis: (tab, options) => tauri.prepareAnalysis(tab, options),
        analyzeGame: (id, tab, engine, engineId, goMode, options, uciOptions) =>
            tauri.analyzeGame(id, tab, engine, engineId, goMode, options, uciOptions),
        cancelAnalysis: async (id) => {
            await tauri.cancelAnalysis(id);
        },
        reconcileSource: (sourceId, rulesVersion, sheetVersion, seen, listingComplete) =>
            tauri.reviewCacheReconcileSource(
                sourceId,
                rulesVersion,
                sheetVersion,
                seen,
                listingComplete,
            ),
        pruneSources: (activeSourceIds, rulesVersion) =>
            tauri.reviewCachePruneSources(activeSourceIds, rulesVersion),
        getAnalysis: (analysisKey, rulesVersion) =>
            tauri.reviewCacheGetAnalysis(analysisKey, rulesVersion),
        putAnalysis: async (analysisKey, rulesVersion, document) => {
            await tauri.reviewCachePutAnalysis(analysisKey, rulesVersion, document);
        },
        putGameSummary: (input) => tauri.reviewCachePutGameSummary(input),
        reportInvalid: async (kind, key, sourceId) => {
            await tauri.reviewCacheReportInvalid(kind, key, sourceId);
        },
        async readRepertoireSnapshot() {
            const workspace = atomStore.get(fileWorkspaceAtom);
            if (!workspace) return null;
            await refreshRepertoireIndex(workspace);
            return readRepertoireIndex(workspace);
        },
        subscribeDatabaseWrites,
        parsePgn: (pgn, initialFen, options) => parsePGN(pgn, initialFen, options),
        getOpeningName: async (fens) => {
            try {
                return await tauri.getOpeningFromFens(fens);
            } catch (error) {
                if (isNoOpeningFound(error)) return null;
                throw error;
            }
        },
    };
}

export function createDefaultBackgroundReviewerTimers(): BackgroundReviewerTimers {
    return {
        now: () => new Date(),
        setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
        clearTimeout: (id) => globalThis.clearTimeout(id),
        yieldToUi: () => new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0)),
    };
}

let activeProductionDriver: BackgroundReviewer | null = null;

/**
 * Starts the single window-wide background reviewer driver (mounted once in `__root.tsx`).
 * Returns a cleanup callback that disposes the driver.
 */
export function startProductionBackgroundReviewer(
    atomStore: JotaiStore,
    startupDelayMs = BACKGROUND_REVIEW_STARTUP_DELAY_MS,
): () => void {
    if (activeProductionDriver) {
        void activeProductionDriver.dispose();
        activeProductionDriver = null;
    }
    atomStore.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
    const driver = new BackgroundReviewer(
        createJotaiBackgroundReviewerStore(atomStore),
        createProductionBackgroundReviewerNative(atomStore),
        createDefaultBackgroundReviewerTimers(),
        { startupDelayMs },
    );
    activeProductionDriver = driver;
    driver.start();
    return () => {
        if (activeProductionDriver === driver) {
            activeProductionDriver = null;
        }
        void driver.dispose();
    };
}
