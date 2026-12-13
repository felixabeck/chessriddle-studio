import { createEmptyCard, type Card } from "ts-fsrs";
import { expect, test } from "vitest";
import { lex } from "@/state/tests/lexPgn";
import { parseValidGameTokens } from "./chess";
import type { Position } from "./practicePosition";
import { carryPracticeProgress } from "./repertoireCombine";
import { getBoardState, type TreeState } from "./treeReducer";

function game(pgn: string): TreeState {
    const parsed = parseValidGameTokens(lex(pgn));
    if (!parsed) throw new Error(`unparsable fixture: ${pgn}`);
    return parsed;
}

function card(lastReview: string | undefined, reps: number): Card {
    const base = createEmptyCard(new Date("2026-01-01T00:00:00Z"));
    return { ...base, reps, ...(lastReview ? { last_review: new Date(lastReview) } : {}) };
}

test("each card carries the most recently reviewed source schedule of its position", () => {
    const after = (pgn: string) => {
        const tree = game(pgn);
        let node = tree.root;
        while (node.children[0]) node = node.children[0];
        return node.fen;
    };
    const e4 = after("1. e4 e5 *");
    const d4 = after("1. d4 d5 *");
    const c4 = after("1. c4 e5 *");
    const fresh = (fen: string): Position => ({ fen, answer: "x", card: card(undefined, 0) });
    const reviewed = (fen: string, at: string, reps: number): Position => ({
        fen,
        answer: "y",
        card: card(at, reps),
    });
    // Stored decks are JSON: a date may arrive as a string.
    const stored = (position: Position) => JSON.parse(JSON.stringify(position)) as Position;
    const result = carryPracticeProgress(
        [fresh(e4), fresh(d4), fresh(c4)],
        [
            [reviewed(e4, "2026-03-01T00:00:00Z", 3), reviewed(d4, "2026-02-01T00:00:00Z", 1)],
            [stored(reviewed(e4, "2026-04-01T00:00:00Z", 7)), fresh(c4)],
        ],
    );
    expect(result.carried).toBe(2);
    const byBoard = new Map(result.positions.map((p) => [getBoardState(p.fen), p]));
    expect(byBoard.get(getBoardState(e4))?.card.reps).toBe(7);
    expect(byBoard.get(getBoardState(d4))?.card.reps).toBe(1);
    // Never reviewed anywhere: stays new, and the new tree's answer is kept.
    expect(byBoard.get(getBoardState(c4))?.card.reps).toBe(0);
    expect(result.positions.every((p) => p.answer === "x")).toBe(true);
});
