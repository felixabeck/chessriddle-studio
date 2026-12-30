import {
    type Board,
    Castles,
    Chess,
    type Color,
    IllegalSetup,
    isNormal,
    kingCastlesTo,
    makeSquare,
    type Move,
    type PositionError,
    opposite,
    parseUci,
    type Setup,
    type Square,
    type SquareName,
    squareFile,
    squareRank,
} from "chessops";
import { castlingSide, normalizeMove } from "chessops/chess";
import { chessgroundMove } from "chessops/compat";
import { type FenError, InvalidFen, makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import type { TFunction } from "i18next";

/**
 * Whether two moves are the same move in `position`. Both are normalised first, so a Chess960
 * king-to-rook castle equals the engine's castle written as a king move.
 */
export function isSameMove(position: Chess, a: Move, b: Move): boolean {
    const left = normalizeMove(position, a);
    const right = normalizeMove(position, b);
    return (
        isNormal(left) &&
        isNormal(right) &&
        left.from === right.from &&
        left.to === right.to &&
        left.promotion === right.promotion
    );
}

export function positionFromFen(fen: string): [Chess, null] | [null, FenError | PositionError] {
    const [setup, error] = parseFen(fen).unwrap(
        (v) => [v, null],
        (e) => [null, e],
    );
    if (error) {
        return [null, error];
    }

    return Chess.fromSetup(setup).unwrap(
        (v) => [v, null],
        (e) => [null, e],
    );
}

/**
 * The side to move as the FEN states it, also for a setup chessops rejects as a position (a study
 * fragment without a king, a position with the wrong king in check); `undefined` only when the
 * text is no FEN at all, empty included. Surrounding whitespace, as typed into a field, is ignored.
 */
export function turnFromFen(fen: string): Color | undefined {
    const text = fen.trim();
    if (text === "") return undefined;
    return parseFen(text).unwrap(
        (setup) => setup.turn,
        () => undefined,
    );
}

/**
 * The pieces as the FEN places them, also for a setup chessops rejects as a position; `undefined`
 * only when the text is no FEN.
 */
export function boardFromFen(fen: string): Board | undefined {
    return parseFen(fen).unwrap(
        (setup) => setup.board,
        () => undefined,
    );
}

/**
 * Flip or set the side to move. An en-passant square belongs to the side that
 * just moved, so it is cleared whenever the resulting turn differs from the
 * parsed turn. Passing the current color leaves the position unchanged.
 */
export function swapMove(fen: string, color?: Color) {
    const setup = parseFen(fen).unwrap();
    const parsedTurn = setup.turn;
    if (color) {
        setup.turn = color;
    } else {
        setup.turn = setup.turn === "white" ? "black" : "white";
    }
    if (setup.turn !== parsedTurn) {
        setup.epSquare = undefined;
    }

    return makeFen(setup);
}

/**
 * The FEN with this side to move, through {@link swapMove}. Text that already has it, or that is no
 * FEN, is returned unchanged.
 */
export function withSideToMove(fen: string, side: Color): string {
    const current = turnFromFen(fen);
    return current === undefined || current === side ? fen : swapMove(fen.trim(), side);
}

/**
 * Rewrites an en-passant field to "-" when the native side would reject it, keeping every
 * other byte of the FEN. The test mirrors shakmaty's `EnPassant::from_setup`, which the
 * engine, the game report and the database importer apply: the square is on the mover's
 * sixth rank, an opposing pawn stands in front of it, and both the square and the pawn's
 * origin are empty. chessops' own check omits the empty-square test, so it cannot be reused.
 * A FEN that does not parse is returned unchanged for its caller's own validation.
 */
export function dropInvalidEpSquare(fen: string): string {
    const parsed = parseFen(fen);
    if (parsed.isErr) return fen;
    const { board, turn, epSquare } = parsed.value;
    if (epSquare === undefined) return fen;
    const forward = turn === "white" ? 8 : -8;
    const pushedTo = epSquare - forward;
    const pushedFrom = epSquare + forward;
    const valid =
        squareRank(epSquare) === (turn === "white" ? 5 : 2) &&
        board.pawn.has(pushedTo) &&
        board[opposite(turn)].has(pushedTo) &&
        !board.occupied.has(epSquare) &&
        !board.occupied.has(pushedFrom);
    if (valid) return fen;
    // Same field separators parseFen accepts; the split keeps them at the odd indices, so the
    // fourth field (en passant) is at index 6.
    const EP_FIELD_INDEX = 6;
    const parts = fen.split(/([\s_]+)/);
    parts[EP_FIELD_INDEX] = "-";
    return parts.join("");
}

/**
 * A piece editor must not carry transient game state into a different board.
 * Chessops filters existing castling rights against the edited kings and rooks,
 * preserving valid Chess960 rights without inventing any new ones.
 * En-passant is a consequence of the last move and is therefore cleared.
 */
export function normalizeEditedFen(fen: string): string | null {
    const parsed = parseFen(fen);
    if (parsed.isErr) return null;
    const setup = parsed.value;
    setup.epSquare = undefined;
    setup.castlingRights = Castles.fromSetup(setup).castlingRights;
    return makeFen(setup);
}

export function squareToCoordinates(square: Square, orientation: "white" | "black") {
    let file = squareFile(square) + 1;
    let rank = squareRank(square) + 1;
    if (orientation === "black") {
        file = 9 - file;
        rank = 9 - rank;
    }
    return { file, rank };
}

const chessopsErrorKeys = {
    [IllegalSetup.Empty]: "Errors.EmptyBoard",
    [IllegalSetup.Kings]: "Errors.InvalidKings",
    [IllegalSetup.OppositeCheck]: "Errors.OppositeCheck",
    [IllegalSetup.PawnsOnBackrank]: "Errors.PawnsOnBackrank",
    [InvalidFen.Board]: "Errors.InvalidBoard",
    [InvalidFen.Castling]: "Errors.InvalidCastlingRights",
    [InvalidFen.EpSquare]: "Errors.InvalidEpSquare",
    [InvalidFen.Fen]: "Errors.InvalidFen",
    [InvalidFen.Fullmoves]: "Errors.InvalidFullmoves",
    [InvalidFen.Halfmoves]: "Errors.InvalidHalfmoves",
    [InvalidFen.Pockets]: "Errors.InvalidPockets",
    [InvalidFen.RemainingChecks]: "Errors.InvalidRemainingChecks",
    [InvalidFen.Turn]: "Errors.InvalidTurn",
} as const satisfies Partial<Record<IllegalSetup | InvalidFen, `Errors.${string}`>>;

type ChessopsErrorKey =
    | (typeof chessopsErrorKeys)[keyof typeof chessopsErrorKeys]
    | "Errors.Unknown";

function chessopsErrorKey(error: PositionError | FenError): ChessopsErrorKey {
    return Object.hasOwn(chessopsErrorKeys, error.message)
        ? chessopsErrorKeys[error.message as keyof typeof chessopsErrorKeys]
        : "Errors.Unknown";
}

/** Translates a chessops error through the catalogue. */
export function translateChessopsError(t: TFunction, error: PositionError | FenError): string {
    return t(chessopsErrorKey(error));
}

export function getPiecesCount(pos: Chess) {
    return (
        pos.board.pawn.size() +
        pos.board.knight.size() +
        pos.board.bishop.size() +
        pos.board.rook.size() +
        pos.board.queen.size() +
        pos.board.king.size()
    );
}

export function hasCaptures(pos: Chess) {
    for (const [from, dests] of pos.allDests()) {
        for (const to of dests) {
            if (
                pos.board[opposite(pos.turn)].has(to) ||
                (pos.board.pawn.has(from) && to === pos.epSquare)
            ) {
                return true;
            }
        }
    }
    return false;
}

export function isOp1(pos: Chess) {
    const whitePawns = pos.board.pawn.intersect(pos.board.white);
    const blackPawns = pos.board.pawn.intersect(pos.board.black);

    // Exclude positions where one side has only a king and at most one pawn
    const whiteSize = pos.board.white.size();
    const blackSize = pos.board.black.size();
    if (whiteSize <= 2 && whitePawns.size() === whiteSize - 1) return false;
    if (blackSize <= 2 && blackPawns.size() === blackSize - 1) return false;

    // Check for at least one opposing pair of pawns
    let shifted = whitePawns.shl64(8);
    let squaresInFront = shifted;
    for (let i = 0; i < 4 && shifted.nonEmpty(); i++) {
        shifted = shifted.shl64(8);
        squaresInFront = squaresInFront.union(shifted);
    }
    return squaresInFront.intersects(blackPawns);
}

export function parseSanOrUci(pos: Chess, sanOrUci: string): Move | null {
    const sanParsed = parseSan(pos, sanOrUci);
    if (sanParsed) {
        return sanParsed;
    }

    const uciParsed = parseUci(sanOrUci);
    if (uciParsed && pos.isLegal(uciParsed)) {
        return uciParsed;
    }

    return null;
}

export function getCastlingSquare(setup: Setup, color: "w" | "b", side: "q" | "k") {
    const chessColor = color === "w" ? "white" : "black";
    const castlingSide = side === "q" ? "a" : "h";
    // Keep the referenced rook before considering candidates for enabling a lost right.
    return (
        Castles.fromSetup(setup).rook[chessColor][castlingSide] ??
        Castles.fromSetup({ ...setup, castlingRights: setup.board.rook }).rook[chessColor][
            castlingSide
        ]
    );
}

type MovedNode = { move: Move | null; san: string | null };

/**
 * The square the move that led to a node arrived on. chessops encodes castling as
 * king-takes-rook, so a castling move arrives on the king's destination square instead.
 */
export function lastMoveTarget(node: MovedNode): Square | undefined {
    if (!node.move) return undefined;
    if (isNormal(node.move)) {
        const color = squareRank(node.move.from) === 0 ? "white" : "black";
        if (node.san?.startsWith("O-O-O")) return kingCastlesTo(color, "a");
        if (node.san?.startsWith("O-O")) return kingCastlesTo(color, "h");
    }
    return node.move.to;
}

/** The two squares a board draws for a move: a highlight's, or an arrow's start and end. */
export type MoveSquares = [SquareName, SquareName];

/**
 * Castling is drawn to `target`, the king's destination. In Chess960 the king may stand on it
 * already or right beside it, where that would show no move or an ordinary king's move: there it
 * is drawn to the rook, `move.to` in chessops' encoding. For every other move the two are one.
 */
function drawnSquares(move: Move, target: Square): MoveSquares {
    const [orig] = chessgroundMove(move);
    const targetIsClear =
        isNormal(move) && Math.abs(squareFile(target) - squareFile(move.from)) > 1;
    return [orig, makeSquare(targetIsClear ? target : move.to)];
}

/**
 * The squares a board draws for the move that led to a node, read from its SAN. Where the
 * position before the move is at hand instead, use `moveSquares`.
 */
export function lastMoveSquares(node: MovedNode): MoveSquares | undefined {
    const target = lastMoveTarget(node);
    if (!node.move || target === undefined) return undefined;
    return drawnSquares(node.move, target);
}

/** `move` with castling written as the king's own move (e1g1), however it was entered. */
export function canonicalMove(position: Chess, move: Move): Move {
    const side = castlingSide(position, move);
    return side && isNormal(move)
        ? { from: move.from, to: kingCastlesTo(position.turn, side) }
        : move;
}

/**
 * The squares a board draws for a move played from `position`, which must not have been advanced
 * by the move yet.
 */
export function moveSquares(position: Chess, move: Move): MoveSquares {
    return drawnSquares(move, canonicalMove(position, move).to);
}
