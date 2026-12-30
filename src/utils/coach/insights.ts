import type { Color } from "chessops";
import type { ReviewedWindowQuery } from "@/bindings";
import type { GamePhase } from "@/utils/chess";
import { MISTAKE_KINDS, REVIEW_RULES_VERSION } from "@/utils/gameReview";
import type { ReviewTimeClass } from "@/utils/timeControl";
import {
    emptyMistakesByKind,
    type MistakeKindCounts,
    type MistakePhaseCounts,
    type ReviewedGameSummaryDocument,
} from "./reviewDocuments";

export type InsightsWindow = "last30" | "last100" | "last12Months";
export type InsightsSideFilter = "all" | Color;

export interface InsightsFilters {
    window: InsightsWindow;
    /** Time controls a game must have one of; empty means every game, with or without one. */
    timeClasses: readonly ReviewTimeClass[];
    side: InsightsSideFilter;
}

export const DEFAULT_INSIGHTS_FILTERS: InsightsFilters = {
    window: "last30",
    timeClasses: [],
    side: "all",
};

export const MIN_INSIGHTS_GAMES = 5;
export const MIN_COMPARISON_GAMES = 10;
export const MAX_TOP_REPERTOIRE_DEPARTURES = 5;
/** Most points the accuracy trend draws; longer windows average runs of consecutive games. */
export const MAX_ACCURACY_TREND_POINTS = 10;

/** Where a reviewed game is stored: what opening it again needs. */
export interface ReviewedGameRef {
    sourceId: string;
    contentId: string;
    rowNumberHint: number;
}

/** A reviewed game together with the place it is stored. */
export interface InsightsGame extends ReviewedGameRef {
    summary: ReviewedGameSummaryDocument;
}

/** One game that left the repertoire at a departure point. */
export interface DepartureGame extends ReviewedGameRef {
    /** Mainline index of the move that left the repertoire (1 = the game's first move). */
    ply: number;
    white: string;
    black: string;
    date: string | null;
    dateKey: string | null;
    analysisKey: string;
}

export interface RepertoireDeparture {
    fileName: string;
    moveNumber: number;
    played: string;
    /** Empty when the repertoire only holds the played move, marked as a mistake. */
    expected: string[];
    count: number;
    /**
     * The window's games that left the repertoire here, newest first. Empty when the insights were
     * computed from summaries alone, without the places the games are stored.
     */
    games: DepartureGame[];
}

export interface AccuracyTrendPoint {
    /** Mean accuracy of the point's games. */
    accuracy: number;
    gameCount: number;
    /** Oldest and newest `YYYYMMDD` date among the point's games; null when none is dated. */
    firstDateKey: string | null;
    lastDateKey: string | null;
}

export interface AccuracyTrend {
    /** One entry per point, oldest first. */
    points: AccuracyTrendPoint[];
    /** Whether a point averages several consecutive games rather than standing for one game. */
    averaged: boolean;
}

export interface InsightsWindowMetrics {
    gameCount: number;
    accuracy: number | null;
    /** Accuracy across the window's games in playing order, from the same summaries as `accuracy`. */
    accuracyTrend: AccuracyTrend;
    phaseAccuracy: Record<GamePhase, number | null>;
    mistakesPerGameByKind: MistakeKindCounts;
    mistakesPerGameByPhase: MistakePhaseCounts;
    /** Number of games in the window that have at least one clocked user move. */
    clockedGameCount: number;
    /** Share (0..1) of games in the window that have at least one clocked user move. */
    clockedGamesShare: number;
    /** Share (0..1) of clocked games in which the user reached time trouble; null if no clocked games. */
    timeTroubleGamesShare: number | null;
    /** Share (0..1) of own mistakes in clocked games made in time trouble; null if no mistakes in clocked games. */
    timeTroubleMistakesShare: number | null;
    /**
     * Number of games that followed or left the repertoire. Games that reached none of its positions,
     * and games reviewed while its snapshot was missing or could not be read in full, say nothing
     * about leaving it.
     */
    repertoireComparedCount: number;
    /** Number of compared games in which the user left their repertoire first. */
    repertoireLeftFirstCount: number;
    /** Up to five most frequent repertoire departure points. */
    topRepertoireDepartures: RepertoireDeparture[];
}

