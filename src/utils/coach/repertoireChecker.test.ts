import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ChessDbAnswer, FileWorkspaceHandle } from "@/bindings";
import { RepertoireCheckCommandError } from "@/platform/coach";
import { HttpError } from "@/platform/http";
import type { RepertoireCheck, RepertoireCheckProgress } from "@/state/repertoireCheck";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import type { ChessDbPositionAnswer } from "@/utils/chessdb/api";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { indexedChapter, indexedRepertoireFile } from "@/utils/tests/indexedRepertoire";
import {
    askAgain,
    MAX_UNUSABLE_IN_A_ROW,
    readChessDbAnswers,
    type RepertoireCheckerDeps,
    REQUEST_INTERVAL_MS,
    runRepertoireCheck,
    windowCheckerDeps,
} from "./repertoireChecker";
import { abortableWait } from "./retryWait";

const settled = vi.hoisted(() => vi.fn());
const warnSafely = vi.hoisted(() => vi.fn());
vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/errors")>()),
    warnSafely,
}));
vi.mock("@/state/settledRepertoire", () => ({ settledRepertoire: settled }));

const T0 = 1_798_500_000_000;
const DAY = 24 * 60 * 60 * 1000;
const KNOWN: ChessDbPositionAnswer = { kind: "known", moves: [{ uci: "e2e4", score: 1 }] };

const check: RepertoireCheck = {
    version: 1,
    id: "c1",
    workspace: "library",
    scope: { files: ["rep"], chapters: null, color: null },
    startedAt: T0,
    reuseSince: T0 - 30 * DAY,
    status: "running",
    failed: 0,
    partial: false,
};

function snapshotOf(lines: string[], rest: Partial<RepertoireSnapshot> = {}): RepertoireSnapshot {
    return {
        files: [indexedRepertoireFile("rep", [indexedChapter(0, lines, { orientation: "white" })])],
        partial: false,
        partialReason: null,
        signature: "s",
        ...rest,
    };
}

/** Twenty-one positions with White to move: the start and each of Black's replies to 1. e4. */
const MANY_LINES = [
    ...Array.from("abcdefgh", (file) => [`${file}6`, `${file}5`]).flat(),
    "Na6",
    "Nc6",
    "Nf6",
    "Nh6",
].map((san) => `e4 ${san} a3`);

/** Four positions with White to move. */
const LINE = ["e4 e5 Nf3 Nc6 Bb5 a6 Ba4"];

function setup(overrides: Partial<RepertoireCheckerDeps> = {}) {
    const stored = new Map<string, ChessDbAnswer>();
    const progress: RepertoireCheckProgress[] = [];
    const asked: { position: string; at: number }[] = [];
    let inFlight = 0;
    let mostInFlight = 0;
    const answer = vi.fn<RepertoireCheckerDeps["query"]>(async () => KNOWN);
    const deps: RepertoireCheckerDeps = {
        mayAsk: () => true,
        snapshot: async () => snapshotOf(LINE),
        query: async (position, signal) => {
            asked.push({ position, at: Date.now() });
            inFlight += 1;
            mostInFlight = Math.max(mostInFlight, inFlight);
            try {
                await abortableWait(200, signal);
                return await answer(position, signal);
            } finally {
                inFlight -= 1;
            }
        },
        readAnswers: async (positions) =>
            positions.flatMap((position) => stored.get(position) ?? []),
        saveAnswer: async (saved) => void stored.set(saved.position, saved),
        onProgress: (step) => void progress.push(step),
        now: () => Date.now(),
        pace: { nextAt: 0 },
        wait: abortableWait,
        ...overrides,
    };
    const controller = new AbortController();
    const run = runRepertoireCheck(check, deps, controller.signal);
    return { stored, progress, asked, answer, controller, run, most: () => mostInFlight };
}

beforeEach(() => {
    warnSafely.mockClear();
    vi.useFakeTimers({ now: T0 });
});
afterEach(() => vi.useRealTimers());

