import type { NormalizedGame } from "@/bindings";
import { type NumberedMove, numberMoves } from "@/utils/format";
import { gameMainline } from "@/utils/gameMainline";
import { getBoardState, normalizeFen, rootHalfMoves } from "@/utils/treeReducer";

const PREVIEW_MAX_PLIES = 8;

export type GameNotationPart = NumberedMove;

export type GameNotationPreview = {
    preview: GameNotationPart[];
    full: GameNotationPart[];
    hasMore: boolean;
};

const EMPTY_NOTATION: GameNotationPreview = {
    preview: [],
    full: [],
    hasMore: false,
};

/**
 * Extracts the mainline continuation of `game` from `targetFen` (or from `game.fen` when
 * `targetFen` is absent or not reached in the legal prefix), returning up to 8 preview plies and
 * the full continuation for hover display. Returns an empty preview when `game.fen` is invalid,
 * no legal moves follow, or `targetFen` matches the game's final position.
 */
export function gameNotationPreview(
    game: Pick<NormalizedGame, "fen" | "moves">,
    targetFen?: string,
): GameNotationPreview {
    if (!game.moves?.trim()) return EMPTY_NOTATION;
    const mainline = gameMainline(game);
    if (!mainline) return EMPTY_NOTATION;
    const { startFen, startBoardState, steps } = mainline;

    const startHalfMoves = rootHalfMoves(startFen);
    const targetBoardState =
        targetFen !== undefined ? getBoardState(normalizeFen(targetFen)) : undefined;

    let anchorIndex =
        targetBoardState !== undefined && startBoardState === targetBoardState ? 0 : -1;
    if (targetBoardState !== undefined && anchorIndex === -1) {
        const reached = steps.findIndex((step) => step.boardState === targetBoardState);
        if (reached !== -1) anchorIndex = reached + 1;
    }
    const moves = steps.map((step) => step.san);

    if (moves.length === 0) return EMPTY_NOTATION;

    const startIndex = targetBoardState !== undefined && anchorIndex !== -1 ? anchorIndex : 0;
    const continuation = moves.slice(startIndex);
    if (continuation.length === 0) return EMPTY_NOTATION;

    const full = numberMoves(continuation, startHalfMoves + startIndex);
    const preview = full.slice(0, PREVIEW_MAX_PLIES);
    return {
        preview,
        full,
        hasMore: full.length > PREVIEW_MAX_PLIES,
    };
}
