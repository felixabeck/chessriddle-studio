import { makeSquare } from "chessops";
import { expect, test } from "vitest";
import { piecelessPuzzle, preMovesPuzzle } from "@/tests/trainingFixtures";
import {
    announcedFrom,
    emptyBoardFen,
    numberedMove,
    pieceList,
    trainingGameSteps,
} from "./trainingVisualization";

test("a puzzle's game is replayed from the initial position, castling as the king moves", () => {
    const steps = trainingGameSteps(["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "O-O"]);
    expect(steps).toHaveLength(8);
    expect(steps[7]).toEqual({
        fen: "r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 5 4",
        san: "O-O",
        move: { from: 4, to: 6 },
    });
    expect(() => trainingGameSteps(["e4", "e4"])).toThrow("Illegal move");
});

test("the announced moves end with the entrance move and stop at the game's start", () => {
    const steps = trainingGameSteps(preMovesPuzzle.game!.moves);
    expect(announcedFrom(steps, 3)).toBe(2);
    expect(announcedFrom(steps, 10)).toBe(0);
});

test("a half-move is numbered as in the game", () => {
    expect(numberedMove(1, "e4")).toBe("1.e4");
    expect(numberedMove(4, "f6")).toBe("2...f6");
});

test("an empty board keeps the side to move and both sides' pieces are listed king first", () => {
    expect(emptyBoardFen(piecelessPuzzle.decisionFen)).toBe("8/8/8/8/8/8/8/8 b - - 1 40");
    const names = (side: "white" | "black") =>
        pieceList(piecelessPuzzle.decisionFen)[side].map(
            ({ role, square }) => `${role} ${makeSquare(square)}`,
        );
    expect(names("white")).toEqual(["king e1", "rook a7"]);
    expect(names("black")).toEqual(["king e8", "knight c6", "pawn b2"]);
});
