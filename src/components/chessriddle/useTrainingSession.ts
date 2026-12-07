import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { TreeStore } from "@/state/store/tree";
import { chessRiddleTrainingSessions as sessions } from "@/state/chessRiddleTraining";

export function useTrainingSession(id: string, retryFailedAvailabilityOnMount = false) {
    const retryOnMount = useRef(retryFailedAvailabilityOnMount);
    retryOnMount.current = retryFailedAvailabilityOnMount;
    const subscribe = useCallback((listener: () => void) => sessions.subscribe(id, listener), [id]);
    const snapshot = useCallback(() => sessions.ensure(id), [id]);
    const session = useSyncExternalStore(subscribe, snapshot);
    useEffect(() => {
        const state = sessions.get(id);
        if (
            state?.available === null &&
            (state.failedOperation !== "availability" || retryOnMount.current)
        )
            void sessions.available(id);
    }, [id]);
    return session;
}

const noTree = () => () => {};
/**
 * The training tree's current state, subscribed so each move re-renders the reader. A plain
 * `getState()` during render is cached by the React Compiler while the store stays the same.
 */
export function useTrainingTree(treeStore: TreeStore | null) {
    const subscribe = useCallback(
        (listener: () => void) => (treeStore ? treeStore.subscribe(listener) : noTree()),
        [treeStore],
    );
    const snapshot = useCallback(() => treeStore?.getState(), [treeStore]);
    return useSyncExternalStore(subscribe, snapshot);
}
