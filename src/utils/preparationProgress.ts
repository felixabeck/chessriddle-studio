import { MAX_PROGRESS_POSITIONS, type SavedPreparation } from "@/state/savedPreparations";
import { tickKey } from "@/utils/preparationGraph";
import type { PreparationTarget } from "@/utils/preparationRun";
import { getBoardState } from "@/utils/treeReducer";

/**
 * The positions a preparation's progress counts: what it trains first, so the common replies that
 * only fill the remaining time do not. Likeliest first, as digests.
 */
export function progressPositions(targets: readonly PreparationTarget[]): string[] {
    return targets
        .filter((target) => target.tier === 0)
        .slice(0, MAX_PROGRESS_POSITIONS)
        .map((target) => tickKey(target.boardState));
}

type ReviewedPosition = { fen: string; card: { last_review?: Date | string | null } };

/**
 * How many of the entry's positions were reviewed since it began, in any of the decks, so a review
 * made outside the preparation counts too. Reviewed positions are few, so only theirs are hashed.
 */
export function preparationProgress(
    entry: Pick<SavedPreparation, "startedAt" | "positions">,
    decks: Iterable<readonly ReviewedPosition[]>,
): { done: number; total: number } {
    const wanted = new Set(entry.positions);
    const done = new Set<string>();
    for (const deck of decks) {
        for (const { fen, card } of deck) {
            // An unreadable date is no review.
            if (!card.last_review || !(new Date(card.last_review).getTime() >= entry.startedAt))
                continue;
            const key = tickKey(getBoardState(fen));
            if (wanted.has(key)) done.add(key);
        }
    }
    return { done: done.size, total: wanted.size };
}
