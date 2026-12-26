import { makeUci } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import { describe, expect, test } from "vitest";
import { supportedLocales } from "@/i18n";
import { parseKeyboardMove } from "../keyboardMove";
import { localePieceLetters, MOVE_NOTATION_TYPES, type MoveNotationType } from "../moveNotation";

/** White king g1, rook a1: both can go to f1. */
const KING_OR_ROOK = "6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1";

function read(text: string, fen: string, language: string, notation: MoveNotationType = "symbols") {
    const move = parseKeyboardMove(text, fen, notation, localePieceLetters(language));
    return move === null || move === "ambiguous" ? move : makeUci(move);
}

describe("typed moves in the app language's piece letters", () => {
    test.each([
        ["Sf3", "de-DE", "g1f3"],
        ["sf3", "de-DE", "g1f3"],
        ["Cf3", "fr-FR", "g1f3"],
        ["Pf3", "nl-NL", "g1f3"],
        ["Кf3", "ru-RU", "g1f3"],
        ["кf3", "uk-UA", "g1f3"],
    ])("%s in %s is %s, whatever the notation setting", (text, language, uci) => {
        for (const notation of MOVE_NOTATION_TYPES) {
            expect(read(text, INITIAL_FEN, language, notation)).toBe(uci);
        }
    });

    test("a language's letters are not read in another language", () => {
        expect(read("Sf3", INITIAL_FEN, "fr-FR")).toBeNull();
        expect(read("Sf3", INITIAL_FEN, "en-US")).toBeNull();
    });

    test("the two-letter Russian king is not read as a knight", () => {
        expect(read("Крf1", KING_OR_ROOK, "ru-RU")).toBe("g1f1");
        expect(read("крf1", KING_OR_ROOK, "ru-RU")).toBe("g1f1");
        expect(read("Лf1", KING_OR_ROOK, "ru-RU")).toBe("a1f1");
    });

    test.each([
        ["cf3", "fr-FR", "g1f3"],
        ["ac4", "it-IT", "f1c4"],
        ["dh5", "de-DE", "d1h5"],
        ["bc4", "en-US", "f1c4"],
    ])("the lowercase piece %s in %s is read after the pawn move", (text, language, uci) => {
        const afterE4E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
        expect(read(text, afterE4E5, language)).toBe(uci);
    });

    test.each([...supportedLocales])(
        "English letters, squares, castling and pawn moves stay readable in %s",
        (language) => {
            const castling = "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1";
            // A pawn takes on c3; a bishop could take there too.
            const pawnTakes = "4k3/8/8/8/8/2n5/1P6/B3K3 w - - 0 1";
            for (const notation of MOVE_NOTATION_TYPES) {
                expect(read("Nf3", INITIAL_FEN, language, notation)).toBe("g1f3");
                expect(read("e2e4", INITIAL_FEN, language, notation)).toBe("e2e4");
                expect(read("g1f3", INITIAL_FEN, language, notation)).toBe("g1f3");
                expect(read("O-O", castling, language, notation)).toBe("e1h1");
                expect(read("O-O+", castling, language, notation)).toBe("e1h1");
                expect(read("0-0-0", castling, language, notation)).toBe("e1a1");
                expect(read("O-O-O#", castling, language, notation)).toBe("e1a1");
                expect(read("bxc3", pawnTakes, language, notation)).toBe("b2c3");
            }
        },
    );
});