describe("asking", () => {
    test("one request at a time, at most one a second, each answer kept, then finished", async () => {
        const { run, asked, stored, progress, most } = setup();
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(run).resolves.toEqual({ kind: "finished", failed: 0, partial: false });
        expect(asked).toHaveLength(4);
        expect(most()).toBe(1);
        const pauses = asked.slice(1).map(({ at }, index) => at - asked[index].at);
        expect(Math.min(...pauses)).toBeGreaterThanOrEqual(1_000);
        expect(REQUEST_INTERVAL_MS).toBe(1_000);
        expect(stored.get(asked[0].position)).toEqual({
            position: asked[0].position,
            askedAt: asked[0].at + 200,
            moves: [{ uci: "e2e4", score: 1 }],
        });
        expect(progress.at(-1)).toEqual({ id: "c1", phase: "asking", done: 4, total: 4 });
    });

    test("an answer young enough is not asked for again, an older one is", async () => {
        const first = setup();
        await vi.advanceTimersByTimeAsync(10_000);
        await first.run;
        const [young, old] = first.asked;
        const kept = new Map(first.stored);
        kept.set(old.position, { ...kept.get(old.position)!, askedAt: check.reuseSince - 1 });
        const second = setup({
            readAnswers: async (positions) =>
                positions.flatMap((position) => kept.get(position) ?? []),
            saveAnswer: async (saved) => void kept.set(saved.position, saved),
        });
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(second.run).resolves.toMatchObject({ kind: "finished" });
        expect(second.asked.map(({ position }) => position)).toEqual([old.position]);
        expect(second.asked[0].position).not.toBe(young.position);
    });

    test("an unknown position is kept as asked, without moves", async () => {
        const { run, stored, answer, asked } = setup();
        answer.mockResolvedValue({ kind: "unknown" });
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(run).resolves.toMatchObject({ kind: "finished", failed: 0 });
        expect(stored.get(asked[0].position)?.moves).toEqual([]);
    });

    test("a position added meanwhile is asked before the check is finished", async () => {
        const snapshots = [
            snapshotOf(["e4"]),
            snapshotOf(["e4 c5 Nf3"]),
            snapshotOf(["e4 c5 Nf3"]),
        ];
        const { run, asked } = setup({ snapshot: async () => snapshots.shift() ?? null });
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(run).resolves.toMatchObject({ kind: "finished" });
        expect(asked).toHaveLength(2);
    });

    test("an answer the store gives up again does not ask forever", async () => {
        const { run, asked } = setup({ readAnswers: async () => [] });
        await vi.advanceTimersByTimeAsync(20_000);
        await expect(run).resolves.toMatchObject({ kind: "finished" });
        expect(asked).toHaveLength(4);
    });
});

