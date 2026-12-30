import { Chess, parseSquare, parseUci } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import { describe, expect, test } from "vitest";
import {
    boardFromFen,
    dropInvalidEpSquare,
    hasCaptures,
    isOp1,
    lastMoveSquares,
    lastMoveTarget,
    moveSquares,
    positionFromFen,
    swapMove,
    withSideToMove,
    turnFromFen,
} from "./chessops";

function position(fen: string) {
    const [pos, error] = positionFromFen(fen);
    if (!pos) throw error;
    return pos;
}

describe("withSideToMove", () => {
    test("sets the other side and drops the en-passant square, and leaves the same side and no FEN alone", () => {
        const withEp = "rnbqkbnr/ppp2ppp/4p3/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 1";
        expect(withSideToMove(` ${withEp} `, "black")).toBe(
            withEp.replace(" w KQkq d6 ", " b KQkq - "),
        );
        expect(withSideToMove(withEp, "white")).toBe(withEp);
        expect(withSideToMove("no position", "black")).toBe("no position");
        expect(withSideToMove("", "black")).toBe("");
    });
});

describe("swapMove", () => {
    test("toggles the side to move", () => {
        const blackToMove = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 1";
        expect(swapMove(INITIAL_FEN)).toBe(blackToMove);
        expect(swapMove(blackToMove)).toBe(INITIAL_FEN);
    });

    test("sets an explicit color whether or not it matches the current turn", () => {
        expect(swapMove(INITIAL_FEN, "white")).toBe(INITIAL_FEN);
        expect(swapMove(swapMove(INITIAL_FEN), "white")).toBe(INITIAL_FEN);
        expect(swapMove(INITIAL_FEN, "black")).toBe(swapMove(INITIAL_FEN));
    });

    test("clears an en-passant square when the turn actually changes", () => {
        const withEp = "rnbqkb1r/ppp1pppp/5n2/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3";
        expect(swapMove(withEp, "black")).toBe(
            "rnbqkb1r/ppp1pppp/5n2/3pP3/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3",
        );
        expect(swapMove(withEp, "white")).toBe(withEp);
    });
});

describe("hasCaptures", () => {
    test("finds a legal pawn capture", () => {
        expect(hasCaptures(position("4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 1"))).toBe(true);
    });

    test("returns false for the quiet starting position", () => {
        expect(hasCaptures(Chess.default())).toBe(false);
    });

    test("finds a legal en-passant capture onto an empty square", () => {
        expect(hasCaptures(position("knn5/8/8/3pP3/8/8/8/KNN5 w - d6 0 2"))).toBe(true);
    });

    test("does not count castling onto the own rook square as a capture", () => {
        const pos = position("4k3/8/8/8/8/8/8/4K2R w K - 0 1");
        expect(pos.allDests().get(parseSquare("e1")!)?.has(parseSquare("h1")!)).toBe(true);
        expect(hasCaptures(pos)).toBe(false);
    });
});

describe("isOp1", () => {
    test("finds opposing pawns on the same file", () => {
        expect(isOp1(position("4k2r/8/4p3/8/4P3/8/8/4K2R w - - 0 1"))).toBe(true);
    });

    test("returns false when no opposing pawns share a file", () => {
        expect(isOp1(position("4k2r/8/3p4/8/4P3/8/8/4K2R w - - 0 1"))).toBe(false);
    });

    test("returns false when there are no black pawns", () => {
        expect(isOp1(position("4k2r/8/8/8/4P3/8/8/4K2R w - - 0 1"))).toBe(false);
    });

    test.each(["4k2r/8/4p3/8/4P3/8/8/4K3 w - - 0 1", "4k3/8/4p3/8/4P3/8/8/4K2R w - - 0 1"])(
        "excludes a side with only a king and one pawn: %s",
        (fen) => {
            expect(isOp1(position(fen))).toBe(false);
        },
    );
});

