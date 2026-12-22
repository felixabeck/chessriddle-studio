import {
    getTranspositionTarget,
    isSameLine,
    type FileChapterOccurrence,
    type OpenChapterOccurrence,
    type OpenMoveLine,
} from "@/state/transpositionTarget";

// Apart from `transpositionTarget.ts`, which the start-up code loads: only the notation needs this.

/** Another game of the file that holds a move's position; one entry per game. */
export type GameWithPosition = Pick<
    FileChapterOccurrence,
    "chapter" | "chapterName" | "path" | "date" | "result"
>;

/** Every place a transposition marker can lead to when the position is in several. */
export type TranspositionChoices = {
    /** The jump within the open game, when the position is on another line of it too. */
    openPath?: number[];
    /** Games that reach the position by other moves, by game number. */
    otherOrder: GameWithPosition[];
    /** Games that reach it by the same moves as the open one, by game number. */
    sameMoves: GameWithPosition[];
};

/**
 * All places with the position of `move`, for a marker that has more than one: the open game's
 * jump and each other game once. Of several occurrences in one game it takes a transposition first,
 * then one that goes on.
 * Undefined when the marker has a single place to go, or when no other game transposes: a
 * transposition within the open game stays a plain jump.
 */
export function getTranspositionChoices(
    move: OpenMoveLine,
    openOccurrences: readonly OpenChapterOccurrence[],
    fileOccurrences: readonly FileChapterOccurrence[],
): TranspositionChoices | undefined {
    if (move.path.length === 0) return undefined;
    const best = new Map<number, FileChapterOccurrence>();
    const isBetter = (a: FileChapterOccurrence, b: FileChapterOccurrence) => {
        const aSameLine = isSameLine(move, a);
        if (aSameLine !== isSameLine(move, b)) return !aSameLine;
        return a.hasContinuation && !b.hasContinuation;
    };
    for (const occurrence of fileOccurrences) {
        if (occurrence.chapter === move.chapter) continue;
        const known = best.get(occurrence.chapter);
        if (!known || isBetter(occurrence, known)) best.set(occurrence.chapter, occurrence);
    }
    const games = [...best.values()].sort((a, b) => a.chapter - b.chapter);
    const otherOrder = games.filter((game) => !isSameLine(move, game));
    if (otherOrder.length === 0) return undefined;
    const openTarget = getTranspositionTarget(move, openOccurrences);
    if (games.length === 1 && !openTarget) return undefined;
    return {
        ...(openTarget ? { openPath: openTarget.path } : {}),
        otherOrder,
        sameMoves: games.filter((game) => isSameLine(move, game)),
    };
}
