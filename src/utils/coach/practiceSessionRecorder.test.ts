import { getDefaultStore } from "jotai";
import { describe, expect, test, vi } from "vitest";
import { coachNotebookRevisionAtom } from "@/state/coachNotebookRevision";

const native = vi.hoisted(() => ({ coachPracticeSessionEnd: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: native }));
import type { PracticeAttemptInput, PracticeRun, PracticeSessionStart } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import {
    createPracticeSessionRecorder,
    endAndRefresh,
    nativeRecorderApi,
    KEPT_PRACTICE_SESSION_OUTCOMES,
    MAX_RECORDED_SUBJECT_BYTES,
    storedSubject,
} from "./practiceSessionRecorder";

const start = (id: string): PracticeSessionStart => ({
    id,
    surface: "practice",
    subject: "Sicilian.pgn, chapter 1, due cards",
});

const attempt = (move: string): PracticeAttemptInput => ({
    exercise: "file#0#key",
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    result: "right",
    expected: move,
    moves: [move],
    retries: 0,
    hint: false,
    solutionShown: false,
    responseMs: 1000,
    at: 1_765_620_000_000,
});

/** An API whose calls wait until the test releases them, recording the order they ran in. */
function gatedApi() {
    const calls: string[] = [];
    const releases: (() => void)[] = [];
    const gate = () => new Promise<void>((resolve) => releases.push(resolve));
    const api = {
        coachPracticeSessionAppend: vi.fn(
            async (session: PracticeSessionStart, attempts: PracticeAttemptInput[]) => {
                await gate();
                calls.push(`append ${session.id} ${attempts[0].moves[0]}`);
                return { stored: 1, cut: false, lastNumber: 4 };
            },
        ),
        coachPracticeSessionEnd: vi.fn(async (id: string) => {
            await gate();
            calls.push(`end ${id}`);
            return true;
        }),
        coachPracticeSessionRun: vi.fn(async (id: string) => {
            await gate();
            calls.push(`run ${id}`);
            return true;
        }),
    };
    const releaseAll = async () => {
        for (let round = 0; round < 20; round += 1) {
            while (releases.length > 0) releases.shift()!();
            await Promise.resolve();
            await new Promise((resolve) => setTimeout(resolve, 0));
        }
    };
    return { api, calls, releaseAll };
}

