import { trainingSubmissionTree } from "@/utils/chessRiddleTraining";
import { defaultTree } from "@/utils/treeReducer";
import { makeUci } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
    TrainingClassification,
    TrainingClassifyRequest,
    TrainingHintRequest,
    TrainingPuzzle,
    TrainingSettings,
    TrainingSettingsChange,
    TrainingVerdict,
} from "@/bindings";
import {
    createChessRiddleTrainingSessions,
    chessRiddleTrainingSessions,
    EVALUATION_MAX_WAIT_MS,
    EVALUATION_RETRY_MS,
    trainingStillBoard,
    exerciseSettings,
} from "./chessRiddleTraining";
import { disposeTabAtoms } from "./atoms";
import {
    createTrainingSettingsStore,
    defaultTrainingSettings,
} from "./chessRiddleTrainingSettings";
import { createTrainingSummaryStore } from "./chessRiddleTrainingSummary";
import { playSound } from "@/utils/sound";
import i18n from "@/i18n";
import {
    connectedAccount,
    conversionExplanation,
    conversionPuzzle,
    evaluationPuzzle,
    missedEstimate,
    nextRequest,
    openingBlunderPuzzle,
    piecelessPuzzle,
    preMovesPuzzle,
} from "@/tests/trainingFixtures";
import { openingLimit, trainingGameSteps } from "@/utils/trainingVisualization";

vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

const puzzle: TrainingPuzzle = {
    id: 1,
    source: "tactics",
    preEntranceFen: INITIAL_FEN,
    entranceMove: "e2e4",
    decisionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    sideToMove: "black",
    puzzleRating: 1500,
    solutionPlyCount: 3,
    kind: "tactic",
    game: null,
    ratedPin: null,
};
const verdict: TrainingVerdict = {
    isCorrect: true,
    tooShort: false,
    ratingChange: 8,
    playerRating: 1508,
    puzzleRating: 1500,
    rated: true,
    ratingPending: false,
    feedback: { code: "correct" },
    correctVariation: ["e7e5", "g1f3", "b8c6"],
    incorrectMove: null,
    correctMove: null,
    incorrectMovePath: null,
};

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (cause: unknown) => void;
    const promise = new Promise<T>((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}
const interfaceLanguage = { current: "en-US" };
function fixture(
    settingsApi = {
        chessriddleTrainingSettings: vi.fn().mockResolvedValue(defaultTrainingSettings),
        chessriddleSaveTrainingSettings: vi
            .fn()
            .mockImplementation(async ({ settings }: TrainingSettingsChange) => settings),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue(["fork", "pin"]),
    },
) {
    const api = {
        chessriddleTrainingAvailable: vi.fn().mockResolvedValue(true),
        chessriddleTrainingNext: vi.fn().mockResolvedValue(puzzle),
        chessriddleMistakeCount: vi.fn().mockResolvedValue(2),
        chessriddleTrainingSubmit: vi.fn().mockResolvedValue(verdict),
        chessriddleTrainingHint: vi.fn<(request: TrainingHintRequest) => Promise<string | null>>(
            async () => "g1",
        ),
        chessriddleTrainingSolvingAid: vi
            .fn<(puzzleId: number) => Promise<null>>()
            .mockResolvedValue(null),
        chessriddleTrainingClassify:
            vi.fn<(request: TrainingClassifyRequest) => Promise<TrainingClassification>>(),
        chessriddleOpenPage: vi.fn().mockResolvedValue(undefined),
    };
    let clock = 0;
    let key = 0;
    const today = { now: 1_765_620_000_000 };
    const settings = createTrainingSettingsStore({
        chessriddleTrainingOpenings: vi.fn().mockResolvedValue([]),
        ...settingsApi,
    });
    const readAccount = vi.fn().mockResolvedValue({
        status: "connected",
        account: {
            handle: "account",
            user_id: "user-account",
            tactic_rating: 1500,
            positional_rating: null,
        },
        durability_uncertain: false,
    });
    const summary = createTrainingSummaryStore(readAccount);
    const recorder = {
        append: vi.fn().mockImplementation(async () => recorder.append.mock.calls.length),
        end: vi.fn(),
    };
    const created = createChessRiddleTrainingSessions(
        api,
        () => clock,
        () => `00000000-0000-4000-8000-${String(++key).padStart(12, "0")}`,
        settings,
        summary,
        recorder,
        () => today.now,
        () => interfaceLanguage.current,
    );
    created.ensure("tab");
    // A loaded puzzle waits at the start position; most tests begin once its entrance move is played.
    const sessions: typeof created = {
        ...created,
        next: async (tabId, ...rest) => {
            await created.next(tabId, ...rest);
            created.playEntrance(tabId);
        },
    };
    return {
        api,
        recorder,
        sessions,
        /** Loads a puzzle and leaves its entrance move due. */
        load: created.next,
        settings,
        summary,
        readAccount,
        today,
        tick: (ms = 1000) => {
            clock += ms;
        },
    };
}

test.each([false, true])(
    "first request waits for the saved settings and the catalogue, failed catalogue=%s",
    async (fails) => {
        const read = deferred<typeof defaultTrainingSettings>();
        const catalogue = deferred<string[]>();
        const settingsApi = {
            chessriddleTrainingSettings: vi.fn().mockReturnValue(read.promise),
            chessriddleSaveTrainingSettings: vi.fn(),
            chessriddleTrainingMotifs: vi.fn().mockReturnValue(catalogue.promise),
        };
        const { sessions, api, settings } = fixture(settingsApi);
        const first = sessions.next("tab");
        expect(api.chessriddleTrainingNext).not.toHaveBeenCalled();
        read.resolve({ ...defaultTrainingSettings, difficulty: 250, motif: "fork" });
        await vi.waitFor(() => expect(settings.get().status).toBe("ready"));
        expect(api.chessriddleTrainingNext).not.toHaveBeenCalled();
        if (fails) catalogue.reject("network");
        else catalogue.resolve(["fork"]);
        await first;
        expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
            nextRequest("tactics", "tactic", [], 250, fails ? null : "fork", null),
        );
        expect(settings.get().values.motif).toBe("fork");
    },
);

async function nextDuringSettingsSave() {
    const old = { ...defaultTrainingSettings, difficulty: 250, motif: "fork" };
    const saved = { ...old, difficulty: 500, motif: "pin" };
    const save = deferred<typeof saved>();
    const reconciliation = deferred<typeof old>();
    const settingsApi = {
        chessriddleTrainingSettings: vi.fn().mockResolvedValueOnce(old),
        chessriddleSaveTrainingSettings: vi.fn().mockReturnValue(save.promise),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue(["fork", "pin"]),
    };
    const { sessions, settings, api } = fixture(settingsApi);
    await sessions.next("tab");
    api.chessriddleTrainingNext.mockClear();
    settingsApi.chessriddleTrainingSettings.mockReturnValueOnce(reconciliation.promise);
    settings.change({ difficulty: 500, motif: "pin" });
    const next = sessions.next("tab");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(api.chessriddleTrainingNext).not.toHaveBeenCalled();
    return { old, saved, save, reconciliation, next, settings, api };
}

test("next waits for a pending save and uses the saved filters", async () => {
    const { save, saved, next, api } = await nextDuringSettingsSave();
    save.resolve(saved);
    await next;
    expect(api.chessriddleTrainingNext).toHaveBeenCalledExactlyOnceWith(
        nextRequest("tactics", "tactic", [], 500, "pin", null),
    );
});

test("next waits for a failed save's reconciliation and uses the confirmed old filters", async () => {
    const { save, reconciliation, old, next, settings, api } = await nextDuringSettingsSave();
    save.reject("network");
    await vi.waitFor(() => expect(settings.get().reconciling).toBe(true));
    expect(api.chessriddleTrainingNext).not.toHaveBeenCalled();
    reconciliation.resolve(old);
    await next;
    expect(api.chessriddleTrainingNext).toHaveBeenCalledExactlyOnceWith(
        nextRequest("tactics", "tactic", [], 250, "fork", null),
    );
});

test("closing a tab while next waits for a save retires the waiting request", async () => {
    const save = deferred<typeof defaultTrainingSettings>();
    const settingsApi = {
        chessriddleTrainingSettings: vi.fn().mockResolvedValue(defaultTrainingSettings),
        chessriddleSaveTrainingSettings: vi.fn().mockReturnValue(save.promise),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue([]),
    };
    const { sessions, settings, api } = fixture(settingsApi);
    await sessions.next("tab");
    api.chessriddleTrainingNext.mockClear();
    settings.change({ difficulty: 250 });
    const next = sessions.next("tab");
    sessions.remove("tab");
    save.resolve({ ...defaultTrainingSettings, difficulty: 250 });
    await next;
    expect(api.chessriddleTrainingNext).not.toHaveBeenCalled();
    expect(settings.get().saving).toBe(false);
});

test("two tabs share settings and summary while each submission keeps its request motif", async () => {
    const { sessions, settings, summary, api } = fixture({
        chessriddleTrainingSettings: vi
            .fn()
            .mockResolvedValue({ ...defaultTrainingSettings, motif: "fork" }),
        chessriddleSaveTrainingSettings: vi
            .fn()
            .mockImplementation(async ({ settings }: TrainingSettingsChange) => settings),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue(["fork", "pin"]),
    });
    sessions.ensure("other");
    await Promise.all([sessions.next("tab"), sessions.next("other")]);
    settings.change({ motif: "pin", difficulty: 500 });
    await vi.waitFor(() => expect(settings.get().saving).toBe(false));
    await sessions.next("other");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
        nextRequest("tactics", "tactic", [], 500, "pin", null),
    );
    fill(sessions);
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenLastCalledWith(
        expect.objectContaining({ motif: "fork" }),
    );
    expect(summary.get().attempts).toBe(1);
    await sessions.next("other", "mistakes");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
        nextRequest("mistakes", "tactic", [], null, null, null),
    );
});

test.each(["notConnected", "authentication", "invalidGrant"])(
    "account error %s resets settings and summary",
    async (code) => {
        const { sessions, settings, summary, api } = fixture();
        await sessions.next("tab");
        fill(sessions);
        await sessions.submit("tab");
        api.chessriddleTrainingNext.mockRejectedValueOnce(code);
        await sessions.next("tab");
        expect(settings.get().status).toBe("idle");
        expect(summary.get().attempts).toBe(0);
    },
);
function fill(sessions: ReturnType<typeof fixture>["sessions"]) {
    for (const token of ["e7e5", "g1f3", "b8c6"]) sessions.append("tab", token);
}

test("turning solution length off immediately relaxes the current puzzle's threshold and cap", async () => {
    const { sessions, settings, api } = fixture();
    await settings.load();
    settings.change({ showMoveCounter: true });
    await settings.settled();
    await sessions.next("tab");
    const state = sessions.get("tab")!;
    sessions.append("tab", "e7e5");
    expect(sessions.canSubmit("tab")).toBe(false);
    settings.change({ showMoveCounter: false, difficulty: 500, motif: "pin" });
    await settings.settled();
    expect(sessions.canSubmit("tab")).toBe(true);
    for (const token of ["g1f3", "b8c6", "f1c4", "g8f6", "d2d3", "f8c5"])
        sessions.append("tab", token);
    expect(state.treeStore!.getState().position).toHaveLength(7);
    sessions.append("tab", "c2c3");
    expect(state.treeStore!.getState().position).toHaveLength(7);
    expect(sessions.get("tab")?.inputNotice).toBe("inputLimit");
    expect(sessions.get("tab")?.puzzle).toBe(state.puzzle);
    expect(sessions.get("tab")?.elapsedStart).toBe(state.elapsedStart);
    expect(api.chessriddleTrainingNext).toHaveBeenCalledExactlyOnceWith(
        nextRequest("tactics", "tactic", [], 0, null, null),
    );
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0].motif).toBeNull();
    await sessions.next("tab");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
        nextRequest("tactics", "tactic", [], 500, "pin", null),
    );
});

test("turning solution length on immediately raises the threshold and preserves deeper nodes", async () => {
    const { sessions, settings } = fixture();
    await sessions.next("tab");
    sessions.append("tab", "e7e5");
    expect(sessions.canSubmit("tab")).toBe(true);
    settings.change({ showMoveCounter: true });
    await settings.settled();
    expect(sessions.canSubmit("tab")).toBe(false);
    sessions.append("tab", "g1f3");
    sessions.append("tab", "b8c6");
    expect(sessions.canSubmit("tab")).toBe(true);
    sessions.append("tab", "f1c4");
    const store = sessions.get("tab")!.treeStore!;
    expect(store.getState().position).toHaveLength(3);
    settings.change({ showMoveCounter: false });
    await settings.settled();
    sessions.append("tab", "f1c4");
    const root = store.getState().root;
    expect(store.getState().position).toHaveLength(4);
    settings.change({ showMoveCounter: true });
    await settings.settled();
    expect(store.getState().root).toBe(root);
    expect(store.getState().position).toHaveLength(4);
    sessions.append("tab", "g8f6");
    expect(store.getState().root).toBe(root);
    expect(sessions.get("tab")?.inputNotice).toBe("inputLimit");
    sessions.step("tab", "previous");
    sessions.append("tab", "f1c4");
    expect(store.getState().position).toHaveLength(4);
});

test.each([false, true])(
    "too-short recovery ignores subsequent solution length toggles from %s",
    async (initial) => {
        const { sessions, settings, api } = fixture();
        await settings.load();
        settings.change({ showMoveCounter: initial });
        await settings.settled();
        await sessions.next("tab");
        fill(sessions);
        api.chessriddleTrainingSubmit.mockResolvedValueOnce({ ...verdict, tooShort: true });
        await sessions.submit("tab");
        for (const showMoveCounter of [!initial, initial]) {
            settings.change({ showMoveCounter });
            await settings.settled();
            expect(sessions.canSubmit("tab")).toBe(false);
        }
        sessions.append("tab", "f1c4");
        expect(sessions.get("tab")!.treeStore!.getState().position).toHaveLength(4);
        expect(sessions.canSubmit("tab")).toBe(true);
        sessions.undo("tab", [0, 0]);
        expect(sessions.get("tab")!.treeStore!.getState().position).toHaveLength(1);
        expect(sessions.canSubmit("tab")).toBe(true);
        await sessions.submit("tab");
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
    },
);

test("a too-short verdict drops the notice about the move limit it lifts", async () => {
    const { sessions, settings, api } = fixture();
    await settings.load();
    settings.change({ showMoveCounter: true });
    await settings.settled();
    await sessions.next("tab");
    fill(sessions);
    sessions.append("tab", "f1c4");
    expect(sessions.get("tab")?.inputNotice).toBe("inputLimit");
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({ ...verdict, tooShort: true });
    await sessions.submit("tab");
    expect(sessions.get("tab")).toMatchObject({ phase: "solving", inputNotice: null });
});

test.each(["e1g1", "e1h1"])(
    "castling entry %s stores and submits standard UCI and both gestures revisit its node",
    async (firstGesture) => {
        const { api, sessions } = fixture();
        api.chessriddleTrainingNext.mockResolvedValueOnce({
            ...puzzle,
            preEntranceFen: "5k2/8/8/8/8/8/8/4K2R b K - 0 1",
            entranceMove: "f8e8",
            decisionFen: "4k3/8/8/8/8/8/8/4K2R w K - 1 2",
            sideToMove: "white",
            solutionPlyCount: 1,
        });
        await sessions.next("tab");
        sessions.append("tab", firstGesture);
        const store = sessions.get("tab")!.treeStore!;
        expect(makeUci(store.getState().root.children[0].move!)).toBe("e1g1");
        expect(store.getState().root.children[0].san).toBe("O-O");
        for (const gesture of ["e1g1", "e1h1"]) {
            store.getState().goToStart();
            sessions.append("tab", gesture);
            expect(store.getState().position).toEqual([0]);
            expect(store.getState().root.children).toHaveLength(1);
            expect(sessions.get("tab")?.inputNotice).toBeNull();
        }
        await sessions.submit("tab");
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledOnce();
        expect(api.chessriddleTrainingSubmit.mock.calls[0][0].tree).toEqual({
            move: "e1g1",
            children: [],
        });
        sessions.remove("tab");
    },
);

test("a session and an in-flight submit survive view unmount and remount", async () => {
    const { api, sessions } = fixture();
    await sessions.next("tab");
    const first = vi.fn();
    const unsubscribe = sessions.subscribe("tab", first);
    fill(sessions);
    expect(first).toHaveBeenCalledTimes(3);
    const pending = deferred<TrainingVerdict>();
    api.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
    unsubscribe();
    const beforeSubmit = sessions.get("tab");
    const submitting = sessions.submit("tab");
    expect(first).toHaveBeenCalledTimes(3);
    expect(sessions.get("tab")?.puzzle).toBe(beforeSubmit?.puzzle);
    expect(sessions.get("tab")?.treeStore).toBe(beforeSubmit?.treeStore);
    expect(sessions.get("tab")?.elapsedStart).toBe(beforeSubmit?.elapsedStart);
    const second = vi.fn();
    const unsubscribeAgain = sessions.subscribe("tab", second);
    expect(sessions.get("tab")?.phase).toBe("submitting");
    expect(trainingSubmissionTree(sessions.get("tab")!.treeStore!.getState().root)).toEqual({
        move: "e7e5",
        children: [{ move: "g1f3", children: [{ move: "b8c6", children: [] }] }],
    });
    pending.resolve(verdict);
    await submitting;
    expect(sessions.get("tab")?.phase).toBe("verdict");
    expect(second).toHaveBeenCalled();
    expect(first).toHaveBeenCalledTimes(3);
    unsubscribeAgain();
});

test("a result arriving after a newer request is ignored", async () => {
    const { api, sessions } = fixture();
    const old = deferred<TrainingPuzzle>();
    api.chessriddleTrainingNext.mockReturnValueOnce(old.promise);
    const first = sessions.next("tab");
    await vi.waitFor(() => expect(api.chessriddleTrainingNext).toHaveBeenCalledOnce());
    api.chessriddleTrainingNext.mockResolvedValueOnce({ ...puzzle, id: 2 });
    await sessions.next("tab");
    old.resolve(puzzle);
    await first;
    expect(sessions.get("tab")?.puzzle?.id).toBe(2);
});