describe("failures", () => {
    test.each([
        ["limited", () => Promise.resolve({ kind: "rateLimited" } as const)],
        ["limited", () => Promise.reject(new HttpError("status", "429", 429))],
        ["serverError", () => Promise.reject(new HttpError("status", "503", 503))],
        ["offline", () => Promise.reject(new HttpError("network", "gone"))],
        ["offline", () => Promise.reject(new HttpError("timeout", "slow"))],
    ] as const)("%s is waited out with growing pauses, then it goes on", async (phase, fail) => {
        const { run, asked, answer, progress } = setup();
        answer.mockImplementationOnce(fail).mockImplementationOnce(fail);
        await vi.advanceTimersByTimeAsync(300);
        expect(progress.at(-1)).toMatchObject({ phase, done: 0, total: 4 });
        await vi.advanceTimersByTimeAsync(60_000);
        await expect(run).resolves.toEqual({ kind: "finished", failed: 0, partial: false });
        expect(asked).toHaveLength(6);
        expect(asked[1].at - asked[0].at).toBeGreaterThanOrEqual(5_000);
        expect(asked[2].at - asked[1].at).toBeGreaterThanOrEqual(10_000);
        // A success resets the pause: the next positions follow at the ordinary pace.
        expect(asked[3].at - asked[2].at).toBeLessThan(2_000);
        expect(progress.at(-1)?.phase).toBe("asking");
    });

    test.each([
        ["a refused position", () => Promise.resolve({ kind: "refused", status: "x" } as const)],
        ["an unreadable answer", () => Promise.reject(new HttpError("schema", "bad"))],
        ["another HTTP status", () => Promise.reject(new HttpError("status", "404", 404))],
    ] as const)("%s is given up for this run and counted", async (_name, fail) => {
        const { run, stored, answer, asked } = setup();
        answer.mockImplementationOnce(fail);
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(run).resolves.toEqual({ kind: "finished", failed: 1, partial: false });
        expect(stored.has(asked[0].position)).toBe(false);
        expect(warnSafely).toHaveBeenCalledTimes(1);
        expect(warnSafely.mock.calls[0][0]).toContain(asked[0].position);
        expect(stored.size).toBe(3);
    });

    test("twenty unusable answers in a row stop the run", async () => {
        const { run, answer, asked } = setup({ snapshot: async () => snapshotOf(MANY_LINES) });
        answer.mockResolvedValue({ kind: "refused", status: "changed" });
        await vi.advanceTimersByTimeAsync(60_000);
        await expect(run).resolves.toEqual({ kind: "stopped", phase: "unreadableAnswers" });
        expect(asked).toHaveLength(MAX_UNUSABLE_IN_A_ROW);
    });

    test("one usable answer between them starts the count again", async () => {
        const { run, answer } = setup({ snapshot: async () => snapshotOf(MANY_LINES) });
        let asked = 0;
        answer.mockImplementation(async () =>
            (asked += 1) === MAX_UNUSABLE_IN_A_ROW ? KNOWN : { kind: "refused", status: "x" },
        );
        await vi.advanceTimersByTimeAsync(60_000);
        await expect(run).resolves.toEqual({ kind: "finished", failed: 20, partial: false });
    });

    test.each([
        ["storage", "storeFailed"],
        ["unavailable", "storeClosed"],
    ] as const)("the store's %s stops as %s, when reading and when saving", async (code, phase) => {
        const fail = () => Promise.reject(new RepertoireCheckCommandError(code));
        const reading = setup({ readAnswers: fail });
        const saving = setup({ saveAnswer: fail });
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(reading.run).resolves.toEqual({ kind: "stopped", phase });
        expect(reading.asked).toHaveLength(0);
        await expect(saving.run).resolves.toEqual({ kind: "stopped", phase });
        expect(warnSafely).toHaveBeenCalledTimes(2);
        expect(saving.asked).toHaveLength(1);
    });

    test("a store that closes with Studio ends the run without a word", async () => {
        const { run } = setup({
            saveAnswer: () => Promise.reject(new RepertoireCheckCommandError("cancelled")),
        });
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(run).resolves.toEqual({ kind: "aborted" });
    });

    test.each([
        ["an index that never settles", null],
        [
            "a listing that failed",
            snapshotOf(LINE, { partial: true, partialReason: "listing-failed" }),
        ],
        ["a file that is gone", snapshotOf(LINE, { files: [] })],
        [
            "a file that could not be read beside one that could",
            snapshotOf(LINE, {
                files: [
                    { ...indexedRepertoireFile("rep", []), partial: true },
                    indexedRepertoireFile("other", [indexedChapter(0, LINE)]),
                ],
                partial: true,
            }),
        ],
    ])("%s is no finished check", async (_name, snapshot) => {
        const { run, asked } = setup({ snapshot: async () => snapshot });
        await vi.advanceTimersByTimeAsync(20_000);
        await expect(run).resolves.toEqual({ kind: "stopped", phase: "repertoireUnavailable" });
        expect(asked).toHaveLength(0);
    });

    test("a repertoire read in part is finished and says so", async () => {
        const { run } = setup({
            snapshot: async () =>
                snapshotOf(LINE, { partial: true, partialReason: "bound-reached" }),
        });
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(run).resolves.toEqual({ kind: "finished", failed: 0, partial: true });
    });
});

