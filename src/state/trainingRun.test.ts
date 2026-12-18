import { beforeEach, expect, test, vi } from "vitest";
import type { AccountError, RunPosition, RunResult, TrainingRun } from "@/bindings";
import { tacticExercise, trainingPlan, trainingRun } from "@/tests/trainingRunFixtures";
import { createTrainingRuns, runRecord } from "./trainingRun";

const QUICKSTART = {
    kind: "quickstart",
    choice: { minutes: 30, focus: "tactics", difficulty: "easy", motif: null },
} as const;
const PLAN = { kind: "plan", planId: trainingPlan.id, minutes: 35 } as const;
const solved: RunResult = {
    sectionIndex: 0,
    phase: "warmup",
    correct: true,
    skipped: false,
    seconds: 12,
};
const inMain: RunPosition = { sectionIndex: 1, exerciseIndex: 0, results: 1, completed: false };
const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
};

/** A trainer as the sessions see it: a state they follow and the calls they make. */
function child<S extends object>(initial: S) {
    let state: S | undefined;
    const listeners = new Set<() => void>();
    return {
        get: vi.fn(() => state),
        subscribe: vi.fn((_tab: string, listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        }),
        show(patch: Partial<S>) {
            state = { ...(state ?? initial), ...patch };
            for (const listener of [...listeners]) listener();
        },
        listeners,
    };
}

function setup() {
    const api = {
        chessriddleActiveRun: vi.fn().mockResolvedValue(null),
        chessriddleTrainingPlans: vi.fn().mockResolvedValue([trainingPlan]),
        chessriddleStartRun: vi.fn().mockResolvedValue(trainingRun()),
        chessriddleReadRun: vi.fn().mockResolvedValue(trainingRun()),
        chessriddleSubmitRun: vi.fn().mockResolvedValue(inMain),
        chessriddleAbortRun: vi.fn().mockResolvedValue(trainingRun({ status: "aborted" })),
        chessriddleRunFeedback: vi
            .fn()
            .mockResolvedValue(trainingRun({ status: "completed", hasFeedback: true })),
    };
    const puzzles = {
        ...child<Record<string, unknown>>({ phase: "idle", verdict: null, elapsedStart: null }),
        serve: vi.fn(async () => puzzles.show({ phase: "loading", verdict: null, error: null })),
        leave: vi.fn(),
    };
    const rounds = {
        ...child<Record<string, unknown>>({ result: null }),
        clearResult: vi.fn(() => rounds.show({ result: null })),
        endRecord: vi.fn(),
    };
    const recorder = { describe: vi.fn().mockResolvedValue(true) };
    let identity = Symbol("account");
    const accountListeners = new Set<() => void>();
    const account = {
        identity: () => identity,
        subscribe: (listener: () => void) => {
            accountListeners.add(listener);
            return () => {};
        },
    };
    let clock = 0;
    let key = 0;
    const runs = createTrainingRuns(
        api as never,
        puzzles as never,
        rounds as never,
        recorder,
        account,
        () => clock,
        () => `key-${++key}`,
    );
    return {
        api,
        puzzles,
        rounds,
        recorder,
        runs,
        state: () => runs.get("tab")!,
        setClock: (value: number) => (clock = value),
        solve(isCorrect = true, elapsedStart = 1000) {
            puzzles.show({ phase: "verdict", verdict: { isCorrect }, elapsedStart });
        },
        changeAccount() {
            identity = Symbol("other account");
            for (const listener of accountListeners) listener();
        },
    };
}
let env: ReturnType<typeof setup>;
beforeEach(() => {
    env = setup();
});

async function started(run?: TrainingRun) {
    if (run) env.api.chessriddleStartRun.mockResolvedValue(run);
    await env.runs.start("tab", QUICKSTART);
    expect(env.state().view).toBe("running");
}
const submitted = () => env.api.chessriddleSubmitRun.mock.calls.map(([request]) => request);

