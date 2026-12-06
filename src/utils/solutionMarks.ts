/**
 * How a solved or failed puzzle's notation marks each move, as the ChessRiddle website does:
 * - `correct`: a move the solver entered that was accepted;
 * - `incorrect`: the solver's first wrong move;
 * - `correction`: the right move at the position of that mistake;
 * - `revealed`: a solution move the solver did not enter.
 * The marks describe where a move came from, not a chess judgement, so they never become NAGs.
 */
export type SolutionMark = "correct" | "incorrect" | "correction" | "revealed";

/** Moves keyed by `solutionMarkKey` of their tree path. */
export type SolutionMarks = ReadonlyMap<string, SolutionMark>;

export function solutionMarkKey(path: readonly number[]): string {
    return path.join(",");
}
