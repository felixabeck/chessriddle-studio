import { describe, expect, test } from "vitest";
import type { PlayerTournament } from "@/bindings";
import {
    fideDp,
    fideExpectedScore,
    fidePerformanceRating,
    scoreHundredths,
    summarizePlayerTournament,
} from "./fideRating";

describe("FIDE performance", () => {
    test("p = 1.00 uses dp +800", () => {
        expect(fideDp(100)).toBe(800);
        expect(fidePerformanceRating(1800, 3, 0, 0)).toBe(2600);
    });

    test("p = 0.00 uses dp −800", () => {
        expect(fideDp(0)).toBe(-800);
        expect(fidePerformanceRating(1800, 0, 0, 4)).toBe(1000);
    });

    test("p rounds to two decimals before the dp lookup", () => {
        // 2.5 / 4 = 0.625 → 0.63 → dp 95
        expect(scoreHundredths(2, 1, 1)).toBe(63);
        expect(fideDp(63)).toBe(95);
        expect(fidePerformanceRating(1800, 2, 1, 1)).toBe(1895);
    });

    test("rounds exact scores half-up to hundredths", () => {
        expect(scoreHundredths(3, 17, 0)).toBe(58);
        expect(fidePerformanceRating(1800, 3, 17, 0)).toBe(1857);
        expect(fidePerformanceRating(1800, 6, 34, 0)).toBe(1857);
        expect(scoreHundredths(0, 0, 0)).toBe(0);
    });
});

describe("FIDE expected score", () => {
    test("equal ratings expect half a point", () => {
        expect(fideExpectedScore(1800, 1800)).toBe(0.5);
    });

    test("follows the logistic curve inside 400 points", () => {
        expect(fideExpectedScore(1900, 1800)).toBeCloseTo(0.64, 2);
        expect(fideExpectedScore(1800, 2000)).toBeCloseTo(0.24, 2);
        expect(fideExpectedScore(1800, 1900) + fideExpectedScore(1900, 1800)).toBeCloseTo(1, 10);
    });

    test("clamps differences beyond 400 points", () => {
        expect(fideExpectedScore(2400, 1800)).toBe(fideExpectedScore(2200, 1800));
        expect(fideExpectedScore(1200, 2000)).toBe(fideExpectedScore(1600, 2000));
        expect(fideExpectedScore(2200, 1800)).toBeCloseTo(0.909, 3);
    });

    // The same reference values pin the native explorer's copy of this rule
    // (`white_expected_score` in `src-tauri/src/db/search.rs`).
    test.each([
        [2000, 2000, 0.5],
        [2100, 2000, 0.640065],
        [2000, 2200, 0.240253],
        [2400, 2000, 0.909091],
        [2800, 2000, 0.909091],
        [1000, 2600, 0.090909],
    ])("%i against %i expects %f", (own, opponent, expected) => {
        expect(fideExpectedScore(own, opponent)).toBeCloseTo(expected, 6);
    });
});

function row(overrides: Partial<PlayerTournament>): PlayerTournament {
    return {
        id: 1,
        name: "Open",
        start_date: null,
        end_date: null,
        site: null,
        games: 0,
        won: 0,
        drawn: 0,
        lost: 0,
        rated_won: 0,
        rated_drawn: 0,
        rated_lost: 0,
        player_elo: null,
        rated_opponent_elos: [],
        ...overrides,
    };
}

describe("tournament summary", () => {
    test("rated games give average, performance, expected and difference", () => {
        const summary = summarizePlayerTournament(
            row({
                games: 3,
                won: 1,
                drawn: 1,
                lost: 1,
                rated_won: 1,
                rated_drawn: 1,
                rated_lost: 1,
                player_elo: 1800,
                rated_opponent_elos: [1700, 1800, 1900],
            }),
        );
        expect(summary.points).toBe(1.5);
        expect(summary.scoredGames).toBe(3);
        expect(summary.ratedGames).toBe(3);
        expect(summary.averageOpponent).toBe(1800);
        expect(summary.performance).toBe(1800);
        expect(summary.expected).toBeCloseTo(1.5, 10);
        expect(summary.difference).toBeCloseTo(0, 10);
    });

    test("unrated games stay out of performance and expected score", () => {
        const summary = summarizePlayerTournament(
            row({
                games: 3,
                won: 2,
                drawn: 1,
                rated_won: 1,
                player_elo: 1800,
                rated_opponent_elos: [1800],
            }),
        );
        expect(summary.points).toBe(2.5);
        expect(summary.ratedGames).toBe(1);
        expect(summary.averageOpponent).toBe(1800);
        expect(summary.performance).toBe(2600);
        expect(summary.expected).toBe(0.5);
        expect(summary.difference).toBe(0.5);
    });

    test("without rated games there is no average, performance or expected score", () => {
        const summary = summarizePlayerTournament(
            row({ games: 9, won: 5, drawn: 2, lost: 2, player_elo: 1800 }),
        );
        expect(summary.points).toBe(6);
        expect(summary.averageOpponent).toBeNull();
        expect(summary.performance).toBeNull();
        expect(summary.expected).toBeNull();
        expect(summary.difference).toBeNull();
    });

    test("without a player rating there is no expected score", () => {
        const summary = summarizePlayerTournament(
            row({ games: 1, won: 1, rated_won: 1, rated_opponent_elos: [2000] }),
        );
        expect(summary.performance).toBe(2800);
        expect(summary.expected).toBeNull();
        expect(summary.difference).toBeNull();
    });

    test("unknown results count as games but not as scored games", () => {
        const summary = summarizePlayerTournament(row({ games: 2, won: 1 }));
        expect(summary.games).toBe(2);
        expect(summary.scoredGames).toBe(1);
        expect(summary.points).toBe(1);
    });
});