export interface CoachInsightsResult {
    filters: InsightsFilters;
    hasEnoughGames: boolean;
    currentGameCount: number;
    previousGameCount: number;
    cut: boolean;
    showComparison: boolean;
    current: InsightsWindowMetrics | null;
    previous: InsightsWindowMetrics | null;
}

function formatDateKeyUtc(year: number, monthIndex0: number, day: number): string {
    const normalized = new Date(Date.UTC(year, monthIndex0, day));
    const y = String(normalized.getUTCFullYear()).padStart(4, "0");
    const m = String(normalized.getUTCMonth() + 1).padStart(2, "0");
    const d = String(normalized.getUTCDate()).padStart(2, "0");
    return `${y}${m}${d}`;
}

export interface TwelveMonthBounds {
    previousStartKey: string;
    previousEndKey: string;
    currentStartKey: string;
    currentEndKey: string;
}

/**
 * Computes the two consecutive 12-month date-key windows ending on `now` (in local calendar date,
 * matching `isWithinReviewWindow`).
 */
export function computeTwelveMonthBounds(now: Date = new Date()): TwelveMonthBounds {
    const year = now.getFullYear();
    const month = now.getMonth();
    const day = now.getDate();

    const currentEndKey = formatDateKeyUtc(year, month, day);
    const currentStartKey = formatDateKeyUtc(year - 1, month, day);
    const previousEndKey = formatDateKeyUtc(year - 1, month, day - 1);
    const previousStartKey = formatDateKeyUtc(year - 2, month, day);

    return {
        previousStartKey,
        previousEndKey,
        currentStartKey,
        currentEndKey,
    };
}

/**
 * Builds the native `ReviewedWindowQuery` for the requested O8 window and filters.
 * Count windows fetch `2 * N` rows (current + preceding); `last12Months` fetches the 24-month span.
 */
export function buildInsightsWindowQuery(
    filters: InsightsFilters,
    now: Date = new Date(),
    rulesVersion: number = REVIEW_RULES_VERSION,
): ReviewedWindowQuery {
    const timeClasses = [...filters.timeClasses];
    const userSide = filters.side === "all" ? null : filters.side;

    if (filters.window === "last30") {
        return {
            rulesVersion,
            mode: { kind: "count", count: 30 },
            timeClasses,
            userSide,
        };
    }
    if (filters.window === "last100") {
        return {
            rulesVersion,
            mode: { kind: "count", count: 100 },
            timeClasses,
            userSide,
        };
    }
    const bounds = computeTwelveMonthBounds(now);
    return {
        rulesVersion,
        mode: {
            kind: "dateRange",
            startDateKey: bounds.previousStartKey,
            endDateKey: bounds.currentEndKey,
        },
        timeClasses,
        userSide,
    };
}

/** Steps, in percentage points, the trend's value lines may be apart; 5 is the finest. */
const ACCURACY_SCALE_STEPS = [5, 10, 20, 25, 50] as const;

export interface AccuracyScale {
    low: number;
    high: number;
    /** Labelled value lines from `low` to `high`, two or three of them. */
    lines: number[];
}

/**
 * Value range for the accuracy trend: round percentage lines around the data, at most two steps
 * apart, so a point's height can be read from the labels. The finest step is 5 percentage points,
 * so differences of a point or two never fill the plot's whole height.
 */
