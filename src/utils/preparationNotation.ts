/**
 * What the board needs of an opponent preparation: whose colour a chapter is and which moves of a
 * live tree the folded notation shows. Kept apart from the matching so the board does not load it.
 */
import type {
    PreparationSource,
    PreparationView,
    PreparationViews,
} from "@/utils/opponentPreparation";
import { isUserToMove } from "@/utils/practiceScope";
import { getBoardState, type TreeNode } from "@/utils/treeReducer";

export type PreparationColor = "white" | "black";

/** The user's colour is the opposite of the opponent's colour. */
export function userColorForOpponent(opponentColor: PreparationColor): PreparationColor {
    return opponentColor === "white" ? "black" : "white";
}

/**
 * A chapter's colour: its own `Orientation`, else its repertoire's colour (O2 of the three-views
 * plan), White where no repertoire is known.
 */
export function chapterOrientation(
    orientation: PreparationColor | undefined,
    fileColor: PreparationColor = "white",
): PreparationColor {
    return orientation ?? fileColor;
}

/** One move out of one position, independent of the path that led there. */
export type MoveKey = string;

export function moveKey(boardState: string, san: string): MoveKey {
    return `${boardState}\u0000${san}`;
}

export type NodePreparationStatus = "played" | "open" | "excluded";

export type NodeClassification = {
    status: NodePreparationStatus;
    relevant: boolean;
};

export type TreeClassification = {
    inPreparation: boolean;
    nodes: Map<TreeNode, NodeClassification>;
};

/** How the folded notation follows a preparation. */
export type NotationFollow = {
    /** The user's moves the defence choice takes out. */
    removedMoves?: ReadonlySet<MoveKey>;
    /** Follow the repertoire below the opponent's games, beyond the user's next answer. */
    followBelow?: boolean;
};

/**
 * Classifies every node of a live `TreeNode` tree against the preparation's played positions, so
 * notation filtering follows live tree edits without a new search. Below the last position his
 * games reached, the user's answer is "open"; what follows it is too only with `followBelow`. A
 * move the defence choice takes out is "excluded" with all that follows it.
 */
export function classifyTreeNodes(
    root: TreeNode,
    orientation: PreparationColor | undefined,
    opponentColor: PreparationColor,
    playedPositions: ReadonlySet<string>,
    /** The colour of the tree's repertoire: a tree without its own takes it. */
    fileColor: PreparationColor = "white",
    { removedMoves, followBelow = false }: NotationFollow = {},
): TreeClassification {
    const userColor = userColorForOpponent(opponentColor);
    const nodes = new Map<TreeNode, NodeClassification>();
    const ofUserColor = chapterOrientation(orientation, fileColor) === userColor;
    let inPreparation = false;

    type Item = { node: TreeNode; parent: TreeNode | null; removed: boolean };
    const statusOf = ({ node, parent, removed }: Item): NodePreparationStatus => {
        if (!ofUserColor || removed) return "excluded";
        if (playedPositions.has(getBoardState(node.fen))) return "played";
        const parentStatus = parent ? nodes.get(parent)!.status : "excluded";
        if (parentStatus === "played") {
            return isUserToMove(parent!.halfMoves, userColor) ? "open" : "excluded";
        }
        return parentStatus === "open" && followBelow ? "open" : "excluded";
    };

    const preOrder: Item[] = [];
    const stack: Item[] = [{ node: root, parent: null, removed: false }];
    while (stack.length > 0) {
        const item = stack.pop()!;
        const { node } = item;
        const status = statusOf(item);
        if (status === "played") inPreparation = true;
        nodes.set(node, { status, relevant: status !== "excluded" });
        preOrder.push(item);
        const boardState = removedMoves?.size ? getBoardState(node.fen) : "";
        for (let i = node.children.length - 1; i >= 0; i--) {
            const child = node.children[i];
            const removed =
                item.removed ||
                (child.san !== null && removedMoves?.has(moveKey(boardState, child.san)) === true);
            stack.push({ node: child, parent: node, removed });
        }
    }

    for (let i = preOrder.length - 1; i >= 0; i--) {
        const { node, parent } = preOrder[i];
        if (parent && nodes.get(node)!.relevant) nodes.get(parent)!.relevant = true;
    }

    return { inPreparation, nodes };
}

/** Resolves the active `PreparationView` for a source, falling back to `otb` when absent. */
export function preparationViewForSource(
    views: PreparationViews,
    source: PreparationSource,
): PreparationView {
    if (source === "online") return views.online ?? views.otb;
    if (source === "both") return views.both ?? views.otb;
    return views.otb;
}
