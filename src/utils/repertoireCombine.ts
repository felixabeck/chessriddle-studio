import { latestReviewedCards, type Position } from "./practicePosition";
import { getBoardState } from "./treeReducer";

/**
 * Combining repertoire files (f-20261212-08, C7): the new file's games are the chosen files'
 * chapters, so the only thing to compute here is the practice schedule each card carries.
 */

/**
 * The deck of the combined file: for every card of `positions` (built from its games), the
 * schedule of the source card of the same position that was reviewed most recently; a position no
 * source has reviewed stays new. Review logs are not part of a deck and are not copied.
 */
export function carryPracticeProgress(
    positions: readonly Position[],
    sources: readonly (readonly Position[])[],
): { positions: Position[]; carried: number } {
    const latest = latestReviewedCards(sources);
    let carried = 0;
    const carriedPositions = positions.map((position) => {
        const source = latest.get(getBoardState(position.fen));
        if (!source) return position;
        carried += 1;
        return { ...position, card: { ...source.card } };
    });
    return { positions: carriedPositions, carried };
}
