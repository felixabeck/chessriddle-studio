import {
    continuesElsewhere,
    transpositionInputs,
    type FileOccurrenceLookup,
} from "@/state/transpositionTarget";
import { isOneMoveSideLine, nextInNotationOrder, type TreeNode } from "@/utils/treeReducer";

/** Whether the move `parent.children[childIndex]`, found at `path`, is an open variation. */
export type OpenVariationCheck = (
    parent: TreeNode,
    childIndex: number,
    path: readonly number[],
) => boolean;

/**
 * The one open-variation rule shared by the notation's frame, the tree stats count and the jump:
 * a side line one move long (`isOneMoveSideLine`) whose position does not go on anywhere its
 * transposition marker can lead — elsewhere in `root`'s chapter or, with `file`, in another
 * chapter of the same file. A transposition into a line that also ends there stays open.
 */
export function createOpenVariationCheck(
    root: TreeNode,
    file?: FileOccurrenceLookup | null,
): OpenVariationCheck {
    return (parent, childIndex, path) => {
        if (!isOneMoveSideLine(parent, childIndex)) return false;
        const { move, openOccurrences, fileOccurrences } = transpositionInputs(
            root,
            path,
            parent.children[childIndex].fen,
            file,
        );
        return !continuesElsewhere(move, openOccurrences, fileOccurrences, file?.color);
    };
}

/**
 * The path of the first open variation after the cursor in notation order, wrapping to the first
 * one in the tree, or null when the tree has none. Notation order prints a move, then each of its
 * alternatives with everything below it, then the move's own continuation.
 */
export function nextOpenVariation(
    root: TreeNode,
    position: number[],
    isOpen: OpenVariationCheck = createOpenVariationCheck(root),
): number[] | null {
    return nextInNotationOrder(root, position, isOpen);
}
