import type { CoachError, CoachJob, JobPause, JobStepReport } from "@/bindings";
import type { CoachJobActivity } from "@/state/coachJobs";
import { FIRST_RETRY_MS, nextRetryMs } from "./retryWait";
import { MAX_ITEM_FAILURES_IN_A_ROW } from "./batchRuns";

/** How long the AI service may fail without one step in between before the job pauses. */
export const MAX_TROUBLE_MS = 60 * 60 * 1000;
/** When an item that waits, or a job another window works on, is looked at again. */
export const LOOK_AGAIN_MS = 60 * 1000;
/** After a step that was stopped while the job still runs, so nothing is asked in a tight loop. */
const AFTER_STOP_MS = 1_000;

/** Failures of the AI service that pass by themselves. */
const PASSING_ERRORS: ReadonlySet<CoachError> = new Set<CoachError>([
    "rateLimited",
    "providerOverloaded",
    "providerTimeout",
    "providerFailure",
    "network",
]);

/** Why a job pauses for each error the player can settle; every other one pauses it as `other`. */
const PAUSE_OF: Partial<Record<CoachError, JobPause>> = {
    unavailable: "coachOff",
    usageLimitReached: "usageLimit",
    creditsExhausted: "usageLimit",
    signInAgain: "signIn",
    signInFailed: "signIn",
    subscriptionNotEligible: "connection",
    notFound: "connection",
    needsRepair: "connection",
    keyRejected: "connection",
    keyRequired: "connection",
    modelUnavailable: "connection",
    noFunctionCalling: "connection",
    effortRejected: "connection",
};

/** What the runner needs from the window; tests give doubles. */
export type JobRunnerDeps = {
    /** The stored job, or `null` when it is gone. Fails when the store cannot be read. */
    readJob(): Promise<CoachJob | null>;
    /** Why the job must not go on now, asked right before each step. */
    mustPause(job: CoachJob): JobPause | null;
    /** Runs one step; ends early when `signal` aborts. */
    step(job: CoachJob, position: number, signal: AbortSignal): Promise<JobStepReport>;
    /** The code a refused step came back with; `null` when it failed in this window. */
    errorCode(cause: unknown): CoachError | null;
    pause(job: string, reason: JobPause): Promise<void>;
    onActivity(activity: CoachJobActivity): void;
    now(): number;
    /** Ends early, without an error, when `signal` aborts. */
    wait(ms: number, signal: AbortSignal): Promise<void>;
};

/** The first item that may be worked on now, or when the first one may. */
function nextItem(
    pending: readonly number[],
    notBefore: ReadonlyMap<number, number>,
    now: number,
): { position: number } | { waitUntil: number } {
    const ready = pending.find((position) => !notBefore.has(position));
    if (ready !== undefined) return { position: ready };
    const [first, at] = pending
        .map((position) => [position, notBefore.get(position) ?? now] as const)
        .reduce((earliest, item) => (item[1] < earliest[1] ? item : earliest));
    return at <= now ? { position: first } : { waitUntil: at };
}

/**
 * Works through the running job `id`, one step after the other, until it is done, paused or
 * stopped, or `signal` aborts. The items and what each step means for them are kept natively; here
 * is decided which item comes next, what is waited out and when the job pauses. An item that waits
 * for a save or for the engine goes behind the others. Fails only when the job cannot be read or
 * its pause cannot be stored.
 */
export async function runCoachJob(
    id: string,
    deps: JobRunnerDeps,
    signal: AbortSignal,
): Promise<void> {
    const notBefore = new Map<number, number>();
    let failuresInARow = 0;
    let retry = FIRST_RETRY_MS;
    let troubleSince: number | null = null;

    while (!signal.aborted) {
        const job = await deps.readJob();
        if (signal.aborted || job?.id !== id || job.status !== "running") return;
        const reason = deps.mustPause(job);
        if (reason !== null) return deps.pause(id, reason);
        if (job.pending.length === 0) return;
        const next = nextItem(job.pending, notBefore, deps.now());
        if ("waitUntil" in next) {
            deps.onActivity("waiting");
            await deps.wait(next.waitUntil - deps.now(), signal);
            continue;
        }
        const { position } = next;
        notBefore.delete(position);
        // While it is waited out, the line goes on saying so until a step works again.
        if (troubleSince === null) deps.onActivity("working");

        let error: CoachError | null = null;
        let outcome: JobStepReport["outcome"]["kind"] = "failed";
        try {
            const report = await deps.step(job, position, signal);
            outcome = report.outcome.kind;
            if (report.outcome.kind === "failed") error = report.outcome.error;
        } catch (cause) {
            if (signal.aborted) return;
            error = deps.errorCode(cause);
            // Nothing the AI service could recover from, so it is not waited out.
            if (error === null) return deps.pause(id, "other");
        }
        if (signal.aborted) return;

        if (error === "busy") {
            deps.onActivity("otherWindow");
            await deps.wait(LOOK_AGAIN_MS, signal);
            continue;
        }
        if (error === "cancelled" || outcome === "stopped") {
            await deps.wait(AFTER_STOP_MS, signal);
            continue;
        }
        if (error !== null) {
            if (!PASSING_ERRORS.has(error)) return deps.pause(id, PAUSE_OF[error] ?? "other");
            troubleSince ??= deps.now();
            if (deps.now() - troubleSince >= MAX_TROUBLE_MS) return deps.pause(id, "provider");
            deps.onActivity("retrying");
            await deps.wait(retry, signal);
            retry = nextRetryMs(retry);
            continue;
        }
        if (outcome === "unsaved" || outcome === "waitingForEngine") {
            notBefore.set(position, deps.now() + LOOK_AGAIN_MS);
        }
        // Of these the AI service was asked nothing.
        if (outcome === "skipped" || outcome === "unsaved") continue;
        troubleSince = null;
        retry = FIRST_RETRY_MS;
        if (outcome === "itemFailed") failuresInARow += 1;
        // A wait for the engine says nothing about the items.
        else if (outcome === "worked") failuresInARow = 0;
        if (failuresInARow >= MAX_ITEM_FAILURES_IN_A_ROW) return deps.pause(id, "failures");
    }
}
