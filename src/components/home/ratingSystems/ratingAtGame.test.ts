import { describe, expect, test } from "vitest";
import { fideKindForGame } from "./fide";
import { gameMonth, ratingAtGameDate, ratingForGame } from "./ratingAtGame";

const history = [
    { month: "2024-01", rating: 1800 },
    { month: "2024-03", rating: 1820 },
    { month: "2025-07", rating: 1900 },
];

describe("fideKindForGame", () => {
    test.each([
        ["600", "blitz"],
        ["180+2", "blitz"],
        ["300+5", "blitz"],
        ["301+5", "rapid"],
        ["900+10", "rapid"],
        ["3599", "rapid"],
        ["3600", "standard"],
        ["1800+30", "standard"],
        ["40/5400+30:1800+30", "standard"],
    ])("%s is %s", (control, kind) => {
        expect(fideKindForGame(control)).toBe(kind);
    });

    test.each([undefined, "", "-", "?", "abc", "90 min"])(
        "a missing or unreadable control (%s) is standard",
        (control) => {
            expect(fideKindForGame(control)).toBe("standard");
        },
    );
});

describe("gameMonth", () => {
    test.each([
        ["2026.03.15", "2026-03"],
        ["2026.3.15", "2026-03"],
        ["2026.3.??", "2026-03"],
        ["2026.12.?", "2026-12"],
        [" 2026.11.01 ", "2026-11"],
    ])("%s → %s", (date, month) => {
        expect(gameMonth(date)).toBe(month);
    });

    test.each([
        undefined,
        null,
        "",
        "2026.??.??",
        "????.03.01",
        "2026.00.01",
        "2026.13.01",
        "2026.99.01",
        "2026",
    ])("%s has no known month", (date) => {
        expect(gameMonth(date)).toBeNull();
    });
});

describe("ratingAtGameDate", () => {
    test("takes the list of the game's month", () => {
        expect(ratingAtGameDate(history, "2024.03.20")).toEqual({ rating: 1820, month: "2024-03" });
    });

    test("takes the latest earlier list in a gap and after the last list", () => {
        expect(ratingAtGameDate(history, "2024.02.10")).toEqual({ rating: 1800, month: "2024-01" });
        expect(ratingAtGameDate(history, "2026.05.01")).toEqual({ rating: 1900, month: "2025-07" });
    });

    test("has none before the first list or without a month", () => {
        expect(ratingAtGameDate(history, "2023.12.31")).toBeNull();
        expect(ratingAtGameDate(history, "2024.??.??")).toBeNull();
        expect(ratingAtGameDate([], "2024.03.01")).toBeNull();
    });
});

describe("ratingForGame", () => {
    const system = { kindForGame: fideKindForGame };
    const full = { standard: history, rapid: [{ month: "2024-01", rating: 1700 }], blitz: [] };

    test("uses the kind of the game's time control", () => {
        expect(ratingForGame(system, full, { date: "2024.05.01", timeControl: "900+10" })).toEqual({
            rating: 1700,
            month: "2024-01",
        });
        expect(ratingForGame(system, full, { date: "2024.05.01", timeControl: null })).toEqual({
            rating: 1820,
            month: "2024-03",
        });
    });

    test("never falls back to another kind", () => {
        expect(
            ratingForGame(system, full, { date: "2024.05.01", timeControl: "180+2" }),
        ).toBeNull();
    });
});
