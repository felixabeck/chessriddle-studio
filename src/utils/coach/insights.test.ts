import { describe, expect, test } from "vitest";
import {
    buildInsightsWindowQuery,
    computeCoachInsights,
    computeAccuracyScale,
    computeMetricDelta,
    computeTwelveMonthBounds,
    DEFAULT_INSIGHTS_FILTERS,
    MAX_ACCURACY_TREND_POINTS,
    MAX_TOP_REPERTOIRE_DEPARTURES,
    MIN_COMPARISON_GAMES,
    MIN_INSIGHTS_GAMES,
} from "./insights";
import type { ReviewedGameSummaryDocument } from "./reviewDocuments";

function makeSummary(
    overrides: Partial<ReviewedGameSummaryDocument> = {},
): ReviewedGameSummaryDocument {
    return {
        state: "reviewed",
        rulesVersion: 1,
        analysisKey: "a".repeat(64),
        date: "2026.11.20",
        dateKey: "20261120",
        time: "12:00:00",
        white: "Felix",
        black: "Opponent",
        userSide: "white",
        result: "1-0",
        timeControl: "300+0",
        timeClass: "blitz",
        plyCount: 60,
        accuracy: 80,
        phaseAccuracy: { opening: 90, middlegame: 75, endgame: 70 },
        mistakesByKind: {
            allowsMate: 0,
            missesMate: 0,
            losesMaterial: 1,
            missesMaterial: 0,
            missesWin: 0,
            decisive: 0,
            other: 1,
        },
        mistakesByPhase: { opening: 0, middlegame: 1, endgame: 1 },
        clockedMoves: 20,
        timeTroubleMoves: 0,
        timeTroubleMistakes: 0,
        repertoire: { status: "followed", lastPly: 12 },
        ...overrides,
    };
}

describe("buildInsightsWindowQuery & computeTwelveMonthBounds", () => {
    test("builds Count(30), Count(100), and DateRange(24 months) queries with filters", () => {
        const now = new Date(2026, 10, 28); // 2026-11-28
        expect(
            buildInsightsWindowQuery({ window: "last30", timeClasses: [], side: "all" }, now, 1),
        ).toEqual({
            rulesVersion: 1,
            mode: { kind: "count", count: 30 },
            timeClasses: [],
            userSide: null,
        });

        expect(
            buildInsightsWindowQuery(
                { window: "last100", timeClasses: ["rapid"], side: "black" },
                now,
                2,
            ),
        ).toEqual({
            rulesVersion: 2,
            mode: { kind: "count", count: 100 },
            timeClasses: ["rapid"],
            userSide: "black",
        });

        const bounds = computeTwelveMonthBounds(now);
        expect(bounds).toEqual({
            previousStartKey: "20241128",
            previousEndKey: "20251127",
            currentStartKey: "20251128",
            currentEndKey: "20261128",
        });

        expect(
            buildInsightsWindowQuery(
                { window: "last12Months", timeClasses: ["classical"], side: "white" },
                now,
                1,
            ),
        ).toEqual({
            rulesVersion: 1,
            mode: {
                kind: "dateRange",
                startDateKey: "20241128",
                endDateKey: "20261128",
            },
            timeClasses: ["classical"],
            userSide: "white",
        });
    });
});