export function computeAccuracyScale(values: readonly number[]): AccuracyScale {
    const lowest = Math.min(...values);
    const highest = Math.max(...values);
    for (const step of ACCURACY_SCALE_STEPS) {
        let low = Math.floor(lowest / step) * step;
        let high = Math.ceil(highest / step) * step;
        if (low === high) {
            if (high + step <= 100) high += step;
            else low -= step;
        }
        if ((high - low) / step <= 2) {
            const lines: number[] = [];
            for (let line = low; line <= high; line += step) lines.push(line);
            return { low, high, lines };
        }
    }
    // Unreachable for values within 0..100: a 50-point step spans them in two steps.
    return { low: 0, high: 100, lines: [0, 50, 100] };
}

function meanOrNull(sum: number, count: number): number | null {
    return count > 0 ? sum / count : null;
}

/**
 * Accuracy of the window's games from oldest to newest. `summaries` is newest-first. A window
 * with more games than `MAX_ACCURACY_TREND_POINTS` is cut into that many runs of consecutive
 * games whose sizes differ by at most one, and each point is the mean of its run, so the line
 * shows the direction instead of the game-to-game scatter.
 */
function computeAccuracyTrend(summaries: readonly ReviewedGameSummaryDocument[]): AccuracyTrend {
    const oldestFirst: { accuracy: number; dateKey: string | null }[] = [];
    for (const summary of summaries) {
        if (summary.accuracy !== null) {
            oldestFirst.push({ accuracy: summary.accuracy, dateKey: summary.dateKey });
        }
    }
    oldestFirst.reverse();

    const gameCount = oldestFirst.length;
    const pointCount = Math.min(gameCount, MAX_ACCURACY_TREND_POINTS);
    const points: AccuracyTrendPoint[] = [];
    for (let point = 0; point < pointCount; point += 1) {
        const run = oldestFirst.slice(
            Math.floor((point * gameCount) / pointCount),
            Math.floor(((point + 1) * gameCount) / pointCount),
        );
        // Compared as strings: `YYYYMMDD` keys sort like the dates they name.
        const dateKeys = run.flatMap((game) => (game.dateKey ? [game.dateKey] : [])).sort();
        points.push({
            accuracy: run.reduce((sum, game) => sum + game.accuracy, 0) / run.length,
            gameCount: run.length,
            firstDateKey: dateKeys[0] ?? null,
            lastDateKey: dateKeys[dateKeys.length - 1] ?? null,
        });
    }
    return { points, averaged: gameCount > pointCount };
}

/** A window row: a game's summary, and where the game is stored when the caller knows it. */
type InsightsRow = { summary: ReviewedGameSummaryDocument; ref: ReviewedGameRef | null };

