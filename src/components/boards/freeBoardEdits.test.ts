import { parseSquare } from "chessops";
import { describe, expect, test } from "vitest";
import { boardPresetFen, withEditedBoard, withPlacedPiece } from "./freeBoardEdits";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

describe("free board edits", () => {
    test("a moved or removed piece keeps the side to move and the counters, and castling follows the board", () => {
        // The h1 rook leaves: White may no longer castle short.
        expect(
            withEditedBoard(
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 3 12",
                "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN1",
            ),
        ).toBe("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN1 b Qkq - 3 12");
        // An en-passant square never survives an edit.
        expect(withEditedBoard("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "4k3/8/8/3pP3/8/8/8/3K4")).toBe(
            "4k3/8/8/3pP3/8/8/8/3K4 w - - 0 1",
        );
    });

    test.each([
        ["moves off its square", "R3K2R w KQ", "1R2K2R", "K"],
        ["moves off a square named by its file", "R3K2R w A", "1R2K2R", "-"],
        ["moves toward the king", "3K1R1R w H", "3K1RR1", "-"],
        ["gets another rook outside it", "R3K1R1 w G", "R3K1RR", "G"],
    ])(
        "a castling right never passes to another rook when its rook %s",
        (_name, before, after, rights) => {
            const rows = "4k3/8/8/8/8/8/8/";
            expect(withEditedBoard(`${rows}${before} - 0 1`, `${rows}${after}`)).toBe(
                `${rows}${after} w ${rights} - 0 1`,
            );
        },
    );

    test("a placed piece replaces what stood on the square", () => {
        expect(withPlacedPiece(START, parseSquare("e2")!, { role: "queen", color: "black" })).toBe(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPqPPP/RNBQKBNR w KQkq - 0 1",
        );
    });

    test("an edit of a FEN that does not parse is ignored, never thrown", () => {
        expect(withEditedBoard("not a fen", "8/8/8/8/8/8/8/8")).toBeNull();
        expect(withEditedBoard(START, "not a board")).toBeNull();
        expect(
            withPlacedPiece("not a fen", parseSquare("e4")!, { role: "pawn", color: "white" }),
        ).toBeNull();
    });

    test("the starting position and the empty board keep the side to move", () => {
        expect(boardPresetFen("start", "white")).toBe(START);
        expect(boardPresetFen("start", "black")).toBe(
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1",
        );
        expect(boardPresetFen("empty", "black")).toBe("8/8/8/8/8/8/8/8 b - - 0 1");
    });
});
