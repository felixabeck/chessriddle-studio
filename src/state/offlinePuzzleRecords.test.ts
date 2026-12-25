import { describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ warnSafely: vi.fn() }));

vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    warnSafely: mocks.warnSafely,
}));

const { offlinePuzzleAttempt, offlinePuzzleSubject } = await import("./offlinePuzzleRecords");
import type { Puzzle } from "./puzzleSession";

const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

const puzzle: Puzzle = {
    id: 42,
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    // 1. e4 sets the puzzle up; Black answers 1... e5 and, after 2. Nf3, 2... Nc6.
    moves: ["e2e4", "e7e5", "g1f3", "b8c6"],
    rating: 1512.4,
    rating_deviation: 80,
    popularity: 90,
    nb_plays: 100,
    completion: "incomplete",
};

describe("an offline puzzle's stored attempt", () => {
    test("solved: from the position after the set-up move, the moves played, right", () => {
        expect(
            offlinePuzzleAttempt(puzzle, { kind: "solved" }, ["e7e5", "g1f3", "b8c6"], 9000, 5),
        ).toEqual({
            exercise: "puzzle 42, rating 1512",
            fen: AFTER_E4,
            result: "right",
            expected: "e5",
            moves: ["e5", "Nc6"],
            retries: 0,
            hint: false,
            solutionShown: false,
            responseMs: 9000,
            at: 5,
        });
    });

    test("solved with another mate than the stored one: the mate played is stored", () => {
        const mate: Puzzle = {
            ...puzzle,
            fen: "6k1/p4ppp/8/8/8/8/5PPP/3QR1K1 b - - 0 1",
            moves: ["a7a6", "e1e8"],
        };
        expect(offlinePuzzleAttempt(mate, { kind: "solved" }, ["d1d8"], 900, 5)).toMatchObject({
            result: "right",
            expected: "Re8#",
            moves: ["Qd8#"],
        });
    });

    test("a wrong move after the first one: the moves played and the wrong one, wrong", () => {
        expect(
            offlinePuzzleAttempt(
                puzzle,
                { kind: "wrongMove" },
                ["e7e5", "g1f3", "d7d6"],
                undefined,
                5,
            ),
        ).toMatchObject({ result: "wrong", expected: "Nc6", moves: ["e5", "d6"], responseMs: 0 });
    });

    test("a wrong first move: the first move of the solution is expected", () => {
        expect(offlinePuzzleAttempt(puzzle, { kind: "wrongMove" }, ["d7d6"], 100, 5)).toMatchObject(
            { result: "wrong", expected: "e5", moves: ["d6"] },
        );
    });

    test("a hint or the solution: the moves played before it, wrong, and which help", () => {
        expect(offlinePuzzleAttempt(puzzle, { kind: "hint" }, [], 100, 5)).toMatchObject({
            result: "wrong",
            expected: "e5",
            moves: [],
            hint: true,
            solutionShown: false,
        });
        expect(offlinePuzzleAttempt(puzzle, { kind: "solution" }, ["e7e5"], 100, 5)).toMatchObject({
            result: "wrong",
            expected: "Nc6",
            moves: ["e5"],
            hint: false,
            solutionShown: true,
        });
        // The hint asked for once the opponent's reply is on the board.
        expect(
            offlinePuzzleAttempt(puzzle, { kind: "hint" }, ["e7e5", "g1f3"], 100, 5),
        ).toMatchObject({ expected: "Nc6", moves: ["e5"], hint: true });
    });

    test("a puzzle whose set-up move cannot be played is not stored, and that is logged", () => {
        mocks.warnSafely.mockClear();
        expect(
            offlinePuzzleAttempt(
                { ...puzzle, moves: ["e2e5", "e7e5"] },
                { kind: "solved" },
                [],
                1,
                5,
            ),
        ).toBeNull();
        expect(
            offlinePuzzleAttempt({ ...puzzle, moves: [] }, { kind: "hint" }, [], 1, 5),
        ).toBeNull();
        expect(mocks.warnSafely).toHaveBeenCalledTimes(2);
    });

    test("the subject names the database when it is known", () => {
        expect(offlinePuzzleSubject("Lichess puzzles")).toBe("Offline puzzles: Lichess puzzles");
        expect(offlinePuzzleSubject(undefined)).toBe("Offline puzzles");
    });
});