test("a closed tab ignores late fetch and submit results without recreating its session", async () => {
    const { api, sessions, summary } = fixture();
    const old = deferred<TrainingPuzzle>();
    api.chessriddleTrainingNext.mockReturnValueOnce(old.promise);
    const fetching = sessions.next("tab");
    sessions.remove("tab");
    old.resolve(puzzle);
    await fetching;
    expect(sessions.get("tab")).toBeUndefined();
    expect(summary.get().attempts).toBe(0);
    sessions.ensure("tab");
    await sessions.next("tab");
    fill(sessions);
    const pending = deferred<TrainingVerdict>();
    api.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
    const submitting = sessions.submit("tab");
    sessions.remove("tab");
    sessions.ensure("tab");
    pending.resolve(verdict);
    await submitting;
    expect(summary.get().attempts).toBe(1);
    expect(summary.get().ratings.tactic.change).toBe(8);
    expect(summary.get().ratings.tactic.rating).toBe(verdict.playerRating);
    expect(sessions.get("tab")?.phase).toBe("idle");
    sessions.remove("tab");
    expect(sessions.get("tab")).toBeUndefined();
});

test("a late submit verdict leaves the new account's summary unchanged", async () => {
    const { api, sessions, summary } = fixture();
    await sessions.next("tab");
    fill(sessions);
    const pending = deferred<TrainingVerdict>();
    api.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
    const submitting = sessions.submit("tab");
    summary.accept(connectedAccount("other", { tactic_rating: 1700 }));
    pending.resolve(verdict);
    await submitting;
    expect(summary.get()).toMatchObject({
        attempts: 0,
        ratings: { tactic: { change: 0, rating: 1700 } },
        handle: "other",
    });
});

test.each([
    "network",
    "submissionInProgress",
    "engineBusy",
    "engineUnavailable",
    "dailyLimit",
    "storage",
])("Retry after %s reuses the frozen body and key and keeps the puzzle", async (code) => {
    const { api, sessions, tick } = fixture();
    await sessions.next("tab");
    fill(sessions);
    tick();
    api.chessriddleTrainingSubmit.mockRejectedValueOnce(code);
    await sessions.submit("tab");
    const body = api.chessriddleTrainingSubmit.mock.calls[0][0];
    expect(body.elapsedMs).toBe(1000);
    expect(Object.isFrozen(body)).toBe(true);
    expect(Object.isFrozen(body.tree)).toBe(true);
    expect(Object.isFrozen(body.tree.children)).toBe(true);
    expect(Object.isFrozen(body.tree.children[0])).toBe(true);
    expect(sessions.get("tab")?.puzzle).toEqual(puzzle);
    expect(sessions.actions("tab")).toEqual(["retry"]);
    tick();
    sessions.undo("tab");
    await sessions.retry("tab");
    expect(api.chessriddleTrainingSubmit.mock.calls[1][0]).toBe(body);
    expect(api.chessriddleTrainingSubmit.mock.calls[1][0].elapsedMs).toBe(1000);
    expect(sessions.get("tab")?.phase).toBe("verdict");
});

test.each(["dailyLimit", "storage"])(
    "a puzzle refused with %s is asked for again",
    async (code) => {
        const { api, sessions } = fixture();
        api.chessriddleTrainingNext.mockRejectedValueOnce(code);
        await sessions.next("tab");
        expect(sessions.actions("tab")).toEqual(["retry"]);
        await sessions.retry("tab");
        expect(sessions.get("tab")).toMatchObject({ phase: "solving", error: null });
    },
);

test.each(["notConnected", "authentication", "invalidGrant"])(
    "a submission refused with %s is sent again once the same account is back",
    async (code) => {
        const { api, sessions } = fixture();
        await sessions.next("tab");
        fill(sessions);
        api.chessriddleTrainingSubmit.mockRejectedValueOnce(code);
        await sessions.submit("tab");
        expect(sessions.actions("tab")).toEqual([]);
        await sessions.resume("tab");
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
        expect(api.chessriddleTrainingSubmit.mock.calls[1][0]).toBe(
            api.chessriddleTrainingSubmit.mock.calls[0][0],
        );
        expect(api.chessriddleTrainingNext).toHaveBeenCalledOnce();
        expect(sessions.get("tab")?.phase).toBe("verdict");
    },
);

test.each(["resume", "retry"] as const)(
    "%s sends the same submission once the same account is back under a new handle",
    async (action) => {
        const { api, sessions, summary } = fixture();
        await sessions.next("tab");
        fill(sessions);
        api.chessriddleTrainingSubmit.mockRejectedValueOnce(
            action === "resume" ? "invalidGrant" : "network",
        );
        await sessions.submit("tab");
        summary.accept(connectedAccount("new-handle", {}, "user-account"));
        await sessions[action]("tab");
        const [first, second] = api.chessriddleTrainingSubmit.mock.calls;
        expect(second[0]).toBe(first[0]);
        expect(api.chessriddleTrainingNext).toHaveBeenCalledOnce();
        expect(sessions.get("tab")?.phase).toBe("verdict");
    },
);

test.each(["another", "unknown", "unnamed"])(
    "a refused submission is never sent for %s account; the next puzzle is loaded",
    async (account) => {
        const { api, sessions, summary, readAccount } = fixture();
        await sessions.next("tab");
        fill(sessions);
        api.chessriddleTrainingSubmit.mockRejectedValueOnce("authentication");
        await sessions.submit("tab");
        if (account === "another") summary.accept(connectedAccount("other"));
        // The website sent no id, so the player cannot be told from another one.
        else if (account === "unnamed") summary.accept(connectedAccount("account", {}, null));
        else readAccount.mockRejectedValueOnce("network");
        await sessions.resume("tab");
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledOnce();
        expect(api.chessriddleTrainingNext).toHaveBeenCalledTimes(2);
        expect(sessions.get("tab")).toMatchObject({ phase: "solving", frozenSubmission: null });
    },
);

test("two sign-ins without an id are not taken for the same account", async () => {
    const { api, sessions, summary } = fixture();
    summary.accept(connectedAccount("account", {}, null));
    await sessions.next("tab");
    fill(sessions);
    api.chessriddleTrainingSubmit.mockRejectedValueOnce("invalidGrant");
    await sessions.submit("tab");
    summary.accept(connectedAccount("account", {}, null));
    await sessions.resume("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledOnce();
    expect(sessions.get("tab")).toMatchObject({ phase: "solving", frozenSubmission: null });
});

test("Retry never sends a failed submission for another account", async () => {
    const { api, sessions, summary } = fixture();
    await sessions.next("tab");
    fill(sessions);
    api.chessriddleTrainingSubmit.mockRejectedValueOnce("network");
    await sessions.submit("tab");
    summary.accept(connectedAccount("other"));
    await sessions.retry("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledOnce();
    expect(sessions.get("tab")?.phase).toBe("solving");
});

test.each(["when it was sent", "now"])(
    "Retry sends a failed submission whose account was not known %s",
    async (unknown) => {
        const { api, sessions, summary, readAccount } = fixture();
        if (unknown === "when it was sent") readAccount.mockRejectedValueOnce("network");
        await sessions.next("tab");
        fill(sessions);
        api.chessriddleTrainingSubmit.mockRejectedValueOnce("network");
        await sessions.submit("tab");
        if (unknown === "now") summary.reset();
        else await summary.load();
        expect(summary.get().userId).toBe(unknown === "now" ? null : "user-account");
        await sessions.retry("tab");
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
        expect(sessions.get("tab")?.phase).toBe("verdict");
    },
);

test.each(["next", "submit"] as const)("updateRequired on %s offers nothing", async (operation) => {
    const { api, sessions } = fixture();
    if (operation === "next") api.chessriddleTrainingNext.mockRejectedValueOnce("updateRequired");
    else api.chessriddleTrainingSubmit.mockRejectedValueOnce("updateRequired");
    await sessions.next("tab");
    await sessions.submit("tab", true);
    expect(sessions.get("tab")).toMatchObject({ phase: "error", failedOperation: operation });
    expect(sessions.actions("tab")).toEqual([]);
});

test("resuming twice, or after a puzzle that was refused, loads one puzzle", async () => {
    const { api, sessions } = fixture();
    api.chessriddleTrainingNext.mockRejectedValueOnce("authentication");
    await sessions.next("tab");
    await Promise.all([sessions.resume("tab"), sessions.resume("tab")]);
    expect(api.chessriddleTrainingNext).toHaveBeenCalledTimes(2);
    expect(sessions.get("tab")?.phase).toBe("solving");
});

test("no puzzle is served with settings that could not be read", async () => {
    const read = vi.fn().mockRejectedValueOnce("network").mockRejectedValueOnce("server");
    read.mockResolvedValue({ ...defaultTrainingSettings, ratedDefault: false, difficulty: 250 });
    const { api, sessions } = fixture({
        chessriddleTrainingSettings: read,
        chessriddleSaveTrainingSettings: vi.fn(),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue([]),
    });
    for (const error of ["network", "server"]) {
        if (error === "network") await sessions.next("tab");
        else await sessions.retry("tab");
        expect(sessions.get("tab")).toMatchObject({
            phase: "error",
            error,
            failedOperation: "next",
        });
        expect(sessions.actions("tab")).toEqual(["retry"]);
    }
    expect(api.chessriddleTrainingNext).not.toHaveBeenCalled();
    await sessions.retry("tab");
    expect(api.chessriddleTrainingNext).toHaveBeenCalledExactlyOnceWith(
        nextRequest("tactics", "tactic", [], 250, null, null),
    );
    expect(sessions.get("tab")).toMatchObject({ phase: "solving", rated: false });
});

test("settings the website does not open to Studio still serve puzzles at the defaults", async () => {
    const { api, sessions } = fixture({
        chessriddleTrainingSettings: vi.fn().mockRejectedValue("updateRequired"),
        chessriddleSaveTrainingSettings: vi.fn(),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue([]),
    });
    await sessions.next("tab");
    expect(api.chessriddleTrainingNext).toHaveBeenCalledExactlyOnceWith(
        nextRequest("tactics", "tactic", [], 0, null, null),
    );
    expect(sessions.get("tab")).toMatchObject({ phase: "solving", rated: true });
});

test("two unrated attempts after a rated one keep its rating as the one before them", async () => {
    const { api, sessions, recorder } = fixture();
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        ratingChange: 20,
        playerRating: 1520,
    });
    api.chessriddleTrainingSubmit.mockResolvedValue({
        ...verdict,
        rated: false,
        ratingChange: 0,
        playerRating: null,
    });
    for (const solutionShown of [false, true, true]) {
        await sessions.next("tab");
        fill(sessions);
        await sessions.submit("tab", solutionShown);
    }
    expect(
        recorder.append.mock.calls.map(([, attempt]) => attempt.puzzle.playerRatingBefore),
    ).toEqual([1500, 1520, 1520]);
});

test("Undo before the first move leaves the entered moves alone", async () => {
    const { sessions } = fixture();
    await sessions.next("tab");
    fill(sessions);
    const line = () => sessions.get("tab")!.treeStore!.getState();
    sessions.toDecision("tab");
    sessions.undo("tab");
    expect(line().root.children[0].children[0].children[0].san).toBe("Nc6");
    sessions.step("tab", "first");
    expect(sessions.get("tab")?.atStart).toBe(true);
    sessions.undo("tab");
    expect(line().root.children[0].children[0].children).toHaveLength(1);
    sessions.step("tab", "last");
    sessions.undo("tab");
    expect(line().root.children[0].children[0].children).toHaveLength(0);
});

test.each([false, true])(
    "too-short keeps the tree editable and needs a change with counter=%s",
    async (showMoveCounter) => {
        const { api, sessions, tick } = fixture({
            chessriddleTrainingSettings: vi
                .fn()
                .mockResolvedValue({ ...defaultTrainingSettings, showMoveCounter }),
            chessriddleSaveTrainingSettings: vi.fn(),
            chessriddleTrainingMotifs: vi.fn().mockResolvedValue([]),
        });
        await sessions.next("tab");
        fill(sessions);
        api.chessriddleTrainingSubmit.mockResolvedValueOnce({
            ...verdict,
            isCorrect: false,
            tooShort: true,
            correctVariation: [],
        });
        await sessions.submit("tab");
        expect(sessions.get("tab")?.phase).toBe("solving");
        expect(sessions.actions("tab")).toEqual([]);
        expect(sessions.canSubmit("tab")).toBe(false);
        await sessions.submit("tab");
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(1);
        sessions.append("tab", "f1c4");
        tick();
        await sessions.submit("tab");
        expect(api.chessriddleTrainingSubmit.mock.calls[1][0].tree).toEqual({
            move: "e7e5",
            children: [
                {
                    move: "g1f3",
                    children: [{ move: "b8c6", children: [{ move: "f1c4", children: [] }] }],
                },
            ],
        });
        expect(api.chessriddleTrainingSubmit.mock.calls[1][0].decisionFen).toBe(puzzle.decisionFen);
        expect(api.chessriddleTrainingSubmit.mock.calls[0][0].idempotencyKey).not.toBe(
            api.chessriddleTrainingSubmit.mock.calls[1][0].idempotencyKey,
        );
        await sessions.next("tab");
        sessions.append("tab", "e7e5");
        expect(sessions.canSubmit("tab")).toBe(!showMoveCounter);
        sessions.append("tab", "g1f3");
        sessions.append("tab", "b8c6");
        sessions.append("tab", "f1c4");
        expect(sessions.get("tab")!.treeStore!.getState().position).toHaveLength(
            showMoveCounter ? 3 : 4,
        );
    },
);

test("invalidRequest after submit offers only Next and can fetch another puzzle", async () => {
    const { api, sessions } = fixture();
    await sessions.next("tab");
    fill(sessions);
    api.chessriddleTrainingSubmit.mockRejectedValueOnce("invalidRequest");
    await sessions.submit("tab");
    expect(sessions.actions("tab")).toEqual(["next"]);
    await sessions.retry("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(1);
    api.chessriddleTrainingNext.mockResolvedValueOnce({ ...puzzle, id: 2 });
    await sessions.next("tab");
    expect(sessions.get("tab")?.puzzle?.id).toBe(2);
    api.chessriddleTrainingNext.mockRejectedValueOnce("invalidRequest");
    await sessions.next("tab");
    expect(sessions.actions("tab")).toEqual([]);
});

test.each(["tactics", "mistakes"] as const)(
    "engineTimeout on %s offers Retry and Next, and Next advances with source-aware exclusions",
    async (source) => {
        const { api, sessions } = fixture();
        api.chessriddleTrainingNext.mockResolvedValueOnce({ ...puzzle, source });
        await sessions.next("tab", source);
        fill(sessions);
        api.chessriddleTrainingSubmit.mockRejectedValueOnce("engineTimeout");
        await sessions.submit("tab");
        expect(sessions.actions("tab")).toEqual(["retry", "next"]);
        api.chessriddleTrainingNext.mockResolvedValueOnce({ ...puzzle, id: 2, source });
        await sessions.next("tab");
        expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
            nextRequest(
                source,
                "tactic",
                source === "mistakes" ? [1] : [],
                source === "tactics" ? 0 : null,
                null,
                null,
            ),
        );
        expect(sessions.get("tab")?.puzzle?.id).toBe(2);
    },
);

test("Retry after engineTimeout sends the same line under its key; its verdict lifts the exclusion", async () => {
    const { api, sessions } = fixture();
    api.chessriddleTrainingNext.mockResolvedValueOnce({ ...puzzle, source: "mistakes" });
    await sessions.next("tab", "mistakes");
    fill(sessions);
    api.chessriddleTrainingSubmit.mockRejectedValueOnce("engineTimeout");
    await sessions.submit("tab");
    expect(sessions.get("tab")?.timedOutMistakeIds).toEqual([1]);
    await sessions.retry("tab");
    const [[first], [second]] = api.chessriddleTrainingSubmit.mock.calls;
    expect(second).toBe(first);
    expect(sessions.get("tab")).toMatchObject({
        phase: "verdict",
        error: null,
        failedOperation: null,
        timedOutMistakeIds: [],
    });
});

test("a puzzle request that timed out offers only Next", async () => {
    const { api, sessions } = fixture();
    api.chessriddleTrainingNext.mockRejectedValueOnce("engineTimeout");
    await sessions.next("tab");
    expect(sessions.actions("tab")).toEqual(["next"]);
});

