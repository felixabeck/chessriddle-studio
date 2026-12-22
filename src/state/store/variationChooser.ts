import { isDrop, isNormal } from "chessops";
import { createStore } from "zustand/vanilla";
import type { TreeNode } from "@/utils/treeReducer";
import { nextContinuation, type TreeStore } from "@/state/store/tree";

export type VariationChoice = {
    /** The listed continuations. */
    children: TreeNode[];
    selected: number;
    /** How many continuations the position has, hidden ones included. */
    total: number;
} | null;

export function createVariationChooserStore() {
    return createStore<{
        choice: VariationChoice;
        open: (children: TreeNode[], total?: number) => void;
        select: (step: number) => void;
        selectIndex: (index: number) => void;
        close: () => void;
    }>()((set) => ({
        choice: null,
        open: (children, total = children.length) =>
            set({ choice: children.length ? { children, selected: 0, total } : null }),
        select: (step) =>
            set(({ choice }) => ({
                choice: choice && {
                    ...choice,
                    selected:
                        (choice.selected + step + choice.children.length) % choice.children.length,
                },
            })),
        selectIndex: (index) =>
            set(({ choice }) => ({
                choice:
                    choice && index >= 0 && index < choice.children.length
                        ? { ...choice, selected: index }
                        : choice,
            })),
        close: () => set({ choice: null }),
    }));
}

export type VariationChooserStore = ReturnType<typeof createVariationChooserStore>;

/**
 * The index of the chosen move (or of the listed one at `index`) among the position's continuations
 * for `goToContinuation`: a filtered list (hidden engine lines) leaves some of them out.
 */
export function chosenContinuationIndex(
    tree: TreeStore,
    choice: NonNullable<VariationChoice>,
    index = choice.selected,
): number {
    const chosen = choice.children[index];
    const children = nextContinuation(tree.getState())?.children ?? [];
    return children.findIndex((child) => child.san === chosen?.san);
}

export function subscribeVariationChooser(tree: TreeStore, chooser: VariationChooserStore) {
    return tree.subscribe((state, previous) => {
        if (
            state.position !== previous.position ||
            state.headers !== previous.headers ||
            state.practicePath !== previous.practicePath
        ) {
            chooser.getState().close();
        } else if (state.root !== previous.root) {
            const { choice, close } = chooser.getState();
            if (!choice) return;
            const continuation = nextContinuation(state);
            // The list may leave out hidden continuations: a new or removed one closes it as well.
            const listed = continuation?.children.filter((child) =>
                choice.children.some((opened) => opened.san === child.san),
            );
            // Metadata writes can copy ancestor continuations without changing the listed moves.
            if (
                !continuation ||
                !listed ||
                continuation.children.length !== choice.total ||
                listed.length !== choice.children.length ||
                !listed.every((child, index) => {
                    const opened = choice.children[index];
                    if (child.san !== opened.san || child.halfMoves !== opened.halfMoves)
                        return false;
                    const move = child.move;
                    const openedMove = opened.move;
                    if (!move || !openedMove) return move === openedMove;
                    if (isNormal(move) && isNormal(openedMove)) {
                        return (
                            move.from === openedMove.from &&
                            move.to === openedMove.to &&
                            move.promotion === openedMove.promotion
                        );
                    }
                    return (
                        isDrop(move) &&
                        isDrop(openedMove) &&
                        move.role === openedMove.role &&
                        move.to === openedMove.to
                    );
                })
            ) {
                close();
            }
        }
    });
}
