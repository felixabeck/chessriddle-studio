import { useSyncExternalStore } from "react";
import type { DatabaseHandle } from "@/bindings";
import { errorUnlessCancelled } from "@/platform/errors";
import { cancellationError } from "@/platform/tauri";
import {
    fetchBatchCounts,
    type TreeStatistics,
    type TreeStatisticsEntry,
} from "@/utils/repertoire";

/**
 * Reference statistics kept for the session (d-20261206-03, scheduling d-20261208-04 and -05): per board
 * state (`getBoardState`) the compact entry the repertoire views use, for one reference identity at
 * a time. The store lives as long as the renderer; the native counts it asks for survive a restart
 * (`searchPositionsCounts`).
 *
 * Consumers declare what they want (a demand per consumer, replaced on every change and removed on
 * unmount); the store decides what to fetch. A position the native counts store has not seen costs
 * a scan of the whole reference database, so:
 * - one batch scans at a time; a cursor read may run beside a tree batch that is a first load;
 * - a running batch is cancelled only when its identity is left or nobody wants its positions any
 *   more, never because a tree was edited or a cursor moved;
 * - a cursor read is sent at once and takes every missing tree position along (a scan costs about
 *   the same for one position or a few); tree positions an edit adds without a cursor read are sent
 *   together once the demands were quiet for `QUIET_MS`, at the latest `MAX_DEFER_MS` after the
 *   first unsent change; a first load is sent at once, its cursor position alone first;
 * - a failed batch stops what failed until Retry (no automatic resend, one notice per batch).
 *
 * Bound: `REFERENCE_STATISTICS_BOUND` positions, twice the repertoire tree bound of 100,000 nodes.
 * An insert that would pass it first drops every position no demand wants; positions a demand
 * wants are always kept, so above the bound the store holds only what the open views want.
 */
export const REFERENCE_STATISTICS_BOUND = 200_000;
/** How long the tree demands stay unchanged before the positions an edit added are sent. */
export const QUIET_MS = 1_000;
/** The longest an added position waits for quiet demands: continuous editing still refreshes. */
export const MAX_DEFER_MS = 5_000;

/** A position the reference database has no games for: nothing ends or continues there. */
const EMPTY_ENTRY: TreeStatisticsEntry = Object.freeze({ moves: [], total: 0 });

export type StatisticsDemandKind = "tree" | "cursor";

export type StatisticsDemand = {
    identity: string;
    database: DatabaseHandle;
    /** Board states (`getBoardState`). */
    fens: readonly string[];
    /** A whole tree's positions, or the cursor's position (read first, never deferred). */
    kind: StatisticsDemandKind;
    /**
     * The tree document the positions belong to: its `documentId` and root board state (an import
     * can replace the root without a new `documentId`). A tree demand whose consumer has not yet
     * had every position of this document held is a first load and is sent at once.
     */
    document?: string | null;
    /** Called when a batch carrying one of this demand's positions fails (one consumer per batch). */
    onFailure: (error: unknown) => void;
};

type Consumer = object;

type DemandRecord = {
    demand: StatisticsDemand;
    /** `firstLoadKey` of the last identity and document whose positions were all held. */
    completeFor: string | null;
};

type Batch = {
    identity: string;
    fens: ReadonlySet<string>;
    kinds: ReadonlySet<StatisticsDemandKind>;
    /** A tree batch carrying a consumer's first load: a cursor read may run beside it. */
    firstLoad: boolean;
    controller: AbortController;
    progressId: string;
};

let identity: string | null = null;
let entries: TreeStatistics = new Map();
const demands = new Map<Consumer, DemandRecord>();
/** The one scanning batch. */
let active: Batch | null = null;
/** A cursor read beside a first-load tree batch. */
let beside: Batch | null = null;
/** Positions whose last tree batch failed, under the current identity, until Retry. */
let failedTree = new Set<string>();
/** Positions whose last cursor read failed, under the current identity, until Retry. */
let failedCursor = new Set<string>();
/** When the tree demands last changed. */
let lastTreeChange = 0;
/** When a missing tree position was first left unsent, or null with none waiting. */
let firstUnsentAt: number | null = null;
/** Retry makes the waiting tree positions due at once. */
let treeDueNow = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let schedulePending = false;
let timerAt: number | null = null;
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