test("setup reads the open session and the plans apart, and a failed read is not an empty one", async () => {
    env.api.chessriddleActiveRun.mockRejectedValue("network");
    env.runs.open("tab");
    await vi.waitFor(() => expect(env.state().plans.status).toBe("ready"));
    expect(env.state().plans.value).toEqual([trainingPlan]);
    expect(env.state().active).toEqual({ status: "error", value: null, error: "network" });
    // Looking at the tab again asks nothing again.
    env.runs.open("tab");
    expect(env.api.chessriddleActiveRun).toHaveBeenCalledTimes(1);
    env.api.chessriddleActiveRun.mockResolvedValue(null);
    await env.runs.readActive("tab");
    expect(env.state().active).toEqual({ status: "ready", value: null, error: null });
});

test("a start serves the first exercise with its own filters", async () => {
    await started();
    expect(env.puzzles.serve).toHaveBeenCalledExactlyOnceWith("tab", tacticExercise, {
        key: "run 7",
        id: "run-7",
        subject: "ChessRiddle training session, Quickstart, tactics, easy, 30 minutes",
    });
    expect(env.state()).toMatchObject({ finished: false, starting: false });
});

test("another open session is replaced only after the question", async () => {
    env.api.chessriddleActiveRun.mockResolvedValue(trainingRun({ id: 3 }));
    await env.runs.start("tab", QUICKSTART);
    expect(env.state().replacing).toEqual(QUICKSTART);
    expect(env.api.chessriddleStartRun).not.toHaveBeenCalled();
    await env.runs.settleReplacement("tab", false);
    expect(env.state().replacing).toBeNull();
    await env.runs.start("tab", QUICKSTART);
    await env.runs.settleReplacement("tab", true);
    expect(env.api.chessriddleStartRun).toHaveBeenCalledTimes(1);
    expect(env.state().view).toBe("running");
});

test("nothing starts while the open session cannot be read", async () => {
    env.api.chessriddleActiveRun.mockRejectedValue("server");
    await env.runs.start("tab", QUICKSTART);
    expect(env.api.chessriddleStartRun).not.toHaveBeenCalled();
    expect(env.state()).toMatchObject({ view: "setup", starting: false, startError: "server" });
});

test("a start whose answer was lost is repeated with its key; another choice gets its own", async () => {
    env.api.chessriddleStartRun.mockRejectedValue("network");
    await env.runs.start("tab", QUICKSTART);
    await env.runs.start("tab", QUICKSTART);
    await env.runs.start("tab", PLAN);
    expect(env.api.chessriddleStartRun.mock.calls.map(([, key]) => key)).toEqual([
        "key-1",
        "key-1",
        "key-2",
    ]);
});

test("a refused plan start reads the plans again and says so", async () => {
    env.api.chessriddleStartRun.mockRejectedValue("invalidRequest");
    await env.runs.start("tab", PLAN);
    expect(env.state()).toMatchObject({ planChanged: true, startError: "invalidRequest" });
    expect(env.api.chessriddleTrainingPlans).toHaveBeenCalledTimes(1);
});

test("the result is sent with Next, with its time until then, and the next exercise follows", async () => {
    await started();
    env.solve(false, 2000);
    expect(env.state().finished).toBe(true);
    expect(env.api.chessriddleSubmitRun).not.toHaveBeenCalled();
    env.setClock(14_500);
    await env.runs.next("tab");
    expect(submitted()).toEqual([
        {
            runId: 7,
            sectionIndex: 0,
            exerciseIndex: 0,
            expectedResults: 0,
            item: { kind: "puzzle", source: "tactics", mode: "tactic", correct: false },
            seconds: 12.5,
            sectionComplete: false,
            jump: null,
            idempotencyKey: "key-2",
        },
    ]);
    expect(env.state()).toMatchObject({
        pointer: { section: 1, exercise: 0, results: 1 },
        clock: { startedAt: 0, sectionStartedAt: 14_500 },
        finished: false,
        saving: false,
    });
    // The coordinates round counts with its own length.
    expect(env.rounds.clearResult).toHaveBeenCalledTimes(1);
    env.rounds.show({ result: { score: 17 } });
    await env.runs.next("tab");
    expect(submitted()[1]).toMatchObject({
        item: { kind: "coordinates", score: 17 },
        seconds: 60,
        expectedResults: 1,
    });
});

