import { useSyncExternalStore } from "react";
import type { DatabaseHandle } from "@/bindings";
import { errorUnlessCancelled } from "@/platform/errors";
import { cancellationError } from "@/platform/tauri";
import {
    fetchBatchStatistics,
    treeStatisticsFromBatch,
    type TreeStatistics,
    type TreeStatisticsEntry,
} from "@/utils/repertoire";

/**
 * Reference statistics kept for the session (d-20261206-03): per board state
 * (`getBoardState`) the compact entry the repertoire views use, for one reference identity at a
 * time. Nothing is persisted; the store lives as long as the renderer.
 *
 * Bound: at most `REFERENCE_STATISTICS_BOUND` positions, twice the repertoire tree bound of 100,000
 * nodes. An insert that would pass it first drops every position the waiting requests did not ask
 * for; when the requested positions alone pass it, the reply is returned and not kept.
 */
export const REFERENCE_STATISTICS_BOUND = 200_000;

/** A position the reference database has no games for: nothing ends or continues there. */
const EMPTY_ENTRY: TreeStatisticsEntry = Object.freeze({ moves: [], total: 0 });

type Batch = {
    identity: string;
    /** How many positions the batch fetches. */
    size: number;
    controller: AbortController;
    progressId: string;
    waiters: number;
    /** The positions every waiting request asked for; the bound never drops them. */
    keep: Set<string>;
    done: Promise<TreeStatistics>;
};

let identity: string | null = null;
let entries: TreeStatistics = new Map();
/** Running tree batches by position. */
const running = new Map<string, Batch>();
/** Running cursor batches by position. */
const runningPriority = new Map<string, Batch>();
let version = 0;
const listeners = new Set<() => void>();

function emit() {
    version += 1;
    for (const listener of listeners) listener();
}

/**
 * The content identity of a reference database for this store: its resolved key, its linked
 * collection's generation and this renderer's write revision of it.
 */
export function referenceStatisticsIdentity(
    referenceKey: string,
    generation: string | null | undefined,
    writes: number,
): string {
    return JSON.stringify([referenceKey, generation ?? null, writes]);
}

/** A new identity discards every held position and cancels the old identity's batches. */
function enterIdentity(next: string) {
    if (identity === next) return;
    identity = next;
    entries = new Map();
    const batches = new Set([...running.values(), ...runningPriority.values()]);
    running.clear();
    runningPriority.clear();
    for (const batch of batches) batch.controller.abort();
    emit();
}

function throwIfCancelled(signal: AbortSignal, requested: string) {
    if (signal.aborted || identity !== requested) throw cancellationError();
}

/** Resolves when the promise settles or rejects with a cancellation when the signal aborts first. */
function untilSettledOrAborted(promise: Promise<unknown>, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(cancellationError());
        if (signal.aborted) return onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(
            () => {
                signal.removeEventListener("abort", onAbort);
                resolve();
            },
            () => {
                signal.removeEventListener("abort", onAbort);
                resolve();
            },
        );
    });
}

function keepAnswer(answered: TreeStatistics, keep: ReadonlySet<string>) {
    let added = 0;
    for (const fen of answered.keys()) if (!entries.has(fen)) added += 1;
    if (entries.size + added > REFERENCE_STATISTICS_BOUND) {
        for (const fen of entries.keys()) if (!keep.has(fen)) entries.delete(fen);
        added = 0;
        for (const fen of answered.keys()) if (!entries.has(fen)) added += 1;
        if (entries.size + added > REFERENCE_STATISTICS_BOUND) return;
    }
    for (const [fen, entry] of answered) entries.set(fen, entry);
    emit();
}

function startBatch(
    request: ReferenceStatisticsRequest,
    fens: readonly string[],
    priority: boolean,
): Batch {
    const controller = new AbortController();
    const byPosition = priority ? runningPriority : running;
    const batch: Batch = {
        identity: request.identity,
        size: fens.length,
        controller,
        progressId: `coverage-calc:${crypto.randomUUID()}`,
        waiters: 0,
        keep: new Set(),
        done: Promise.resolve(new Map()),
    };
    for (const fen of fens) byPosition.set(fen, batch);
    // A cancelled batch takes no new waiters: a request that follows at once sends its positions.
    const release = () => {
        for (const fen of fens) if (byPosition.get(fen) === batch) byPosition.delete(fen);
    };
    controller.signal.addEventListener("abort", release, { once: true });
    batch.done = fetchBatchStatistics(
        fens,
        request.database,
        null,
        controller.signal,
        batch.progressId,
    )
        .then((raw) => {
            // A late reply for a cancelled batch or an old identity stores nothing.
            if (controller.signal.aborted || identity !== batch.identity) {
                throw cancellationError();
            }
            // Only what was asked is kept; a position without a reply has no games.
            const converted = treeStatisticsFromBatch(raw);
            const answered: TreeStatistics = new Map();
            for (const fen of fens) answered.set(fen, converted.get(fen) ?? EMPTY_ENTRY);
            keepAnswer(answered, batch.keep);
            return answered;
        })
        .catch((error: unknown) => {
            // One report per failed batch, however many requests wait for it.
            if (errorUnlessCancelled(error) && !controller.signal.aborted) {
                request.onFailure(error);
            }
            throw error;
        })
        .finally(release);
    // Waiters observe the outcome; a batch nobody waits for any more must not reject unhandled.
    batch.done.catch(() => undefined);
    return batch;
}

