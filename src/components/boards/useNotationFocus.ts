import { getDefaultStore, useAtom } from "jotai";
import { createContext, useCallback, useContext, useMemo } from "react";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatNumberedMove, numberMoves } from "@/utils/format";
import type { TreeNode } from "@/utils/treeReducer";
import { useStore } from "zustand";
import { notationFocusFamily } from "@/state/atoms";
import { registerStoredGameReloadCleanup, type TreeStore } from "@/state/store/tree";
import { useTabAtom } from "@/state/tabScope";
import { focusTokens, resolveFocusPath } from "../common/notationRows";
import { TreeStateContext } from "../common/TreeStateContext";

// The only writer of the focus clears it on a reload from disk. The reload keeps the document id
// of the same game (a running Coach turn stays bound to it), but it can bring lines outside the
// focused part, such as another board's "Add lines", which a fresh document id used to reveal.
registerStoredGameReloadCleanup((tab) => getDefaultStore().set(notationFocusFamily(tab), null));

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

/** A named position on the way to a move: its name and its path. */
export type NamedPathPart = { name: string; path: number[] };

/** Whether any position of the tree carries a name of the user's own. */
export function hasNamedPosition(root: TreeNode): boolean {
    const stack = [root];
    while (stack.length > 0) {
        const node = stack.pop()!;
        if (node.positionName !== undefined) return true;
        for (const child of node.children) stack.push(child);
    }
    return false;
}

/**
 * The named positions from the root along `path`, outermost first, the end of `path` included:
 * the user's own names for where a move lies in the tree.
 */
export function namedPositionsAlong(root: TreeNode, path: readonly number[]): NamedPathPart[] {
    const parts: NamedPathPart[] = [];
    let node = root;
    for (let depth = 0; depth < path.length; depth += 1) {
        const child = node.children[path[depth]];
        if (!child) break;
        if (child.positionName !== undefined)
            parts.push({ name: child.positionName, path: path.slice(0, depth + 1) });
        node = child;
    }
    return parts;
}

/** What a move menu can do in the repertoire view of a board's notation. */
export type RepertoireNotationActions = {
    /** "Show lines from here". */
    focusAt: (path: number[]) => void;
    /** "Name this position…" and "Rename…": asks for the name of the position at `path`. */
    editName: (path: number[]) => void;
    /** "Train from here": a timed run over the cards at and below `path`; absent without a file. */
    trainFrom?: (path: number[]) => void;
};

/**
 * Present only inside the repertoire view of a board's notation. Database previews and other
 * notations in the same tab have none, so their move menus offer no focus or naming.
 */
export const RepertoireNotationContext = createContext<RepertoireNotationActions | null>(null);