test("the puzzle before is gone before the next one is followed", async () => {
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockResolvedValue({ ...inMain, sectionIndex: 2 });
    await env.runs.next("tab");
    expect(env.puzzles.serve).toHaveBeenCalledTimes(2);
    expect(env.state().finished).toBe(false);
    expect(env.puzzles.listeners.size).toBe(1);
});

test("Next does nothing before the result and while it is being saved", async () => {
    await started();
    await env.runs.next("tab");
    expect(submitted()).toEqual([]);
    env.solve();
    const answer = deferred<RunPosition>();
    env.api.chessriddleSubmitRun.mockReturnValue(answer.promise);
    void env.runs.next("tab");
    void env.runs.next("tab");
    void env.runs.pause("tab");
    expect(submitted()).toHaveLength(1);
    expect(env.state()).toMatchObject({ saving: true, view: "running" });
    answer.resolve(inMain);
    await vi.waitFor(() => expect(env.state().saving).toBe(false));
});

test("a lost answer whose result arrived is not sent twice", async () => {
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValueOnce("network");
    env.api.chessriddleReadRun.mockResolvedValue(
        trainingRun({ sectionIndex: 1, results: [solved] }),
    );
    await env.runs.next("tab");
    expect(submitted()).toHaveLength(1);
    expect(env.state().pointer).toEqual({ section: 1, exercise: 0, results: 1 });
    expect(env.state().saveError).toBeNull();
});

test("a lost result is sent once more, the very same request", async () => {
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValueOnce("server");
    await env.runs.next("tab");
    const [first, second] = submitted();
    expect(submitted()).toHaveLength(2);
    expect(second).toBe(first);
    expect(env.state().pointer.section).toBe(1);
});

test("a refused result is not repeated by itself", async () => {
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValue("invalidRequest");
    await env.runs.next("tab");
    expect(submitted()).toHaveLength(1);
    expect(env.state()).toMatchObject({ saveError: "invalidRequest", finished: true });
});

test("a result another device stored first is adopted, also a shorter session", async () => {
    const twice = trainingRun({
        sectionIndex: 2,
        results: [solved, { ...solved, sectionIndex: 1 }],
    });
    await started(twice);
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValueOnce("invalidRequest");
    env.api.chessriddleReadRun.mockResolvedValue(
        trainingRun({ sectionIndex: 1, results: [solved] }),
    );
    await env.runs.next("tab");
    expect(submitted()).toHaveLength(1);
    expect(env.state().pointer).toEqual({ section: 1, exercise: 0, results: 1 });
});

test.each(["notConnected", "goldRequired", "updateRequired", "rateLimited", "busy"] as const)(
    "%s is only shown; Retry sends the same request",
    async (error) => {
        await started();
        env.solve();
        env.api.chessriddleSubmitRun.mockRejectedValueOnce(error);
        await env.runs.next("tab");
        expect(env.api.chessriddleReadRun).not.toHaveBeenCalled();
        expect(env.state()).toMatchObject({ saveError: error, saving: false });
        env.setClock(99_000);
        await env.runs.retry("tab");
        expect(submitted()[1]).toBe(submitted()[0]);
        expect(env.state()).toMatchObject({ saveError: null, pointer: { section: 1 } });
    },
);

test("when the session cannot be read either, the first error stays", async () => {
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValue("server");
    env.api.chessriddleReadRun.mockRejectedValue("network");
    await env.runs.next("tab");
    expect(env.state()).toMatchObject({ saveError: "server", finished: true, view: "running" });
});

test("a session ended elsewhere shows its summary with a note", async () => {
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValue("invalidRequest");
    env.api.chessriddleReadRun.mockResolvedValue(trainingRun({ status: "aborted" }));
    await env.runs.next("tab");
    expect(env.state()).toMatchObject({ view: "summary", endedElsewhere: true });
});

