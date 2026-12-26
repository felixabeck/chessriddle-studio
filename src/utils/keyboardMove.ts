import { charToRole, makeSquare, makeUci, type Move, parseSquare } from "chessops";
import type { Chess } from "chessops/chess";
import { parseSan } from "chessops/san";
import { parseSanOrUci, positionFromFen } from "./chessops";
import {
    ENGLISH_PIECE_LETTERS,
    type MoveNotationType,
    type PieceLetters,
    type SanPiece,
} from "./moveNotation";

/** The piece written at the start of `text` in `letters`, upper or lower case. */
function leadingPiece(
    text: string,
    letters: PieceLetters,
): { piece: SanPiece; rest: string } | undefined {
    let found: { piece: SanPiece; rest: string } | undefined;
    for (const [piece, letter] of Object.entries(letters) as [SanPiece, string][]) {
        const start = text.slice(0, letter.length);
        const rest = text.slice(letter.length);
        // The longest letter wins: the Russian king "Кр" starts with the knight "К".
        if (
            start.toLowerCase() === letter.toLowerCase() &&
            (!found || rest.length < found.rest.length)
        ) {
            found = { piece, rest };
        }
    }
    return found;
}

/**
 * Typed text as a pawn move for the SAN parser: a promotion piece written in `letters` becomes the
 * English one, other text stays as it is. Null when it does not start with a file, as pawn moves do.
 */
function readPawnSan(text: string, letters: PieceLetters): string | null {
    if (!/^[a-h]/.test(text)) return null;
    const promotion = /^(.*[a-h][18])=?(\p{L}+[+#]?)$/u.exec(text);
    const promoted = promotion && leadingPiece(promotion[2], letters);
    return promoted ? `${promotion[1]}=${promoted.piece}${promoted.rest}` : text;
}

/** English SAN of a typed piece move whose piece is written in `letters`. */
function readPieceSan(text: string, letters: PieceLetters): string | null {
    const lead = leadingPiece(text, letters);
    return lead ? `${lead.piece}${lead.rest}` : null;
}

/** A complete UCI move, whose promotion letter is the engine's and never the app language's. */
const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
/** A move written with both squares, whose first file is no piece letter ("b1-d3" is no bishop). */
const TWO_SQUARES = /^[a-h][1-8][-x]?[a-h][1-8]/;

/** The move `san` names, "ambiguous" when more than one piece it may mean can go there, else null. */
function readTypedSan(pos: Chess, san: string | null): Move | "ambiguous" | null {
    if (san === null) return null;
    const move = parseSan(pos, san);
    if (move) return move;
    // parseSan answers the same for no piece and for several, so count the ones it could mean.
    const parts = /^([KQRBN])([a-h]?)([1-8]?)[-x]?([a-h][1-8])[+#]?$/.exec(san);
    if (!parts) return null;
    const [, piece, file, rank, target] = parts;
    const role = charToRole(piece);
    const to = parseSquare(target);
    if (!role || to === undefined) return null;
    let fits = 0;
    for (const from of pos.board.pieces(pos.turn, role)) {
        const name = makeSquare(from);
        if (name.startsWith(file) && name.endsWith(rank) && pos.dests(from).has(to)) fits += 1;
    }
    // One fit is a king on its rook's square, which is how chessops writes castling.
    return fits > 1 ? "ambiguous" : null;
}

/**
 * The legal move the user typed at `fen`: squares ("g1f3"), castling, or SAN with English piece
 * letters or `localLetters`, the app language's. Pawn moves are read before piece moves. Where the
 * two letter sets name different moves, `notation` decides; figurines name no letters, so there the
 * answer is "ambiguous", as it is when the letters fit several pieces. Null is no legal move.
 */
export function parseKeyboardMove(
    text: string,
    fen: string,
    notation: MoveNotationType = "english",
    localLetters: PieceLetters = ENGLISH_PIECE_LETTERS,
): Move | "ambiguous" | null {
    const [pos] = positionFromFen(fen);
    if (!pos) return null;

    // Castling: O, o, or 0 with optional hyphens
    if (/^[oO0]-?[oO0]-?[oO0][+#]?$/.test(text)) return parseSan(pos, "O-O-O") ?? null;
    if (/^[oO0]-?[oO0][+#]?$/.test(text)) return parseSan(pos, "O-O") ?? null;
    if (UCI_MOVE.test(text)) return parseSanOrUci(pos, text);

    const readers = TWO_SQUARES.test(text) ? [readPawnSan] : [readPawnSan, readPieceSan];
    for (const read of readers) {
        const english = readTypedSan(pos, read(text, ENGLISH_PIECE_LETTERS));
        const local = readTypedSan(pos, read(text, localLetters));
        if (!english || !local) {
            const only = english ?? local;
            if (only) return only;
            continue;
        }
        if (
            english !== "ambiguous" &&
            local !== "ambiguous" &&
            makeUci(english) === makeUci(local)
        ) {
            return english;
        }
        if (notation === "symbols") return "ambiguous";
        return notation === "letters" ? local : english;
    }
    return null;
}