describe("practiceSessionRecorder", () => {
    const results: PracticeRun = {
        completed: true,
        plannedMinutes: 20,
        seconds: 1084,
        sections: [],
        tallies: [],
        ratingsBefore: null,
        ratingsAfter: null,
    };

    test("a training session's results follow its attempts, and answer whether they were kept", async () => {
        const { api, calls, releaseAll } = gatedApi();
        const recorder = createPracticeSessionRecorder(api, vi.fn());
        recorder.append(start("run-7"), attempt("e4"));
        const kept = recorder.describe("run-7", results);
        recorder.end("run-7");
        await releaseAll();
        expect(calls).toEqual(["append run-7 e4", "run run-7", "end run-7"]);
        await expect(kept).resolves.toBe(true);
        // Also for a session this window no longer writes.
        const later = recorder.describe("run-7", results);
        await releaseAll();
        await expect(later).resolves.toBe(true);
    });

    test("results that were not kept are told and logged, and the attempts still count", async () => {
        const { api, releaseAll } = gatedApi();
        api.coachPracticeSessionRun.mockRejectedValueOnce("storage");
        const warn = vi.fn();
        const recorder = createPracticeSessionRecorder(api, warn);
        recorder.append(start("run-7"), attempt("e4"));
        const kept = recorder.describe("run-7", results);
        await releaseAll();
        await expect(kept).resolves.toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        await expect(recorder.settled("run-7")).resolves.toMatchObject({
            stored: 1,
            failed: false,
        });
    });

    test("a resumed training session keeps counting what was stored before its pause", async () => {
        const { api, releaseAll } = gatedApi();
        const recorder = createPracticeSessionRecorder(api, vi.fn());
        recorder.append(start("run-7"), attempt("e4"));
        recorder.end("run-7");
        await releaseAll();
        recorder.append(start("run-7"), attempt("d4"));
        await releaseAll();
        await expect(recorder.settled("run-7")).resolves.toMatchObject({ stored: 2 });
    });

    test("an end from elsewhere writes the owner's attempt in progress before the end", async () => {
        const { api, calls, releaseAll } = gatedApi();
        const recorder = createPracticeSessionRecorder(api, vi.fn());
        recorder.append(start("run"), attempt("e4"));
        const flush = vi.fn(() => recorder.append(start("run"), attempt("d4")));
        recorder.holdPending("run", flush);
        recorder.end("run");
        await releaseAll();
        expect(flush).toHaveBeenCalledTimes(1);
        expect(calls).toEqual(["append run e4", "append run d4", "end run"]);
    });

    test("an append answers the stored attempt's number, and null when nothing was stored", async () => {
        const api = {
            coachPracticeSessionAppend: vi
                .fn()
                .mockResolvedValueOnce({ stored: 1, cut: false, lastNumber: 3 })
                .mockResolvedValueOnce({ stored: 0, cut: true, lastNumber: null })
                .mockRejectedValueOnce(new CoachCommandError("storage")),
            coachPracticeSessionEnd: vi.fn().mockResolvedValue(true),
            coachPracticeSessionRun: vi.fn().mockResolvedValue(true),
        };
        const recorder = createPracticeSessionRecorder(api, vi.fn());
        await expect(
            Promise.all(
                ["e4", "d4", "c4"].map((move) => recorder.append(start("s1"), attempt(move))),
            ),
        ).resolves.toEqual([3, null, null]);
    });

    test("a released or replaced owner is not asked at the end", async () => {
        const { api, releaseAll } = gatedApi();
        const recorder = createPracticeSessionRecorder(api, vi.fn());
        recorder.append(start("s"), attempt("e4"));
        const released = vi.fn();
        recorder.holdPending("s", released)();
        const older = vi.fn();
        const releaseOlder = recorder.holdPending("s", older);
        const newer = vi.fn();
        recorder.holdPending("s", newer);
        // The older owner's release leaves the newer one in place.
        releaseOlder();
        recorder.end("s");
        await releaseAll();
        expect(released).not.toHaveBeenCalled();
        expect(older).not.toHaveBeenCalled();
        expect(newer).toHaveBeenCalledTimes(1);
    });

    test("writes of one session queued from two callers run in order and the end comes last", async () => {
        const { api, calls, releaseAll } = gatedApi();
        const recorder = createPracticeSessionRecorder(api, vi.fn());
        // A timed run: two segments in two tabs append to the run's session, then the run ends.
        recorder.append(start("run-1"), attempt("e4"));
        recorder.append(start("run-1"), attempt("Nf3"));
        recorder.end("run-1");
        recorder.append(start("other"), attempt("d4"));
        // Nothing of run-1 starts before the write queued before it has settled.
        await Promise.resolve();
        expect(
            api.coachPracticeSessionAppend.mock.calls.filter(([session]) => session.id === "run-1"),
        ).toHaveLength(1);
        expect(api.coachPracticeSessionEnd).not.toHaveBeenCalled();
        const outcome = recorder.settled("run-1");
        await releaseAll();
        expect(calls.filter((call) => call.includes("run-1"))).toEqual([
            "append run-1 e4",
            "append run-1 Nf3",
            "end run-1",
        ]);
        await expect(outcome).resolves.toEqual({ stored: 2, cut: false, failed: false });
    });

    test("a failed write is counted and logged once per session, and the end still runs", async () => {
        const warn = vi.fn();
        const api = {
            coachPracticeSessionAppend: vi.fn().mockRejectedValue(new CoachCommandError("storage")),
            coachPracticeSessionEnd: vi.fn().mockResolvedValue(true),
            coachPracticeSessionRun: vi.fn().mockResolvedValue(true),
        };
        const recorder = createPracticeSessionRecorder(api, warn);
        recorder.append(start("s1"), attempt("e4"));
        recorder.append(start("s1"), attempt("d4"));
        recorder.end("s1");
        await expect(recorder.settled("s1")).resolves.toEqual({
            stored: 0,
            cut: false,
            failed: true,
        });
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0][0]).toContain("s1 (practice): append failed (storage)");
        expect(api.coachPracticeSessionEnd).toHaveBeenCalledWith("s1");
    });

    test("a session cut at its bound is cut, not failed", async () => {
        const api = {
            coachPracticeSessionAppend: vi
                .fn()
                .mockResolvedValueOnce({ stored: 1, cut: false })
                .mockResolvedValueOnce({ stored: 0, cut: true }),
            coachPracticeSessionEnd: vi.fn().mockResolvedValue(true),
            coachPracticeSessionRun: vi.fn().mockResolvedValue(true),
        };
        const recorder = createPracticeSessionRecorder(api, vi.fn());
        recorder.append(start("s1"), attempt("e4"));
        recorder.append(start("s1"), attempt("d4"));
        await expect(recorder.settled("s1")).resolves.toEqual({
            stored: 1,
            cut: true,
            failed: false,
        });
    });

    test("after its end a session's outcome stays readable and an unknown one answers null", async () => {
        const api = {
            coachPracticeSessionAppend: vi.fn().mockResolvedValue({ stored: 1, cut: false }),
            coachPracticeSessionEnd: vi.fn().mockResolvedValue(true),
            coachPracticeSessionRun: vi.fn().mockResolvedValue(true),
        };
        const recorder = createPracticeSessionRecorder(api, vi.fn());
        recorder.append(start("s1"), attempt("e4"));
        recorder.end("s1");
        await recorder.settled("s1");
        // Asked again later, as a click on the summary does after the end.
        await expect(recorder.settled("s1")).resolves.toEqual({
            stored: 1,
            cut: false,
            failed: false,
        });
        await expect(recorder.settled("never-written")).resolves.toBeNull();
        // Ending a session this window never wrote sends nothing.
        recorder.end("never-written");
        expect(api.coachPracticeSessionEnd).toHaveBeenCalledTimes(1);
    });

    test(`only the newest ${KEPT_PRACTICE_SESSION_OUTCOMES} settled outcomes are kept`, async () => {
        const api = {
            coachPracticeSessionAppend: vi.fn().mockResolvedValue({ stored: 1, cut: false }),
            coachPracticeSessionEnd: vi.fn().mockResolvedValue(true),
            coachPracticeSessionRun: vi.fn().mockResolvedValue(true),
        };
        const recorder = createPracticeSessionRecorder(api, vi.fn());
        for (let index = 0; index <= KEPT_PRACTICE_SESSION_OUTCOMES; index += 1) {
            recorder.append(start(`s${index}`), attempt("e4"));
            recorder.end(`s${index}`);
            await recorder.settled(`s${index}`);
        }
        await expect(recorder.settled("s0")).resolves.toBeNull();
        await expect(recorder.settled("s1")).resolves.not.toBeNull();
    });

    test("a later attempt's subject renames the session", async () => {
        const { api, releaseAll } = gatedApi();
        const recorder = createPracticeSessionRecorder(api);
        void recorder.append({ ...start("s1"), subject: "Sidelines" }, attempt("e4"));
        await releaseAll();
        void recorder.append({ ...start("s1"), subject: "White / Sidelines" }, attempt("d4"));
        await releaseAll();
        expect(
            api.coachPracticeSessionAppend.mock.calls.map(([session]) => session.subject),
        ).toEqual(["Sidelines", "White / Sidelines"]);
    });

    test("a subject is sent as the store takes it: no control character, cut to its bound", async () => {
        const { api, releaseAll } = gatedApi();
        const recorder = createPracticeSessionRecorder(api);
        // A file name may hold a control character; a long one goes past the bound.
        void recorder.append(
            { ...start("s1"), subject: `Offline puzzles: a\tb${"é".repeat(200)}` },
            attempt("e4"),
        );
        await releaseAll();
        const sent = api.coachPracticeSessionAppend.mock.calls[0][0].subject;
        expect(sent.startsWith("Offline puzzles: a b")).toBe(true);
        expect(new TextEncoder().encode(sent).length).toBeLessThanOrEqual(
            MAX_RECORDED_SUBJECT_BYTES,
        );
        expect(storedSubject("Sicilian.pgn, chapter 1")).toBe("Sicilian.pgn, chapter 1");
        // Every control character becomes a space; other characters are kept as they are.
        expect(storedSubject("a\u0000b\nc\u007fd\u0085é")).toBe("a b c d é");
        // Cut between two characters at the bound: a two-byte character past it is left out.
        expect(storedSubject(`${"a".repeat(299)}é`)).toBe("a".repeat(299));
        expect(storedSubject(`${"a".repeat(298)}é`)).toBe(`${"a".repeat(298)}é`);
        expect(storedSubject("x".repeat(400))).toBe("x".repeat(MAX_RECORDED_SUBJECT_BYTES));
        // Nothing left to name it: the store's subject may not be blank.
        expect(storedSubject("\u0007 ")).toBe("Practice session");
    });
});