test("the last result leads to the summary, read from the server", async () => {
    await started();
    env.solve();
    const done = trainingRun({ status: "completed", results: [solved] });
    env.api.chessriddleSubmitRun.mockResolvedValue({ ...inMain, completed: true });
    env.api.chessriddleReadRun.mockRejectedValueOnce("network").mockResolvedValue(done);
    await env.runs.next("tab");
    expect(env.state()).toMatchObject({ view: "running", saveError: "network" });
    await env.runs.retry("tab");
    expect(env.state()).toMatchObject({ view: "summary", run: done, endedElsewhere: false });
    expect(env.puzzles.leave).toHaveBeenCalled();
    expect(env.rounds.endRecord).toHaveBeenCalled();
    expect(env.recorder.describe).toHaveBeenCalledExactlyOnceWith(
        "run-7",
        expect.objectContaining({ completed: true }),
    );
});

test("the Coach's record of a plan's session does not carry the plan's name", () => {
    const origin = {
        kind: "plan",
        planId: trainingPlan.id,
        name: "My secret",
        minutes: 35,
    } as const;
    expect(runRecord(trainingRun({ origin }))).toEqual({
        id: "run-7",
        surface: "chessriddle",
        subject: "ChessRiddle training session, saved plan",
    });
});

test("the Coach gets the plan and the results, and the summary offers it once they are kept", async () => {
    await started();
    const kept = deferred<boolean>();
    env.recorder.describe.mockReturnValue(kept.promise);
    const after = { tactic: 1508, positional: 1400, visualization: null, evaluation: null };
    const done = trainingRun({ status: "aborted", results: [solved], ratingsAfter: after });
    env.api.chessriddleAbortRun.mockResolvedValue(done);
    await env.runs.end("tab");
    expect(env.recorder.describe).toHaveBeenCalledExactlyOnceWith("run-7", {
        completed: false,
        plannedMinutes: 30,
        seconds: 12,
        sections: done.sections,
        tallies: [
            { phase: "warmup", correct: 1, total: 1, skipped: 0 },
            { phase: "main", correct: 0, total: 0, skipped: 0 },
            { phase: "cooldown", correct: 0, total: 0, skipped: 0 },
        ],
        ratingsBefore: done.ratingsBefore,
        ratingsAfter: after,
    });
    expect(env.state()).toMatchObject({ view: "summary", coachSession: null });
    kept.resolve(true);
    await vi.waitFor(() => expect(env.state().coachSession).toBe("run-7"));
});

