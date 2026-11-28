import type { Color } from "chessops";
import type { createStore } from "jotai";
import type {
    CollectionDescriptor,
    DatabaseHandle,
    EngineOption,
    GameAnalysis,
    GameListQuery,
    NormalizedGame,
    PutGameSummaryInput,
    QueryResponse,
    ReconcileSourceResult,
    ReviewCacheCounts,
} from "@/bindings";
import { normalizeEngineOptions } from "@/components/engines/engineOptions";
import { findAccountDatabase } from "@/components/home/accountDatabase";
import { ReviewCacheCommandError, reviewCacheErrorCode } from "@/platform/coach";
import { subscribeDatabaseWrites } from "@/platform/databaseWrites";
import { normalizeError } from "@/platform/errors";
import { warn as logWarn } from "@/platform/native";
import { tauri } from "@/platform/tauri";
import {
    activeUserReportsAtom,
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
import { effectiveOwnNames, matchUserSide, type OwnGamesIdentity } from "@/state/ownGamesIdentity";
import {
    readRepertoireIndex,
    refreshRepertoireIndex,
    type RepertoireSnapshot,
} from "@/state/repertoireIndex";
import { pickReportEngine, type ReportGoMode, type ReportSettings } from "@/state/reportSettings";
import { getMainLine, parsePGN } from "@/utils/chess";
import { getDatabases, type ManagedDatabaseInfo } from "@/utils/db";
import type { Engine, EngineSettings, LocalEngine } from "@/utils/engines";
import { deriveReport, REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { capabilityKey } from "@/utils/pathCapabilities";
import type { Session } from "@/utils/session";
import { type TreeState, treeIteratorMainLine } from "@/utils/treeReducer";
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
    parseStoredAnalysisDocument,
} from "./reviewDocuments";

export const BACKGROUND_REVIEW_TAB = "background-review";
export const BACKGROUND_ANALYSIS_GO_MODE: ReportGoMode = { t: "Time", c: 500 };
export const BACKGROUND_MAX_HASH_MIB = 128;
export const STARTUP_DELAY_MS = BACKGROUND_REVIEW_STARTUP_DELAY_MS;
export const AFTER_ENGINE_GAME_DELAY_MS = 2_000;
export const IDLE_POLL_INTERVAL_MS = 10 * 60 * 1000;
export const LISTING_PAGE_SIZE = 100;
export const MAX_LISTING_GAMES = 5_000;
export const NO_ENGINE_BATCH_SIZE = 5;
const MAX_CONSECUTIVE_ENGINE_FAILURES = 3;

export interface ResolvedReviewSource {
    sourceId: string;
    database: DatabaseHandle;
}

export interface ResolvedSourcesSummary {
    resolved: ResolvedReviewSource[];
    missing: string[];
    allKnownSourceIds: string[];
}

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
    listSources(): Promise<{
        collectionsSupported: boolean;
        collections: CollectionDescriptor[];
        databases: ManagedDatabaseInfo[];
        unread: { filename: string; error: string }[];
    }>;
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
        seen: { contentId: string; rowNumber: number }[],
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
 * forces `Threads` to `1`, and caps `Hash` at `128` MiB.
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
    return result;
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

/**
 * Resolves automatic and hand-marked game sources for the current platform and account state (O1).
 */
export function resolveActiveSources(params: {
    collectionsSupported: boolean;
    collections: readonly CollectionDescriptor[];
    databases: readonly ManagedDatabaseInfo[];
    unread: readonly { filename: string; error: string }[];
    sessions: readonly Session[];
    identity: OwnGamesIdentity;
}): ResolvedSourcesSummary {
    const { collectionsSupported, collections, databases, unread, sessions, identity } = params;
    const resolvedMap = new Map<string, ResolvedReviewSource>();
    const missingSet = new Set<string>();
    const allKnownSet = new Set<string>();

    const collectionById = new Map(collections.map((c) => [c.id, c]));
    const databaseByFileName = new Map(databases.map((d) => [d.filename, d]));

    const addCollection = (id: string) => {
        const sourceId = `collection:${id}`;
        allKnownSet.add(sourceId);
        const col = collectionById.get(id);
        if (col && col.status === "ready" && col.database) {
            resolvedMap.set(sourceId, { sourceId, database: col.database });
            missingSet.delete(sourceId);
        } else if (!resolvedMap.has(sourceId)) {
            missingSet.add(sourceId);
        }
    };

    const addDatabase = (fileName: string) => {
        const sourceId = `database:${fileName}`;
        allKnownSet.add(sourceId);
        const db = databaseByFileName.get(fileName);
        if (db) {
            resolvedMap.set(sourceId, { sourceId, database: db.file });
            missingSet.delete(sourceId);
        } else if (!resolvedMap.has(sourceId)) {
            missingSet.add(sourceId);
        }
    };

    // Automatic account sources
    if (collectionsSupported) {
        for (const col of collections) {
            if (col.account && !["retired", "trashed", "preservedOriginal"].includes(col.status)) {
                addCollection(col.id);
            }
        }
    } else {
        const listing = {
            databases: [...databases],
            unread: [...unread],
            collections: [...collections],
        };
        for (const session of sessions) {
            if (session.lichess?.username) {
                const found = findAccountDatabase(listing, "lichess", session.lichess.username);
                if (found && "file" in found) {
                    addDatabase(found.filename);
                }
            }
            if (session.chessCom?.username) {
                const found = findAccountDatabase(listing, "chesscom", session.chessCom.username);
                if (found && "file" in found) {
                    addDatabase(found.filename);
                }
            }
        }
    }

    // Hand-marked sources
    for (const marked of identity.sources) {
        if (marked.kind === "collection") {
            addCollection(marked.id);
        } else {
            addDatabase(marked.fileName);
        }
    }

    return {
        resolved: Array.from(resolvedMap.values()),
        missing: Array.from(missingSet),
        allKnownSourceIds: Array.from(allKnownSet),
    };
}

function isCancelledError(error: unknown): boolean {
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

type CacheErrorAction = "cancelled" | "storeUnavailable" | "gameError";

function classifyCacheError(error: unknown): CacheErrorAction {
    const code = reviewCacheErrorCode(error);
    if (code === "cancelled") return "cancelled";
    if (code === "tooLarge" || code === "invalidInput") return "gameError";
    return "storeUnavailable";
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
        this.startupDelayMs = options.startupDelayMs ?? STARTUP_DELAY_MS;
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

        if (blocked !== null || runningEngineRemovedOrChanged) {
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

        const opId = this.activeOperationId;
        this.activeOperationId = null;
        if (opId !== null) {
            try {
                await this.native.cancelAnalysis(opId);
            } catch (error) {
                if (!isCancelledError(error)) {
                    logWarn(`background reviewer: cancelAnalysis failed: ${String(error)}`);
                }
            }
        }

        const running = this.activeRunPromise;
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
                logWarn(`background reviewer: unexpected pass failure: ${String(error)}`);
                if (this.isTokenCurrent(token)) {
                    this.finishPassToIdle(token);
                }
            } finally {
                if (this.activeRunPromise === run) {
                    this.activeRunPromise = null;
                    this.activeEngineFingerprint = null;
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

        const ownNames = effectiveOwnNames(
            this.store.getIdentity().names,
            this.store.getSessions(),
        );
        const includeOlder = this.store.getSettings().includeOlderGames;

        let sourceData: Awaited<ReturnType<BackgroundReviewerNative["listSources"]>>;
        try {
            sourceData = await this.native.listSources();
        } catch (error) {
            if (!this.isTokenCurrent(token)) return;
            if (!isCancelledError(error)) {
                logWarn(`background reviewer: listSources failed: ${String(error)}`);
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
            sessions: this.store.getSessions(),
            identity: this.store.getIdentity(),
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
            logWarn(`background reviewer: pruneSources rejected (${reviewCacheErrorCode(error)})`);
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
            const listing = await this.listSource(source.database, ownNames, token, signal);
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
                    listing.ownGames.map((g) => ({
                        contentId: g.contentId,
                        rowNumber: g.rowNumber,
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
                if (!isWithinReviewWindow(dateKey, includeOlder, now)) continue;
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
        let totalListed = 0;
        let unreadableRows = 0;
        let unmatchedGames = 0;
        let page = 1;
        let listingComplete = false;

        const recordGame = async (game: NormalizedGame) => {
            totalListed += 1;
            const userSide = matchUserSide(game.white, game.black, ownNames);
            if (!userSide) {
                unmatchedGames += 1;
                return;
            }
            const contentId = await computeGameContentId(game);
            if (seenIds.has(contentId)) return;
            seenIds.add(contentId);
            ownGames.push({
                contentId,
                rowNumber: game.id,
                userSide,
                game,
            });
        };

        while (totalListed < this.maxListingGames) {
            if (!this.isTokenCurrent(token)) return { status: "cancelled" };
            const remaining = this.maxListingGames - totalListed;
            // Keep one fixed pageSize for the whole listing so SQL OFFSET = (page - 1) * pageSize
            // never drifts; when approaching maxListingGames, slice only the needed rows.
            const query: GameListQuery = {
                options: {
                    sort: "newest",
                    direction: "desc",
                    page,
                    pageSize: this.listingPageSize,
                    skipCount: true,
                },
            };

            try {
                const response = await this.native.getGames(database, query, { signal });
                if (!this.isTokenCurrent(token)) return { status: "cancelled" };
                const games = response.data;
                const isShortOrEmpty = games.length < this.listingPageSize;
                const slice = games.slice(0, remaining);
                for (const game of slice) {
                    if (!this.isTokenCurrent(token)) return { status: "cancelled" };
                    await recordGame(game);
                }
                if (isShortOrEmpty && games.length <= remaining) {
                    listingComplete = true;
                    break;
                }
                page += 1;
            } catch (pageError) {
                if (isCancelledError(pageError) || !this.isTokenCurrent(token)) {
                    return { status: "cancelled" };
                }

                // Page failed for a non-cancellation reason: read the page row by row.
                const startRowPage = (page - 1) * this.listingPageSize + 1;
                let readableInPage = 0;
                let reachedEndInRowByRow = false;
                let lastErrorCode = failureCodeOf(pageError);

                for (let offset = 0; offset < this.listingPageSize; offset++) {
                    if (totalListed >= this.maxListingGames) break;
                    if (!this.isTokenCurrent(token)) return { status: "cancelled" };
                    const rowQuery: GameListQuery = {
                        options: {
                            sort: "newest",
                            direction: "desc",
                            page: startRowPage + offset,
                            pageSize: 1,
                            skipCount: true,
                        },
                    };
                    try {
                        const rowResp = await this.native.getGames(database, rowQuery, { signal });
                        if (!this.isTokenCurrent(token)) return { status: "cancelled" };
                        if (rowResp.data.length === 0) {
                            reachedEndInRowByRow = true;
                            break;
                        }
                        readableInPage += 1;
                        await recordGame(rowResp.data[0]);
                    } catch (rowError) {
                        if (isCancelledError(rowError) || !this.isTokenCurrent(token)) {
                            return { status: "cancelled" };
                        }
                        unreadableRows += 1;
                        lastErrorCode = failureCodeOf(rowError);
                    }
                }

                if (readableInPage === 0) {
                    return { status: "failed", code: lastErrorCode, unreadableRows };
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
            ownGames,
            listingComplete,
            unreadableRows,
            unmatchedGames,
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
            logWarn(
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
            } catch {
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

        let derived = null;
        let usedEngine = false;
        try {
            const cachedRaw = await this.native.getAnalysis(analysisKey, REVIEW_RULES_VERSION);
            if (!this.isTokenCurrent(token)) return { status: "stop" };
            if (cachedRaw !== null) {
                const parsedDoc = parseStoredAnalysisDocument(cachedRaw);
                if (
                    parsedDoc &&
                    parsedDoc.rulesVersion === REVIEW_RULES_VERSION &&
                    parsedDoc.derived.evaluations.length === mainlineNodes.length
                ) {
                    derived = parsedDoc.derived;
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
        if (derived === null) {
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
                const stored = await this.storeFailedSummary(
                    source,
                    item,
                    failureCodeOf(error),
                    priorFailedAttempts + 1,
                    token,
                );
                if (stored === "stop") return { status: "stop" };
                if (stored === "retryLater") return { status: "retryLater" };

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
            derived = deriveReport(analysisResult.positions, mainlineNodes);

            let analysisJson: string;
            try {
                const analysisDoc = buildStoredAnalysisDocument({
                    derived,
                    engine: engine.name,
                    goMode: BACKGROUND_ANALYSIS_GO_MODE,
                    analyzedAt: this.timers.now().getTime(),
                    rulesVersion: REVIEW_RULES_VERSION,
                });
                analysisJson = JSON.stringify(analysisDoc);
            } catch {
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
        }

        // 6. Compute and store reviewed game summary on the driver's private parsed copy.
        let summaryDoc: ReturnType<typeof buildReviewedGameSummary>;
        try {
            summaryDoc = buildReviewedGameSummary({
                game: loaded,
                root: parsed.root,
                headers: {
                    time_control: loaded.time_control ?? parsed.headers.time_control,
                    white_time_control: parsed.headers.white_time_control,
                    black_time_control: parsed.headers.black_time_control,
                },
                userSide: item.userSide,
                analysisKey,
                derived,
                repertoireSnapshot,
                rulesVersion: REVIEW_RULES_VERSION,
            });
        } catch {
            return this.recordGameFailure(
                source,
                item,
                "invalidInput",
                priorFailedAttempts + 1,
                usedEngine,
                token,
            );
        }

        try {
            const counts = await this.native.putGameSummary({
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
            });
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
        async listSources() {
            const collectionsSupported = await tauri.linkedCollectionsSupported();
            const list = await getDatabases();
            return {
                collectionsSupported,
                collections: list.collections ?? [],
                databases: list.databases,
                unread: list.unread,
            };
        },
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
        reconcileSource: (sourceId, rulesVersion, seen, listingComplete) =>
            tauri.reviewCacheReconcileSource(sourceId, rulesVersion, seen, listingComplete),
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
    startupDelayMs = STARTUP_DELAY_MS,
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
