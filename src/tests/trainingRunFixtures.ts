import type { RunExercise, RunPlan, TrainingRun } from "@/bindings";

export const tacticExercise: RunExercise = {
    source: "tactics",
    mode: "tactic",
    difficulty: -250,
    motif: "fork",
    maxSolution: 3,
    positionalPercentage: null,
    preMoves: null,
    pieces: null,
    openingMoves: null,
};

/** A short session: one warm-up puzzle, a coordinates round, one puzzle to cool down. */
export function trainingRun(patch: Partial<TrainingRun> = {}): TrainingRun {
    return {
        id: 7,
        status: "inProgress",
        origin: {
            kind: "quickstart",
            choice: { minutes: 30, focus: "tactics", difficulty: "easy", motif: null },
        },
        sections: [
            { phase: "warmup", content: { kind: "fixed", exercises: [tacticExercise] } },
            {
                phase: "main",
                content: {
                    kind: "coordinates",
                    mode: "findSquare",
                    seconds: 60,
                    showCoordinates: false,
                    showPieces: true,
                },
            },
            { phase: "cooldown", content: { kind: "fixed", exercises: [tacticExercise] } },
        ],
        totalMinutes: 30,
        warmupMinutes: 6,
        cooldownMinutes: 4,
        sectionIndex: 0,
        exerciseIndex: 0,
        results: [],
        ratingsBefore: { tactic: 1500, positional: 1400, visualization: null, evaluation: null },
        ratingsAfter: null,
        hasFeedback: false,
        ...patch,
    };
}

export const trainingPlan: RunPlan = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Endgame focus",
    minimumMinutes: 32,
    isComplete: true,
    lastUsedAt: null,
    accuracy: 82,
};
