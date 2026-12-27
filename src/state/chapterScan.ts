import { hasMistakeNag } from "@/utils/annotation";
import { parsePGNWithLossReport } from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { getBoardState, treeIterator, type GameHeaders, type TreeNode } from "@/utils/treeReducer";

export type ChapterPosition = {
    boardState: string;
    path: number[];
    hasContinuation: boolean;
    /** Space-separated SAN moves from the chapter root to this node (empty at root). */
    moveOrder: string;
    /** Half-move count of this node, anchored to the chapter's root FEN. */
    halfMoves: number;
    /** Move played to reach this node, or `null` at the root. */
    san: string | null;
    /** The node's position name (`[%crname]`), absent when it has none. */
    positionName?: string;
    /** Present when the move carries a mistake mark (`hasMistakeNag`). */
    mistake?: true;
    /** Present when training is paused from the move on (`[%crpause]`). */
    paused?: true;
    /** Present when the node has a comment, arrows or square marks (`hasNotes`). */
    notes?: true;
};

/** Whether a node carries something the Coach is told about its position (`notesText` in `repertoireIndex.ts`). */
export function hasNotes(
    node: Pick<TreeNode, "comment" | "coachComment" | "shapes" | "startingComment">,
): boolean {
    return (
        node.comment !== "" ||
        !!node.coachComment ||
        !!node.startingComment ||
        node.shapes.length > 0
    );
}

export type ChapterScanResult = {
    headers: GameHeaders;
    rootKey: string;
    /** Saving the chapter would lose content: the repertoire's rules do not use it (O2). */
    lossy: boolean;
    /** Its start position is a legal position (a chapter that is not takes no part either). */
    validStart: boolean;
};

/**
 * Parses one chapter PGN and visits every node in tree order, deriving its normalized position key
 * (`getBoardState`), whether it continues, and the move sequence from the chapter root. Returning
 * `false` stops visiting further nodes. The parsed tree is dropped once the scan returns.
 */
export async function scanChapterPositions(
    pgn: string,
    onPosition: (position: ChapterPosition) => boolean | void,
    options?: { signal?: AbortSignal },
): Promise<ChapterScanResult> {
    const { tree, losses } = await parsePGNWithLossReport(
        pgn,
        undefined,
        options?.signal ? { signal: options.signal } : undefined,
    );
    const rootKey = getBoardState(tree.root.fen);
    const sans: string[] = [];
    for (const { node, position } of treeIterator(tree.root)) {
        // `treeIterator` visits in pre-order DFS, so `sans[0..depth-2]` holds the ancestor moves.
        if (position.length === 0) {
            sans.length = 0;
        } else {
            sans.length = position.length - 1;
            sans.push(node.san ?? "");
        }
        const shouldContinue = onPosition({
            boardState: getBoardState(node.fen),
            path: position,
            hasContinuation: node.children.length > 0,
            moveOrder: sans.join(" "),
            halfMoves: node.halfMoves,
            san: node.san,
            ...(node.positionName !== undefined ? { positionName: node.positionName } : {}),
            ...(hasMistakeNag(node.nags) ? { mistake: true as const } : {}),
            ...(node.trainingPaused ? { paused: true as const } : {}),
            ...(hasNotes(node) ? { notes: true as const } : {}),
        });
        if (shouldContinue === false) break;
    }
    return {
        headers: tree.headers,
        rootKey,
        lossy: losses.length > 0,
        validStart: positionFromFen(tree.root.fen)[1] === null,
    };
}