describe("dropInvalidEpSquare", () => {
    test.each([
        // Wrong side: the pawn on e4 was pushed by White, yet Black's ep square is on rank 6.
        ["4k3/8/8/8/4P3/8/8/4K3 b - e6 0 1", "4k3/8/8/8/4P3/8/8/4K3 b - - 0 1"],
        // No pawn was pushed in front of the square.
        [
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq e3 0 1",
            "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        ],
        ["4k3/8/8/8/8/8/8/4K3 w - e6 0 1", "4k3/8/8/8/8/8/8/4K3 w - - 0 1"],
        // The square itself is occupied, which chessops' own check accepts.
        ["4k3/8/4n3/4p3/8/8/8/4K3 w - e6 0 1", "4k3/8/4n3/4p3/8/8/8/4K3 w - - 0 1"],
        // The pawn's origin is occupied.
        ["4k3/4n3/8/4p3/8/8/8/4K3 w - e6 0 1", "4k3/4n3/8/4p3/8/8/8/4K3 w - - 0 1"],
        // Only the rank is wrong: an opposing pawn stands in front and both squares are empty.
        ["4k3/8/8/8/8/8/4p3/K7 w - e3 0 1", "4k3/8/8/8/8/8/4p3/K7 w - - 0 1"],
        // The piece in front of the square is not an opposing pawn.
        ["4k3/8/8/4n3/8/8/8/4K3 w - e6 0 1", "4k3/8/8/4n3/8/8/8/4K3 w - - 0 1"],
        ["4k3/8/8/4P3/8/8/8/4K3 w - e6 0 1", "4k3/8/8/4P3/8/8/8/4K3 w - - 0 1"],
        // Other separators and clock fields stay byte-identical.
        ["4k3/8/8/8/8/8/8/4K3_w_-_e6_7_42", "4k3/8/8/8/8/8/8/4K3_w_-_-_7_42"],
    ])("drops the impossible square in %s", (fen, expected) => {
        expect(dropInvalidEpSquare(fen)).toBe(expected);
    });

    test.each([
        // Structurally valid without a legal capture: shakmaty accepts it, so it is kept.
        "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
        "rnbqkb1r/ppp1pppp/5n2/3pP3/8/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 3",
        INITIAL_FEN,
        "4k3/8/8/8/8/8/8/4K3 w - -",
        "not a fen e6",
    ])("keeps %s", (fen) => {
        expect(dropInvalidEpSquare(fen)).toBe(fen);
    });
});

test.each([
    ["e2e4", "e4", ["e2", "e4"]],
    ["e1h1", "O-O", ["e1", "g1"]],
    ["e1a1", "O-O-O+", ["e1", "c1"]],
    ["e8h8", "O-O", ["e8", "g8"]],
    ["e8a8", "O-O-O", ["e8", "c8"]],
    // A rook move that only looks like the castling encoding keeps its own squares.
    ["e1h1", "Rh1", ["e1", "h1"]],
])("the last-move squares of %s (%s) are %j", (uci, san, squares) => {
    const node = { move: parseUci(uci)!, san };
    expect(lastMoveSquares(node)).toEqual(squares);
});

const CASTLING = "r3k2r/8/8/8/8/8/8/R3K2R";
test.each([
    // chessops' own encoding, and castling written as the king's move.
    ["w", "e1h1", ["e1", "g1"]],
    ["w", "e1g1", ["e1", "g1"]],
    ["w", "e1a1", ["e1", "c1"]],
    ["b", "e8h8", ["e8", "g8"]],
    ["b", "e8a8", ["e8", "c8"]],
    // A king's step and a rook's move keep their squares.
    ["w", "e1f1", ["e1", "f1"]],
    ["w", "a1a3", ["a1", "a3"]],
])("the squares of a move from the position (%s %s) are %j", (turn, uci, squares) => {
    expect(moveSquares(position(`${CASTLING} ${turn} KQkq - 0 1`), parseUci(uci)!)).toEqual(
        squares,
    );
});

test.each([
    // The king stands on its castling square, or right beside it: drawn to the rook.
    ["4k3/8/8/8/8/8/8/6KR w K - 0 1", "g1h1", "O-O", ["g1", "h1"]],
    ["4k3/8/8/8/8/8/8/5K1R w K - 0 1", "f1h1", "O-O", ["f1", "h1"]],
    ["4k3/8/8/8/8/8/8/R1K5 w Q - 0 1", "c1a1", "O-O-O", ["c1", "a1"]],
    // The king has further to go: drawn to its destination.
    ["4k3/8/8/8/8/8/8/R4K2 w Q - 0 1", "f1a1", "O-O-O", ["f1", "c1"]],
    // The king's ordinary step beside the rook stays apart from castling.
    ["4k3/8/8/8/8/8/8/5K1R w K - 0 1", "f1g1", "Kg1", ["f1", "g1"]],
])("in Chess960 castling shows as a move of its own (%s %s %s)", (fen, uci, san, squares) => {
    const move = parseUci(uci)!;
    expect(moveSquares(position(fen), move)).toEqual(squares);
    expect(lastMoveSquares({ move, san })).toEqual(squares);
});

test("a node without a move has no last-move squares", () => {
    expect(lastMoveSquares({ move: null, san: null })).toBeUndefined();
    expect(lastMoveTarget({ move: null, san: null })).toBeUndefined();
});

describe("boardFromFen", () => {
    test.each([
        ["the wrong king in check", "4k3/8/6Q1/8/8/8/8/4K3 w - - 0 1"],
        ["a missing king", "4k3/8/6Q1/8/8/8/8/8 w - - 0 1"],
    ])("reads the pieces of a setup with %s", (_name, fen) => {
        expect(positionFromFen(fen)[0]).toBeNull();
        const board = boardFromFen(fen);
        expect(board?.get(parseSquare("g6"))).toMatchObject({ role: "queen", color: "white" });
        expect(board?.get(parseSquare("e8"))).toMatchObject({ role: "king", color: "black" });
        expect(board?.get(parseSquare("g5"))).toBeUndefined();
    });

    test("is undefined for text that is no FEN", () => {
        expect(boardFromFen("not a fen")).toBeUndefined();
    });
});

describe("turnFromFen", () => {
    test("reads the side to move from the FEN", () => {
        expect(turnFromFen(INITIAL_FEN)).toBe("white");
        expect(turnFromFen(swapMove(INITIAL_FEN))).toBe("black");
    });

    test("reads it also from a setup that is not a legal position", () => {
        // No White king: positionFromFen rejects it, the FEN still says Black is to move.
        const fragment = "4k3/8/8/8/8/8/8/8 b - - 0 1";
        expect(positionFromFen(fragment)[0]).toBeNull();
        expect(turnFromFen(fragment)).toBe("black");
    });

    test("ignores whitespace around a typed FEN", () => {
        expect(turnFromFen(` ${swapMove(INITIAL_FEN)} `)).toBe("black");
    });

    test("is undefined for text that is no FEN, empty included", () => {
        expect(turnFromFen("not a fen")).toBeUndefined();
        expect(turnFromFen("")).toBeUndefined();
        expect(turnFromFen("  ")).toBeUndefined();
    });
});