function firstLoadKey(record: DemandRecord): string {
    return JSON.stringify([record.demand.identity, record.demand.document ?? null]);
}

function clearTimer() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    timerAt = null;
}

/** A new identity discards every held position, failure and wait, and cancels the old batches. */
function enterIdentity(next: string) {
    if (identity === next) return;
    identity = next;
    entries = new Map();
    // Nothing is held any more: every consumer's next load is a first load.
    for (const record of demands.values()) record.completeFor = null;
    failedTree = new Set();
    failedCursor = new Set();
    firstUnsentAt = null;
    treeDueNow = false;
    clearTimer();
    const running = [active, beside];
    active = null;
    beside = null;
    for (const batch of running) batch?.controller.abort();
    emit();
}

/** The current identity's demands. */
function currentDemands(): DemandRecord[] {
    return [...demands.values()].filter((record) => record.demand.identity === identity);
}

/** Every position a demand of the current identity wants. */
function wantedPositions(): Set<string> {
    const wanted = new Set<string>();
    for (const record of currentDemands()) {
        for (const fen of record.demand.fens) wanted.add(fen);
    }
    return wanted;
}

/**
 * Whether one of the demand's positions waits for Retry: not held, and its last read of the
 * demand's kind failed. The scheduler and the consumer's state both ask this.
 */
function demandFailed(demand: StatisticsDemand): boolean {
    const failed = demand.kind === "tree" ? failedTree : failedCursor;
    return demand.fens.some((fen) => !entries.has(fen) && failed.has(fen));
}

/** A tree position carried by any running batch. */
function inFlight(fen: string): boolean {
    return active?.fens.has(fen) === true || beside?.fens.has(fen) === true;
}

/** A cursor position carried by a running batch that reads cursor positions. */
function cursorInFlight(fen: string): boolean {
    return [active, beside].some((batch) => batch?.kinds.has("cursor") && batch.fens.has(fen));
}

/**
 * Keeps a reply. Past the bound, positions no demand wants go first; wanted positions are always
 * kept (dropping one would send it again), so above the bound the store holds only what the open
 * views' trees want, each within the tree bound.
 */
function keepAnswer(answered: TreeStatistics) {
    let added = 0;
    for (const fen of answered.keys()) if (!entries.has(fen)) added += 1;
    if (entries.size + added > REFERENCE_STATISTICS_BOUND) {
        const keep = wantedPositions();
        for (const fen of entries.keys()) if (!keep.has(fen)) entries.delete(fen);
        for (const fen of answered.keys()) {
            if (!keep.has(fen)) answered.delete(fen);
        }
    }
    for (const [fen, entry] of answered) entries.set(fen, entry);
}

/**
 * Reports a failed batch once, through one consumer of the batch's kind (tree first) that still
 * wants one of its positions; with none, nobody waits for it and there is no notice.
 */
function reportFailure(batch: Batch, error: unknown) {
    for (const kind of ["tree", "cursor"] as const) {
        if (!batch.kinds.has(kind)) continue;
        for (const record of currentDemands()) {
            if (record.demand.kind !== kind) continue;
            // A position another batch answered meanwhile failed for nobody.
            if (record.demand.fens.some((fen) => !entries.has(fen) && batch.fens.has(fen))) {
                record.demand.onFailure(error);
                return;
            }
        }
    }
}

function startBatch(
    database: DatabaseHandle,
    fens: ReadonlySet<string>,
    kinds: ReadonlySet<StatisticsDemandKind>,
    firstLoad: boolean,
): Batch {
    const batch: Batch = {
        identity: identity!,
        fens,
        kinds,
        firstLoad,
        controller: new AbortController(),
        progressId: `coverage-calc:${crypto.randomUUID()}`,
    };
    const { signal } = batch.controller;
    const release = () => {
        if (active === batch) active = null;
        if (beside === batch) beside = null;
    };
    fetchBatchCounts([...fens], database, signal, batch.progressId)
        .then((converted) => {
            // A late reply for a cancelled batch or an old identity stores nothing.
            if (signal.aborted || identity !== batch.identity) throw cancellationError();
            // Only what was asked is kept; a position without a reply has no games.
            const answered: TreeStatistics = new Map();
            for (const fen of fens) {
                answered.set(fen, converted.get(fen) ?? EMPTY_ENTRY);
                failedTree.delete(fen);
                failedCursor.delete(fen);
            }
            keepAnswer(answered);
        })
        .catch((error: unknown) => {
            // A batch this store cancelled ends without a mark or a notice.
            if (signal.aborted || identity !== batch.identity) return;
            // A position another batch answered meanwhile is held, not failed.
            for (const fen of fens) {
                if (entries.has(fen)) continue;
                if (kinds.has("tree")) failedTree.add(fen);
                if (kinds.has("cursor")) failedCursor.add(fen);
            }
            // A cancellation the store did not cause (native) is a failure without a notice.
            if (errorUnlessCancelled(error)) reportFailure(batch, error);
        })
        .finally(() => {
            release();
            emit();
            schedule();
        });
    return batch;
}