describe("endAndRefresh (#21)", () => {
    test("a stored end refreshes the Training page after the native end answered", async () => {
        const order: string[] = [];
        const ended = await endAndRefresh(
            async (id) => {
                order.push(`end ${id}`);
                return true;
            },
            () => order.push("refresh"),
            "s-1",
        );
        expect(ended).toBe(true);
        expect(order).toEqual(["end s-1", "refresh"]);
    });

    test("an end for a session the store does not hold refreshes nothing", async () => {
        const refresh = vi.fn();
        expect(await endAndRefresh(async () => false, refresh, "s-x")).toBe(false);
        expect(refresh).not.toHaveBeenCalled();
    });

    test("the window's recorder bumps the notebook revision after a recorded end only", async () => {
        const store = getDefaultStore();
        const before = store.get(coachNotebookRevisionAtom);
        native.coachPracticeSessionEnd.mockResolvedValueOnce(true);
        expect(await nativeRecorderApi.coachPracticeSessionEnd("s-1")).toBe(true);
        expect(native.coachPracticeSessionEnd).toHaveBeenLastCalledWith("s-1");
        expect(store.get(coachNotebookRevisionAtom)).toBe(before + 1);

        native.coachPracticeSessionEnd.mockResolvedValueOnce(false);
        await nativeRecorderApi.coachPracticeSessionEnd("s-2");
        native.coachPracticeSessionEnd.mockRejectedValueOnce(new CoachCommandError("storage"));
        await expect(nativeRecorderApi.coachPracticeSessionEnd("s-3")).rejects.toBeInstanceOf(
            CoachCommandError,
        );
        expect(store.get(coachNotebookRevisionAtom)).toBe(before + 1);
    });

    test("a failed end refreshes nothing and passes its error on", async () => {
        const refresh = vi.fn();
        await expect(
            endAndRefresh(
                async () => {
                    throw new CoachCommandError("storage");
                },
                refresh,
                "s-1",
            ),
        ).rejects.toBeInstanceOf(CoachCommandError);
        expect(refresh).not.toHaveBeenCalled();
    });
});
