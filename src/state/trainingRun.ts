import type {
    AccountError,
    PracticeRun,
    PracticeSessionStart,
    RunFeedback,
    RunItem,
    RunPosition,
    RunStart,
    RunSubmission,
    RunPlan,
    TrainingRun,
} from "@/bindings";
import { ChessRiddleCommandError, requiresChessRiddleConnection } from "@/platform/chessriddle";
import { tauri } from "@/platform/tauri";
import {
    type RunClock,
    type RunPointer,
    advanceRun,
    currentExercise,
    currentSection,
    phaseTallies,
    resumeRun,
    runSeconds,
    runTransition,
} from "@/utils/trainingRun";
import {
    type PracticeSessionRecorder,
    practiceSessionRecorder,
    runSessionId,
} from "@/utils/coach/practiceSessionRecorder";
import { registerTabDisposer } from "./atoms/tabFamilies";
import { chessRiddleTrainingSessions } from "./chessRiddleTraining";
import { trainingSummary } from "./chessRiddleTrainingSummary";
import { coordinatesSessions } from "./coordinatesTraining";

type RunApi = Pick<
    typeof tauri,
    | "chessriddleActiveRun"
    | "chessriddleTrainingPlans"
    | "chessriddleStartRun"
    | "chessriddleReadRun"
    | "chessriddleSubmitRun"
    | "chessriddleAbortRun"
    | "chessriddleRunFeedback"
>;

/** Something read from the account. A failed read is an error, never an empty answer. */
export type AccountRead<T> = {
    status: "idle" | "loading" | "ready" | "error";
    value: T | null;
    error: AccountError | null;
};

/** What the player wanted when an exercise was sent. */
type Intent = "next" | "pause" | "end";

export type TrainingRunTab = {
    view: "setup" | "running" | "summary";
    /** The account's running session; `ready` without a value means there is none. */
    active: AccountRead<TrainingRun | null>;
    plans: AccountRead<RunPlan[]>;
    starting: boolean;
    startError: AccountError | null;
    /** The server refused a plan that the list still offered. */
    planChanged: boolean;
    /** A start that waits for the player's word, because it ends the running session. */
    replacing: RunStart | null;
    /** The session as the server last told it; its results grow only when it is read again. */
    run: TrainingRun | null;
    pointer: RunPointer;
    clock: RunClock;
    /** The exercise has its result, which is sent with Next, Pause or End. */
    finished: boolean;
    saving: boolean;
    saveError: AccountError | null;
    /** What the player wanted when saving failed. */
    intent: Intent;
    ending: boolean;
    endError: AccountError | null;
    /** The session was ended by another start or on another device. */
    endedElsewhere: boolean;
    feedbackSending: boolean;
    feedbackError: AccountError | null;
    /** The Coach's record of the session in the summary, once the Coach can read all of it. */
    coachSession: string | null;
};

type Entry = {
    state: TrainingRunTab;
    listeners: Set<() => void>;
    /** The result of the exercise in view, kept here so that no other store's teardown loses it. */
    outcome: { item: RunItem; seconds: () => number } | null;
    /** The frozen request of that result; a retry sends exactly this one again. */
    request: RunSubmission | null;
    /** The one operation whose answer is still wanted: a start, a save, an end or a read. */
    operation: symbol | null;
    activeRead: symbol | null;
    plansRead: symbol | null;
    feedbackRequest: symbol | null;
    /** A start's key, kept while its answer is unknown, so that a retry starts nothing twice. */
    start: { choice: string; key: string } | null;
    unfollow: (() => void) | null;
};

const idleRead = { status: "idle", value: null, error: null } as const;

/**
 * What is left of a read when the account changes. "Not connected" stays: it belongs to no account,
 * and reading again would bring back the connect card, whose own look at the account ends here again.
 */
function withoutAccountData<T>(read: AccountRead<T>): AccountRead<T> {
    return requiresChessRiddleConnection(read.error) ? read : idleRead;
}

export function initialTrainingRunTab(): TrainingRunTab {
    return {
        view: "setup",
        active: idleRead,
        plans: idleRead,
        starting: false,
        startError: null,
        planChanged: false,
        replacing: null,
        run: null,
        pointer: { section: 0, exercise: 0, results: 0 },
        clock: { startedAt: 0, sectionStartedAt: 0 },
        finished: false,
        saving: false,
        saveError: null,
        intent: "next",
        ending: false,
        endError: null,
        endedElsewhere: false,
        feedbackSending: false,
        feedbackError: null,
        coachSession: null,
    };
}

