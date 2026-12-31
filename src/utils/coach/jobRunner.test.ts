import { describe, expect, test } from "vitest";
import type { CoachError, CoachJob, JobPause, JobStepOutcome } from "@/bindings";
import type { CoachJobActivity } from "@/state/coachJobs";
import { type JobRunnerDeps, LOOK_AGAIN_MS, MAX_TROUBLE_MS, runCoachJob } from "./jobRunner";

const failed = (error: CoachError): JobStepOutcome => ({ kind: "failed", error });

/** A stored job whose steps end as `script` says; a finished item leaves `pending`. */
function bench(items: number, script: (position: number, step: number) => JobStepOutcome | Error) {
    const job: CoachJob = {
        id: "job",
        title: "Translate",
        status: "running",
        connection: "conn",
        total: items,
        done: 0,
        pending: Array.from({ length: items }, (_, index) => index),
        exceptions: [],
        changes: 0,
    };
    const controller = new AbortController();
    const state = {
        clock: 0,
        steps: [] as number[],
        waits: [] as number[],
        activities: [] as CoachJobActivity[],
        guard: (() => null) as (job: CoachJob) => JobPause | null,
        job,
        controller,
    };
    const deps: JobRunnerDeps = {
        readJob: async () => ({ ...job, pending: [...job.pending] }),
        mustPause: (current) => state.guard(current),
        step: async (_job, position) => {
            state.steps.push(position);
            if (state.steps.length > 500) throw new Error("the runner does not end");
            const outcome = script(position, state.steps.length - 1);
            if (outcome instanceof Error) throw outcome;
            if (outcome.kind === "worked" || outcome.kind === "skipped") {
                job.pending = job.pending.filter((item) => item !== position);
                if (job.pending.length === 0) job.status = "finished";
            }
            return { outcome, job };
        },
        errorCode: (cause) =>
            (cause as Error).message === "local" ? null : ((cause as Error).message as CoachError),
        pause: async (_id, reason) => {
            job.status = "paused";
            job.pause = reason;
        },
        onActivity: (activity) => state.activities.push(activity),
        now: () => state.clock,
        wait: async (ms) => {
            state.waits.push(ms);
            state.clock += ms;
        },
    };
    return { ...state, state, run: () => runCoachJob("job", deps, controller.signal), deps };
}

const WORKED: JobStepOutcome = { kind: "worked" };

test("works through every item in order and ends with the job", async () => {
    const { state, run } = bench(4, () => WORKED);
    await run();
    expect(state.steps).toEqual([0, 1, 2, 3]);
    expect(state.job.status).toBe("finished");
    expect(state.waits).toEqual([]);
});

test("a setting that does not let it go on pauses it before the step, with the reason", async () => {
    for (const reason of ["notice", "otherLibrary", "writesOff"] as const) {
        const { state, run } = bench(3, () => WORKED);
        // Changed by the player after the first item.
        state.guard = () => (state.steps.length === 1 ? reason : null);
        await run();
        expect(state.steps).toEqual([0]);
        expect(state.job).toMatchObject({ status: "paused", pause: reason, pending: [1, 2] });
    }
});

describe("the AI service", () => {
    test("a failure that passes is waited out with growing pauses, and the item stays", async () => {
        const errors: CoachError[] = [
            "rateLimited",
            "providerOverloaded",
            "providerTimeout",
            "network",
            "providerFailure",
        ];
        const { state, run } = bench(2, (_, step) =>
            errors[step] ? failed(errors[step]) : WORKED,
        );
        await run();
        expect(state.steps).toEqual([0, 0, 0, 0, 0, 0, 1]);
        expect(state.waits).toEqual([5_000, 10_000, 20_000, 40_000, 80_000]);
        // The line says so until a step works again.
        expect(state.activities.slice(0, 6)).toEqual([
            "working",
            "retrying",
            "retrying",
            "retrying",
            "retrying",
            "retrying",
        ]);
        expect(state.activities.at(-1)).toBe("working");
    });

    test("an hour without one step in between pauses the job", async () => {
        const { state, run } = bench(1, () => failed("rateLimited"));
        await run();
        expect(state.job).toMatchObject({ status: "paused", pause: "provider", pending: [0] });
        expect(state.clock).toBeGreaterThanOrEqual(MAX_TROUBLE_MS);
        expect(state.clock).toBeLessThan(MAX_TROUBLE_MS + 6 * 60 * 1000);
    });

    test("a step that works starts the hour and the pauses again", async () => {
        const { state, run } = bench(30, (_, step) =>
            step % 6 === 5 ? WORKED : failed("network"),
        );
        await run();
        expect(state.job.status).toBe("finished");
        expect(state.clock).toBeGreaterThan(MAX_TROUBLE_MS);
        expect(Math.max(...state.waits)).toBe(80_000);
    });

    test("what the player has to settle pauses at once with its reason", async () => {
        const reasons: [CoachError, JobPause][] = [
            ["usageLimitReached", "usageLimit"],
            ["creditsExhausted", "usageLimit"],
            ["signInAgain", "signIn"],
            ["signInFailed", "signIn"],
            ["subscriptionNotEligible", "connection"],
            ["needsRepair", "connection"],
            ["keyRequired", "connection"],
            ["notFound", "connection"],
            ["keyRejected", "connection"],
            ["modelUnavailable", "connection"],
            ["noFunctionCalling", "connection"],
            ["effortRejected", "connection"],
            ["unavailable", "coachOff"],
            ["storage", "other"],
            ["invalidInput", "other"],
        ];
        for (const [error, reason] of reasons) {
            // As the step's own outcome and as the refused command.
            for (const end of [failed(error), new Error(error)]) {
                const { state, run } = bench(2, () => end);
                await run();
                expect({ error, steps: state.steps }).toEqual({ error, steps: [0] });
                expect({ error, pause: state.job.pause }).toEqual({ error, pause: reason });
                expect(state.waits).toEqual([]);
            }
        }
    });
});

