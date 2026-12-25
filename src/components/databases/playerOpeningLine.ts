import type { Color } from "chessops";
import { makeMove } from "@/state/store/tree";
import { lastMoveSquares, parseSanOrUci, positionFromFen } from "@/utils/chessops";
import { defaultTree, getNodeAtPath } from "@/utils/treeReducer";

/** One mainline supplies both the card position and the admitted analysis tree. */
export function playerOpeningLine(moves: string[], color: Color) {
    const tree = defaultTree();
    tree.headers.orientation = color;
    let node = tree.root;
    const sans: string[] = [];
    for (const san of moves) {
        const [position] = positionFromFen(node.fen);
        if (!position) break;
        const move = parseSanOrUci(position, san);
        if (!move) break;
        makeMove({
            state: tree,
            move,
            last: true,
            sound: false,
            changeHeaders: false,
        });
        node = getNodeAtPath(tree.root, tree.position);
        if (node.san) sans.push(node.san);
    }
    return {
        tree,
        fen: node.fen,
        lastMove: lastMoveSquares(node),
        /** The played moves in English SAN; the card numbers and formats them for display. */
        sans,
    };
}
