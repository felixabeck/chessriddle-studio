import { useAtom } from "jotai";
import { createContext, useCallback, useContext, useMemo } from "react";
import { useStore } from "zustand";
import { notationFocusFamily } from "@/state/atoms";
import { useTabAtom } from "@/state/tabScope";
import { focusTokens, resolveFocusPath } from "../common/notationRows";
import { TreeStateContext } from "../common/TreeStateContext";

export type NotationFocusControl = {
    /** The resolved focus; empty when there is none. */
    path: number[];
    /** Moves the cursor to `path`, then focuses the notation there (the root clears the focus). */
    focusAt: (path: number[]) => void;
    /** Replaces the focus without moving the cursor (the root clears it). */
    setFocusPath: (path: number[]) => void;
    clearFocus: () => void;
};

/**
 * The focus of the owner tab's repertoire notation, resolved against the tab's current tree. A
 * focus stored for another document of the tab resolves to none.
 */
export function useNotationFocus(): NotationFocusControl {
    const store = useContext(TreeStateContext)!;
    const root = useStore(store, (state) => state.root);
    const documentId = useStore(store, (state) => state.documentId);
    const [focus, setFocus] = useAtom(useTabAtom(notationFocusFamily));

    const path = useMemo(
        () =>
            focus !== null && focus.documentId === documentId
                ? resolveFocusPath(root, focus.tokens)
                : [],
        [documentId, focus, root],
    );

    const setFocusPath = useCallback(
        (target: number[]) => {
            const state = store.getState();
            const tokens = focusTokens(state.root, target);
            setFocus(tokens.length > 0 ? { documentId: state.documentId, tokens } : null);
        },
        [setFocus, store],
    );

    const focusAt = useCallback(
        (target: number[]) => {
            store.getState().goToMove(target);
            setFocusPath(target);
        },
        [setFocusPath, store],
    );

    const clearFocus = useCallback(() => setFocus(null), [setFocus]);

    return { path, focusAt, setFocusPath, clearFocus };
}

/**
 * Present only inside the repertoire view of a board's notation: move menus offer "Show lines
 * from here" through it. Database previews and other notations in the same tab have none.
 */
export const NotationFocusContext = createContext<((path: number[]) => void) | null>(null);