test("a puzzle the website could not check offers only Next", async () => {
    const { api, sessions } = fixture();
    await sessions.next("tab");
    fill(sessions);
    api.chessriddleTrainingSubmit.mockRejectedValueOnce("evaluationUnverifiable");
    await sessions.submit("tab");
    expect(sessions.actions("tab")).toEqual(["next"]);
    await sessions.retry("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(1);
    // Nothing is waited for, so leaving changes nothing.
    sessions.leave("tab");
    expect(sessions.get("tab")?.error).toBe("evaluationUnverifiable");
});

describe("a line the website still analyses", () => {
    const pending = { phase: "error", error: "evaluationPending", failedOperation: "submit" };
    const timedOut = { phase: "error", error: "engineTimeout", failedOperation: "submit" };
    beforeEach(() => {
        vi.useFakeTimers();
    });
    afterEach(() => {
        vi.useRealTimers();
    });
    async function waiting() {
        const setup = fixture();
        await setup.sessions.next("tab");
        fill(setup.sessions);
        setup.api.chessriddleTrainingSubmit.mockRejectedValue("evaluationPending");
        await setup.sessions.submit("tab");
        expect(setup.sessions.get("tab")).toMatchObject(pending);
        expect(setup.sessions.actions("tab")).toEqual(["next"]);
        const signInAsOther = async () => {
            setup.readAccount.mockResolvedValue({
                status: "connected",
                account: {
                    handle: "other",
                    user_id: "user-other",
                    tactic_rating: 1700,
                    positional_rating: null,
                },
                durability_uncertain: false,
            });
            setup.summary.reset();
            await setup.summary.load();
        };
        return { ...setup, signInAsOther };
    }

    /** The wait is over: the next submission shows that it is on its way. */
    async function showsItsWay(
        { api, sessions }: ReturnType<typeof fixture>,
        send: () => Promise<void>,
    ) {
        const answer = deferred<TrainingVerdict>();
        api.chessriddleTrainingSubmit.mockReturnValueOnce(answer.promise);
        const sending = send();
        expect(sessions.get("tab")).toMatchObject({ phase: "submitting", error: null });
        answer.resolve(verdict);
        await sending;
        expect(sessions.get("tab")?.phase).toBe("verdict");
    }

    test("is sent again by itself under its key, with its message and Next, until the verdict", async () => {
        const { api, sessions, summary } = await waiting();
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS - 1);
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
        expect(sessions.get("tab")).toMatchObject(pending);
        const answer = deferred<TrainingVerdict>();
        api.chessriddleTrainingSubmit.mockReturnValueOnce(answer.promise);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        // On its way: the view stays as it was.
        expect(sessions.get("tab")).toMatchObject(pending);
        expect(sessions.actions("tab")).toEqual(["next"]);
        answer.resolve(verdict);
        await vi.advanceTimersByTimeAsync(0);
        expect(sessions.get("tab")).toMatchObject({
            phase: "verdict",
            error: null,
            failedOperation: null,
        });
        expect(summary.get().attempts).toBe(1);
        const calls = api.chessriddleTrainingSubmit.mock.calls;
        expect(calls).toHaveLength(3);
        for (const [request] of calls) expect(request).toBe(calls[0][0]);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS * 2);
        expect(calls).toHaveLength(3);
    });

    test("becomes a timeout with Retry after the longest wait, and Retry waits anew", async () => {
        const { api, sessions, tick } = await waiting();
        tick(EVALUATION_MAX_WAIT_MS - EVALUATION_RETRY_MS);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        expect(sessions.get("tab")).toMatchObject(pending);
        tick(1);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        expect(sessions.get("tab")).toMatchObject(timedOut);
        expect(sessions.actions("tab")).toEqual(["retry", "next"]);
        expect(vi.getTimerCount()).toBe(0);
        await sessions.retry("tab");
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(4);
        expect(sessions.get("tab")).toMatchObject(pending);
    });

    test("a verdict shows the board after the start position", async () => {
        const { api, sessions } = await waiting();
        sessions.step("tab", "first");
        expect(sessions.get("tab")?.atStart).toBe(true);
        api.chessriddleTrainingSubmit.mockResolvedValueOnce(verdict);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        expect(sessions.get("tab")).toMatchObject({ phase: "verdict", atStart: false });
    });

    test("a too-short line ends the wait and can be extended", async () => {
        const setup = await waiting();
        const { api, sessions } = setup;
        api.chessriddleTrainingSubmit.mockResolvedValueOnce({
            ...verdict,
            tooShort: true,
            correctVariation: [],
        });
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        expect(sessions.get("tab")).toMatchObject({ phase: "solving", error: null });
        sessions.append("tab", "f1c4");
        await showsItsWay(setup, () => sessions.submit("tab"));
    });

    test("another failure ends the wait and offers its own way on", async () => {
        const setup = await waiting();
        const { api, sessions } = setup;
        api.chessriddleTrainingSubmit.mockRejectedValueOnce("network");
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        expect(sessions.get("tab")).toMatchObject({ phase: "error", error: "network" });
        expect(sessions.actions("tab")).toEqual(["retry"]);
        expect(vi.getTimerCount()).toBe(0);
        await showsItsWay(setup, () => sessions.retry("tab"));
    });

    test("Next ends the wait, also while the line is on its way", async () => {
        const setup = await waiting();
        const { api, sessions } = setup;
        const answer = deferred<TrainingVerdict>();
        api.chessriddleTrainingSubmit.mockReturnValueOnce(answer.promise);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        api.chessriddleTrainingNext.mockResolvedValueOnce({ ...puzzle, id: 2 });
        await sessions.next("tab");
        answer.reject("evaluationPending");
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS * 2);
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
        expect(sessions.get("tab")).toMatchObject({ phase: "solving", error: null });
        expect(sessions.get("tab")?.puzzle?.id).toBe(2);
        fill(sessions);
        await showsItsWay(setup, () => sessions.submit("tab"));
    });

    test("closing the tab ends the wait", async () => {
        const { sessions } = await waiting();
        sessions.remove("tab");
        expect(vi.getTimerCount()).toBe(0);
    });

    test("leaving Training ends the wait and keeps the line for Retry", async () => {
        const { sessions } = await waiting();
        sessions.leave("tab");
        expect(vi.getTimerCount()).toBe(0);
        expect(sessions.get("tab")).toMatchObject(timedOut);
        expect(sessions.actions("tab")).toEqual(["retry", "next"]);
    });

    test("Retry after leaving takes the answer that is still on its way, and counts it once", async () => {
        const { api, sessions, summary, recorder } = await waiting();
        const answer = deferred<TrainingVerdict>();
        api.chessriddleTrainingSubmit.mockReturnValueOnce(answer.promise);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        sessions.leave("tab");
        const retrying = sessions.retry("tab");
        expect(sessions.get("tab")).toMatchObject({ phase: "submitting", error: null });
        answer.resolve(verdict);
        await retrying;
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
        expect(sessions.get("tab")?.phase).toBe("verdict");
        expect(summary.get().attempts).toBe(1);
        expect(recorder.append).toHaveBeenCalledTimes(1);
    });

    test("Retry after leaving goes on waiting when the line is still analysed", async () => {
        const { api, sessions } = await waiting();
        const answer = deferred<TrainingVerdict>();
        api.chessriddleTrainingSubmit.mockReturnValueOnce(answer.promise);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        sessions.leave("tab");
        const retrying = sessions.retry("tab");
        answer.reject("evaluationPending");
        await retrying;
        expect(sessions.get("tab")).toMatchObject(pending);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(3);
    });

    test("Retry for another account loads a puzzle and drops the answer still on its way", async () => {
        const { api, sessions, signInAsOther } = await waiting();
        const answer = deferred<TrainingVerdict>();
        api.chessriddleTrainingSubmit.mockReturnValueOnce(answer.promise);
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        sessions.leave("tab");
        await signInAsOther();
        api.chessriddleTrainingNext.mockResolvedValueOnce({ ...puzzle, id: 2 });
        await sessions.retry("tab");
        answer.resolve(verdict);
        await vi.advanceTimersByTimeAsync(0);
        expect(sessions.get("tab")).toMatchObject({ phase: "solving", verdict: null });
        expect(sessions.get("tab")?.puzzle?.id).toBe(2);
    });

    test("a submission from before Training was left is not waited for", async () => {
        const { api, sessions } = fixture();
        await sessions.next("tab");
        fill(sessions);
        const answer = deferred<TrainingVerdict>();
        api.chessriddleTrainingSubmit.mockReturnValueOnce(answer.promise);
        const submitting = sessions.submit("tab");
        await vi.advanceTimersByTimeAsync(0);
        sessions.leave("tab");
        answer.reject("evaluationPending");
        await submitting;
        expect(sessions.get("tab")).toMatchObject(timedOut);
        expect(vi.getTimerCount()).toBe(0);
    });

    test("is not sent for another account", async () => {
        const { api, sessions, signInAsOther } = await waiting();
        await signInAsOther();
        await vi.advanceTimersByTimeAsync(EVALUATION_RETRY_MS);
        expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(1);
        expect(sessions.get("tab")).toMatchObject(timedOut);
    });
});

test("timed-out mistake exclusions drop the oldest id at fifty", async () => {
    const { api, sessions } = fixture();
    for (let id = 1; id <= 51; id++) {
        api.chessriddleTrainingNext.mockResolvedValueOnce({ ...puzzle, source: "mistakes", id });
        await sessions.next("tab", "mistakes");
        api.chessriddleTrainingSubmit.mockRejectedValueOnce("engineTimeout");
        await sessions.submit("tab", true);
    }
    expect(sessions.get("tab")?.timedOutMistakeIds).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 2),
    );
    await sessions.next("tab");
    expect(api.chessriddleTrainingNext.mock.calls.at(-1)?.[0].excludeIds).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 2),
    );
});

test("availability, count, upgrade, reveal and empty mistakes have production session consumers", async () => {
    const { api, sessions } = fixture();
    expect(await sessions.available("tab")).toBe(true);
    await sessions.refreshMistakeCount("tab");
    expect(sessions.get("tab")?.mistakeCount).toBe(2);
    await sessions.openUpgrade("tab");
    expect(api.chessriddleOpenPage).toHaveBeenCalledExactlyOnceWith({ page: "upgrade" });
    await sessions.next("tab");
    await sessions.submit("tab", true);
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0]).toMatchObject({
        solutionShown: true,
        tree: { move: "", children: [] },
    });
    api.chessriddleTrainingNext.mockResolvedValueOnce(null);
    await sessions.next("tab", "mistakes");
    expect(sessions.get("tab")?.phase).toBe("empty");
});

test("the real tab disposal path retires the production session", () => {
    chessRiddleTrainingSessions.ensure("closed-training");
    disposeTabAtoms("closed-training");
    expect(chessRiddleTrainingSessions.get("closed-training")).toBeUndefined();
});

test("availability on remount cannot strand a submit and count errors cannot replace timeout recovery", async () => {
    const { api, sessions } = fixture();
    await sessions.next("tab");
    fill(sessions);
    const pending = deferred<TrainingVerdict>();
    api.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
    const submitting = sessions.submit("tab");
    await sessions.available("tab");
    pending.resolve(verdict);
    await submitting;
    expect(sessions.get("tab")?.phase).toBe("verdict");
    await sessions.next("tab");
    fill(sessions);
    api.chessriddleTrainingSubmit.mockRejectedValueOnce("engineTimeout");
    await sessions.submit("tab");
    api.chessriddleMistakeCount.mockRejectedValueOnce("network");
    await sessions.refreshMistakeCount("tab");
    expect(sessions.actions("tab")).toEqual(["retry", "next"]);
    expect(sessions.get("tab")?.mistakeCountError).toBe("network");
});

test("late availability and count replies cannot recreate a closed tab", async () => {
    const { api, sessions } = fixture();
    const count = deferred<number>();
    const availability = deferred<boolean>();
    api.chessriddleMistakeCount.mockReturnValueOnce(count.promise);
    api.chessriddleTrainingAvailable.mockReturnValueOnce(availability.promise);
    const counting = sessions.refreshMistakeCount("tab");
    const checking = sessions.available("tab");
    sessions.remove("tab");
    count.resolve(1);
    availability.resolve(true);
    await Promise.all([counting, checking]);
    expect(sessions.get("tab")).toBeUndefined();
});

test("pending availability is shared and a failed read stays unknown with typed retry", async () => {
    const { api, sessions } = fixture();
    const pending = deferred<boolean>();
    api.chessriddleTrainingAvailable.mockReturnValueOnce(pending.promise);
    const first = sessions.available("tab");
    expect(sessions.available("tab")).toBe(first);
    expect(api.chessriddleTrainingAvailable).toHaveBeenCalledOnce();
    pending.resolve(false);
    expect(await first).toBe(false);
    expect(sessions.get("tab")?.available).toBe(false);
    sessions.remove("tab");
    api.chessriddleTrainingAvailable.mockRejectedValueOnce("server");
    expect(await sessions.available("tab")).toBeNull();
    expect(sessions.get("tab")).toMatchObject({
        available: null,
        phase: "error",
        error: "server",
        failedOperation: "availability",
    });
    expect(sessions.actions("tab")).toEqual(["retry"]);
    await sessions.retry("tab");
    expect(sessions.get("tab")).toMatchObject({ available: true, phase: "idle", error: null });
});

test.each(["notConnected", "authentication", "invalidGrant", "engineTimeout", "server"])(
    "failed availability always retries its read for typed %s",
    async (error) => {
        const { api, sessions } = fixture();
        api.chessriddleTrainingAvailable.mockRejectedValueOnce(error);
        await sessions.available("tab");
        expect(sessions.actions("tab")).toEqual(["retry"]);
        api.chessriddleTrainingAvailable.mockRejectedValueOnce("network");
        await sessions.retry("tab");
        expect(sessions.get("tab")).toMatchObject({
            error: "network",
            failedOperation: "availability",
        });
        await sessions.retry("tab");
        expect(sessions.get("tab")).toMatchObject({ available: true, phase: "idle", error: null });
        expect(api.chessriddleTrainingNext).not.toHaveBeenCalled();
    },
);

test("training state never writes web storage", async () => {
    const { sessions } = fixture();
    const write = vi.spyOn(Storage.prototype, "setItem");
    try {
        await sessions.next("tab");
        fill(sessions);
        await sessions.submit("tab");
        sessions.remove("tab");
        expect(write).not.toHaveBeenCalled();
    } finally {
        write.mockRestore();
    }
});

test.each([false, true])(
    "tree entry, counter limits and branch-aware verdict with counter=%s",
    async (showMoveCounter) => {
        const { sessions, api } = fixture({
            chessriddleTrainingSettings: vi
                .fn()
                .mockResolvedValue({ ...defaultTrainingSettings, showMoveCounter }),
            chessriddleSaveTrainingSettings: vi.fn(),
            chessriddleTrainingMotifs: vi.fn().mockResolvedValue([]),
        });
        await sessions.next("tab");
        sessions.append("tab", "e7e5");
        expect(sessions.canSubmit("tab")).toBe(!showMoveCounter);
        fillAfterFirst();
        const store = sessions.get("tab")!.treeStore!;
        store.getState().goToStart();
        sessions.append("tab", "c7c5");
        expect(sessions.get("tab")?.inputNotice).toBe("oneSolverMove");
        expect(store.getState().position).toEqual([]);
        sessions.append("tab", "e7e5");
        expect(store.getState().position).toEqual([0]);
        sessions.append("tab", "f1c4");
        sessions.append("tab", "g8f6");
        const entered = trainingSubmissionTree(store.getState().root);
        expect(entered).toEqual({
            move: "e7e5",
            children: [
                { move: "g1f3", children: [{ move: "b8c6", children: [] }] },
                { move: "f1c4", children: [{ move: "g8f6", children: [] }] },
            ],
        });
        sessions.append("tab", "d2d3");
        expect(store.getState().position.length).toBe(showMoveCounter ? 3 : 4);
        if (!showMoveCounter) sessions.undo("tab");
        api.chessriddleTrainingSubmit.mockResolvedValueOnce({
            ...verdict,
            isCorrect: false,
            incorrectMove: "g8f6",
            correctMove: "b8c6",
            incorrectMovePath: [1, 0],
        });
        await sessions.submit("tab");
        expect(api.chessriddleTrainingSubmit.mock.calls[0][0].tree).toEqual(entered);
        const branches = store.getState().root.children[0].children;
        expect(branches[1].children[1].san).toBe("Nc6");
        // Solution marks, never NAGs: the verdict does not annotate the solver's game.
        expect(branches.flatMap((branch) => branch.children.map((child) => child.nags))).toEqual([
            [],
            [],
            [],
        ]);
        // The 2.Nf3 Nc6 branch was not checked before the mistake, and the stored line that it
        // happens to match is not shown against the solver's own line.
        expect(Object.fromEntries(sessions.get("tab")!.solutionMarks!)).toEqual({
            "0": "correct",
            "0,1": "correct",
            "0,1,0": "incorrect",
            "0,1,1": "correction",
        });
        sessions.undo("tab", [0]);
        expect(store.getState().root.children).toHaveLength(1);
        function fillAfterFirst() {
            sessions.append("tab", "g1f3");
            sessions.append("tab", "b8c6");
        }
    },
);

test.each([[[9, 0]], [[0, 0]]])(
    "invalid verdict annotation %j leaves the committed verdict usable",
    async (incorrectMovePath) => {
        const { sessions, api, summary } = fixture();
        await sessions.next("tab");
        fill(sessions);
        api.chessriddleTrainingSubmit.mockResolvedValueOnce({
            ...verdict,
            isCorrect: false,
            feedback: { code: "incorrect" },
            incorrectMove: "b8c6",
            correctMove: "e7e4",
            incorrectMovePath,
        });
        await sessions.submit("tab");
        expect(sessions.get("tab")?.phase).toBe("verdict");
        expect(summary.get().attempts).toBe(1);
        expect(sessions.actions("tab")).toEqual(["next"]);
        expect(
            sessions.get("tab")!.treeStore!.getState().root.children[0].children[0].children[0]
                .nags,
        ).toEqual([]);
        // An unknown path marks nothing; an illegal correction adds no move and no mark.
        expect(Object.fromEntries(sessions.get("tab")!.solutionMarks!)).toEqual(
            incorrectMovePath[0] === 9
                ? {}
                : { "0": "correct", "0,0": "correct", "0,0,0": "incorrect" },
        );
        expect(
            sessions.get("tab")!.treeStore!.getState().root.children[0].children[0].children,
        ).toHaveLength(1);
        await sessions.next("tab");
        expect(sessions.get("tab")!.solutionMarks).toBeNull();
    },
);

test("promoting swaps siblings, deletion removes subtrees and owners dispose on every replacement", async () => {
    const { sessions } = fixture();
    await sessions.next("tab");
    fill(sessions);
    const store = sessions.get("tab")!.treeStore!;
    for (const token of ["f1c4", "d2d4"]) {
        store.getState().goToMove([0]);
        sessions.append("tab", token);
    }
    sessions.promote("tab", [0, 2]);
    expect(store.getState().root.children[0].children.map((child) => child.san)).toEqual([
        "d4",
        "Bc4",
        "Nf3",
    ]);
    expect(store.getState().position).toEqual([0, 0]);
    sessions.undo("tab", [0, 2]);
    expect(store.getState().root.children[0].children).toHaveLength(2);
    sessions.undo("tab", [0]);
    expect(store.getState().root.children).toHaveLength(0);
    const listener = vi.fn();
    const unsubscribe = sessions.subscribe("tab", listener);
    await sessions.next("tab");
    listener.mockClear();
    store.getState().setComment("stale");
    expect(listener).not.toHaveBeenCalled();
    const replacement = sessions.get("tab")!.treeStore!;
    replacement.getState().setComment("active");
    expect(listener).toHaveBeenCalledOnce();
    listener.mockClear();
    sessions.remove("tab");
    replacement.getState().setComment("after remove");
    expect(listener).not.toHaveBeenCalled();
    expect(sessions.get("tab")).toBeUndefined();
    unsubscribe();
});

