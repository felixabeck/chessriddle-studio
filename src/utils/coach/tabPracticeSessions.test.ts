import { describe, expect, test, vi } from "vitest";
import type { PracticeAttemptInput, PracticeSessionStart } from "@/bindings";
import { createTabPracticeSessions, ownMovesSan } from "./tabPracticeSessions";
import { MAX_RECORDED_MOVES, MAX_RECORDED_MS } from "./practiceSessionRecorder";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const attempt = (patch: Partial<PracticeAttemptInput> = {}): PracticeAttemptInput => ({
    exercise: "e",
    fen: START,
    result: "right",
    moves: [],
    retries: 0,
    hint: false,
    solutionShown: false,
    responseMs: 10,
    at: 1,
    ...patch,
});

describe("a tab's practice session", () => {
    test("one session per tab and subject; closing the tab ends it", () => {
        const recorder = {
            append: vi.fn(
                async (_start: PracticeSessionStart, _attempt: PracticeAttemptInput) => 1,
            ),
            end: vi.fn(),
        };
        let next = 0;
        const sessions = createTabPracticeSessions("endgames", recorder, () => `s${++next}`);
        sessions.append("t1", "A", attempt());
        sessions.append("t1", "A", attempt());
        sessions.append("t2", "A", attempt());
        expect(recorder.append.mock.calls.map(([start]) => start)).toEqual([
            { id: "s1", surface: "endgames", subject: "A" },
            { id: "s1", surface: "endgames", subject: "A" },
            { id: "s2", surface: "endgames", subject: "A" },
        ]);
        // Another subject in the same tab ends its session and starts the next.
        sessions.append("t1", "B", attempt());
        expect(recorder.end).toHaveBeenCalledWith("s1");
        expect(recorder.append.mock.calls[3][0]).toEqual({
            id: "s3",
            surface: "endgames",
            subject: "B",
        });
        sessions.end("t1");
        sessions.end("t1");
        expect(recorder.end.mock.calls).toEqual([["s1"], ["s3"]]);
    });

    test("another day's training starts a session of its own; an evening past midnight does not", () => {
        const recorder = {
            append: vi.fn(
                async (_start: PracticeSessionStart, _attempt: PracticeAttemptInput) => 1,
            ),
            end: vi.fn(),
        };
        let next = 0;
        const sessions = createTabPracticeSessions("endgames", recorder, () => `s${++next}`);
        const at = (day: number, hour: number, minute: number) =>
            attempt({ at: new Date(2026, 11, day, hour, minute).getTime() });
        // A long pause within one day, then an evening that passes midnight.
        sessions.append("t", "A", at(8, 9, 0));
        sessions.append("t", "A", at(8, 23, 58));
        sessions.append("t", "A", at(9, 0, 3));
        expect(recorder.append.mock.calls.map(([start]) => start.id)).toEqual(["s1", "s1", "s1"]);
        expect(recorder.end).not.toHaveBeenCalled();
        // The next evening in the same tab.
        sessions.append("t", "A", at(10, 20, 0));
        expect(recorder.append.mock.calls[3][0].id).toBe("s2");
        expect(recorder.end.mock.calls).toEqual([["s1"]]);
        sessions.end("t");
        expect(recorder.end.mock.calls).toEqual([["s1"], ["s2"]]);
    });

    test("an attempt is cut to the bounds the store takes", () => {
        const recorder = {
            append: vi.fn(
                async (_start: PracticeSessionStart, _attempt: PracticeAttemptInput) => 1,
            ),
            end: vi.fn(),
        };
        const sessions = createTabPracticeSessions("offlinePuzzles", recorder, () => "s");
        sessions.append(
            "t",
            "A",
            attempt({ moves: Array.from({ length: 30 }, () => "Kd2"), responseMs: 1e12 }),
        );
        sessions.append("t", "A", attempt({ responseMs: -5.4 }));
        expect(recorder.append.mock.calls[0][1]).toMatchObject({
            moves: Array.from({ length: MAX_RECORDED_MOVES }, () => "Kd2"),
            responseMs: MAX_RECORDED_MS,
        });
        expect(recorder.append.mock.calls[1][1]).toMatchObject({ responseMs: 0 });
    });
});

describe("ownMovesSan", () => {
    test("keeps the moves of the side to move, and stops at an illegal move", () => {
        expect(ownMovesSan(START, ["e2e4", "e7e5", "g1f3", "b8c6"])).toEqual(["e4", "Nf3"]);
        expect(ownMovesSan(START, ["e2e4", "e7e5", "e1e3", "b8c6"])).toEqual(["e4"]);
        expect(ownMovesSan("not a fen", ["e2e4"])).toEqual([]);
    });
});
