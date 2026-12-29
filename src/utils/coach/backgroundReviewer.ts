import { INITIAL_FEN } from "chessops/fen";
import type { createStore } from "jotai";
import type {
    DatabaseHandle,
    EngineOption,
    GameAnalysis,
    GameListQuery,
    GameSheetWrite,
    ListingCoverage,
    NormalizedGame,
    PendingReason,
    PutGameSummaryInput,
    QueryResponse,
    ReconcileSourceResult,
    ReviewCacheCounts,
    SeenGameInput,
    SettledGame,
} from "@/bindings";
import { normalizeEngineOptions } from "@/components/engines/engineOptions";
import { reviewCacheErrorCode } from "@/platform/coach";
import { subscribeDatabaseWrites } from "@/platform/databaseWrites";
import { isPgnContentError, normalizeError, warnSafely } from "@/platform/errors";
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
    reviewRequestsAtom,
    sessionsAtom,
} from "@/state/atoms";
import {
    BACKGROUND_REVIEW_STARTUP_DELAY_MS,
    type BackgroundReviewSettings,
} from "@/state/backgroundReviewSettings";
import {
    effectiveOwnNames,
    markedGameSourceKey,
    type OwnGamesIdentity,
} from "@/state/ownGamesIdentity";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import { settledRepertoire } from "@/state/settledRepertoire";
import { pickReportEngine, type ReportGoMode, type ReportSettings } from "@/state/reportSettings";
import { getPlayedLine, isNoOpeningFound, openingLineFens, parsePGN } from "@/utils/chess";
import {
    type Engine,
    type EngineSettings,
    type LocalEngine,
    withWinDrawLoss,
} from "@/utils/engines";
import { type DerivedReport, deriveReport, REVIEW_RULES_VERSION } from "@/utils/gameReview";
import {
    isExpiredReviewRequest,
    reviewRequestKey,
    type ReviewRequest,
    type ReviewRequestIdentity,
    withMovedReviewRequest,
} from "@/state/reviewRequests";
import { capabilityKey } from "@/utils/pathCapabilities";
import type { Session } from "@/utils/session";
import { type TreeState, treeIteratorPlayedLine } from "@/utils/treeReducer";
import {
    type LoadedGameSources,
    loadGameSources,
    resolveActiveSources,
    type ResolvedReviewSource,
    sessionAccounts,
} from "./gameSources";
import {
    boundOptionalDisplayText,
    buildFailedGameSummary,
    buildReviewedGameSummary,
    buildSkippedGameSummary,
    buildStoredAnalysisDocument,
    computeAnalysisKeyFromRoot,
    computeStoredAnalysisKey,
    computeGameContentId,
    computeReviewDateKey,
    isWithinReviewWindow,
    MAX_REVIEW_MAINLINE_PLIES,
    MAX_STORED_GAME_TIME_BYTES,
    MIN_REVIEW_MAINLINE_PLIES,
    newestGamesFirst,
    parseUsableStoredAnalysis,
    sha256Hex,
} from "./reviewDocuments";
import { buildGameSheet, GAME_SHEET_VERSION, type SheetAnalysisSource } from "./gameSheet";
import { correctStoredSacrificeMarks } from "./storedSacrificeMarks";
import {
    failureCodeOf,
    isCancelledError,
    isCertainlyGone,
    LISTING_PAGE_SIZE,
    listOwnGames,
    type ListedOwnGame,
    type ListingOutcome,
    MAX_LISTING_GAMES,
} from "./sourceListing";
import { shortGameId } from "./gamesDigest";
import { reviewGameFacts } from "./reviewGameFacts";

export const BACKGROUND_REVIEW_TAB = "background-review";
/** The limit of a quick automatic review (`BackgroundReviewSettings.strength`). */
export const BACKGROUND_ANALYSIS_GO_MODE: ReportGoMode = { t: "Time", c: 500 };
export const BACKGROUND_MAX_HASH_MIB = 128;
export const AFTER_ENGINE_GAME_DELAY_MS = 2_000;
export const IDLE_POLL_INTERVAL_MS = 10 * 60 * 1000;
export const NO_ENGINE_BATCH_SIZE = 5;
/** So many games in a row may fail with an engine that still answers the check position. */
const MAX_CONSECUTIVE_ENGINE_FAILURES = 3;
/** The limit of the check whether the engine works at all (`BackgroundReviewer.checkEngine`). */
const ENGINE_CHECK_GO_MODE: ReportGoMode = { t: "Time", c: 100 };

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
    /** The reviews the player asked the Coach for that still wait, oldest first. */
    getRequests(): readonly ReviewRequest[];
    /** Takes the requests with these keys (`reviewRequestKey`) out of the queue. */
    removeRequests(keys: ReadonlySet<string>): void;
    /** Puts `moved` in the place of the request with the key `from` (`withMovedReviewRequest`). */
    moveRequest(from: string, moved: ReviewRequest): void;
    subscribeRequests(listener: () => void): () => void;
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
        /** Makes the reviews due that compared their game with another repertoire. */
        repertoireKey: string | null,
        seen: SeenGameInput[],
        coverage: ListingCoverage,
    ): Promise<ReconcileSourceResult>;
    /** Hides the reviews of the switched-off sources; those of a source in neither list go. */
    pruneSources(
        activeSourceIds: string[],
        switchedOffSourceIds: string[],
        rulesVersion: number,
    ): Promise<ReviewCacheCounts>;
    /** Which of the games are settled: reviewed, skipped, or given up after failed tries. */
    settledGames(
        sourceId: string,
        rulesVersion: number,
        contentIds: string[],
    ): Promise<SettledGame[]>;
    getAnalysis(analysisKey: string, rulesVersion: number): Promise<string | null>;
    /** Which moves of a game are sacrifices, root first (`report_sacrifice_flags`). */
    getSacrificeFlags(fen: string, moves: string[]): Promise<boolean[]>;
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

