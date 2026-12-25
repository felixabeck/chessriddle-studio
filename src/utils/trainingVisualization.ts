import type { Color, Move, Role, Square } from "chessops";
import { makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import type { PracticeAnnounced, TrainingGame, TrainingMode, TrainingPuzzleType } from "@/bindings";
import { defaultTree } from "./treeReducer";
import { canonicalMove } from "./chessops";
import { uciPosition } from "./uciLine";

/** The puzzle types whose position the solver has to see in the mind. */
export type VisualizationType = Extract<
    TrainingPuzzleType,
    "preMoves" | "pieceless" | "openingBlunder"
>;

export function visualizationType(
    kind: TrainingPuzzleType | TrainingMode | null | undefined,
): VisualizationType | null {
    return kind === "preMoves" || kind === "pieceless" || kind === "openingBlunder" ? kind : null;
}

/** `fen` without its pieces, as a pieceless puzzle shows it: no legal position, only a board. */
export function emptyBoardFen(fen: string): string {
    return ["8/8/8/8/8/8/8/8", ...fen.split(" ").slice(1)].join(" ");
}

/** One position of a puzzle's game; its index is the half-move it stands after, 0 the start. */
export type TrainingGameStep = { fen: string; san: string; move: Move | null };

/** The positions of `moves` (SAN) from the initial position, or an error for an illegal move. */
export function trainingGameSteps(moves: readonly string[]): TrainingGameStep[] {
    const start = defaultTree().root.fen;
    const pos = uciPosition(start);
    const steps: TrainingGameStep[] = [{ fen: start, san: "", move: null }];
    for (const san of moves) {
        const parsed = parseSan(pos, san);
        if (!parsed) throw new Error("Illegal move in the puzzle's game");
        const move = canonicalMove(pos, parsed);
        pos.play(parsed);
        steps.push({ fen: makeFen(pos.toSetup()), san, move });
    }
    return steps;
}

/** The half-move the announced moves of a pre-moves puzzle start after: the last `count` moves. */
export function announcedFrom(steps: readonly TrainingGameStep[], count: number): number {
    return Math.max(0, steps.length - 1 - count);
}

/** The announced moves with the position they start from, as the Coach's record keeps them. */
export function announcedMoves(
    steps: readonly TrainingGameStep[],
    count: number,
): PracticeAnnounced {
    const from = announcedFrom(steps, count);
    return { from: steps[from].fen, moves: steps.slice(from + 1).map(({ san }) => san) };
}

/**
 * How many half-moves of an opening the solver sees and can choose: the chosen length in full
 * moves, but never less than the blunder, which must stay reachable.
 */
export function openingLimit(game: TrainingGame, openingMoves: number): number {
    return Math.min(game.moves.length, Math.max(openingMoves * 2, game.ply));
}

/** "6...Nxe4": half-move `ply` (from 1) with its number in the game. */
export function numberedMove(ply: number, san: string): string {
    return `${Math.ceil(ply / 2)}${ply % 2 === 1 ? "." : "..."}${san}`;
}

const ROLE_ORDER: readonly Role[] = ["king", "queen", "rook", "bishop", "knight", "pawn"];

/** The pieces of each side in the order players read a position: king first, pawns last. */
export function pieceList(fen: string): Record<Color, { role: Role; square: Square }[]> {
    const { board } = uciPosition(fen);
    const list = (color: Color) =>
        ROLE_ORDER.flatMap((role) =>
            [...board.pieces(color, role)].map((square) => ({ role, square })),
        );
    return { white: list("white"), black: list("black") };
}
