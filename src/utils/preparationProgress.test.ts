import { expect, test } from "vitest";
import { MAX_PROGRESS_POSITIONS } from "@/state/savedPreparations";
import { tickKey } from "@/utils/preparationGraph";
import type { PreparationTarget } from "@/utils/preparationRun";
import { getBoardState } from "@/utils/treeReducer";
import { preparationProgress, progressPositions } from "./preparationProgress";

const NOW = Date.UTC(2026, 11, 20);
const E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const D4 = "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1";

test("counts what is trained first, not the common replies that fill the time", () => {
    const target = (boardState: string, tier: number): PreparationTarget => ({
        boardState,
        tier,
        his: tier === 0,
        reach: 1,
        sources: [],
    });
    expect(progressPositions([target("a", 0), target("b", 0), target("c", 1)])).toEqual([
        tickKey("a"),
        tickKey("b"),
    ]);
    const many = Array.from({ length: MAX_PROGRESS_POSITIONS + 1 }, (_, index) =>
        target(String(index), 0),
    );
    expect(progressPositions(many)).toHaveLength(MAX_PROGRESS_POSITIONS);
});

test("progress counts each position reviewed since the start once, whatever deck holds it", () => {
    const position = (fen: string, at: number | null) => ({
        fen,
        card: { last_review: at === null ? undefined : new Date(at) },
    });
    const positions = [E4, D4].map((fen) => tickKey(getBoardState(fen)));
    const entry = { startedAt: NOW, positions };
    expect(
        preparationProgress(entry, [
            [position(E4, NOW + 1), position(D4, NOW - 1)],
            [position(E4, NOW + 2), position(D4, null)],
        ]),
    ).toEqual({ done: 1, total: 2 });
    // A stored card names its day as text.
    expect(
        preparationProgress(entry, [
            [{ fen: D4, card: { last_review: new Date(NOW + 1).toISOString() } }],
        ]),
    ).toEqual({ done: 1, total: 2 });
    // A date that cannot be read is no review.
    expect(preparationProgress(entry, [[{ fen: D4, card: { last_review: "broken" } }]])).toEqual({
        done: 0,
        total: 2,
    });
});
