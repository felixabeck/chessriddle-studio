import { INITIAL_FEN, makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { createStore } from "jotai";
import { describe, expect, test, vi } from "vitest";
import type {
    CollectionDescriptor,
    DatabaseHandle,
    EngineOption,
    FileWorkspaceHandle,
    GameAnalysis,
    GameListQuery,
    ListingCoverage,
    NormalizedGame,
    PutGameSummaryInput,
    ReconcileSourceResult,
    SettledGame,
    ReportPosition,
    ReviewCacheCounts,
    SeenGameInput,
} from "@/bindings";
import { ReviewCacheCommandError } from "@/platform/coach";
import {
    backgroundReviewSettingsAtom,
    type BackgroundReviewState,
    fileWorkspaceAtom,
    INITIAL_BACKGROUND_REVIEW_STATE,
    ownGamesIdentityAtom,
    reviewRequestsAtom,
    sessionsAtom,
} from "@/state/atoms";
import type { BackgroundReviewSettings } from "@/state/backgroundReviewSettings";
import type { OwnGamesIdentity } from "@/state/ownGamesIdentity";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import { defaultReportSettings, type ReportSettings } from "@/state/reportSettings";
import { whiteRepertoireSnapshot } from "@/utils/tests/indexedRepertoire";
import { positionFromFen } from "@/utils/chessops";
import type { Engine, LocalEngine } from "@/utils/engines";
import { deriveReport, REVIEW_RULES_VERSION } from "@/utils/gameReview";
import type { Session } from "@/utils/session";
import { createNode, defaultTree, treeIteratorMainLine, type TreeState } from "@/utils/treeReducer";
import {
    BACKGROUND_ANALYSIS_GO_MODE,
    BACKGROUND_REVIEW_TAB,
    BackgroundReviewer,
    type BackgroundReviewerNative,
    type BackgroundReviewerOptions,
    type BackgroundReviewerStore,
    type BackgroundReviewerTimers,
    buildBackgroundEngineOptions,
    createJotaiBackgroundReviewerStore,
    createProductionBackgroundReviewerNative,
} from "./backgroundReviewer";
import { walkSourceListing } from "./sourceListing";
import {
    type ReviewRequest,
    reviewRequestKey,
    withMovedReviewRequest,
} from "@/state/reviewRequests";
import { GAME_SHEET_VERSION } from "./gameSheet";
import { shortGameId } from "./gamesDigest";
import { resolveActiveSources } from "./gameSources";
import {
    buildStoredAnalysisDocument,
    computeAnalysisKeyFromRoot,
    computeGameContentId,
    computeReviewDateKey,
    computeStoredAnalysisKey,
    MAX_STORED_GAME_TIME_BYTES,
} from "./reviewDocuments";

const prodMocks = vi.hoisted(() => ({
    linkedCollectionsSupported: vi.fn(),
    getDatabases: vi.fn(),
    refreshRepertoireIndex: vi.fn(),
    readRepertoireIndex: vi.fn(),
    warn: vi.fn().mockResolvedValue(undefined),
    getOpeningFromFens: vi.fn(),
    reviewCacheReconcileSource: vi.fn(),
    reviewCachePutAnalysis: vi.fn(),
}));

vi.mock("@/platform/native", () => ({
    warn: prodMocks.warn,
    error: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        linkedCollectionsSupported: prodMocks.linkedCollectionsSupported,
        getOpeningFromFens: prodMocks.getOpeningFromFens,
        reviewCacheReconcileSource: prodMocks.reviewCacheReconcileSource,
        reviewCachePutAnalysis: prodMocks.reviewCachePutAnalysis,
    },
}));

vi.mock("@/utils/db", () => ({
    getDatabases: prodMocks.getDatabases,
}));

vi.mock("@/state/repertoireIndex", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/state/repertoireIndex")>()),
    refreshRepertoireIndex: prodMocks.refreshRepertoireIndex,
    readRepertoireIndex: prodMocks.readRepertoireIndex,
}));

async function parseSimplePgn(pgn: string, initialFen = INITIAL_FEN): Promise<TreeState> {
    const tree = defaultTree(initialFen);
    const [pos] = positionFromFen(initialFen);
    if (!pos) throw new Error(`Invalid FEN: ${initialFen}`);
    const tokens = pgn
        .replace(/\{[^}]*\}/g, " ")
        .split(/\s+/)
        .filter((t) => t && !/^\d+\.+$/.test(t) && !["1-0", "0-1", "1/2-1/2", "*"].includes(t));
    let current = tree.root;
    for (const san of tokens) {
        const move = parseSan(pos, san);
        if (!move) throw new Error(`Illegal SAN: ${san}`);
        pos.play(move);
        const child = createNode({
            fen: makeFen(pos.toSetup()),
            move,
            san,
            halfMoves: current.halfMoves + 1,
        });
        current.children.push(child);
        current = child;
    }
    return tree;
}

const VALID_12_PLY_MOVES = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 1-0";
const OTHER_12_PLY_MOVES = "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 1-0";
const SHORT_4_PLY_MOVES = "1. e4 e5 2. Nf3 Nc6 1-0";

function makeLongMoves(plies: number): string {
    // Legal back-and-forth knight shuffle to exceed 400 plies.
    const parts: string[] = [];
    let moveNo = 1;
    let count = 0;
    const cycle = [
        ["Nf3", "Nf6"],
        ["Ng1", "Ng8"],
    ];
    let idx = 0;
    while (count < plies) {
        const [w, b] = cycle[idx % 2];
        idx += 1;
        if (count + 1 < plies) {
            parts.push(`${moveNo}. ${w} ${b}`);
            count += 2;
        } else {
            parts.push(`${moveNo}. ${w}`);
            count += 1;
        }
        moveNo += 1;
    }
    return `${parts.join(" ")} *`;
}

function makeDbHandle(id: string): DatabaseHandle {
    return { id: { id }, kind: "database" };
}

function makeEngine(
    id = "eng-1",
    settings: LocalEngine["settings"] = [
        { type: "string", name: "Threads", value: "8" },
        { type: "string", name: "Hash", value: "512" },
        { type: "string", name: "Skill Level", value: "20" },
    ],
): LocalEngine {
    return {
        type: "local",
        id,
        name: `Stockfish ${id}`,
        version: "17",
        handle: { id: { id: `bin-${id}` }, kind: "engine" },
        filename: `${id}.bin`,
        loaded: true,
        settings,
    };
}

function makeGame(id: number, overrides: Partial<NormalizedGame> = {}): NormalizedGame {
    return {
        id,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        event: "Rated Blitz",
        event_id: 1,
        site: "https://lichess.org/game",
        site_id: 1,
        date: "2026.11.20",
        time: "12:00:00",
        round: "-",
        white: "Felix",
        white_id: 1,
        black: "Opponent",
        black_id: 2,
        result: "1-0",
        time_control: "300+0",
        eco: "C84",
        ply_count: 12,
        moves: VALID_12_PLY_MOVES,
        ...overrides,
    };
}

function makeFakeAnalysis(plyCount: number): GameAnalysis {
    const positions: ReportPosition[] = Array.from({ length: plyCount + 1 }, () => ({
        best: [
            {
                nodes: 500n,
                depth: 12,
                score: { value: { type: "cp", value: 20 }, wdl: null },
                uciMoves: ["e2e4"],
                sanMoves: [],
                multipv: 1,
                nps: 500n,
            },
        ],
        terminal: null,
        isSacrifice: false,
    }));
    return { positions, novelty: { kind: "notRequested" } };
}

const MINE_SOURCE = { kind: "database", fileName: "mine.db3" } as const;
const OTHER_SOURCE = { kind: "database", fileName: "other.db3" } as const;
/** The database the games of the Chess.com account "Felix" are downloaded into. */
const ACCOUNT_SOURCE = { kind: "database", fileName: "Felix_chesscom.db3" } as const;
const MINE_SOURCE_ID = "database:mine.db3";
const OTHER_SOURCE_ID = "database:other.db3";
const ACCOUNT_SOURCE_ID = "database:Felix_chesscom.db3";
const CANCELLED_ANALYSIS = { tag: "backend-error", category: "cancellation", message: "cancelled" };

/** A Lichess session; `revision` varies every field a pass does not read. */
function makeLichessSession(username: string, revision = 1): Session {
    return {
        lichess: {
            handle: `credential-${revision}`,
            username,
            account: { id: username.toLowerCase(), revision },
        },
        updatedAt: revision,
    } as unknown as Session;
}

function makeChessComSession(username: string): Session {
    return { chessCom: { username, stats: {} }, updatedAt: 1 } as unknown as Session;
}

interface FakeSummaryRow {
    input: PutGameSummaryInput;
    unseenPasses: number;
    /** The sheet's analysis key; `null` without a sheet. */
    analysisKey: string | null;
    /** The sheet row as the native side keeps it (step 4b L2). */
    sheet: { version: number; attempts: number; present: boolean } | null;
}

class FakeHarness {
    settings: BackgroundReviewSettings = {
        enabled: true,
        includeOlderGames: false,
        strength: "quick",
    };
    paused = false;
    repertoire: RepertoireSnapshot | null = null;
    requests: ReviewRequest[] = [];
    readonly requestListeners = new Set<() => void>();
    activeUserReports = 0;
    reportSettings: ReportSettings = { ...defaultReportSettings };
    engines: Engine[] = [makeEngine("eng-1")];
    identity: OwnGamesIdentity = {
        excluded: [],
        names: ["Felix"],
        sources: [{ kind: "database", fileName: "mine.db3" }],
    };
    sessions: Session[] = [];
    state: BackgroundReviewState = { ...INITIAL_BACKGROUND_REVIEW_STATE };

    readonly analyses = new Map<string, { rulesVersion: number; document: string }>();
    readonly summaries = new Map<string, FakeSummaryRow>();
    readonly switchedOff = new Set<string>();
    readonly events: string[] = [];

    private storeListeners = new Set<() => void>();
    private resumeListeners = new Set<() => void>();
    private triggerListeners = new Set<() => void>();
    private dbWriteListeners = new Set<() => void>();

    gamesByDb = new Map<string, NormalizedGame[]>();
    dbHandles = new Map<string, DatabaseHandle>([["mine.db3", makeDbHandle("db-mine")]]);

    getGamesMock = vi.fn(async (database: DatabaseHandle, query: GameListQuery) => {
        const dbKey = database.id.id;
        const list = this.gamesByDb.get(dbKey) ?? [];
        const page = query.options?.page ?? 1;
        const pageSize = query.options?.pageSize ?? 100;
        this.events.push(`getGames:${dbKey}:p${page}:s${pageSize}`);
        const start = (page - 1) * pageSize;
        return { data: list.slice(start, start + pageSize), count: null };
    });

    getDbGameMock = vi.fn(async (database: DatabaseHandle, gameId: number) => {
        const dbKey = database.id.id;
        this.events.push(`getDbGame:${dbKey}:${gameId}`);
        const list = this.gamesByDb.get(dbKey) ?? [];
        return list.find((g) => g.id === gameId) ?? null;
    });

    prepareAnalysisMock = vi.fn(async (tab: string) => {
        this.events.push(`prepareAnalysis:${tab}`);
        return `op-${this.prepareAnalysisMock.mock.calls.length}`;
    });

    analyzeGameMock = vi.fn(
        async (
            _id: string,
            tab: string,
            _engine: LocalEngine["handle"],
            _engineId: string,
            _goMode: unknown,
            options: {
                fen: string;
                moves: string[];
                annotateNovelties: boolean;
                referenceDb: DatabaseHandle | null;
            },
            _uciOptions: EngineOption[],
        ): Promise<GameAnalysis> => {
            this.events.push(`analyzeGame:${tab}`);
            return makeFakeAnalysis(options.moves.length);
        },
    );

    cancelAnalysisMock = vi.fn(async (id: string) => {
        this.events.push(`cancelAnalysis:${id}`);
    });

    reconcileSourceMock = vi.fn(
        async (
            sourceId: string,
            rulesVersion: number,
            sheetVersion: number,
            repertoireKey: string | null,
            seen: SeenGameInput[],
            coverage: ListingCoverage,
        ): Promise<ReconcileSourceResult> => {
            this.events.push(`reconcile:${sourceId}:${coverage.kind}`);
            const listed = new Set(seen.map((s) => s.contentId));
            const hiddenRows = new Set<number>();
            const hiddenDates = new Set<string>();
            for (const [key, row] of Array.from(this.summaries.entries())) {
                const { contentId, dateKey, rowNumberHint, state } = row.input;
                if (row.input.sourceId !== sourceId || listed.has(contentId)) continue;
                const gone =
                    coverage.kind === "full" ||
                    (coverage.kind === "newerThan" &&
                        dateKey !== null &&
                        dateKey > coverage.dateKey);
                if (gone) row.unseenPasses = Math.max(row.unseenPasses, 0) + 1;
                if (state === "reviewed" && row.input.rulesVersion === rulesVersion) {
                    if (!gone && row.unseenPasses <= 0) continue;
                    hiddenRows.add(rowNumberHint);
                    if (dateKey !== null) hiddenDates.add(dateKey);
                } else if (row.unseenPasses >= 2) {
                    this.summaries.delete(key);
                }
            }
            const pending: ReconcileSourceResult["pending"] = [];
            for (const item of seen) {
                const { contentId } = item;
                const existing = this.summaries.get(`${sourceId}::${contentId}`);
                const unreviewed = (priorFailedAttempts: number) => {
                    const moved =
                        hiddenRows.has(item.rowNumber) ||
                        (item.dateKey !== null && hiddenDates.has(item.dateKey));
                    const reason = moved ? "moved" : "review";
                    pending.push({ contentId, priorFailedAttempts, reason });
                };
                if (!existing) {
                    unreviewed(0);
                    continue;
                }
                const { input, sheet } = existing;
                const otherSide = input.state === "reviewed" && input.userSide !== item.userSide;
                input.rowNumberHint = item.rowNumber;
                existing.unseenPasses = otherSide ? -1 : 0;
                if (input.rulesVersion !== rulesVersion) {
                    pending.push({ contentId, priorFailedAttempts: 0, reason: "review" });
                } else if (input.state === "failed") {
                    if (input.failedAttempts < 2) unreviewed(input.failedAttempts);
                } else if (otherSide) {
                    pending.push({ contentId, priorFailedAttempts: 0, reason: "side" });
                } else if (
                    input.state === "reviewed" &&
                    (sheet === null ||
                        sheet.version !== sheetVersion ||
                        (!sheet.present && sheet.attempts < 2))
                ) {
                    pending.push({ contentId, priorFailedAttempts: 0, reason: "sheet" });
                } else if (
                    input.state === "reviewed" &&
                    repertoireKey !== null &&
                    input.repertoireKey !== repertoireKey
                ) {
                    pending.push({ contentId, priorFailedAttempts: 0, reason: "repertoire" });
                }
            }
            return { pending, counts: this.counts(rulesVersion) };
        },
    );

    pruneSourcesMock = vi.fn(
        async (
            activeSourceIds: string[],
            switchedOffSourceIds: string[],
            rulesVersion: number,
        ): Promise<ReviewCacheCounts> => {
            this.switchedOff.clear();
            for (const id of switchedOffSourceIds) this.switchedOff.add(id);
            const known = new Set([...activeSourceIds, ...switchedOffSourceIds]);
            for (const [key, row] of Array.from(this.summaries.entries())) {
                if (!known.has(row.input.sourceId)) this.summaries.delete(key);
            }
            return this.counts(rulesVersion);
        },
    );

    getAnalysisMock = vi.fn(async (key: string, rulesVersion: number): Promise<string | null> => {
        const entry = this.analyses.get(key);
        return entry && entry.rulesVersion === rulesVersion ? entry.document : null;
    });

    getSacrificeFlagsMock = vi.fn(
        async (_fen: string, moves: string[]): Promise<boolean[]> =>
            new Array<boolean>(moves.length + 1).fill(false),
    );

    putAnalysisMock = vi.fn(async (key: string, rulesVersion: number, document: string) => {
        this.events.push(`putAnalysis:${key.slice(0, 8)}`);
        this.analyses.set(key, { rulesVersion, document });
    });

    putGameSummaryMock = vi.fn(async (input: PutGameSummaryInput): Promise<ReviewCacheCounts> => {
        this.events.push(`putSummary:${input.state}:${input.contentId.slice(0, 8)}`);
        const key = `${input.sourceId}::${input.contentId}`;
        const stored = this.summaries.get(key);
        if (
            input.state === "failed" &&
            stored?.input.state === "reviewed" &&
            stored.input.rulesVersion === input.rulesVersion
        ) {
            return this.counts(input.rulesVersion);
        }
        const prior = stored?.sheet ?? null;
        const write = input.sheet ?? null;
        const sheet =
            write === null
                ? null
                : write.kind === "sheet"
                  ? { version: write.sheetVersion, attempts: 0, present: true }
                  : {
                        version: write.sheetVersion,
                        attempts:
                            prior && !prior.present && prior.version === write.sheetVersion
                                ? prior.attempts + 1
                                : 1,
                        present: false,
                    };
        const analysisKey = write?.kind === "sheet" ? write.sheet.analysisKey : null;
        if (analysisKey !== null && !this.summaries.get(key)?.analysisKey) {
            const replaced = Array.from(this.summaries.entries()).find(
                ([other, row]) =>
                    other !== key &&
                    row.input.sourceId === input.sourceId &&
                    row.unseenPasses > 0 &&
                    row.analysisKey === analysisKey &&
                    (row.input.rowNumberHint === input.rowNumberHint ||
                        (row.input.dateKey !== null && row.input.dateKey === input.dateKey)),
            );
            if (replaced) this.summaries.delete(replaced[0]);
        }
        this.summaries.set(key, { input: { ...input }, unseenPasses: 0, analysisKey, sheet });
        return this.counts(input.rulesVersion);
    });

    getOpeningNameMock = vi.fn(async (_fens: string[]): Promise<string | null> => null);

    reportInvalidMock = vi.fn(
        async (kind: "analysis" | "gameSummary", key: string, sourceId: string | null) => {
            this.events.push(`reportInvalid:${kind}`);
            if (kind === "analysis") {
                this.analyses.delete(key);
            } else if (sourceId) {
                this.summaries.delete(`${sourceId}::${key}`);
            }
        },
    );

    nowDate = new Date(2026, 10, 28); // 2026-11-28
    readonly scheduledDelays: number[] = [];

    listSourcesMock = vi.fn(async () => ({
        collectionsSupported: false,
        collections: [] as CollectionDescriptor[],
        databases: Array.from(this.dbHandles.entries()).map(([filename, file]) => ({
            filename,
            file,
            title: filename,
            description: "",
            player_count: 2,
            event_count: 1,
            game_count: (this.gamesByDb.get(file.id.id) ?? []).length,
            storage_size: 1024n,
            indexed: true,
            type: "success" as const,
        })) as unknown as Awaited<ReturnType<BackgroundReviewerNative["listSources"]>>["databases"],
        unread: [] as { filename: string; error: string }[],
    }));

    parsePgnMock = vi.fn(
        async (pgn: string, initialFen?: string, _options?: { signal?: AbortSignal }) =>
            parseSimplePgn(pgn, initialFen),
    );

    getIdentityHook: (() => OwnGamesIdentity) | null = null;

    /** What Insights and the Coach read: no hidden game and no game of a switched-off source. */
    shown(): FakeSummaryRow[] {
        return Array.from(this.summaries.values()).filter(
            (row) => row.unseenPasses === 0 && !this.switchedOff.has(row.input.sourceId),
        );
    }

