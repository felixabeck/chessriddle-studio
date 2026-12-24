import { createEmptyCard } from "ts-fsrs";
import { expect, test } from "vitest";
import type { Position } from "@/utils/practicePosition";
import {
    REMOVED_CARDS_LIMIT,
    removedCardsKey,
    removedCardsOf,
    withRemovedCards,
} from "./removedCards";

const VERSION = { epoch: "e1", generation: 0 };
const DECK = removedCardsKey("a", VERSION);

function position(id: number | string, reps: number, clocks = "0 1"): Position {
    return {
        fen: `${id} w - - ${clocks}`,
        answer: "e4",
        card: { ...createEmptyCard(), reps },
    };
}

test("only rated cards are remembered, for their own deck", () => {
    const cards = withRemovedCards([], DECK, [position("x", 3), position("y", 0)]);
    expect(removedCardsOf(cards, DECK).map(({ fen }) => fen)).toEqual(["x w - - 0 1"]);
    expect(removedCardsOf(cards, removedCardsKey("b", VERSION))).toEqual([]);
});

test("a removal from one deck leaves the same position remembered for another", () => {
    const other = removedCardsKey("b", VERSION);
    const cards = withRemovedCards(withRemovedCards([], DECK, [position("x", 3)]), other, [
        position("x", 7),
    ]);
    expect(removedCardsOf(cards, DECK).map(({ card }) => card.reps)).toEqual([3]);
    expect(removedCardsOf(cards, other).map(({ card }) => card.reps)).toEqual([7]);
});

test("a newer removal of the same position replaces the older one", () => {
    const first = withRemovedCards([], DECK, [position("x", 3), position("y", 1)]);
    const second = withRemovedCards(first, DECK, [position("x", 4, "5 9")]);
    expect(removedCardsOf(second, DECK).map(({ fen, card }) => [fen, card.reps])).toEqual([
        ["y w - - 0 1", 1],
        ["x w - - 5 9", 4],
    ]);
});

test.each([
    ["reset", { ...VERSION, generation: 1 }],
    ["repaired or restored", { ...VERSION, epoch: "e2" }],
])("a %s deck gets no earlier card back", (_name, next) => {
    const cards = withRemovedCards([], DECK, [position("x", 3)]);
    expect(removedCardsOf(cards, removedCardsKey("a", next))).toEqual([]);
});

test("the oldest cards go beyond the limit", () => {
    const many = Array.from({ length: REMOVED_CARDS_LIMIT }, (_, index) => position(index, 1));
    const cards = withRemovedCards(withRemovedCards([], DECK, many), DECK, [position("new", 1)]);
    expect(cards).toHaveLength(REMOVED_CARDS_LIMIT);
    expect(cards[0].position.fen).toBe("1 w - - 0 1");
    expect(cards.at(-1)?.position.fen).toBe("new w - - 0 1");
});
