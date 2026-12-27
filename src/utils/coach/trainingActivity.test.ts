import type { TFunction } from "i18next";
import { expect, test } from "vitest";
import { automaticEntryLine } from "./trainingActivity";

const t = ((key: string, values?: object) =>
    values ? `${key} ${JSON.stringify(values)}` : key) as unknown as TFunction;

test("an entry of puzzles solved elsewhere says so instead of naming Studio's trainer", () => {
    const entry = { source: "chessriddle", exercises: 10 } as const;
    expect(automaticEntryLine(t, { ...entry, solvedElsewhere: true, subject: null })).toContain(
        '"trainer":"Coach.Training.Activity.ChessriddleElsewhere"',
    );
    expect(automaticEntryLine(t, { ...entry, solvedElsewhere: false, subject: null })).toContain(
        '"trainer":"Coach.Training.Activity.Chessriddle"',
    );
    expect(
        automaticEntryLine(t, {
            source: null,
            exercises: null,
            solvedElsewhere: false,
            subject: null,
        }),
    ).toBeNull();
});

test("an entry of several games names neither a game nor zero exercises", () => {
    const entry = { source: "gameAnalysis", solvedElsewhere: false, exercises: null } as const;
    const trainer = '"trainer":"Coach.Training.Activity.GameAnalysis"';
    expect(automaticEntryLine(t, { ...entry, subject: null })).toBe(
        `Coach.Training.Session.AutomaticPlain {${trainer}}`,
    );
    expect(automaticEntryLine(t, { ...entry, subject: "Ann – Ben" })).toBe(
        `Coach.Training.Session.AutomaticGame {${trainer},"subject":"Ann – Ben"}`,
    );
});