describe("stopping", () => {
    test.each([
        ["during a request", 100],
        ["between two requests", 500],
    ])("%s nothing more is asked or kept", async (_name, after) => {
        const { run, controller, asked, stored } = setup();
        await vi.advanceTimersByTimeAsync(after);
        const kept = stored.size;
        controller.abort();
        await vi.advanceTimersByTimeAsync(60_000);
        await expect(run).resolves.toEqual({ kind: "aborted" });
        expect(asked).toHaveLength(1);
        expect(stored.size).toBe(kept);
    });

    test("a wait of minutes ends at once", async () => {
        const { run, answer, controller, asked } = setup();
        answer.mockResolvedValue({ kind: "rateLimited" });
        await vi.advanceTimersByTimeAsync(1_000);
        controller.abort();
        await vi.advanceTimersByTimeAsync(0);
        await expect(run).resolves.toEqual({ kind: "aborted" });
        expect(asked).toHaveLength(1);
    });

    test("the permission is asked right before each request", async () => {
        let allowed = true;
        const { run, asked } = setup({ mayAsk: () => allowed });
        await vi.advanceTimersByTimeAsync(1_300);
        expect(asked).toHaveLength(2);
        allowed = false;
        await vi.advanceTimersByTimeAsync(10_000);
        await expect(run).resolves.toEqual({ kind: "aborted" });
        expect(asked).toHaveLength(2);
    });
});