describe("a letter that names two pieces", () => {
    test.each(["fr-FR", "es-ES", "it-IT", "pt-PT"])(
        "Rf1 in %s follows the notation setting",
        (language) => {
            expect(read("Rf1", KING_OR_ROOK, language, "letters")).toBe("g1f1");
            expect(read("Rf1", KING_OR_ROOK, language, "english")).toBe("a1f1");
            expect(read("Rf1", KING_OR_ROOK, language, "symbols")).toBe("ambiguous");
            // Only the rook reaches b1, only the king h1.
            expect(read("Rb1", KING_OR_ROOK, language, "symbols")).toBe("a1b1");
            expect(read("Rh1", KING_OR_ROOK, language, "symbols")).toBe("g1h1");
        },
    );

    test("a reading that fits two pieces still counts as a reading", () => {
        // Both rooks reach f2, and so does the king.
        const twoRooks = "4k3/8/8/8/8/5R2/R7/6K1 w - - 0 1";
        expect(read("Rf2", twoRooks, "fr-FR", "letters")).toBe("g1f2");
        expect(read("Rf2", twoRooks, "fr-FR", "english")).toBe("ambiguous");
        expect(read("Rf2", twoRooks, "fr-FR", "symbols")).toBe("ambiguous");
        // Indonesian K is the knight: two of them reach d2, and so does the king.
        const twoKnights = "4k3/8/8/8/8/1N3N2/8/4K3 w - - 0 1";
        expect(read("Kd2", twoKnights, "id-ID", "letters")).toBe("ambiguous");
        expect(read("Kd2", twoKnights, "id-ID", "english")).toBe("e1d2");
        // One letter set alone fits two pieces.
        expect(read("Sd2", twoKnights, "de-DE", "letters")).toBe("ambiguous");
        expect(read("Nd2", twoKnights, "en-US", "symbols")).toBe("ambiguous");
        expect(read("Nd3", twoKnights, "en-US", "symbols")).toBeNull();
    });

    test("a named file or rank rules out the pieces that do not stand there", () => {
        const twoRooks = "4k3/8/8/8/8/5R2/R7/6K1 w - - 0 1";
        const twoKnights = "4k3/8/8/8/8/1N3N2/8/4K3 w - - 0 1";
        for (const notation of MOVE_NOTATION_TYPES) {
            expect(read("Raf2", twoRooks, "fr-FR", notation)).toBe("a2f2");
            expect(read("R3f2", twoRooks, "fr-FR", notation)).toBe("f3f2");
            expect(read("Rg1f2", twoRooks, "fr-FR", notation)).toBe("g1f2");
            expect(read("Kbd2", twoKnights, "id-ID", notation)).toBe("b3d2");
            expect(read("Ked2", twoKnights, "id-ID", notation)).toBe("e1d2");
            expect(read("R1f2", twoRooks, "fr-FR", notation)).toBe("g1f2");
            expect(read("Rbf2", twoRooks, "fr-FR", notation)).toBeNull();
        }
        // Both rooks stand on the named rank.
        expect(read("R3d3", "4k3/8/8/8/8/R6R/8/4K3 w - - 0 1", "en-US")).toBe("ambiguous");
    });

    test("a king typed onto its own rook is no move, although chessops castles that way", () => {
        const castling = "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1";
        for (const notation of MOVE_NOTATION_TYPES) {
            expect(read("Kh1", castling, "en-US", notation)).toBeNull();
            expect(read("Ke1a1", castling, "de-DE", notation)).toBeNull();
            expect(read("Rh1", castling, "fr-FR", notation)).toBeNull();
        }
    });
});

describe("promotion", () => {
    const promotes = "7k/P7/8/8/8/8/8/4K3 w - - 0 1";

    test("the promotion piece is read in the language's letters", () => {
        expect(read("a8=D", promotes, "de-DE")).toBe("a7a8q");
        expect(read("a8D+", promotes, "de-DE")).toBe("a7a8q");
        expect(read("a7a8S", promotes, "de-DE")).toBe("a7a8n");
        expect(read("a8=Ф", promotes, "ru-RU")).toBe("a7a8q");
        expect(read("a8=Q", promotes, "de-DE")).toBe("a7a8q");
        // The French R is the king, which no pawn becomes.
        expect(read("a8=R", promotes, "fr-FR")).toBe("a7a8r");
    });

    test("a promotion letter that names two pieces follows the notation setting", () => {
        // Indonesian B is the rook.
        expect(read("a8=B", promotes, "id-ID", "letters")).toBe("a7a8r");
        expect(read("a8=B", promotes, "id-ID", "english")).toBe("a7a8b");
        expect(read("a8=B", promotes, "id-ID", "symbols")).toBe("ambiguous");
        for (const text of ["a7a8=B", "a7a8B", "a7-a8=B+"]) {
            expect(read(text, promotes, "id-ID", "letters")).toBe("a7a8r");
            expect(read(text, promotes, "id-ID", "english")).toBe("a7a8b");
            expect(read(text, promotes, "id-ID", "symbols")).toBe("ambiguous");
        }
        // UCI has its own letters.
        expect(read("a7a8b", promotes, "id-ID", "letters")).toBe("a7a8b");
    });
});

test("two squares never become a piece move of the first file's letter", () => {
    // The knight cannot go b1-d3; the bishop on f1 can.
    const fen = "4k3/8/8/8/8/8/8/1N2KB2 w - - 0 1";
    expect(read("b1d3", fen, "en-US")).toBeNull();
    expect(read("b1-d3", fen, "en-US")).toBeNull();
    expect(read("b1xd3", fen, "en-US")).toBeNull();
    // Italian "a" is the bishop.
    expect(read("a1d3", fen, "it-IT")).toBeNull();
    expect(read("Bd3", fen, "en-US")).toBe("f1d3");
});