function isEngineRetiredError(error: unknown): boolean {
    return normalizeError(error).backendCategory === "engine-retired";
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

/** One line per failed try of a game: its identifier and the failure code, never its text or names. */
function logFailedTry(contentId: string, code: string): void {
    warnSafely(`background reviewer: a try of ${shortGameId(contentId)} failed (${code})`);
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

/** The repertoire a pass compares its games with. */
interface PassRepertoire {
    snapshot: RepertoireSnapshot | null;
    /** Names what the repertoire holds, for a later pass; `null` unless it was read in full. */
    key: string | null;
}

async function passRepertoire(snapshot: RepertoireSnapshot | null): Promise<PassRepertoire> {
    if (snapshot === null || snapshot.partial || snapshot.signature === null) {
        return { snapshot, key: null };
    }
    return { snapshot, key: await sha256Hex(snapshot.signature) };
}

/** What every source of one pass is reviewed with. */
interface PassContext {
    token: number;
    signal: AbortSignal;
    inputs: PassInputs;
    repertoire: PassRepertoire;
    sourceStatuses: Record<string, BackgroundReviewSourceStatus>;
    /** Keys of the requests this pass has taken up: each is tried once per pass. */
    triedRequests: Set<string>;
}

interface QueuedGame {
    source: ResolvedReviewSource;
    /** The unreadable rows of the listing the game comes from, for its source's status. */
    unreadableRows: number;
    item: ListedOwnGame;
    priorFailedAttempts: number;
    reason: PendingReason;
}

/** What a pass does with a source once its stored reviews are in line with the listing. */
type SourceWork =
    /**
     * Adds the pending games inside the review window to `queue`, which the pass then reviews, and
     * the reviewed ones whose repertoire changed to `recompare`, for after that.
     */
    | { kind: "automatic"; queue: QueuedGame[]; recompare: QueuedGame[] }
    /** Reviews the games of these requests, whatever their age or failed tries. */
    | { kind: "requested"; requests: readonly ReviewRequest[] }
    /** Only writes again what a stored analysis covers: no engine. */
    | { kind: "rebuild" };

/** Stands in `openSources` for the choice of sources itself; no source has this identifier. */
const SOURCE_CHOICE = "";

/** The phases in which a pass without the engine may still follow the chosen sources and names. */
const REBUILD_PHASES: ReadonlySet<BackgroundReviewPhase> = new Set([
    "off",
    "paused",
    "noEngine",
    "engineFailed",
]);

type GameOutcome =
    | { status: "done"; usedEngine: boolean }
    /** The row no longer holds the listed game; the next listing tells where it went. */
    | { status: "changed" }
    /** Without the engine nothing was written: no analysis of these moves is stored. */
    | { status: "needsEngine" }
    /** Without the engine nothing was written: it failed, which only a try with the engine records. */
    | { status: "notRebuilt" }
    | { status: "stop" }
    | { status: "retryLater" }
    | { status: "sourceFailed"; code: string };

type EngineRun =
    | { status: "ok"; analysis: GameAnalysis }
    /** The engine was started for this run and failed. */
    | { status: "failed"; error: unknown }
    /** Says nothing about the engine: the run was stopped, or could not begin. */
    | { status: "ended"; outcome: GameOutcome };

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
    /** Fingerprint of the inputs `openSources` was last filled for. */
    private followedInputsFingerprint: string | null = null;
    /**
     * Sources whose stored reviews may not be in line with their games, the names and the choice
     * of sources (`SOURCE_CHOICE`). A source is open from before a pass changes its stored reviews
     * until everything that needs no engine is written again, so that a pass that fails, is
     * cancelled or is stopped in between leaves it open.
     */
    private readonly openSources = new Set<string>();
    /** From when on open sources are tried again: a pass that ends with one sets it. */
    private openSourcesRetryAt = 0;
    private pendingPassRequested = false;
    /** The running pass has served the requests and does automatic work. */
    private runningAutomatic = false;
    /** Keys of the requests seen so far, to tell a new request from a removed one. */
    private knownRequests: ReadonlySet<string> = new Set();
    /**
     * Keys (`reviewRequestKey`) of the games that failed in this pass or in the ones it goes on
     * from without a break. Automatic work leaves them alone until the next pass that starts anew.
     */
    private readonly failedInRun = new Set<string>();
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
        this.knownRequests = this.requestKeys();

        this.unsubscribers.push(
            this.store.subscribe(() => this.onStoreChanged()),
            this.store.subscribeResume(() => this.onResumeRequested()),
            this.store.subscribeTrigger(() => this.requestPassNow()),
            this.store.subscribeRequests(() => this.onRequestsChanged()),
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
            this.launchRebuildIfDue();
            return;
        }
        if (this.activeRunPromise) {
            this.pendingPassRequested = true;
            return;
        }
        this.clearTimer();
        this.launchPass("review");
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
        // A requested review runs with automatic review off; everything else still blocks it.
        if (!this.store.getSettings().enabled && this.store.getRequests().length === 0) {
            return "off";
        }
        if (this.storeUnavailable) return "storeUnavailable";
        if (this.store.getPaused()) return "paused";
        if (this.engineFailed) return "engineFailed";
        if (this.store.getActiveUserReports() > 0) return "waitingForUserReport";
        if (this.pickCurrentEngine() === null) return "noEngine";
        return null;
    }

    /** The phase of a reviewer with nothing to do: "up to date" is said only of automatic review. */
    private restingPhase(): "idle" | "off" {
        return this.store.getSettings().enabled ? "idle" : "off";
    }

    private requestKeys(): ReadonlySet<string> {
        return new Set(this.store.getRequests().map(reviewRequestKey));
    }

    private syncBlockedPhase(): void {
        const blocked = this.getBlockedPhase();
        const prev = this.store.getState();
        if (blocked !== null) {
            if (prev.phase !== blocked || prev.currentGame !== null) {
                this.store.setState({ ...prev, phase: blocked, currentGame: null });
            }
        } else if (
            (prev.phase === "off" && this.restingPhase() !== "off") ||
            prev.phase === "paused" ||
            prev.phase === "noEngine" ||
            prev.phase === "waitingForUserReport" ||
            prev.phase === "engineFailed"
        ) {
            this.store.setState({ ...prev, phase: this.restingPhase(), currentGame: null });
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

        // With a request still waiting, "off" does not block, but it ends automatic work.
        const automaticSwitchedOff = this.runningAutomatic && !this.store.getSettings().enabled;

        if (
            blocked !== null ||
            runningEngineRemovedOrChanged ||
            runningInputsChanged ||
            automaticSwitchedOff
        ) {
            this.restartPass();
            return;
        }

        this.syncBlockedPhase();
        if (this.activeRunPromise !== null) {
            this.pendingPassRequested = true;
        } else {
            this.requestPassNow();
        }
    }

    /** Stops the running pass and starts a new one, unless something blocks it. */
    private restartPass(): void {
        this.clearTimer();
        this.pendingPassRequested = false;
        void this.stopActiveRun().then(() => {
            if (this.disposed) return;
            this.syncBlockedPhase();
            if (this.getBlockedPhase() === null) {
                this.launchPass("review");
            } else {
                this.launchRebuildIfDue();
            }
        });
    }

    /**
     * While reviewing is blocked, the stored reviews still follow the chosen sources and names,
     * once per change and once after the start. The phase shown stays.
     */
    private launchRebuildIfDue(): void {
        if (this.storeUnavailable || this.activeRunPromise) return;
        const blocked = this.getBlockedPhase();
        if (blocked === null || !REBUILD_PHASES.has(blocked)) return;
        if (this.followsInputs(this.readPassInputs()) && !this.openSourcesAreDue()) {
            this.scheduleRebuild();
            return;
        }
        this.launchPass("rebuild");
    }

    /**
     * A new request goes to the front: automatic work, which can run for hours, stops for it. A
     * pass that still serves requests takes it in by itself.
     */
    private onRequestsChanged(): void {
        if (this.disposed) return;
        const known = this.knownRequests;
        this.knownRequests = this.requestKeys();
        const added = Array.from(this.knownRequests).some((key) => !known.has(key));
        if (!added) {
            if (this.activeRunPromise === null) this.syncBlockedPhase();
            return;
        }
        if (this.runningAutomatic) {
            this.restartPass();
        } else {
            this.requestPassNow();
        }
    }

    private followsInputs({ fingerprint }: PassInputs): boolean {
        return this.followedInputsFingerprint === fingerprint;
    }

    private openSourcesAreDue(): boolean {
        return this.openSources.size > 0 && this.timers.now().getTime() >= this.openSourcesRetryAt;
    }

    /**
     * Opens every chosen source when the names or the choice changed, also one that cannot be read
     * now: it stays open until it can. Forgets the sources that are not chosen any more.
     */
    private followInputs(inputs: PassInputs, chosen: readonly string[]): void {
        const ids = new Set([SOURCE_CHOICE, ...chosen]);
        for (const id of this.openSources) if (!ids.has(id)) this.openSources.delete(id);
        if (this.followsInputs(inputs)) return;
        this.followedInputsFingerprint = inputs.fingerprint;
        for (const id of ids) this.openSources.add(id);
        this.openSourcesRetryAt = 0;
    }

    /** When a pass is due for the stored reviews alone; `null` when they are in line. */
    private rebuildDelay(): number | null {
        if (!this.followsInputs(this.readPassInputs())) return this.idlePollIntervalMs;
        if (this.openSources.size === 0) return null;
        return Math.max(0, this.openSourcesRetryAt - this.timers.now().getTime());
    }

    private scheduleRebuild(): void {
        const delay = this.rebuildDelay();
        if (delay !== null) this.scheduleNextPass(delay);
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

    /** `goesOn`: the pass takes over from one that ended this moment. */
    private launchPass(kind: "review" | "rebuild", goesOn = false): void {
        if (this.disposed || this.activeRunPromise) return;
        if (!goesOn) this.failedInRun.clear();
        this.pendingPassRequested = false;
        const token = ++this.runToken;
        const abort = new AbortController();
        this.activeAbort = abort;

        let run: Promise<void> | null = null;
        run = (async () => {
            try {
                await this.runPass(kind, token, abort.signal);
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
                    this.runningAutomatic = false;
                }
                if (this.activeAbort === abort) {
                    this.activeAbort = null;
                }
            }

            if (this.disposed) return;
            // If another pass was requested while this one ran, start it immediately instead of
            // sleeping for the 10-minute idle poll interval.
            if (
                this.pendingPassRequested &&
                this.activeRunPromise === null &&
                this.getBlockedPhase() === null
            ) {
                this.clearTimer();
                this.launchPass("review", true);
            } else if (kind === "review") {
                // The pass was blocked before it reached every source.
                this.launchRebuildIfDue();
            }
        })();
        this.activeRunPromise = run;
    }

    private finishPassToIdle(token: number): void {
        if (!this.isTokenCurrent(token)) return;
        // What the pass could not do waits for the poll interval: every write to a database asks
        // for a pass.
        if (this.openSourcesAreDue()) {
            this.openSourcesRetryAt = this.timers.now().getTime() + this.idlePollIntervalMs;
        }
        const blocked = this.getBlockedPhase();
        if (blocked !== null) {
            this.syncBlockedPhase();
            this.scheduleRebuild();
            return;
        }
        this.updateState({ phase: this.restingPhase(), currentGame: null }, token);
        if (!this.pendingPassRequested) {
            this.scheduleNextPass(
                Math.min(this.rebuildDelay() ?? Infinity, this.idlePollIntervalMs),
            );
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

    private async runPass(
        kind: "review" | "rebuild",
        token: number,
        signal: AbortSignal,
    ): Promise<void> {
        if (kind === "review") {
            const initialEngine = this.pickCurrentEngine();
            if (this.getBlockedPhase() !== null || !initialEngine) {
                this.syncBlockedPhase();
                return;
            }
            this.activeEngineFingerprint = engineFingerprint(initialEngine);
            this.updateState({ phase: "lookingForGames", currentGame: null }, token);
        }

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

        // Without automatic work the pass visits only some of the sources, so what an earlier pass
        // found about the others stays shown.
        const chosen = new Set(resolvedSources.allKnownSourceIds);
        const sourceStatuses: Record<string, BackgroundReviewSourceStatus> =
            kind === "review" && this.store.getSettings().enabled
                ? {}
                : Object.fromEntries(
                      Object.entries(this.store.getState().sources).filter(([id]) =>
                          chosen.has(id),
                      ),
                  );
        for (const missingId of resolvedSources.missing) {
            sourceStatuses[missingId] = { kind: "missing" };
        }
        this.dropUnservableRequests(resolvedSources.allKnownSourceIds);

        // Always, also without a chosen source: the reviews of a source that was switched off are
        // hidden at once and the counts follow.
        this.followInputs(inputs, resolvedSources.allKnownSourceIds);
        this.openSources.add(SOURCE_CHOICE);
        try {
            const counts = await this.native.pruneSources(
                resolvedSources.allKnownSourceIds,
                resolvedSources.switchedOffSourceIds,
                REVIEW_RULES_VERSION,
            );
            this.openSources.delete(SOURCE_CHOICE);
            if (!this.isTokenCurrent(token)) return;
            this.updateState(
                {
                    reviewedCount: counts.reviewed,
                    failedCount: counts.failed,
                    sources: sourceStatuses,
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
            this.updateState({ sources: sourceStatuses }, token);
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
        const repertoire = await passRepertoire(repertoireSnapshot);
        if (!this.isTokenCurrent(token)) return;

        const pass: PassContext = {
            token,
            signal,
            inputs,
            repertoire,
            sourceStatuses,
            triedRequests: new Set(),
        };

        // Requests first, each tried once per pass; one that arrives meanwhile is taken in.
        const tried = pass.triedRequests;
        while (kind === "review") {
            const waiting = this.store
                .getRequests()
                .filter((request) => !tried.has(reviewRequestKey(request)));
            if (waiting.length === 0) break;
            for (const request of waiting) tried.add(reviewRequestKey(request));
            for (const source of resolvedSources.resolved) {
                const requests = waiting.filter((request) => request.sourceId === source.sourceId);
                if (requests.length === 0) continue;
                if (!(await this.reviewSource(pass, source, { kind: "requested", requests }))) {
                    return;
                }
            }
        }

        const automatic = kind === "review" && this.store.getSettings().enabled;
        this.runningAutomatic = automatic;
        const queue: QueuedGame[] = [];
        const recompare: QueuedGame[] = [];
        for (const source of resolvedSources.resolved) {
            // With automatic review off, only what is open: after a change, all sources.
            const visit =
                automatic || (this.openSources.has(source.sourceId) && this.openSourcesAreDue());
            if (!visit) continue;
            const work: SourceWork = automatic
                ? { kind: "automatic", queue, recompare }
                : { kind: "rebuild" };
            if (!(await this.reviewSource(pass, source, work))) return;
        }
        // Over all sources, so that a new game in one never waits for the old games of another.
        const reviewed = await this.processQueue(
            pass,
            newestGamesFirst(queue, ({ item }) => item.game),
            {
                withEngine: true,
                namesGames: true,
                endsForPendingPass: true,
            },
        );
        if (reviewed === "stop") return;
        // A review that cannot be written again keeps the comparison it has.
        const compared = await this.processQueue(
            pass,
            newestGamesFirst(recompare, ({ item }) => item.game),
            { withEngine: false, namesGames: true },
        );
        if (compared === "stop") return;

        if (!this.isTokenCurrent(token)) return;
        this.updateState({ sources: { ...sourceStatuses } }, token);
        this.finishPassToIdle(token);
    }

    /** Drops requests whose source is no longer chosen, and those that could not be served for long. */
    private dropUnservableRequests(knownSourceIds: readonly string[]): void {
        const known = new Set(knownSourceIds);
        const now = this.timers.now();
        this.dropRequests(
            this.store
                .getRequests()
                .filter(
                    (request) =>
                        !known.has(request.sourceId) || isExpiredReviewRequest(request, now),
                ),
        );
    }

    private dropRequests(requests: readonly Pick<ReviewRequest, "sourceId" | "contentId">[]): void {
        if (requests.length === 0) return;
        this.store.removeRequests(new Set(requests.map(reviewRequestKey)));
    }

    /**
     * Moves the requests whose game was edited to the edited game, and answers the content
     * identifiers this visit serves: none for a request that waits, and none for one whose edited
     * game has a request of its own.
     */
    private async followEditedGames(
        pass: PassContext,
        requests: readonly ReviewRequest[],
        listing: Extract<ListingOutcome, { status: "ok" }>,
    ): Promise<string[]> {
        const listed = new Set(listing.ownGames.map((game) => game.contentId));
        const contentIds: string[] = [];
        for (const request of requests) {
            const { contentId, identity } = request;
            const edited =
                identity && !listed.has(contentId)
                    ? await this.findEditedGame(identity, listing, pass.signal)
                    : null;
            if (!this.isTokenCurrent(pass.token)) return [];
            if (edited === "unknown") continue;
            if (!identity || !edited) {
                contentIds.push(contentId);
                continue;
            }
            const moved: ReviewRequest = {
                ...request,
                contentId: edited.contentId,
                identity: {
                    ...identity,
                    rowNumber: edited.rowNumber,
                    dateKey: computeReviewDateKey(edited.game.date),
                },
            };
            const key = reviewRequestKey(moved);
            const hasOwnRequest = this.requestKeys().has(key);
            // The same request, not a new one that asks for a pass.
            this.knownRequests = new Set([...this.knownRequests, key]);
            this.store.moveRequest(reviewRequestKey(request), moved);
            if (hasOwnRequest) continue;
            pass.triedRequests.add(key);
            contentIds.push(edited.contentId);
        }
        return contentIds;
    }

    /**
     * The game of a request the listing does not hold, after an edit: with the same moves, at the
     * same row, or else of the same day when the requested game is certainly gone. A game whose own
     * text is broken is not the one; any other failure to read a game ends the search: `unknown`.
     */
    private async findEditedGame(
        { rowNumber, dateKey, storedAnalysisKey }: ReviewRequestIdentity,
        listing: Extract<ListingOutcome, { status: "ok" }>,
        signal: AbortSignal,
    ): Promise<ListedOwnGame | "unknown" | null> {
        const atRow = listing.ownGames.filter((item) => item.rowNumber === rowNumber);
        const ofDay =
            dateKey !== null && isCertainlyGone(listing.coverage, dateKey)
                ? listing.ownGames.filter(
                      (item) =>
                          item.rowNumber !== rowNumber &&
                          computeReviewDateKey(item.game.date) === dateKey,
                  )
                : [];
        for (const item of [...atRow, ...ofDay]) {
            try {
                const { moves, fen } = item.game;
                const { root } = await this.native.parsePgn(moves, fen, { signal });
                if ((await computeStoredAnalysisKey(root)) === storedAnalysisKey) return item;
            } catch (error) {
                if (isPgnContentError(error)) continue;
                if (!isCancelledError(error)) {
                    warnSafely(
                        `background reviewer: ${shortGameId(item.contentId)} could not be compared with a requested game (${failureCodeOf(error)})`,
                    );
                }
                return "unknown";
            }
        }
        return null;
    }

    /**
     * Lists one source, brings its stored reviews in line with the listing, writes again what a
     * stored analysis covers, and then reviews the requested games or queues the pending ones, as
     * `work` says. Answers whether the pass goes on; when not, it has ended itself.
     */
    private async reviewSource(
        pass: PassContext,
        source: ResolvedReviewSource,
        work: SourceWork,
    ): Promise<boolean> {
        const { token, signal, inputs, sourceStatuses } = pass;
        if (!this.isTokenCurrent(token)) return false;

        this.openSources.add(source.sourceId);
        if (work.kind !== "rebuild") {
            this.updateState({ phase: "lookingForGames", currentGame: null }, token);
        }
        const listing = await listOwnGames(source.database, this.native, inputs.ownNames, {
            pageSize: this.listingPageSize,
            maxGames: this.maxListingGames,
            signal,
            isCancelled: () => !this.isTokenCurrent(token),
        });
        if (!this.isTokenCurrent(token)) return false;
        if (listing.status === "cancelled") {
            this.finishPassToIdle(token);
            return false;
        }

        if (listing.status === "failed") {
            sourceStatuses[source.sourceId] = {
                kind: "failed",
                code: listing.code,
                unreadableRows: listing.unreadableRows,
            };
            this.updateState({ sources: { ...sourceStatuses } }, token);
            return true;
        }

        let requestedIds: string[] = [];
        if (work.kind === "requested") {
            requestedIds = await this.followEditedGames(pass, work.requests, listing);
            if (!this.isTokenCurrent(token)) return false;
        }

        let reconcile: ReconcileSourceResult;
        let settled: SettledGame[] = [];
        try {
            reconcile = await this.native.reconcileSource(
                source.sourceId,
                REVIEW_RULES_VERSION,
                GAME_SHEET_VERSION,
                work.kind === "automatic" ? pass.repertoire.key : null,
                listing.ownGames.map((g) => ({
                    contentId: g.contentId,
                    rowNumber: g.rowNumber,
                    userSide: g.userSide,
                    dateKey: computeReviewDateKey(g.game.date),
                    ...reviewGameFacts(g.game, g.userSide),
                })),
                listing.coverage,
            );
            if (!this.isTokenCurrent(token)) return false;
            if (work.kind === "requested") {
                settled = await this.native.settledGames(
                    source.sourceId,
                    REVIEW_RULES_VERSION,
                    requestedIds,
                );
            }
        } catch (error) {
            const action = classifyCacheError(error);
            if (action === "storeUnavailable") {
                this.markStoreUnavailable();
                return false;
            }
            if (!this.isTokenCurrent(token)) return false;
            if (action === "cancelled") {
                this.finishPassToIdle(token);
                return false;
            }
            sourceStatuses[source.sourceId] = {
                kind: "failed",
                code: failureCodeOf(error),
                unreadableRows: listing.unreadableRows,
            };
            this.updateState({ sources: { ...sourceStatuses } }, token);
            return true;
        }
        if (!this.isTokenCurrent(token)) return false;

        sourceStatuses[source.sourceId] = {
            kind: "ok",
            unreadableRows: listing.unreadableRows,
            unmatchedGames: listing.unmatchedGames,
            ...(listing.nameSuggestion ? { nameSuggestion: listing.nameSuggestion } : {}),
        };
        this.updateState(
            {
                reviewedCount: reconcile.counts.reviewed,
                failedCount: reconcile.counts.failed,
                sources: { ...sourceStatuses },
            },
            token,
        );

        const listedById = new Map(listing.ownGames.map((g) => [g.contentId, g]));
        const { unreadableRows } = listing;
        const pending = reconcile.pending.flatMap(
            ({ contentId, priorFailedAttempts, reason }): QueuedGame[] => {
                const item = listedById.get(contentId);
                return item ? [{ source, unreadableRows, item, priorFailedAttempts, reason }] : [];
            },
        );

        // First what needs no engine. The sheets of a new version are no reason to let a request
        // wait: the reviews they belong to are shown.
        const wanted = work.kind === "requested" ? new Set(requestedIds) : null;
        const waits = ({ item, reason }: QueuedGame) =>
            reason === "sheet" && wanted !== null && !wanted.has(item.contentId);
        const rebuilds = pending.filter(
            (game) => game.reason !== "review" && game.reason !== "repertoire" && !waits(game),
        );
        const rebuilt = new Set<string>();
        // What failed here waits for the next pass. The engine cannot help, and an edited game that
        // counts as failed twice would never be rebuilt.
        const failed = new Set<string>();
        const goesOn = await this.processQueue(pass, rebuilds, {
            withEngine: false,
            namesGames: work.kind !== "rebuild",
            onOutcome: ({ item }, outcome) => {
                if (outcome.status === "done") rebuilt.add(item.contentId);
                if (outcome.status === "notRebuilt" || outcome.status === "changed") {
                    failed.add(item.contentId);
                }
            },
        });
        if (goesOn !== "next") return goesOn === "sourceFailed";
        if (failed.size === 0 && !pending.some(waits)) this.openSources.delete(source.sourceId);
        if (work.kind === "rebuild") return true;

        const isLeft = ({ item }: QueuedGame) =>
            !rebuilt.has(item.contentId) && !failed.has(item.contentId);
        if (work.kind === "automatic") {
            for (const game of this.pendingGames(pending, inputs)) {
                if (game.reason === "repertoire") {
                    work.recompare.push(game);
                    continue;
                }
                const key = reviewRequestKey({
                    sourceId: source.sourceId,
                    contentId: game.item.contentId,
                });
                if (isLeft(game) && !this.failedInRun.has(key)) work.queue.push(game);
            }
            return true;
        }

        const due = this.requestedGames(source, requestedIds, listing, listedById, pending, [
            ...settled.filter((game) => game.state !== "failed").map((g) => g.contentId),
            ...rebuilt,
        ]);
        const reviewed = await this.processQueue(pass, due.filter(isLeft), {
            withEngine: true,
            namesGames: true,
            onOutcome: ({ item }, outcome) => {
                // The answer is stored even when the pass was stopped a moment later.
                if (outcome.status === "done") {
                    this.dropRequests([{ sourceId: source.sourceId, contentId: item.contentId }]);
                }
            },
        });
        return reviewed !== "stop";
    }

    /**
     * Works through `queue` in its order. `stop` means that the pass has ended itself,
     * `sourceFailed` that a source could not be read any further and its other games were left out.
     */
    private async processQueue(
        pass: PassContext,
        queue: readonly QueuedGame[],
        {
            withEngine,
            namesGames,
            endsForPendingPass = false,
            onOutcome,
        }: {
            withEngine: boolean;
            /** Whether the status line names the games. */
            namesGames: boolean;
            /**
             * Whether the pass ends after a game the engine reviewed when another pass is asked
             * for: only a new pass lists the games that arrived meanwhile.
             */
            endsForPendingPass?: boolean;
            onOutcome?: (game: QueuedGame, outcome: GameOutcome) => void;
        },
    ): Promise<"next" | "sourceFailed" | "stop"> {
        const { token, signal, repertoire, sourceStatuses } = pass;
        const failedSources = new Set<string>();
        let noEngineSinceYield = 0;
        for (const [idx, game] of queue.entries()) {
            if (!this.isTokenCurrent(token)) return "stop";
            const { source, unreadableRows, item, priorFailedAttempts } = game;
            if (failedSources.has(source.sourceId)) continue;
            let engine: LocalEngine | null = null;
            if (withEngine) {
                engine = this.pickCurrentEngine();
                if (!engine) {
                    this.syncBlockedPhase();
                    return "stop";
                }
                this.activeEngineFingerprint = engineFingerprint(engine);
            }

            if (namesGames) {
                this.updateState(
                    {
                        phase: "reviewing",
                        currentGame: {
                            white: item.game.white,
                            black: item.game.black,
                            date: item.game.date ?? null,
                            completedInPass: idx,
                            totalInPass: queue.length,
                        },
                    },
                    token,
                );
            }

            const outcome = await this.processOneGame(
                source,
                item,
                priorFailedAttempts,
                engine,
                repertoire,
                token,
                signal,
            );
            onOutcome?.(game, outcome);
            if (!this.isTokenCurrent(token)) return "stop";

            if (outcome.status === "stop") {
                return "stop";
            }
            if (outcome.status === "retryLater") {
                this.finishPassToIdle(token);
                return "stop";
            }
            if (outcome.status === "sourceFailed") {
                sourceStatuses[source.sourceId] = {
                    kind: "failed",
                    code: outcome.code,
                    unreadableRows,
                };
                this.updateState({ sources: { ...sourceStatuses } }, token);
                failedSources.add(source.sourceId);
                continue;
            }

            if (outcome.status === "done" && outcome.usedEngine) {
                noEngineSinceYield = 0;
                const ok = await this.sleepCancellable(this.afterEngineGameDelayMs, token);
                if (!ok) return "stop";
                if (endsForPendingPass && this.pendingPassRequested) {
                    this.finishPassToIdle(token);
                    return "stop";
                }
            } else {
                noEngineSinceYield += 1;
                if (noEngineSinceYield >= this.noEngineBatchSize) {
                    noEngineSinceYield = 0;
                    await this.timers.yieldToUi();
                    if (!this.isTokenCurrent(token)) return "stop";
                }
            }
        }
        return failedSources.size > 0 ? "sourceFailed" : "next";
    }

    /** The pending games automatic review covers: inside the review window. */
    private pendingGames(pending: readonly QueuedGame[], inputs: PassInputs): QueuedGame[] {
        const now = this.timers.now();
        return pending.filter(
            ({ item, reason }) =>
                // A finished review is kept current however old the game is, except for a
                // repertoire that changed.
                reason === "sheet" ||
                reason === "side" ||
                isWithinReviewWindow(
                    computeReviewDateKey(item.game.date),
                    inputs.includeOlderGames,
                    now,
                ),
        );
    }

    /**
     * The requested games that still need a review. A request is over when its game is `finished`
     * (reviewed, or it cannot be), and when a listing without gaps no longer holds it; after a
     * listing with gaps it waits. A game given up after failed tries is tried again.
     */
    private requestedGames(
        source: ResolvedReviewSource,
        requested: readonly string[],
        listing: Extract<ListingOutcome, { status: "ok" }>,
        listedById: ReadonlyMap<string, ListedOwnGame>,
        pending: readonly QueuedGame[],
        finished: readonly string[],
    ): QueuedGame[] {
        const { sourceId } = source;
        const pendingById = new Map(pending.map((game) => [game.item.contentId, game]));
        const queue: QueuedGame[] = [];
        const over: { sourceId: string; contentId: string }[] = [];
        for (const contentId of requested) {
            const item = listedById.get(contentId);
            if (finished.includes(contentId) || (!item && listing.coverage.kind === "full")) {
                over.push({ sourceId, contentId });
            } else if (item) {
                queue.push(
                    pendingById.get(contentId) ?? {
                        source,
                        unreadableRows: listing.unreadableRows,
                        item,
                        priorFailedAttempts: 0,
                        reason: "review",
                    },
                );
            }
        }
        this.dropRequests(over);
        return queue;
    }

    private async storeFailedSummary(
        source: ResolvedReviewSource,
        item: ListedOwnGame,
        code: string,
        attempts: number,
        token: number,
    ): Promise<"ok" | "stop" | "retryLater"> {
        // The cache keeps a stored review and drops the failure, so the log is all that names it.
        logFailedTry(item.contentId, code);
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
            repertoireKey: null,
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
        this.failedInRun.add(
            reviewRequestKey({ sourceId: source.sourceId, contentId: item.contentId }),
        );
        return { status: "done", usedEngine };
    }

    /**
     * Has the engine analyse one line, as an operation that `stopActiveRun` can cancel. A run whose
     * pass was stopped meanwhile is `ended`, whatever the engine answered.
     */
    private async runEngine(
        engine: LocalEngine,
        goMode: ReportGoMode,
        line: { fen: string; moves: string[] },
        token: number,
        signal: AbortSignal,
    ): Promise<EngineRun> {
        const ended = (status: "stop" | "retryLater"): EngineRun => ({
            status: "ended",
            outcome: { status },
        });
        let operationId: string;
        try {
            operationId = await this.native.prepareAnalysis(BACKGROUND_REVIEW_TAB, { signal });
        } catch (error) {
            if (!this.isTokenCurrent(token)) return ended("stop");
            // No engine was started and no game was looked at.
            if (!isCancelledError(error) && !isEngineRetiredError(error)) {
                warnSafely(
                    `background reviewer: an analysis could not be prepared (${failureCodeOf(error)})`,
                );
            }
            return ended("retryLater");
        }

        if (!this.isTokenCurrent(token)) {
            try {
                await this.native.cancelAnalysis(operationId);
            } catch {
                // Best-effort cleanup of superseded reservation.
            }
            return ended("stop");
        }

        this.activeOperationId = operationId;
        try {
            const analysis = await this.native.analyzeGame(
                operationId,
                BACKGROUND_REVIEW_TAB,
                engine.handle,
                engine.id,
                goMode,
                { ...line, annotateNovelties: false, referenceDb: null },
                buildBackgroundEngineOptions(engine.settings),
            );
            return this.isTokenCurrent(token) ? { status: "ok", analysis } : ended("stop");
        } catch (error) {
            if (!this.isTokenCurrent(token)) return ended("stop");
            if (isCancelledError(error) || isEngineRetiredError(error)) return ended("retryLater");
            return { status: "failed", error };
        } finally {
            if (this.activeOperationId === operationId) this.activeOperationId = null;
        }
    }

    /**
     * Tells after a failed analysis whether the game or the engine is at fault: a very short
     * analysis of the starting position, with the same engine and options.
     */
    private checkEngine(
        engine: LocalEngine,
        token: number,
        signal: AbortSignal,
    ): Promise<EngineRun> {
        return this.runEngine(
            engine,
            ENGINE_CHECK_GO_MODE,
            { fen: INITIAL_FEN, moves: [] },
            token,
            signal,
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

    /**
     * Reviews one game: from its stored analysis, or with the engine. Without an `engine` it writes
     * only a finished review: nothing when no analysis of the game's moves is stored
     * (`needsEngine`) or something fails (`notRebuilt`).
     */
    private async processOneGame(
        source: ResolvedReviewSource,
        item: ListedOwnGame,
        priorFailedAttempts: number,
        engine: LocalEngine | null,
        repertoire: PassRepertoire,
        token: number,
        signal: AbortSignal,
    ): Promise<GameOutcome> {
        // Only a try with the engine records a failure; the cache keeps a stored review even then.
        const fail = async (code: string, usedEngine: boolean): Promise<GameOutcome> => {
            if (engine) {
                const attempts = priorFailedAttempts + 1;
                return this.recordGameFailure(source, item, code, attempts, usedEngine, token);
            }
            logFailedTry(item.contentId, code);
            return { status: "notRebuilt" };
        };
        const failInCache = async (error: unknown, usedEngine: boolean): Promise<GameOutcome> => {
            const action = classifyCacheError(error);
            if (action === "storeUnavailable") {
                this.markStoreUnavailable();
                return { status: "stop" };
            }
            if (!this.isTokenCurrent(token)) return { status: "stop" };
            if (action === "cancelled") return { status: "retryLater" };
            return fail(reviewCacheErrorCode(error), usedEngine);
        };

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
            return { status: "changed" };
        }

        const loadedContentId = await computeGameContentId(loaded);
        if (!this.isTokenCurrent(token)) return { status: "stop" };
        if (loadedContentId !== item.contentId) {
            return { status: "changed" };
        }

        // 2. Parse the game.
        let parsed: TreeState;
        try {
            parsed = await this.native.parsePgn(loaded.moves, loaded.fen, { signal });
        } catch (error) {
            if (!this.isTokenCurrent(token)) return { status: "stop" };
            if (isCancelledError(error)) return { status: "retryLater" };
            return fail("parseFailed", false);
        }
        if (!this.isTokenCurrent(token)) return { status: "stop" };

        const mainlineNodes = Array.from(treeIteratorPlayedLine(parsed.root)).map((e) => e.node);
        const plyCount = Math.max(0, mainlineNodes.length - 1);

        // 3. Check ply bounds (10..=400).
        if (plyCount < MIN_REVIEW_MAINLINE_PLIES || plyCount > MAX_REVIEW_MAINLINE_PLIES) {
            if (!engine) return { status: "needsEngine" };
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
                return fail("invalidInput", false);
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
                    repertoireKey: null,
                });
                if (!this.isTokenCurrent(token)) return { status: "stop" };
                this.updateState(
                    { reviewedCount: counts.reviewed, failedCount: counts.failed },
                    token,
                );
                return { status: "done", usedEngine: false };
            } catch (error) {
                return failInCache(error, false);
            }
        }

        // 4. Look up existing analysis in cache.
        // The game is named by its whole main line, its analysis by the moves that were played.
        const analysisKey = await computeAnalysisKeyFromRoot(parsed.root);
        const storedAnalysisKey = await computeStoredAnalysisKey(parsed.root);
        if (!this.isTokenCurrent(token)) return { status: "stop" };

        // The analysis the review is built from, and where it came from (the sheet names it).
        let stored: { derived: DerivedReport; source: SheetAnalysisSource } | null = null;
        let usedEngine = false;
        try {
            const cachedRaw = await this.native.getAnalysis(
                storedAnalysisKey,
                REVIEW_RULES_VERSION,
            );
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
                    await this.native.reportInvalid("analysis", storedAnalysisKey, null);
                    if (!this.isTokenCurrent(token)) return { status: "stop" };
                }
            }
        } catch (error) {
            return failInCache(error, false);
        }

        // 5. Run engine analysis when no valid cached analysis exists.
        if (stored === null) {
            if (!engine) return { status: "needsEngine" };
            const goMode =
                this.store.getSettings().strength === "own"
                    ? this.store.getReportSettings().goMode
                    : BACKGROUND_ANALYSIS_GO_MODE;
            const line = { fen: parsed.root.fen, moves: getPlayedLine(parsed.root) };
            const run = await this.runEngine(engine, goMode, line, token, signal);
            if (run.status === "ended") return run.outcome;
            usedEngine = true;
            if (run.status === "failed") {
                const code = failureCodeOf(run.error);
                const check = await this.checkEngine(engine, token, signal);
                if (check.status !== "ok") {
                    warnSafely(
                        `background reviewer: the analysis of ${shortGameId(item.contentId)} failed (${code}) and is not counted as a try`,
                    );
                }
                if (check.status === "ended") return check.outcome;
                if (check.status === "failed") {
                    // The engine is at fault: the game keeps its tries.
                    warnSafely(
                        `background reviewer: the engine does not work (${failureCodeOf(check.error)})`,
                    );
                    this.markEngineFailed();
                    return { status: "stop" };
                }
                const recorded = await fail(code, true);
                if (recorded.status !== "done") return recorded;
                this.consecutiveEngineFailures += 1;
                if (this.consecutiveEngineFailures >= MAX_CONSECUTIVE_ENGINE_FAILURES) {
                    this.markEngineFailed();
                    return { status: "stop" };
                }
                return recorded;
            }

            this.consecutiveEngineFailures = 0;
            const derived = deriveReport(run.analysis.positions, mainlineNodes);
            const analysisSource: SheetAnalysisSource = {
                engine: engine.name,
                goMode,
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
                return fail("invalidInput", true);
            }

            try {
                await this.native.putAnalysis(
                    storedAnalysisKey,
                    REVIEW_RULES_VERSION,
                    analysisJson,
                );
                if (!this.isTokenCurrent(token)) return { status: "stop" };
            } catch (error) {
                return failInCache(error, true);
            }
            stored = { derived, source: analysisSource };
        }
        const { derived, source: analysisSource } = stored;

        // 6. Compute and store reviewed game summary on the driver's private parsed copy.
        let summaryDoc: ReturnType<typeof buildReviewedGameSummary>;
        const timeControls = {
            site: loaded.site,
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
                repertoireSnapshot: repertoire.snapshot,
                rulesVersion: REVIEW_RULES_VERSION,
            });
        } catch (error) {
            logDocumentBuildFailure("reviewed", error);
            return fail("invalidInput", usedEngine);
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
                // Of what the review writes, only the sheet reads the marks of good moves.
                const sheetDerived = await correctStoredSacrificeMarks(
                    derived,
                    parsed.root,
                    (fen, moves) => this.native.getSacrificeFlags(fen, moves),
                );
                if (!this.isTokenCurrent(token)) return { status: "stop" };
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
                        derived: sheetDerived,
                        analysis: analysisSource,
                        analysisKey,
                        repertoireSnapshot: repertoire.snapshot,
                        openingName: opening.name,
                    }),
                };
            } catch (error) {
                if (!this.isTokenCurrent(token)) return { status: "stop" };
                if (isCancelledError(error)) return { status: "retryLater" };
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
            repertoireKey: repertoire.key,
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
            return failInCache(error, usedEngine);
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
        getRequests: () => atomStore.get(reviewRequestsAtom),
        removeRequests: (keys) =>
            atomStore.set(reviewRequestsAtom, (waiting) =>
                waiting.filter((request) => !keys.has(reviewRequestKey(request))),
            ),
        moveRequest: (from, moved) =>
            atomStore.set(reviewRequestsAtom, (waiting) =>
                withMovedReviewRequest(waiting, from, moved),
            ),
        subscribeRequests: (listener) => atomStore.sub(reviewRequestsAtom, listener),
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
        reconcileSource: (sourceId, rulesVersion, sheetVersion, repertoireKey, seen, coverage) =>
            tauri.reviewCacheReconcileSource(
                sourceId,
                rulesVersion,
                sheetVersion,
                repertoireKey,
                seen,
                coverage,
            ),
        pruneSources: (activeSourceIds, switchedOffSourceIds, rulesVersion) =>
            tauri.reviewCachePruneSources(activeSourceIds, switchedOffSourceIds, rulesVersion),
        settledGames: (sourceId, rulesVersion, contentIds) =>
            tauri.reviewCacheSettledGames(sourceId, rulesVersion, contentIds),
        getAnalysis: (analysisKey, rulesVersion) =>
            tauri.reviewCacheGetAnalysis(analysisKey, rulesVersion),
        getSacrificeFlags: (fen, moves) => tauri.reportSacrificeFlags(fen, moves),
        putAnalysis: async (analysisKey, rulesVersion, document) => {
            // The reviewer writes the review itself: no other is due.
            await tauri.reviewCachePutAnalysis(analysisKey, rulesVersion, document, null);
        },
        putGameSummary: (input) => tauri.reviewCachePutGameSummary(input),
        reportInvalid: async (kind, key, sourceId) => {
            await tauri.reviewCacheReportInvalid(kind, key, sourceId);
        },
        async readRepertoireSnapshot() {
            const workspace = atomStore.get(fileWorkspaceAtom);
            return workspace ? settledRepertoire(workspace) : null;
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
