import { createStore } from "jotai";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, FileWorkspaceHandle } from "@/bindings";
import { databaseWriteRevision, recordDatabaseWrite } from "@/platform/databaseWrites";
import {
    opponentPreparationAtom,
    preparationDatabasesKey,
    preparationIdentityKey,
    timedRunLaunchAtom,
    trainingPauseRevisionAtom,
} from "@/state/atoms";
import { savedPreparationsAtom } from "@/state/preparationPreferences";
import type { PracticeDeckValue } from "@/state/practiceStorage";
import { defaultPreparationSettings, type PreparationOwner } from "@/state/savedPreparations";
import {
    boardAfter,
    buildChapter,
    line,
    makeFile,
    statsOfGames,
} from "@/tests/preparationFixtures";
import { databaseHandleKey } from "@/utils/db";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { tickKey } from "@/utils/preparationGraph";

const mocks = vi.hoisted(() => ({
    resolveOpponent: vi.fn(),
    collectionForDatabase: vi.fn(),
    readRepertoireIndex: vi.fn(),
    fetchBatchStatistics: vi.fn(),
    fetchBatchCounts: vi.fn(),
    readDecks: vi.fn(),
    document: vi.fn(),
    cardTargetsByGame: vi.fn(),
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
    const { tauri } = await importOriginal<typeof import("@/platform/tauri")>();
    const answers = { collectionForDatabase: mocks.collectionForDatabase };
    return {
        tauri: new Proxy(tauri, {
            get: (target, name) => Reflect.get(name in answers ? answers : target, name),
        }),
    };
});
vi.mock("@/utils/opponentSource", () => ({ resolveOpponent: mocks.resolveOpponent }));
vi.mock("@/state/repertoireIndex", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/state/repertoireIndex")>()),
    refreshRepertoireIndex: async () => undefined,
    readRepertoireIndex: mocks.readRepertoireIndex,
}));
// His own games are read beside the statistics; none here.
vi.mock("@/utils/preparationGames", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/preparationGames")>()),
    fetchOpponentGames: async () => [],
}));
vi.mock("@/utils/repertoire", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/repertoire")>()),
    fetchBatchStatistics: mocks.fetchBatchStatistics,
    fetchBatchCounts: mocks.fetchBatchCounts,
}));
vi.mock("@/utils/preparationRun", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/preparationRun")>()),
    readPreparationDecks: mocks.readDecks,
}));
vi.mock("@/state/repertoireDocument", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/state/repertoireDocument")>()),
    currentRepertoireDocument: mocks.document,
}));
// Every card trains in game 0 unless a test says otherwise.
vi.mock("@/components/panels/practice/fileDeckSources", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/components/panels/practice/fileDeckSources")>()),
    cardTargetsByGame: (document: unknown) => mocks.cardTargetsByGame(document),
}));

const { quickPreparation, REFERENCE_WAIT_MS } = await import("./quickPreparation");
const { startPreparationRun } = await import("./startPreparationRun");

const workspace = { id: { id: "ws" }, kind: "fileWorkspace" } as FileWorkspaceHandle;
const mega: DatabaseHandle = { id: { id: "mega" }, kind: "database" };
const reference = { file: { id: { id: "ref" }, kind: "database" } as DatabaseHandle, key: "ref:1" };
const owner: PreparationOwner = {
    playerName: "Pressler, Paul",
    database: "mega.db3",
    opponentColor: "white",
};
const settings = defaultPreparationSettings({}, 10);
const deck: PracticeDeckValue = {
    status: "ready",
    positions: [],
    revision: 1,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
};
const files = [
    makeFile("Sicilian", [
        buildChapter({
            headers: { orientation: "black" },
            moves: line("e4", "c5", "Nf3", "d6", "d4", "cxd4"),
        }).chapter,
    ]),
];

