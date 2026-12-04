import type { Color, Piece, Square } from "chessops";
import { EMPTY_BOARD_FEN, INITIAL_BOARD_FEN, makeFen, parseFen } from "chessops/fen";
import { normalizeEditedFen } from "@/utils/chessops";

/**
 * The edits of a free board editor (`FreeBoardEditor`, `PiecesGrid`): each takes the current FEN
 * and answers the edited one, or `null` when the current FEN or the edit does not parse, so an
 * edit of a broken FEN is ignored instead of thrown. Every answer goes through
 * `normalizeEditedFen`: castling rights follow the board, no en-passant square, the side to move
 * and the counters are kept.
 */

/** The board after a move, a removal or a drop on the board itself, as chessground reports it. */
export function withEditedBoard(fen: string, boardFen: string): string | null {
    const parsed = parseFen(fen);
    if (parsed.isErr) return null;
    const rest = makeFen(parsed.value).split(" ").slice(1).join(" ");
    return normalizeEditedFen(`${boardFen} ${rest}`);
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
