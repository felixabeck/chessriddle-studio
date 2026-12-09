import type { MonthlyRating } from "./index";

/**
 * A `YYYY-MM` month's first day at local midnight, the convention game dates are parsed with;
 * `NaN` for any other shape.
 */
export function monthStart(month: string): number {
    const match = /^(\d{4})-(\d{2})$/.exec(month);
    if (!match) return Number.NaN;
    return new Date(Number(match[1]), Number(match[2]) - 1, 1).getTime();
}

/** One point of the Ratings chart: the official rating in effect, a game rating, or both. */
export type RatingChartRow = { date: number; official?: number; game?: number };

/**
 * The official rating as a step line across `[start, end]`: the rating in effect at `start`
 * (the last published month at or before it), every month published inside the window, and the
 * rating still in effect at `end`, so the line spans the whole window even when no month was
 * published inside it. Empty when nothing was published by `end`.
 */
export function officialRatingSeries(
    points: readonly MonthlyRating[],
    start: number,
    end: number,
): { date: number; rating: number }[] {
    const dated = points
        .map((point) => ({ date: monthStart(point.month), rating: point.rating }))
        .filter((point) => Number.isFinite(point.date))
        .sort((a, b) => a.date - b.date);
    const series: { date: number; rating: number }[] = [];
    let inEffect: number | undefined;
    for (const point of dated) {
        if (point.date > end) break;
        if (point.date <= start) {
            inEffect = point.rating;
            continue;
        }
        if (series.length === 0 && inEffect !== undefined) {
            series.push({ date: start, rating: inEffect });
        }
        series.push(point);
        inEffect = point.rating;
    }
    if (inEffect === undefined) return [];
    if (series.length === 0) series.push({ date: start, rating: inEffect });
    if (series[series.length - 1].date < end) series.push({ date: end, rating: inEffect });
    return series;
}

/** The official series and the game ratings as one date-ordered list, one row per date. */
export function mergeRatingSeries(
    official: readonly { date: number; rating: number }[],
    games: readonly { date: number; rating: number }[],
): RatingChartRow[] {
    const rows = new Map<number, RatingChartRow>();
    for (const point of official)
        rows.set(point.date, { date: point.date, official: point.rating });
    for (const point of games) {
        const row = rows.get(point.date) ?? { date: point.date };
        row.game = point.rating;
        rows.set(point.date, row);
    }
    return Array.from(rows.values()).sort((a, b) => a.date - b.date);
}