test("Start shows the position before the entrance move and any move away leaves it", async () => {
    const { sessions } = fixture();
    await sessions.next("tab");
    expect(sessions.get("tab")?.atStart).toBe(false);
    sessions.append("tab", "e7e5");
    sessions.append("tab", "g1f3");
    sessions.step("tab", "first");
    expect(sessions.get("tab")?.atStart).toBe(true);
    expect(sessions.get("tab")?.treeStore?.getState().position).toEqual([]);
    // Neither stepping back nor playing changes anything at the start position.
    sessions.step("tab", "previous");
    sessions.append("tab", "d7d5");
    sessions.append("tab", "e7e5");
    expect(sessions.get("tab")?.atStart).toBe(true);
    expect(sessions.get("tab")?.inputNotice).toBeNull();
    expect(sessions.get("tab")?.treeStore?.getState().position).toEqual([]);
    expect(sessions.get("tab")?.treeStore?.getState().root.children).toHaveLength(1);
    sessions.step("tab", "next");
    expect(sessions.get("tab")?.atStart).toBe(false);
    expect(sessions.get("tab")?.treeStore?.getState().position).toEqual([]);
    // "previous" at the decision position returns to the start position; "last" leaves it for the
    // end of the line.
    sessions.step("tab", "previous");
    expect(sessions.get("tab")?.atStart).toBe(true);
    sessions.step("tab", "last");
    expect(sessions.get("tab")?.atStart).toBe(false);
    expect(sessions.get("tab")?.treeStore?.getState().position).toEqual([0, 0]);
    // A click on a move in the notation moves the tree and so leaves the start position.
    sessions.step("tab", "first");
    sessions.get("tab")?.treeStore?.getState().goToMove([0]);
    expect(sessions.get("tab")?.atStart).toBe(false);
    // The entrance move returns to the decision position from anywhere.
    sessions.toDecision("tab");
    expect(sessions.get("tab")?.treeStore?.getState().position).toEqual([]);
    sessions.step("tab", "first");
    sessions.toDecision("tab");
    expect(sessions.get("tab")?.atStart).toBe(false);
    // A submission leaves the start position, and so does the next puzzle's entrance move.
    sessions.step("tab", "first");
    await sessions.submit("tab", true);
    expect(sessions.get("tab")?.atStart).toBe(false);
    sessions.step("tab", "first");
    await sessions.next("tab");
    expect(sessions.get("tab")?.atStart).toBe(false);
});

/** An account that hides the opponent's move into the puzzle. */
const hiddenEntrance = () => ({
    chessriddleTrainingSettings: vi
        .fn()
        .mockResolvedValue({ ...defaultTrainingSettings, showEntranceMove: false }),
    chessriddleSaveTrainingSettings: vi.fn(),
    chessriddleTrainingMotifs: vi.fn().mockResolvedValue([]),
});

test("a puzzle loads at the start position and its entrance move is played once, with its sound", async () => {
    const { sessions, load } = fixture();
    const start = () => {
        const { atStart, entrancePending } = sessions.get("tab")!;
        return { atStart, entrancePending };
    };
    vi.mocked(playSound).mockClear();
    await load("tab");
    expect(start()).toEqual({ atStart: true, entrancePending: true });
    // No move is taken before the entrance move.
    sessions.append("tab", "e7e5");
    expect(sessions.get("tab")?.treeStore?.getState().root.children).toHaveLength(0);
    expect(playSound).not.toHaveBeenCalled();
    sessions.playEntrance("tab");
    expect(start()).toEqual({ atStart: false, entrancePending: false });
    expect(playSound).toHaveBeenCalledExactlyOnceWith(false, false);
    // Going back to the start position is the solver's own step: nothing is due there.
    sessions.step("tab", "first");
    expect(start()).toEqual({ atStart: true, entrancePending: false });
    sessions.playEntrance("tab");
    expect(start()).toEqual({ atStart: true, entrancePending: false });
    sessions.step("tab", "next");
    expect(start()).toEqual({ atStart: false, entrancePending: false });
    expect(playSound).toHaveBeenCalledOnce();
});

test("the entrance move sounds as the capture with check it is", async () => {
    const { sessions, api, load } = fixture();
    api.chessriddleTrainingNext.mockResolvedValue({
        ...puzzle,
        preEntranceFen: "4k3/4p3/8/8/8/8/4R3/4K3 w - - 0 1",
        entranceMove: "e2e7",
        decisionFen: "4k3/4R3/8/8/8/8/8/4K3 b - - 0 1",
    });
    await load("tab");
    vi.mocked(playSound).mockClear();
    sessions.playEntrance("tab");
    expect(playSound).toHaveBeenCalledExactlyOnceWith(true, true);
});

test.each(["next", "last", "entrance"] as const)(
    "%s plays a due entrance move at once",
    async (action) => {
        const { sessions, load } = fixture();
        await load("tab");
        vi.mocked(playSound).mockClear();
        if (action === "entrance") sessions.toDecision("tab");
        else sessions.step("tab", action);
        expect(sessions.get("tab")).toMatchObject({ atStart: false, entrancePending: false });
        expect(playSound).toHaveBeenCalledOnce();
    },
);

test("Show solution and another puzzle drop a due entrance move silently", async () => {
    const { sessions, api, load } = fixture();
    await load("tab");
    vi.mocked(playSound).mockClear();
    await sessions.submit("tab", true);
    expect(sessions.get("tab")).toMatchObject({ atStart: false, entrancePending: false });
    await load("tab");
    const pending = deferred<TrainingPuzzle | null>();
    api.chessriddleTrainingNext.mockReturnValueOnce(pending.promise);
    const loading = load("tab");
    expect(sessions.get("tab")).toMatchObject({ atStart: false, entrancePending: false });
    sessions.playEntrance("tab");
    pending.resolve(null);
    await loading;
    expect(sessions.get("tab")).toMatchObject({
        phase: "empty",
        atStart: false,
        entrancePending: false,
    });
    expect(playSound).not.toHaveBeenCalled();
});

test("an account that hides the entrance move starts at the decision position, with no step before it until the verdict", async () => {
    const { sessions, load } = fixture(hiddenEntrance());
    vi.mocked(playSound).mockClear();
    await load("tab");
    expect(sessions.get("tab")).toMatchObject({ atStart: false, entrancePending: false });
    sessions.append("tab", "e7e5");
    sessions.step("tab", "first");
    expect(sessions.get("tab")?.treeStore?.getState().position).toEqual([]);
    sessions.step("tab", "previous");
    expect(sessions.get("tab")?.atStart).toBe(false);
    await sessions.submit("tab", true);
    sessions.step("tab", "first");
    expect(sessions.get("tab")?.atStart).toBe(true);
    expect(playSound).not.toHaveBeenCalled();
});

test("a hint asks for the current position's line and marks the attempt as hinted", async () => {
    const { sessions, api } = fixture();
    await sessions.next("tab");
    sessions.append("tab", "e7e5");
    sessions.append("tab", "g1f3");
    sessions.step("tab", "previous");
    await sessions.hint("tab");
    expect(api.chessriddleTrainingHint).toHaveBeenCalledExactlyOnceWith({
        puzzleId: 1,
        decisionFen: puzzle.decisionFen,
        moves: ["e7e5"],
    });
    const fen = sessions.get("tab")?.treeStore?.getState().currentNode().fen;
    expect(sessions.get("tab")).toMatchObject({
        hint: { fen, square: "g1" },
        hintPending: false,
        hintError: null,
        hintUsed: true,
    });
    // No hint for a position keeps the attempt unhinted; it still belongs to its position.
    api.chessriddleTrainingHint.mockResolvedValueOnce(null);
    await sessions.next("tab");
    expect(sessions.get("tab")).toMatchObject({ hint: null, hintUsed: false });
    await sessions.hint("tab");
    expect(sessions.get("tab")).toMatchObject({
        hint: { fen: puzzle.decisionFen, square: null },
        hintUsed: false,
    });
    // Not from the start position.
    api.chessriddleTrainingHint.mockClear();
    sessions.step("tab", "first");
    await sessions.hint("tab");
    expect(api.chessriddleTrainingHint).not.toHaveBeenCalled();
});

test.each(["submit", "next", "remove"] as const)(
    "a hint answer arriving after %s is dropped",
    async (action) => {
        const { sessions, api } = fixture();
        await sessions.next("tab");
        const pending = deferred<string | null>();
        api.chessriddleTrainingHint.mockReturnValueOnce(pending.promise);
        const hint = sessions.hint("tab");
        expect(sessions.get("tab")?.hintPending).toBe(true);
        // A second request while one is pending is not sent.
        await sessions.hint("tab");
        expect(api.chessriddleTrainingHint).toHaveBeenCalledTimes(1);
        if (action === "submit") await sessions.submit("tab", true);
        else if (action === "next") await sessions.next("tab");
        else sessions.remove("tab");
        pending.resolve("e7");
        await hint;
        const state = sessions.get("tab");
        expect(
            state && { hint: state.hint, hintPending: state.hintPending, hintUsed: state.hintUsed },
        ).toEqual(
            action === "remove" ? undefined : { hint: null, hintPending: false, hintUsed: false },
        );
    },
);

test.each([
    ["rateLimited", false],
    ["notConnected", true],
] as const)("a failed hint shows %s without ending the puzzle", async (error, resets) => {
    const { sessions, api, settings, summary } = fixture();
    await sessions.next("tab");
    const settingsReset = vi.spyOn(settings, "reset");
    const summaryReset = vi.spyOn(summary, "reset");
    api.chessriddleTrainingHint.mockRejectedValueOnce(error);
    await sessions.hint("tab");
    expect(sessions.get("tab")).toMatchObject({
        phase: "solving",
        hint: null,
        hintPending: false,
        hintError: error,
        hintUsed: false,
    });
    expect(settingsReset).toHaveBeenCalledTimes(resets ? 1 : 0);
    expect(summaryReset).toHaveBeenCalledTimes(resets ? 1 : 0);
    await sessions.hint("tab");
    expect(sessions.get("tab")).toMatchObject({ hintError: null, hint: { square: "g1" } });
});

test("each tactic starts with the saved rated choice; mistake retries are never rated", async () => {
    const { sessions, settings, api } = fixture({
        chessriddleTrainingSettings: vi
            .fn()
            .mockResolvedValue({ ...defaultTrainingSettings, ratedDefault: false }),
        chessriddleSaveTrainingSettings: vi
            .fn()
            .mockImplementation(async ({ settings }: TrainingSettingsChange) => settings),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue([]),
    });
    await sessions.next("tab");
    expect(sessions.get("tab")?.rated).toBe(false);
    expect(sessions.canChangeRated("tab")).toBe(true);
    sessions.setRated("tab", true);
    expect(sessions.get("tab")?.rated).toBe(true);
    expect(settings.get().values.ratedDefault).toBe(true);
    await vi.waitFor(() => expect(settings.get().saving).toBe(false));
    fill(sessions);
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenLastCalledWith(
        expect.objectContaining({ rated: true }),
    );
    await sessions.next("tab");
    expect(sessions.get("tab")?.rated).toBe(true);
    await sessions.next("tab", "mistakes");
    expect(sessions.get("tab")?.rated).toBe(false);
    expect(sessions.canChangeRated("tab")).toBe(false);
    sessions.setRated("tab", true);
    expect(sessions.get("tab")?.rated).toBe(false);
});

test("the rated choice locks after the first move and after a hint", async () => {
    const { sessions, settings } = fixture();
    await sessions.next("tab");
    expect(sessions.get("tab")?.rated).toBe(true);
    sessions.append("tab", "e7e5");
    expect(sessions.canChangeRated("tab")).toBe(false);
    sessions.setRated("tab", false);
    expect(sessions.get("tab")?.rated).toBe(true);
    expect(settings.get().values.ratedDefault).toBe(true);
    sessions.undo("tab");
    expect(sessions.canChangeRated("tab")).toBe(true);
    await sessions.hint("tab");
    expect(sessions.get("tab")?.hintUsed).toBe(true);
    expect(sessions.canChangeRated("tab")).toBe(false);
    // Only a visualization puzzle's choice changes by itself; here the server decides.
    expect(sessions.get("tab")).toMatchObject({ rated: true, unratedOnly: false });
    await sessions.submit("tab", true);
    expect(sessions.canChangeRated("tab")).toBe(false);
});

test("after the verdict board moves join the tree as variations, never at Start", async () => {
    const { sessions } = fixture();
    await sessions.next("tab");
    sessions.explore("tab", "d7d5");
    expect(sessions.get("tab")?.treeStore?.getState().root.children).toHaveLength(0);
    fill(sessions);
    await sessions.submit("tab");
    expect(sessions.get("tab")?.phase).toBe("verdict");
    const tree = () => sessions.get("tab")!.treeStore!.getState();
    tree().goToStart();
    sessions.explore("tab", "d7d5");
    expect(tree().root.children.map((child) => child.san)).toEqual(["e5", "d5"]);
    expect(tree().position).toEqual([1]);
    sessions.step("tab", "first");
    sessions.explore("tab", "c7c5");
    expect(tree().root.children).toHaveLength(2);
    sessions.explore("tab", "not a move");
    expect(tree().root.children).toHaveLength(2);
});

test("the engine's automatic start is latched per tab and survives the next puzzle", async () => {
    const { sessions } = fixture();
    await sessions.next("tab");
    expect(sessions.get("tab")?.engineAutoStarted).toBe(false);
    sessions.markEngineAutoStarted("tab");
    expect(sessions.get("tab")?.engineAutoStarted).toBe(true);
    await sessions.next("tab");
    expect(sessions.get("tab")?.engineAutoStarted).toBe(true);
    await sessions.next("tab", "mistakes");
    expect(sessions.get("tab")?.engineAutoStarted).toBe(true);
});

test("an unrated tactic is submitted unrated", async () => {
    const { sessions, api } = fixture();
    await sessions.next("tab");
    sessions.setRated("tab", false);
    fill(sessions);
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenLastCalledWith(
        expect.objectContaining({ rated: false }),
    );
});

const positionalPuzzle: TrainingPuzzle = {
    ...puzzle,
    id: 7,
    puzzleRating: 1610,
    solutionPlyCount: 1,
    kind: "positional",
};
const maskedPuzzle: TrainingPuzzle = {
    ...positionalPuzzle,
    puzzleRating: null,
    solutionPlyCount: 0,
    kind: null,
};
const classification = (
    classifiedAs: "tactic" | "positional",
    resolvedType: "tactic" | "positional" = "positional",
): TrainingClassification => ({
    classifiedAs,
    resolvedType,
    correct: classifiedAs === resolvedType,
    puzzle: { ...positionalPuzzle, kind: resolvedType },
});

test("each mode fetches with its own filters and mistakes never send a remembered mode", async () => {
    const { sessions, settings, api } = fixture({
        chessriddleTrainingSettings: vi.fn().mockResolvedValue({
            ...defaultTrainingSettings,
            difficulty: 250,
            motif: "fork",
            positionalPercentage: 30,
        }),
        chessriddleSaveTrainingSettings: vi.fn(),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue(["fork"]),
    });
    await settings.load();
    await sessions.next("tab", "tactics", "tactic");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
        nextRequest("tactics", "tactic", [], 250, "fork", null),
    );
    api.chessriddleTrainingNext.mockResolvedValueOnce(positionalPuzzle);
    await sessions.next("tab", "tactics", "positional");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
        nextRequest("tactics", "positional", [], 250, null, null),
    );
    api.chessriddleTrainingNext.mockResolvedValueOnce(maskedPuzzle);
    await sessions.next("tab", "tactics", "mixed");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
        nextRequest("tactics", "mixed", [], 250, null, 30),
    );
    expect(sessions.get("tab")).toMatchObject({ mode: "mixed", puzzle: maskedPuzzle });
    const mistakes = nextRequest("mistakes", "tactic", [], null, null, null);
    await sessions.next("tab", "mistakes");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(mistakes);
    // "Next" and a retry keep the source and still send no mode for mistakes.
    await sessions.next("tab");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(mistakes);
    api.chessriddleTrainingNext.mockRejectedValueOnce("network");
    await sessions.next("tab");
    await sessions.retry("tab");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(mistakes);
    // Back to the ChessRiddle source, the tab's mode returns.
    api.chessriddleTrainingNext.mockResolvedValueOnce(maskedPuzzle);
    await sessions.next("tab", "tactics");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
        nextRequest("tactics", "mixed", [], 250, null, 30),
    );
});

test("a positional puzzle takes exactly one move, whatever the move counter shows", async () => {
    const { sessions, api } = fixture();
    api.chessriddleTrainingNext.mockResolvedValueOnce(positionalPuzzle);
    await sessions.next("tab", "tactics", "positional");
    const tree = () => sessions.get("tab")!.treeStore!.getState();
    expect(sessions.canSubmit("tab")).toBe(false);
    sessions.append("tab", "e7e5");
    expect(sessions.canSubmit("tab")).toBe(true);
    sessions.append("tab", "g1f3");
    expect(tree().position).toEqual([0]);
    expect(sessions.get("tab")?.inputNotice).toBe("oneDecision");
    tree().goToStart();
    sessions.append("tab", "d7d5");
    expect(tree().root.children).toHaveLength(1);
    expect(sessions.get("tab")?.inputNotice).toBe("oneDecision");
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenLastCalledWith(
        expect.objectContaining({
            kind: "positional",
            classifiedAs: null,
            tree: { move: "e7e5", children: [] },
        }),
    );
});

