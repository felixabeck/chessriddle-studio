import { useSyncExternalStore } from "react";

// The rating fills that are writing, by the identity of the run that started them (player name,
// linked ID and databases). A write outlives the card that started it: its own database revision
// reloads the card's data, which remounts the card mid-write, so the job cannot be owned by the
// component. The registry is the owner: an entry exists exactly while its job runs, is removed on
// every exit path, and at most one job runs per identity.

const running = new Set<string>();
const listeners = new Set<() => void>();

function changed() {
    for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

/** Whether a fill with this identity is writing; a card mounted mid-write stays busy. */
export function useRatingFillRunning(identity: string): boolean {
    return useSyncExternalStore(subscribe, () => running.has(identity));
}

/**
 * Runs the job unless one with this identity is already writing; returns whether it ran. The
 * entry is removed when the job settles, whether it succeeded or failed.
 */
export async function runRatingFillJob(
    identity: string,
    job: () => Promise<void>,
): Promise<boolean> {
    if (running.has(identity)) return false;
    running.add(identity);
    changed();
    try {
        await job();
    } finally {
        running.delete(identity);
        changed();
    }
    return true;
}
