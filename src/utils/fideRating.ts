import type { PlayerTournament } from "@/bindings";

/** FIDE table 8.1(a) dp values for p = 0.50 … 1.00 (d-20261108-15). */
const DP_FROM_EQUAL: readonly number[] = [
    0, 7, 14, 21, 29, 36, 43, 50, 57, 65, 72, 80, 87, 95, 102, 110, 117, 125, 133, 141, 149, 158,
    166, 175, 184, 193, 202, 211, 220, 230, 240, 251, 262, 273, 284, 296, 309, 322, 336, 351, 366,
    383, 401, 422, 444, 470, 501, 538, 589, 677, 800,
];

/** FIDE's 400-point rule: a larger rating difference counts as 400. */
const MAX_COUNTED_DIFFERENCE = 400;

/** The Elo scale: a 400-point difference is a tenfold difference in winning odds. */
const ELO_SCALE = 400;

export function scoreHundredths(won: number, drawn: number, lost: number): number {
    const games = won + drawn + lost;
    return games === 0 ? 0 : Math.floor((200 * won + 100 * drawn + games) / (2 * games));
}

/** Rp = Ra + dp(p), with p rounded half-up to two decimals from the exact score (FIDE table 8.1(a)). */
export function fidePerformanceRating(
    averageOpponent: number,
    won: number,
    drawn: number,
    lost: number,
): number {
    return averageOpponent + fideDp(scoreHundredths(won, drawn, lost));
}

export function fideDp(hundredths: number): number {
    const clamped = Math.min(100, Math.max(0, hundredths));
    if (clamped >= 50) return DP_FROM_EQUAL[clamped - 50];
    return -DP_FROM_EQUAL[50 - clamped];
}

/**
 * The expected score of one game, 1 / (1 + 10^(−d/400)) with the rating difference d clamped to
 * ±400 (FIDE's 400-point rule).
 */
export function fideExpectedScore(own: number, opponent: number): number {
    const difference = Math.min(
        MAX_COUNTED_DIFFERENCE,
        Math.max(-MAX_COUNTED_DIFFERENCE, own - opponent),
    );
    return 1 / (1 + 10 ** (-difference / ELO_SCALE));
}

export type PlayerTournamentSummary = {
    /** Games with a result; unknown results count only in `games`. */
    scoredGames: number;
    games: number;
    points: number;
    ratedGames: number;
    /** Average rating of the rated opponents; `null` without any. */
    averageOpponent: number | null;
    performance: number | null;
    /** Expected points over the rated games; `null` without a player rating or rated games. */
    expected: number | null;
    /** Points over the rated games minus `expected`. */
    difference: number | null;
};

/** Points, performance and expected score of one tournament row, from the player's side. */
export function summarizePlayerTournament(row: PlayerTournament): PlayerTournamentSummary {
    const ratedGames = row.rated_won + row.rated_drawn + row.rated_lost;
    const averageOpponent =
        ratedGames === 0
            ? null
            : row.rated_opponent_elos.reduce((sum, elo) => sum + elo, 0) / ratedGames;
    const playerElo = row.player_elo;
    const expected =
        ratedGames === 0 || playerElo === null
            ? null
            : row.rated_opponent_elos.reduce(
                  (sum, elo) => sum + fideExpectedScore(playerElo, elo),
                  0,
              );
    const ratedPoints = row.rated_won + row.rated_drawn / 2;
    return {
        scoredGames: row.won + row.drawn + row.lost,
        games: row.games,
        points: row.won + row.drawn / 2,
        ratedGames,
        averageOpponent,
        performance:
            averageOpponent === null
                ? null
                : fidePerformanceRating(
                      averageOpponent,
                      row.rated_won,
                      row.rated_drawn,
                      row.rated_lost,
                  ),
        expected,
        difference: expected === null ? null : ratedPoints - expected,
    };
}