test("an unclassified mixed puzzle refuses moves, hint, submit, Show solution and the rated change", async () => {
    const { sessions, api } = fixture();
    api.chessriddleTrainingNext.mockResolvedValueOnce(maskedPuzzle);
    await sessions.next("tab", "tactics", "mixed");
    sessions.append("tab", "e7e5");
    expect(sessions.get("tab")!.treeStore!.getState().root.children).toHaveLength(0);
    expect(sessions.get("tab")?.inputNotice).toBe("classifyFirst");
    expect(sessions.canSubmit("tab")).toBe(false);
    expect(sessions.canChangeRated("tab")).toBe(false);
    await sessions.hint("tab");
    await sessions.submit("tab");
    await sessions.submit("tab", true);
    expect(api.chessriddleTrainingHint).not.toHaveBeenCalled();
    expect(api.chessriddleTrainingSubmit).not.toHaveBeenCalled();
    expect(sessions.get("tab")?.phase).toBe("solving");
});

test("a classification unmasks the puzzle in place and the submit carries the guess", async () => {
    const { sessions, api, summary } = fixture();
    api.chessriddleTrainingNext.mockResolvedValueOnce(maskedPuzzle);
    await sessions.next("tab", "tactics", "mixed");
    const treeStore = sessions.get("tab")!.treeStore;
    api.chessriddleTrainingClassify.mockResolvedValueOnce(classification("positional"));
    await sessions.classify("tab", "positional");
    expect(api.chessriddleTrainingClassify).toHaveBeenCalledExactlyOnceWith({
        puzzleId: 7,
        decisionFen: maskedPuzzle.decisionFen,
        guess: "positional",
    });
    expect(sessions.get("tab")).toMatchObject({
        puzzle: { kind: "positional", puzzleRating: 1610, solutionPlyCount: 1 },
        classification: { classifiedAs: "positional", resolvedType: "positional", correct: true },
        classifyPending: false,
        treeStore,
    });
    // Classified once, it is not asked again.
    await sessions.classify("tab", "tactic");
    expect(api.chessriddleTrainingClassify).toHaveBeenCalledOnce();
    sessions.append("tab", "e7e5");
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: "positional", classifiedAs: "positional" }),
    );
    expect(summary.get().ratings.positional.ratedAttempts).toBe(1);
    expect(summary.get().ratings.tactic.ratedAttempts).toBe(0);
});

test("the server's earlier guess is the result, even when it differs from the click", async () => {
    const { sessions, api } = fixture();
    api.chessriddleTrainingNext.mockResolvedValueOnce(maskedPuzzle);
    await sessions.next("tab", "tactics", "mixed");
    api.chessriddleTrainingClassify.mockResolvedValueOnce(classification("tactic"));
    await sessions.classify("tab", "positional");
    expect(sessions.get("tab")?.classification).toEqual({
        classifiedAs: "tactic",
        resolvedType: "positional",
        correct: false,
    });
    // The submit carries the committed guess, not the click.
    sessions.append("tab", "e7e5");
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenLastCalledWith(
        expect.objectContaining({ kind: "positional", classifiedAs: "tactic" }),
    );
});

test.each([
    ["updateRequired", false],
    ["notConnected", true],
] as const)(
    "a failed classification shows %s and keeps the puzzle masked",
    async (error, resets) => {
        const { sessions, api, settings } = fixture();
        api.chessriddleTrainingNext.mockResolvedValueOnce(maskedPuzzle);
        await sessions.next("tab", "tactics", "mixed");
        const settingsReset = vi.spyOn(settings, "reset");
        api.chessriddleTrainingClassify.mockRejectedValueOnce(error);
        await sessions.classify("tab", "tactic");
        expect(sessions.get("tab")).toMatchObject({
            phase: "solving",
            puzzle: maskedPuzzle,
            classification: null,
            classifyPending: false,
            classifyError: error,
        });
        expect(settingsReset).toHaveBeenCalledTimes(resets ? 1 : 0);
        api.chessriddleTrainingClassify.mockResolvedValueOnce(classification("tactic", "tactic"));
        await sessions.classify("tab", "tactic");
        expect(sessions.get("tab")).toMatchObject({
            classifyError: null,
            puzzle: { kind: "tactic" },
        });
    },
);

// An unclassified puzzle cannot be submitted, so only a new puzzle or a closed tab can overtake
// a pending classification.
test.each(["next", "remove"] as const)(
    "a classification arriving after %s is dropped",
    async (action) => {
        const { sessions, api } = fixture();
        api.chessriddleTrainingNext.mockResolvedValueOnce(maskedPuzzle);
        await sessions.next("tab", "tactics", "mixed");
        const pending = deferred<TrainingClassification>();
        api.chessriddleTrainingClassify.mockReturnValueOnce(pending.promise);
        const classifying = sessions.classify("tab", "positional");
        expect(sessions.get("tab")?.classifyPending).toBe(true);
        // A second guess while one is pending is not sent.
        await sessions.classify("tab", "tactic");
        expect(api.chessriddleTrainingClassify).toHaveBeenCalledTimes(1);
        if (action === "next") await sessions.next("tab");
        else sessions.remove("tab");
        pending.resolve(classification("positional"));
        await classifying;
        const state = sessions.get("tab");
        expect(
            state && {
                classification: state.classification,
                classifyPending: state.classifyPending,
                id: state.puzzle?.id,
            },
        ).toEqual(
            action === "remove"
                ? undefined
                : { classification: null, classifyPending: false, id: puzzle.id },
        );
    },
);

test.each([
    { showMoves: false, sounds: [] },
    {
        showMoves: true,
        // e5, Nf3 entered; back and forward again; e5 entered again where it already is.
        sounds: [
            [false, false],
            [false, false],
            [false, false],
            [false, false],
        ],
    },
])(
    "entered moves sound only while the board shows them, showMoves=$showMoves",
    async ({ showMoves, sounds }) => {
        const { sessions } = fixture({
            chessriddleTrainingSettings: vi
                .fn()
                .mockResolvedValue({ ...defaultTrainingSettings, showMoves }),
            chessriddleSaveTrainingSettings: vi.fn(),
            chessriddleTrainingMotifs: vi.fn().mockResolvedValue([]),
        });
        await sessions.next("tab");
        vi.mocked(playSound).mockClear();
        const tree = () => sessions.get("tab")!.treeStore!.getState();
        sessions.append("tab", "e7e5");
        sessions.append("tab", "g1f3");
        sessions.step("tab", "previous");
        sessions.step("tab", "next");
        sessions.step("tab", "first");
        sessions.step("tab", "next");
        // Back to the decision position, then the existing first move is entered again.
        tree().goToMove([]);
        sessions.append("tab", "e7e5");
        expect(tree().position).toEqual([0]);
        expect(vi.mocked(playSound).mock.calls).toEqual(sounds);
        vi.mocked(playSound).mockClear();
        // Clicking a move in the Variation Tree.
        tree().goToMoveWithSound([0, 0]);
        expect(vi.mocked(playSound)).toHaveBeenCalledTimes(showMoves ? 1 : 0);
    },
);

test("after the verdict the board shows the moves and they sound, with Show moves off", async () => {
    const { sessions } = fixture();
    await sessions.next("tab");
    fill(sessions);
    await sessions.submit("tab");
    expect(sessions.get("tab")?.phase).toBe("verdict");
    vi.mocked(playSound).mockClear();
    const tree = () => sessions.get("tab")!.treeStore!.getState();
    tree().goToStart();
    sessions.explore("tab", "d7d5");
    tree().goToStart();
    tree().goToNext();
    expect(vi.mocked(playSound).mock.calls).toEqual([
        [false, false],
        [false, false],
    ]);
});

test("a Show moves change takes effect on the open puzzle, and submitting stays silent", async () => {
    const pending = deferred<TrainingVerdict>();
    const { sessions, settings, api } = fixture();
    await sessions.next("tab");
    const tree = () => sessions.get("tab")!.treeStore!.getState();
    vi.mocked(playSound).mockClear();
    sessions.append("tab", "e7e5");
    expect(playSound).not.toHaveBeenCalled();
    settings.change({ showMoves: true });
    sessions.append("tab", "g1f3");
    expect(playSound).toHaveBeenCalledTimes(1);
    settings.change({ showMoves: false });
    sessions.append("tab", "b8c6");
    expect(playSound).toHaveBeenCalledTimes(1);
    api.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
    const submitted = sessions.submit("tab");
    expect(sessions.get("tab")?.phase).toBe("submitting");
    tree().goToMove([0]);
    sessions.step("tab", "next");
    tree().goToMoveWithSound([0, 0, 0]);
    expect(playSound).toHaveBeenCalledTimes(1);
    pending.resolve(verdict);
    await submitted;
    expect(sessions.get("tab")?.phase).toBe("verdict");
});

// ---- f-20261212-03: ChessRiddle Training attempts kept for the Coach ----

/** A puzzle whose king may castle only after the solver's first move cleared f8. */
const castlePuzzle: TrainingPuzzle = {
    ...puzzle,
    id: 7,
    preEntranceFen: "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 1",
    entranceMove: "g1f3",
    decisionFen: "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 1",
};
/** A puzzle whose first move promotes. */
const promotionPuzzle: TrainingPuzzle = {
    ...puzzle,
    id: 8,
    preEntranceFen: "4k3/8/8/8/8/8/1p6/3K4 w - - 0 1",
    entranceMove: "d1e1",
    decisionFen: "4k3/8/8/8/8/8/1p6/4K3 b - - 1 1",
};

test("a right verdict keeps the attempt with its SAN line, hint and shown solution", async () => {
    const { api, sessions, recorder } = fixture();
    api.chessriddleTrainingNext.mockResolvedValueOnce(promotionPuzzle);
    await sessions.next("tab");
    sessions.append("tab", "b2b1q");
    await sessions.hint("tab");
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        // A fractional change is kept as the whole points it is shown as.
        ratingChange: 7.6,
        correctVariation: ["b2b1q", "e1d2", "b1b2"],
    });
    await sessions.submit("tab", true);
    expect(recorder.append).toHaveBeenCalledOnce();
    const [start, attempt] = recorder.append.mock.calls[0];
    expect(start).toEqual({
        id: expect.any(String),
        surface: "chessriddle",
        subject: "ChessRiddle Training, tactics, tactic mode",
    });
    expect(attempt).toEqual({
        exercise: "tactics#8",
        fen: promotionPuzzle.decisionFen,
        result: "right",
        expected: null,
        moves: ["b1=Q+"],
        retries: 0,
        hint: true,
        solutionShown: true,
        responseMs: 0,
        at: 1_765_620_000_000,
        puzzle: {
            kind: "tactic",
            classifiedAs: null,
            difficulty: 0,
            playerRatingBefore: 1508 - 7.6,
            tree: { move: "b2b1q", children: [] },
            preMoves: null,
            announced: null,
            revealed: false,
            opening: null,
            verdict: {
                ...verdict,
                ratingChange: 7.6,
                correctVariation: ["b2b1q", "e1d2", "b1b2"],
                explanation: null,
            },
        },
        verdict: {
            correct: true,
            ratingChange: 8,
            shownLine: ["b1=Q+", "Kd2", "Qb2+"],
            incorrectMove: null,
            correctMove: null,
        },
    });
    expect(sessions.get("tab")?.coachSession).toEqual({ id: start.id, attempts: 1 });
});

test("a wrong move at a later ply is named on the position it was played in", async () => {
    const { api, sessions, recorder } = fixture();
    api.chessriddleTrainingNext.mockResolvedValueOnce(castlePuzzle);
    await sessions.next("tab");
    for (const token of ["f8c5", "b1c3", "e8g8"]) sessions.append("tab", token);
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        isCorrect: false,
        rated: false,
        ratingChange: 0,
        // The server writes the castle as the king takes its rook.
        correctVariation: ["f8c5", "b1c3", "e8h8"],
        incorrectMove: "e8g8",
        correctMove: "d7d6",
        incorrectMovePath: [0, 0],
    });
    await sessions.submit("tab");
    const attempt = recorder.append.mock.calls[0][1];
    expect(attempt).toMatchObject({
        result: "wrong",
        moves: ["Bc5", "Nc3", "O-O"],
        hint: false,
        solutionShown: false,
        verdict: {
            correct: false,
            ratingChange: null,
            shownLine: ["Bc5", "Nc3", "O-O"],
            // Castling is legal only after Bc5; read on the decision position it would not convert.
            incorrectMove: "O-O",
            correctMove: "d6",
        },
    });
    // The verdict tree that the tab shows afterwards changes nothing that was kept.
    expect(sessions.get("tab")?.phase).toBe("verdict");
});

test("a token that does not convert leaves its field empty and the verdict is still shown", async () => {
    const { api, sessions, recorder } = fixture();
    await sessions.next("tab");
    fill(sessions);
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        isCorrect: false,
        correctVariation: ["e7e5", "zz99"],
        incorrectMove: "a1a8",
        correctMove: "e7e5",
        incorrectMovePath: [-1],
    });
    await sessions.submit("tab");
    expect(sessions.get("tab")).toMatchObject({ phase: "verdict", error: null });
    expect(recorder.append.mock.calls[0][1]).toMatchObject({
        moves: ["e5", "Nf3", "Nc6"],
        verdict: { shownLine: [], incorrectMove: null, correctMove: "e5" },
    });
});

test("a too short submission is kept as its own attempt; attempts of one run share its record", async () => {
    const { api, sessions, recorder } = fixture();
    await sessions.next("tab");
    sessions.append("tab", "e7e5");
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({ ...verdict, tooShort: true });
    await sessions.submit("tab");
    expect(recorder.append.mock.calls[0][1]).toMatchObject({
        result: "tooShort",
        verdict: null,
        puzzle: { tree: { move: "e7e5", children: [] }, verdict: { tooShort: true } },
    });
    expect(sessions.get("tab")?.coachAttempt).toBeNull();
    sessions.append("tab", "g1f3");
    sessions.append("tab", "b8c6");
    await sessions.submit("tab");
    await sessions.next("tab");
    fill(sessions);
    await sessions.submit("tab");
    expect(recorder.append.mock.calls.map(([, { result }]) => result)).toEqual([
        "tooShort",
        "right",
        "right",
    ]);
    expect(new Set(recorder.append.mock.calls.map(([start]) => start.id)).size).toBe(1);
    expect(sessions.get("tab")?.coachSession?.attempts).toBe(3);
    expect(recorder.end).not.toHaveBeenCalled();
});

test.each(["remove", "leave", "source", "mode"] as const)(
    "the run ends on %s and the next attempt opens another",
    async (how) => {
        const { sessions, recorder } = fixture();
        await sessions.next("tab");
        fill(sessions);
        await sessions.submit("tab");
        const first = recorder.append.mock.calls[0][0].id;
        if (how === "remove") {
            sessions.remove("tab");
            sessions.ensure("tab");
        } else if (how === "leave") sessions.leave("tab");
        if (how === "mode") await sessions.next("tab", "tactics", "mixed");
        else await sessions.next("tab", how === "source" ? "mistakes" : undefined);
        await vi.waitFor(() => expect(recorder.end).toHaveBeenCalledExactlyOnceWith(first));
        expect(sessions.get("tab")?.coachSession).toBeNull();
        fill(sessions);
        await sessions.submit("tab");
        expect(recorder.append.mock.calls[1][0].id).not.toBe(first);
        expect(recorder.append.mock.calls[1][0].subject).toBe(
            {
                remove: "ChessRiddle Training, tactics, tactic mode",
                leave: "ChessRiddle Training, tactics, tactic mode",
                source: "ChessRiddle Training, mistakes",
                mode: "ChessRiddle Training, tactics, mixed mode",
            }[how],
        );
    },
);

/** An exercise of a training session with its own filters. */
const runExercise = {
    source: "tactics",
    mode: "tactic",
    difficulty: -250,
    motif: "fork",
    maxSolution: 3,
    positionalPercentage: null,
    preMoves: null,
    pieces: null,
    openingMoves: null,
} as const;

test.each([false, true])(
    "an attempt of another day opens another run; one of a training session (%s) goes on",
    async (training) => {
        const { sessions, recorder, today } = fixture();
        const run = { key: "run 7", id: "run-7", subject: "Quickstart" };
        const attempt = async () => {
            if (training) await sessions.serve("tab", runExercise, run);
            else await sessions.next("tab");
            sessions.playEntrance("tab");
            fill(sessions);
            await sessions.submit("tab");
            return recorder.append.mock.calls.at(-1)![0].id;
        };
        const first = await attempt();
        today.now += 24 * 3_600_000;
        expect((await attempt()) === first).toBe(training);
        await Promise.resolve();
        expect(recorder.end.mock.calls).toEqual(training ? [] : [[first]]);
    },
);

test("a verdict that comes back after the tab closed is kept before the run's end", async () => {
    const { api, sessions, recorder } = fixture();
    await sessions.next("tab");
    fill(sessions);
    await sessions.submit("tab");
    await sessions.next("tab");
    fill(sessions);
    const pending = deferred<TrainingVerdict>();
    api.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
    const submitting = sessions.submit("tab");
    sessions.remove("tab");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(recorder.end).not.toHaveBeenCalled();
    pending.resolve(verdict);
    await submitting;
    await vi.waitFor(() => expect(recorder.end).toHaveBeenCalledOnce());
    const id = recorder.append.mock.calls[0][0].id;
    expect(recorder.append.mock.calls.map(([start]) => start.id)).toEqual([id, id]);
    expect(recorder.end).toHaveBeenCalledWith(id);
    expect(recorder.append.mock.invocationCallOrder[1]).toBeLessThan(
        recorder.end.mock.invocationCallOrder[0],
    );
});

test("a failed submission still lets the run end, and nothing is kept for it", async () => {
    const { api, sessions, recorder } = fixture();
    await sessions.next("tab");
    fill(sessions);
    await sessions.submit("tab");
    await sessions.next("tab");
    fill(sessions);
    const pending = deferred<TrainingVerdict>();
    api.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
    const submitting = sessions.submit("tab");
    sessions.remove("tab");
    pending.reject("network");
    await submitting;
    await vi.waitFor(() => expect(recorder.end).toHaveBeenCalledOnce());
    expect(recorder.append).toHaveBeenCalledOnce();
});