/** Asking again, or reading the session, would meet the same answer. */
const FINAL_ERRORS = new Set<AccountError>([
    "notConnected",
    "authentication",
    "invalidGrant",
    "storage",
    "goldRequired",
    "updateRequired",
    "unavailable",
]);
/** The server did not take the request; nothing is unclear, the player may try again later. */
const WAIT_ERRORS = new Set<AccountError>(["rateLimited", "busy"]);
/** The result may or may not have arrived. */
const UNCLEAR_ERRORS = new Set<AccountError>(["network", "server"]);

const codeOf = (cause: unknown) => new ChessRiddleCommandError(cause).code;

/** How the Coach's record names a training session. A plan's name is the player's own text. */
function runSubject(run: Pick<TrainingRun, "origin">): string {
    if (run.origin.kind === "plan") return "ChessRiddle training session, saved plan";
    const { focus, difficulty, minutes } = run.origin.choice;
    return `ChessRiddle training session, Quickstart, ${focus}, ${difficulty}, ${minutes} minutes`;
}

/** The Coach's record of a training session: one for its puzzles and its coordinates rounds. */
export function runRecord(run: Pick<TrainingRun, "id" | "origin">): PracticeSessionStart {
    return { id: runSessionId(run.id), surface: "chessriddle", subject: runSubject(run) };
}

/** What the Coach learns about a session that is over, beside its exercises. */
function runResults(run: TrainingRun): PracticeRun {
    return {
        completed: run.status === "completed",
        plannedMinutes: run.totalMinutes,
        seconds: runSeconds(run),
        sections: run.sections,
        tallies: phaseTallies(run),
        ratingsBefore: run.ratingsBefore,
        ratingsAfter: run.ratingsAfter,
    };
}

/**
 * The website's training sessions, one view per tab, in memory. The server owns a session and its
 * position, so it can go on here, on the website or on another computer. This store asks the puzzle
 * and the coordinates trainer for each exercise, keeps its result until the server has it, and never
 * moves on before that.
 */
