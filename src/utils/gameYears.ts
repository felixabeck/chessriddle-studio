import type { YearCount } from "@/bindings";

/** A row with yearly counts; an online explorer row has none, which counts as no dated game. */
export type YearCountsRow = { year_counts?: readonly YearCount[] };

/** The latest calendar year in which any row has a game, or `null` without a dated game. */
export function latestGameYear(rows: Iterable<YearCountsRow>): number | null {
    let latest: number | null = null;
    for (const row of rows) {
        for (const { year, count } of row.year_counts ?? []) {
            if (count > 0 && year > 0 && (latest === null || year > latest)) latest = year;
        }
    }
    return latest;
}