test("the shown line keeps its first 40 plies, converted before anything past them is read", async () => {
    const { api, sessions, recorder } = fixture();
    await sessions.next("tab");
    fill(sessions);
    // Forty legal plies of knight moves, then a token that is not a legal move there.
    const shuffle = Array.from({ length: 10 }, () => ["g8f6", "g1f3", "f6g8", "f3g1"]).flat();
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        correctVariation: [...shuffle, "a1a8"],
    });
    await sessions.submit("tab");
    const shown = recorder.append.mock.calls[0][1].verdict.shownLine;
    expect(shown).toHaveLength(40);
    expect(shown.slice(0, 4)).toEqual(["Nf6", "Nf3", "Ng8", "Ng1"]);
});

test("the moves kept are the line entered first, wherever the cursor stood at the submission", async () => {
    const { sessions, recorder } = fixture();
    await sessions.next("tab");
    fill(sessions);
    // A side line for the opponent's reply, and the cursor left on it, short of the end.
    sessions.step("tab", "previous");
    sessions.step("tab", "previous");
    sessions.append("tab", "d2d4");
    sessions.step("tab", "first");
    sessions.toDecision("tab");
    await sessions.submit("tab");
    expect(recorder.append.mock.calls[0][1].moves).toEqual(["e5", "Nf3", "Nc6"]);
});

test("the kept attempt is the submission's, even when the tab's tree changed while it was in flight", async () => {
    const { api, sessions, recorder } = fixture();
    await sessions.next("tab");
    fill(sessions);
    const pending = deferred<TrainingVerdict>();
    api.chessriddleTrainingSubmit.mockReturnValueOnce(pending.promise);
    const submitting = sessions.submit("tab");
    // The tree is replaced under the submission: the kept moves still come from the submission.
    // An empty tree: read live, the kept moves and the wrong move would be gone.
    sessions.get("tab")!.treeStore!.getState().setState(defaultTree(puzzle.decisionFen));
    pending.resolve({
        ...verdict,
        isCorrect: false,
        incorrectMove: "b8c6",
        correctMove: "d7d6",
        incorrectMovePath: [0, 0],
    });
    await submitting;
    expect(recorder.append.mock.calls[0][1]).toMatchObject({
        moves: ["e5", "Nf3", "Nc6"],
        verdict: { incorrectMove: "Nc6", correctMove: "d6" },
    });
});

test("the record holds every branch, the guess, the difficulty and a solution cut to its bound", async () => {
    const { api, sessions, recorder, settings } = fixture();
    await settings.load();
    settings.change({ difficulty: 250 });
    api.chessriddleTrainingNext.mockResolvedValueOnce({
        ...puzzle,
        kind: null,
        puzzleRating: null,
        solutionPlyCount: 0,
    });
    api.chessriddleTrainingClassify.mockResolvedValueOnce({
        classifiedAs: "positional",
        resolvedType: "tactic",
        correct: false,
        puzzle,
    });
    await sessions.next("tab", "tactics", "mixed");
    await sessions.classify("tab", "positional");
    for (const token of ["e7e5", "g1f3", "b8c6"]) sessions.append("tab", token);
    sessions.step("tab", "previous");
    sessions.step("tab", "previous");
    sessions.append("tab", "d2d4");
    sessions.append("tab", "e5d4");
    const shuffle = Array.from({ length: 12 }, () => ["g8f6", "g1f3", "f6g8", "f3g1"]).flat();
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        correctVariation: shuffle,
    });
    await sessions.submit("tab");
    const { puzzle: record } = recorder.append.mock.calls[0][1];
    expect(record).toMatchObject({
        kind: "tactic",
        classifiedAs: "positional",
        difficulty: 250,
        tree: {
            move: "e7e5",
            children: [
                { move: "g1f3", children: [{ move: "b8c6", children: [] }] },
                { move: "d2d4", children: [{ move: "e5d4", children: [] }] },
            ],
        },
    });
    expect(record.verdict.correctVariation).toHaveLength(40);
});

test.each([
    ["rated", { rated: true, ratingPending: false, playerRating: 1492, ratingChange: -8 }, 1500],
    ["pending", { rated: true, ratingPending: true, playerRating: null, ratingChange: 0 }, 1500],
    ["unrated", { rated: false, ratingPending: false, playerRating: null, ratingChange: 0 }, 1500],
])("the rating before a %s attempt is kept", async (_name, change, before) => {
    const { api, sessions, recorder } = fixture();
    await sessions.next("tab");
    fill(sessions);
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({ ...verdict, ...change });
    await sessions.submit("tab");
    expect(recorder.append.mock.calls[0][1].puzzle.playerRatingBefore).toBe(before);
});

test("an unknown rating is kept as unknown, and mistakes have no requested difficulty", async () => {
    const { api, sessions, recorder } = fixture();
    api.chessriddleTrainingNext.mockResolvedValueOnce({
        ...puzzle,
        source: "mistakes",
        kind: "positional",
        solutionPlyCount: 1,
    });
    await sessions.next("tab", "mistakes");
    sessions.append("tab", "e7e5");
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        rated: false,
        playerRating: null,
    });
    await sessions.submit("tab");
    expect(recorder.append.mock.calls[0][1].puzzle).toMatchObject({
        difficulty: null,
        playerRatingBefore: null,
    });
});

const wrongVerdict: TrainingVerdict = { ...verdict, isCorrect: false };

test("a stored attempt takes a note until the next puzzle, solved or not", async () => {
    const { api, sessions, recorder } = fixture();
    await sessions.next("tab");
    fill(sessions);
    api.chessriddleTrainingSubmit.mockResolvedValueOnce(wrongVerdict);
    await sessions.submit("tab");
    const session = recorder.append.mock.calls[0][0].id;
    await vi.waitFor(() =>
        expect(sessions.get("tab")?.coachAttempt).toEqual({
            session,
            number: 1,
            solved: false,
            note: null,
        }),
    );
    const attempt = sessions.get("tab")!.coachAttempt!;
    const note = { category: null, text: "I stopped too early" };
    sessions.noted("tab", { ...attempt, number: 2 }, note);
    expect(sessions.get("tab")?.coachAttempt?.note).toBeNull();
    sessions.noted("tab", attempt, note);
    expect(sessions.get("tab")?.coachAttempt?.note).toEqual(note);
    await sessions.next("tab");
    expect(sessions.get("tab")?.coachAttempt).toBeNull();
    fill(sessions);
    recorder.append.mockResolvedValueOnce(2);
    await sessions.submit("tab");
    await vi.waitFor(() =>
        expect(sessions.get("tab")?.coachAttempt).toEqual({
            session,
            number: 2,
            solved: true,
            note: null,
        }),
    );
});

test("a late or failed store of the attempt offers no note", async () => {
    const { api, sessions, recorder } = fixture();
    api.chessriddleTrainingSubmit.mockResolvedValue(wrongVerdict);
    const late = deferred<number | null>();
    recorder.append.mockReturnValueOnce(late.promise).mockResolvedValueOnce(null);
    await sessions.next("tab");
    fill(sessions);
    await sessions.submit("tab");
    await sessions.next("tab");
    late.resolve(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sessions.get("tab")?.coachAttempt).toBeNull();
    fill(sessions);
    await sessions.submit("tab");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sessions.get("tab")).toMatchObject({ phase: "verdict", coachAttempt: null });
});

// ---- Pre-moves, Pieceless and Opening blunder ----

/** A loaded visualization puzzle of `served`'s own mode, under `values` of the account. */
async function visualization(served: TrainingPuzzle, values: Partial<TrainingSettings> = {}) {
    const built = fixture({
        chessriddleTrainingSettings: vi
            .fn()
            .mockResolvedValue({ ...defaultTrainingSettings, ...values }),
        chessriddleSaveTrainingSettings: vi
            .fn()
            .mockImplementation(async ({ settings }: TrainingSettingsChange) => settings),
        chessriddleTrainingMotifs: vi.fn().mockResolvedValue([]),
    });
    built.api.chessriddleTrainingNext.mockResolvedValue(served);
    await built.sessions.next("tab", "tactics", served.kind ?? "mixed");
    const state = () => built.sessions.get("tab")!;
    return {
        ...built,
        state,
        tree: () => state().treeStore!.getState(),
        still: () => trainingStillBoard(state(), built.settings.get().values),
    };
}
const opening = trainingGameSteps(openingBlunderPuzzle.game!.moves);

test.each([true, false])(
    "the still board of a tactic marks the entrance move when the account shows it: %s",
    async (showEntranceMove) => {
        const { still } = await visualization(puzzle, { showEntranceMove });
        expect(still()).toEqual({
            fen: puzzle.decisionFen,
            lastMove: showEntranceMove ? ["e2", "e4"] : undefined,
        });
    },
);

test.each([preMovesPuzzle, piecelessPuzzle, openingBlunderPuzzle])(
    "a $kind puzzle opens ready to solve: no move slides onto its board",
    async (served) => {
        vi.mocked(playSound).mockClear();
        const { sessions, state } = await visualization(served, { showEntranceMove: true });
        expect(state()).toMatchObject({ atStart: false, entrancePending: false });
        sessions.playEntrance("tab");
        expect(playSound).not.toHaveBeenCalled();
    },
);

test("each visualization mode asks with its own setting only", async () => {
    const values = { pieces: 5, openingMoves: 7 };
    for (const [served, own] of [
        [preMovesPuzzle, {}],
        [piecelessPuzzle, { pieces: 5 }],
        [openingBlunderPuzzle, { openingMoves: 7 }],
    ] as const) {
        const { api } = await visualization(served, values);
        expect(api.chessriddleTrainingNext).toHaveBeenCalledExactlyOnceWith({
            ...nextRequest("tactics", served.kind!, [], 0, null, null),
            ...own,
        });
    }
});

test("a chosen opening filters the opening blunders, whichever tab asks, and no other mode", async () => {
    const { api, sessions, settings } = await visualization(openingBlunderPuzzle);
    const najdorf = { opening: "sicilian-defense", variation: "najdorf-variation" };
    settings.chooseOpening(najdorf);
    const asked = () => api.chessriddleTrainingNext.mock.lastCall![0];
    await sessions.next("tab");
    expect(asked()).toMatchObject({ mode: "openingBlunder", opening: najdorf });
    await sessions.next("tab", "tactics", "tactic");
    expect(asked()).toMatchObject({ mode: "tactic", opening: null });
    await sessions.next("tab", "mistakes");
    expect(asked()).toMatchObject({ source: "mistakes", opening: null });
});

test("a pre-moves board stays before the announced moves, whatever is shown or entered", async () => {
    vi.mocked(playSound).mockClear();
    const before = trainingGameSteps(preMovesPuzzle.game!.moves);
    const { sessions, settings, still, state, tree } = await visualization(preMovesPuzzle, {
        preMoves: 2,
    });
    expect(still()?.fen).toBe(before[3].fen);
    expect(still()!.lastMove).toEqual(["g1", "f3"]);
    // Another number of announced moves keeps the puzzle and the entered line.
    sessions.append("tab", "a7a6");
    settings.change({ preMoves: 10 });
    expect(still()).toEqual({ fen: INITIAL_FEN, lastMove: undefined });
    expect(tree().root.children.map((child) => child.san)).toEqual(["a6"]);
    settings.change({ showMoves: true });
    expect(still()?.fen).toBe(INITIAL_FEN);
    sessions.step("tab", "first");
    expect(state().atStart).toBe(true);
    expect(still()?.fen).toBe(INITIAL_FEN);
    expect(playSound).not.toHaveBeenCalled();
    await sessions.submit("tab");
    expect(still()).toBeNull();
});

test("a pieceless board is empty until the pieces are shown, and follows only Show moves", async () => {
    const { sessions, settings, still, state } = await visualization(piecelessPuzzle);
    expect(still()).toEqual({ fen: "8/8/8/8/8/8/8/8 b - - 1 40" });
    expect(state().rated).toBe(true);
    sessions.showPieces("tab", true);
    expect(still()).toEqual({ fen: piecelessPuzzle.decisionFen });
    expect(state()).toMatchObject({ rated: false, revealed: true, unratedOnly: true });
    // Hiding them again does not give the rating back.
    sessions.showPieces("tab", false);
    expect(still()?.fen).toBe("8/8/8/8/8/8/8/8 b - - 1 40");
    expect(sessions.canChangeRated("tab")).toBe(false);
    sessions.setRated("tab", true);
    expect(state().rated).toBe(false);
    sessions.showPieces("tab", true);
    settings.change({ showMoves: true });
    expect(still()).toBeNull();
});

test("an opening blunder starts with no choice, and Start takes no move", async () => {
    const { sessions, state, still, tree } = await visualization(openingBlunderPuzzle);
    expect(state().opening).toEqual({ selected: 0, origin: 0, limit: 10 });
    expect(still()).toEqual({ fen: INITIAL_FEN, lastMove: undefined });
    sessions.append("tab", "e2e4");
    expect(state().inputNotice).toBe("selectOpeningMove");
    expect(tree().root.children).toHaveLength(0);
    expect(sessions.canSubmit("tab")).toBe(false);
    sessions.browseOpening("tab", 4);
    expect(state().inputNotice).toBeNull();
    expect(tree().root.fen).toBe(openingBlunderPuzzle.decisionFen);
    expect(tree().headers.orientation).toBe("white");
    sessions.append("tab", "f3e5");
    expect(tree().root.children.map((child) => child.san)).toEqual(["Nxe5"]);
    // The board shows none of it.
    expect(still()?.fen).toBe(INITIAL_FEN);
    expect(sessions.canSubmit("tab")).toBe(true);
});

test("the opening's length is fixed when the puzzle loads and never cuts the blunder off", async () => {
    const { sessions, settings, state } = await visualization(openingBlunderPuzzle, {
        openingMoves: 4,
    });
    expect(state().opening?.limit).toBe(8);
    settings.change({ openingMoves: 5 });
    expect(state().opening?.limit).toBe(8);
    sessions.browseOpening("tab", 9);
    expect(state().opening?.selected).toBe(0);
    const late = { ...openingBlunderPuzzle.game!, ply: 4 };
    expect(openingLimit(late, 1)).toBe(4);
    expect(openingLimit(late, 20)).toBe(10);
});

test("next offers the line's moves only where it goes along the line", async () => {
    const { sessions, tree } = await visualization(openingBlunderPuzzle);
    const offered = () => sessions.nextMoves("tab").map((move) => move.san);
    sessions.step("tab", "last");
    for (let count = 0; count < 6; count++) sessions.step("tab", "previous");
    for (const reply of ["f6e5", "d8e7"]) {
        tree().goToStart();
        sessions.append("tab", "f3e5");
        sessions.append("tab", reply);
    }
    tree().goToPrevious();
    expect(offered()).toEqual(["fxe5", "Qe7"]);
    tree().goToStart();
    expect(offered()).toEqual(["Nxe5"]);
    // The opening's own moves follow from any other half-move.
    sessions.browseOpening("tab", 3);
    expect(offered()).toEqual([]);
    sessions.browseOpening("tab", 4);
    expect(offered()).toEqual(["Nxe5"]);
    expect(sessions.nextMoves("unknown")).toEqual([]);
});

test("the start position offers none of the moves that follow the puzzle position", async () => {
    const { sessions, state, tree } = await visualization(puzzle);
    sessions.append("tab", "e7e5");
    tree().goToStart();
    expect(sessions.nextMoves("tab").map((move) => move.san)).toEqual(["e5"]);
    sessions.step("tab", "first");
    expect(state().atStart).toBe(true);
    expect(sessions.nextMoves("tab")).toEqual([]);
});

test("the navigation walks the opening and, from the line's start on, the line", async () => {
    const { sessions, state, tree } = await visualization(openingBlunderPuzzle);
    sessions.step("tab", "previous");
    expect(state().opening?.selected).toBe(0);
    sessions.step("tab", "last");
    expect(state().opening?.selected).toBe(10);
    sessions.step("tab", "next");
    expect(state().opening?.selected).toBe(10);
    for (let count = 0; count < 6; count++) sessions.step("tab", "previous");
    expect(state().opening).toEqual({ selected: 4, origin: 4, limit: 10 });
    for (const token of ["f3e5", "f6e5", "d1h5"]) sessions.append("tab", token);
    sessions.step("tab", "first");
    expect(state().opening).toEqual({ selected: 0, origin: 4, limit: 10 });
    expect(tree().root.children).toHaveLength(1);
    for (let count = 0; count < 4; count++) sessions.step("tab", "next");
    expect(state().opening?.selected).toBe(4);
    expect(tree().position).toEqual([]);
    sessions.step("tab", "next");
    expect(tree().position).toEqual([0]);
    // A line's move picked in the notation brings the opening back to where the line starts.
    sessions.browseOpening("tab", 7);
    expect(tree().position).toEqual([]);
    tree().goToMove([0, 0]);
    expect(state().opening?.selected).toBe(4);
    sessions.browseOpening("tab", 7);
    sessions.step("tab", "last");
    expect(tree().position).toEqual([0, 0, 0]);
    expect(state().opening?.selected).toBe(4);
});

test("a move after another half-move replaces the line only once it is confirmed", async () => {
    const { sessions, state, tree } = await visualization(openingBlunderPuzzle);
    sessions.browseOpening("tab", 2);
    sessions.append("tab", "d2d4");
    sessions.browseOpening("tab", 4);
    expect(tree().root.fen).toBe(opening[2].fen);
    sessions.append("tab", "f3e5");
    expect(state().replacement).toBe("f3e5");
    sessions.settleReplacement("tab", false);
    expect(state().replacement).toBeNull();
    expect(tree().root.children.map((child) => child.san)).toEqual(["d4"]);
    sessions.append("tab", "f3e5");
    sessions.settleReplacement("tab", true);
    expect(tree().root.fen).toBe(openingBlunderPuzzle.decisionFen);
    expect(tree().root.children.map((child) => child.san)).toEqual(["Nxe5"]);
    expect(state().opening).toMatchObject({ selected: 4, origin: 4 });
});

test("taking the whole line back frees the choice at the browsed half-move", async () => {
    const { sessions, state, tree } = await visualization(openingBlunderPuzzle);
    sessions.browseOpening("tab", 2);
    sessions.append("tab", "d2d4");
    sessions.browseOpening("tab", 4);
    sessions.undo("tab", [0]);
    expect(state().opening).toMatchObject({ selected: 4, origin: 4 });
    expect(tree().root.fen).toBe(openingBlunderPuzzle.decisionFen);
    sessions.append("tab", "f3e5");
    expect(state().replacement).toBeNull();
    sessions.undo("tab");
    expect(state().opening).toMatchObject({ selected: 4, origin: 4 });
    expect(tree().root.children).toHaveLength(0);
});