describe("computeCoachInsights", () => {
    test("returns hasEnoughGames=false when fewer than 5 reviewed games match", () => {
        const summaries = Array.from({ length: MIN_INSIGHTS_GAMES - 1 }, () => makeSummary());
        const result = computeCoachInsights({
            summaries,
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        });
        expect(result.hasEnoughGames).toBe(false);
        expect(result.current).toBeNull();
        expect(result.previous).toBeNull();
        expect(result.showComparison).toBe(false);
    });

    test("filters by timeClass (null only under all) and side", () => {
        const summaries = [
            ...Array.from({ length: 5 }, () =>
                makeSummary({ timeClass: "blitz", userSide: "white", accuracy: 82 }),
            ),
            ...Array.from({ length: 5 }, () =>
                makeSummary({ timeClass: "rapid", userSide: "black", accuracy: 74 }),
            ),
            ...Array.from({ length: 5 }, () =>
                makeSummary({ timeClass: null, userSide: "white", accuracy: 90 }),
            ),
        ];

        const allResult = computeCoachInsights({
            summaries,
            filters: { window: "last30", timeClasses: [], side: "all" },
            cut: false,
        });
        expect(allResult.current?.gameCount).toBe(15);

        const blitzOnly = computeCoachInsights({
            summaries,
            filters: { window: "last30", timeClasses: ["blitz"], side: "all" },
            cut: false,
        });
        expect(blitzOnly.current?.gameCount).toBe(5);
        expect(blitzOnly.current?.accuracy).toBeCloseTo(82, 5);

        const blackOnly = computeCoachInsights({
            summaries,
            filters: { window: "last30", timeClasses: [], side: "black" },
            cut: false,
        });
        expect(blackOnly.current?.gameCount).toBe(5);
        expect(blackOnly.current?.accuracy).toBeCloseTo(74, 5);

        const classicalOnly = computeCoachInsights({
            summaries,
            filters: { window: "last30", timeClasses: ["classical"], side: "all" },
            cut: false,
        });
        expect(classicalOnly.hasEnoughGames).toBe(false);
        expect(classicalOnly.currentGameCount).toBe(0);

        // A combination keeps games of any ticked class and still leaves out unclassified ones.
        const blitzOrRapid = computeCoachInsights({
            summaries,
            filters: { window: "last30", timeClasses: ["blitz", "rapid"], side: "all" },
            cut: false,
        });
        expect(blitzOrRapid.current?.gameCount).toBe(10);
        expect(blitzOrRapid.current?.accuracy).toBeCloseTo(78, 5);

        const everyClass = computeCoachInsights({
            summaries,
            filters: {
                window: "last30",
                timeClasses: ["bullet", "blitz", "rapid", "classical"],
                side: "all",
            },
            cut: false,
        });
        expect(everyClass.current?.gameCount).toBe(10);
    });

    test("last N counts only games of the ticked time controls", () => {
        // Newest first: rapid, blitz, rapid, blitz, ... so every other game is rapid.
        const summaries = Array.from({ length: 80 }, (_, i) =>
            makeSummary({
                timeClass: i % 2 === 0 ? "rapid" : "blitz",
                accuracy: i % 2 === 0 ? 70 : 90,
            }),
        );
        const result = computeCoachInsights({
            summaries,
            filters: { window: "last30", timeClasses: ["rapid"], side: "all" },
            cut: false,
        });
        expect(result.currentGameCount).toBe(30);
        expect(result.previousGameCount).toBe(10);
        expect(result.current?.accuracy).toBeCloseTo(70, 5);
    });

    test("counts only games that were compared with a repertoire as compared", () => {
        const compared = (repertoires: ReviewedGameSummaryDocument["repertoire"][]) => {
            const { current } = computeCoachInsights({
                summaries: repertoires.map((repertoire) => makeSummary({ repertoire })),
                filters: DEFAULT_INSIGHTS_FILTERS,
                cut: false,
            });
            return [current?.repertoireComparedCount, current?.repertoireLeftFirstCount];
        };
        const none = { status: "none" } as const;
        const unknown = { status: "unknown" } as const;
        const followed = { status: "followed", lastPly: 12 } as const;

        expect(compared([none, none, none, unknown, unknown])).toEqual([0, 0]);
        expect(compared([followed, followed, followed, followed, followed])).toEqual([5, 0]);
        expect(compared([followed, none, none, unknown, unknown])).toEqual([1, 0]);
    });

    test("computes accuracy, mistakes by kind and phase, time trouble shares, and top 5 repertoire departures", () => {
        const departures = [
            { fileName: "e4.pgn", moveNumber: 6, played: "Be2", expected: ["Be3"] },
            { fileName: "e4.pgn", moveNumber: 6, played: "Be2", expected: ["Be3"] },
            { fileName: "e4.pgn", moveNumber: 6, played: "Be2", expected: ["Be3"] },
            { fileName: "d4.pgn", moveNumber: 4, played: "e3", expected: ["c4"] },
            { fileName: "d4.pgn", moveNumber: 4, played: "e3", expected: ["c4"] },
            { fileName: "c4.pgn", moveNumber: 3, played: "g3", expected: ["Nc3"] },
            { fileName: "nf3.pgn", moveNumber: 5, played: "b3", expected: ["d4"] },
            { fileName: "sicilian.pgn", moveNumber: 7, played: "a4", expected: ["Be3"] },
            { fileName: "french.pgn", moveNumber: 8, played: "h3", expected: ["Nf3"] },
        ];

        const summaries: ReviewedGameSummaryDocument[] = departures.map((dep, i) =>
            makeSummary({
                accuracy: 70 + i * 2,
                phaseAccuracy: {
                    opening: 80,
                    middlegame: i % 2 === 0 ? 70 : null,
                    endgame: 60,
                },
                mistakesByKind: {
                    allowsMate: i === 0 ? 1 : 0,
                    missesMate: 0,
                    losesMaterial: 1,
                    missesMaterial: 0,
                    missesWin: 0,
                    decisive: 0,
                    other: 1,
                },
                mistakesByPhase: { opening: 1, middlegame: 1, endgame: i === 0 ? 1 : 0 },
                clockedMoves: i < 6 ? 25 : 0,
                timeTroubleMoves: i < 3 ? 4 : 0,
                timeTroubleMistakes: i < 3 ? 1 : 0,
                repertoire: {
                    status: "left",
                    ply: dep.moveNumber * 2 - 1,
                    moveNumber: dep.moveNumber,
                    played: dep.played,
                    expected: dep.expected,
                    fileName: dep.fileName,
                },
            }),
        );

        const result = computeCoachInsights({
            summaries,
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        });

        expect(result.hasEnoughGames).toBe(true);
        const cur = result.current!;
        expect(cur.gameCount).toBe(9);
        expect(cur.accuracy).toBeCloseTo(78, 5);
        expect(cur.phaseAccuracy.opening).toBeCloseTo(80, 5);
        expect(cur.phaseAccuracy.middlegame).toBeCloseTo(70, 5);
        expect(cur.phaseAccuracy.endgame).toBeCloseTo(60, 5);
        expect(cur.mistakesPerGameByKind.allowsMate).toBeCloseTo(1 / 9, 5);
        expect(cur.mistakesPerGameByKind.losesMaterial).toBeCloseTo(1, 5);
        expect(cur.mistakesPerGameByKind.other).toBeCloseTo(1, 5);
        expect(cur.mistakesPerGameByPhase.opening).toBeCloseTo(1, 5);
        expect(cur.mistakesPerGameByPhase.middlegame).toBeCloseTo(1, 5);
        expect(cur.mistakesPerGameByPhase.endgame).toBeCloseTo(1 / 9, 5);

        // 6 of 9 games have clocks; 3 of 6 clocked games reached time trouble.
        expect(cur.clockedGameCount).toBe(6);
        expect(cur.clockedGamesShare).toBeCloseTo(6 / 9, 5);
        expect(cur.timeTroubleGamesShare).toBeCloseTo(3 / 6, 5);
        // Clocked games mistakes: game 0 has 3 mistakes, games 1..5 have 2 each -> 13 total; 3 in time trouble.
        expect(cur.timeTroubleMistakesShare).toBeCloseTo(3 / 13, 5);

        expect(cur.repertoireComparedCount).toBe(9);
        expect(cur.repertoireLeftFirstCount).toBe(9);
        expect(cur.topRepertoireDepartures).toHaveLength(MAX_TOP_REPERTOIRE_DEPARTURES);
        expect(cur.topRepertoireDepartures[0]).toMatchObject({
            fileName: "e4.pgn",
            moveNumber: 6,
            played: "Be2",
            count: 3,
        });
        expect(cur.topRepertoireDepartures[1]).toMatchObject({
            fileName: "d4.pgn",
            moveNumber: 4,
            played: "e3",
            count: 2,
        });

        // No rating, result, or win-rate keys exist on the metrics object (D9).
        expect("rating" in cur).toBe(false);
        expect("winRate" in cur).toBe(false);
        expect("results" in cur).toBe(false);
    });

    test("each departure lists the window's games that left the repertoire there, newest first (sheet row 58)", () => {
        type Repertoire = ReviewedGameSummaryDocument["repertoire"];
        const left = (moveNumber: number, ply: number): Repertoire => ({
            status: "left",
            ply,
            moveNumber,
            played: "Be2",
            expected: ["Bc4"],
            fileName: "e4.pgn",
        });
        const followed: Repertoire = { status: "followed", lastPly: 12 };
        const games = [
            { white: "Newest", repertoire: left(6, 11) },
            { white: "Followed", repertoire: followed },
            { white: "Middle", repertoire: left(6, 11) },
            { white: "Other point", repertoire: left(3, 5) },
            { white: "Oldest", repertoire: left(6, 11) },
        ].map(({ white, repertoire }, index) => ({
            sourceId: "db:1",
            contentId: `c${index}`,
            rowNumberHint: index + 1,
            summary: makeSummary({ white, repertoire }),
        }));

        const withGames = computeCoachInsights({
            games,
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        }).current!;
        expect(withGames.topRepertoireDepartures[0]).toMatchObject({ moveNumber: 6, count: 3 });
        expect(withGames.topRepertoireDepartures[0].games).toEqual(
            [0, 2, 4].map((index) => ({
                sourceId: "db:1",
                contentId: `c${index}`,
                rowNumberHint: index + 1,
                ply: 11,
                white: games[index].summary.white,
                black: "Opponent",
                date: "2026.11.20",
                dateKey: "20261120",
                analysisKey: games[index].summary.analysisKey,
            })),
        );
        expect(withGames.topRepertoireDepartures[1].games.map((game) => game.contentId)).toEqual([
            "c3",
        ]);

        // From summaries alone the departures are the same, without their games.
        const fromSummaries = computeCoachInsights({
            summaries: games.map((game) => game.summary),
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        }).current!;
        expect(fromSummaries.topRepertoireDepartures.map((dep) => dep.count)).toEqual([3, 1]);
        expect(fromSummaries.topRepertoireDepartures.every((dep) => dep.games.length === 0)).toBe(
            true,
        );
    });

    test("accuracy trend lists the window's games oldest first and skips games without accuracy", () => {
        // Summaries arrive newest first: the newest game scored 90, the oldest 50.
        const accuracies = [90, 80, null, 70, 60, 50];
        const result = computeCoachInsights({
            summaries: accuracies.map((accuracy) => makeSummary({ accuracy })),
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        });

        expect(result.current?.accuracyTrend.averaged).toBe(false);
        expect(result.current?.accuracyTrend.points.map((point) => point.accuracy)).toEqual([
            50, 60, 70, 80, 90,
        ]);
        expect(result.current?.accuracyTrend.points.map((point) => point.gameCount)).toEqual([
            1, 1, 1, 1, 1,
        ]);
    });

    test("accuracy trend averages runs of consecutive games once a window exceeds the point limit", () => {
        // 25 games, newest first with accuracy 24, 23, ... 0. Ten points over 25 games alternate
        // between runs of two and three games; no game is dropped or counted twice.
        const summaries = Array.from({ length: 25 }, (_, i) => makeSummary({ accuracy: 24 - i }));
        const trend = computeCoachInsights({
            summaries,
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        }).current!.accuracyTrend;

        expect(trend.averaged).toBe(true);
        expect(trend.points).toHaveLength(MAX_ACCURACY_TREND_POINTS);
        // Oldest run is games 0 and 1, the next one games 2, 3 and 4, the newest games 22 to 24.
        expect(trend.points[0].accuracy).toBeCloseTo(0.5, 5);
        expect(trend.points[1].accuracy).toBeCloseTo(3, 5);
        expect(trend.points.at(-1)?.accuracy).toBeCloseTo(23, 5);
        // Each point names how many games it averages; together they are every game.
        const sizes = [2, 3, 2, 3, 2, 3, 2, 3, 2, 3];
        expect(trend.points.map((point) => point.gameCount)).toEqual(sizes);
        const total = trend.points.reduce(
            (sum, point) => sum + point.accuracy * point.gameCount,
            0,
        );
        expect(total / 25).toBeCloseTo(12, 5);
    });

    test("accuracy trend points carry the oldest and newest date of their games", () => {
        // 12 games newest first, one per day from 2026-11-12 back to 2026-11-02; the oldest game
        // has no date. Ten points over 12 games: runs start at games 0, 1, 2, 3, 4, 6, 7, 8, 9, 10.
        const summaries = Array.from({ length: 12 }, (_, i) =>
            makeSummary({ dateKey: i === 11 ? null : `202611${String(12 - i).padStart(2, "0")}` }),
        );
        const points = computeCoachInsights({
            summaries,
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        }).current!.accuracyTrend.points;

        expect(points).toHaveLength(MAX_ACCURACY_TREND_POINTS);
        // The oldest point is the undated game alone.
        expect(points[0]).toMatchObject({ gameCount: 1, firstDateKey: null, lastDateKey: null });
        expect(points[1]).toMatchObject({
            gameCount: 1,
            firstDateKey: "20261102",
            lastDateKey: "20261102",
        });
        expect(points[4]).toMatchObject({
            gameCount: 2,
            firstDateKey: "20261105",
            lastDateKey: "20261106",
        });
        expect(points.at(-1)).toMatchObject({
            gameCount: 2,
            firstDateKey: "20261111",
            lastDateKey: "20261112",
        });

        // Within a point, the dates are ordered whatever order its games arrived in.
        const wide = computeCoachInsights({
            summaries: Array.from({ length: 20 }, (_, i) =>
                makeSummary({
                    dateKey: `202611${String(i % 2 === 0 ? 20 - i : i).padStart(2, "0")}`,
                }),
            ),
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        }).current!.accuracyTrend.points;
        for (const point of wide) {
            expect(point.gameCount).toBe(2);
            expect(point.firstDateKey! <= point.lastDateKey!).toBe(true);
        }

        const undated = computeCoachInsights({
            summaries: Array.from({ length: 5 }, () => makeSummary({ dateKey: null })),
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        }).current!.accuracyTrend.points;
        expect(undated[0]).toMatchObject({ firstDateKey: null, lastDateKey: null });
    });

    test("handles games without clocks by returning null time-trouble shares", () => {
        const summaries = Array.from({ length: 5 }, () =>
            makeSummary({ clockedMoves: 0, timeTroubleMoves: 0, timeTroubleMistakes: 0 }),
        );
        const result = computeCoachInsights({
            summaries,
            filters: DEFAULT_INSIGHTS_FILTERS,
            cut: false,
        });
        expect(result.current?.clockedGamesShare).toBe(0);
        expect(result.current?.timeTroubleGamesShare).toBeNull();
        expect(result.current?.timeTroubleMistakesShare).toBeNull();
    });

    test("comparison requires at least 10 games in both windows and cut=false", () => {
        const currentGames = Array.from({ length: 30 }, () => makeSummary({ accuracy: 85 }));
        const prevGamesFull = Array.from({ length: 10 }, () => makeSummary({ accuracy: 80 }));
        const prevGamesShort = Array.from({ length: MIN_COMPARISON_GAMES - 1 }, () =>
            makeSummary({ accuracy: 80 }),
        );

        const withComparison = computeCoachInsights({
            summaries: [...currentGames, ...prevGamesFull],
            filters: { window: "last30", timeClasses: [], side: "all" },
            cut: false,
        });
        expect(withComparison.showComparison).toBe(true);
        expect(
            computeMetricDelta(
                withComparison.current!.accuracy,
                withComparison.previous!.accuracy,
                withComparison.showComparison,
            ),
        ).toBeCloseTo(5, 5);

        const cutResult = computeCoachInsights({
            summaries: [...currentGames, ...prevGamesFull],
            filters: { window: "last30", timeClasses: [], side: "all" },
            cut: true,
        });
        expect(cutResult.showComparison).toBe(false);
        expect(
            computeMetricDelta(
                cutResult.current!.accuracy,
                cutResult.previous!.accuracy,
                cutResult.showComparison,
            ),
        ).toBeNull();

        const shortPrev = computeCoachInsights({
            summaries: [...currentGames, ...prevGamesShort],
            filters: { window: "last30", timeClasses: [], side: "all" },
            cut: false,
        });
        expect(shortPrev.showComparison).toBe(false);
    });

    test("last12Months splits dated games into current and previous 12-month windows and ignores undated", () => {
        const now = new Date(2026, 10, 28); // 2026-11-28
        const currentDated = Array.from({ length: 10 }, () =>
            makeSummary({ dateKey: "20260601", accuracy: 84 }),
        );
        const previousDated = Array.from({ length: 10 }, () =>
            makeSummary({ dateKey: "20250601", accuracy: 79 }),
        );
        const tooOld = [makeSummary({ dateKey: "20230101", accuracy: 50 })];
        const undated = [makeSummary({ date: null, dateKey: null, accuracy: 50 })];

        const result = computeCoachInsights({
            summaries: [...currentDated, ...previousDated, ...tooOld, ...undated],
            filters: { window: "last12Months", timeClasses: [], side: "all" },
            cut: false,
            now,
        });

        expect(result.hasEnoughGames).toBe(true);
        expect(result.showComparison).toBe(true);
        expect(result.current?.gameCount).toBe(10);
        expect(result.previous?.gameCount).toBe(10);
        expect(result.current?.accuracy).toBeCloseTo(84, 5);
        expect(result.previous?.accuracy).toBeCloseTo(79, 5);
    });
});

