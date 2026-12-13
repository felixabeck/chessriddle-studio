import { describe, expect, test } from "vitest";
import { latestReviewedCards, mergePracticeDecks, type Position } from "./practicePosition";
import {
    FIXTURE_AFTER_E4_E5,
    FIXTURE_AFTER_E4_E5_LATER,
    FIXTURE_START,
} from "@/state/tests/practiceFileDeckFixture";

function card(reps: number, lastReview?: string): Position["card"] {
    return {
        due: "2026-01-01T00:00:00.000Z",
        reps,
        ...(lastReview ? { last_review: lastReview } : {}),
    } as unknown as Position["card"];
}

describe("mergePracticeDecks", () => {
    test("the card reviewed most recently wins, whatever the move counters of its FEN", () => {
        const older = { fen: FIXTURE_AFTER_E4_E5, answer: "Nf3", card: card(2, "2026-01-01") };
        const newer = {
            fen: FIXTURE_AFTER_E4_E5_LATER,
            answer: "Bc4",
            card: card(5, "2026-02-01"),
        };
        expect(mergePracticeDecks([[older], [newer]])).toEqual([newer]);
        expect(mergePracticeDecks([[newer], [older]])).toEqual([newer]);
    });

    test("a position no deck reviewed keeps the first deck's card", () => {
        const first = { fen: FIXTURE_START, answer: "e4", card: card(0) };
        const second = { fen: FIXTURE_START, answer: "d4", card: card(0) };
        expect(mergePracticeDecks([[first], [second]])).toEqual([first]);
    });

    test("a card is out of scope only when every deck holding it has it out of scope", () => {
        const outOfScope = (answer: string, lastReview?: string): Position => ({
            fen: FIXTURE_START,
            answer,
            card: card(lastReview ? 1 : 0, lastReview),
            outOfScope: true,
        });
        expect(mergePracticeDecks([[outOfScope("e4")], [outOfScope("d4")]])).toEqual([
            outOfScope("e4"),
        ]);
        // The winning review is out of scope in its deck, the position in scope in another.
        const inScope = { fen: FIXTURE_START, answer: "d4", card: card(0) };
        const merged = mergePracticeDecks([[outOfScope("e4", "2026-03-01")], [inScope]]);
        expect(merged).toEqual([{ fen: FIXTURE_START, answer: "e4", card: card(1, "2026-03-01") }]);
        expect(merged[0].outOfScope).toBeUndefined();
    });

    test("one card per position, in the order the decks first name them", () => {
        const start = { fen: FIXTURE_START, answer: "e4", card: card(0) };
        const after = { fen: FIXTURE_AFTER_E4_E5, answer: "Nf3", card: card(0) };
        expect(mergePracticeDecks([[after], [start, after]])).toEqual([after, start]);
    });
});

test("latestReviewedCards ignores cards without a readable review time", () => {
    const unreviewed = { fen: FIXTURE_START, answer: "e4", card: card(0) };
    const invalid = { fen: FIXTURE_START, answer: "e4", card: card(1, "not a date") };
    expect(latestReviewedCards([[unreviewed, invalid]]).size).toBe(0);
});