    counts(rulesVersion = REVIEW_RULES_VERSION): ReviewCacheCounts {
        let reviewed = 0;
        let failed = 0;
        for (const row of this.shown()) {
            if (row.input.rulesVersion !== rulesVersion) continue;
            if (row.input.state === "reviewed") reviewed += 1;
            if (row.input.state === "failed") failed += 1;
        }
        return { reviewed, failed };
    }

    notifyDbWrite(): void {
        for (const l of this.dbWriteListeners) l();
    }

    notifyStore(): void {
        for (const l of this.storeListeners) l();
    }

    /** Requests a review of `game` from `source`, as the Coach's tool does. */
    async request(
        game: NormalizedGame,
        source = MINE_SOURCE_ID,
        requestedAt = this.nowDate.getTime(),
    ): Promise<void> {
        const contentId = await computeGameContentId(game);
        const { root } = await parseSimplePgn(game.moves, game.fen);
        const identity = {
            rowNumber: game.id,
            dateKey: computeReviewDateKey(game.date),
            storedAnalysisKey: await computeStoredAnalysisKey(root),
        };
        this.requests = [...this.requests, { sourceId: source, contentId, requestedAt, identity }];
        for (const l of this.requestListeners) l();
    }

    settledGamesMock = vi.fn(
        async (sourceId: string, rulesVersion: number, ids: string[]): Promise<SettledGame[]> =>
            ids.flatMap((contentId) => {
                const row = this.summaries.get(`${sourceId}::${contentId}`);
                if (!row || row.input.rulesVersion !== rulesVersion) return [];
                const { state, failedAttempts } = row.input;
                if (state === "reviewed" && !(this.shown().includes(row) && row.sheet?.present)) {
                    return [];
                }
                return state === "failed" && failedAttempts < 2 ? [] : [{ contentId, state }];
            }),
    );

    notifyResume(): void {
        for (const l of this.resumeListeners) l();
    }

    createDriver(options: BackgroundReviewerOptions = {}): BackgroundReviewer {
        const store: BackgroundReviewerStore = {
            getSettings: () => this.settings,
            getPaused: () => this.paused,
            getActiveUserReports: () => this.activeUserReports,
            getReportSettings: () => this.reportSettings,
            getEngines: () => this.engines,
            getIdentity: () => (this.getIdentityHook ? this.getIdentityHook() : this.identity),
            getSessions: () => this.sessions,
            getState: () => this.state,
            setState: (next) => {
                this.state = next;
            },
            subscribe: (l) => {
                this.storeListeners.add(l);
                return () => this.storeListeners.delete(l);
            },
            subscribeResume: (l) => {
                this.resumeListeners.add(l);
                return () => this.resumeListeners.delete(l);
            },
            subscribeTrigger: (l) => {
                this.triggerListeners.add(l);
                return () => this.triggerListeners.delete(l);
            },
            getRequests: () => this.requests,
            removeRequests: (keys) => {
                this.requests = this.requests.filter((r) => !keys.has(reviewRequestKey(r)));
                for (const l of this.requestListeners) l();
            },
            moveRequest: (from, moved) => {
                this.requests = withMovedReviewRequest(this.requests, from, moved);
                for (const l of this.requestListeners) l();
            },
            subscribeRequests: (l) => {
                this.requestListeners.add(l);
                return () => this.requestListeners.delete(l);
            },
        };

        const native: BackgroundReviewerNative = {
            listSources: () => this.listSourcesMock(),
            getGames: (db, q) => this.getGamesMock(db, q),
            getDbGame: (db, id) => this.getDbGameMock(db, id),
            prepareAnalysis: (tab) => this.prepareAnalysisMock(tab),
            analyzeGame: (id, tab, eng, engId, goMode, opts, uci) =>
                this.analyzeGameMock(id, tab, eng, engId, goMode, opts, uci),
            cancelAnalysis: (id) => this.cancelAnalysisMock(id),
            reconcileSource: (sid, rv, sv, repertoireKey, seen, coverage) =>
                this.reconcileSourceMock(sid, rv, sv, repertoireKey, seen, coverage),
            settledGames: (sid, rv, ids) => this.settledGamesMock(sid, rv, ids),
            pruneSources: (ids, off, rv) => this.pruneSourcesMock(ids, off, rv),
            getAnalysis: (key, rv) => this.getAnalysisMock(key, rv),
            getSacrificeFlags: (fen, moves) => this.getSacrificeFlagsMock(fen, moves),
            putAnalysis: (key, rv, doc) => this.putAnalysisMock(key, rv, doc),
            putGameSummary: (input) => this.putGameSummaryMock(input),
            reportInvalid: (kind, key, sid) => this.reportInvalidMock(kind, key, sid),
            readRepertoireSnapshot: async () => this.repertoire,
            subscribeDatabaseWrites: (l) => {
                this.dbWriteListeners.add(l);
                return () => this.dbWriteListeners.delete(l);
            },
            parsePgn: (pgn, initialFen, opts) => this.parsePgnMock(pgn, initialFen, opts),
            getOpeningName: (fens) => this.getOpeningNameMock(fens),
        };

        const timers: BackgroundReviewerTimers = {
            now: () => this.nowDate,
            setTimeout: (fn, ms) => {
                this.scheduledDelays.push(ms);
                return globalThis.setTimeout(fn, ms);
            },
            clearTimeout: (id) => globalThis.clearTimeout(id),
            yieldToUi: async () => {},
        };

        return new BackgroundReviewer(store, native, timers, {
            startupDelayMs: 0,
            afterEngineGameDelayMs: 0,
            idlePollIntervalMs: 600_000,
            listingPageSize: 10,
            ...options,
        });
    }
}