test("three items that fail in a row pause the job; one that works in between does not", async () => {
    const failing = bench(9, () => ({ kind: "itemFailed" }));
    await failing.run();
    expect(failing.state.steps).toHaveLength(3);
    expect(failing.state.job.pause).toBe("failures");

    const mixed = bench(3, (_, step) => (step % 3 === 2 ? WORKED : { kind: "itemFailed" }));
    await mixed.run();
    expect(mixed.state.job.status).toBe("finished");

    // An item that is skipped, open or without the engine changes nothing about the count.
    for (const kind of ["skipped", "unsaved", "waitingForEngine"] as const) {
        const between = bench(9, (_, step) => ({ kind: step === 2 ? kind : "itemFailed" }));
        await between.run();
        expect({ kind, steps: between.state.steps.length }).toEqual({ kind, steps: 4 });
        expect(between.state.job.pause).toBe("failures");
    }

    // An item that is no longer there says nothing about the others.
    const gone = bench(5, () => ({ kind: "skipped" }));
    await gone.run();
    expect(gone.state.steps).toEqual([0, 1, 2, 3, 4]);
});

test("an item that waits goes behind the others, and only such items left are looked at each minute", async () => {
    for (const kind of ["unsaved", "waitingForEngine"] as const) {
        const { state, run } = bench(3, (position, step) =>
            position === 0 && step < 5 ? { kind } : WORKED,
        );
        await run();
        expect(state.steps).toEqual([0, 1, 2, 0, 0, 0]);
        expect(state.waits).toEqual([LOOK_AGAIN_MS, LOOK_AGAIN_MS, LOOK_AGAIN_MS]);
        expect(state.activities).toContain("waiting");
        expect(state.job.status).toBe("finished");
    }
});

test("a job another window works on is never paused, only looked at again", async () => {
    const { state, run } = bench(1, (_, step) => (step < 3 ? new Error("busy") : WORKED));
    await run();
    expect(state.waits).toEqual([LOOK_AGAIN_MS, LOOK_AGAIN_MS, LOOK_AGAIN_MS]);
    expect(state.activities).toContain("otherWindow");
    expect(state.job.status).toBe("finished");
});

test("an item without a request to the AI service does not start its hour again", async () => {
    for (const kind of ["skipped", "unsaved"] as const) {
        const { state, run } = bench(200, (_, step) =>
            step % 2 === 1 ? { kind } : failed("network"),
        );
        await run();
        expect({ kind, pause: state.job.pause }).toEqual({ kind, pause: "provider" });
        expect(state.clock).toBeLessThan(MAX_TROUBLE_MS + 10 * 60 * 1000);
    }
});

test("a failure in this window pauses the job at once instead of waiting for the AI service", async () => {
    const { state, run } = bench(2, () => new Error("local"));
    await run();
    expect(state.steps).toEqual([0]);
    expect(state.job.pause).toBe("other");
    expect(state.activities).not.toContain("retrying");
});

test("a step that was stopped while the job still runs is taken up again after a moment", async () => {
    for (const end of [{ kind: "stopped" } as const, new Error("cancelled")]) {
        const { state, run } = bench(1, (_, step) => (step === 0 ? end : WORKED));
        await run();
        expect(state.steps).toEqual([0, 0]);
        expect(state.waits).toEqual([1_000]);
        expect(state.job.status).toBe("finished");
    }
});

test("closing the window during a step neither pauses the job nor waits", async () => {
    for (const end of [failed("signInAgain"), new Error("network"), new Error("local")]) {
        const { state, run, controller } = bench(2, () => {
            controller.abort();
            return end;
        });
        await run();
        expect(state.steps).toEqual([0]);
        expect(state.waits).toEqual([]);
        expect(state.job.status).toBe("running");
    }
});

test("a pause during a step ends the run without another one", async () => {
    const { state, run } = bench(3, () => {
        state.job.status = "paused";
        state.job.pause = "player";
        return { kind: "stopped" };
    });
    await run();
    expect(state.steps).toEqual([0]);
    expect(state.job.pause).toBe("player");
});

test("closing the window ends the run, also while it waits", async () => {
    const { state, run, deps, controller } = bench(2, () => failed("network"));
    deps.wait = async () => controller.abort();
    await run();
    expect(state.steps).toEqual([0]);
    expect(state.job.status).toBe("running");
});

test("a job that cannot be read, or whose pause cannot be stored, ends the run as an error", async () => {
    const unread = bench(1, () => WORKED);
    unread.deps.readJob = () => Promise.reject(new Error("damaged"));
    await expect(unread.run()).rejects.toThrow("damaged");
    const unpaused = bench(1, () => failed("signInAgain"));
    unpaused.deps.pause = () => Promise.reject(new Error("storage"));
    await expect(unpaused.run()).rejects.toThrow("storage");
});
