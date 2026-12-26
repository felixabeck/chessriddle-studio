import type { TFunction } from "i18next";
import { expect, test } from "vitest";
import { automaticEntryLine } from "./trainingActivity";

const t = ((key: string, values?: object) =>
    values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

test("an entry of puzzles solved elsewhere says so instead of naming Studio's trainer", () => {
    const entry = { source: "chessriddle", exercises: 10 } as const;
    expect(automaticEntryLine(t, { ...entry, solvedElsewhere: true })).toContain(
        '"trainer":"Coach.Training.Activity.ChessriddleElsewhere"',
    );
    expect(automaticEntryLine(t, { ...entry, solvedElsewhere: false })).toContain(
        '"trainer":"Coach.Training.Activity.Chessriddle"',
    );
    expect(
        automaticEntryLine(t, { source: null, exercises: null, solvedElsewhere: false }),
    ).toBeNull();
});