describe("BackgroundReviewer (O7)", () => {
    test("moves saved after the end of a game are not analysed or counted", async () => {
        const h = new FakeHarness();
        const added = `${VALID_12_PLY_MOVES.replace(" 1-0", "")} 7. Bb3 d6 1-0`;
        h.gamesByDb.set("db-mine", [makeGame(1, { moves: added, ply_count: 14 })]);
        h.parsePgnMock.mockImplementation(async (pgn, initialFen) => {
            const tree = await parseSimplePgn(pgn, initialFen);
            let end = tree.root;
            for (let ply = 0; ply < 12; ply++) end = end.children[0];
            end.gameEnd = {};
            return tree;
        });
        h.analyzeGameMock.mockResolvedValue(makeFakeAnalysis(12));
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        expect(h.analyzeGameMock.mock.calls[0][5].moves).toHaveLength(12);
        const input = h.putGameSummaryMock.mock.calls[0][0];
        const summary = JSON.parse(input.document);
        expect(summary).toMatchObject({ state: "reviewed", plyCount: 12 });
        // The analysis is found by the played moves, the game by its whole main line.
        const asPlayed = await parseSimplePgn(VALID_12_PLY_MOVES);
        const whole = await parseSimplePgn(added);
        expect(h.putAnalysisMock.mock.calls[0][0]).toBe(
            await computeAnalysisKeyFromRoot(asPlayed.root),
        );
        expect(summary.analysisKey).toBe(await computeAnalysisKeyFromRoot(whole.root));
        expect(input.sheet).toMatchObject({
            kind: "sheet",
            sheet: {
                analysisKey: summary.analysisKey,
                text: expect.not.stringContaining("The review does not match these moves."),
            },
        });
        await driver.dispose();

        // The stored analysis serves the game again, and an unreadable one is reported by its key.
        const [storedKey, , stored] = h.putAnalysisMock.mock.calls[0];
        for (const [document, engineRuns] of [
            [stored, 0],
            ["{corrupt", 1],
        ] as const) {
            const again = new FakeHarness();
            again.gamesByDb.set("db-mine", h.gamesByDb.get("db-mine")!);
            again.parsePgnMock.mockImplementation(h.parsePgnMock.getMockImplementation()!);
            again.analyzeGameMock.mockResolvedValue(makeFakeAnalysis(12));
            again.analyses.set(storedKey, { rulesVersion: REVIEW_RULES_VERSION, document });
            const second = again.createDriver();
            second.start();
            await second.waitForIdle();
            expect(again.analyzeGameMock).toHaveBeenCalledTimes(engineRuns);
            expect(again.reportInvalidMock.mock.calls).toEqual(
                engineRuns === 0 ? [] : [["analysis", storedKey, null]],
            );
            await second.dispose();
        }
    });

    test("strength own searches with the report dialog's limit and stores that limit", async () => {
        const goMode = { t: "Depth", c: 24 } as const;
        const h = new FakeHarness();
        h.settings = { ...h.settings, strength: "own" };
        h.reportSettings = { ...h.reportSettings, goMode };
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(h.analyzeGameMock.mock.calls[0][4]).toEqual(goMode);
        expect(JSON.parse(h.putAnalysisMock.mock.calls[0][2]).goMode).toEqual(goMode);
    });

    test("sends the exact analysis request (tab name, 500 ms, 1 thread, capped hash, no novelty)", async () => {
        expect(
            buildBackgroundEngineOptions([
                { type: "string", name: "Threads", value: "16" },
                { type: "string", name: "Hash", value: "512" },
                { type: "string", name: "Contempt", value: "10" },
            ]),
        ).toEqual([
            { type: "string", name: "Threads", value: "1" },
            { type: "string", name: "Hash", value: "128" },
            { type: "string", name: "Contempt", value: "10" },
            { type: "string", name: "UCI_ShowWDL", value: "true" },
        ]);
        expect(
            buildBackgroundEngineOptions([{ type: "string", name: "Hash", value: "64" }]),
        ).toEqual([
            { type: "string", name: "Hash", value: "64" },
            { type: "string", name: "Threads", value: "1" },
            { type: "string", name: "UCI_ShowWDL", value: "true" },
        ]);

        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        expect(h.prepareAnalysisMock).toHaveBeenCalledWith(BACKGROUND_REVIEW_TAB);
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        const [opId, tab, handle, engineId, goMode, options, uciOptions] =
            h.analyzeGameMock.mock.calls[0];
        expect(opId).toBe("op-1");
        expect(tab).toBe("background-review");
        expect(handle).toEqual(h.engines[0].type === "local" ? h.engines[0].handle : null);
        expect(engineId).toBe("eng-1");
        expect(goMode).toEqual(BACKGROUND_ANALYSIS_GO_MODE);
        expect(options.annotateNovelties).toBe(false);
        expect(options.referenceDb).toBeNull();
        expect(uciOptions).toEqual([
            { type: "string", name: "Threads", value: "1" },
            { type: "string", name: "Hash", value: "128" },
            { type: "string", name: "Skill Level", value: "20" },
            { type: "string", name: "UCI_ShowWDL", value: "true" },
        ]);
        expect(h.state.reviewedCount).toBe(1);
        await driver.dispose();
    });

    test.each([
        [
            "setting off",
            (h: FakeHarness) => {
                h.settings = { ...h.settings, enabled: false };
            },
            "off",
        ],
        [
            "paused",
            (h: FakeHarness) => {
                h.paused = true;
            },
            "paused",
        ],
        [
            "user starts report",
            (h: FakeHarness) => {
                h.activeUserReports = 1;
            },
            "waitingForUserReport",
        ],
        [
            "engine removed",
            (h: FakeHarness) => {
                h.engines = [];
            },
            "noEngine",
        ],
    ] as const)(
        "stop reason (%s) cancels running analysis and drops late result without storing",
        async (_label, triggerStop, expectedPhase) => {
            const h = new FakeHarness();
            h.gamesByDb.set("db-mine", [makeGame(1)]);

            let resolveFirst!: (val: GameAnalysis) => void;
            h.analyzeGameMock.mockImplementationOnce(
                () =>
                    new Promise<GameAnalysis>((resolve) => {
                        resolveFirst = resolve;
                    }),
            );

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));

            triggerStop(h);
            h.notifyStore();

            await vi.waitFor(() => expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1"));
            resolveFirst(makeFakeAnalysis(12));
            await driver.waitForIdle();

            expect(h.putAnalysisMock).not.toHaveBeenCalled();
            expect(h.putGameSummaryMock).not.toHaveBeenCalled();
            expect(h.state.phase).toBe(expectedPhase);
            await driver.dispose();
        },
    );

    test("stop reason (engine choice changed) cancels running analysis, drops late result, and restarts with new engine", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);

        let resolveFirst!: (val: GameAnalysis) => void;
        h.analyzeGameMock
            .mockImplementationOnce(
                () =>
                    new Promise<GameAnalysis>((resolve) => {
                        resolveFirst = resolve;
                    }),
            )
            .mockImplementationOnce(async () => makeFakeAnalysis(12));

        const driver = h.createDriver();
        driver.start();
        await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));

        h.engines = [makeEngine("eng-1"), makeEngine("eng-2")];
        h.reportSettings = { ...h.reportSettings, engine: "eng-2" };
        h.notifyStore();

        await vi.waitFor(() => expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1"));
        resolveFirst(makeFakeAnalysis(12));
        await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(2));
        await driver.waitForIdle();

        expect(h.analyzeGameMock.mock.calls[1][3]).toBe("eng-2");
        await driver.dispose();
    });

    test("skips a loaded game whose content id changed since listing", async () => {
        const h = new FakeHarness();
        const listed = makeGame(1, { moves: VALID_12_PLY_MOVES });
        h.gamesByDb.set("db-mine", [listed]);
        h.getDbGameMock.mockResolvedValueOnce(
            makeGame(1, { moves: "1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 *" }),
        );

        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();
        await driver.dispose();
    });

    test("the listing and every put site carry both ratings and the platform", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [
            // Reviewed: the player has White on Lichess.
            makeGame(1, { white_elo: 1850, black_elo: 2010, site: "https://lichess.org/abcd1234" }),
            // Skipped (too short): the player has Black on Chess.com.
            makeGame(2, {
                white: "Opponent",
                black: "Felix",
                white_elo: 1600,
                black_elo: 1500,
                site: "Chess.com INT blitz",
                moves: SHORT_4_PLY_MOVES,
                ply_count: 4,
            }),
            // Failed (unparsable): ratings outside the bound become null, a club is "other".
            makeGame(3, {
                white_elo: 0,
                black_elo: 5000,
                site: "Club Night",
                moves: "1. INVALID_MOVE",
            }),
        ]);

        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        const [, , , , seen] = h.reconcileSourceMock.mock.calls[0];
        expect(
            seen.map(({ rowNumber, userRating, opponentRating, platform }) => ({
                rowNumber,
                userRating,
                opponentRating,
                platform,
            })),
        ).toEqual([
            { rowNumber: 1, userRating: 1850, opponentRating: 2010, platform: "lichess" },
            { rowNumber: 2, userRating: 1500, opponentRating: 1600, platform: "chesscom" },
            { rowNumber: 3, userRating: null, opponentRating: null, platform: "other" },
        ]);
        const puts = h.putGameSummaryMock.mock.calls.map(([input]) => input);
        const byState = (state: string) => puts.find((input) => input.state === state);
        expect(byState("reviewed")).toMatchObject({
            rowNumberHint: 1,
            userRating: 1850,
            opponentRating: 2010,
            platform: "lichess",
        });
        expect(byState("skipped")).toMatchObject({
            rowNumberHint: 2,
            userRating: 1500,
            opponentRating: 1600,
            platform: "chesscom",
        });
        expect(byState("failed")).toMatchObject({
            rowNumberHint: 3,
            userRating: null,
            opponentRating: null,
            platform: "other",
        });
        await driver.dispose();
    });

    test("games outside ply bounds (<10 or >400) are stored as skipped without analysis", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [
            makeGame(1, { moves: SHORT_4_PLY_MOVES, ply_count: 4 }),
            makeGame(2, { moves: makeLongMoves(402), ply_count: 402 }),
        ]);

        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        expect(h.putGameSummaryMock).toHaveBeenCalledTimes(2);
        const states = h.putGameSummaryMock.mock.calls.map(([arg]) => arg.state);
        expect(states).toEqual(["skipped", "skipped"]);
        await driver.dispose();
    });

    test("reuses an existing valid analysis without running engine, and reports invalid cached analysis", async () => {
        const h = new FakeHarness();
        const game = makeGame(1);
        h.gamesByDb.set("db-mine", [game]);

        const parsed = await parseSimplePgn(game.moves, game.fen);
        const mainline = Array.from(treeIteratorMainLine(parsed.root)).map((e) => e.node);
        const derived = deriveReport(makeFakeAnalysis(12).positions, mainline);
        const key = await computeAnalysisKeyFromRoot(parsed.root);
        const storedDoc = buildStoredAnalysisDocument({
            derived,
            engine: "CachedSF",
            goMode: BACKGROUND_ANALYSIS_GO_MODE,
        });
        h.analyses.set(key, {
            rulesVersion: REVIEW_RULES_VERSION,
            document: JSON.stringify(storedDoc),
        });

        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        expect(h.putGameSummaryMock).toHaveBeenCalledTimes(1);
        expect(h.putGameSummaryMock.mock.calls[0][0].state).toBe("reviewed");
        await driver.dispose();

        // Now corrupt the cached analysis: driver reports invalid and runs the engine.
        const h2 = new FakeHarness();
        h2.gamesByDb.set("db-mine", [game]);
        h2.analyses.set(key, { rulesVersion: REVIEW_RULES_VERSION, document: "{corrupt" });
        const driver2 = h2.createDriver();
        driver2.start();
        await driver2.waitForIdle();

        expect(h2.reportInvalidMock).toHaveBeenCalledWith("analysis", key, null);
        expect(h2.analyzeGameMock).toHaveBeenCalledTimes(1);
        expect(h2.putGameSummaryMock).toHaveBeenCalledTimes(1);
        await driver2.dispose();
    });

    const ENGINE_ERROR = { tag: "backend-error", category: "engine-failure", message: "boom" };

    /** The analysis fails for the games `fails` names; the engine check (no moves) works. */
    function failGames(h: FakeHarness, fails: (moves: string[]) => boolean = () => true): void {
        h.analyzeGameMock.mockImplementation(async (_id, _tab, _engine, _engineId, _go, line) => {
            if (line.moves.length > 0 && fails(line.moves)) throw ENGINE_ERROR;
            return makeFakeAnalysis(line.moves.length);
        });
    }

    test("a retired engine, a cancellation and an analysis that cannot be prepared are no tries", async () => {
        const retired = { tag: "backend-error", category: "engine-retired", message: "retired" };
        for (const step of ["analyze", "prepare", "analyzeCheck", "prepareCheck"] as const) {
            const errors = [retired, CANCELLED_ANALYSIS];
            if (step.startsWith("prepare")) errors.push(ENGINE_ERROR);
            for (const error of errors) {
                const h = new FakeHarness();
                h.gamesByDb.set("db-mine", [makeGame(1), makeGame(2, { black: "Other" })]);
                if (step.endsWith("Check")) h.analyzeGameMock.mockRejectedValueOnce(ENGINE_ERROR);
                if (step === "prepareCheck") h.prepareAnalysisMock.mockResolvedValueOnce("op");
                const mock = step.startsWith("analyze") ? h.analyzeGameMock : h.prepareAnalysisMock;
                mock.mockRejectedValueOnce(error);
                const driver = h.createDriver();
                driver.start();
                await driver.waitForIdle();
                // The pass ends: the second game is not tried either.
                expect(h.prepareAnalysisMock).toHaveBeenCalledTimes(step.endsWith("Check") ? 2 : 1);
                expect(h.putGameSummaryMock).not.toHaveBeenCalled();
                expect(h.state.phase).toBe("idle");
                await driver.dispose();
            }
        }
    });

    test.each([1, 5])(
        "a broken engine costs none of %i waiting games a try, and all are reviewed once it works",
        async (count) => {
            const h = new FakeHarness();
            h.gamesByDb.set(
                "db-mine",
                Array.from({ length: count }, (_, i) => makeGame(i + 1, { black: `Opp${i}` })),
            );
            h.analyzeGameMock.mockRejectedValue(ENGINE_ERROR);
            const driver = h.createDriver();
            driver.start();
            await driver.waitForIdle();
            h.notifyResume();
            await driver.waitForIdle();

            // Each pass: the newest game, then the check with the same engine.
            expect(h.analyzeGameMock).toHaveBeenCalledTimes(4);
            const [game, check] = h.analyzeGameMock.mock.calls;
            expect(check[4]).toEqual({ t: "Time", c: 100 });
            expect(check[5]).toMatchObject({ fen: INITIAL_FEN, moves: [] });
            expect([check[2], check[3], check[6]]).toEqual([game[2], game[3], game[6]]);
            expect(check[0]).not.toBe(game[0]);
            expect(h.putGameSummaryMock).not.toHaveBeenCalled();
            expect(h.state.phase).toBe("engineFailed");

            h.analyzeGameMock.mockImplementation(async (_id, _tab, _e, _eId, _go, line) =>
                makeFakeAnalysis(line.moves.length),
            );
            h.notifyResume();
            await driver.waitForIdle();
            expect(h.state).toMatchObject({ phase: "idle", reviewedCount: count, failedCount: 0 });
            await driver.dispose();
        },
    );

    test("a game that fails with a working engine is given up after two tries", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        failGames(h);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        for (let pass = 0; pass < 2; pass++) {
            expect(h.state.phase).toBe("idle");
            driver.requestPassNow();
            await driver.waitForIdle();
        }
        const attempts = h.putGameSummaryMock.mock.calls.map(([input]) => input.failedAttempts);
        expect(attempts).toEqual([1, 2]);
        await driver.dispose();
    });

    test("three games in a row that fail with an engine that passes the check stop the reviewer", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set(
            "db-mine",
            [1, 2, 3, 4].map((id) => makeGame(id, { black: `Opp${id}` })),
        );
        failGames(h);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(h.state).toMatchObject({ phase: "engineFailed", failedCount: 3 });
        await driver.dispose();
    });

    test("a pause during the engine check cancels it and stores no try", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        let failCheck!: (error: unknown) => void;
        h.analyzeGameMock.mockRejectedValueOnce(ENGINE_ERROR).mockImplementationOnce(
            () =>
                new Promise<GameAnalysis>((_, reject) => {
                    failCheck = reject;
                }),
        );
        const driver = h.createDriver();
        driver.start();
        await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(2));
        h.paused = true;
        h.notifyStore();
        expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-2");
        // The late failure of the stopped check says nothing about the engine.
        failCheck(ENGINE_ERROR);
        await vi.waitFor(() => expect(h.state.phase).toBe("paused"));
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();
        h.paused = false;
        h.notifyStore();
        await vi.waitFor(() => expect(h.state).toMatchObject({ phase: "idle", reviewedCount: 1 }));
        await driver.dispose();
    });

    /** The opponents of the games whose review or failed try was stored, in that order. */
    async function storedOpponents(h: FakeHarness): Promise<string[]> {
        const names = new Map<string, string>();
        for (const game of Array.from(h.gamesByDb.values()).flat()) {
            names.set(await computeGameContentId(game), game.black);
        }
        return h.putGameSummaryMock.mock.calls.map(([input]) => names.get(input.contentId)!);
    }

    /** Twelve plies that end with `last`, so that no other game's stored analysis covers them. */
    const movesEndingWith = (last: string) => OTHER_12_PLY_MOVES.replace("h6", last);

    /** The listings, analyses and stored games, in their order. */
    const workOf = (h: FakeHarness) =>
        h.events
            .map((e) => e.split(":")[0])
            .filter((e) => /^(getGames|analyzeGame|putSummary)$/.test(e));

    test("a game that arrives during automatic work is reviewed next, also in another source", async () => {
        for (const [db, source] of [
            ["db-mine", MINE_SOURCE],
            ["db-other", OTHER_SOURCE],
        ] as const) {
            const h = new FakeHarness();
            h.dbHandles.set("other.db3", makeDbHandle("db-other"));
            h.identity = { ...h.identity, sources: [MINE_SOURCE, OTHER_SOURCE] };
            const old = (id: number, last: string) =>
                makeGame(id, {
                    date: `2026.11.1${9 - id}`,
                    black: `Old${id}`,
                    moves: movesEndingWith(last),
                });
            h.gamesByDb.set("db-mine", [old(1, "h6"), old(3, "a6"), old(4, "b6")]);
            h.gamesByDb.set("db-other", [old(2, "c6")]);
            h.analyzeGameMock.mockImplementationOnce(async (_id, _tab, _e, _eId, _go, line) => {
                const played = makeGame(9, { date: "2026.11.27", black: "New" });
                h.gamesByDb.set(db, [played, ...h.gamesByDb.get(db)!]);
                h.notifyDbWrite();
                return makeFakeAnalysis(line.moves.length);
            });
            const driver = h.createDriver();
            driver.start();
            await driver.waitForIdle();
            expect([source.fileName, await storedOpponents(h)]).toEqual([
                source.fileName,
                ["Old1", "New", "Old2", "Old3", "Old4"],
            ]);
            // One new listing for the write, none for the other analyses.
            expect(h.analyzeGameMock).toHaveBeenCalledTimes(5);
            expect(h.listSourcesMock).toHaveBeenCalledTimes(2);
            await driver.dispose();
        }
    });

    test("a write ends the pass neither after a review without the engine nor between requests", async () => {
        const cached = new FakeHarness();
        cached.gamesByDb.set(
            "db-mine",
            ["A", "B", "C"].map((black, i) => makeGame(i + 1, { black })),
        );
        const store = cached.putGameSummaryMock.getMockImplementation()!;
        cached.putGameSummaryMock.mockImplementation(async (input) => {
            // The second game takes the stored analysis of the first.
            if (cached.putGameSummaryMock.mock.calls.length === 2) cached.notifyDbWrite();
            return store(input);
        });
        const first = cached.createDriver();
        first.start();
        await first.waitForIdle();
        expect(workOf(cached)).toEqual([
            "getGames",
            "analyzeGame",
            "putSummary",
            "putSummary",
            "putSummary",
            "getGames",
        ]);
        await first.dispose();

        const requested = new FakeHarness();
        requested.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
        const games = ["h6", "a6"].map((last, i) =>
            makeGame(i + 1, { moves: movesEndingWith(last) }),
        );
        requested.gamesByDb.set("db-mine", games);
        for (const game of games) await requested.request(game);
        const analyze = requested.analyzeGameMock.getMockImplementation()!;
        requested.analyzeGameMock.mockImplementationOnce(async (...args) => {
            requested.notifyDbWrite();
            return analyze(...args);
        });
        const second = requested.createDriver();
        second.start();
        await second.waitForIdle();
        expect(workOf(requested)).toEqual([
            "getGames",
            "analyzeGame",
            "putSummary",
            "analyzeGame",
            "putSummary",
        ]);
        await second.dispose();
    });

    test("a game that failed is not tried again by the pass a write asked for, but by a later one", async () => {
        for (const others of [[], ["B", "C"]]) {
            const h = new FakeHarness();
            h.gamesByDb.set("db-mine", [
                makeGame(1, { date: "2026.11.20", black: "Fails" }),
                ...others.map((black, i) =>
                    makeGame(i + 2, { date: "2026.11.19", black, moves: OTHER_12_PLY_MOVES }),
                ),
            ]);
            failGames(h, (moves) => {
                h.notifyDbWrite();
                return moves[0] === "e2e4";
            });
            const driver = h.createDriver();
            driver.start();
            await driver.waitForIdle();
            expect(await storedOpponents(h)).toEqual(["Fails", ...others]);
            driver.requestPassNow();
            await driver.waitForIdle();
            expect(await storedOpponents(h)).toEqual(["Fails", ...others, "Fails"]);
            await driver.dispose();
        }
    });

    test("a source that fails during the merged queue leaves the games of the others", async () => {
        const h = new FakeHarness();
        h.dbHandles.set("other.db3", makeDbHandle("db-other"));
        h.identity = { ...h.identity, sources: [MINE_SOURCE, OTHER_SOURCE] };
        h.gamesByDb.set("db-mine", [
            makeGame(1, { date: "2026.11.20", black: "A" }),
            makeGame(2, { date: "2026.11.18", black: "C" }),
        ]);
        h.gamesByDb.set("db-other", [makeGame(3, { date: "2026.11.19", black: "B" })]);
        h.getDbGameMock.mockRejectedValueOnce(new Error("read"));
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(await storedOpponents(h)).toEqual(["B"]);
        expect(h.state.sources[MINE_SOURCE_ID]).toMatchObject({ kind: "failed" });
        expect(h.state.sources[OTHER_SOURCE_ID]).toMatchObject({ kind: "ok" });
        await driver.dispose();
    });

    test("unavailable and storage stop driver; tooLarge and invalidInput fail one game only", async () => {
        // tooLarge fails game 1 only, game 2 succeeds.
        const h1 = new FakeHarness();
        h1.gamesByDb.set("db-mine", [
            makeGame(1, { date: "2026.11.21" }),
            makeGame(2, { date: "2026.11.20" }),
        ]);
        h1.putAnalysisMock
            .mockRejectedValueOnce(new ReviewCacheCommandError("tooLarge"))
            .mockResolvedValue(undefined);
        const d1 = h1.createDriver();
        d1.start();
        await d1.waitForIdle();
        expect(h1.state.phase).toBe("idle");
        expect(h1.state.failedCount).toBe(1);
        expect(h1.state.reviewedCount).toBe(1);
        await d1.dispose();

        // unavailable stops driver in storeUnavailable.
        const h2 = new FakeHarness();
        h2.gamesByDb.set("db-mine", [makeGame(1)]);
        h2.reconcileSourceMock.mockRejectedValueOnce(new ReviewCacheCommandError("unavailable"));
        const d2 = h2.createDriver();
        d2.start();
        await d2.waitForIdle();
        expect(h2.state.phase).toBe("storeUnavailable");
        await d2.dispose();

        // storage also stops driver in storeUnavailable.
        const h3 = new FakeHarness();
        h3.gamesByDb.set("db-mine", [makeGame(1)]);
        h3.putAnalysisMock.mockRejectedValueOnce(new ReviewCacheCommandError("storage"));
        const d3 = h3.createDriver();
        d3.start();
        await d3.waitForIdle();
        expect(h3.state.phase).toBe("storeUnavailable");
        await d3.dispose();
    });

    test("failing source leaves other sources running and changes no counts; no work between listing pages", async () => {
        const h = new FakeHarness();
        h.identity = {
            excluded: [],
            names: ["Felix"],
            sources: [
                { kind: "database", fileName: "bad.db3" },
                { kind: "database", fileName: "good.db3" },
            ],
        };
        h.dbHandles.set("bad.db3", makeDbHandle("db-bad"));
        h.dbHandles.set("good.db3", makeDbHandle("db-good"));
        h.gamesByDb.set("db-good", [
            makeGame(1, { date: "2026.11.21" }),
            makeGame(2, { date: "2026.11.20" }),
            makeGame(3, { date: "2026.11.19" }),
        ]);

        const origGetGames = h.getGamesMock.getMockImplementation()!;
        h.getGamesMock.mockImplementation(async (db, q) => {
            if (db.id.id === "db-bad") {
                throw { tag: "backend-error", category: "io", message: "disk error" };
            }
            return origGetGames(db, q);
        });

        const driver = h.createDriver({ listingPageSize: 2 });
        driver.start();
        await driver.waitForIdle();

        // bad.db3 failed without calling reconcileSource; good.db3 listed all pages before any work.
        expect(h.state.sources["database:bad.db3"]?.kind).toBe("failed");
        expect(h.state.sources["database:good.db3"]?.kind).toBe("ok");
        expect(h.reconcileSourceMock).toHaveBeenCalledTimes(1);
        expect(h.reconcileSourceMock.mock.calls[0][0]).toBe("database:good.db3");

        const goodListingEnd = h.events.indexOf("reconcile:database:good.db3:full");
        const firstWorkEvent = h.events.findIndex((e) => e.startsWith("getDbGame:"));
        expect(goodListingEnd).toBeGreaterThan(-1);
        expect(firstWorkEvent).toBeGreaterThan(goodListingEnd);
        await driver.dispose();
    });

    test("failed page reads row by row leaving bad row out; cancelled row-by-row or cancelled page ends without cleanup", async () => {
        // 1. Page 1 fails; row 2 fails; rows 1 and 3 succeed -> unreadableRows = 1, listing succeeds.
        const h1 = new FakeHarness();
        const g1 = makeGame(1, { date: "2026.11.22" });
        const g2 = makeGame(2, { date: "2026.11.21" });
        const g3 = makeGame(3, { date: "2026.11.20" });
        h1.gamesByDb.set("db-mine", [g1, g2, g3]);
        h1.getGamesMock.mockImplementation(async (_db, q) => {
            const pageSize = q.options?.pageSize;
            const page = q.options?.page;
            if (pageSize === 3 && page === 1) {
                throw { tag: "backend-error", category: "io", message: "bad row" };
            }
            if (pageSize === 1) {
                if (page === 1) return { data: [g1], count: null };
                if (page === 2) {
                    throw { tag: "backend-error", category: "io", message: "corrupt row 2" };
                }
                if (page === 3) return { data: [g3], count: null };
                return { data: [], count: null };
            }
            return { data: [], count: null };
        });

        const d1 = h1.createDriver({ listingPageSize: 3 });
        d1.start();
        await d1.waitForIdle();
        expect(h1.state.sources["database:mine.db3"]).toEqual({
            kind: "ok",
            unreadableRows: 1,
            unmatchedGames: 0,
        });
        expect(h1.state.reviewedCount).toBe(2);
        await d1.dispose();

        // 2. Cancellation during row-by-row reading ends listing as cancelled without cleanup.
        const h2 = new FakeHarness();
        h2.gamesByDb.set("db-mine", [g1, g2, g3]);
        h2.getGamesMock.mockImplementation(async (_db, q) => {
            if (q.options?.pageSize === 3) {
                throw { tag: "backend-error", category: "io", message: "page error" };
            }
            if (q.options?.pageSize === 1 && q.options?.page === 1) {
                return { data: [g1], count: null };
            }
            throw { tag: "backend-error", category: "cancellation", message: "cancelled" };
        });
        const d2 = h2.createDriver({ listingPageSize: 3 });
        d2.start();
        await d2.waitForIdle();
        expect(h2.reconcileSourceMock).not.toHaveBeenCalled();
        expect(h2.state.sources["database:mine.db3"]).toBeUndefined();
        await d2.dispose();

        // 3. Cancelled page ends listing without cleanup or failure.
        const h3 = new FakeHarness();
        h3.getGamesMock.mockRejectedValueOnce({
            tag: "backend-error",
            category: "cancellation",
            message: "cancelled",
        });
        const d3 = h3.createDriver({ listingPageSize: 3 });
        d3.start();
        await d3.waitForIdle();
        expect(h3.reconcileSourceMock).not.toHaveBeenCalled();
        await d3.dispose();
    });

    test("review window filters partial and unknown dates, and a game no longer listed is hidden, not lost", async () => {
        const h = new FakeHarness();
        const recent = makeGame(1, { date: "2026.10.??" });
        const oldPartial = makeGame(2, { date: "2025.11.??" }); // 2025-11-01 < 2025-11-28
        const unknown = makeGame(3, { date: "????.??.??" });
        h.gamesByDb.set("db-mine", [recent, oldPartial, unknown]);

        const driver = h.createDriver({ maxListingGames: 5000 });
        driver.start();
        await driver.waitForIdle();

        // Only `recent` is within the 12-month window.
        expect(h.state.reviewedCount).toBe(1);
        expect(h.summaries.size).toBe(1);

        // `recent` leaves the source: its review waits hidden, however many listings miss it.
        h.gamesByDb.set("db-mine", [oldPartial, unknown]);
        for (let listing = 0; listing < 3; listing++) {
            driver.requestPassNow();
            await driver.waitForIdle();
            expect(h.summaries.size).toBe(1);
            expect(h.state.reviewedCount).toBe(0);
        }

        // Back in the source it is shown again, without another review.
        h.gamesByDb.set("db-mine", [recent, oldPartial, unknown]);
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(h.state.reviewedCount).toBe(1);
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        await driver.dispose();

        // Source over the listing limit: a game older than what was read may still be there.
        const hLimit = new FakeHarness();
        hLimit.gamesByDb.set("db-mine", [recent, oldPartial]);
        const dLimit = hLimit.createDriver({ listingPageSize: 1, maxListingGames: 2 });
        dLimit.start();
        await dLimit.waitForIdle();
        expect(hLimit.summaries.size).toBe(1);

        // Replace the 2 games at the top so `recent` is pushed past maxListingGames (2).
        hLimit.gamesByDb.set("db-mine", [
            makeGame(10, { date: "2026.11.25", white: "OtherA", black: "OtherB" }),
            makeGame(11, { date: "2026.11.24", white: "OtherA", black: "OtherB" }),
        ]);
        dLimit.requestPassNow();
        await dLimit.waitForIdle();
        dLimit.requestPassNow();
        await dLimit.waitForIdle();
        expect(hLimit.shown()).toHaveLength(1);
        await dLimit.dispose();
    });

    test("listing keeps fixed pageSize so OFFSET never drifts on unreadable page-1 row over limit and exact limit", async () => {
        // 1. Source with 9 games, listingPageSize = 3, maxListingGames = 7, row 2 on page 1 unreadable.
        //    Page 1 row-by-row yields 2 rows (1,3); page 2 yields 3 rows (4,5,6); remaining is 2 (< 3).
        //    Page 3 must still request pageSize = 3 (OFFSET 6 -> rows 7,8,9, sliced to 7,8), NOT pageSize = 2 (OFFSET 4).
        const h = new FakeHarness();
        const games = Array.from({ length: 9 }, (_, i) =>
            makeGame(i + 1, { date: `2026.11.${String(25 - i).padStart(2, "0")}` }),
        );
        h.gamesByDb.set("db-mine", games);
        const pageSizesSeen: number[] = [];
        h.getGamesMock.mockImplementation(async (_db, q) => {
            const page = q.options?.page ?? 1;
            const pageSize = q.options?.pageSize ?? 100;
            if (pageSize > 1) pageSizesSeen.push(pageSize);
            if (page === 1 && pageSize === 3) {
                throw { tag: "backend-error", category: "io", message: "corrupt row 2" };
            }
            if (pageSize === 1) {
                if (page === 2) {
                    throw { tag: "backend-error", category: "io", message: "corrupt row 2" };
                }
                const row = games[page - 1];
                return { data: row ? [row] : [], count: null };
            }
            const offset = (page - 1) * pageSize;
            return { data: games.slice(offset, offset + pageSize), count: null };
        });

        const d = h.createDriver({ listingPageSize: 3, maxListingGames: 7 });
        d.start();
        await d.waitForIdle();

        // Every full-page request used the exact fixed pageSize = 3 (never shrank to 2).
        expect(pageSizesSeen).toEqual([3, 3, 3]);
        expect(h.reconcileSourceMock).toHaveBeenCalledTimes(1);
        const [, , , , seen, coverage] = h.reconcileSourceMock.mock.calls[0];
        expect(seen.map((s) => s.rowNumber)).toEqual([1, 3, 4, 5, 6, 7, 8]);
        expect(coverage.kind).toBe("unknown");
        await d.dispose();

        // 2. Source of exact limit (6 games, pageSize = 3, maxListingGames = 6):
        //    Page 2 returns 3 rows (full page) -> the listing must not count as complete.
        const hExact = new FakeHarness();
        const sixGames = Array.from({ length: 6 }, (_, i) =>
            makeGame(i + 1, { date: `2026.11.${String(25 - i).padStart(2, "0")}` }),
        );
        hExact.gamesByDb.set("db-mine", sixGames);
        const dExact = hExact.createDriver({ listingPageSize: 3, maxListingGames: 6 });
        dExact.start();
        await dExact.waitForIdle();
        expect(hExact.reconcileSourceMock).toHaveBeenCalledTimes(1);
        expect(hExact.reconcileSourceMock.mock.calls[0][4]).toHaveLength(6);
        expect(hExact.reconcileSourceMock.mock.calls[0][5]).toEqual({
            kind: "newerThan",
            dateKey: "20261120",
        });
        await dExact.dispose();
    });

    test("oversized untrusted header fields never abort a pass, and failed attempts still advance", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [
            makeGame(1, {
                date: "2026.11.22",
                black: "O".repeat(650),
                time_control: "300+0" + " ".repeat(200),
                time: "12:34:56 (imported from club archive with long note)",
            }),
            makeGame(2, {
                date: "2026.11.21",
                time: "23:59:59 (another overly long time string for cache)",
            }),
        ]);
        // Simulate a cache invalidInput rejection on game 1's reviewed write (with its sheet, and
        // again with the mark the reviewer then falls back to), while game 1's failed summary write
        // succeeds (because gameTime is bounded <= 32 UTF-8 bytes!).
        const origPutSummary = h.putGameSummaryMock.getMockImplementation()!;
        let rejecting = true;
        h.putGameSummaryMock.mockImplementation(async (input) => {
            if (
                input.gameTime !== null &&
                new TextEncoder().encode(input.gameTime).length > MAX_STORED_GAME_TIME_BYTES
            ) {
                throw new ReviewCacheCommandError("invalidInput");
            }
            if (rejecting && input.rowNumberHint === 1 && input.state === "reviewed") {
                if (input.sheet?.kind === "failed") rejecting = false;
                throw new ReviewCacheCommandError("invalidInput");
            }
            return origPutSummary(input);
        });

        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        expect(h.state.phase).toBe("idle");
        expect(h.state.currentGame).toBeNull();
        expect(h.state.failedCount).toBe(1);
        expect(h.state.reviewedCount).toBe(1);

        // Second pass retries game 1 and advances failedAttempts to 2 when it fails again.
        rejecting = true;
        driver.requestPassNow();
        await driver.waitForIdle();
        const attemptsForGame1 = h.putGameSummaryMock.mock.calls
            .filter(([arg]) => arg.rowNumberHint === 1 && arg.state === "failed")
            .map(([arg]) => arg.failedAttempts);
        expect(attemptsForGame1).toEqual([1, 2]);
        await driver.dispose();
    });

    test("unexpected error inside runPass is logged, resets to idle, schedules next pass, and stopActiveRun does not reject", async () => {
        prodMocks.warn.mockClear();
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        let shouldThrow = true;
        h.getIdentityHook = () => {
            if (shouldThrow) {
                shouldThrow = false;
                throw new Error("boom-inside-runPass");
            }
            return h.identity;
        };

        const driver = h.createDriver({ idlePollIntervalMs: 600_000 });
        driver.start();
        await driver.waitForIdle();

        expect(prodMocks.warn).toHaveBeenCalledWith(
            expect.stringContaining("unexpected pass failure"),
        );
        expect(h.state.phase).toBe("idle");
        expect(h.state.currentGame).toBeNull();
        expect(h.scheduledDelays).toContain(600_000);
        await expect(driver.dispose()).resolves.toBeUndefined();
    });

    test("unmarking the last source hides its reviews and resets counts", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(h.state.reviewedCount).toBe(1);
        expect(h.summaries.size).toBe(1);

        // User unmarks the last source so 0 sources remain.
        h.identity = { excluded: [], names: ["Felix"], sources: [] };
        h.notifyStore();
        await driver.waitForIdle();

        expect(h.pruneSourcesMock).toHaveBeenLastCalledWith(
            [],
            [MINE_SOURCE_ID],
            REVIEW_RULES_VERSION,
        );
        expect(h.summaries.size).toBe(1);
        expect(h.shown()).toEqual([]);
        expect(h.state.reviewedCount).toBe(0);
        expect(h.state.failedCount).toBe(0);
        await driver.dispose();
    });

    test("linkedCollectionsSupported failure rejects listSources and never prunes cached summaries", async () => {
        prodMocks.linkedCollectionsSupported.mockRejectedValueOnce(new Error("ipc failed"));
        const atomStore = createStore();
        const prodNative = createProductionBackgroundReviewerNative(atomStore);
        await expect(prodNative.listSources()).rejects.toThrow("ipc failed");

        // In the driver, a failing listSources never calls pruneSources and returns to idle.
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(h.summaries.size).toBe(1);

        const pruneCallsBefore = h.pruneSourcesMock.mock.calls.length;
        h.listSourcesMock.mockRejectedValueOnce(new Error("linkedCollectionsSupported failed"));
        driver.requestPassNow();
        await driver.waitForIdle();

        expect(h.pruneSourcesMock).toHaveBeenCalledTimes(pruneCallsBefore);
        expect(h.summaries.size).toBe(1);
        expect(h.state.phase).toBe("idle");
        await driver.dispose();
    });

    test("backend EngineRetired and cancellation while token is current leave driver idle, schedule next pass, and record no attempt", async () => {
        for (const category of ["engine-retired", "cancellation"] as const) {
            const h = new FakeHarness();
            h.gamesByDb.set("db-mine", [makeGame(1)]);
            h.analyzeGameMock.mockRejectedValueOnce({
                tag: "backend-error",
                category,
                message: category,
            });
            const driver = h.createDriver({ idlePollIntervalMs: 600_000 });
            driver.start();
            await driver.waitForIdle();
            expect(h.putGameSummaryMock).not.toHaveBeenCalled();
            expect(h.state.phase).toBe("idle");
            expect(h.state.currentGame).toBeNull();
            expect(h.scheduledDelays).toContain(600_000);
            await driver.dispose();
        }
    });

    test("in-place engine upgrade (same id, new binary handle) cancels active run, restarts, and clears engineFailed", async () => {
        // 1. In-flight run is cancelled and restarted with the new binary handle.
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);

        let resolveFirst!: (val: GameAnalysis) => void;
        h.analyzeGameMock
            .mockImplementationOnce(
                () =>
                    new Promise<GameAnalysis>((resolve) => {
                        resolveFirst = resolve;
                    }),
            )
            .mockImplementationOnce(async () => makeFakeAnalysis(12));

        const driver = h.createDriver();
        driver.start();
        await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));

        const upgraded = makeEngine("eng-1");
        upgraded.handle = { id: { id: "bin-eng-1-upgraded" }, kind: "engine" };
        h.engines = [upgraded];
        h.notifyStore();

        await vi.waitFor(() => expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1"));
        resolveFirst(makeFakeAnalysis(12));
        await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(2));
        await driver.waitForIdle();

        expect(h.analyzeGameMock.mock.calls[1][2]).toEqual({
            id: { id: "bin-eng-1-upgraded" },
            kind: "engine",
        });
        await driver.dispose();

        // 2. Entering engineFailed (3 failures), then upgrading eng-1 in place clears engineFailed and resumes.
        const hFail = new FakeHarness();
        hFail.gamesByDb.set("db-mine", [
            makeGame(1, { date: "2026.11.20" }),
            makeGame(2, { date: "2026.11.21" }),
            makeGame(3, { date: "2026.11.22" }),
            makeGame(4, { date: "2026.11.23" }),
        ]);
        hFail.analyzeGameMock.mockRejectedValue({
            tag: "backend-error",
            category: "engine-failure",
            message: "broken binary",
        });
        const dFail = hFail.createDriver();
        dFail.start();
        await dFail.waitForIdle();
        expect(hFail.state.phase).toBe("engineFailed");

        // Upgrade eng-1 in place with a working binary handle (same id).
        hFail.analyzeGameMock.mockReset();
        hFail.analyzeGameMock.mockResolvedValue(makeFakeAnalysis(12));
        const fixedEngine = makeEngine("eng-1");
        fixedEngine.handle = { id: { id: "bin-eng-1-fixed" }, kind: "engine" };
        hFail.engines = [fixedEngine];
        hFail.notifyStore();
        await dFail.waitForIdle();

        expect(hFail.state.phase).toBe("idle");
        expect(hFail.state.reviewedCount).toBe(4);
        await dFail.dispose();
    });

    test("production native readRepertoireSnapshot hydrates via refreshRepertoireIndex before reading", async () => {
        const workspace: FileWorkspaceHandle = {
            id: { id: "files-ws-1" },
            kind: "fileWorkspace",
        };
        const atomStore = createStore();
        atomStore.set(fileWorkspaceAtom, workspace);

        const hydrated: RepertoireSnapshot = {
            signature: "read-1",
            files: [],
            partial: false,
            partialReason: null,
        };
        const callOrder: string[] = [];
        prodMocks.refreshRepertoireIndex.mockImplementationOnce(async (ws: unknown) => {
            callOrder.push("refresh");
            expect(ws).toEqual(workspace);
        });
        prodMocks.readRepertoireIndex.mockImplementationOnce((ws: unknown) => {
            callOrder.push("read");
            expect(ws).toEqual(workspace);
            return hydrated;
        });

        const prodNative = createProductionBackgroundReviewerNative(atomStore);
        const snap = await prodNative.readRepertoireSnapshot();
        expect(callOrder).toEqual(["refresh", "read"]);
        expect(snap).toEqual(hydrated);
    });

    test("requestPassNow while a pass runs triggers an immediate follow-up pass", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        let resolveFirst!: (val: GameAnalysis) => void;
        h.analyzeGameMock
            .mockImplementationOnce(
                () =>
                    new Promise<GameAnalysis>((resolve) => {
                        resolveFirst = resolve;
                    }),
            )
            .mockImplementationOnce(async () => makeFakeAnalysis(12));

        const driver = h.createDriver();
        driver.start();
        await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));

        // Add game 2 and trigger while pass 1 is still reviewing game 1.
        h.gamesByDb.set("db-mine", [makeGame(1), makeGame(2, { date: "2026.11.21" })]);
        driver.requestPassNow();

        resolveFirst(makeFakeAnalysis(12));
        await driver.waitForIdle();

        // Both games were reviewed without waiting for the 10-minute idle poll!
        expect(h.state.reviewedCount).toBe(2);
        expect(h.reconcileSourceMock).toHaveBeenCalledTimes(2);
        await driver.dispose();
    });

    describe("a change of what a pass reads at its start restarts a running pass", () => {
        /**
         * Keeps the engine analysis with the given 1-based call number open until the test
         * settles it, as a game under analysis is while the user changes a setting.
         */
        function holdAnalysis(h: FakeHarness, callNumber = 1) {
            let settle!: { resolve: (value: GameAnalysis) => void; reject: (e: unknown) => void };
            for (let call = 1; call < callNumber; call++) {
                h.analyzeGameMock.mockImplementationOnce(async () => makeFakeAnalysis(12));
            }
            h.analyzeGameMock.mockImplementationOnce(
                () =>
                    new Promise<GameAnalysis>((resolve, reject) => {
                        settle = { resolve, reject };
                    }),
            );
            return {
                /** The engine answers; after a cancellation its answer comes too late. */
                answer: () => settle.resolve(makeFakeAnalysis(12)),
                /** The engine reports the cancellation, as the real one does. */
                reportCancelled: () => settle.reject(CANCELLED_ANALYSIS),
            };
        }

        function addOtherSource(h: FakeHarness): void {
            h.dbHandles.set("other.db3", makeDbHandle("db-other"));
            h.gamesByDb.set("db-other", [
                makeGame(2, { date: "2026.11.21", moves: OTHER_12_PLY_MOVES }),
            ]);
        }

        /**
         * The new pass starts in a later microtask than the end of the cancelled one, so a bare
         * `waitForIdle` could return between the two.
         */
        async function waitForRestartedPass(
            h: FakeHarness,
            driver: BackgroundReviewer,
        ): Promise<void> {
            await vi.waitFor(() => expect(h.listSourcesMock).toHaveBeenCalledTimes(2));
            await driver.waitForIdle();
        }

        /** The downloaded games of the Chess.com account "Felix": one game under analysis. */
        function addAccountDatabase(h: FakeHarness): void {
            h.dbHandles.set(ACCOUNT_SOURCE.fileName, makeDbHandle("db-account"));
            h.gamesByDb.set("db-account", [
                makeGame(2, { date: "2026.11.21", moves: OTHER_12_PLY_MOVES }),
            ]);
        }

        function expectNoFailedAttempt(h: FakeHarness): void {
            expect(h.putGameSummaryMock.mock.calls.map(([input]) => input.state)).not.toContain(
                "failed",
            );
            expect(h.state.failedCount).toBe(0);
        }

        test("a source switched off stops the pass, prunes that source and starts a new pass without it", async () => {
            const h = new FakeHarness();
            addOtherSource(h);
            h.identity = { excluded: [], names: ["Felix"], sources: [MINE_SOURCE, OTHER_SOURCE] };
            h.gamesByDb.set("db-mine", [makeGame(1, { date: "2026.11.22" })]);
            // The game of mine.db3 is reviewed, the older one of other.db3 is under analysis.
            const held = holdAnalysis(h, 2);

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(2));
            expect(h.state.reviewedCount).toBe(1);
            expect(h.state.currentGame).not.toBeNull();

            const eventsBeforeSwitch = h.events.length;
            h.identity = { ...h.identity, sources: [OTHER_SOURCE] };
            h.notifyStore();

            expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-2");
            held.answer();
            await waitForRestartedPass(h, driver);

            expect(h.pruneSourcesMock).toHaveBeenLastCalledWith(
                [OTHER_SOURCE_ID],
                [MINE_SOURCE_ID],
                REVIEW_RULES_VERSION,
            );
            expect(Array.from(h.shown(), (row) => row.input.sourceId)).toEqual([OTHER_SOURCE_ID]);
            expect(
                h.events.slice(eventsBeforeSwitch).filter((event) => event.includes("db-mine")),
            ).toEqual([]);
            // The late answer of the cancelled analysis is dropped: the game is analysed again.
            expect(h.analyzeGameMock).toHaveBeenCalledTimes(3);
            expect(h.putAnalysisMock).toHaveBeenCalledTimes(2);
            expectNoFailedAttempt(h);
            expect(h.state.reviewedCount).toBe(1);
            expect(Object.keys(h.state.sources)).toEqual([OTHER_SOURCE_ID]);
            expect(h.state.phase).toBe("idle");
            expect(h.state.currentGame).toBeNull();
            await driver.dispose();
        });

        test("a source switched on is read at once, and the cancelled game counts no failed attempt", async () => {
            const h = new FakeHarness();
            addOtherSource(h);
            h.gamesByDb.set("db-mine", [makeGame(1)]);
            const held = holdAnalysis(h);

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));
            expect(h.events.filter((event) => event.includes("db-other"))).toEqual([]);

            h.identity = { ...h.identity, sources: [MINE_SOURCE, OTHER_SOURCE] };
            h.notifyStore();

            expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1");
            held.reportCancelled();
            await waitForRestartedPass(h, driver);

            expect(h.pruneSourcesMock).toHaveBeenLastCalledWith(
                [MINE_SOURCE_ID, OTHER_SOURCE_ID],
                [],
                REVIEW_RULES_VERSION,
            );
            expect(h.events).toContain("getGames:db-other:p1:s10");
            expectNoFailedAttempt(h);
            expect(h.state.reviewedCount).toBe(2);
            expect(Object.keys(h.state.sources).sort()).toEqual([MINE_SOURCE_ID, OTHER_SOURCE_ID]);
            await driver.dispose();
        });

        test("a connected account's source switched off stops the pass and prunes that source", async () => {
            const h = new FakeHarness();
            addAccountDatabase(h);
            h.sessions = [makeChessComSession("Felix")];
            h.gamesByDb.set("db-mine", [makeGame(1)]);
            // The game of mine.db3 is reviewed, the account's game is under analysis.
            const held = holdAnalysis(h, 2);

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(2));
            expect(h.events).toContain("getGames:db-account:p1:s10");

            const eventsBeforeSwitch = h.events.length;
            h.identity = { ...h.identity, excluded: [ACCOUNT_SOURCE] };
            h.notifyStore();

            expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-2");
            held.reportCancelled();
            await waitForRestartedPass(h, driver);

            expect(h.pruneSourcesMock).toHaveBeenLastCalledWith(
                [MINE_SOURCE_ID],
                [ACCOUNT_SOURCE_ID],
                REVIEW_RULES_VERSION,
            );
            expect(
                h.events.slice(eventsBeforeSwitch).filter((event) => event.includes("db-account")),
            ).toEqual([]);
            expect(Object.keys(h.state.sources)).toEqual([MINE_SOURCE_ID]);
            expect(h.state.reviewedCount).toBe(1);
            expectNoFailedAttempt(h);
            expect(h.state.phase).toBe("idle");
            await driver.dispose();
        });

        test("a connected account's source switched on again is read at once", async () => {
            const h = new FakeHarness();
            addAccountDatabase(h);
            h.sessions = [makeChessComSession("Felix")];
            h.identity = { ...h.identity, excluded: [ACCOUNT_SOURCE] };
            h.gamesByDb.set("db-mine", [makeGame(1)]);
            const held = holdAnalysis(h);

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));
            expect(h.events.filter((event) => event.includes("db-account"))).toEqual([]);

            h.identity = { ...h.identity, excluded: [] };
            h.notifyStore();

            expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1");
            held.reportCancelled();
            await waitForRestartedPass(h, driver);

            expect(h.pruneSourcesMock).toHaveBeenLastCalledWith(
                [MINE_SOURCE_ID, ACCOUNT_SOURCE_ID],
                [],
                REVIEW_RULES_VERSION,
            );
            expect(h.events).toContain("getGames:db-account:p1:s10");
            expect(h.state.reviewedCount).toBe(2);
            expectNoFailedAttempt(h);
            await driver.dispose();
        });

        test("an account connected under a name that is already an own name restarts the pass, which then reads the account's source", async () => {
            const h = new FakeHarness();
            addAccountDatabase(h);
            h.gamesByDb.set("db-mine", [makeGame(1)]);
            const held = holdAnalysis(h);

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));
            expect(h.events.filter((event) => event.includes("db-account"))).toEqual([]);

            // The own names stay "Felix": only the accounts the source catalog reads change.
            h.sessions = [makeChessComSession("Felix")];
            h.notifyStore();

            expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1");
            held.reportCancelled();
            await waitForRestartedPass(h, driver);

            expect(h.pruneSourcesMock).toHaveBeenLastCalledWith(
                [MINE_SOURCE_ID, ACCOUNT_SOURCE_ID],
                [],
                REVIEW_RULES_VERSION,
            );
            expect(h.state.reviewedCount).toBe(2);
            await driver.dispose();
        });

        test("a name added restarts the pass, which then reviews the games under that name", async () => {
            const h = new FakeHarness();
            h.gamesByDb.set("db-mine", [
                makeGame(1),
                makeGame(2, {
                    date: "2026.11.21",
                    white: "Second Name",
                    moves: OTHER_12_PLY_MOVES,
                }),
            ]);
            const held = holdAnalysis(h);

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));
            expect(h.state.sources[MINE_SOURCE_ID]).toMatchObject({ unmatchedGames: 1 });

            h.identity = { ...h.identity, names: ["Felix", "Second Name"] };
            h.notifyStore();

            expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1");
            held.reportCancelled();
            await waitForRestartedPass(h, driver);

            expect(h.state.reviewedCount).toBe(2);
            expect(h.state.sources[MINE_SOURCE_ID]).toMatchObject({ unmatchedGames: 0 });
            expectNoFailedAttempt(h);
            await driver.dispose();
        });

        test("a connected account added restarts the pass, which then reviews that account's games", async () => {
            const h = new FakeHarness();
            h.identity = { ...h.identity, names: [] };
            h.sessions = [makeLichessSession("Felix")];
            h.gamesByDb.set("db-mine", [
                makeGame(1),
                makeGame(2, {
                    date: "2026.11.21",
                    white: "FelixBlitz",
                    moves: OTHER_12_PLY_MOVES,
                }),
            ]);
            const held = holdAnalysis(h);

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));

            h.sessions = [makeLichessSession("Felix"), makeLichessSession("FelixBlitz")];
            h.notifyStore();

            expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1");
            held.reportCancelled();
            await waitForRestartedPass(h, driver);

            expect(h.state.reviewedCount).toBe(2);
            await driver.dispose();
        });

        test("the older-games switch restarts the pass, which then reviews the older games", async () => {
            const h = new FakeHarness();
            h.gamesByDb.set("db-mine", [
                makeGame(1),
                makeGame(2, { date: "2025.01.15", moves: OTHER_12_PLY_MOVES }),
            ]);
            const held = holdAnalysis(h);

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));
            expect(h.state.currentGame).toMatchObject({ totalInPass: 1 });

            h.settings = { ...h.settings, includeOlderGames: true, strength: "quick" };
            h.notifyStore();

            expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1");
            held.reportCancelled();
            await waitForRestartedPass(h, driver);

            expect(h.state.reviewedCount).toBe(2);
            await driver.dispose();
        });

        test("a store change that alters nothing a pass reads leaves the running pass alone", async () => {
            const h = new FakeHarness();
            addOtherSource(h);
            h.identity = { excluded: [], names: [], sources: [MINE_SOURCE, OTHER_SOURCE] };
            h.sessions = [makeLichessSession("Felix", 1)];
            h.gamesByDb.set("db-mine", [makeGame(1)]);
            h.gamesByDb.set("db-other", []);
            const held = holdAnalysis(h);

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));

            // An account refresh replaces the session with other statistics and credentials.
            h.sessions = [makeLichessSession("Felix", 2)];
            h.notifyStore();
            // The same choice, stored again in another order.
            h.identity = { excluded: [], names: [], sources: [OTHER_SOURCE, MINE_SOURCE] };
            h.notifyStore();
            h.settings = { ...h.settings };
            h.notifyStore();

            expect(h.cancelAnalysisMock).not.toHaveBeenCalled();
            held.answer();
            await driver.waitForIdle();

            // The one analysis the pass was running is the one that was stored.
            expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
            expect(h.putAnalysisMock).toHaveBeenCalledTimes(1);
            expect(h.state.reviewedCount).toBe(1);
            await driver.dispose();
        });

        test.each([
            {
                label: "on, off, on",
                toggles: [true, false, true],
                lastSourceIds: [MINE_SOURCE_ID, OTHER_SOURCE_ID],
                reviewed: 2,
                analyses: 3,
            },
            {
                label: "on, off",
                toggles: [true, false],
                lastSourceIds: [MINE_SOURCE_ID],
                reviewed: 1,
                analyses: 2,
            },
        ])(
            "rapid switching ($label) ends in one new pass with the last choice",
            async ({ toggles, lastSourceIds, reviewed, analyses }) => {
                const h = new FakeHarness();
                addOtherSource(h);
                h.gamesByDb.set("db-mine", [makeGame(1)]);

                let releaseFirst!: () => void;
                const firstHeld = new Promise<void>((resolve) => {
                    releaseFirst = resolve;
                });
                let analysesRunning = 0;
                let mostAnalysesRunning = 0;
                h.analyzeGameMock.mockImplementation(async (...args) => {
                    const isFirst = h.analyzeGameMock.mock.calls.length === 1;
                    analysesRunning += 1;
                    mostAnalysesRunning = Math.max(mostAnalysesRunning, analysesRunning);
                    try {
                        if (isFirst) await firstHeld;
                        return makeFakeAnalysis(args[5].moves.length);
                    } finally {
                        analysesRunning -= 1;
                    }
                });

                const driver = h.createDriver();
                driver.start();
                await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));

                for (const on of toggles) {
                    h.identity = {
                        ...h.identity,
                        sources: on ? [MINE_SOURCE, OTHER_SOURCE] : [MINE_SOURCE],
                    };
                    h.notifyStore();
                }

                expect(h.cancelAnalysisMock.mock.calls).toEqual([["op-1"]]);
                releaseFirst();
                await waitForRestartedPass(h, driver);

                // The pass that was running and exactly one new pass, never two at a time.
                expect(h.listSourcesMock).toHaveBeenCalledTimes(2);
                expect(mostAnalysesRunning).toBe(1);
                expect(h.pruneSourcesMock).toHaveBeenLastCalledWith(
                    lastSourceIds,
                    expect.any(Array),
                    REVIEW_RULES_VERSION,
                );
                expect(Object.keys(h.state.sources).sort()).toEqual(lastSourceIds);
                // The cancelled pass wrote nothing: every stored analysis is the new pass's own.
                expect(h.analyzeGameMock).toHaveBeenCalledTimes(analyses);
                expect(h.putAnalysisMock).toHaveBeenCalledTimes(analyses - 1);
                expect(h.state.reviewedCount).toBe(reviewed);
                expectNoFailedAttempt(h);
                expect(h.state.phase).toBe("idle");
                await driver.dispose();
            },
        );

        test("a pass started while the cancellation is still being confirmed is not followed by a second one", async () => {
            const h = new FakeHarness();
            addOtherSource(h);
            h.gamesByDb.set("db-mine", [makeGame(1)]);
            const cancelled = holdAnalysis(h);
            let settleNext!: () => void;
            h.analyzeGameMock.mockImplementationOnce(
                () =>
                    new Promise<GameAnalysis>((resolve) => {
                        settleNext = () => resolve(makeFakeAnalysis(12));
                    }),
            );
            let confirmCancellation!: () => void;
            h.cancelAnalysisMock.mockImplementationOnce(
                () =>
                    new Promise<void>((resolve) => {
                        confirmCancellation = resolve;
                    }),
            );

            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));

            h.identity = { ...h.identity, sources: [MINE_SOURCE, OTHER_SOURCE] };
            h.notifyStore();
            expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1");

            // The cancelled pass ends before the engine has confirmed the cancellation, and a
            // pass is requested in between (a database write, the Coach page being opened).
            cancelled.reportCancelled();
            await driver.waitForIdle();
            driver.requestPassNow();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(2));

            confirmCancellation();
            settleNext();
            await driver.waitForIdle();
            // One turn of the event loop: a pass relaunched after the wait would start here.
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            await driver.waitForIdle();

            expect(h.listSourcesMock).toHaveBeenCalledTimes(2);
            expect(h.state.reviewedCount).toBe(2);
            await driver.dispose();
        });
    });

    test("the production store reports a change of the own-games identity, the sessions and the review settings", () => {
        const atomStore = createStore();
        atomStore.set(ownGamesIdentityAtom, { excluded: [], names: [], sources: [MINE_SOURCE] });
        atomStore.set(sessionsAtom, []);
        atomStore.set(backgroundReviewSettingsAtom, {
            enabled: true,
            includeOlderGames: false,
            strength: "quick",
        });
        const store = createJotaiBackgroundReviewerStore(atomStore);
        const listener = vi.fn();
        const unsubscribe = store.subscribe(listener);

        // Subscribing may itself report the stored values once; only what follows counts.
        listener.mockClear();
        atomStore.set(ownGamesIdentityAtom, {
            excluded: [ACCOUNT_SOURCE],
            names: [],
            sources: [MINE_SOURCE],
        });
        expect(listener).toHaveBeenCalled();
        expect(store.getIdentity().excluded).toEqual([ACCOUNT_SOURCE]);

        listener.mockClear();
        atomStore.set(sessionsAtom, [makeChessComSession("Felix")]);
        expect(listener).toHaveBeenCalled();
        expect(store.getSessions()).toHaveLength(1);

        listener.mockClear();
        atomStore.set(backgroundReviewSettingsAtom, {
            enabled: true,
            includeOlderGames: true,
            strength: "quick",
        });
        expect(listener).toHaveBeenCalled();
        expect(store.getSettings().includeOlderGames).toBe(true);

        unsubscribe();
        listener.mockClear();
        atomStore.set(ownGamesIdentityAtom, { excluded: [], names: [], sources: [] });
        expect(listener).not.toHaveBeenCalled();
    });

    test("empty ownNames still lists and reconciles sources so unmatchedGames are counted", async () => {
        const h = new FakeHarness();
        h.identity = {
            excluded: [],
            names: [],
            sources: [{ kind: "database", fileName: "mine.db3" }],
        };
        h.gamesByDb.set("db-mine", [makeGame(1), makeGame(2), makeGame(3)]);

        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        expect(h.reconcileSourceMock).toHaveBeenCalledWith(
            "database:mine.db3",
            REVIEW_RULES_VERSION,
            GAME_SHEET_VERSION,
            null,
            [],
            { kind: "full" },
        );
        expect(h.state.sources["database:mine.db3"]).toEqual({
            kind: "ok",
            unreadableRows: 0,
            unmatchedGames: 3,
        });
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        await driver.dispose();
    });

    test("a game with one of the user's names on both sides is skipped without counting as unmatched", async () => {
        const h = new FakeHarness();
        h.identity = {
            excluded: [],
            names: ["Felix Beck"],
            sources: [{ kind: "database", fileName: "mine.db3" }],
        };
        h.gamesByDb.set("db-mine", [
            makeGame(1, { white: "Beck, Felix", black: "Beck, Felix" }),
            makeGame(2, { white: "Mayer, Anna", black: "Huber, Jonas" }),
        ]);

        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        // Neither game is the user's to review, and only the second could become one by a name.
        expect(h.reconcileSourceMock).toHaveBeenCalledWith(
            "database:mine.db3",
            REVIEW_RULES_VERSION,
            GAME_SHEET_VERSION,
            null,
            [],
            { kind: "full" },
        );
        expect(h.state.sources["database:mine.db3"]).toEqual({
            kind: "ok",
            unreadableRows: 0,
            unmatchedGames: 1,
        });
        await driver.dispose();
    });

    test("the status of a source names the player most of its unmatched games are played by", async () => {
        const h = new FakeHarness();
        h.identity = {
            excluded: [],
            names: ["FelixB"],
            sources: [
                { kind: "database", fileName: "mine.db3" },
                { kind: "database", fileName: "reference.db3" },
            ],
        };
        h.dbHandles.set("reference.db3", makeDbHandle("db-reference"));
        h.gamesByDb.set("db-mine", [
            makeGame(1, { white: "Beck, Felix", black: "Mayer, Anna" }),
            makeGame(2, { white: "Huber, Jonas", black: "Felix Beck" }),
            makeGame(3, { white: "Beck, Felix", black: "Koch, Lena" }),
        ]);
        h.gamesByDb.set("db-reference", [
            makeGame(1, { white: "Carlsen, Magnus", black: "Caruana, Fabiano" }),
            makeGame(2, { white: "Nakamura, Hikaru", black: "Carlsen, Magnus" }),
            makeGame(3, { white: "Gukesh, D", black: "Ding, Liren" }),
        ]);

        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();

        expect(h.state.sources["database:mine.db3"]).toEqual({
            kind: "ok",
            unreadableRows: 0,
            unmatchedGames: 3,
            nameSuggestion: { name: "Beck, Felix", games: 3 },
        });
        // Two of three games are too few to name anybody.
        expect(h.state.sources["database:reference.db3"]).toStrictEqual({
            kind: "ok",
            unreadableRows: 0,
            unmatchedGames: 3,
        });

        // Once the name is the user's, the games are found and nothing is left to suggest.
        h.identity = { ...h.identity, names: ["FelixB", "Beck, Felix"] };
        h.notifyStore();
        await driver.waitForIdle();
        expect(h.state.sources["database:mine.db3"]).toStrictEqual({
            kind: "ok",
            unreadableRows: 0,
            unmatchedGames: 0,
        });
        await driver.dispose();
    });

    test("parsePgn cancellation passes signal and stores no failed attempt", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        let receivedSignal: AbortSignal | undefined;
        h.parsePgnMock.mockImplementationOnce(async (_pgn, _fen, options) => {
            receivedSignal = options?.signal;
            throw { tag: "backend-error", category: "cancellation", message: "cancelled" };
        });

        const driver = h.createDriver({ idlePollIntervalMs: 600_000 });
        driver.start();
        await driver.waitForIdle();

        expect(receivedSignal).toBeInstanceOf(AbortSignal);
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();
        expect(h.state.phase).toBe("idle");
        expect(h.state.currentGame).toBeNull();
        expect(h.scheduledDelays).toContain(600_000);
        await driver.dispose();
    });

    test("parse failure stores parseFailed, getDbGame I/O error fails source, and invalidInput fails one game only", async () => {
        // 1. parsePgn failure stores parseFailed with attempts = 1.
        const h1 = new FakeHarness();
        h1.gamesByDb.set("db-mine", [makeGame(1, { moves: "1. INVALID_MOVE" })]);
        const d1 = h1.createDriver();
        d1.start();
        await d1.waitForIdle();
        expect(h1.state.failedCount).toBe(1);
        expect(h1.putGameSummaryMock.mock.calls[0][0].state).toBe("failed");
        expect(JSON.parse(h1.putGameSummaryMock.mock.calls[0][0].document).code).toBe(
            "parseFailed",
        );
        await d1.dispose();

        // 2. Non-cancellation getDbGame failure marks source as failed.
        const h2 = new FakeHarness();
        h2.gamesByDb.set("db-mine", [makeGame(1)]);
        h2.getDbGameMock.mockRejectedValueOnce({
            tag: "backend-error",
            category: "io",
            message: "read failed",
        });
        const d2 = h2.createDriver();
        d2.start();
        await d2.waitForIdle();
        expect(h2.state.sources["database:mine.db3"]?.kind).toBe("failed");
        await d2.dispose();

        // 3. invalidInput on putAnalysis fails one game only and continues to the next.
        const h3 = new FakeHarness();
        h3.gamesByDb.set("db-mine", [
            makeGame(1, { date: "2026.11.22" }),
            makeGame(2, { date: "2026.11.21" }),
        ]);
        h3.putAnalysisMock
            .mockRejectedValueOnce(new ReviewCacheCommandError("invalidInput"))
            .mockResolvedValue(undefined);
        const d3 = h3.createDriver();
        d3.start();
        await d3.waitForIdle();
        expect(h3.state.phase).toBe("idle");
        expect(h3.state.failedCount).toBe(1);
        expect(h3.state.reviewedCount).toBe(1);
        await d3.dispose();
    });

    test("resolveActiveSources covers account collections, retired/trashed filtering, findAccountDatabase fallback, hand-marked and missing sources", () => {
        const dbA = makeDbHandle("db-a");
        const dbB = makeDbHandle("db-b");
        const dbLichess = makeDbHandle("db-lichess");

        const makeCol = (
            id: string,
            status: CollectionDescriptor["status"],
            hasAccount: boolean,
            database: DatabaseHandle | null,
        ): CollectionDescriptor =>
            ({
                id,
                name: id,
                status,
                database,
                account: hasAccount ? { provider: "lichess", account: "felix" } : null,
            }) as unknown as CollectionDescriptor;

        // 1. collectionsSupported = true: automatic ready account collection included, retired/trashed skipped,
        //    hand-marked ready collection included, missing hand-marked collection & db reported missing.
        const colResult = resolveActiveSources({
            collectionsSupported: true,
            collections: [
                makeCol("acct-ready", "ready", true, dbA),
                makeCol("acct-retired", "retired", true, dbA),
                makeCol("acct-trashed", "trashed", true, dbA),
                makeCol("marked-ready", "ready", false, dbB),
            ],
            databases: [],
            unread: [],
            sessions: [],
            identity: {
                excluded: [],
                names: ["Felix"],
                sources: [
                    { kind: "collection", id: "marked-ready" },
                    { kind: "collection", id: "marked-missing" },
                    { kind: "database", fileName: "gone.db3" },
                ],
            },
        });
        expect(colResult.resolved.map((s) => s.sourceId)).toEqual([
            "collection:acct-ready",
            "collection:marked-ready",
        ]);
        expect(colResult.missing).toEqual(["collection:marked-missing", "database:gone.db3"]);

        // 2. collectionsSupported = false (Windows fallback): resolves standalone account database via findAccountDatabase.
        const sessions: Session[] = [
            {
                lichess: { username: "Felix", account: {} as never },
                updatedAt: 1,
            },
        ];
        const winResult = resolveActiveSources({
            collectionsSupported: false,
            collections: [],
            databases: [
                {
                    filename: "felix_lichess.db3",
                    file: dbLichess,
                    title: "Felix Lichess",
                    description: "",
                    player_count: 2,
                    event_count: 1,
                    game_count: 5,
                    storage_size: 1024n,
                    indexed: true,
                    type: "success",
                } as unknown as Awaited<
                    ReturnType<BackgroundReviewerNative["listSources"]>
                >["databases"][number],
            ],
            unread: [],
            sessions,
            identity: { excluded: [], names: [], sources: [] },
        });
        expect(winResult.resolved.map((s) => s.sourceId)).toEqual(["database:felix_lichess.db3"]);
        expect(winResult.missing).toEqual([]);
    });
});