/** Cancels a running batch none of whose positions any demand of its identity still wants. */
function cancelUnwanted() {
    const wanted = wantedPositions();
    for (const batch of [active, beside]) {
        if (!batch) continue;
        let still = false;
        for (const fen of batch.fens) {
            if (wanted.has(fen)) {
                still = true;
                break;
            }
        }
        if (!still) {
            batch.controller.abort();
            if (active === batch) active = null;
            if (beside === batch) beside = null;
        }
    }
}

function armTimer(at: number) {
    if (timer !== null && timerAt === at) return;
    clearTimer();
    timerAt = at;
    timer = setTimeout(
        () => {
            timer = null;
            timerAt = null;
            schedule();
        },
        Math.max(0, at - Date.now()),
    );
}

/** Starts what is due, given the demands, the held positions, failures and the running batches. */
function schedule() {
    if (identity === null) return;
    cancelUnwanted();
    const records = currentDemands();
    if (records.length === 0) {
        clearTimer();
        firstUnsentAt = null;
        emit();
        return;
    }
    // Consumers whose positions are all held have completed this document.
    for (const record of records) {
        if (record.demand.kind !== "tree") continue;
        if (record.demand.fens.every((fen) => entries.has(fen))) {
            record.completeFor = firstLoadKey(record);
        }
    }

    const database = records[0].demand.database;
    const cursorMissing = new Set<string>();
    const treeMissing = new Set<string>();
    let firstLoad = false;
    for (const record of records) {
        const { kind, fens } = record.demand;
        if (kind === "cursor") {
            for (const fen of fens) {
                if (entries.has(fen) || failedCursor.has(fen) || cursorInFlight(fen)) continue;
                cursorMissing.add(fen);
            }
            continue;
        }
        // Fail-closed per consumer: one whose positions include a failed one sends nothing more
        // until Retry (it shows the failure); the others go on.
        if (demandFailed(record.demand)) continue;
        let recordMissing = false;
        for (const fen of fens) {
            if (entries.has(fen) || inFlight(fen)) continue;
            treeMissing.add(fen);
            recordMissing = true;
        }
        if (recordMissing && record.completeFor !== firstLoadKey(record)) firstLoad = true;
    }

    const now = Date.now();
    if (treeMissing.size === 0) {
        firstUnsentAt = null;
        treeDueNow = false;
    } else {
        firstUnsentAt ??= now;
    }
    const dueAt =
        firstUnsentAt === null
            ? null
            : Math.min(lastTreeChange + QUIET_MS, firstUnsentAt + MAX_DEFER_MS);
    const treeDue =
        treeMissing.size > 0 && (firstLoad || treeDueNow || (dueAt !== null && now >= dueAt));

    let treeSent = false;
    if (active === null) {
        let fens: Set<string> | null = null;
        const kinds = new Set<StatisticsDemandKind>();
        if (firstLoad && cursorMissing.size > 0) {
            // A first load can scan for a minute: the cursor's position is read alone first, as a
            // one-position scan is quick, and the tree's batch follows when it ends. A failure
            // here is the cursor's only; the tree still sends the position.
            fens = cursorMissing;
            kinds.add("cursor");
        } else if (cursorMissing.size > 0 || treeDue) {
            // A cursor read takes every missing tree position along. The batch is the tree's too
            // when the tree misses one of its positions (the cursor's included), so a failure
            // stops both until Retry.
            fens = new Set([...cursorMissing, ...treeMissing]);
            if (cursorMissing.size > 0) kinds.add("cursor");
            if (treeMissing.size > 0) kinds.add("tree");
        }
        if (fens !== null) {
            active = startBatch(database, fens, kinds, kinds.has("tree") && firstLoad);
            if (kinds.has("tree")) {
                treeSent = true;
                firstUnsentAt = null;
                treeDueNow = false;
            }
        }
    } else if (beside === null && active.firstLoad && cursorMissing.size > 0) {
        beside = startBatch(database, cursorMissing, new Set(["cursor"]), false);
    }

    // The batch ending re-schedules; a timer is needed only for positions waiting to become due.
    if (!treeSent && !treeDue && dueAt !== null) armTimer(dueAt);
    else clearTimer();
    // A consumer's state (failed, the batch carrying its positions) may have changed with its
    // demand even when nothing started: every pass lets the hooks re-read it.
    emit();
}