test("a summary that was left, or a session the Coach does not have, offers nothing", async () => {
    await started();
    env.recorder.describe.mockResolvedValue(false);
    await env.runs.end("tab");
    await Promise.resolve();
    expect(env.state()).toMatchObject({ view: "summary", coachSession: null });
    env.runs.close("tab");
    await started();
    const kept = deferred<boolean>();
    env.recorder.describe.mockReturnValue(kept.promise);
    await env.runs.end("tab");
    env.runs.close("tab");
    kept.resolve(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(env.state()).toMatchObject({ view: "setup", coachSession: null });
});

test("Pause saves the result first and goes back to the setup", async () => {
    await started();
    env.solve();
    env.api.chessriddleActiveRun.mockResolvedValue(trainingRun({ sectionIndex: 1 }));
    await env.runs.pause("tab");
    expect(submitted()).toHaveLength(1);
    expect(env.state()).toMatchObject({ view: "setup", run: null });
    expect(env.puzzles.leave).toHaveBeenCalled();
    await vi.waitFor(() => expect(env.state().active.value?.sectionIndex).toBe(1));
    await env.runs.resume("tab");
    expect(env.state()).toMatchObject({ view: "running", pointer: { section: 1 } });
    expect(env.api.chessriddleAbortRun).not.toHaveBeenCalled();
});

test("Pause in the middle of an exercise sends nothing", async () => {
    await started();
    await env.runs.pause("tab");
    expect(submitted()).toEqual([]);
    expect(env.state().view).toBe("setup");
});

test("a failed save keeps Pause and End, with Retry or without the result", async () => {
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValue("rateLimited");
    await env.runs.pause("tab");
    expect(env.state()).toMatchObject({ view: "running", saveError: "rateLimited" });
    env.api.chessriddleSubmitRun.mockResolvedValue(inMain);
    await env.runs.retry("tab");
    expect(env.state().view).toBe("setup");

    env = setup();
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValue("rateLimited");
    await env.runs.end("tab");
    expect(env.api.chessriddleAbortRun).not.toHaveBeenCalled();
    await env.runs.giveUp("tab", "end");
    expect(env.api.chessriddleAbortRun).toHaveBeenCalledExactlyOnceWith(7);
    expect(env.state().view).toBe("summary");
    expect(submitted()).toHaveLength(1);
});

test("End saves first; a result that completes the session needs no abort", async () => {
    await started();
    env.solve();
    await env.runs.end("tab");
    expect(submitted()).toHaveLength(1);
    expect(env.api.chessriddleAbortRun).toHaveBeenCalledTimes(1);
    expect(env.state()).toMatchObject({ view: "summary", endedElsewhere: false });

    env = setup();
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockResolvedValue({ ...inMain, completed: true });
    env.api.chessriddleReadRun.mockResolvedValue(trainingRun({ status: "completed" }));
    await env.runs.end("tab");
    expect(env.api.chessriddleAbortRun).not.toHaveBeenCalled();
    expect(env.state().view).toBe("summary");
});

test("no summary while the server still has the session open", async () => {
    await started();
    env.api.chessriddleAbortRun.mockRejectedValueOnce("network");
    await env.runs.end("tab");
    expect(env.state()).toMatchObject({ view: "running", endError: "network", ending: false });
    await env.runs.retry("tab");
    expect(env.state().view).toBe("summary");

    env = setup();
    await started();
    env.api.chessriddleAbortRun.mockRejectedValue("invalidRequest");
    await env.runs.end("tab");
    expect(env.state()).toMatchObject({ view: "running", endError: "invalidRequest" });
    env.api.chessriddleReadRun.mockResolvedValue(trainingRun({ status: "completed" }));
    await env.runs.retry("tab");
    expect(env.state()).toMatchObject({ view: "summary", run: { status: "completed" } });
});

test("an exercise without a puzzle can be skipped, one with a puzzle cannot", async () => {
    await started();
    env.puzzles.show({ phase: "solving" });
    await env.runs.skip("tab");
    expect(submitted()).toEqual([]);
    env.puzzles.show({ phase: "error", error: "network" });
    await env.runs.skip("tab");
    expect(submitted()).toEqual([]);
    env.puzzles.show({ phase: "error", error: "noMatch" });
    await env.runs.skip("tab");
    expect(submitted()[0]).toMatchObject({
        item: { kind: "skipped", source: "tactics", mode: "tactic" },
        seconds: 0,
    });
});

test("closing the tab still sends a finished exercise, once", async () => {
    await started();
    env.solve();
    env.runs.remove("tab");
    expect(submitted()).toHaveLength(1);
    expect(env.runs.get("tab")).toBeUndefined();
    expect(env.puzzles.listeners.size).toBe(0);

    env = setup();
    await started();
    env.runs.remove("tab");
    expect(submitted()).toEqual([]);

    env = setup();
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockReturnValue(new Promise(() => {}));
    void env.runs.next("tab");
    env.runs.remove("tab");
    expect(submitted()).toHaveLength(1);
});

test("another account sees nothing of the session, and nothing is sent in its name", async () => {
    env.runs.open("tab");
    await started();
    env.solve();
    env.changeAccount();
    expect(env.state()).toMatchObject({ view: "setup", run: null, active: { status: "idle" } });
    expect(env.puzzles.leave).toHaveBeenCalled();
    env.runs.remove("tab");
    expect(submitted()).toEqual([]);
});

test("a missing connection is not asked about again when the account state is reset", async () => {
    env.api.chessriddleActiveRun.mockRejectedValue("notConnected");
    env.api.chessriddleTrainingPlans.mockRejectedValue("goldRequired");
    env.runs.open("tab");
    await vi.waitFor(() => expect(env.state().plans.status).toBe("error"));
    env.changeAccount();
    expect(env.state().active).toMatchObject({ status: "error", error: "notConnected" });
    // Gold is a matter of the account, so the next one is asked about it.
    expect(env.state().plans.status).toBe("idle");
});

test("an answer for the former account changes nothing", async () => {
    await started();
    env.solve();
    const answer = deferred<RunPosition>();
    env.api.chessriddleSubmitRun.mockReturnValue(answer.promise);
    const saving = env.runs.next("tab");
    env.changeAccount();
    answer.resolve(inMain);
    await saving;
    expect(env.state()).toMatchObject({ view: "setup", run: null });
});

test("failed feedback can be sent again; sent feedback shows in the summary", async () => {
    await started();
    await env.runs.end("tab");
    const feedback = {
        difficulty: "low",
        variety: "right",
        warmupLength: "right",
        mainLength: "high",
        cooldownLength: "right",
        comment: "",
    } as const;
    env.api.chessriddleRunFeedback.mockRejectedValueOnce("network" satisfies AccountError);
    await env.runs.sendFeedback("tab", feedback);
    expect(env.state()).toMatchObject({ feedbackError: "network", feedbackSending: false });
    await env.runs.sendFeedback("tab", feedback);
    expect(env.state()).toMatchObject({ feedbackError: null, run: { hasFeedback: true } });
    env.runs.close("tab");
    expect(env.state().view).toBe("setup");
});

test("a refusal at the start is forgotten once the player looks again", async () => {
    env.runs.open("tab");
    env.api.chessriddleStartRun.mockRejectedValue("goldRequired");
    await env.runs.start("tab", QUICKSTART);
    expect(env.state().startError).toBe("goldRequired");
    await env.runs.refresh("tab");
    expect(env.state()).toMatchObject({
        startError: null,
        active: { status: "ready", error: null },
        plans: { status: "ready", error: null },
    });
});

test("a session that is gone from the account is named as gone", async () => {
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValue("invalidRequest");
    env.api.chessriddleReadRun.mockRejectedValue("notFound");
    await env.runs.next("tab");
    expect(env.state()).toMatchObject({ saveError: "notFound", finished: true });
});

test("with no mistakes left their exercise is skipped", async () => {
    await started();
    env.puzzles.show({ phase: "empty" });
    await env.runs.skip("tab");
    expect(submitted()[0]).toMatchObject({ item: { kind: "skipped" } });
});

test("a skip that was not saved is sent again as it was", async () => {
    await started();
    env.puzzles.show({ phase: "empty" });
    env.api.chessriddleSubmitRun.mockRejectedValueOnce("busy");
    await env.runs.skip("tab");
    expect(env.state()).toMatchObject({ finished: true, saveError: "busy" });
    await env.runs.retry("tab");
    expect(submitted()[1]).toBe(submitted()[0]);
});

test("Pause without the result leaves the session open", async () => {
    await started();
    env.solve();
    env.api.chessriddleSubmitRun.mockRejectedValue("rateLimited");
    await env.runs.next("tab");
    await env.runs.giveUp("tab", "pause");
    expect(env.state()).toMatchObject({ view: "setup", saveError: null });
    expect(submitted()).toHaveLength(1);
    expect(env.api.chessriddleAbortRun).not.toHaveBeenCalled();
});

test("a repeated start whose session has ended meanwhile leads back to the setup", async () => {
    env.api.chessriddleStartRun.mockResolvedValue(trainingRun({ status: "aborted" }));
    await env.runs.start("tab", QUICKSTART);
    expect(env.state()).toMatchObject({ view: "setup", starting: false, run: null });
    expect(env.puzzles.serve).not.toHaveBeenCalled();
});
