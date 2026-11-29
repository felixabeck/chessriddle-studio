/** Maximum mainline moves before a takeaway (G1 bound; mirrored by `GAME_NOTE_MAX_MOVES_BEFORE`). */
export const GAME_NOTE_MAX_TAKEAWAY_MOVES_BEFORE = 5_000;

/**
 * Shared visibility predicate for entry points that attach a takeaway to a move (Review panel
 * "Note" and move context menu "Add takeaway"): analysis board, mainline path (`[0, ..., 0]`),
 * and within the 5,000-moves bound.
 */
export function canAddTakeawayForMove(
    tabType: string | undefined,
    path: readonly number[],
): boolean {
    return (
        tabType === "analysis" &&
        path.length > 0 &&
        path.length - 1 <= GAME_NOTE_MAX_TAKEAWAY_MOVES_BEFORE &&
        path.every((index) => index === 0)
    );
}
