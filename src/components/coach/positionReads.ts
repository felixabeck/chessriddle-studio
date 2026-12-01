import { useSyncExternalStore } from "react";

/**
 * The window's newest position read until its command has settled (Coach P1, plan 5c S2). The
 * native side reads one position per window at a time, and an ended read keeps that slot until
 * its command returns; so the lesson dialog's picture part and the import's review both hold
 * their reading buttons while a read of either has not settled, instead of meeting `busy`. The
 * tracker outlives the components that started the read.
 */
let unsettled: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify() {
    for (const listener of listeners) listener();
}

/** Notes `call` as the window's newest position read; answers when it has settled either way. */
export function trackPositionRead(call: Promise<unknown>): Promise<void> {
    const settled: Promise<void> = call.then(
        () => undefined,
        () => undefined,
    );
    unsettled = settled;
    notify();
    void settled.then(() => {
        if (unsettled !== settled) return;
        unsettled = null;
        notify();
    });
    return settled;
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

function snapshot(): boolean {
    return unsettled !== null;
}

/** Whether a position read of this window, by any component, has not settled yet. */
export function usePositionReadUnsettled(): boolean {
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}