describe("computeAccuracyScale", () => {
    test("puts two or three round lines around the data, at least 5 points apart", () => {
        expect(computeAccuracyScale([74, 78])).toEqual({ low: 70, high: 80, lines: [70, 75, 80] });
        expect(computeAccuracyScale([72, 81])).toEqual({ low: 70, high: 90, lines: [70, 80, 90] });
        // A difference of under a point does not fill the plot.
        expect(computeAccuracyScale([75.2, 75.6])).toEqual({ low: 75, high: 80, lines: [75, 80] });
        expect(computeAccuracyScale([40, 75])).toEqual({ low: 40, high: 80, lines: [40, 60, 80] });
        expect(computeAccuracyScale([30, 72])).toEqual({ low: 25, high: 75, lines: [25, 50, 75] });
        expect(computeAccuracyScale([40, 95])).toEqual({ low: 0, high: 100, lines: [0, 50, 100] });
    });

    test("widens a flat line by one step, downwards at the top of the scale", () => {
        expect(computeAccuracyScale([80, 80])).toEqual({ low: 80, high: 85, lines: [80, 85] });
        expect(computeAccuracyScale([100, 100])).toEqual({ low: 95, high: 100, lines: [95, 100] });
        expect(computeAccuracyScale([0, 0])).toEqual({ low: 0, high: 5, lines: [0, 5] });
    });

    test("every value lies within the scale", () => {
        for (const values of [
            [12.3, 97.8],
            [55, 56, 61],
            [99.9, 0.1],
            [33, 34],
        ]) {
            const { low, high } = computeAccuracyScale(values);
            for (const value of values) {
                expect(value).toBeGreaterThanOrEqual(low);
                expect(value).toBeLessThanOrEqual(high);
            }
        }
    });
});