describe("BackgroundReviewer game sheets (step 4b L3)", () => {
    const reviewedPuts = (h: FakeHarness) =>
        h.putGameSummaryMock.mock.calls.map(([arg]) => arg).filter((a) => a.state === "reviewed");

    test("writes the sheet with the summary, from the loaded game's headers", async () => {
        const h = new FakeHarness();
        h.getOpeningNameMock.mockResolvedValue("Ruy Lopez: Closed");
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        const [put] = reviewedPuts(h);
        expect(put.sheet?.kind).toBe("sheet");
        if (put.sheet?.kind !== "sheet") throw new Error("no sheet");
        expect(put.sheet.sheetVersion).toBe(GAME_SHEET_VERSION);
        expect(put.sheet.sheet.players).toBe("Felix – Opponent");
        expect(put.sheet.sheet.opening).toBe("Ruy Lopez: Closed");
        expect(put.sheet.sheet.eco).toBe("C84");
        expect(put.sheet.sheet.userResult).toBe("win");
        expect(put.sheet.sheet.text).toContain('[Event "Rated Blitz"]');
        // The opening is looked up along the whole main line.
        expect(h.getOpeningNameMock.mock.calls[0][0]).toHaveLength(13);
        expect(h.state.reviewedCount).toBe(1);
        await driver.dispose();
    });

    test("the production lookup answers NoOpeningFound as no name and passes every other result on", async () => {
        const native = createProductionBackgroundReviewerNative(createStore());
        prodMocks.getOpeningFromFens.mockResolvedValueOnce("Sicilian Defense");
        await expect(native.getOpeningName(["fen"])).resolves.toBe("Sicilian Defense");
        prodMocks.getOpeningFromFens.mockRejectedValueOnce({
            tag: "backend-error",
            category: "missing-resource",
            message: "No opening found",
        });
        await expect(native.getOpeningName(["fen"])).resolves.toBeNull();
        const broken = { tag: "backend-error", category: "internal", message: "lookup broke" };
        prodMocks.getOpeningFromFens.mockRejectedValueOnce(broken);
        await expect(native.getOpeningName(["fen"])).rejects.toBe(broken);
    });

    test("a pass stopped during the opening lookup or before the mark's retry writes nothing more", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver();
        h.getOpeningNameMock.mockImplementationOnce(async () => {
            h.paused = true;
            h.notifyStore();
            return "Ruy Lopez";
        });
        driver.start();
        await driver.waitForIdle();
        expect(reviewedPuts(h)).toHaveLength(0);
        await driver.dispose();

        const h2 = new FakeHarness();
        h2.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver2 = h2.createDriver();
        h2.putGameSummaryMock.mockImplementationOnce(async () => {
            h2.paused = true;
            h2.notifyStore();
            throw new ReviewCacheCommandError("invalidInput");
        });
        driver2.start();
        await driver2.waitForIdle();
        expect(reviewedPuts(h2).map((p) => p.sheet?.kind)).toEqual(["sheet"]);
        await driver2.dispose();
    });

    test("a due sheet leaves out a stored sacrifice mark today's rule does not give", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const pass = async () => {
            const driver = h.createDriver();
            driver.start();
            await driver.waitForIdle();
            await driver.dispose();
        };
        const lastSheetText = () => {
            const { sheet } = reviewedPuts(h).at(-1)!;
            return sheet?.kind === "sheet" ? sheet.sheet.text : null;
        };
        await pass();
        const unmarked = lastSheetText();
        const [stored] = h.analyses.values();
        const document = JSON.parse(stored.document);
        document.derived.marks[5] = "!!";
        stored.document = JSON.stringify(document);
        const makeSheetDue = () => {
            const [row] = h.summaries.values();
            row.sheet = { version: GAME_SHEET_VERSION - 1, attempts: 0, present: true };
        };

        // A failed check leaves the sheet due for another try instead of storing the old marks.
        makeSheetDue();
        h.getSacrificeFlagsMock.mockRejectedValueOnce(new Error("broken"));
        await pass();
        expect(reviewedPuts(h).at(-1)!.sheet).toEqual({
            kind: "failed",
            sheetVersion: GAME_SHEET_VERSION,
        });

        // A pass stopped during the check writes nothing, whether the check answers or fails.
        for (const settle of [
            (flags: PromiseWithResolvers<boolean[]>) => flags.resolve([]),
            (flags: PromiseWithResolvers<boolean[]>) => flags.reject(new Error("broken")),
        ]) {
            makeSheetDue();
            const flags = Promise.withResolvers<boolean[]>();
            h.getSacrificeFlagsMock.mockReturnValueOnce(flags.promise);
            const calls = h.getSacrificeFlagsMock.mock.calls.length;
            const stopped = h.createDriver();
            stopped.start();
            await vi.waitFor(() =>
                expect(h.getSacrificeFlagsMock.mock.calls).toHaveLength(calls + 1),
            );
            const disposed = stopped.dispose();
            settle(flags);
            await disposed;
            expect(reviewedPuts(h)).toHaveLength(2);
        }

        // A cancelled lookup writes nothing: the sheet stays due.
        makeSheetDue();
        h.getSacrificeFlagsMock.mockRejectedValueOnce(CANCELLED_ANALYSIS);
        await pass();
        expect(reviewedPuts(h)).toHaveLength(2);
        expect(h.state.phase).not.toBe("storeUnavailable");

        // A real sacrifice keeps its mark in the sheet.
        h.getSacrificeFlagsMock.mockResolvedValueOnce(new Array<boolean>(13).fill(true));
        await pass();
        expect(lastSheetText()).not.toBe(unmarked);

        makeSheetDue();
        await pass();
        expect(reviewedPuts(h)).toHaveLength(4);
        expect(lastSheetText()).toBe(unmarked);
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
    });

    test("a reviewed game older than the window gets its due sheet without the engine", async () => {
        const h = new FakeHarness();
        h.settings = { enabled: true, includeOlderGames: true, strength: "quick" };
        h.gamesByDb.set("db-mine", [makeGame(1, { date: "2024.05.01" })]);
        const first = h.createDriver();
        first.start();
        await first.waitForIdle();
        await first.dispose();
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        const [row] = h.summaries.values();
        row.sheet = { version: GAME_SHEET_VERSION - 1, attempts: 0, present: true };

        h.settings = { enabled: true, includeOlderGames: false, strength: "quick" };
        const second = h.createDriver();
        second.start();
        await second.waitForIdle();
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        expect(reviewedPuts(h)).toHaveLength(2);
        expect([...h.summaries.values()][0].sheet?.version).toBe(GAME_SHEET_VERSION);
        await second.dispose();
    });

    test("a line without a named position gets a sheet without an opening name", async () => {
        const h = new FakeHarness();
        h.getOpeningNameMock.mockResolvedValue(null);
        h.gamesByDb.set("db-mine", [makeGame(1, { eco: null })]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        const [put] = reviewedPuts(h);
        expect(put.sheet?.kind === "sheet" && put.sheet.sheet.opening).toBeNull();
        await driver.dispose();
    });

    test("an opening lookup that rejects otherwise, or a sheet function that throws, writes the mark", async () => {
        let h0 = new FakeHarness();
        for (const reject of [
            () => h0.getOpeningNameMock.mockRejectedValue(new Error("lookup broke")),
            // A value the sheet's own functions cannot handle makes buildGameSheet throw.
            () => h0.getOpeningNameMock.mockResolvedValue({ length: 2 ** 32 } as unknown as string),
        ]) {
            h0 = new FakeHarness();
            reject();
            prodMocks.warn.mockClear();
            h0.gamesByDb.set("db-mine", [makeGame(1)]);
            const driver = h0.createDriver();
            driver.start();
            await driver.waitForIdle();
            const [put] = reviewedPuts(h0);
            expect(put.sheet).toEqual({ kind: "failed", sheetVersion: GAME_SHEET_VERSION });
            expect(h0.state.reviewedCount).toBe(1);
            expect(h0.state.failedCount).toBe(0);
            const logged = prodMocks.warn.mock.calls
                .map(([line]) => String(line))
                .filter((line) => line.includes("game sheet could not be built"));
            // One line naming the game's identifier and the error's kind, never names or text.
            expect(logged).toHaveLength(1);
            const id = shortGameId(await computeGameContentId(makeGame(1)));
            expect(logged[0]).toContain(`could not be built for ${id} (`);
            expect(logged[0]).toMatch(/, (Error|RangeError)\)$/);
            expect(logged[0]).not.toContain("Opponent");
            expect(logged[0]).not.toContain("Felix");
            await driver.dispose();
        }
    });

    test("a cancelled opening lookup writes nothing and leaves the game for later", async () => {
        const h = new FakeHarness();
        h.getOpeningNameMock.mockRejectedValueOnce(new ReviewCacheCommandError("cancelled"));
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(reviewedPuts(h)).toHaveLength(0);
        expect(h.summaries.size).toBe(0);
        // The next pass reviews it from the stored analysis, without the engine.
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(reviewedPuts(h)).toHaveLength(1);
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        await driver.dispose();
    });

    test("a reviewed game without a sheet gets it on the next pass from its stored analysis, without the engine", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        // As after the update: the summary is there, its sheet row is not.
        for (const row of h.summaries.values()) row.sheet = null;
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        const puts = reviewedPuts(h);
        expect(puts).toHaveLength(2);
        expect(puts[1].sheet?.kind).toBe("sheet");
        expect(h.state.reviewedCount).toBe(1);
        // With the sheet in place the following pass has nothing to do.
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(reviewedPuts(h)).toHaveLength(2);
        await driver.dispose();
    });

    test("a sheet the native side refuses as invalid input is written again as the mark", async () => {
        const h = new FakeHarness();
        const original = h.putGameSummaryMock.getMockImplementation()!;
        h.putGameSummaryMock.mockImplementation(async (input) => {
            if (input.sheet?.kind === "sheet") throw new ReviewCacheCommandError("invalidInput");
            return original(input);
        });
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        const puts = reviewedPuts(h);
        expect(puts.map((p) => p.sheet?.kind)).toEqual(["sheet", "failed"]);
        expect(h.state.reviewedCount).toBe(1);
        expect(h.state.failedCount).toBe(0);
        // The mark is tried again at most as often as a failed game.
        driver.requestPassNow();
        await driver.waitForIdle();
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(reviewedPuts(h).filter((p) => p.sheet?.kind === "failed")).toHaveLength(2);
        await driver.dispose();
    });
});