function aggregateWindow(rows: readonly InsightsRow[]): InsightsWindowMetrics {
    const summaries = rows.map((row) => row.summary);
    const gameCount = summaries.length;
    let accuracySum = 0;
    let accuracyCount = 0;
    const phaseSum: Record<GamePhase, number> = { opening: 0, middlegame: 0, endgame: 0 };
    const phaseCount: Record<GamePhase, number> = { opening: 0, middlegame: 0, endgame: 0 };
    const kindTotals = emptyMistakesByKind();
    const phaseMistakeTotals: MistakePhaseCounts = { opening: 0, middlegame: 0, endgame: 0 };

    let clockedGames = 0;
    let timeTroubleGames = 0;
    let clockedMistakes = 0;
    let timeTroubleMistakes = 0;
    let repertoireComparedCount = 0;
    let repertoireLeftFirstCount = 0;
    const departureMap = new Map<string, RepertoireDeparture>();

    for (const { summary, ref } of rows) {
        if (summary.accuracy !== null) {
            accuracySum += summary.accuracy;
            accuracyCount += 1;
        }
        for (const phase of ["opening", "middlegame", "endgame"] as const) {
            const val = summary.phaseAccuracy[phase];
            if (val !== null) {
                phaseSum[phase] += val;
                phaseCount[phase] += 1;
            }
            phaseMistakeTotals[phase] += summary.mistakesByPhase[phase];
        }

        let gameMistakes = summary.mistakesByKind.other;
        kindTotals.other += summary.mistakesByKind.other;
        for (const kind of MISTAKE_KINDS) {
            kindTotals[kind] += summary.mistakesByKind[kind];
            gameMistakes += summary.mistakesByKind[kind];
        }

        if (summary.clockedMoves > 0) {
            clockedGames += 1;
            if (summary.timeTroubleMoves > 0) {
                timeTroubleGames += 1;
            }
            clockedMistakes += gameMistakes;
            timeTroubleMistakes += summary.timeTroubleMistakes;
        }

        if (summary.repertoire.status === "left" || summary.repertoire.status === "followed") {
            repertoireComparedCount += 1;
        }
        if (summary.repertoire.status === "left") {
            repertoireLeftFirstCount += 1;
            const rep = summary.repertoire;
            const key = `${rep.fileName}\0${rep.moveNumber}\0${rep.played}\0${rep.expected.join(",")}`;
            let departure = departureMap.get(key);
            if (departure) {
                departure.count += 1;
            } else {
                departure = {
                    fileName: rep.fileName,
                    moveNumber: rep.moveNumber,
                    played: rep.played,
                    expected: [...rep.expected],
                    count: 1,
                    games: [],
                };
                departureMap.set(key, departure);
            }
            if (ref) {
                departure.games.push({
                    sourceId: ref.sourceId,
                    contentId: ref.contentId,
                    rowNumberHint: ref.rowNumberHint,
                    ply: rep.ply,
                    white: summary.white,
                    black: summary.black,
                    date: summary.date,
                    dateKey: summary.dateKey,
                    analysisKey: summary.analysisKey,
                });
            }
        }
    }

    const mistakesPerGameByKind = emptyMistakesByKind();
    if (gameCount > 0) {
        mistakesPerGameByKind.other = kindTotals.other / gameCount;
        for (const kind of MISTAKE_KINDS) {
            mistakesPerGameByKind[kind] = kindTotals[kind] / gameCount;
        }
    }

    const mistakesPerGameByPhase: MistakePhaseCounts =
        gameCount > 0
            ? {
                  opening: phaseMistakeTotals.opening / gameCount,
                  middlegame: phaseMistakeTotals.middlegame / gameCount,
                  endgame: phaseMistakeTotals.endgame / gameCount,
              }
            : { opening: 0, middlegame: 0, endgame: 0 };

    const topRepertoireDepartures = Array.from(departureMap.values())
        .sort((a, b) => {
            if (b.count !== a.count) return b.count - a.count;
            if (a.moveNumber !== b.moveNumber) return a.moveNumber - b.moveNumber;
            const fileCmp = a.fileName.localeCompare(b.fileName);
            if (fileCmp !== 0) return fileCmp;
            return a.played.localeCompare(b.played);
        })
        .slice(0, MAX_TOP_REPERTOIRE_DEPARTURES);

    return {
        gameCount,
        accuracy: meanOrNull(accuracySum, accuracyCount),
        accuracyTrend: computeAccuracyTrend(summaries),
        phaseAccuracy: {
            opening: meanOrNull(phaseSum.opening, phaseCount.opening),
            middlegame: meanOrNull(phaseSum.middlegame, phaseCount.middlegame),
            endgame: meanOrNull(phaseSum.endgame, phaseCount.endgame),
        },
        mistakesPerGameByKind,
        mistakesPerGameByPhase,
        clockedGameCount: clockedGames,
        clockedGamesShare: gameCount > 0 ? clockedGames / gameCount : 0,
        timeTroubleGamesShare: clockedGames > 0 ? timeTroubleGames / clockedGames : null,
        timeTroubleMistakesShare:
            clockedMistakes > 0 ? timeTroubleMistakes / clockedMistakes : null,
        repertoireComparedCount,
        repertoireLeftFirstCount,
        topRepertoireDepartures,
    };
}