/**
 * Declares what `consumer` wants now, replacing its previous demand; `null` removes it. A demand of
 * a new identity enters that identity (discarding the old one's positions and batches). Call it
 * from effects, never during render.
 */
export function setStatisticsDemand(consumer: Consumer, demand: StatisticsDemand | null): void {
    const previous = demands.get(consumer);
    if (demand === null) {
        if (!previous) return;
        demands.delete(consumer);
        if (previous.demand.kind === "tree") lastTreeChange = Date.now();
        scheduleSoon();
        return;
    }
    enterIdentity(demand.identity);
    const completeFor =
        previous && previous.demand.identity === demand.identity ? previous.completeFor : null;
    demands.set(consumer, { demand, completeFor });
    if (demand.kind === "tree") lastTreeChange = Date.now();
    scheduleSoon();
}

/**
 * Schedules once the task's other demand changes are in: one commit sets the tree's and the
 * cursor's demands one effect after the other (the cursor is read first on a first load), and a
 * panel switch unmounts one consumer and mounts the next, so a running scan stays for that one.
 */
function scheduleSoon() {
    if (schedulePending) return;
    schedulePending = true;
    queueMicrotask(() => {
        schedulePending = false;
        schedule();
    });
}

/** Clears every failure of the current identity and sends what waits at once. */
export function retryStatistics(): void {
    if (failedTree.size === 0 && failedCursor.size === 0) return;
    failedTree = new Set();
    failedCursor = new Set();
    treeDueNow = true;
    schedule();
}

export type StatisticsDemandState = {
    /** One of the demand's positions failed and waits for Retry. */
    failed: boolean;
    /** The progress id of the running batch carrying the demand's missing positions. */
    progressId: string | null;
};

const IDLE_STATE: StatisticsDemandState = Object.freeze({ failed: false, progressId: null });

/**
 * The failure and progress of `consumer`'s demand for `fens` under `requested`, re-read on every
 * store change. In the render that changes the positions or the reference the store still holds
 * the previous demand: idle until the new one is declared.
 */
export function statisticsDemandState(
    consumer: Consumer,
    requested: string,
    fens: readonly string[],
): StatisticsDemandState {
    const record = demands.get(consumer);
    if (
        !record ||
        identity !== requested ||
        record.demand.identity !== requested ||
        record.demand.fens !== fens
    ) {
        return IDLE_STATE;
    }
    const failed = demandFailed(record.demand);
    let carrier: Batch | null = null;
    for (const fen of record.demand.fens) {
        if (entries.has(fen)) continue;
        if (active?.fens.has(fen)) carrier = active;
        else if (beside?.fens.has(fen)) carrier = beside;
        if (carrier) break;
    }
    if (!failed && !carrier) return IDLE_STATE;
    return { failed, progressId: carrier?.progressId ?? null };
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

/**
 * Makes the tree positions waiting for quiet demands due now. For tests above the store, whose
 * timing the store's own tests cover with fake timers.
 */
export function sendWaitingStatisticsForTests(): void {
    treeDueNow = true;
    schedule();
}

export function resetReferenceStatisticsForTests(): void {
    schedulePending = false;
    const running = [active, beside];
    active = null;
    beside = null;
    for (const batch of running) batch?.controller.abort();
    clearTimer();
    demands.clear();
    identity = null;
    entries = new Map();
    failedTree = new Set();
    failedCursor = new Set();
    lastTreeChange = 0;
    firstUnsentAt = null;
    treeDueNow = false;
    version = 0;
}