describe("a quick preparation", () => {
    let store: ReturnType<typeof createStore>;
    let controller: AbortController;

    beforeEach(() => {
        vi.resetAllMocks();
        localStorage.clear();
        store = createStore();
        store.set(trainingPauseRevisionAtom, 3);
        store.set(opponentPreparationAtom, null);
        store.set(savedPreparationsAtom, []);
        store.set(timedRunLaunchAtom, null);
        controller = new AbortController();
        mocks.resolveOpponent.mockResolvedValue({
            kind: "found",
            database: { type: "success", filename: "mega.db3", file: mega },
            player: { id: 7, name: "Pressler, Paul" },
            online: null,
            onlineFailed: false,
        });
        mocks.collectionForDatabase.mockResolvedValue(null);
        mocks.readRepertoireIndex.mockReturnValue({
            files,
            partial: false,
            partialReason: null,
            signature: "read-1",
        });
        mocks.fetchBatchStatistics.mockResolvedValue(
            statsOfGames([{ moves: "e4 c5 Nf3 Nc6", year: 2026, count: 25 }]),
        );
        mocks.readDecks.mockResolvedValue(new Map([["file:Sicilian", deck]]));
        mocks.document.mockResolvedValue({ status: "ready", complete: true, games: [] });
        mocks.cardTargetsByGame.mockReturnValue({ get: () => new Map([[0, 0]]) });
    });
    afterEach(() => vi.useRealTimers());

    const run = (change = {}) =>
        quickPreparation({
            store,
            workspace,
            owner,
            settings,
            reference: null,
            newTabId: "home",
            signal: controller.signal,
            onSearching: () => undefined,
            ...change,
        });

    test("trains his positions in the given tab, keeps the preparation and saves it", async () => {
        expect(await run()).toEqual({
            kind: "started",
            skippedChapters: 0,
            partial: false,
            onlineFailed: false,
        });
        const launch = store.get(timedRunLaunchAtom)!;
        expect(launch.newTabId).toBe("home");
        expect(launch.deadline - launch.startedAt).toBe(10 * 60 * 1000);
        expect(launch.candidates.map((candidate) => candidate.positionKey)).toEqual([
            boardAfter(["e4"]),
            boardAfter(["e4", "c5", "Nf3"]),
            boardAfter(["e4", "c5", "Nf3", "d6", "d4"]),
        ]);
        // His card finds exactly this preparation again.
        expect(store.get(opponentPreparationAtom)).toMatchObject({
            opponentName: "Pressler",
            identityKey: preparationIdentityKey({
                workspaceKey: fileWorkspaceKey(workspace),
                cardDatabaseKey: databaseHandleKey(mega),
                playerId: 7,
                onlineSource: null,
                opponentColor: "white",
                period: "auto",
                // Read before the search, so a pause during it makes this result stale.
                pauseRevision: 3,
            }),
        });
        // The reply that only fills the time is no progress.
        expect(store.get(savedPreparationsAtom)).toMatchObject([
            {
                ...owner,
                ...settings,
                startedAt: launch.startedAt,
                positions: [["e4"], ["e4", "c5", "Nf3"]].map((moves) => tickKey(boardAfter(moves))),
            },
        ]);
    });

    test("tells that the repertoire was read only in part", async () => {
        mocks.readRepertoireIndex.mockReturnValue({
            files,
            partial: true,
            partialReason: "bound-reached",
            signature: "read-1",
        });
        expect(await run()).toMatchObject({ kind: "started", partial: true });
    });

    test("keeps what it was computed from, so games added during the search are noticed", async () => {
        const online: DatabaseHandle = { id: { id: "online" }, kind: "database" };
        mocks.resolveOpponent.mockResolvedValue({
            kind: "found",
            database: { type: "success", filename: "mega.db3", file: mega },
            player: { id: 7, name: "Pressler, Paul" },
            online: { file: online, playerId: 9 },
            onlineFailed: false,
        });
        mocks.collectionForDatabase.mockImplementation(async (file: DatabaseHandle) =>
            file.id.id === "online" ? { status: "ready", generation: "g1" } : null,
        );
        const before = databaseWriteRevision(mega);
        mocks.fetchBatchStatistics.mockImplementationOnce(async () => {
            recordDatabaseWrite([mega]);
            return statsOfGames([{ moves: "e4 c5 Nf3 Nc6", year: 2026, count: 25 }]);
        });
        await run();
        expect(store.get(opponentPreparationAtom)?.inputs).toEqual({
            repertoireSignature: "read-1",
            databases: preparationDatabasesKey([null, before], ["g1", 0]),
        });

        // A database that cannot be asked has no known content.
        mocks.collectionForDatabase.mockRejectedValue(new Error("busy"));
        await run();
        expect(store.get(opponentPreparationAtom)?.inputs.databases).toBeNull();
    });

    test("uses the general frequencies that come in time and goes without late ones", async () => {
        mocks.fetchBatchCounts.mockResolvedValue(new Map());
        await run({ reference });
        expect(store.get(opponentPreparationAtom)?.reference).toMatchObject({
            status: "ready",
            key: "ref:1",
        });

        mocks.fetchBatchCounts.mockRejectedValue(new Error("broken"));
        expect((await run({ reference })).kind).toBe("started");
        expect(store.get(opponentPreparationAtom)?.reference.status).toBe("failed");
    });

    describe("a count longer than the wait", () => {
        const pending: {
            signal: AbortSignal;
            finish: (counts: Map<string, unknown>) => void;
            fail: (error: Error) => void;
        }[] = [];
        beforeEach(() => {
            vi.useFakeTimers();
            pending.length = 0;
            mocks.fetchBatchCounts.mockImplementation(
                (_fens: string[], _db: unknown, signal: AbortSignal) =>
                    new Promise((finish, reject) => {
                        pending.push({ signal, finish, fail: reject });
                        signal.addEventListener("abort", () => reject(signal.reason));
                    }),
            );
        });
        const late = async (change = {}) => {
            const result = run({ reference, ...change });
            await vi.advanceTimersByTimeAsync(REFERENCE_WAIT_MS);
            return result;
        };
        const status = () => store.get(opponentPreparationAtom)?.reference.status;

        test("goes on after the start, and after the dialog is gone, and is used later", async () => {
            expect((await late()).kind).toBe("started");
            expect(status()).toBe("pending");
            controller.abort();
            expect(pending[0].signal.aborted).toBe(false);
            const reach = () =>
                store
                    .get(opponentPreparationAtom)!
                    .views.otb.reach.get(boardAfter(["e4", "c5", "Nf3"]))!;
            const before = reach();
            // Nine of ten players choose another second move.
            const moves = [
                { move: "Nf3", white: 1, draw: 0, black: 0 },
                { move: "c3", white: 9, draw: 0, black: 0 },
            ];
            pending[0].finish(new Map([[boardAfter(["e4", "c5"]), { moves, total: 10 }]]));
            await vi.advanceTimersByTimeAsync(0);
            expect(status()).toBe("ready");
            expect(reach()).toBeLessThan(before);
        });

        test("that fails later says so, and leaves a newer answer alone", async () => {
            await late();
            pending[0].fail(new Error("disk"));
            await vi.advanceTimersByTimeAsync(0);
            expect(status()).toBe("failed");

            await late();
            const counted = {
                ...store.get(opponentPreparationAtom)!,
                reference: { status: "ready" as const, key: "newer", counts: new Map() },
            };
            store.set(opponentPreparationAtom, counted);
            pending[1].finish(new Map());
            await vi.advanceTimersByTimeAsync(0);
            expect(store.get(opponentPreparationAtom)).toBe(counted);
        });

        test("never answers for a reference database the card asks since", async () => {
            await late();
            const asked = {
                ...store.get(opponentPreparationAtom)!,
                reference: { status: "pending" as const, key: "ref:2" },
            };
            store.set(opponentPreparationAtom, asked);
            pending[0].finish(new Map());
            await vi.advanceTimersByTimeAsync(0);
            expect(store.get(opponentPreparationAtom)).toBe(asked);
        });

        test("is replaced by the next start and never reaches another preparation", async () => {
            await late();
            await late({ reference: null });
            expect(pending[0].signal.aborted).toBe(true);
            expect(status()).toBe("none");

            await late();
            await late();
            expect(pending.map(({ signal }) => signal.aborted)).toEqual([true, true, false]);
            const shown = store.get(opponentPreparationAtom)!;
            // Every search brings its own files, also one that keeps the preparation's id.
            const other = { ...shown, files: [...shown.files] };
            store.set(opponentPreparationAtom, other);
            pending[2].finish(new Map());
            await vi.advanceTimersByTimeAsync(0);
            expect(store.get(opponentPreparationAtom)).toBe(other);
        });

        test("is replaced within the wait too, and the first start goes on without it", async () => {
            const first = run({ reference });
            await vi.advanceTimersByTimeAsync(REFERENCE_WAIT_MS / 2);
            const second = run({ reference });
            await vi.advanceTimersByTimeAsync(0);
            expect(pending.map(({ signal }) => signal.aborted)).toEqual([true, false]);
            expect((await first).kind).toBe("started");
            pending[1].finish(new Map());
            expect((await second).kind).toBe("started");
            expect(status()).toBe("ready");
        });

        test("stops with a cancelled or failed start", async () => {
            const result = run({ reference });
            await vi.advanceTimersByTimeAsync(0);
            expect(pending).toHaveLength(1);
            controller.abort();
            await vi.advanceTimersByTimeAsync(REFERENCE_WAIT_MS);
            expect((await result).kind).toBe("cancelled");
            expect(pending[0].signal.aborted).toBe(true);

            controller = new AbortController();
            mocks.readDecks.mockResolvedValue(new Map());
            expect((await late()).kind).toBe("practice-unreadable");
            expect(pending[1].signal.aborted).toBe(true);

            mocks.readDecks.mockRejectedValue(new Error("disk"));
            const broken = run({ reference }).catch((error: Error) => error.message);
            await vi.advanceTimersByTimeAsync(REFERENCE_WAIT_MS);
            expect(await broken).toBe("disk");
            expect(pending[2].signal.aborted).toBe(true);

            // Cancelled after the wait, while the practice data is read.
            mocks.readDecks.mockImplementation(async () => {
                controller.abort();
                return new Map();
            });
            expect((await late()).kind).toBe("cancelled");
            expect(pending[3].signal.aborted).toBe(true);
        });
    });

    test.each([
        [
            "a missing database",
            () => mocks.resolveOpponent.mockResolvedValue({ kind: "database-missing" }),
            { kind: "database-missing" },
        ],
        [
            "a missing player",
            () => mocks.resolveOpponent.mockResolvedValue({ kind: "player-missing" }),
            { kind: "player-missing" },
        ],
        [
            "an unreadable repertoire",
            () => mocks.readRepertoireIndex.mockReturnValue(null),
            { kind: "repertoire-failed" },
        ],
        [
            "no repertoire",
            () =>
                mocks.readRepertoireIndex.mockReturnValue({
                    files: [],
                    partial: false,
                    partialReason: null,
                }),
            { kind: "empty-repertoire", reason: "no-files" },
        ],
        [
            "a failed search",
            () => mocks.fetchBatchStatistics.mockRejectedValue(new Error("disk")),
            { kind: "failed", error: new Error("disk") },
        ],
        [
            "games outside the repertoire",
            () =>
                mocks.fetchBatchStatistics.mockResolvedValue(
                    statsOfGames([{ moves: "d4", year: 2026, count: 25 }]),
                ),
            { kind: "no-positions" },
        ],
        [
            "unreadable practice data",
            () => mocks.readDecks.mockResolvedValue(new Map()),
            { kind: "practice-unreadable" },
        ],
        [
            // A file whose practice data cannot be read is the cause, not the pause beside it.
            "a paused chapter beside unreadable practice data",
            () => {
                mocks.document.mockResolvedValue({
                    status: "ready",
                    complete: true,
                    games: [{ trainingPaused: true }],
                });
                mocks.readDecks.mockResolvedValue(new Map());
            },
            { kind: "practice-unreadable" },
        ],
        [
            "positions whose chapters were paused since",
            () => {
                mocks.document.mockResolvedValue({
                    status: "ready",
                    complete: true,
                    games: [{ trainingPaused: true }],
                });
                mocks.cardTargetsByGame.mockReturnValue(new Map());
            },
            { kind: "paused" },
        ],
    ])("%s is told, and nothing starts or is saved", async (_name, arrange, expected) => {
        arrange();
        expect(await run({ settings: { ...settings, scope: "strict" } })).toMatchObject(expected);
        expect(store.get(timedRunLaunchAtom)).toBeNull();
        expect(store.get(savedPreparationsAtom)).toEqual([]);
    });

    test("trains by the saved ticks and source, and tells of online games it could not read", async () => {
        const opponent = await mocks.resolveOpponent();
        mocks.resolveOpponent.mockResolvedValue({ ...opponent, onlineFailed: true });
        await run();
        const [{ key }] = store.get(opponentPreparationAtom)!.views.otb.groups;
        store.set(savedPreparationsAtom, []);
        const ticks = { groups: { [tickKey(key)]: false }, lines: {} };
        expect(await run({ settings: { ...settings, ticks } })).toMatchObject({
            kind: "no-positions",
        });
        expect(await run({ settings: { ...settings, source: "both" } })).toMatchObject({
            kind: "started",
            onlineFailed: true,
        });
        expect(store.get(savedPreparationsAtom)[0].source).toBe("both");
    });

    test("cancelled at any stage it starts nothing", async () => {
        for (const stage of [mocks.resolveOpponent, mocks.fetchBatchStatistics, mocks.readDecks]) {
            controller = new AbortController();
            const answer = await stage.getMockImplementation()!();
            stage.mockImplementationOnce(async () => {
                controller.abort();
                return answer;
            });
            expect((await run()).kind).toBe("cancelled");
            expect(store.get(timedRunLaunchAtom)).toBeNull();
            expect(store.get(savedPreparationsAtom)).toEqual([]);
        }
    });

    test("a pause written while the opponent's games are searched makes the kept preparation stale", async () => {
        mocks.fetchBatchStatistics.mockImplementation(async () => {
            store.set(trainingPauseRevisionAtom, 4);
            return statsOfGames([{ moves: "e4 c5 Nf3 Nc6", year: 2026, count: 25 }]);
        });
        await run();
        const kept = store.get(opponentPreparationAtom)!;
        expect(kept.identityKey.split("\0").at(-1)).toBe("3");
    });

    test("a start whose tab cannot be shown is taken back and not saved", async () => {
        await run();
        store.set(savedPreparationsAtom, []);
        const { candidates, transpositions } = store.get(timedRunLaunchAtom)!;
        // His games reach nothing in another order: the run names no order.
        expect(transpositions).toBeUndefined();
        store.set(timedRunLaunchAtom, null);
        const target = {
            boardState: candidates[0].positionKey,
            tier: 0,
            his: true,
            reach: 1,
            sources: [
                {
                    workspaceKey: "file:Sicilian",
                    file: files[0].file,
                    chapters: [0],
                    answers: ["c5"],
                    order: 0,
                },
            ],
        };
        const start = (change: object) =>
            startPreparationRun({
                store,
                owner,
                opponent: "Kasparov",
                settings,
                targets: [target],
                signal: controller.signal,
                openTab: () => "new",
                ...change,
            });
        const broken = new Error("route");
        await expect(start({ show: () => Promise.reject(broken) })).rejects.toBe(broken);
        expect(store.get(timedRunLaunchAtom)).toBeNull();
        expect(store.get(savedPreparationsAtom)).toEqual([]);
        expect(await start({ openTab: () => null })).toEqual({ kind: "cancelled" });
        expect(store.get(timedRunLaunchAtom)).toBeNull();
        // Without a known database file it trains, and nothing is saved.
        expect((await start({ owner: null })).kind).toBe("started");
        expect(store.get(savedPreparationsAtom)).toEqual([]);
        // A position his games reach in another order takes his order and name into the run.
        const order = { moves: ["e4", "c5"], startHalfMoves: 0 };
        expect((await start({ targets: [{ ...target, transposed: order }] })).kind).toBe("started");
        expect(store.get(timedRunLaunchAtom)!.transpositions).toEqual({
            opponent: "Kasparov",
            orders: new Map([[target.boardState, order]]),
        });
    });
});
