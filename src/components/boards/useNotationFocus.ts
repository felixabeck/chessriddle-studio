import { getDefaultStore, useAtom, useAtomValue, useSetAtom } from "jotai";
import { createContext, useCallback, useContext, useEffect, useMemo } from "react";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatNumberedLine, MOVE_NUMBER_NO_BREAK } from "@/utils/format";
import { getNodeAtPath, type TreeNode } from "@/utils/treeReducer";
import { isPrefix } from "@/utils/misc";
import { useStore } from "zustand";
import { focusShownInReadFamily, notationFocusFamily, type NotationFocus } from "@/state/atoms";
import {
    registerStoredGameReloadCleanup,
    type TreeStore,
    type TreeStoreState,
} from "@/state/store/tree";
import { useTabAtom } from "@/state/tabScope";
import { focusTokens, nodesOnPath, resolveFocusPath } from "../common/notationRows";
import { TreeStateContext } from "../common/TreeStateContext";

// The only writer of the focus clears it on a reload from disk. The reload keeps the document id
// of the same game (a running Coach turn stays bound to it), but it can bring lines outside the
// focused part, such as another board's "Add lines", which a fresh document id used to reveal.
registerStoredGameReloadCleanup((tab) => getDefaultStore().set(notationFocusFamily(tab), null));

/** The path of a stored focus in `root`; empty without one, or when it names another document. */
function pathOfFocus(root: TreeNode, documentId: number, focus: NotationFocus | null): number[] {
    return focus !== null && focus.documentId === documentId
        ? resolveFocusPath(root, focus.tokens)
        : [];
}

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

    const path = useMemo(() => pathOfFocus(root, documentId, focus), [documentId, focus, root]);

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
 * Tells the owner tab's forward steps whether its repertoire notation shows the focus in Read. The
 * flag is taken back when `shown` ends or the notation unmounts.
 */
export function usePublishFocusShownInRead(shown: boolean): void {
    const setShown = useSetAtom(useTabAtom(focusShownInReadFamily));
    useEffect(() => {
        if (!shown) return;
        setShown(true);
        return () => setShown(false);
    }, [setShown, shown]);
}

/**
 * The focus that moving forward keeps to. Empty where moving forward follows another line: the drill
 * line in practice, and the most played move in Read while the notation shows no focus there.
 */
function steppingFocus(
    state: Pick<TreeStoreState, "root" | "documentId" | "editMode" | "practicePath">,
    focus: NotationFocus | null,
    shownInRead: boolean,
): number[] {
    if (state.practicePath !== null || (state.editMode === "read" && !shownInRead)) return [];
    return pathOfFocus(state.root, state.documentId, focus);
}

/** Whether the cursor stands on the plain line above the focus, where one move is shown. */
function isOnLeadIn(position: number[], focusPath: number[]): boolean {
    return position.length < focusPath.length && isPrefix(position, focusPath);
}

export type FocusedNavigation = {
    /**
     * The index of the one continuation the notation shows while the cursor stands above the
     * focus; null when every continuation is shown, and on a trial line in Read, where the store
     * steps along the tried moves.
     */
    onlyShownContinuation: () => number | null;
    goToNext: () => void;
    goToEnd: () => void;
    goToBranchEndOrNextLine: () => void;
    nextBranching: () => void;
};

/**
 * The store's forward steps, kept to what the owner tab's notation shows: up to its focus only the
 * line leading there, below it the whole part. Without a focus they are the store's own.
 */
export function useFocusedNavigation(store: TreeStore): FocusedNavigation {
    const focus = useAtomValue(useTabAtom(notationFocusFamily));
    const shownInRead = useAtomValue(useTabAtom(focusShownInReadFamily));
    return useMemo(() => {
        const onlyShownContinuation = () => {
            const state = store.getState();
            if (state.readLine !== null) return null;
            const focusPath = steppingFocus(state, focus, shownInRead);
            return isOnLeadIn(state.position, focusPath) ? focusPath[state.position.length] : null;
        };
        const goToFocusedEnd = (focusPath: number[]) => {
            const { root, goToMove } = store.getState();
            const target = [...focusPath];
            let node = getNodeAtPath(root, target);
            while (node.children.length > 0) {
                target.push(0);
                node = node.children[0];
            }
            goToMove(target);
        };
        return {
            onlyShownContinuation,
            goToNext: () => {
                const index = onlyShownContinuation();
                if (index === null) store.getState().goToNext();
                else store.getState().goToContinuation(index);
            },
            goToEnd: () => {
                const state = store.getState();
                const focusPath = steppingFocus(state, focus, shownInRead);
                if (focusPath.length > 0) goToFocusedEnd(focusPath);
                else state.goToEnd();
            },
            goToBranchEndOrNextLine: () => {
                const state = store.getState();
                const focusPath = steppingFocus(state, focus, shownInRead);
                if (isOnLeadIn(state.position, focusPath)) goToFocusedEnd(focusPath);
                else state.goToBranchEndOrNextLine();
            },
            nextBranching: () => {
                const state = store.getState();
                const focusPath = steppingFocus(state, focus, shownInRead);
                if (!isOnLeadIn(state.position, focusPath)) {
                    state.nextBranching();
                    return;
                }
                // The branchings on the way there are hidden: the first one shown is the target.
                const target = [...focusPath];
                let node = getNodeAtPath(state.root, target);
                while (node.children.length === 1) {
                    target.push(0);
                    node = node.children[0];
                }
                state.goToMove(target);
            },
        };
    }, [focus, shownInRead, store]);
}

/** Whether the notation shows one continuation of the current move because of the focus. */
export function useOnFocusLeadIn(store: TreeStore): boolean {
    const focus = useAtomValue(useTabAtom(notationFocusFamily));
    const shownInRead = useAtomValue(useTabAtom(focusShownInReadFamily));
    return useStore(store, (state) =>
        isOnLeadIn(state.position, steppingFocus(state, focus, shownInRead)),
    );
}

/** How a part of the tree is named on screen. */
export type FocusLabel = {
    /** The name of the position the part starts at, else the move leading to it ("2. Nf3"). */
    position: string;
    /** Every move leading to it ("1. e4 e5 2. Nf3"). */
    line: string;
};

export function useFocusLabel(root: TreeNode, path: readonly number[]): FocusLabel {
    const formatSan = useFormatSan();
    return useMemo(() => {
        const nodes = nodesOnPath(root, path);
        const last = nodes.at(-1);
        if (last === undefined) return { position: "", line: "" };
        return {
            position:
                last.positionName ??
                formatNumberedLine(
                    [last.san ?? ""],
                    last.halfMoves - 1,
                    formatSan,
                    MOVE_NUMBER_NO_BREAK,
                ),
            line: formatNumberedLine(
                nodes.map((move) => move.san ?? ""),
                nodes[0].halfMoves - 1,
                formatSan,
            ),
        };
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
