import type { Color, Piece, Square } from "chessops";
import { EMPTY_BOARD_FEN, INITIAL_BOARD_FEN, makeFen, parseFen } from "chessops/fen";
import { boardFromFen, normalizeEditedFen } from "@/utils/chessops";

/**
 * The edits of a free board editor (`Board`, `FreeBoardEditor`, `PiecesGrid`). Each `with…` function takes the
 * current FEN and answers the edited one, or `null` when the current FEN or the edit does not parse, so an
 * edit of a broken FEN is ignored instead of thrown. Every answer goes through
 * `normalizeEditedFen`: castling rights follow the board, no en-passant square, the side to move
 * and the counters are kept.
 */

/**
 * Whose pieces move on a board being set up. None while a piece is chosen to be put on it: the
 * click that puts it must not also move a piece selected before.
 */
export function freeEditingColor(chosen: Piece | null | undefined): "both" | undefined {
    return chosen ? undefined : "both";
}

/**
 * The board after a move, a removal or a drop on the board itself, as chessground reports it. A
 * castling right belongs to its rook's square: read again from its letter on the edited board, it
 * would pass to another rook.
 */
export function withEditedBoard(fen: string, boardFen: string): string | null {
    const parsed = parseFen(fen);
    if (parsed.isErr) return null;
    const board = boardFromFen(boardFen);
    if (!board) return null;
    return normalizeEditedFen(makeFen({ ...parsed.value, board }));
}

/** A piece put on `square` (from the pieces grid or by selection), replacing what stood there. */
export function withPlacedPiece(fen: string, square: Square, piece: Piece): string | null {
    const parsed = parseFen(fen);
    if (parsed.isErr) return null;
    const setup = parsed.value;
    setup.board.set(square, piece);
    return normalizeEditedFen(makeFen(setup));
}

/**
 * The starting position or an empty board, keeping the side to move `turn`. All castling rights
 * are offered and `normalizeEditedFen` keeps those the board allows (all four on the starting
 * position, none on the empty board).
 */
export function boardPresetFen(preset: "start" | "empty", turn: Color): string {
    const board = preset === "start" ? INITIAL_BOARD_FEN : EMPTY_BOARD_FEN;
    const fen = `${board} ${turn === "white" ? "w" : "b"} KQkq - 0 1`;
    // Both boards parse; the fallback only satisfies the type.
    return normalizeEditedFen(fen) ?? fen;
}
