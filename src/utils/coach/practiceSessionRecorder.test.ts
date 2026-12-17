import { describe, expect, test, vi } from "vitest";
import type { PracticeAttemptInput, PracticeSessionStart } from "@/bindings";
import { CoachCommandError } from "@/platform/coach";
import {
    createPracticeSessionRecorder,
    KEPT_PRACTICE_SESSION_OUTCOMES,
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
});