describe("walkSourceListing", () => {
    test("a failed page with playerName retries each row with the same playerName", async () => {
        const database = { id: { id: "db-walk" }, kind: "database" } as DatabaseHandle;
        const game = makeGame(1);
        const queries: GameListQuery[] = [];
        const getGames = vi.fn(async (_db: DatabaseHandle, query: GameListQuery) => {
            queries.push(query);
            if (query.options?.pageSize !== 1) {
                throw { tag: "backend-error", category: "io", message: "page failed" };
            }
            return { data: [game], count: null };
        });

        const outcome = await walkSourceListing(
            database,
            { getGames },
            async (): Promise<"stop"> => "stop",
            { playerName: "Capablanca", pageSize: 3 },
        );

        expect(outcome).toMatchObject({ status: "ok" });
        expect(queries[0]).toEqual(
            expect.objectContaining({
                playerName: "Capablanca",
                options: expect.objectContaining({ page: 1, pageSize: 3 }),
            }),
        );
        expect(queries[1]).toEqual(
            expect.objectContaining({
                playerName: "Capablanca",
                options: expect.objectContaining({ page: 1, pageSize: 1 }),
            }),
        );
        expect(queries).toHaveLength(2);
    });
});

describe("requested reviews", () => {
    const OLD = makeGame(2, { date: "2021.05.01", moves: OTHER_12_PLY_MOVES });
    const reviewedIds = (h: FakeHarness) =>
        h.putGameSummaryMock.mock.calls
            .map(([input]) => input)
            .filter((input) => input.state === "reviewed")
            .map((input) => input.rowNumberHint);

    test("an old game is reviewed with automatic review off, and nothing else is", async () => {
        const h = new FakeHarness();
        h.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
        h.gamesByDb.set("db-mine", [makeGame(1), OLD]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(h.state.phase).toBe("off");
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();

        const phases: string[] = [];
        h.analyzeGameMock.mockImplementationOnce(async () => {
            phases.push(h.state.phase);
            return makeFakeAnalysis(12);
        });
        await h.request(OLD);
        await driver.waitForIdle();
        expect(phases).toEqual(["reviewing"]);
        expect(reviewedIds(h)).toEqual([2]);
        expect(h.requests).toEqual([]);
        expect(h.state.phase).toBe("off");
        await driver.dispose();
    });

    test("a request interrupts automatic work and goes first", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [
            makeGame(1),
            makeGame(3, { white: "Felix", black: "Third" }),
            OLD,
        ]);
        let cancelled: (error: unknown) => void = () => {};
        h.analyzeGameMock.mockImplementationOnce(
            () => new Promise((_resolve, reject) => (cancelled = reject)),
        );
        const driver = h.createDriver();
        driver.start();
        await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));
        await h.request(OLD);
        expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1");
        cancelled(CANCELLED_ANALYSIS);
        await vi.waitFor(() => expect(reviewedIds(h)).toHaveLength(3));
        expect(reviewedIds(h)).toEqual([2, 1, 3]);
        await driver.dispose();
    });

    test("a request that arrives while one is served is taken in without a restart", async () => {
        const h = new FakeHarness();
        h.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
        const other = makeGame(3, { date: "2020.01.01", black: "Third" });
        h.gamesByDb.set("db-mine", [OLD, other]);
        const driver = h.createDriver();
        driver.start();
        h.analyzeGameMock.mockImplementationOnce(async () => {
            await h.request(other);
            return makeFakeAnalysis(12);
        });
        await h.request(OLD);
        await driver.waitForIdle();
        expect(h.cancelAnalysisMock).not.toHaveBeenCalled();
        expect(reviewedIds(h)).toEqual([2, 3]);
        expect(h.requests).toEqual([]);
        await driver.dispose();
    });

    test("switching automatic review off ends automatic work while a request still waits", async () => {
        const h = new FakeHarness();
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        // The requested game's source is not ready, so the request waits.
        h.identity = {
            excluded: [],
            names: ["Felix"],
            sources: [MINE_SOURCE, { kind: "database", fileName: "gone.db3" }],
        };
        await h.request(OLD, "database:gone.db3");
        let cancelled: (error: unknown) => void = () => {};
        h.analyzeGameMock.mockImplementationOnce(
            () => new Promise((_resolve, reject) => (cancelled = reject)),
        );
        const driver = h.createDriver();
        driver.start();
        await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(1));
        h.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
        h.notifyStore();
        expect(h.cancelAnalysisMock).toHaveBeenCalledWith("op-1");
        cancelled(CANCELLED_ANALYSIS);
        await vi.waitFor(() => expect(h.state.phase).toBe("off"));
        await driver.waitForIdle();
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        expect(h.requests).toHaveLength(1);
        // Said to be off, not up to date, and tried again at the next poll.
        expect(h.state.phase).toBe("off");
        await driver.dispose();
    });

    test("pause and a missing engine keep the request until they end", async () => {
        const h = new FakeHarness();
        h.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
        h.paused = true;
        const engines = h.engines;
        h.gamesByDb.set("db-mine", [OLD]);
        const driver = h.createDriver();
        driver.start();
        await h.request(OLD);
        await driver.waitForIdle();
        expect(h.state.phase).toBe("paused");
        h.paused = false;
        h.engines = [];
        h.notifyStore();
        await vi.waitFor(() => expect(h.state.phase).toBe("noEngine"));
        expect(h.requests).toHaveLength(1);
        h.engines = engines;
        h.notifyStore();
        await vi.waitFor(() => expect(h.requests).toEqual([]));
        expect(reviewedIds(h)).toEqual([2]);
        await driver.dispose();
    });

    test("a game given up after failed tries is tried again; a reviewed or skipped one is not", async () => {
        const h = new FakeHarness();
        h.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
        const reviewed = makeGame(3, { black: "Third" });
        const short = makeGame(4, { black: "Fourth", moves: SHORT_4_PLY_MOVES });
        h.gamesByDb.set("db-mine", [OLD, reviewed, short]);
        const driver = h.createDriver();
        driver.start();
        await h.request(reviewed);
        await h.request(short);
        await driver.waitForIdle();
        expect(h.requests).toEqual([]);
        const seed = [...h.summaries.values()][0];
        const contentId = await computeGameContentId(OLD);
        h.summaries.set(`${MINE_SOURCE_ID}::${contentId}`, {
            input: { ...seed.input, contentId, state: "failed", failedAttempts: 2 },
            unseenPasses: 0,
            analysisKey: null,
            sheet: null,
        });
        h.putGameSummaryMock.mockClear();
        await h.request(reviewed);
        await h.request(short);
        await h.request(OLD);
        await driver.waitForIdle();
        expect(h.putGameSummaryMock.mock.calls.map(([i]) => [i.rowNumberHint, i.state])).toEqual([
            [2, "reviewed"],
        ]);
        expect(h.requests).toEqual([]);
        await driver.dispose();
    });

    test("a game a complete listing no longer holds ends its request; a listing with gaps keeps it", async () => {
        const h = new FakeHarness();
        h.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        const driver = h.createDriver({ maxListingGames: 1, listingPageSize: 1 });
        driver.start();
        await h.request(OLD);
        await driver.waitForIdle();
        // The listing stopped at its bound: the game may lie behind it.
        expect(h.requests).toHaveLength(1);
        await driver.dispose();

        // The listing reached the end, but one row could not be read: it may be the game.
        const read = h.getGamesMock.getMockImplementation()!;
        h.gamesByDb.set("db-mine", [makeGame(1), makeGame(3, { black: "Third" })]);
        h.getGamesMock.mockImplementation(async (db, query) => {
            const { page, pageSize } = query.options!;
            if (pageSize !== 1 || page === 2) throw new Error("unreadable row");
            return read(db, query);
        });
        const gaps = h.createDriver();
        gaps.start();
        await gaps.waitForIdle();
        expect(h.state.sources[MINE_SOURCE_ID]).toMatchObject({ kind: "ok", unreadableRows: 1 });
        expect(h.requests).toHaveLength(1);
        await gaps.dispose();
        h.getGamesMock.mockImplementation(read);

        const whole = h.createDriver();
        whole.start();
        await whole.waitForIdle();
        expect(h.requests).toEqual([]);
        await whole.dispose();
    });

    test("a row that changed after the listing, a failed source and a failed engine keep the request", async () => {
        for (const failure of ["changed", "source", "engine"] as const) {
            const h = new FakeHarness();
            h.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
            h.gamesByDb.set("db-mine", [OLD]);
            if (failure === "changed") h.getDbGameMock.mockResolvedValueOnce(null);
            if (failure === "source") h.getDbGameMock.mockRejectedValueOnce(new Error("read"));
            if (failure === "engine") {
                h.gamesByDb.set("db-mine", [
                    makeGame(5, { black: "A" }),
                    makeGame(6, { black: "B" }),
                    OLD,
                ]);
                h.analyzeGameMock.mockRejectedValue(new Error("engine"));
                for (const game of h.gamesByDb.get("db-mine")!) await h.request(game);
            } else {
                await h.request(OLD);
            }
            const driver = h.createDriver();
            driver.start();
            await driver.waitForIdle();
            expect([failure, h.requests.length, h.state.phase]).toEqual([
                failure,
                failure === "engine" ? 3 : 1,
                failure === "engine" ? "engineFailed" : "off",
            ]);
            await driver.dispose();
        }
    });

    test("a request whose source is not chosen any more, or that waited 30 days, is dropped", async () => {
        const h = new FakeHarness();
        h.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
        h.gamesByDb.set("db-mine", [OLD]);
        await h.request(OLD, "database:other.db3");
        await h.request(OLD, MINE_SOURCE_ID, h.nowDate.getTime() - 31 * 24 * 60 * 60 * 1000);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(h.requests).toEqual([]);
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        expect(h.state.phase).toBe("off");
        await driver.dispose();
    });

    test("without automatic work the states of the other sources stay shown", async () => {
        const h = new FakeHarness();
        h.settings = { enabled: false, includeOlderGames: false, strength: "quick" };
        h.gamesByDb.set("db-mine", [OLD]);
        const other = { kind: "failed", code: "io", unreadableRows: 0 } as const;
        h.dbHandles.set("other.db3", makeDbHandle("db-other"));
        h.identity = { ...h.identity, sources: [MINE_SOURCE, OTHER_SOURCE] };
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        h.state = { ...h.state, sources: { [OTHER_SOURCE_ID]: other } };
        await h.request(OLD);
        await driver.waitForIdle();
        expect(h.state.sources[OTHER_SOURCE_ID]).toEqual(other);
        expect(h.state.sources[MINE_SOURCE_ID]).toMatchObject({ kind: "ok" });
        await driver.dispose();
    });

    test("the production store reads, removes and reports the requests", () => {
        const atomStore = createStore();
        const store = createJotaiBackgroundReviewerStore(atomStore);
        const listener = vi.fn();
        const unsubscribe = store.subscribeRequests(listener);
        const request = { sourceId: "s", contentId: "a".repeat(64), requestedAt: 1 };
        const second = { ...request, contentId: "b".repeat(64) };
        atomStore.set(reviewRequestsAtom, [request, second]);
        expect(listener).toHaveBeenCalledTimes(1);
        store.removeRequests(new Set([reviewRequestKey(request)]));
        expect(store.getRequests()).toEqual([second]);
        const moved = { ...second, contentId: "c".repeat(64) };
        store.moveRequest(reviewRequestKey(second), moved);
        expect(store.getRequests()).toEqual([moved]);
        unsubscribe();
    });
});

