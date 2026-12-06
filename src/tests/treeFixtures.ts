import { parseUci } from "chessops";
import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { parseSanOrUci, positionFromFen } from "@/utils/chessops";
import { createNode, defaultTree, type TreeNode } from "@/utils/treeReducer";

export function fixtureNode(
    san: string,
    {
        halfMoves = 1,
        children = [],
        fen = `${san} w - - 0 1`,
    }: { halfMoves?: number; children?: TreeNode[]; fen?: string } = {},
): TreeNode {
    const node = createNode({ fen, move: parseUci("e2e4")!, san, halfMoves });
    node.children = children;
    return node;
}

/** A tree holding every line of `lines` (SAN moves from `fen`), shared prefixes merged in order. */
export function treeFromLines(lines: string[][], fen?: string): TreeNode {
    const root = defaultTree(fen).root;
    for (const moves of lines) {
        let node = root;
        const [position] = positionFromFen(root.fen);
        if (!position) throw new Error("Invalid start position");
        for (const san of moves) {
            const move = parseSanOrUci(position, san);
            if (!move) throw new Error(`Illegal fixture move ${san}`);
            const shown = makeSan(position, move);
            position.play(move);
            let child = node.children.find((candidate) => candidate.san === shown);
            if (!child) {
                child = createNode({
                    fen: makeFen(position.toSetup()),
                    move,
                    san: shown,
                    halfMoves: node.halfMoves + 1,
                });
                node.children.push(child);
            }
            node = child;
        }
    }
    return root;
}