export type ReferenceStatisticsRequest = {
    identity: string;
    database: DatabaseHandle;
    /** Board states (`getBoardState`). */
    fens: readonly string[];
    signal: AbortSignal;
    /**
     * A cursor's one-position read. It shares only other cursor reads, and a tree request that
     * would send more than one position starts after every running cursor read has ended.
     */
    priority?: boolean;
    /** Called once when a batch this request started fails (not when it is cancelled). */
    onFailure: (error: unknown) => void;
    /** The progress id of the largest batch this request waits for, once it is known. */
    onProgressId?: (progressId: string) => void;
};

/**
 * The statistics of every requested position. Held positions are answered from the store, those
 * another request is fetching are awaited, and only the rest are sent, in one batch. A batch is
 * cancelled when its last waiter aborts. Rejects with the batch's error, or with a cancellation
 * when the signal aborts or the identity changes.
 */
export async function requestReferenceStatistics(
    request: ReferenceStatisticsRequest,
): Promise<TreeStatistics> {
    const { signal, fens } = request;
    const priority = request.priority === true;
    enterIdentity(request.identity);
    throwIfCancelled(signal, request.identity);

    // Positions a tree request would send itself or take from a cursor read.
    const unknownCount = () => {
        let count = 0;
        for (const fen of fens) if (!entries.has(fen) && !running.has(fen)) count += 1;
        return count;
    };
    if (!priority) {
        // A cursor read started in the same commit registers first; then wait until no cursor read
        // runs (one that starts meanwhile is waited for too) before a whole-tree batch takes the
        // database.
        await Promise.resolve();
        throwIfCancelled(signal, request.identity);
        while (runningPriority.size > 0 && unknownCount() > 1) {
            const cursorReads = new Set(runningPriority.values());
            await untilSettledOrAborted(
                Promise.allSettled([...cursorReads].map((batch) => batch.done)),
                signal,
            );
            throwIfCancelled(signal, request.identity);
        }
    }

    const result: TreeStatistics = new Map();
    const toSend: string[] = [];
    const waitOn = new Set<Batch>();
    for (const fen of fens) {
        const held = entries.get(fen);
        if (held) {
            result.set(fen, held);
            continue;
        }
        const fetching = runningPriority.get(fen) ?? (priority ? undefined : running.get(fen));
        if (fetching) waitOn.add(fetching);
        else toSend.push(fen);
    }
    if (toSend.length > 0) waitOn.add(startBatch(request, toSend, priority));
    if (waitOn.size === 0) return result;

    const batches = [...waitOn];
    for (const batch of batches) {
        batch.waiters += 1;
        for (const fen of fens) batch.keep.add(fen);
    }
    // Leaving a batch cancels it when it was its last waiter: on abort, on another batch's failure,
    // and harmlessly after it answered.
    let detached = false;
    const detach = () => {
        if (detached) return;
        detached = true;
        for (const batch of batches) {
            batch.waiters -= 1;
            if (batch.waiters === 0) batch.controller.abort();
        }
    };
    const largest = batches.reduce((a, b) => (b.size > a.size ? b : a));
    request.onProgressId?.(largest.progressId);
    signal.addEventListener("abort", detach, { once: true });
    try {
        const replies = await new Promise<TreeStatistics[]>((resolve, reject) => {
            const cancel = () => reject(cancellationError());
            if (signal.aborted) return cancel();
            signal.addEventListener("abort", cancel, { once: true });
            // A batch is cancelled by a new identity: its waiters end at once, not at its reply.
            for (const batch of batches) {
                batch.controller.signal.addEventListener("abort", cancel, { once: true });
            }
            Promise.all(batches.map((batch) => batch.done)).then(resolve, reject);
        });
        for (const reply of replies) {
            for (const fen of fens) {
                const entry = reply.get(fen);
                if (entry && !result.has(fen)) result.set(fen, entry);
            }
        }
        return result;
    } finally {
        signal.removeEventListener("abort", detach);
        detach();
    }
}

/** Every requested position from the store, or null while one of them is not held. */
export function heldReferenceStatistics(
    requested: string,
    fens: readonly string[],
): TreeStatistics | null {
    if (identity !== requested) return null;
    const held: TreeStatistics = new Map();
    for (const fen of fens) {
        const entry = entries.get(fen);
        if (!entry) return null;
        held.set(fen, entry);
    }
    return held;
}

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function getVersion() {
    return version;
}

/** Changes whenever the store's content changes, so a consumer re-reads what it holds. */
export function useReferenceStatisticsVersion(): number {
    return useSyncExternalStore(subscribe, getVersion, getVersion);
}

export function resetReferenceStatisticsForTests(): void {
    const batches = new Set([...running.values(), ...runningPriority.values()]);
    running.clear();
    runningPriority.clear();
    for (const batch of batches) batch.controller.abort();
    identity = null;
    entries = new Map();
    version = 0;
}
