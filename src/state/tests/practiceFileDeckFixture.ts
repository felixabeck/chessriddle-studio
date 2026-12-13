/**
 * A three-game repertoire file whose games overlap, with each game's own practice deck as earlier
 * builds stored it (f-20261212-09). The start position is a card of all three games, the position
 * after 1.e4 e5 of the first two. Each overlapping card was reviewed at a different time in each
 * deck, so the deck built from them must take, per position, the most recent review.
 */
import type { Position } from "@/utils/practicePosition";

export const FIXTURE_START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
export const FIXTURE_AFTER_E4_E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
/** The same board as `FIXTURE_AFTER_E4_E5`, reached with other move counters. */
export const FIXTURE_AFTER_E4_E5_LATER =
    "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 4 9";
export const FIXTURE_AFTER_D4_D5 = "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2";

export const PRACTICE_FILE_DECK_GAMES = [
    '[Event "Open games"]\n[Orientation "white"]\n\n1. e4 e5 2. Nf3 *',
    '[Event "Italian"]\n[Orientation "white"]\n\n1. e4 e5 2. Bc4 *',
    '[Event "Queen\'s pawn"]\n[Orientation "white"]\n\n1. d4 d5 2. c4 *',
] as const;

function card(reps: number, lastReview: string | null, due: string): Position["card"] {
    return {
        due,
        stability: reps,
        difficulty: 5,
        elapsed_days: 0,
        scheduled_days: reps,
        learning_steps: 0,
        reps,
        lapses: 0,
        state: reps === 0 ? 0 : 2,
        ...(lastReview ? { last_review: lastReview } : {}),
    } as unknown as Position["card"];
}

/** The per-game decks in game order, as `load_practice_deck` returns their positions. */
export const PRACTICE_FILE_DECK_SOURCES: readonly (readonly Position[])[] = [
    [
        {
            fen: FIXTURE_START,
            answer: "e4",
            card: card(2, "2026-01-01T00:00:00.000Z", "2026-01-05T00:00:00.000Z"),
        },
        {
            fen: FIXTURE_AFTER_E4_E5,
            answer: "Nf3",
            card: card(4, "2026-03-01T00:00:00.000Z", "2026-03-20T00:00:00.000Z"),
        },
    ],
    [
        {
            fen: FIXTURE_START,
            answer: "e4",
            card: card(3, "2026-02-01T00:00:00.000Z", "2026-02-10T00:00:00.000Z"),
        },
        {
            fen: FIXTURE_AFTER_E4_E5_LATER,
            answer: "Bc4",
            card: card(1, "2026-01-10T00:00:00.000Z", "2026-01-12T00:00:00.000Z"),
            outOfScope: true,
        },
    ],
    [
        { fen: FIXTURE_START, answer: "d4", card: card(0, null, "2026-01-01T00:00:00.000Z") },
        {
            fen: FIXTURE_AFTER_D4_D5,
            answer: "c4",
            card: card(5, "2026-02-15T00:00:00.000Z", "2026-03-01T00:00:00.000Z"),
        },
    ],
];

/** Per distinct position, the card that must survive: the most recent review among the decks. */
export const PRACTICE_FILE_DECK_EXPECTED: readonly Position[] = [
    PRACTICE_FILE_DECK_SOURCES[1][0],
    PRACTICE_FILE_DECK_SOURCES[0][1],
    PRACTICE_FILE_DECK_SOURCES[2][1],
];

/** Due cards on 2026-04-01 among the expected deck. */
export const PRACTICE_FILE_DECK_DUE_ON_2026_04_01 = 3;
