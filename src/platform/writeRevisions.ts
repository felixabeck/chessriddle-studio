import { useSyncExternalStore } from "react";
import type { PathRef } from "@/bindings";
import { capabilityKey } from "@/utils/pathCapabilities";

type CapabilityHandle = { id: PathRef };

function handleKey(handle: CapabilityHandle | null | undefined): string | null {
    if (handle == null) return null;
    try {
        return capabilityKey(handle);
    } catch {
        return null;
    }
}

/** Counts the writes Studio made to each resource, so its open readers read it again. */
export function createWriteRevisions<Handle extends CapabilityHandle>() {
    // Bound: one integer per resource written in this renderer session. Entries are never
    // removed; a recreated resource at the same handle must not fall back to a revision
    // its readers already saw.
    const revisions = new Map<string, number>();
    let total = 0;
    const listeners = new Set<() => void>();

    function record(handles: readonly (Handle | null | undefined)[]): void {
        const seen = new Set<string>();
        for (const handle of handles) {
            const key = handleKey(handle);
            if (key === null || seen.has(key)) continue;
            seen.add(key);
            revisions.set(key, (revisions.get(key) ?? 0) + 1);
        }
        if (seen.size === 0) return;
        total += 1;
        for (const listener of listeners) listener();
    }

    function revision(handle: Handle | null | undefined): number {
        const key = handleKey(handle);
        return key === null ? 0 : (revisions.get(key) ?? 0);
    }

    function subscribe(listener: () => void): () => void {
        listeners.add(listener);
        return () => {
            listeners.delete(listener);
        };
    }

    function useRevision(handle: Handle | null | undefined): number {
        return useSyncExternalStore(
            subscribe,
            () => revision(handle),
            () => revision(handle),
        );
    }

    /** Moves whenever any of `handles` is written. */
    function sumOfRevisions(handles: readonly (Handle | null | undefined)[]): number {
        let sum = 0;
        for (const handle of handles) sum += revision(handle);
        return sum;
    }

    function useSumOfRevisions(handles: readonly (Handle | null | undefined)[]): number {
        return useSyncExternalStore(
            subscribe,
            () => sumOfRevisions(handles),
            () => sumOfRevisions(handles),
        );
    }

    /** Moves whenever any resource is written, also one its reader does not know yet. */
    function useTotalRevision(): number {
        return useSyncExternalStore(
            subscribe,
            () => total,
            () => total,
        );
    }

    return {
        record,
        revision,
        sumOfRevisions,
        subscribe,
        useRevision,
        useSumOfRevisions,
        useTotalRevision,
    };
}