/**
 * Splits the rows of a window query into the window's games and the previous window's, after the
 * filters (newest first, as the query orders them). The section's numbers and the games packet
 * of a pattern review (step 4, K5) both take their games from here.
 */
export function splitInsightsWindow<T>(
    rows: readonly T[],
    summaryOf: (row: T) => ReviewedGameSummaryDocument,
    filters: InsightsFilters,
    now: Date = new Date(),
): { current: T[]; previous: T[] } {
    const matching = rows.filter((row) => {
        const summary = summaryOf(row);
        if (
            filters.timeClasses.length > 0 &&
            (summary.timeClass === null || !filters.timeClasses.includes(summary.timeClass))
        ) {
            return false;
        }
        if (filters.side !== "all" && summary.userSide !== filters.side) {
            return false;
        }
        return true;
    });

    if (filters.window === "last30" || filters.window === "last100") {
        const size = filters.window === "last30" ? 30 : 100;
        return { current: matching.slice(0, size), previous: matching.slice(size, size * 2) };
    }
    const bounds = computeTwelveMonthBounds(now);
    const current: T[] = [];
    const previous: T[] = [];
    for (const row of matching) {
        const { dateKey } = summaryOf(row);
        if (!dateKey) continue;
        if (dateKey >= bounds.currentStartKey && dateKey <= bounds.currentEndKey) {
            current.push(row);
        } else if (dateKey >= bounds.previousStartKey && dateKey <= bounds.previousEndKey) {
            previous.push(row);
        }
    }
    return { current, previous };
}

/**
 * Pure O8 insights computation over reviewed game summaries ordered newest-first.
 * Applies the active filters defensively, splits into the current and preceding windows,
 * enforces the minimum-game thresholds (5 to display, 10 in each window and not cut to compare),
 * and produces no ratings, results, or win rates (D9).
 */
export function computeCoachInsights(
    params: {
        filters: InsightsFilters;
        cut: boolean;
        now?: Date;
    } & (
        | { summaries: readonly ReviewedGameSummaryDocument[]; games?: never }
        /** Games with the places they are stored: each departure then lists its games. */
        | { games: readonly InsightsGame[]; summaries?: never }
    ),
): CoachInsightsResult {
    const { filters, cut, now = new Date() } = params;
    const rows: InsightsRow[] = params.games
        ? params.games.map(({ summary, sourceId, contentId, rowNumberHint }) => ({
              summary,
              ref: { sourceId, contentId, rowNumberHint },
          }))
        : params.summaries.map((summary) => ({ summary, ref: null }));

    const { current: currentRows, previous: previousRows } = splitInsightsWindow(
        rows,
        (row) => row.summary,
        filters,
        now,
    );

    const currentGameCount = currentRows.length;
    const previousGameCount = previousRows.length;
    const hasEnoughGames = currentGameCount >= MIN_INSIGHTS_GAMES;

    if (!hasEnoughGames) {
        return {
            filters,
            hasEnoughGames: false,
            currentGameCount,
            previousGameCount,
            cut,
            showComparison: false,
            current: null,
            previous: null,
        };
    }

    const current = aggregateWindow(currentRows);
    const previous = previousGameCount > 0 ? aggregateWindow(previousRows) : null;
    const showComparison =
        !cut &&
        currentGameCount >= MIN_COMPARISON_GAMES &&
        previousGameCount >= MIN_COMPARISON_GAMES;

    return {
        filters,
        hasEnoughGames: true,
        currentGameCount,
        previousGameCount,
        cut,
        showComparison,
        current,
        previous,
    };
}

export function computeMetricDelta(
    current: number | null,
    previous: number | null,
    showComparison: boolean,
): number | null {
    if (!showComparison || current === null || previous === null) return null;
    return current - previous;
}