describe("asking again", () => {
    const again = (
        query: RepertoireCheckerDeps["query"],
        rest: Partial<RepertoireCheckerDeps> = {},
        until = T0 + 2_500,
    ) => {
        const controller = new AbortController();
        const saveAnswer = vi.fn(async () => {});
        const deps = {
            mayAsk: () => true,
            query,
            saveAnswer,
            now: () => Date.now(),
            pace: { nextAt: 0 },
            wait: abortableWait,
            ...rest,
        };
        const run = askAgain(["a", "b", "c", "d"], until, deps, controller.signal);
        return { run, saveAnswer, controller };
    };
    const hanging: RepertoireCheckerDeps["query"] = (_position, signal) =>
        new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new HttpError("abort", "x")));
        });
    const nothing = { answers: new Map(), unusable: 0, stopped: false };

    test("one a second until the time is up, each answer kept", async () => {
        const { run, saveAnswer } = again(async () => KNOWN);
        await vi.advanceTimersByTimeAsync(10_000);
        const { answers, stopped } = await run;
        expect([...answers].map(([position, { askedAt }]) => [position, askedAt - T0])).toEqual([
            ["a", 0],
            ["b", 1_000],
            ["c", 2_000],
        ]);
        expect(stopped).toBe(false);
        expect(saveAnswer).toHaveBeenCalledTimes(3);
    });

    test("beside a running check both together keep to one a second", async () => {
        const pace = { nextAt: 0 };
        const { asked } = setup({ pace });
        const times: number[] = [];
        again(
            async () => {
                times.push(Date.now());
                return KNOWN;
            },
            { pace },
            T0 + 20_000,
        );
        await vi.advanceTimersByTimeAsync(20_000);
        const all = [...asked.map(({ at }) => at), ...times].sort((x, y) => x - y);
        expect(all).toHaveLength(8);
        for (const [index, at] of all.slice(1).entries()) {
            expect(at - all[index]).toBeGreaterThanOrEqual(REQUEST_INTERVAL_MS);
        }
    });

    test("the time or the caller ends a request that hangs, and that is no failure", async () => {
        const timed = again(hanging);
        await vi.advanceTimersByTimeAsync(2_500);
        await expect(timed.run).resolves.toEqual(nothing);
        const called = again(hanging, {}, T0 + 60_000);
        await vi.advanceTimersByTimeAsync(100);
        called.controller.abort();
        await vi.advanceTimersByTimeAsync(0);
        await expect(called.run).resolves.toEqual(nothing);
        expect(warnSafely).not.toHaveBeenCalled();
    });

    test("nothing is asked once the time is up or the permission is gone", async () => {
        const query = vi.fn<RepertoireCheckerDeps["query"]>(async () => KNOWN);
        await expect(again(query, {}, T0).run).resolves.toEqual(nothing);
        expect(query).not.toHaveBeenCalled();
        let allowed = true;
        const { run } = again(query, { mayAsk: () => allowed });
        await vi.advanceTimersByTimeAsync(500);
        allowed = false;
        await vi.advanceTimersByTimeAsync(10_000);
        expect((await run).answers.size).toBe(1);
        expect(query).toHaveBeenCalledTimes(1);
    });

    test("an unusable position is skipped, an unknown one kept, a limit ends it", async () => {
        const query = vi
            .fn<RepertoireCheckerDeps["query"]>()
            .mockResolvedValueOnce({ kind: "refused", status: "x" })
            .mockRejectedValueOnce(new HttpError("schema", "x"))
            .mockResolvedValueOnce({ kind: "unknown" })
            .mockResolvedValueOnce({ kind: "rateLimited" });
        const { run } = again(query, {}, T0 + 20_000);
        await vi.advanceTimersByTimeAsync(20_000);
        const { answers, unusable, stopped } = await run;
        expect([...answers.values()]).toEqual([{ position: "c", askedAt: T0 + 2_000, moves: [] }]);
        expect([unusable, stopped]).toEqual([2, true]);
        expect(warnSafely).toHaveBeenCalledTimes(3);
    });

    test("a lost connection or a store that fails ends it, and the answer does not count", async () => {
        const offline = again(async () => {
            throw new HttpError("network", "x");
        });
        await vi.advanceTimersByTimeAsync(0);
        await expect(offline.run).resolves.toEqual({ ...nothing, stopped: true });
        const unsaved = again(async () => KNOWN, {
            saveAnswer: async () => {
                throw new RepertoireCheckCommandError("storage");
            },
        });
        await vi.advanceTimersByTimeAsync(0);
        await expect(unsaved.run).resolves.toEqual({ ...nothing, stopped: true });
        expect(warnSafely).toHaveBeenCalledTimes(2);
    });
});

test("the answers are read in the batches the store takes", async () => {
    const batches: number[] = [];
    const keys = Array.from({ length: 2_001 }, (_, index) => `p${index}`);
    const answers = await readChessDbAnswers(keys, async (batch) => {
        batches.push(batch.length);
        return batch.map((position) => ({ position, askedAt: T0, moves: [] }));
    });
    expect(batches).toEqual([1_000, 1_000, 1]);
    expect(answers.size).toBe(2_001);
});

const fileWorkspace = (id: string): FileWorkspaceHandle => ({
    id: { id },
    kind: "fileWorkspace",
});

test("another Library folder holds nothing of the check", async () => {
    const own = fileWorkspace("library");
    const snapshot = snapshotOf(LINE);
    settled.mockResolvedValue(snapshot);
    const inFolder = (current: FileWorkspaceHandle | null) =>
        windowCheckerDeps({ ...check, workspace: fileWorkspaceKey(own) }, () => current, {
            mayAsk: () => true,
            onProgress: () => {},
        }).snapshot();
    await expect(inFolder(own)).resolves.toBe(snapshot);
    await expect(inFolder(fileWorkspace("other"))).resolves.toBeNull();
    await expect(inFolder(null)).resolves.toBeNull();
    expect(settled).toHaveBeenCalledTimes(1);
});
