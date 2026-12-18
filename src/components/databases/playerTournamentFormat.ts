import type { PlayerTournamentSummary } from "@/utils/fideRating";

/** A score in chess notation: 4½, ½, 3. */
export function formatPoints(points: number): string {
    const whole = Math.floor(points);
    const half = points - whole >= 0.5;
    if (!half) return String(whole);
    return whole === 0 ? "½" : `${whole}½`;
}

/** Points over the games with a result: "4½/7". */
export function formatScore(
    summary: Pick<PlayerTournamentSummary, "points" | "scoredGames">,
): string {
    return `${formatPoints(summary.points)}/${summary.scoredGames}`;
}

/** A rating rounded to a whole number, or "–" when there is none. */
export function formatRating(value: number | null): string {
    return value === null ? "–" : String(Math.round(value));
}