test("Undo beside an opening blunder's line leaves the line alone", async () => {
    const { sessions, state, tree } = await visualization(openingBlunderPuzzle);
    sessions.browseOpening("tab", 4);
    for (const token of ["f3e5", "f6e5"]) sessions.append("tab", token);
    // The line's own start, a half-move before it, and Start.
    for (const ply of [4, 3, 0]) {
        sessions.browseOpening("tab", ply);
        sessions.undo("tab");
        expect(tree().root.children[0].children).toHaveLength(1);
        expect(state().opening).toMatchObject({ selected: ply, origin: 4 });
    }
});

/** The website's rule: the first submission fixes the choice, its own hint or reported help ends it. */
function websiteRating(api: ReturnType<typeof fixture>["api"]) {
    let pin: boolean | null = null;
    api.chessriddleTrainingHint.mockImplementation(async () => {
        if (pin !== null) pin = false;
        return "b2";
    });
    api.chessriddleTrainingSolvingAid.mockImplementation(async () => {
        if (pin !== null) pin = false;
        return null;
    });
    return (tooShort: boolean) =>
        api.chessriddleTrainingSubmit.mockImplementationOnce(async ({ rated }) => {
            const counted: boolean = pin ?? rated;
            if (tooShort) pin = counted;
            return {
                ...verdict,
                isCorrect: false,
                tooShort,
                rated: counted,
                playerRating: null,
                correctVariation: [],
            };
        });
}

/** A pieceless puzzle the website has fixed as rated with a first line that was only too short. */
async function fixedAsRated() {
    const training = await visualization(piecelessPuzzle);
    const answer = websiteRating(training.api);
    training.sessions.append("tab", "b2b1q");
    answer(true);
    await training.sessions.submit("tab");
    expect(training.state()).toMatchObject({ phase: "solving", rated: true, ratedPin: true });
    return { ...training, answer, report: training.api.chessriddleTrainingSolvingAid };
}

test("a too short line fixes the rated choice, also when it is taken back", async () => {
    const { sessions, api, state, answer, report } = await fixedAsRated();
    sessions.undo("tab");
    expect(sessions.canChangeRated("tab")).toBe(false);
    sessions.setRated("tab", false);
    expect(state().rated).toBe(true);
    sessions.append("tab", "b2b1r");
    answer(false);
    await sessions.submit("tab");
    expect(state()).toMatchObject({ phase: "verdict", rated: true, verdict: { rated: true } });
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
    expect(report).not.toHaveBeenCalled();
    await sessions.next("tab");
    expect(state()).toMatchObject({ rated: true, ratedPin: null });
    expect(sessions.canChangeRated("tab")).toBe(true);
});

test("help on a puzzle fixed as rated is reported once, and the next submission waits for it", async () => {
    const { sessions, api, settings, state, answer, report } = await fixedAsRated();
    const recorded = deferred<null>();
    const record = report.getMockImplementation()!;
    report.mockImplementation((puzzleId) => recorded.promise.then(() => record(puzzleId)));
    sessions.showPieces("tab", true);
    sessions.showPieces("tab", false);
    sessions.showPieces("tab", true);
    settings.change({ showMoves: true });
    // The website still rates it, and the label says so.
    expect(state()).toMatchObject({ rated: true, revealed: true, unratedOnly: false });
    sessions.undo("tab");
    sessions.append("tab", "b2b1r");
    answer(false);
    const submitted = sessions.submit("tab");
    await settings.settled();
    expect(state()).toMatchObject({ phase: "submitting", rated: true });
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(1);
    recorded.resolve(null);
    await submitted;
    expect(report.mock.calls).toEqual([[piecelessPuzzle.id]]);
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
    expect(state()).toMatchObject({
        phase: "verdict",
        rated: false,
        ratedPin: false,
        unratedOnly: true,
        verdict: { rated: false },
    });
});

test("the label turns to Unrated as soon as the website has recorded the help", async () => {
    const { sessions, state } = await fixedAsRated();
    sessions.showPieces("tab", true);
    await vi.waitFor(() =>
        expect(state()).toMatchObject({
            phase: "solving",
            rated: false,
            ratedPin: false,
            unratedOnly: true,
        }),
    );
});

test("a failed report holds the submission back until Retry, which sends both", async () => {
    const { sessions, api, state, answer, report } = await fixedAsRated();
    report.mockRejectedValueOnce("network").mockRejectedValueOnce("rateLimited");
    sessions.showPieces("tab", true);
    // Settled, so that the submission does not join it.
    await new Promise((resolve) => setTimeout(resolve));
    expect(report).toHaveBeenCalledTimes(1);
    expect(state()).toMatchObject({ phase: "solving", error: null, rated: true });
    // Only the submission repeats it, not more help.
    sessions.showPieces("tab", false);
    sessions.showPieces("tab", true);
    expect(report).toHaveBeenCalledTimes(1);
    sessions.undo("tab");
    sessions.append("tab", "b2b1r");
    // The background report failed silently; the submission repeats it and says why it stops.
    await sessions.submit("tab");
    expect(state()).toMatchObject({ phase: "error", error: "rateLimited", rated: true });
    expect(sessions.actions("tab")).toEqual(["retry"]);
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(1);
    const held = state().frozenSubmission;
    answer(false);
    await sessions.retry("tab");
    expect(report).toHaveBeenCalledTimes(3);
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
    expect(api.chessriddleTrainingSubmit.mock.lastCall![0]).toBe(held);
    expect(state()).toMatchObject({ phase: "verdict", rated: false, verdict: { rated: false } });
});

test("a website that takes no report leaves the puzzle rated and lets it go on", async () => {
    const { sessions, state, answer, report } = await fixedAsRated();
    report.mockRejectedValue("updateRequired");
    sessions.showPieces("tab", true);
    // Settled, so that the submission meets the refusal itself.
    await new Promise((resolve) => setTimeout(resolve));
    sessions.undo("tab");
    sessions.append("tab", "b2b1r");
    answer(false);
    await sessions.submit("tab");
    expect(report).toHaveBeenCalledTimes(1);
    expect(state()).toMatchObject({ phase: "verdict", rated: true, verdict: { rated: true } });
});

test("an answer waiting for the report is still sent when its tab is closed", async () => {
    const { sessions, api, answer, report } = await fixedAsRated();
    const recorded = deferred<null>();
    report.mockReturnValueOnce(recorded.promise);
    sessions.showPieces("tab", true);
    sessions.undo("tab");
    sessions.append("tab", "b2b1r");
    answer(false);
    const submitted = sessions.submit("tab");
    sessions.remove("tab");
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(1);
    recorded.resolve(null);
    await submitted;
    expect(api.chessriddleTrainingSubmit).toHaveBeenCalledTimes(2);
});

test("a report answered after the next puzzle has loaded changes nothing there", async () => {
    const { sessions, state, report } = await fixedAsRated();
    const recorded = deferred<null>();
    report.mockReturnValueOnce(recorded.promise);
    sessions.showPieces("tab", true);
    await sessions.next("tab");
    recorded.resolve(null);
    await recorded.promise;
    await Promise.resolve();
    expect(state()).toMatchObject({ rated: true, ratedPin: null, unratedOnly: false });
    // The next puzzle's own help is still noted.
    sessions.showPieces("tab", true);
    expect(state()).toMatchObject({ rated: false, unratedOnly: true });
});

test("Show moves switched on while the first line is judged is reported after it", async () => {
    const { sessions, api, settings, state } = await visualization(piecelessPuzzle);
    const judged = deferred<TrainingVerdict>();
    api.chessriddleTrainingSubmit.mockReturnValueOnce(judged.promise);
    sessions.append("tab", "b2b1q");
    const submitted = sessions.submit("tab");
    settings.change({ showMoves: true });
    judged.resolve({ ...verdict, isCorrect: false, tooShort: true, playerRating: null });
    await submitted;
    await vi.waitFor(() => expect(state()).toMatchObject({ rated: false, ratedPin: false }));
    expect(api.chessriddleTrainingSolvingAid).toHaveBeenCalledTimes(1);
});

test("a hint of the website still makes a fixed choice unrated", async () => {
    const { sessions, api, state } = await visualization(piecelessPuzzle);
    const answer = websiteRating(api);
    sessions.append("tab", "b2b1q");
    answer(true);
    await sessions.submit("tab");
    await sessions.hint("tab");
    expect(state()).toMatchObject({ rated: false, ratedPin: false });
});

test("pieces shown before the first submission are sent unrated, and that stays", async () => {
    const { sessions, api, state } = await visualization(piecelessPuzzle);
    const answer = websiteRating(api);
    sessions.showPieces("tab", true);
    sessions.append("tab", "b2b1q");
    answer(true);
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0]).toMatchObject({ rated: false });
    expect(state()).toMatchObject({ rated: false, ratedPin: false, unratedOnly: true });
    expect(api.chessriddleTrainingSolvingAid).not.toHaveBeenCalled();
});

test.each([true, false])(
    "a puzzle served with its choice fixed as %s keeps it over the account's settings",
    async (ratedPin) => {
        const { sessions, api, state } = await visualization(
            { ...openingBlunderPuzzle, ratedPin },
            { ratedDefault: !ratedPin },
        );
        expect(state()).toMatchObject({ rated: ratedPin, ratedPin, unratedOnly: false });
        expect(sessions.canChangeRated("tab")).toBe(false);
        expect(api.chessriddleTrainingSolvingAid).not.toHaveBeenCalled();
        // Studio's own hint for an opening blunder is known to the website only from the report.
        await sessions.hint("tab");
        await vi.waitFor(() => expect(state()).toMatchObject({ hintUsed: true, rated: false }));
        expect(api.chessriddleTrainingSolvingAid).toHaveBeenCalledTimes(ratedPin ? 1 : 0);
    },
);

test("Show moves already on is reported when a puzzle fixed as rated loads", async () => {
    const { api, state } = await visualization({ ...puzzle, ratedPin: true }, { showMoves: true });
    await vi.waitFor(() => expect(state()).toMatchObject({ rated: false, ratedPin: false }));
    expect(api.chessriddleTrainingSolvingAid.mock.calls).toEqual([[puzzle.id]]);
});

test("help shown before the website's fixed choice was known is reported once it is", async () => {
    // Fixed as rated on the website; Studio learns it only from the verdict.
    const short = await visualization(piecelessPuzzle);
    const recorded = deferred<null>();
    short.api.chessriddleTrainingSolvingAid.mockReturnValueOnce(recorded.promise);
    short.sessions.showPieces("tab", true);
    short.sessions.append("tab", "b2b1q");
    short.api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        isCorrect: false,
        tooShort: true,
        rated: true,
        playerRating: null,
    });
    await short.sessions.submit("tab");
    expect(short.state()).toMatchObject({ rated: true, ratedPin: true, unratedOnly: false });
    recorded.resolve(null);
    await vi.waitFor(() => expect(short.state()).toMatchObject({ rated: false, ratedPin: false }));
    // The same with the classification of a mixed puzzle.
    const mixed = await visualization(maskedPuzzle, { showMoves: true });
    expect(mixed.state()).toMatchObject({ rated: false, unratedOnly: true });
    mixed.api.chessriddleTrainingClassify.mockResolvedValueOnce({
        classifiedAs: "tactic",
        resolvedType: "tactic",
        correct: true,
        puzzle: { ...puzzle, id: maskedPuzzle.id, ratedPin: true },
    });
    await mixed.sessions.classify("tab", "tactic");
    await vi.waitFor(() => expect(mixed.state()).toMatchObject({ rated: false, ratedPin: false }));
    expect(mixed.api.chessriddleTrainingSolvingAid).toHaveBeenCalledTimes(1);
});

test("a fixed choice never makes a mistake retry rated", async () => {
    const { sessions, api, settings, state } = await visualization({
        ...puzzle,
        source: "mistakes",
        ratedPin: true,
    });
    api.chessriddleTrainingSolvingAid.mockClear();
    await sessions.next("tab", "mistakes");
    expect(state().rated).toBe(false);
    expect(sessions.canChangeRated("tab")).toBe(false);
    // It is never rated, so there is nothing to report either.
    settings.change({ showMoves: true });
    expect(api.chessriddleTrainingSolvingAid).not.toHaveBeenCalled();
});

test("a classified puzzle brings the choice the website has fixed", async () => {
    const { sessions, api, state } = await visualization(maskedPuzzle);
    api.chessriddleTrainingClassify.mockResolvedValueOnce({
        classifiedAs: "tactic",
        resolvedType: "tactic",
        correct: true,
        puzzle: { ...puzzle, id: maskedPuzzle.id, ratedPin: false },
    });
    await sessions.classify("tab", "tactic");
    expect(state()).toMatchObject({ rated: false, ratedPin: false });
});

test("showing the opening's positions follows the browsed half-move and costs the rating", async () => {
    const { sessions, settings, state, still } = await visualization(openingBlunderPuzzle);
    sessions.browseOpening("tab", 3);
    expect(state().rated).toBe(true);
    settings.change({ showOpeningMoves: true });
    expect(still()?.fen).toBe(opening[3].fen);
    expect(still()!.lastMove).toEqual(["g1", "f3"]);
    expect(state()).toMatchObject({ rated: false, revealed: true, unratedOnly: true });
    settings.change({ showOpeningMoves: false });
    expect(still()?.fen).toBe(INITIAL_FEN);
    expect(sessions.canChangeRated("tab")).toBe(false);
    // Left on, it counts from the next puzzle's first moment; the saved default stays rated.
    settings.change({ showOpeningMoves: true });
    await sessions.next("tab");
    expect(state()).toMatchObject({ rated: false, revealed: true, unratedOnly: true });
    expect(settings.get().values.ratedDefault).toBe(true);
});

test.each([
    ["tactic", puzzle],
    ["positional", positionalPuzzle],
    ["unclassified mixed", maskedPuzzle],
    ["pre-moves", preMovesPuzzle],
    ["pieceless", piecelessPuzzle],
    ["opening blunder", openingBlunderPuzzle],
] as const)("the account's Show moves makes a %s attempt unrated", async (_name, served) => {
    const { sessions, settings, state } = await visualization(served, { showMoves: true });
    expect(state()).toMatchObject({ rated: false, unratedOnly: true });
    // Only an opening blunder shows more with it than its own switch allows.
    expect(state().revealed).toBe(served.kind === "openingBlunder");
    // Switched off again it does not give the rating back, and the saved default stays.
    settings.change({ showMoves: false });
    expect(state().rated).toBe(false);
    expect(sessions.canChangeRated("tab")).toBe(false);
    expect(settings.get().values.ratedDefault).toBe(true);
    await settings.settled();
    await sessions.next("tab");
    expect(state()).toMatchObject({ rated: true, unratedOnly: false });
});

test("Show moves switched on while solving a tactic takes its rating away", async () => {
    const { sessions, api, settings, state } = await visualization(puzzle);
    sessions.append("tab", "e7e5");
    expect(state().rated).toBe(true);
    settings.change({ showMoves: true });
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0]).toMatchObject({ rated: false });
});

test("an opening blunder's hint asks no server and makes the attempt unrated", async () => {
    const { sessions, api, state } = await visualization(openingBlunderPuzzle);
    await sessions.hint("tab");
    expect(api.chessriddleTrainingHint).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ hintUsed: true, rated: false, unratedOnly: true });
});

test.each([preMovesPuzzle, piecelessPuzzle])(
    "a $kind hint makes the attempt unrated, an empty one does not",
    async (served) => {
        const { sessions, api, state } = await visualization(served);
        api.chessriddleTrainingHint.mockResolvedValueOnce(null);
        await sessions.hint("tab");
        expect(state()).toMatchObject({ rated: true, unratedOnly: false });
        await sessions.hint("tab");
        expect(state()).toMatchObject({ hintUsed: true, rated: false, unratedOnly: true });
        expect(sessions.canChangeRated("tab")).toBe(false);
        // A failed or given-up attempt is judged on its own position, not on the game before it.
        sessions.append("tab", served === preMovesPuzzle ? "a7a6" : "b2b1q");
        await sessions.submit("tab");
        expect(api.chessriddleTrainingSubmit.mock.calls[0][0]).toMatchObject({ rated: false });
        const tree = state().treeStore!.getState();
        expect(tree.root.fen).toBe(served.decisionFen);
        expect(tree.position).toEqual([]);
        expect(state().solutionMarks).toEqual(new Map([["0", "correct"]]));
    },
);

test("a mistake follows the rules of its own type, not of the remembered mode", async () => {
    const { sessions, api, state, still } = await visualization(preMovesPuzzle);
    api.chessriddleTrainingNext.mockResolvedValue({ ...openingBlunderPuzzle, source: "mistakes" });
    await sessions.next("tab", "mistakes");
    expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
        nextRequest("mistakes", "tactic", [], null, null, null),
    );
    expect(state().mode).toBe("preMoves");
    expect(state().opening?.selected).toBe(0);
    expect(still()?.fen).toBe(INITIAL_FEN);
});

const wrongPosition: TrainingVerdict = {
    ...verdict,
    isCorrect: false,
    ratingChange: -9,
    playerRating: 1191,
    feedback: {
        code: "wrongPosition",
        actual: 2,
        selected: 3,
        moveNumber: 3,
        black: false,
        san: "Nxe5",
    },
    correctVariation: ["f3e5", "f6e5", "d1h5"],
    correctMove: "f3e5",
};

