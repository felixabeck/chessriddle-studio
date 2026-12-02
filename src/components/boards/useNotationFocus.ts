import { useAtom } from "jotai";
import { createContext, useCallback, useContext, useMemo } from "react";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatNumberedMove, numberMoves } from "@/utils/format";
import type { TreeNode } from "@/utils/treeReducer";
import { useStore } from "zustand";
import { notationFocusFamily } from "@/state/atoms";
import type { TreeStore } from "@/state/store/tree";
import { useTabAtom } from "@/state/tabScope";
import { focusTokens, resolveFocusPath } from "../common/notationRows";
import { TreeStateContext } from "../common/TreeStateContext";

export type NotationFocusControl = {
    /** The resolved focus; empty when there is none. */
    path: number[];
    /**
     * What `path` was resolved for: the store's document and the move tokens of `path` itself
     * (not the stored focus, which may name more moves or another document). An action that
     * acts on the part later checks both against the live store.
     */
    resolved: { documentId: number; tokens: string[] };
    /** Moves the cursor to `path`, then focuses the notation there (the root clears the focus). */
    focusAt: (path: number[]) => void;
    /** Replaces the focus without moving the cursor (the root clears it). */
    setFocusPath: (path: number[]) => void;
    clearFocus: () => void;
};

/**
 * The focus of the owner tab's repertoire notation, resolved against the tab's current tree, or
 * against `resolveIn` (a settled tree whose figures use the path). A focus stored for another
 * document of the tab resolves to none. `explicitStore` serves a component that is handed its
 * store instead of reading the context.
 */
export function useNotationFocus(
    resolveIn?: TreeNode,
    explicitStore?: TreeStore,
): NotationFocusControl {
    const contextStore = useContext(TreeStateContext);
    const store = (explicitStore ?? contextStore)!;
    const currentRoot = useStore(store, (state) => state.root);
    const root = resolveIn ?? currentRoot;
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

    const resolved = useMemo(
        () => ({ documentId, tokens: focusTokens(root, path) }),
        [documentId, path, root],
    );

    return { path, resolved, focusAt, setFocusPath, clearFocus };
}

/**
 * How a part of the tree is named on screen: the name of the position it starts at, else the moves
 * leading to it ("1. e4 e5 2. Nf3").
 */
export function useFocusLabel(root: TreeNode, path: readonly number[]): string {
    const formatSan = useFormatSan();
    return useMemo(() => {
        const line: TreeNode[] = [];
        let node = root;
        for (const index of path) {
            const child = node.children[index];
            if (!child) break;
            line.push(child);
            node = child;
        }
        if (line.length === 0) return "";
        const last = line[line.length - 1];
        if (last.positionName !== undefined) return last.positionName;
        return numberMoves(
            line.map((move) => move.san ?? ""),
            line[0].halfMoves - 1,
        )
            .map((move) => formatNumberedMove(move, formatSan))
            .join(" ");
    }, [formatSan, path, root]);
}

/** What a move menu can do in the repertoire view of a board's notation. */
export type RepertoireNotationActions = {
    /** "Show lines from here". */
    focusAt: (path: number[]) => void;
    /** "Name this position…" and "Rename…": asks for the name of the position at `path`. */
    editName: (path: number[]) => void;
};

/**
 * Present only inside the repertoire view of a board's notation. Database previews and other
 * notations in the same tab have none, so their move menus offer no focus, naming or "Keep both
 * moves".
 */
export const RepertoireNotationContext = createContext<RepertoireNotationActions | null>(null);
