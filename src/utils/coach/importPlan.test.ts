import { expect, test } from "vitest";
import type { PersonalPlanProposal } from "@/bindings";
import { utf8ByteLength } from "./notebook";
import { mergeImportPlans } from "./importPlan";
import {
    TRAINING_MAX_AREAS,
    TRAINING_MAX_PLAN_GOAL_BYTES,
    TRAINING_MAX_PLAN_NOTE_BYTES,
    TRAINING_MAX_REVIEW_QUESTION_CHARS,
    TRAINING_MAX_REVIEW_QUESTIONS,
} from "./training";

function plan(fields: Partial<PersonalPlanProposal>): PersonalPlanProposal {
    return {
        goal: "",
        note: "",
        areas: [],
        weeklyQuestions: [],
        monthlyQuestions: [],
        ...fields,
    };
}

test("no plans merge into no plan", () => {
    expect(mergeImportPlans([])).toBeNull();
});

test("goals and notes are joined in order, areas united by name with the first target given", () => {
    const merged = mergeImportPlans([
        plan({
            goal: "Reach 1800",
            areas: [
                { name: "Tactics", weeklyTargetMinutes: null },
                { name: "Endgames", weeklyTargetMinutes: 60 },
            ],
            weeklyQuestions: ["Did I solve puzzles?"],
        }),
        plan({
            goal: "Play a tournament",
            note: "Saturdays only",
            areas: [
                { name: "tactics", weeklyTargetMinutes: 90 },
                { name: "ENDGAMES", weeklyTargetMinutes: 30 },
                { name: "Openings", weeklyTargetMinutes: null },
            ],
            weeklyQuestions: ["did i solve puzzles?", "Did I review a game?"],
            monthlyQuestions: ["What did I learn?"],
        }),
    ]);
    expect(merged?.shortened).toBe(false);
    expect(merged?.proposal).toEqual({
        goal: "Reach 1800\n\nPlay a tournament",
        note: "Saturdays only",
        areas: [
            { name: "Tactics", weeklyTargetMinutes: 90 },
            { name: "Endgames", weeklyTargetMinutes: 60 },
            { name: "Openings", weeklyTargetMinutes: null },
        ],
        weeklyQuestions: ["Did I solve puzzles?", "Did I review a game?"],
        monthlyQuestions: ["What did I learn?"],
    });
});

test("every merged field is cut at the bounds of the plan", () => {
    const many = Array.from({ length: 10 }, (_, i) =>
        plan({
            goal: "ü".repeat(400),
            note: "n".repeat(1_000),
            areas: [
                { name: `Area ${i}`, weeklyTargetMinutes: i },
                { name: `Other ${i}`, weeklyTargetMinutes: null },
            ],
            weeklyQuestions: [`Question ${i}?`],
            monthlyQuestions: ["q".repeat(TRAINING_MAX_REVIEW_QUESTION_CHARS + 10)],
        }),
    );
    const { proposal: merged, shortened } = mergeImportPlans(many)!;
    // Merging cut the goals, the notes and a question: the review says the plan was shortened.
    expect(shortened).toBe(true);
    expect(utf8ByteLength(merged.goal)).toBeLessThanOrEqual(TRAINING_MAX_PLAN_GOAL_BYTES);
    expect(utf8ByteLength(merged.note)).toBeLessThanOrEqual(TRAINING_MAX_PLAN_NOTE_BYTES);
    expect(merged.areas).toHaveLength(TRAINING_MAX_AREAS);
    expect(merged.weeklyQuestions).toHaveLength(TRAINING_MAX_REVIEW_QUESTIONS);
    expect(merged.monthlyQuestions).toEqual(["q".repeat(TRAINING_MAX_REVIEW_QUESTION_CHARS)]);
});