test("the answer names the line's half-move, and the verdict shows the whole opening", async () => {
    const { sessions, api, recorder, state, tree, summary } =
        await visualization(openingBlunderPuzzle);
    sessions.browseOpening("tab", 6);
    sessions.append("tab", "d2d4");
    sessions.browseOpening("tab", 1);
    api.chessriddleTrainingSubmit.mockResolvedValueOnce(wrongPosition);
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0]).toMatchObject({
        decisionFen: opening[6].fen,
        tree: { move: "d2d4", children: [] },
        kind: "openingBlunder",
        rated: true,
        opening: { selectedPly: 6, solutionFen: openingBlunderPuzzle.decisionFen },
    });
    expect(state()).toMatchObject({ phase: "verdict", opening: null });
    expect(tree().root.fen).toBe(INITIAL_FEN);
    expect(tree().position).toEqual([0, 0, 0, 0]);
    expect(tree().currentNode().fen).toBe(openingBlunderPuzzle.decisionFen);
    expect(state().solutionMarks).toEqual(new Map([["0,0,0,0,1", "correction"]]));
    sessions.step("tab", "previous");
    expect(tree().position).toEqual([0, 0, 0]);
    sessions.step("tab", "first");
    expect(state().atStart).toBe(false);
    expect(recorder.append.mock.calls[0][1]).toMatchObject({
        fen: opening[6].fen,
        moves: ["d4"],
        puzzle: {
            kind: "openingBlunder",
            preMoves: null,
            announced: null,
            revealed: false,
            opening: { game: openingBlunderPuzzle.game, selectedPly: 6 },
        },
        // The solution belongs to the blunder's position, not to the chosen one.
        verdict: { shownLine: ["Nxe5", "fxe5", "Qh5+"] },
    });
    // One rating counts for all three types.
    expect(summary.get().ratings.visualization).toEqual({
        ratedAttempts: 1,
        change: -9,
        rating: 1191,
    });
    api.chessriddleTrainingNext.mockResolvedValue(piecelessPuzzle);
    await sessions.next("tab", "tactics", "pieceless");
    sessions.append("tab", "b2b1q");
    await sessions.submit("tab", true);
    expect(recorder.append.mock.calls[1][1].puzzle.playerRatingBefore).toBe(1508 - 8);
    expect(summary.get().ratings.visualization.ratedAttempts).toBe(2);
});

test("the solution shown before any choice names no half-move", async () => {
    const { sessions, api, recorder, tree } = await visualization(openingBlunderPuzzle);
    sessions.browseOpening("tab", 2);
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...wrongPosition,
        feedback: { code: "incorrect" },
        correctMove: null,
    });
    await sessions.submit("tab", true);
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0]).toMatchObject({
        decisionFen: openingBlunderPuzzle.decisionFen,
        tree: { move: "", children: [] },
        opening: { selectedPly: null, solutionFen: openingBlunderPuzzle.decisionFen },
    });
    expect(recorder.append.mock.calls[0][1].puzzle.opening.selectedPly).toBeNull();
    expect(tree().position).toEqual([0, 0, 0, 0]);
    expect(tree().currentNode().children[0].san).toBe("Nxe5");
});

test("a too short answer can be sent again from another half-move", async () => {
    const { sessions, api, state } = await visualization(openingBlunderPuzzle);
    sessions.browseOpening("tab", 4);
    sessions.append("tab", "d2d4");
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({ ...verdict, tooShort: true });
    await sessions.submit("tab");
    expect(state().opening).toMatchObject({ origin: 4 });
    expect(sessions.canSubmit("tab")).toBe(false);
    sessions.undo("tab", [0]);
    sessions.browseOpening("tab", 2);
    sessions.append("tab", "d2d4");
    expect(sessions.canSubmit("tab")).toBe(true);
});

test("the Coach's record names the announced moves and shown pieces", async () => {
    const announced = await visualization(preMovesPuzzle, { preMoves: 10 });
    announced.sessions.append("tab", "a7a6");
    await announced.sessions.submit("tab");
    expect(announced.recorder.append.mock.calls[0][1].puzzle).toMatchObject({
        // Only as many as the game has.
        preMoves: 5,
        announced: {
            from: trainingGameSteps([])[0].fen,
            moves: preMovesPuzzle.game!.moves,
        },
        revealed: false,
        opening: null,
    });
    const shown = await visualization(piecelessPuzzle);
    shown.sessions.showPieces("tab", true);
    shown.sessions.showPieces("tab", false);
    shown.sessions.append("tab", "b2b1q");
    await shown.sessions.submit("tab");
    expect(shown.recorder.append.mock.calls[0][1].puzzle).toMatchObject({
        preMoves: null,
        revealed: true,
    });
});

test("a failed submission keeps the hidden position hidden", async () => {
    const { sessions, api, state, still } = await visualization(openingBlunderPuzzle);
    sessions.browseOpening("tab", 4);
    sessions.append("tab", "f3e5");
    api.chessriddleTrainingSubmit.mockRejectedValueOnce("network");
    await sessions.submit("tab");
    expect(state().phase).toBe("error");
    expect(still()?.fen).toBe(INITIAL_FEN);
    sessions.step("tab", "first");
    expect(state().opening).toMatchObject({ selected: 4 });
    await sessions.retry("tab");
    expect(state().phase).toBe("verdict");
});

test("an evaluation puzzle takes a number on its scale and no moves until the verdict", async () => {
    vi.mocked(playSound).mockClear();
    const { sessions, api, state, tree, still } = await visualization(evaluationPuzzle, {
        showEntranceMove: true,
    });
    expect(api.chessriddleTrainingNext).toHaveBeenCalledExactlyOnceWith(
        nextRequest("tactics", "evaluation", [], 0, null, null),
    );
    expect(state()).toMatchObject({ atStart: false, entrancePending: false, evaluationGuess: 0 });
    expect(still()).toBeNull();
    sessions.append("tab", "a7a6");
    sessions.step("tab", "first");
    await sessions.hint("tab");
    expect(tree().root.children).toEqual([]);
    expect(state()).toMatchObject({ atStart: false, hintUsed: false });
    expect(api.chessriddleTrainingHint).not.toHaveBeenCalled();
    sessions.estimate("tab", -0.44);
    expect(state().evaluationGuess).toBe(-0.4);
    sessions.estimate("tab", 12);
    expect(state().evaluationGuess).toBe(5);
    sessions.estimate("tab", -0.4);
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        isCorrect: false,
        correctVariation: [],
        evaluation: missedEstimate,
    });
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0]).toMatchObject({
        kind: "evaluation",
        tree: { move: "", children: [] },
        evaluationGuess: -0.4,
        solutionShown: false,
        opening: null,
        rated: true,
    });
    expect(state()).toMatchObject({ phase: "verdict", verdict: { evaluation: missedEstimate } });
    sessions.estimate("tab", 1);
    expect(state().evaluationGuess).toBe(-0.4);
    // The start position before an opponent's move does not exist here.
    sessions.step("tab", "first");
    expect(state().atStart).toBe(false);
    sessions.explore("tab", "a7a6");
    expect(tree().root.children).toHaveLength(1);
    expect(playSound).toHaveBeenCalledTimes(1);
});

test("the untouched estimate can be sent, and the next puzzle starts at zero again", async () => {
    const { sessions, api, state } = await visualization(evaluationPuzzle);
    expect(sessions.canSubmit("tab")).toBe(true);
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0].evaluationGuess).toBe(0);
    await sessions.next("tab");
    sessions.estimate("tab", 2);
    await sessions.next("tab");
    expect(state().evaluationGuess).toBe(0);
});

test("Show moves leaves an evaluation puzzle rated, whenever it is switched on", async () => {
    const { sessions, api, settings, state } = await visualization(evaluationPuzzle, {
        showMoves: true,
    });
    expect(state()).toMatchObject({ rated: true, unratedOnly: false });
    settings.change({ showMoves: false });
    settings.change({ showMoves: true });
    await sessions.submit("tab");
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0]).toMatchObject({ rated: true });
});

test("a failed estimate is sent again unchanged, with its key", async () => {
    const { sessions, api, state } = await visualization(evaluationPuzzle);
    sessions.estimate("tab", 1.5);
    api.chessriddleTrainingSubmit.mockRejectedValueOnce("network");
    await sessions.submit("tab");
    sessions.estimate("tab", 3);
    expect(state()).toMatchObject({ phase: "error", evaluationGuess: 1.5 });
    await sessions.retry("tab");
    const [first, second] = api.chessriddleTrainingSubmit.mock.calls;
    expect(second[0]).toEqual(first[0]);
});

test("the Coach's record of an estimate holds its comparison and no moves", async () => {
    const { sessions, api, recorder } = await visualization(evaluationPuzzle);
    sessions.estimate("tab", -0.4);
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        isCorrect: false,
        correctVariation: [],
        evaluation: missedEstimate,
    });
    await sessions.submit("tab");
    expect(recorder.append.mock.calls[0][1]).toMatchObject({
        result: "wrong",
        moves: [],
        fen: evaluationPuzzle.decisionFen,
        puzzle: {
            kind: "evaluation",
            tree: { move: "", children: [] },
            verdict: { evaluation: missedEstimate },
        },
        verdict: { correct: false, shownLine: [], correctMove: null },
    });
});

test.each([
    ["conversion", true],
    ["conversion", false],
    ["resistance", true],
    ["resistance", false],
] as const)(
    "a %s puzzle takes exactly one move with the move counter shown: %s",
    async (kind, showMoveCounter) => {
        const { sessions, api, state, tree } = await visualization(
            { ...conversionPuzzle, kind },
            { showMoveCounter },
        );
        expect(api.chessriddleTrainingNext).toHaveBeenCalledExactlyOnceWith(
            nextRequest("tactics", kind, [], 0, null, null),
        );
        expect(sessions.canSubmit("tab")).toBe(false);
        sessions.append("tab", "f3e5");
        sessions.append("tab", "f6e5");
        expect(state().inputNotice).toBe("oneDecision");
        expect(tree().root.children[0].children).toEqual([]);
        await sessions.submit("tab");
        expect(api.chessriddleTrainingSubmit.mock.calls[0][0]).toMatchObject({
            kind,
            tree: { move: "f3e5", children: [] },
            classifiedAs: null,
            rated: true,
        });
    },
);

test("a submission names the interface language, and a retry keeps it", async () => {
    const { sessions, api } = await visualization(conversionPuzzle);
    sessions.append("tab", "f3e5");
    api.chessriddleTrainingSubmit.mockRejectedValueOnce("network");
    interfaceLanguage.current = "de-DE";
    await sessions.submit("tab");
    interfaceLanguage.current = "en-US";
    await sessions.retry("tab");
    const requests = api.chessriddleTrainingSubmit.mock.calls.map(([request]) => request.language);
    expect(requests).toEqual(["de-DE", "de-DE"]);
});

test("the explained move is shown from the decision position, entered or not", async () => {
    const { sessions, api, state, tree } = await visualization(conversionPuzzle);
    sessions.append("tab", "d2d4");
    sessions.showExplainedMove("tab");
    expect(tree().root.children).toHaveLength(1);
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        isCorrect: false,
        correctVariation: [],
        explanation: conversionExplanation,
    });
    await sessions.submit("tab");
    // From the start position, where nothing can be played.
    sessions.step("tab", "first");
    expect(state().atStart).toBe(true);
    sessions.showExplainedMove("tab");
    expect(state().atStart).toBe(false);
    expect(tree().position).toEqual([1]);
    expect(tree().currentNode().san).toBe("Nxe5");
    // From inside another line, and again without a second copy.
    sessions.explore("tab", "f6e5");
    sessions.showExplainedMove("tab");
    expect(tree().position).toEqual([1]);
    expect(tree().root.children).toHaveLength(2);
});

test("the Coach's record holds no explanation", async () => {
    const { sessions, api, recorder } = await visualization(conversionPuzzle);
    sessions.append("tab", "f3e5");
    api.chessriddleTrainingSubmit.mockResolvedValueOnce({
        ...verdict,
        correctVariation: ["f3e5"],
        explanation: conversionExplanation,
    });
    await sessions.submit("tab");
    expect(recorder.append.mock.calls[0][1].puzzle).toMatchObject({
        kind: "conversion",
        verdict: { isCorrect: true, explanation: null },
    });
});

test.each([
    ["the resolved language", { resolvedLanguage: "de-DE", language: "de-AT" }, "de-DE"],
    ["the chosen language", { resolvedLanguage: undefined, language: "fr-FR" }, "fr-FR"],
    ["English without loaded translations", { resolvedLanguage: undefined, language: "" }, "en-US"],
])("by default a submission names %s", async (_case, loaded, expected) => {
    const { api, settings, summary, recorder } = fixture();
    const before = { resolvedLanguage: i18n.resolvedLanguage, language: i18n.language };
    const sessions = createChessRiddleTrainingSessions(
        api,
        () => 0,
        () => "00000000-0000-4000-8000-000000000001",
        settings,
        summary,
        recorder,
        () => 0,
    );
    sessions.ensure("tab");
    await sessions.next("tab");
    Object.assign(i18n, loaded);
    try {
        await sessions.submit("tab", true);
    } finally {
        Object.assign(i18n, before);
    }
    expect(api.chessriddleTrainingSubmit.mock.calls[0][0].language).toBe(expected);
});

describe("the exercises of a training session", () => {
    const exercise = runExercise;
    const run = { key: "run 7", id: "run-7", subject: "ChessRiddle training session, saved plan" };

    test("bring their own filters and leave the account's settings alone", async () => {
        const save = vi.fn();
        const { sessions, settings, api } = fixture({
            chessriddleTrainingSettings: vi.fn().mockResolvedValue(defaultTrainingSettings),
            chessriddleSaveTrainingSettings: save,
            chessriddleTrainingMotifs: vi.fn().mockResolvedValue(["fork"]),
        });
        await sessions.serve("tab", exercise, run);
        expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith({
            ...nextRequest("tactics", "tactic", [], -250, "fork", null),
            maxSolution: 3,
        });
        await sessions.serve(
            "tab",
            { ...exercise, mode: "mixed", motif: null, positionalPercentage: 70 },
            run,
        );
        expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
            expect.objectContaining({ mode: "mixed", positionalPercentage: 70 }),
        );
        await sessions.serve("tab", { ...exercise, mode: "pieceless", pieces: 4 }, run);
        expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
            expect.objectContaining({ mode: "pieceless", pieces: 4 }),
        );
        // A training session decides what it asks for; the player's opening is not part of it.
        settings.chooseOpening({ opening: "sicilian-defense", variation: null });
        await sessions.serve("tab", { ...exercise, mode: "openingBlunder", openingMoves: 12 }, run);
        expect(api.chessriddleTrainingNext).toHaveBeenLastCalledWith(
            expect.objectContaining({ mode: "openingBlunder", openingMoves: 12, opening: null }),
        );
        expect(save).not.toHaveBeenCalled();
        expect(settings.get().values.motif).toBeNull();
    });

    test("decide how many moves a pre-moves puzzle announces", () => {
        const values = exerciseSettings(defaultTrainingSettings, { ...exercise, preMoves: 5 });
        expect(values).toMatchObject({ preMoves: 5, difficulty: -250, motif: "fork" });
        // What the exercise leaves open stays the account's.
        expect(values.pieces).toBe(defaultTrainingSettings.pieces);
        expect(exerciseSettings(defaultTrainingSettings, null)).toBe(defaultTrainingSettings);
    });

    test("a pre-moves puzzle is solved and recorded with the exercise's number of moves", async () => {
        // The account announces 3 of the 5 half-moves, the exercise only the last one.
        const { sessions, recorder, api } = fixture();
        api.chessriddleTrainingNext.mockResolvedValue(preMovesPuzzle);
        await sessions.serve("tab", { ...exercise, mode: "preMoves", preMoves: 1 }, run);
        const state = sessions.get("tab")!;
        const game = trainingGameSteps(preMovesPuzzle.game!.moves);
        const values = exerciseSettings(defaultTrainingSettings, state.exercise);
        expect(trainingStillBoard(state, values)!.fen).toBe(game[4].fen);
        await sessions.submit("tab", true);
        expect(recorder.append.mock.calls[0][1].puzzle).toMatchObject({
            preMoves: 1,
            announced: { from: game[4].fen, moves: [game[5].san] },
        });
    });

    test("are one record for the Coach across modes and sources, until the session is left", async () => {
        const { sessions, recorder, api } = fixture();
        const solve = async () => {
            sessions.playEntrance("tab");
            fill(sessions);
            await sessions.submit("tab");
        };
        await sessions.serve("tab", exercise, run);
        await solve();
        api.chessriddleTrainingNext.mockResolvedValueOnce({ ...puzzle, source: "mistakes" });
        await sessions.serve("tab", { ...exercise, source: "mistakes" }, run);
        await solve();
        const [first, second] = recorder.append.mock.calls.map(([start]) => start);
        expect(first).toMatchObject({ surface: "chessriddle", subject: run.subject });
        expect(second.id).toBe(first.id);
        expect(recorder.end).not.toHaveBeenCalled();
        sessions.leave("tab");
        await vi.waitFor(() => expect(recorder.end).toHaveBeenCalledExactlyOnceWith(first.id));
        // Afterwards the tab records what it trains by itself again.
        await sessions.next("tab", "tactics", "tactic");
        await solve();
        const third = recorder.append.mock.calls[2][0];
        expect(third.id).not.toBe(first.id);
        expect(third.subject).toBe("ChessRiddle Training, tactics, tactic mode");
    });

    test("another session starts another record", async () => {
        const { sessions, recorder } = fixture();
        for (const number of [7, 8]) {
            const other = { ...run, key: `run ${number}`, id: `run-${number}` };
            await sessions.serve("tab", exercise, other);
            sessions.playEntrance("tab");
            fill(sessions);
            await sessions.submit("tab");
        }
        expect(new Set(recorder.append.mock.calls.map(([start]) => start.id))).toEqual(
            new Set(["run-7", "run-8"]),
        );
    });
});

test("a still board marks castling on the king's squares", () => {
    const game = trainingGameSteps(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O"]);
    const state = {
        puzzle: openingBlunderPuzzle,
        phase: "solving",
        game,
        opening: { selected: game.length - 1 },
    } as unknown as Parameters<typeof trainingStillBoard>[0];
    const settings = {
        showMoves: false,
        showEntranceMove: true,
        preMoves: 2,
        showOpeningMoves: true,
    };
    expect(trainingStillBoard(state, settings)).toEqual({
        fen: game.at(-1)!.fen,
        lastMove: ["e1", "g1"],
    });
});
