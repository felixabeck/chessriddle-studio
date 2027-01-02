import { useCallback, useDeferredValue, useMemo, useSyncExternalStore } from "react";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";
import type { TreeStore } from "./store/tree";

type Snapshot = ReturnType<TreeStore["getState"]>;
type View = { retained: Snapshot | null; listeners: Set<() => void> };

// Store ownership bounds retention. Nothing here enters the persisted tree or storage.
const views = new WeakMap<TreeStore, View>();

function viewFor(store: TreeStore) {
    let view = views.get(store);
    if (!view) {
        view = { retained: null, listeners: new Set() };
        views.set(store, view);
    }
    return view;
}

export function deferTreeView(store: TreeStore) {
    viewFor(store).retained = store.getState();
}

export function isTreeViewDeferred(store: TreeStore) {
    return views.get(store)?.retained != null;
}

// Wakes a live-store reader when release clears the flag. useTreeView already does this for
// retained readers; the deck sync reads the installed root and still has to wait for that turn.
export function useTreeViewDeferred(store: TreeStore) {
    return useSyncExternalStore(
        useCallback(
            (listener) => {
                const view = viewFor(store);
                view.listeners.add(listener);
                return () => {
                    view.listeners.delete(listener);
                };
            },
            [store],
        ),
        useCallback(() => isTreeViewDeferred(store), [store]),
    );
}

export function releaseTreeView(store: TreeStore) {
    const view = viewFor(store);
    view.retained = null;
    for (const listener of view.listeners) listener();
}

/**
 * One field of the tree's state, from the retained state while a file install defers it. The reader
 * renders when that field changes: a running engine changes the state several times a second, and a
 * reader of all of it would render each time.
 */
export function useTreeView<T>(store: TreeStore, select: (state: Snapshot) => T): T {
    return useSyncExternalStore(
        useCallback(
            (listener) => {
                const view = viewFor(store);
                view.listeners.add(listener);
                const unsubscribe = store.subscribe(listener);
                return () => {
                    unsubscribe();
                    view.listeners.delete(listener);
                };
            },
            [store],
        ),
        () => select(views.get(store)?.retained ?? store.getState()),
    );
}

/**
 * The tree and headers for figures derived from the whole tree. After an edit React first renders
 * with the previous pair, so the edit reaches the board and the notation without waiting for those
 * figures, then renders again with the new pair in the background; a newer edit restarts that
 * render with the newest pair. Root and headers travel as one pair, so a pass never combines a
 * newer Start path with an older tree. `pending` is true while the returned pair is older than
 * the one passed in.
 */
export function useSettledPair(root: TreeNode, headers: GameHeaders, documentId?: number) {
    const live = useMemo(() => ({ root, headers, documentId }), [root, headers, documentId]);
    const settled = useDeferredValue(live);
    return {
        root: settled.root,
        headers: settled.headers,
        /** The settled tree's document (`documentId`): a replaced tree is another document. */
        documentId: settled.documentId ?? null,
        pending: settled !== live,
    };
}

/** `useSettledPair` over the tab's tree view (the retained tree while a file install defers it). */
export function useSettledTree(store: TreeStore) {
    return useSettledPair(
        useTreeView(store, (s) => s.root),
        useTreeView(store, (s) => s.headers),
        useTreeView(store, (s) => s.documentId),
    );
}
