import { createStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TrainingLogged } from "@/bindings";

const mocks = vi.hoisted(() => ({ sessions: vi.fn(), account: vi.fn(), games: vi.fn() }));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        notebookLogPendingSessions: mocks.sessions,
        notebookLogAccountTraining: mocks.account,
    },
}));
vi.mock("./playedGamesLog", () => ({ logPlayedGames: mocks.games }));

import { coachNotebookRevisionAtom } from "./coachNotebookRevision";
import { TRAINING_LOG_WAIT_MS, updateTrainingLog } from "./trainingLogPasses";

let store: ReturnType<typeof createStore>;

beforeEach(() => {
    vi.clearAllMocks();
    store = createStore();
    mocks.sessions.mockResolvedValue({ written: 0, complete: true });
    mocks.account.mockResolvedValue({ written: 0, complete: true });
    mocks.games.mockResolvedValue({ written: 0, complete: true });
});
afterEach(() => vi.useRealTimers());

test("a log nothing was added to is complete and raises no revision", async () => {
    expect(await updateTrainingLog(store)).toBe(true);
    expect(mocks.games).toHaveBeenCalledExactlyOnceWith(store);
    expect(store.get(coachNotebookRevisionAtom)).toBe(0);
});

test("a pass that wrote entries raises the notebook revision", async () => {
    mocks.account.mockResolvedValue({ written: 2, complete: true });
    expect(await updateTrainingLog(store)).toBe(true);
    expect(store.get(coachNotebookRevisionAtom)).toBe(1);
    mocks.sessions.mockResolvedValue({ written: 1, complete: true });
    mocks.account.mockResolvedValue({ written: 0, complete: true });
    expect(await updateTrainingLog(store)).toBe(true);
    expect(store.get(coachNotebookRevisionAtom)).toBe(2);
});

test.each(["sessions", "account", "games"] as const)(
    "a source the %s pass could not read leaves the log incomplete",
    async (unread) => {
        mocks[unread].mockResolvedValue({ written: 0, complete: false });
        expect(await updateTrainingLog(store)).toBe(false);
    },
);

test.each(["sessions", "account", "games"] as const)(
    "a failed %s pass leaves the log incomplete and does not end the wait for the others",
    async (failing) => {
        mocks[failing].mockRejectedValue(new Error("busy"));
        const late = failing === "sessions" ? "account" : "sessions";
        let answer!: () => void;
        mocks[late].mockReturnValue(
            new Promise((resolve) => {
                answer = () => resolve({ written: 1, complete: true });
            }),
        );
        let result: boolean | undefined;
        const update = updateTrainingLog(store).then((complete) => (result = complete));
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(result).toBeUndefined();
        answer();
        await update;
        expect(result).toBe(false);
        expect(store.get(coachNotebookRevisionAtom)).toBe(1);
    },
);

test("the wait ends for a slow pass, whose entries still raise the revision later", async () => {
    vi.useFakeTimers();
    let answer!: (logged: TrainingLogged) => void;
    mocks.sessions.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const update = updateTrainingLog(store);
    await vi.advanceTimersByTimeAsync(TRAINING_LOG_WAIT_MS);
    expect(await update).toBe(false);
    expect(store.get(coachNotebookRevisionAtom)).toBe(0);
    answer({ written: 1, complete: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(store.get(coachNotebookRevisionAtom)).toBe(1);
});
