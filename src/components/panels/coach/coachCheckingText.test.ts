import type { TFunction } from "i18next";
import { describe, expect, test, vi } from "vitest";
import enUS from "@/translation/en-US.json";

vi.mock("@/platform/native", () => ({
    platform: vi.fn(() => "linux"),
    warn: vi.fn(() => Promise.resolve()),
    error: vi.fn(() => Promise.resolve()),
}));
vi.mock("@/platform/tauri", () => ({ tauri: {} }));

const { coachCheckingText, MAX_SHOWN_CHECKED_PLIES } = await import("./CoachTranscript");

const translations = enUS.translation;
// The English catalogue with its {{placeholders}} filled, as i18next renders it.
const t = ((key: keyof typeof translations, values?: Record<string, string>) =>
    translations[key].replace(
        /\{\{(\w+)\}\}/g,
        (_, name: string) => values?.[name] ?? "",
    )) as unknown as TFunction;
// The reader's piece notation: figurines for pieces.
const formatSan = (san: string) => san.replace("N", "♘").replace("B", "♗");

describe("the activity line of a check (step 11b, T3)", () => {
    test("numbers a line from a move of the game for White and Black to move", () => {
        expect(
            coachCheckingText(t, formatSan, {
                source: "engine",
                line: ["b4", "Bh6", "Nd8+"],
                startHalfMoves: 42,
            }),
        ).toBe("The engine is checking 22.b4 ♗h6 23.♘d8+");
        expect(
            coachCheckingText(t, formatSan, {
                source: "database",
                line: ["Bh6", "Nd8+"],
                startHalfMoves: 43,
            }),
        ).toBe("Looking up 22...♗h6 23.♘d8+ in the reference database");
    });

    test("names the position before the game's move for the engine and the database", () => {
        const before = { line: [], startHalfMoves: 42, beforeMove: "b4" };
        expect(coachCheckingText(t, formatSan, { source: "engine", ...before })).toBe(
            "The engine is checking the position before 22.b4",
        );
        expect(coachCheckingText(t, formatSan, { source: "database", ...before })).toBe(
            "Looking up the position before 22.b4 in the reference database",
        );
        expect(
            coachCheckingText(t, formatSan, {
                source: "engine",
                line: [],
                startHalfMoves: 43,
                beforeMove: "Nf6",
            }),
        ).toBe("The engine is checking the position before 22...♘f6");
        // After the game's last move there is no move to name: today's position text.
        for (const source of ["engine", "database"] as const) {
            expect(coachCheckingText(t, formatSan, { source, line: [], startHalfMoves: 82 })).toBe(
                source === "engine"
                    ? "The engine is checking the position"
                    : "Looking up the position in the reference database",
            );
        }
    });

    test("shows at most eight half-moves of any line, also the board Coach's own", () => {
        const line = ["e4", "c5", "d4", "cxd4", "c3", "Nf6", "e5", "Nd5", "cxd4", "d6"];
        expect(MAX_SHOWN_CHECKED_PLIES).toBe(8);
        expect(coachCheckingText(t, formatSan, { source: "engine", line })).toBe(
            "The engine is checking e4 c5 d4 cxd4 c3 ♘f6 e5 ♘d5 …",
        );
        expect(coachCheckingText(t, formatSan, { source: "engine", line, startHalfMoves: 0 })).toBe(
            "The engine is checking 1.e4 c5 2.d4 cxd4 3.c3 ♘f6 4.e5 ♘d5 …",
        );
        // Exactly eight: no mark.
        expect(
            coachCheckingText(t, formatSan, { source: "database", line: line.slice(0, 8) }),
        ).toBe("Looking up e4 c5 d4 cxd4 c3 ♘f6 e5 ♘d5 in the reference database");
    });

    test("a short line without a move of the game reads as before", () => {
        expect(coachCheckingText(t, formatSan, { source: "engine", line: ["Nf3", "Nc6"] })).toBe(
            "The engine is checking ♘f3 ♘c6",
        );
        expect(coachCheckingText(t, formatSan, { source: "engine", line: [] })).toBe(
            "The engine is checking the position",
        );
        expect(coachCheckingText(t, formatSan, { source: "database", line: [] })).toBe(
            "Looking up the position in the reference database",
        );
    });
});