describe("a request follows its edited game", () => {
    const off = { enabled: false, includeOlderGames: false, strength: "quick" } as const;
    const DAY = "2021.05.01";
    const OLD = makeGame(2, { date: DAY, moves: OTHER_12_PLY_MOVES });
    const EDITED = { ...OLD, moves: OLD.moves.replace("1. d4", "1. d4 {a plan}") };
    const reviewedRows = (h: FakeHarness) =>
        h.putGameSummaryMock.mock.calls
            .filter(([input]) => input.state === "reviewed")
            .map(([input]) => input.rowNumberHint);
    /** Requests a review of `OLD` while reviews are paused, changes the games and resumes. */
    const resumeWith = async (
        games: NormalizedGame[],
        {
            before = async () => {},
            options = {},
        }: {
            before?: (h: FakeHarness) => Promise<void> | void;
            options?: BackgroundReviewerOptions;
        } = {},
    ) => {
        const h = new FakeHarness();
        h.settings = off;
        h.paused = true;
        h.gamesByDb.set("db-mine", [OLD]);
        const driver = h.createDriver(options);
        driver.start();
        await h.request(OLD);
        await driver.waitForIdle();
        expect(h.requests).toHaveLength(1);
        h.gamesByDb.set("db-mine", games);
        await before(h);
        h.getGamesMock.mockClear();
        h.paused = false;
        h.notifyStore();
        await vi.waitFor(() => expect(h.getGamesMock).toHaveBeenCalled());
        await driver.waitForIdle();
        await driver.dispose();
        return h;
    };

    test("a comment, a new date and a new row do not end it", async () => {
        const cases = {
            comment: EDITED,
            date: { ...EDITED, date: "2021.05.02" },
            row: { ...EDITED, id: 9 },
        };
        for (const [name, edited] of Object.entries(cases)) {
            const h = await resumeWith([edited]);
            expect([name, reviewedRows(h), h.requests]).toEqual([name, [edited.id], []]);
            expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        }
    });

    test("it keeps its age, and is tried once in a pass", async () => {
        const h = await resumeWith([{ ...EDITED, id: 9 }], {
            before: (harness) => {
                // The row changes again after each listing: the request goes on waiting.
                harness.getDbGameMock.mockResolvedValue(null);
            },
        });
        const { requestedAt } = h.requests[0];
        expect(h.requests).toEqual([
            {
                sourceId: MINE_SOURCE_ID,
                contentId: await computeGameContentId(EDITED),
                requestedAt,
                identity: expect.objectContaining({ rowNumber: 9, dateKey: "20210501" }),
            },
        ]);
        expect(requestedAt).toBe(h.nowDate.getTime());
        expect(h.getDbGameMock).toHaveBeenCalledTimes(1);
    });

    test("a deleted game ends it, also beside other games of the day and at its row", async () => {
        const others = [
            makeGame(2, { date: DAY, moves: VALID_12_PLY_MOVES }),
            // The same moves on another day and at another row.
            { ...EDITED, id: 4, date: "2021.05.02" },
        ];
        const h = await resumeWith(others);
        expect(h.requests).toEqual([]);
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();
    });

    test("a request without an identity ends as before", async () => {
        const h = await resumeWith([EDITED], {
            before: (harness) => {
                harness.requests = harness.requests.map(({ identity: _identity, ...rest }) => rest);
            },
        });
        expect(h.requests).toEqual([]);
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
    });

    test("a game of the day is taken only when the listing would hold the requested one", async () => {
        // The listing stops at its bound on the requested day: the game may lie behind it.
        const twin = { ...EDITED, id: 9 };
        const rest = makeGame(1, { date: DAY, moves: VALID_12_PLY_MOVES });
        const options = { maxListingGames: 1, listingPageSize: 1 };
        const waits = await resumeWith([twin, rest], { options });
        expect(waits.requests).toHaveLength(1);
        expect(waits.analyzeGameMock).not.toHaveBeenCalled();
        // At its own row the game is the requested one, however far the listing reached.
        const served = await resumeWith([EDITED, rest], { options });
        expect(served.requests).toEqual([]);
        expect(reviewedRows(served)).toEqual([2]);
    });

    test("with a request for the edited game waiting too, the game is reviewed once", async () => {
        const h = await resumeWith([EDITED], { before: (harness) => harness.request(EDITED) });
        expect(h.requests).toEqual([]);
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
        expect(reviewedRows(h)).toEqual([2]);
    });

    test("an edited game that was reviewed or skipped already ends it", async () => {
        const contentId = await computeGameContentId(EDITED);
        const h = await resumeWith([EDITED], {
            before: async (harness) => {
                await harness.putGameSummaryMock({
                    sourceId: MINE_SOURCE_ID,
                    contentId,
                    state: "skipped",
                    rulesVersion: REVIEW_RULES_VERSION,
                    failedAttempts: 0,
                } as PutGameSummaryInput);
            },
        });
        expect(h.requests).toEqual([]);
        expect(h.getDbGameMock).not.toHaveBeenCalled();
    });

    test("only a broken game text rules a game out; any other failure to read it keeps it", async () => {
        const broken = { tag: "backend-error", category: "parsing", message: "bad" };
        for (const [failure, waiting, logged, read] of [
            [CANCELLED_ANALYSIS, 1, 0, 1],
            [new Error("ipc"), 1, 1, 1],
            [broken, 0, 0, 2],
        ] as const) {
            prodMocks.warn.mockClear();
            const h = await resumeWith([EDITED, { ...EDITED, id: 9, black: "Other" }], {
                before: (harness) => {
                    harness.parsePgnMock.mockRejectedValue(failure);
                },
            });
            expect(h.requests).toHaveLength(waiting);
            expect(h.analyzeGameMock).not.toHaveBeenCalled();
            expect(h.parsePgnMock).toHaveBeenCalledTimes(read);
            const lines = prodMocks.warn.mock.calls.map(([line]) => String(line));
            expect(lines.filter((line) => line.includes("could not be compared"))).toHaveLength(
                logged,
            );
        }
    });
});

