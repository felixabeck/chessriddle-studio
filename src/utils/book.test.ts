import { describe, expect, test } from "vitest";
import type { BookMoveNode } from "@/bindings";
import {
    bookMovesPgn,
    castlingOf,
    dialogFen,
    dragArea,
    effectivePage,
    hasCastlingRight,
    needsNextPage,
    placementOf,
    positionProblem,
    presetCastling,
    turnedDialogFen,
    turnedPlacement,
    withCastlingRight,
} from "./book";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

describe("turning the board", () => {
    test("a 180° turn swaps a8 with h1 and is its own inverse", () => {
        expect(turnedPlacement("k7/8/8/8/8/8/8/7K")).toBe("K7/8/8/8/8/8/8/7k");
        expect(turnedPlacement("r6k/8/8/8/8/8/8/K7")).toBe("7K/8/8/8/8/8/8/k6r");
        expect(turnedPlacement(turnedPlacement(START))).toBe(START);
    });

    test("turning presets castling again for the turned placement", () => {
        // Printed from Black's side: the kings stand on d1/d8 as recognised.
        const printed = turnedPlacement("r3k2r/8/8/8/8/8/8/R3K2R");
        expect(presetCastling(printed)).toBe("-");
        const fen = dialogFen(printed, null, "-");
        expect(castlingOf(turnedDialogFen(fen, null))).toBe("KQkq");
        // A right whose rook left its square is dropped on the turn.
        const moved = dialogFen(turnedPlacement("r3k3/8/8/8/8/8/8/R3K1R1"), "white", "KQkq");
        expect(castlingOf(turnedDialogFen(moved, "white"))).toBe("Qq");
    });
});

describe("castling", () => {
    test("presets a right for every king and rook on their home squares", () => {
        expect(presetCastling(START)).toBe("KQkq");
        expect(presetCastling("r3k3/8/8/8/8/8/8/4K2R")).toBe("Kq");
        expect(presetCastling("8/8/8/8/8/8/8/8")).toBe("-");
    });

    test("one right can be switched and read back", () => {
        const fen = dialogFen("r3k2r/8/8/8/8/8/8/R3K2R", "white", "-");
        expect(hasCastlingRight(fen, "w", "k")).toBe(false);
        const withKingside = withCastlingRight(fen, "w", "k", true);
        expect(hasCastlingRight(withKingside, "w", "k")).toBe(true);
        expect(hasCastlingRight(withKingside, "b", "q")).toBe(false);
    });
});

describe("position problems", () => {
    test("before a side is chosen only problems that hold for either side are shown", () => {
        // Black is in check: fine with Black to move, wrong with White to move.
        const blackInCheck = dialogFen("4k3/4Q3/4K3/8/8/8/8/8", null, "-");
        expect(positionProblem(blackInCheck, null)).toBeNull();
        expect(positionProblem(blackInCheck, "black")).toBeNull();
        expect(positionProblem(blackInCheck, "white")).toBe("oppositeCheck");
        // A missing king is wrong whoever is to move.
        const noBlackKing = dialogFen("8/8/8/8/8/8/8/4K3", null, "-");
        expect(positionProblem(noBlackKing, null)).toBe("kings");
        const backRankPawn = dialogFen("P3k3/8/8/8/8/8/8/4K3", null, "-");
        expect(positionProblem(backRankPawn, null)).toBe("backRankPawns");
    });

    test("the dialog FEN keeps White as the placeholder turn", () => {
        expect(dialogFen(START, null, "KQkq")).toBe(`${START} w KQkq - 0 1`);
        expect(dialogFen(START, "black", "")).toBe(`${START} b - - 0 1`);
        expect(placementOf(`${START} b - - 0 1`)).toBe(START);
    });
});

describe("pages and boxes", () => {
    test("the effective page stays inside the book", () => {
        expect(effectivePage(5, 10)).toBe(5);
        expect(effectivePage(50, 10)).toBe(10);
        expect(effectivePage(0, 10)).toBe(1);
        expect(effectivePage(3, 0)).toBe(1);
    });

    test("a drag becomes a page box in units, too small a drag none", () => {
        expect(dragArea({ x: 300, y: 400 }, { x: 100, y: 100 }, 1000, 1000)).toEqual({
            x0: 100,
            y0: 100,
            x1: 300,
            y1: 400,
        });
        expect(dragArea({ x: 10, y: 10 }, { x: 20, y: 20 }, 1000, 1000)).toBeNull();
        expect(dragArea({ x: -50, y: 0 }, { x: 2000, y: 500 }, 1000, 1000)).toEqual({
            x0: 0,
            y0: 0,
            x1: 1000,
            y1: 500,
        });
        expect(dragArea({ x: 0, y: 0 }, { x: 10, y: 10 }, 0, 100)).toBeNull();
    });
});

describe("the book's moves", () => {
    const unclear = (moves: string) => `Unclear in the book: ${moves}`;
    const node = (san: string, more: Partial<BookMoveNode> = {}): BookMoveNode => ({
        san,
        unclear: [],
        variations: [],
        ...more,
    });

    test("numbers moves from the FEN's move number and side, variations after their move", () => {
        const pgn = bookMovesPgn(
            {
                fen: "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R b KQkq - 0 12",
                unclearAtStart: [],
                line: [
                    node("O-O", { variations: [[node("d6"), node("h3")]] }),
                    node("O-O"),
                    node("d6", { unclear: ["Bxf7+?", "Qh5"] }),
                ],
            },
            unclear,
        );
        expect(pgn.split("\n")).toEqual([
            '[SetUp "1"]',
            '[FEN "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2NP1N2/PPP2PPP/R1BQK2R b KQkq - 0 12"]',
            "",
            "12... O-O ( 12... d6 13. h3 ) 13. O-O d6 {Unclear in the book: Bxf7+?, Qh5} *",
        ]);
    });

    test("marks at the start stand before the first move and never carry braces", () => {
        const pgn = bookMovesPgn(
            { fen: START + " w KQkq - 0 1", unclearAtStart: ["Qh}5"], line: [node("e4")] },
            (moves) => `{${moves}}`,
        );
        expect(pgn.split("\n")[3]).toBe("{Qh5} 1. e4 *");
    });

    test("the next page is needed for a diagram in the lower third, unless it is the last page", () => {
        const low = { x0: 100, y0: 500, x1: 500, y1: 900 };
        expect(needsNextPage(low, 3, 10)).toBe(true);
        expect(needsNextPage(low, 10, 10)).toBe(false);
        expect(needsNextPage({ ...low, y0: 100, y1: 500 }, 3, 10)).toBe(false);
    });
});