export function createTrainingRuns(
    api: RunApi,
    puzzles: Pick<
        typeof chessRiddleTrainingSessions,
        "serve" | "get" | "subscribe" | "leave"
    > = chessRiddleTrainingSessions,
    rounds: Pick<
        typeof coordinatesSessions,
        "get" | "subscribe" | "clearResult" | "endRecord"
    > = coordinatesSessions,
    recorder: Pick<PracticeSessionRecorder, "describe"> = practiceSessionRecorder,
    account: Pick<typeof trainingSummary, "identity" | "subscribe"> = trainingSummary,
    now: () => number = () => performance.now(),
    uuid: () => string = () => crypto.randomUUID(),
) {
    const entries = new Map<string, Entry>();
    const ensure = (tabId: string) => {
        let entry = entries.get(tabId);
        if (!entry) {
            entry = {
                state: initialTrainingRunTab(),
                listeners: new Set(),
                outcome: null,
                request: null,
                operation: null,
                activeRead: null,
                plansRead: null,
                feedbackRequest: null,
                start: null,
                unfollow: null,
            };
            entries.set(tabId, entry);
        }
        return entry;
    };
    const publish = (entry: Entry, patch: Partial<TrainingRunTab>) => {
        entry.state = { ...entry.state, ...patch };
        for (const listener of entry.listeners) listener();
    };
    const begin = (entry: Entry) => {
        const operation = Symbol("training session");
        entry.operation = operation;
        return operation;
    };
    const current = (tabId: string, entry: Entry, operation: symbol) =>
        entries.get(tabId) === entry && entry.operation === operation;

    /** One account read at a time per `slot`; a newer one, or another account, retires it. */
    const readAccount = async <T>(
        tabId: string,
        slot: "activeRead" | "plansRead",
        ask: () => Promise<T>,
        show: (read: AccountRead<T>) => Partial<TrainingRunTab>,
    ) => {
        const entry = ensure(tabId);
        const identity = Symbol(slot);
        entry[slot] = identity;
        publish(entry, show({ ...idleRead, status: "loading" }));
        let read: AccountRead<T>;
        try {
            read = { status: "ready", value: await ask(), error: null };
        } catch (cause) {
            read = { status: "error", value: null, error: codeOf(cause) };
        }
        if (entries.get(tabId) === entry && entry[slot] === identity) publish(entry, show(read));
    };
    const readActive = (tabId: string) =>
        readAccount<TrainingRun | null>(
            tabId,
            "activeRead",
            () => api.chessriddleActiveRun(),
            (active) => ({ active }),
        );
    const readPlans = (tabId: string) =>
        readAccount<RunPlan[]>(
            tabId,
            "plansRead",
            () => api.chessriddleTrainingPlans(),
            (plans) => ({ plans }),
        );

    /** Forgets the exercise in view. Its trainers keep nothing of the session either. */
    const dropExercise = (entry: Entry) => {
        entry.unfollow?.();
        entry.unfollow = null;
        entry.outcome = null;
        entry.request = null;
    };
    const endCoachRecords = (tabId: string) => {
        puzzles.leave(tabId);
        rounds.endRecord(tabId);
    };

    /** Shows the exercise at the pointer and waits for its result. */
    const serve = (tabId: string, entry: Entry) => {
        const { run, pointer } = entry.state;
        if (!run) return;
        dropExercise(entry);
        publish(entry, { finished: false, saveError: null, endError: null });
        const finish = (item: RunItem, seconds: () => number) => {
            if (entry.outcome) return;
            entry.outcome = { item, seconds };
            publish(entry, { finished: true });
        };
        const exercise = currentExercise(run, pointer);
        if (!exercise) {
            const content = currentSection(run, pointer)?.content;
            if (content?.kind !== "coordinates") return;
            rounds.clearResult(tabId);
            entry.unfollow = rounds.subscribe(tabId, () => {
                const result = rounds.get(tabId)?.result;
                if (result)
                    finish(
                        { kind: "coordinates", score: result.score },
                        // The website counts a round with its length, whatever was read around it.
                        () => content.seconds,
                    );
            });
            return;
        }
        const { source, mode } = exercise;
        // Asked first: what the tab showed before is gone once the trainer is followed.
        void puzzles.serve(tabId, exercise, {
            key: `run ${run.id}`,
            id: runSessionId(run.id),
            subject: runSubject(run),
        });
        entry.unfollow = puzzles.subscribe(tabId, () => {
            const puzzle = puzzles.get(tabId);
            if (puzzle?.phase !== "verdict" || !puzzle.verdict) return;
            const shownAt = puzzle.elapsedStart ?? now();
            finish(
                { kind: "puzzle", source, mode, correct: puzzle.verdict.isCorrect },
                // Until the player goes on: looking at the solution belongs to the exercise.
                () => (now() - shownAt) / 1000,
            );
        });
    };

    const showSummary = (tabId: string, entry: Entry, run: TrainingRun, endedElsewhere = false) => {
        dropExercise(entry);
        endCoachRecords(tabId);
        publish(entry, {
            view: "summary",
            run,
            finished: false,
            saving: false,
            saveError: null,
            ending: false,
            endError: null,
            endedElsewhere,
            feedbackSending: false,
            feedbackError: null,
            coachSession: null,
        });
        const { id } = runRecord(run);
        void recorder.describe(id, runResults(run)).then((kept) => {
            const { view, run: shown } = entry.state;
            if (kept && entries.get(tabId) === entry && view === "summary" && shown?.id === run.id)
                publish(entry, { coachSession: id });
        });
    };
    /** Goes on where the server says the session stands. */
    const adopt = (tabId: string, entry: Entry, run: TrainingRun) => {
        publish(entry, { ...resumeRun(run, now()), view: "running", run, saving: false });
        serve(tabId, entry);
    };
    const showSetup = (tabId: string, entry: Entry) => {
        entry.operation = null;
        dropExercise(entry);
        endCoachRecords(tabId);
        const { plans } = entry.state;
        publish(entry, { ...initialTrainingRunTab(), plans });
        void readActive(tabId);
        // A finished session changed the plans' figures.
        void readPlans(tabId);
    };

    const freeze = (entry: Entry): RunSubmission | null => {
        const { run, pointer, clock } = entry.state;
        if (!run || !entry.outcome) return null;
        const { item, seconds } = entry.outcome;
        const { sectionComplete, jump } = runTransition(run, pointer, clock, now());
        entry.request ??= Object.freeze({
            runId: run.id,
            sectionIndex: pointer.section,
            // In a timer section only this client counts, and the server ignores the number.
            exerciseIndex: pointer.exercise,
            expectedResults: pointer.results,
            item,
            seconds: Math.max(0, seconds()),
            sectionComplete,
            jump,
            idempotencyKey: uuid(),
        });
        return entry.request;
    };

    type Saved =
        | { kind: "position"; position: RunPosition }
        | { kind: "run"; run: TrainingRun }
        | { kind: "failed"; error: AccountError };

    /**
     * Sends a frozen result. When the answer is missing or refused, the session itself says whether
     * the result arrived: the number of its results tells. The same request is sent once more only
     * when it may have got lost, and the server stores it once, by its key.
     */
    const submit = async (request: RunSubmission, live: () => boolean): Promise<Saved | null> => {
        let error: AccountError;
        try {
            return { kind: "position", position: await api.chessriddleSubmitRun(request) };
        } catch (cause) {
            error = codeOf(cause);
        }
        if (!live()) return null;
        if (FINAL_ERRORS.has(error) || WAIT_ERRORS.has(error)) return { kind: "failed", error };
        let run: TrainingRun;
        try {
            run = await api.chessriddleReadRun(request.runId);
        } catch (cause) {
            // The read's own answer says more only when the account has no such session any more.
            return {
                kind: "failed",
                error: codeOf(cause) === "notFound" ? "notFound" : error,
            };
        }
        if (!live()) return null;
        if (run.status !== "inProgress" || run.results.length !== request.expectedResults)
            return { kind: "run", run };
        if (!UNCLEAR_ERRORS.has(error)) return { kind: "failed", error };
        try {
            return { kind: "position", position: await api.chessriddleSubmitRun(request) };
        } catch (cause) {
            return { kind: "failed", error: codeOf(cause) };
        }
    };

    const abort = async (tabId: string, entry: Entry) => {
        const { run } = entry.state;
        if (!run) return;
        const operation = begin(entry);
        publish(entry, { ending: true, endError: null, saveError: null });
        let error: AccountError;
        try {
            const ended = await api.chessriddleAbortRun(run.id);
            if (current(tabId, entry, operation)) showSummary(tabId, entry, ended);
            return;
        } catch (cause) {
            error = codeOf(cause);
        }
        // Refused: the session may have ended some other way. Only then is there a summary.
        if (error === "invalidRequest" && current(tabId, entry, operation)) {
            const read = await api.chessriddleReadRun(run.id).catch(() => null);
            if (!current(tabId, entry, operation)) return;
            if (read && read.status !== "inProgress") {
                showSummary(tabId, entry, read);
                return;
            }
        }
        if (current(tabId, entry, operation)) publish(entry, { ending: false, endError: error });
    };

    /** Reads the finished session: its summary needs the last result and the new ratings. */
    const complete = async (
        tabId: string,
        entry: Entry,
        operation: symbol,
        request: RunSubmission,
    ) => {
        try {
            const run = await api.chessriddleReadRun(request.runId);
            if (current(tabId, entry, operation)) showSummary(tabId, entry, run);
        } catch (cause) {
            // The result is stored. A retry finds the session complete and shows its summary.
            if (current(tabId, entry, operation))
                publish(entry, { saving: false, saveError: codeOf(cause) });
        }
    };

    const save = async (tabId: string, entry: Entry, intent: Intent) => {
        if (entry.state.saving || entry.state.ending) return;
        const request = freeze(entry);
        if (!request) return;
        const operation = begin(entry);
        publish(entry, { saving: true, saveError: null, endError: null, intent });
        const saved = await submit(request, () => current(tabId, entry, operation));
        if (!saved || !current(tabId, entry, operation)) return;
        if (saved.kind === "failed") {
            publish(entry, { saving: false, saveError: saved.error });
            return;
        }
        if (saved.kind === "run" && saved.run.status !== "inProgress") {
            showSummary(tabId, entry, saved.run, saved.run.status === "aborted");
            return;
        }
        if (saved.kind === "position" && saved.position.completed) {
            await complete(tabId, entry, operation, request);
            return;
        }
        if (intent === "pause") {
            showSetup(tabId, entry);
            return;
        }
        if (intent === "end") {
            dropExercise(entry);
            publish(entry, { saving: false, finished: false });
            await abort(tabId, entry);
            return;
        }
        if (saved.kind === "run") {
            adopt(tabId, entry, saved.run);
            return;
        }
        const { run, pointer, clock } = entry.state;
        if (!run) return;
        const next = advanceRun(run, pointer, saved.position);
        publish(entry, {
            saving: false,
            pointer: next,
            clock: next.section === pointer.section ? clock : { ...clock, sectionStartedAt: now() },
        });
        serve(tabId, entry);
    };

    const start = async (tabId: string, entry: Entry, choice: RunStart) => {
        const operation = begin(entry);
        publish(entry, {
            starting: true,
            startError: null,
            planChanged: false,
            replacing: null,
        });
        const named = JSON.stringify(choice);
        if (entry.start?.choice !== named) entry.start = { choice: named, key: uuid() };
        try {
            const run = await api.chessriddleStartRun(choice, entry.start.key);
            if (!current(tabId, entry, operation)) return;
            entry.start = null;
            publish(entry, { starting: false });
            endCoachRecords(tabId);
            // A repeated start answers with the session it made, which may have ended since.
            if (run.status === "inProgress") adopt(tabId, entry, run);
            else showSetup(tabId, entry);
        } catch (cause) {
            if (!current(tabId, entry, operation)) return;
            const error = codeOf(cause);
            const refused = error === "invalidRequest" || error === "notFound";
            if (!UNCLEAR_ERRORS.has(error)) entry.start = null;
            const planChanged = refused && choice.kind === "plan";
            publish(entry, { starting: false, startError: error, planChanged });
            if (planChanged) void readPlans(tabId);
        }
    };

    /** Reads the running session again, so that nobody's session is ended or continued unseen. */
    const freshActive = async (tabId: string, entry: Entry, operation: symbol) => {
        try {
            const value = await api.chessriddleActiveRun();
            if (!current(tabId, entry, operation)) return null;
            entry.activeRead = null;
            const active = { status: "ready", value, error: null } as const;
            publish(entry, { active, starting: false });
            return active;
        } catch (cause) {
            if (current(tabId, entry, operation))
                publish(entry, { starting: false, startError: codeOf(cause) });
            return null;
        }
    };

    // Everything here belongs to one account. Another one, or none, must see nothing of it, and
    // nothing of it may be sent in the other one's name.
    let identity = account.identity();
    account.subscribe(() => {
        if (account.identity() === identity) return;
        identity = account.identity();
        for (const [tabId, entry] of entries) {
            entry.operation = null;
            entry.activeRead = null;
            entry.plansRead = null;
            entry.feedbackRequest = null;
            entry.start = null;
            dropExercise(entry);
            endCoachRecords(tabId);
            const { active, plans } = entry.state;
            publish(entry, {
                ...initialTrainingRunTab(),
                active: withoutAccountData(active),
                plans: withoutAccountData(plans),
            });
        }
    });

    return {
        get: (tabId: string) => entries.get(tabId)?.state,
        subscribe(tabId: string, listener: () => void) {
            const { listeners } = ensure(tabId);
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        /** Reads what the setup shows, unless it is there already. */
        open(tabId: string) {
            const { view, active, plans } = ensure(tabId).state;
            if (view !== "setup") return;
            if (active.status === "idle") void readActive(tabId);
            if (plans.status === "idle") void readPlans(tabId);
        },
        readActive,
        readPlans,
        /** Looks again after a refusal that the player has dealt with: a connection, or Gold. */
        async refresh(tabId: string) {
            publish(ensure(tabId), { startError: null, planChanged: false });
            await Promise.all([readActive(tabId), readPlans(tabId)]);
        },
        /** Starts a session, after asking when another one is running. */
        async start(tabId: string, choice: RunStart) {
            const entry = ensure(tabId);
            if (entry.state.starting || entry.state.view === "running") return;
            const operation = begin(entry);
            publish(entry, {
                starting: true,
                startError: null,
                planChanged: false,
                replacing: null,
            });
            const active = await freshActive(tabId, entry, operation);
            if (!active) return;
            if (active.value) publish(entry, { replacing: choice });
            else await start(tabId, entry, choice);
        },
        /** Answers whether the running session gives way to the new one. */
        async settleReplacement(tabId: string, accept: boolean) {
            const entry = entries.get(tabId);
            const choice = entry?.state.replacing;
            if (!entry || !choice) return;
            if (accept) await start(tabId, entry, choice);
            else publish(entry, { replacing: null });
        },
        /** Goes on with the account's running session, wherever it was started. */
        async resume(tabId: string) {
            const entry = ensure(tabId);
            if (entry.state.starting || entry.state.view === "running") return;
            const operation = begin(entry);
            publish(entry, { starting: true, startError: null });
            const active = await freshActive(tabId, entry, operation);
            if (active?.value) adopt(tabId, entry, active.value);
        },
        /** Sends the result and goes on with the next exercise. */
        async next(tabId: string) {
            const entry = entries.get(tabId);
            if (entry) await save(tabId, entry, "next");
        },
        /** There is no puzzle for this exercise; the session goes on without one. */
        async skip(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry?.state.run || entry.outcome) return;
            const exercise = currentExercise(entry.state.run, entry.state.pointer);
            const puzzle = puzzles.get(tabId);
            const none =
                puzzle?.phase === "empty" ||
                (puzzle?.phase === "error" && puzzle.error === "noMatch");
            if (!exercise || !none) return;
            const { source, mode } = exercise;
            entry.outcome = { item: { kind: "skipped", source, mode }, seconds: () => 0 };
            publish(entry, { finished: true });
            await save(tabId, entry, "next");
        },
        /** Tries again what failed: sending the result, or ending the session. */
        async retry(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry) return;
            if (entry.state.saveError) await save(tabId, entry, entry.state.intent);
            else if (entry.state.endError) await abort(tabId, entry);
        },
        /** Back to the setup; the session stays open and can go on anywhere. */
        async pause(tabId: string) {
            const entry = entries.get(tabId);
            if (entry?.state.view !== "running" || entry.state.saving || entry.state.ending) return;
            if (entry.outcome) await save(tabId, entry, "pause");
            else showSetup(tabId, entry);
        },
        async end(tabId: string) {
            const entry = entries.get(tabId);
            if (entry?.state.view !== "running" || entry.state.saving || entry.state.ending) return;
            if (entry.outcome) await save(tabId, entry, "end");
            else await abort(tabId, entry);
        },
        /** After a failed save: pauses or ends without the exercise whose result was not stored. */
        async giveUp(tabId: string, intent: "pause" | "end") {
            const entry = entries.get(tabId);
            if (!entry || entry.state.saving || entry.state.ending) return;
            if (!entry.state.saveError && !entry.state.endError) return;
            if (intent === "pause") {
                showSetup(tabId, entry);
                return;
            }
            dropExercise(entry);
            publish(entry, { finished: false });
            await abort(tabId, entry);
        },
        /** Leaves the summary. */
        close(tabId: string) {
            const entry = entries.get(tabId);
            if (entry?.state.view === "summary") showSetup(tabId, entry);
        },
        async sendFeedback(tabId: string, feedback: RunFeedback) {
            const entry = entries.get(tabId);
            const { run, view, feedbackSending } = entry?.state ?? {};
            if (!entry || !run || view !== "summary" || feedbackSending) return;
            const request = Symbol("training session feedback");
            entry.feedbackRequest = request;
            const live = () =>
                entries.get(tabId) === entry &&
                entry.feedbackRequest === request &&
                entry.state.run?.id === run.id;
            publish(entry, { feedbackSending: true, feedbackError: null });
            try {
                const answered = await api.chessriddleRunFeedback(run.id, feedback);
                if (live()) publish(entry, { run: answered, feedbackSending: false });
            } catch (cause) {
                if (live())
                    publish(entry, { feedbackSending: false, feedbackError: codeOf(cause) });
            }
        },
        remove(tabId: string) {
            const entry = entries.get(tabId);
            if (!entry) return;
            // A finished exercise is not lost with its tab. Nobody is left to see a failure, and
            // the server takes the result once, whatever is already on its way.
            const request = entry.state.saving ? null : freeze(entry);
            if (request) void api.chessriddleSubmitRun(request).catch(() => undefined);
            dropExercise(entry);
            entry.listeners.clear();
            entries.delete(tabId);
        },
    };
}

export const trainingRuns = createTrainingRuns({
    chessriddleActiveRun: () => tauri.chessriddleActiveRun(),
    chessriddleTrainingPlans: () => tauri.chessriddleTrainingPlans(),
    chessriddleStartRun: (start, key) => tauri.chessriddleStartRun(start, key),
    chessriddleReadRun: (id) => tauri.chessriddleReadRun(id),
    chessriddleSubmitRun: (request) => tauri.chessriddleSubmitRun(request),
    chessriddleAbortRun: (id) => tauri.chessriddleAbortRun(id),
    chessriddleRunFeedback: (id, feedback) => tauri.chessriddleRunFeedback(id, feedback),
});

registerTabDisposer((tabId) => trainingRuns.remove(tabId));
