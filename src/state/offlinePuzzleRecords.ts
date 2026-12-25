import type { PracticeAttemptInput } from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { createTabPracticeSessions, ownMovesSan } from "@/utils/coach/tabPracticeSessions";
import { walkUciLine } from "@/utils/uciLine";
import { registerTabDisposer } from "./atoms/tabFamilies";
import type { Puzzle } from "./puzzleSession";

/** How an offline puzzle got its first result, which is the one stored. */
export type PuzzleEnd =
    | { kind: "solved" }
    | { kind: "wrongMove" }
    | { kind: "hint" }
    | { kind: "solution" };

/**
 * The own move of the solution the puzzle was at when it got its result, in SAN: for a wrong move
 * the one it stands in for, for a hint or the solution the next one, for a solved puzzle the first.
 */
function expectedMove(fen: string, solution: readonly string[], end: PuzzleEnd, ownMoves: number) {
    const step = { solved: 0, wrongMove: ownMoves - 1, hint: ownMoves, solution: ownMoves }[
        end.kind
    ];
    return ownMovesSan(fen, solution)[step] ?? null;
}

/** The position after the set-up move `uci` from `fen`; `null` when it cannot be played there. */
function after(fen: string, uci: string | undefined): string | null {
    if (!uci) return null;
    try {
        return walkUciLine(fen, [uci])[1].fen;
    } catch {
        return null;
    }
}

/**
 * The stored attempt of an offline puzzle at its first result (d-20261220-20). A puzzle's first
 * move is the opponent's set-up move: the player answers from the position after it. `played` is
 * the main line on the puzzle's board then after the set-up move, in UCI: what was played, a
 * different mate or the wrong move included. `timeSpent` is the puzzle's time so far. `null`, logged, when the set-up move cannot be played: the puzzle has no
 * position to answer from.
 */
export function offlinePuzzleAttempt(
    puzzle: Puzzle,
    end: PuzzleEnd,
    played: readonly string[],
    timeSpent: number | undefined,
    at: number,
): PracticeAttemptInput | null {
    const [setup, ...solution] = puzzle.moves;
    const fen = after(puzzle.fen, setup);
    if (!fen) {
        warnSafely(`Offline puzzle ${puzzle.id}: its set-up move cannot be played; not recorded`);
        return null;
    }
    const moves = ownMovesSan(fen, played);
    return {
        exercise: `puzzle ${puzzle.id}, rating ${Math.round(puzzle.rating)}`,
        fen,
        result: end.kind === "solved" ? "right" : "wrong",
        expected: expectedMove(fen, solution, end, moves.length),
        moves,
        retries: 0,
        hint: end.kind === "hint",
        solutionShown: end.kind === "solution",
        responseMs: timeSpent ?? 0,
        at,
    };
}

/** The subject of a tab's session: one session per puzzle database name in a tab. */
export const offlinePuzzleSubject = (database: string | undefined) =>
    database ? `Offline puzzles: ${database}` : "Offline puzzles";

/** The offline puzzle tabs' practice sessions; a closed tab ends its own. */
export const offlinePuzzleSessions = createTabPracticeSessions("offlinePuzzles");

registerTabDisposer((tabId) => offlinePuzzleSessions.end(tabId));
