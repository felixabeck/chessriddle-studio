import { expect, test } from "vitest";
import {
    evaluationWord,
    formatEvaluation,
    parseEvaluation,
    snapEvaluation,
} from "./trainingEvaluation";

test("an answer is a tenth on the scale", () => {
    expect(snapEvaluation(0.1 + 0.2)).toBe(0.3);
    expect(snapEvaluation(-7)).toBe(-5);
    expect(Object.is(snapEvaluation(-0.04), 0)).toBe(true);
});

test("a typed answer takes a comma or a point, and an unfinished one none yet", () => {
    expect(parseEvaluation("1,5")).toBe(1.5);
    expect(parseEvaluation("-0.75")).toBe(-0.7);
    expect(parseEvaluation("+9")).toBe(5);
    expect(parseEvaluation("-")).toBeNull();
    expect(parseEvaluation("")).toBeNull();
});

test("a rounded zero has no sign", () => {
    expect([1.2, -0.3, 0, -0.04, 7.31].map(formatEvaluation)).toEqual([
        "+1.2",
        "-0.3",
        "0.0",
        "0.0",
        "+7.3",
    ]);
});

test("the words change at the website's bounds, on both sides alike", () => {
    for (const [value, word] of [
        [0.29, "equal"],
        [0.3, "slightlyBetter"],
        [1, "better"],
        [2.5, "clearlyBetter"],
        [4, "decisive"],
    ] as const) {
        expect(evaluationWord(value)).toBe(word);
        expect(evaluationWord(-value)).toBe(word);
    }
});
