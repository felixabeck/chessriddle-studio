import { describe, expect, test } from "vitest";
import { fideKindsForGame } from "./fide";
import { gameMonth, ratingAtGameDate, ratingForGame } from "./ratingAtGame";

const history = [
    { month: "2024-01", rating: 1800 },
    { month: "2024-03", rating: 1820 },
    { month: "2025-07", rating: 1900 },
];

describe("fideKindsForGame by time control", () => {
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
        // Minutes, as databases write them.
        ["3+2", "blitz"],
        ["5+3", "blitz"],
        ["10+5", "rapid"],
        ["15+10", "rapid"],
        ["45+15", "standard"],
        ["60+30", "standard"],
        ["90+30", "standard"],
        ["90 + 30", "standard"],
        // Seconds all the same: bullet, which FIDE does not rate apart from blitz.
        ["30+0", "blitz"],
        ["60+1", "blitz"],
        ["120+1", "blitz"],
        ["0+5", "blitz"],
        ["3 mins +2 secs increment", "blitz"],
        ["3' + 2''/mv from move 1", "blitz"],
        ["15 minutes plus 10 second increment per move.", "rapid"],
        ["25m+10s", "rapid"],
        ["90min+30sec/move", "standard"],
        ["40 moves in 90 minutes", "standard"],
        ["Standard: 60 minutes with 30 seconds increment from move 1", "standard"],
        ["Blitz", "blitz"],
        ["Rapid", "rapid"],
        ["Classical", "standard"],
        ["Bullet", "blitz"],
        ["Armageddon", "blitz"],
    ])("%s is %s", (control, kind) => {
        expect(fideKindsForGame(control, [])).toEqual([kind]);
    });

    test.each([undefined, "", "-", "?", "abc", "G/90; +30"])(
        "a missing or unreadable control (%s) is standard",
        (control) => {
            expect(fideKindsForGame(control, [])).toEqual(["standard"]);
        },
    );
});

describe("fideKindsForGame", () => {
    test("the time control decides before the event's name", () => {
        expect(fideKindsForGame("5400+30", ["blitz"])).toEqual(["standard"]);
        expect(fideKindsForGame("Rapid", ["rapid", "blitz"])).toEqual(["rapid"]);
    });

    test("without one the event's speeds decide, each once", () => {
        expect(fideKindsForGame("", ["blitz"])).toEqual(["blitz"]);
        expect(fideKindsForGame("?", ["bullet", "blitz", "rapid"])).toEqual(["blitz", "rapid"]);
        expect(fideKindsForGame(undefined, ["classical"])).toEqual(["standard"]);
    });

    test("without either a game is standard", () => {
        expect(fideKindsForGame("", [])).toEqual(["standard"]);
    });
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
    const system = { kindsForGame: fideKindsForGame };
    const full = { standard: history, rapid: [{ month: "2024-01", rating: 1700 }], blitz: [] };

    test("uses the kind of the game's time control", () => {
        expect(
            ratingForGame(system, full, {
                date: "2024.05.01",
                timeControl: "900+10",
                eventClasses: [],
            }),
        ).toEqual({
            rating: 1700,
            month: "2024-01",
        });
        expect(
            ratingForGame(system, full, {
                date: "2024.05.01",
                timeControl: null,
                eventClasses: [],
            }),
        ).toEqual({
            rating: 1820,
            month: "2024-03",
        });
    });

    test("without a time control the event's name tells the kind, before standard", () => {
        const game = { date: "2024.05.01", timeControl: null };
        expect(ratingForGame(system, full, { ...game, eventClasses: ["rapid"] })?.rating).toBe(
            1700,
        );
        expect(ratingForGame(system, full, { ...game, eventClasses: ["blitz"] })).toBeNull();
        expect(
            ratingForGame(system, full, {
                ...game,
                timeControl: "5400+30",
                eventClasses: ["blitz"],
            })?.rating,
        ).toBe(1820);
    });

    test("a game that may be of two kinds gets none, two speeds of one kind do not count", () => {
        const rated = { ...full, blitz: [{ month: "2024-01", rating: 1600 }] };
        const game = { date: "2024.05.01", timeControl: null };
        expect(
            ratingForGame(system, rated, { ...game, eventClasses: ["blitz", "rapid"] }),
        ).toBeNull();
        expect(
            ratingForGame(system, rated, { ...game, eventClasses: ["bullet", "blitz"] })?.rating,
        ).toBe(1600);
    });

    test("never falls back to another kind", () => {
        expect(
            ratingForGame(system, full, {
                date: "2024.05.01",
                timeControl: "180+2",
                eventClasses: [],
            }),
        ).toBeNull();
    });
});
