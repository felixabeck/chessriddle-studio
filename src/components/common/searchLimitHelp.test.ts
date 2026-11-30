import type { TFunction } from "i18next";
import { expect, test } from "vitest";
import type { GoMode } from "@/bindings";
import { supportedLocales } from "@/i18n";
import { catalogueI18n } from "@/tests/catalogues";
import {
    displayedGoKind,
    reportSearchedPositions,
    type SearchLimitContext,
    searchLimitHelp,
} from "./searchLimitHelp";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

// Keys with their interpolation values, so a test sees which sentence and which numbers it got.
const t = ((key: string, options?: Record<string, unknown>) =>
    options ? `${key}(${Object.values(options).join(",")})` : key) as unknown as TFunction;

test("a missing limit is shown as Time in a game and as Infinite elsewhere", () => {
    expect(displayedGoKind(null, true)).toBe("Time");
    expect(displayedGoKind(null)).toBe("Infinite");
    expect(displayedGoKind({ t: "Nodes", c: 5 }, true)).toBe("Nodes");
});

test.each<[SearchLimitContext, GoMode | null, boolean, string | null]>([
    ["report", { t: "Depth", c: 20 }, true, "GoMode.Help.Report.Depth"],
    ["report", { t: "Nodes", c: 1_000_000 }, true, "GoMode.Help.Report.Nodes"],
    ["report", { t: "Infinite" }, true, null],
    ["opponent", { t: "Time", c: 8000 }, true, "GoMode.Help.Opponent.Time"],
    ["opponent", { t: "Depth", c: 24 }, true, "GoMode.Help.Opponent.Depth"],
    ["opponent", { t: "Nodes", c: 5 }, true, "GoMode.Help.Opponent.Nodes"],
    ["opponent", { t: "Infinite" }, true, null],
    ["opponent", null, true, "GoMode.Help.Opponent.Time"],
    ["analysis", { t: "Time", c: 8000 }, false, "GoMode.Help.Analysis.Time"],
    ["analysis", { t: "Depth", c: 20 }, false, "GoMode.Help.Analysis.Depth"],
    ["analysis", { t: "Nodes", c: 5 }, false, "GoMode.Help.Analysis.Nodes"],
    ["analysis", { t: "Infinite" }, false, "GoMode.Help.Analysis.Infinite"],
    ["analysis", null, false, "GoMode.Help.Analysis.Infinite"],
    ["engineDefault", null, false, "GoMode.Help.EngineDefault GoMode.Help.Analysis.Infinite"],
    [
        "engineDefault",
        { t: "Depth", c: 20 },
        false,
        "GoMode.Help.EngineDefault GoMode.Help.Analysis.Depth",
    ],
    ["analysis", { t: "PlayersTime", c: { white: 1, black: 1, winc: 0, binc: 0 } }, false, null],
    [
        "engineDefault",
        { t: "PlayersTime", c: { white: 1, black: 1, winc: 0, binc: 0 } },
        false,
        null,
    ],
])("%s help for %j", (context, goMode, gameMode, expected) => {
    expect(searchLimitHelp(t, context, goMode, { gameMode })).toBe(expected);
});

test("the report's Time line estimates the whole report, rounded up to whole seconds", () => {
    const help = (c: number, positions: number | null) =>
        searchLimitHelp(t, "report", { t: "Time", c }, { gameMode: true, positions });
    expect(help(500, 41)).toBe(
        "GoMode.Help.Report.Time GoMode.Help.Report.Estimate(Common.SecondsShort(21))",
    );
    expect(help(8000, 25)).toBe(
        "GoMode.Help.Report.Time GoMode.Help.Report.Estimate(TimeControl.MinutesShort(3) Common.SecondsShort(20))",
    );
    expect(help(1000, 120)).toBe(
        "GoMode.Help.Report.Time GoMode.Help.Report.Estimate(TimeControl.MinutesShort(2))",
    );
    // Nothing to search or nothing countable: the explanation stays, the estimate goes.
    expect(help(500, 0)).toBe("GoMode.Help.Report.Time");
    expect(help(500, null)).toBe("GoMode.Help.Report.Time");
    expect(searchLimitHelp(t, "report", null, { gameMode: true, positions: 10 })).toBe(
        "GoMode.Help.Report.Time",
    );
});

test("the report searches the start and every position after a move that is not finished", () => {
    // 1.e4 e5: three positions.
    expect(reportSearchedPositions(START, ["e2e4", "e7e5"])).toBe(3);
    expect(reportSearchedPositions(START, [])).toBe(1);
    // Fool's mate: the mated position is not searched.
    expect(reportSearchedPositions(START, ["f2f3", "e7e5", "g2g4", "d8h4"])).toBe(4);
    // Bare kings after the capture, and again after Black's reply: only the start is searched.
    expect(reportSearchedPositions("8/8/8/3k4/8/3K4/3q4/8 w - - 0 1", ["d3d2", "d5e4"])).toBe(1);
    // A finished start position with no moves searches nothing.
    expect(reportSearchedPositions("7k/6Q1/6K1/8/8/8/8/8 b - - 0 1", [])).toBe(0);
    // Castling written king-onto-rook replays like king-two-squares.
    expect(reportSearchedPositions("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", ["e1h1", "e8a8"])).toBe(
        3,
    );
});

test("a start position or move that cannot be replayed gives no count", () => {
    expect(reportSearchedPositions("not a fen", [])).toBeNull();
    expect(reportSearchedPositions(START, ["e2e5"])).toBeNull();
    expect(reportSearchedPositions(START, ["zz"])).toBeNull();
});

test.each(supportedLocales)(
    "every help sentence has a real %s translation and the estimate keeps its duration",
    async (locale) => {
        const i18n = await catalogueI18n(locale);
        const real = i18n.t.bind(i18n) as TFunction;
        for (const goMode of [
            { t: "Time", c: 500 },
            { t: "Depth", c: 20 },
            { t: "Nodes", c: 1000 },
            { t: "Infinite" },
        ] as GoMode[]) {
            for (const context of ["report", "opponent", "analysis", "engineDefault"] as const) {
                const help = searchLimitHelp(real, context, goMode, { positions: 41 });
                if (help === null) continue;
                expect.soft(help).not.toMatch(/GoMode\.|\{\{/);
            }
        }
        const estimate = searchLimitHelp(real, "report", { t: "Time", c: 500 }, { positions: 41 });
        expect(estimate).toContain("21");
    },
);
