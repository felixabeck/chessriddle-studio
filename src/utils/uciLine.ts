import { type Chess, type Move, kingCastlesTo, parseUci } from "chessops";
import { castlingSide } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { positionFromFen } from "./chessops";
import { defaultTree, type TreeNode, type TreeState } from "./treeReducer";

/** The position of a FEN, or an error: a line is only ever walked from a known start. */
export function uciPosition(fen: string): Chess {
    const [pos] = positionFromFen(fen);
    if (!pos) throw new Error("Invalid position");
    return pos;
}

/** Standard king-destination UCI for either castling gesture. */
export function canonicalMove(pos: Chess, parsed: Move): Move {
    const side = castlingSide(pos, parsed);
    return side && "from" in parsed
        ? { from: parsed.from, to: kingCastlesTo(pos.turn, side) }
        : parsed;
}

/** A legal move of `pos` from UCI text, or an error. */
export function uciMove(pos: Chess, token: string): Move {
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(token)) throw new Error("Invalid move");
    const parsed = parseUci(token);
    if (!parsed || !pos.isLegal(parsed)) throw new Error("Illegal move");
    return canonicalMove(pos, parsed);
}

/** Every position of a UCI line from `fen`, the start first, each with the SAN that reached it. */
export function walkUciLine(fen: string, line: readonly string[]) {
    const pos = uciPosition(fen);
    const steps = [
        { fen: makeFen(pos.toSetup()), san: "", turn: pos.turn, fullmoves: pos.fullmoves },
    ];
    for (const token of line) {
        const parsed = uciMove(pos, token);
        const san = makeSan(pos, parsed);
        pos.play(parsed);
        steps.push({ fen: makeFen(pos.toSetup()), san, turn: pos.turn, fullmoves: pos.fullmoves });
    }
    return steps;
}

/** The tree node after the UCI move `token` from the position `fen`. */
export function uciNode(fen: string, token: string): TreeNode {
    const [, after] = walkUciLine(fen, [token]);
    return {
        ...defaultTree(after.fen).root,
        move: uciMove(uciPosition(fen), token),
        san: after.san,
    };
}

/** A tree whose mainline is the UCI line from `fen`, built locally without the native PGN lexer. */
export function uciLineTree(
    fen: string,
    line: readonly string[],
    orientation: "white" | "black",
): TreeState {
    const tree = defaultTree(fen);
    tree.headers.orientation = orientation;
    let parent = tree.root;
    for (const token of line) {
        const child = uciNode(parent.fen, token);
        parent.children = [child];
        parent = child;
    }
    return tree;
}
