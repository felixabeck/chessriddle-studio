import { describe, expect, test } from "vitest";
import type { RunExercise, RunResult, RunSection } from "@/bindings";
import { trainingRun } from "@/tests/trainingRunFixtures";
import {
    advanceRun,
    currentExercise,
    phaseTallies,
    resumeRun,
    runSeconds,
    runTransition,
} from "./trainingRun";

const MINUTE = 60_000;
const exercise = (difficulty: number): RunExercise => ({
    source: "tactics",
    mode: "tactic",
    difficulty,
    motif: null,
    maxSolution: null,
    positionalPercentage: null,
    preMoves: null,
    pieces: null,
    openingMoves: null,
});
const fixed = (phase: RunSection["phase"], count: number): RunSection => ({
    phase,
    content: {
        kind: "fixed",
        exercises: Array.from({ length: count }, (_, index) => exercise(index)),
    },
});
const timer = (phase: RunSection["phase"], share: number, steps = 1): RunSection => ({
    phase,
    content: {
        kind: "timer",
        share,
        exercises: Array.from({ length: steps }, (_, index) => exercise(index * 10)),
    },
});
const at = (section: number, number = 0, results = 0) => ({ section, exercise: number, results });
const result = (patch: Partial<RunResult>): RunResult => ({
    sectionIndex: 0,
    phase: null,
    correct: true,
    skipped: false,
    seconds: 60,
    ...patch,
});

describe("the exercise at a position", () => {
    const run = trainingRun({ sections: [fixed("warmup", 2), timer("main", 100, 3)] });
    test("a fixed section has each of its exercises once", () => {
        expect(currentExercise(run, at(0, 1))?.difficulty).toBe(1);
        expect(currentExercise(run, at(0, 2))).toBeNull();
    });
    test("the last exercise of a timer section repeats", () => {
        expect([0, 2, 9].map((n) => currentExercise(run, at(1, n))?.difficulty)).toEqual([
            0, 20, 20,
        ]);
    });
});

test("a resumed run counts the timer section's exercises itself and leaves the pause out", () => {
    const run = trainingRun({
        sections: [fixed("warmup", 1), timer("main", 100)],
        sectionIndex: 1,
        exerciseIndex: 0,
        results: [
            result({ seconds: 30 }),
            result({ sectionIndex: 1, seconds: 10 }),
            result({ sectionIndex: 1, seconds: 5 }),
        ],
    });
    expect(resumeRun(run, 100_000)).toEqual({
        pointer: { section: 1, exercise: 2, results: 3 },
        clock: { startedAt: 55_000, sectionStartedAt: 85_000 },
    });
});

test("inside a timer section the own count goes on; elsewhere the server's position counts", () => {
    const run = trainingRun({ sections: [timer("main", 100), fixed("cooldown", 2)] });
    const stored = { sectionIndex: 0, exerciseIndex: 0, results: 5, completed: false };
    expect(advanceRun(run, at(0, 4, 4), stored)).toEqual(at(0, 5, 5));
    expect(advanceRun(run, at(0, 4, 4), { ...stored, sectionIndex: 1 })).toEqual(at(1, 0, 5));
    expect(
        advanceRun(run, at(1, 0, 5), {
            ...stored,
            sectionIndex: 1,
            exerciseIndex: 1,
            results: 6,
        }),
    ).toEqual(at(1, 1, 6));
});

describe("what a result ends", () => {
    const budgeted = trainingRun({
        sections: [fixed("warmup", 3), timer("main", 50), timer("main", 50), fixed("cooldown", 2)],
        totalMinutes: 30,
        warmupMinutes: 6,
        cooldownMinutes: 4,
    });
    const ended = (
        run: typeof budgeted,
        pointer: ReturnType<typeof at>,
        minutes: number,
        sectionMinutes = 0,
    ) =>
        runTransition(
            run,
            pointer,
            { startedAt: 0, sectionStartedAt: sectionMinutes * MINUTE },
            minutes * MINUTE,
        );
    const nothing = { sectionComplete: false, jump: null };

    test("the warm-up ends by its budget", () => {
        expect(ended(budgeted, at(0), 5.9)).toEqual(nothing);
        expect(ended(budgeted, at(0), 6)).toEqual({ sectionComplete: true, jump: "main" });
    });
    test("without budgets every warm-up exercise is played", () => {
        expect(ended({ ...budgeted, warmupMinutes: null }, at(0), 20)).toEqual(nothing);
    });
    test("a timer section ends with its share of the time left for all of them", () => {
        // 26 minutes before the cool-down, 6 of them gone: 10 for each half.
        expect(ended(budgeted, at(1, 3), 15.9, 6)).toEqual(nothing);
        expect(ended(budgeted, at(1, 3), 16, 6)).toEqual({ sectionComplete: true, jump: null });
        // The last one takes all that is left.
        expect(ended(budgeted, at(2, 1), 25.9, 18)).toEqual(nothing);
    });
    test("the main part gives way to the cool-down in time", () => {
        expect(ended(budgeted, at(1), 26, 20)).toEqual({ sectionComplete: true, jump: "cooldown" });
        expect(ended({ ...budgeted, warmupMinutes: null }, at(1), 26, 20).jump).toBe("cooldown");
    });
    test("a run with budgets ends with its time, one without plays its cool-down", () => {
        expect(ended(budgeted, at(3), 29.9)).toEqual(nothing);
        expect(ended(budgeted, at(3), 30).jump).toBe("end");
        expect(ended(budgeted, at(1), 31, 30).jump).toBe("end");
        expect(ended({ ...budgeted, warmupMinutes: null }, at(3), 40)).toEqual(nothing);
    });
});

test("accuracy per phase leaves skipped exercises and coordinates rounds out", () => {
    const run = trainingRun({
        sections: [fixed("warmup", 2), timer("main", 100)],
        results: [
            result({}),
            result({ correct: false }),
            result({ correct: null, skipped: true }),
            result({ sectionIndex: 1, correct: null }),
            // The server names the phase itself for a result without a section.
            result({ sectionIndex: null, phase: "warmup", correct: false }),
        ],
    });
    expect(phaseTallies(run)).toEqual([
        { phase: "warmup", correct: 1, total: 3, skipped: 1 },
        { phase: "main", correct: 0, total: 0, skipped: 0 },
    ]);
    expect(runSeconds(run)).toBe(300);
});