describe("stored reviews follow edited games, names and sources without the engine", () => {
    const OLD = makeGame(2, { date: "2021.05.01", moves: OTHER_12_PLY_MOVES });
    const commented = (game: NormalizedGame, comment = "a plan") => ({
        ...game,
        moves: game.moves.replace(/^1\. (\S+)/, `1. $1 {${comment}}`),
    });
    const off = { enabled: false, includeOlderGames: false, strength: "quick" } as const;
    const pass = async (h: FakeHarness) => {
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        await driver.dispose();
    };
    /** Has `games` of mine.db3 reviewed, also those outside the window. */
    const review = async (h: FakeHarness, games: NormalizedGame[]) => {
        h.gamesByDb.set("db-mine", games);
        h.settings = { ...h.settings, includeOlderGames: true };
        await pass(h);
        h.settings = { ...h.settings, includeOlderGames: false };
        expect(h.shown()).toHaveLength(games.length);
        h.analyzeGameMock.mockClear();
        h.putGameSummaryMock.mockClear();
        h.scheduledDelays.length = 0;
    };
    const shownRows = (h: FakeHarness) =>
        h
            .shown()
            .filter((row) => row.input.state === "reviewed")
            .map((row) => row.input.rowNumberHint);

    const expectOneFailureLogged = async (game: NormalizedGame) => {
        const id = shortGameId(await computeGameContentId(game));
        const lines = prodMocks.warn.mock.calls.map(([line]) => String(line));
        expect(lines.filter((line) => line.includes(`a try of ${id} failed`))).toHaveLength(1);
    };

    test("an old reviewed game keeps one review after a comment, also at another row", async () => {
        const h = new FakeHarness();
        await review(h, [OLD]);
        for (const edited of [commented(OLD), { ...commented(OLD, "another"), id: 9 }]) {
            h.gamesByDb.set("db-mine", [edited]);
            await pass(h);
            expect(shownRows(h)).toEqual([edited.id]);
            expect([...h.summaries.values()].map((row) => row.input.contentId)).toEqual([
                await computeGameContentId(edited),
            ]);
        }
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        expect(h.analyses.size).toBe(1);
    });

    test("the rebuild comes before a game that needs the engine, and survives stopped sessions", async () => {
        const h = new FakeHarness();
        await review(h, [OLD]);
        h.gamesByDb.set("db-mine", [makeGame(1), commented(OLD)]);
        for (let session = 0; session < 2; session++) {
            // The engine works on the newer game until the application is closed.
            let cancelled: (error: unknown) => void = () => {};
            h.analyzeGameMock.mockImplementationOnce(
                () => new Promise((_resolve, reject) => (cancelled = reject)),
            );
            const driver = h.createDriver();
            driver.start();
            await vi.waitFor(() => expect(h.analyzeGameMock).toHaveBeenCalledTimes(session + 1));
            expect(shownRows(h)).toEqual([2]);
            const closed = driver.dispose();
            cancelled(CANCELLED_ANALYSIS);
            await closed;
        }
        expect(shownRows(h)).toEqual([2]);
    });

    test("with automatic review off, a pass that serves requests rebuilds an edited recent game", async () => {
        const h = new FakeHarness();
        const recent = makeGame(1);
        const requested = [
            OLD,
            makeGame(3, { date: "2020.01.01", moves: makeLongMoves(20), black: "Third" }),
        ];
        await review(h, [recent]);
        h.settings = off;
        h.gamesByDb.set("db-mine", [commented(recent), ...requested]);
        const driver = h.createDriver();
        for (const game of requested) await h.request(game);
        driver.start();
        await driver.waitForIdle();
        expect(shownRows(h).sort()).toEqual([1, 2, 3]);
        expect(h.summaries.size).toBe(3);
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(2);
        await driver.dispose();
    });

    test("a request for a game that is rebuilt ends without the engine", async () => {
        const h = new FakeHarness();
        await review(h, [OLD]);
        h.settings = off;
        h.gamesByDb.set("db-mine", [commented(OLD)]);
        await h.request(commented(OLD));
        await pass(h);
        expect(h.requests).toEqual([]);
        expect(shownRows(h)).toEqual([2]);
        expect(h.putGameSummaryMock).toHaveBeenCalledTimes(1);
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
    });

    test("an old game never reviewed stays so at the row and day of a deleted reviewed one", async () => {
        const h = new FakeHarness();
        await review(h, [OLD]);
        h.gamesByDb.set("db-mine", [
            makeGame(2, { date: "2021.05.01", black: "Other" }),
            // No analysis can exist for these; without the engine nothing is said about them.
            makeGame(3, { date: "2021.05.01", moves: SHORT_4_PLY_MOVES }),
            makeGame(4, { date: "2021.05.01", moves: "1. INVALID_MOVE" }),
        ]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        expect(shownRows(h)).toEqual([]);
        expect(h.analyses.size).toBe(1);
        await driver.dispose();
    });

    test("a recent game that only looks like an edited one is reviewed in its order", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        h.gamesByDb.set("db-mine", [
            makeGame(3, { moves: OTHER_12_PLY_MOVES }),
            makeGame(4, { date: "2026.11.19", moves: makeLongMoves(20) }),
        ]);
        await pass(h);
        expect(h.putGameSummaryMock.mock.calls.map(([input]) => input.rowNumberHint)).toEqual([
            3, 4,
        ]);
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(2);
    });

    test("a corrected own name gives reviewed games the player's side, whatever their age", async () => {
        const h = new FakeHarness();
        h.identity = { ...h.identity, names: ["Opponent"] };
        await review(h, [OLD]);
        expect(h.shown()[0].input.userSide).toBe("black");
        h.identity = { ...h.identity, names: ["Felix"] };
        await pass(h);
        expect(h.shown()).toHaveLength(1);
        expect(h.shown()[0].input.userSide).toBe("white");
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        expect(h.putGameSummaryMock).toHaveBeenCalledTimes(1);

        h.putGameSummaryMock.mockClear();
        await pass(h);
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();
    });

    test("in a source over the listing bound, an edited game counts once", async () => {
        const h = new FakeHarness();
        const older = makeGame(5, { date: "2026.11.01", moves: OTHER_12_PLY_MOVES });
        await review(h, [makeGame(1), older]);
        h.gamesByDb.set("db-mine", [
            commented(makeGame(1)),
            makeGame(4, { date: "2026.11.10", white: "A", black: "B" }),
            older,
        ]);
        const driver = h.createDriver({ listingPageSize: 1, maxListingGames: 2 });
        driver.start();
        await driver.waitForIdle();
        expect(h.reconcileSourceMock.mock.lastCall![5]).toEqual({
            kind: "newerThan",
            dateKey: "20261110",
        });
        expect(shownRows(h).sort()).toEqual([1, 5]);
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        await driver.dispose();
    });

    test.each([
        ["off", (h: FakeHarness, _driver: BackgroundReviewer): unknown => (h.settings = off)],
        ["paused", (h: FakeHarness, _driver: BackgroundReviewer): unknown => (h.paused = true)],
        ["noEngine", (h: FakeHarness, _driver: BackgroundReviewer): unknown => (h.engines = [])],
        [
            "engineFailed",
            async (h: FakeHarness, driver: BackgroundReviewer) => {
                h.analyzeGameMock.mockRejectedValue(new Error("engine broke"));
                const reviewed = h.gamesByDb.get("db-mine")!;
                h.gamesByDb.set(
                    "db-mine",
                    [11, 12, 13].map((id) => makeGame(id, { moves: makeLongMoves(id) })),
                );
                driver.requestPassNow();
                await driver.waitForIdle();
                h.gamesByDb.set("db-mine", reviewed);
                h.analyzeGameMock.mockClear();
            },
        ],
    ] as const)(
        "while the phase is %s, sources and names are followed at once",
        async (phase, block) => {
            const h = new FakeHarness();
            await review(h, [makeGame(1), OLD]);
            const driver = h.createDriver();
            const phases = new Set<string>();
            if (phase !== "engineFailed") await block(h, driver);
            driver.start();
            await driver.waitForIdle();
            if (phase === "engineFailed") await block(h, driver);
            expect(h.state.phase).toBe(phase);
            const listings = () => h.listSourcesMock.mock.calls.length;
            const change = async (identity: Partial<OwnGamesIdentity>) => {
                const before = listings();
                h.identity = { ...h.identity, ...identity };
                h.notifyStore();
                await vi.waitFor(() => expect(listings()).toBe(before + 1));
                phases.add(h.state.phase);
                await driver.waitForIdle();
                phases.add(h.state.phase);
            };
            await change({ sources: [] });
            expect([h.shown().length, h.state.reviewedCount]).toEqual([0, 0]);
            expect(h.state.sources).toEqual({});
            await change({ sources: [MINE_SOURCE] });
            expect([h.shown().length, h.state.reviewedCount]).toEqual([2, 2]);
            await change({ names: [] });
            expect(h.shown()).toHaveLength(0);
            await change({ names: ["Felix"] });
            expect(h.shown()).toHaveLength(2);
            await change({ names: ["Opponent"] });
            expect(h.shown().map((row) => row.input.userSide)).toEqual(["black", "black"]);

            // Nothing changed: neither a write to a database nor a changed setting lists again.
            const before = listings();
            driver.requestPassNow();
            h.notifyStore();
            await driver.waitForIdle();
            await Promise.resolve();
            await driver.waitForIdle();
            expect(listings()).toBe(before);
            expect([...phases]).toEqual([phase]);
            expect(h.analyzeGameMock).not.toHaveBeenCalled();
            expect(h.analyses.size).toBe(2);

            // A source Studio does not list any more loses its reviews.
            h.dbHandles.delete("mine.db3");
            await change({ sources: [] });
            expect(h.summaries.size).toBe(0);
            await driver.dispose();
        },
    );

    test("a pass without the engine is tried again after a failed look-up, and never without the store", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        h.settings = off;
        h.identity = { ...h.identity, sources: [] };
        h.listSourcesMock.mockRejectedValueOnce(new Error("no list"));
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(h.shown()).toHaveLength(1);
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(h.shown()).toHaveLength(0);

        h.identity = { ...h.identity, sources: [MINE_SOURCE] };
        h.pruneSourcesMock.mockRejectedValueOnce(new ReviewCacheCommandError("storage"));
        driver.requestPassNow();
        await driver.waitForIdle();
        const listings = h.listSourcesMock.mock.calls.length;
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(h.listSourcesMock).toHaveBeenCalledTimes(listings);
        await driver.dispose();
    });

    test("during the player's own report nothing is listed", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        h.activeUserReports = 1;
        const driver = h.createDriver();
        h.listSourcesMock.mockClear();
        driver.start();
        h.identity = { ...h.identity, sources: [] };
        h.notifyStore();
        await driver.waitForIdle();
        await Promise.resolve();
        await driver.waitForIdle();
        expect(h.state.phase).toBe("waitingForUserReport");
        expect(h.listSourcesMock).not.toHaveBeenCalled();
        await driver.dispose();
    });

    /** mine.db3 and other.db3, each with one reviewed game of the player "Opponent". */
    const reviewTwoSources = async (h: FakeHarness) => {
        h.dbHandles.set("other.db3", makeDbHandle("db-other"));
        h.gamesByDb.set("db-other", [makeGame(5, { moves: OTHER_12_PLY_MOVES })]);
        h.identity = { excluded: [], names: ["Opponent"], sources: [MINE_SOURCE, OTHER_SOURCE] };
        h.gamesByDb.set("db-mine", [makeGame(1)]);
        await pass(h);
        expect(h.shown()).toHaveLength(2);
        h.analyzeGameMock.mockClear();
        h.scheduledDelays.length = 0;
    };
    const sides = (h: FakeHarness) => h.shown().map((row) => row.input.userSide);

    test("a pass that serves a request also follows a changed name in the other sources", async () => {
        const h = new FakeHarness();
        const requested = { ...OLD, moves: makeLongMoves(20) };
        await reviewTwoSources(h);
        h.settings = off;
        h.identity = { ...h.identity, names: ["Felix"] };
        h.gamesByDb.set("db-mine", [makeGame(1), requested]);
        await h.request(requested);
        await pass(h);
        expect(sides(h)).toEqual(["white", "white", "white"]);
        expect(h.analyzeGameMock).toHaveBeenCalledTimes(1);
    });

    test("a failed engine does not keep a changed name from the sources after it", async () => {
        const h = new FakeHarness();
        await reviewTwoSources(h);
        h.identity = { ...h.identity, names: ["Felix"] };
        h.gamesByDb.set("db-mine", [
            makeGame(1),
            ...[11, 12, 13].map((id) => makeGame(id, { moves: makeLongMoves(id) })),
        ]);
        h.analyzeGameMock.mockRejectedValue(new Error("engine broke"));
        await pass(h);
        expect(h.state.phase).toBe("engineFailed");
        expect(
            h
                .shown()
                .filter((row) => row.input.state === "reviewed")
                .map((row) => row.input.userSide),
        ).toEqual(["white", "white"]);
    });

    test("a request does not wait for sheets of a new version", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        for (const row of h.summaries.values()) row.sheet!.version = GAME_SHEET_VERSION - 1;
        h.gamesByDb.set("db-mine", [makeGame(1), OLD]);
        await h.request(OLD);
        await pass(h);
        expect(h.putGameSummaryMock.mock.calls.map(([input]) => input.rowNumberHint)).toEqual([
            2, 1,
        ]);
    });

    test("a try without the engine that fails leaves the stored review", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        h.settings = off;
        const makeSheetDue = () => {
            for (const row of h.summaries.values()) row.sheet!.version = GAME_SHEET_VERSION - 1;
        };
        for (const fail of [
            () => h.parsePgnMock.mockRejectedValueOnce(new Error("no answer")),
            () => h.getAnalysisMock.mockRejectedValueOnce(new ReviewCacheCommandError("tooLarge")),
            () =>
                h.putGameSummaryMock.mockRejectedValueOnce(new ReviewCacheCommandError("tooLarge")),
        ]) {
            makeSheetDue();
            fail();
            await pass(h);
            expect(shownRows(h)).toEqual([1]);
            expect(h.state.failedCount).toBe(0);
        }
        // The next start tries again.
        await pass(h);
        expect([...h.summaries.values()][0].sheet?.version).toBe(GAME_SHEET_VERSION);
    });

    /** Makes the next listing of a source fail, page and row, when one game is read at a time. */
    const failNextListing = (h: FakeHarness) => {
        for (let read = 0; read < 2; read++) {
            h.getGamesMock.mockImplementationOnce(async () => {
                throw { tag: "backend-error", category: "io", message: "busy" };
            });
        }
    };

    test("a source that could not be read is tried again by itself after the poll interval, not before", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        h.settings = off;
        h.identity = { ...h.identity, names: [] };
        failNextListing(h);
        const driver = h.createDriver({ listingPageSize: 1, idlePollIntervalMs: 20 });
        driver.start();
        await driver.waitForIdle();
        expect(h.state.sources[MINE_SOURCE_ID].kind).toBe("failed");
        const listings = h.listSourcesMock.mock.calls.length;
        driver.requestPassNow();
        await driver.waitForIdle();
        // A change that alters no source and no name clears the timer and sets it again.
        h.engines = [makeEngine("eng-2")];
        h.notifyStore();
        await Promise.resolve();
        await driver.waitForIdle();
        expect(h.listSourcesMock).toHaveBeenCalledTimes(listings);
        expect(h.shown()).toHaveLength(1);

        h.nowDate = new Date(h.nowDate.getTime() + 20);
        await vi.waitFor(() => expect(h.shown()).toHaveLength(0));
        await driver.dispose();
    });

    test("a request does not put off the retry of another source", async () => {
        const h = new FakeHarness();
        await reviewTwoSources(h);
        h.settings = off;
        h.identity = { ...h.identity, names: ["Felix"] };
        failNextListing(h);
        const driver = h.createDriver({ listingPageSize: 1 });
        driver.start();
        await driver.waitForIdle();
        expect(h.state.sources[MINE_SOURCE_ID].kind).toBe("failed");
        const later = (ms: number) => (h.nowDate = new Date(h.nowDate.getTime() + ms));
        later(200_000);
        // The request waits, because its source cannot be read either.
        failNextListing(h);
        await h.request(makeGame(5, { moves: OTHER_12_PLY_MOVES }), OTHER_SOURCE_ID);
        await driver.waitForIdle();
        expect(h.requests).toHaveLength(1);
        expect(h.scheduledDelays.at(-1)).toBe(400_000);
        later(100_000);
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(h.requests).toEqual([]);
        expect(h.scheduledDelays.at(-1)).toBe(300_000);
        later(300_000);
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(sides(h)).toEqual(["white", "white"]);
        await driver.dispose();
    });

    test("without the list of sources, a pass without the engine is tried again by itself", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        h.settings = off;
        h.identity = { ...h.identity, sources: [] };
        h.listSourcesMock.mockRejectedValueOnce(new Error("no list"));
        const driver = h.createDriver({ idlePollIntervalMs: 20 });
        driver.start();
        await vi.waitFor(() => expect(h.shown()).toHaveLength(0));
        await driver.dispose();
    });

    test.each([
        [
            "parsed",
            (h: FakeHarness) => h.parsePgnMock.mockRejectedValueOnce(new Error("no answer")),
        ],
        ["read", (h: FakeHarness) => h.getDbGameMock.mockRejectedValueOnce(new Error("busy"))],
        ["found at its row", (h: FakeHarness) => h.getDbGameMock.mockResolvedValueOnce(null)],
        [
            "reconciled",
            (h: FakeHarness) =>
                h.reconcileSourceMock.mockRejectedValueOnce(
                    new ReviewCacheCommandError("invalidInput"),
                ),
        ],
    ] as const)("a rebuild whose game could not be %s is tried again", async (_label, fail) => {
        const h = new FakeHarness();
        h.identity = { ...h.identity, names: ["Opponent"] };
        await review(h, [makeGame(1)]);
        h.settings = off;
        h.identity = { ...h.identity, names: ["Felix"] };
        fail(h);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(sides(h)).not.toEqual(["white"]);
        expect(h.scheduledDelays.at(-1)).toBe(600_000);
        h.nowDate = new Date(h.nowDate.getTime() + 600_000);
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(sides(h)).toEqual(["white"]);
        await driver.dispose();
    });

    test("with automatic review on or for a request, a failed rebuild leaves the stored review", async () => {
        for (const requested of [false, true]) {
            const h = new FakeHarness();
            await review(h, [OLD]);
            if (requested) h.settings = off;
            // The review has the mark that its sheet could not be built.
            for (const row of h.summaries.values()) {
                row.sheet = { version: GAME_SHEET_VERSION, attempts: 1, present: false };
            }
            const parse = h.parsePgnMock.getMockImplementation()!;
            h.parsePgnMock.mockRejectedValue(new Error("no answer"));
            if (requested) await h.request(OLD);
            prodMocks.warn.mockClear();
            await pass(h);
            // A request is followed by a second visit of its source.
            if (!requested) await expectOneFailureLogged(OLD);
            expect(h.putGameSummaryMock).not.toHaveBeenCalled();
            // The request waits with the sheet.
            expect(h.requests).toHaveLength(requested ? 1 : 0);
            expect(shownRows(h)).toEqual([2]);
            expect(h.state.failedCount).toBe(0);
            h.parsePgnMock.mockImplementation(parse);
            h.settings = { ...off, enabled: true };
            await pass(h);
            expect([...h.summaries.values()][0].sheet?.present).toBe(true);
            expect(h.requests).toEqual([]);
            expect(h.analyzeGameMock).not.toHaveBeenCalled();
        }
    });

    test("an edited game whose rebuild failed while a request was served is tried again", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        h.settings = off;
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        h.gamesByDb.set("db-mine", [commented(makeGame(1)), OLD]);
        // Its rebuild fails, before the request and in the second visit after it.
        const parse = h.parsePgnMock.getMockImplementation()!;
        h.parsePgnMock.mockImplementation(async (pgn, initialFen) => {
            if (pgn.includes("a plan")) throw new Error("no answer");
            return parse(pgn, initialFen);
        });
        await h.request(OLD);
        await driver.waitForIdle();
        expect(shownRows(h)).toEqual([2]);
        expect(h.scheduledDelays.at(-1)).toBe(600_000);
        h.parsePgnMock.mockImplementation(parse);
        h.nowDate = new Date(h.nowDate.getTime() + 600_000);
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(shownRows(h).sort()).toEqual([1, 2]);
        await driver.dispose();
    });

    test.each([
        ["automatic review is switched off", (h: FakeHarness): unknown => (h.settings = off)],
        ["the reviewer is paused", (h: FakeHarness): unknown => (h.paused = true)],
    ] as const)(
        "an edited game hidden by a pass is rebuilt when %s in between",
        async (_label, stop) => {
            const h = new FakeHarness();
            await reviewTwoSources(h);
            const driver = h.createDriver();
            driver.start();
            await driver.waitForIdle();
            const edited = commented(makeGame(1));
            h.gamesByDb.set("db-mine", [edited]);
            // The review is hidden, its successor not yet written.
            h.getDbGameMock.mockImplementationOnce(async () => {
                stop(h);
                h.notifyStore();
                return edited;
            });
            h.getGamesMock.mockClear();
            driver.requestPassNow();
            await vi.waitFor(() => expect(shownRows(h).sort()).toEqual([1, 5]));
            await driver.waitForIdle();
            expect(h.analyzeGameMock).not.toHaveBeenCalled();
            // The source that was in line is not listed for it.
            expect(h.getGamesMock.mock.calls.map(([database]) => database.id.id)).toEqual([
                "db-mine",
                "db-mine",
            ]);
            await driver.dispose();
        },
    );

    test("a cancelled rebuild and a refused choice of sources are tried again", async () => {
        for (const refuse of [
            (h: FakeHarness) => h.parsePgnMock.mockRejectedValueOnce(CANCELLED_ANALYSIS),
            (h: FakeHarness) =>
                h.reconcileSourceMock.mockRejectedValueOnce(
                    new ReviewCacheCommandError("cancelled"),
                ),
            (h: FakeHarness) => h.getGamesMock.mockRejectedValueOnce(CANCELLED_ANALYSIS),
            (h: FakeHarness) =>
                h.pruneSourcesMock.mockRejectedValueOnce(new ReviewCacheCommandError("tooLarge")),
            (h: FakeHarness) =>
                h.pruneSourcesMock.mockRejectedValueOnce(new ReviewCacheCommandError("cancelled")),
        ]) {
            const h = new FakeHarness();
            await reviewTwoSources(h);
            h.settings = off;
            h.identity = { ...h.identity, names: ["Felix"], sources: [OTHER_SOURCE] };
            refuse(h);
            const driver = h.createDriver();
            driver.start();
            await driver.waitForIdle();
            expect(h.scheduledDelays.at(-1)).toBe(600_000);
            h.nowDate = new Date(h.nowDate.getTime() + 600_000);
            driver.requestPassNow();
            await driver.waitForIdle();
            expect(sides(h)).toEqual(["white"]);
            await driver.dispose();
        }
    });

    test("an edited game whose rebuild fails in several passes is not given up", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        h.gamesByDb.set("db-mine", [commented(makeGame(1))]);
        const parse = h.parsePgnMock.getMockImplementation()!;
        h.parsePgnMock.mockRejectedValue(new Error("no answer"));
        for (let failing = 0; failing < 3; failing++) await pass(h);
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();
        h.parsePgnMock.mockImplementation(parse);
        await pass(h);
        expect(shownRows(h)).toEqual([1]);
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
    });

    test("a source that is not available when a name changes follows when it is back", async () => {
        const h = new FakeHarness();
        await reviewTwoSources(h);
        h.settings = off;
        h.identity = { ...h.identity, names: ["Felix"] };
        const other = h.dbHandles.get("other.db3")!;
        h.dbHandles.delete("other.db3");
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(h.state.sources[OTHER_SOURCE_ID]).toEqual({ kind: "missing" });
        expect(h.scheduledDelays).toEqual([600_000]);
        h.dbHandles.set("other.db3", other);
        h.nowDate = new Date(h.nowDate.getTime() + 600_000);
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(sides(h)).toEqual(["white", "white"]);
        await driver.dispose();
    });

    test("with automatic review off, a request leaves no sheet of its source behind", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        for (const row of h.summaries.values()) row.sheet!.version = GAME_SHEET_VERSION - 1;
        h.settings = off;
        h.gamesByDb.set("db-mine", [makeGame(1), OLD]);
        await h.request(OLD);
        await pass(h);
        expect([...h.summaries.values()].map((row) => row.sheet?.version)).toEqual([
            GAME_SHEET_VERSION,
            GAME_SHEET_VERSION,
        ]);
        expect(h.putGameSummaryMock.mock.calls.map(([input]) => input.rowNumberHint)).toEqual([
            2, 1,
        ]);
        // Nothing is left to try again.
        expect(h.scheduledDelays).toEqual([]);
    });

    test("a source that failed is not tried again once it is switched off", async () => {
        const h = new FakeHarness();
        await reviewTwoSources(h);
        h.settings = off;
        h.identity = { ...h.identity, names: ["Felix"] };
        failNextListing(h);
        const driver = h.createDriver({ listingPageSize: 1 });
        driver.start();
        await driver.waitForIdle();
        expect(h.scheduledDelays).toEqual([600_000]);
        h.identity = { ...h.identity, sources: [OTHER_SOURCE] };
        h.notifyStore();
        await vi.waitFor(() => expect(sides(h)).toEqual(["white"]));
        await driver.waitForIdle();
        expect(h.scheduledDelays).toEqual([600_000]);
        await driver.dispose();
    });

    test("a failed engine leaves a review whose analysis is gone", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        h.analyses.clear();
        for (const row of h.summaries.values()) row.sheet!.version = GAME_SHEET_VERSION - 1;
        h.analyzeGameMock.mockRejectedValueOnce(new Error("engine broke"));
        prodMocks.warn.mockClear();
        await pass(h);
        await expectOneFailureLogged(makeGame(1));
        expect(h.putGameSummaryMock.mock.lastCall![0].state).toBe("failed");
        expect(shownRows(h)).toEqual([1]);
        expect(h.state.failedCount).toBe(0);
    });

    test("an analysis stored later proves an edited game in the same session", async () => {
        const h = new FakeHarness();
        await review(h, [OLD]);
        const [[key, analysis]] = h.analyses;
        h.analyses.clear();
        h.gamesByDb.set("db-mine", [commented(OLD)]);
        const driver = h.createDriver();
        driver.start();
        await driver.waitForIdle();
        expect(shownRows(h)).toEqual([]);
        // The player ran a report on the game.
        h.analyses.set(key, analysis);
        driver.requestPassNow();
        await driver.waitForIdle();
        expect(shownRows(h)).toEqual([2]);
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
        await driver.dispose();
    });

    /** What the stored review of each shown game says about the repertoire, by row. */
    const comparisons = (h: FakeHarness) =>
        Object.fromEntries(
            h
                .shown()
                .map(({ input }) => [
                    input.rowNumberHint,
                    JSON.parse(input.document).repertoire?.status,
                ]),
        );
    /** What the player plays in `makeGame`, up to 3. Bb5, and a file that has 3. Bc4 instead. */
    const HOLDS_BB5 = whiteRepertoireSnapshot("e4 e5 Nf3 Nc6 Bb5", "with Bb5");
    const HOLDS_BC4 = whiteRepertoireSnapshot("e4 e5 Nf3 Nc6 Bc4", "with Bc4");

    test("a report the player ran is what the review says after the next pass", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        const accuracy = () =>
            Array.from(h.summaries.values(), (row) => JSON.parse(row.input.document).accuracy);
        const before = accuracy();
        const [[key, analysis]] = h.analyses;
        // The report sees 4. O-O lose what the quick review held level.
        const stored = JSON.parse(analysis.document);
        stored.engine = "Deep Engine";
        for (let ply = 9; ply <= 12; ply++) {
            stored.derived.evaluations[ply].score.value = { type: "cp", value: -900 };
        }
        // What `review_cache_put_analysis` does for a report of the player.
        h.analyses.set(key, {
            ...analysis,
            document: JSON.stringify(stored),
        });
        for (const row of h.summaries.values()) row.sheet!.version = 0;
        await pass(h);
        const write = h.putGameSummaryMock.mock.lastCall![0].sheet!;
        expect(write.kind === "sheet" && write.sheet.text).toContain("Deep Engine");
        expect(accuracy()[0]).toBeLessThan(before[0]);
        await pass(h);
        expect(h.putGameSummaryMock).toHaveBeenCalledOnce();
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
    });

    test("a changed repertoire is compared again without the engine, and only once", async () => {
        const h = new FakeHarness();
        h.repertoire = HOLDS_BC4;
        await review(h, [makeGame(1)]);
        expect(comparisons(h)).toEqual({ 1: "left" });

        // The same repertoire writes nothing.
        await pass(h);
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();
        h.repertoire = HOLDS_BB5;
        await pass(h);
        expect(comparisons(h)).toEqual({ 1: "followed" });
        await pass(h);
        expect(h.putGameSummaryMock).toHaveBeenCalledOnce();
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
    });

    test("a game reviewed while the repertoire could not be read is compared later", async () => {
        const h = new FakeHarness();
        await review(h, [makeGame(1)]);
        expect(comparisons(h)).toEqual({ 1: "unknown" });
        h.repertoire = HOLDS_BB5;
        await pass(h);
        expect(comparisons(h)).toEqual({ 1: "followed" });
    });

    test("a repertoire not read in full replaces no comparison", async () => {
        const h = new FakeHarness();
        h.repertoire = HOLDS_BB5;
        await review(h, [makeGame(1)]);
        const incomplete: (RepertoireSnapshot | null)[] = [
            null,
            { ...HOLDS_BC4, partial: true, partialReason: "read-failed" },
            { ...HOLDS_BC4, signature: null },
        ];
        for (const repertoire of incomplete) {
            h.repertoire = repertoire;
            await pass(h);
            expect(h.putGameSummaryMock).not.toHaveBeenCalled();
        }
        expect(comparisons(h)).toEqual({ 1: "followed" });
    });

    test("only games in the review window are compared again, and after the new games", async () => {
        const h = new FakeHarness();
        h.repertoire = HOLDS_BC4;
        await review(h, [makeGame(1), OLD]);
        h.repertoire = HOLDS_BB5;
        // Older than the reviewed one, with moves of its own.
        const moves = VALID_12_PLY_MOVES.replace("b5 1-0", "d6 1-0");
        const added = makeGame(3, { date: "2026.11.01", moves });
        h.gamesByDb.set("db-mine", [makeGame(1), OLD, added]);
        await pass(h);
        expect(h.putGameSummaryMock.mock.calls.map(([input]) => input.rowNumberHint)).toEqual([
            3, 1,
        ]);
        expect(h.analyzeGameMock).toHaveBeenCalledOnce();
    });

    test("a comparison whose analysis is gone stays, without the engine", async () => {
        const h = new FakeHarness();
        h.repertoire = HOLDS_BC4;
        await review(h, [makeGame(1)]);
        h.analyses.clear();
        h.repertoire = HOLDS_BB5;
        await pass(h);
        expect(comparisons(h)).toEqual({ 1: "left" });
        expect(h.analyzeGameMock).not.toHaveBeenCalled();
    });

    test("a pass for a changed name alone compares no repertoire again", async () => {
        const h = new FakeHarness();
        h.repertoire = HOLDS_BC4;
        await review(h, [makeGame(1)]);
        h.settings = off;
        h.repertoire = HOLDS_BB5;
        await pass(h);
        expect(h.reconcileSourceMock.mock.lastCall![3]).toBeNull();
        expect(h.putGameSummaryMock).not.toHaveBeenCalled();
    });

    test("the production cache is asked with the repertoire, and an own analysis makes nothing due", async () => {
        const native = createProductionBackgroundReviewerNative(createStore());
        const coverage = { kind: "full" } as const;
        await native.reconcileSource("src", 1, 2, "repertoire", [], coverage);
        expect(prodMocks.reviewCacheReconcileSource).toHaveBeenCalledWith(
            "src",
            1,
            2,
            "repertoire",
            [],
            coverage,
        );
        await native.putAnalysis("key", 1, "{}");
        expect(prodMocks.reviewCachePutAnalysis).toHaveBeenCalledWith("key", 1, "{}", null);
    });
});
