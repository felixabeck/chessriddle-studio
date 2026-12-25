// The atoms load first, as in the app: tab families register while they initialise.
import "./atoms";
import { describe, expect, test, vi } from "vitest";
import type {
    EndgameCatalog,
    EndgameExerciseAnswer,
    EndgameJudgement,
    EndgamePoolEntry,
    EndgameSelection,
} from "@/bindings";
import { MAX_RECORDED_MISTAKES } from "@/utils/coach/practiceSessionRecorder";
import { disposeTabAtoms } from "./atoms/tabFamilies";
import {
    createEndgameSessions,
    endgameSessions,
    effectiveSelection,
    endgameSelectionSchema,
    initialSession,
    levelCounts,
    MAX_RECENT_POSITIONS,
    asksToSwitch,
    replacesAtOnce,
    sameSelection,
    traineeToMove,
    type EndgameSession,
    type ReplyTiming,
    type StoredEndgameSelection,
} from "./endgameTraining";

// A test that keeps the default records writes to no native store.
const recorder = vi.hoisted(() => ({
    append: vi.fn(async (_start: { id: string }, _attempt: unknown) => null),
    end: vi.fn(),
}));
vi.mock("@/utils/coach/practiceSessionRecorder", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    practiceSessionRecorder: recorder,
}));

// The trainer Studio runs asks these natively.
const native = vi.hoisted(() => ({
    endgameCatalog: vi.fn(),
    endgameNextExercise: vi.fn(),
    endgameJudgeMove: vi.fn(),
}));
vi.mock("@/platform/tauri", async (importOriginal) => {
    const actual = await importOriginal<{ tauri: object }>();
    return { ...actual, tauri: { ...actual.tauri, ...native } };
});

const PAWN_WIN = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 1";

const catalog: EndgameCatalog = {
    families: [
        {
            family: "kingPawnKing",
            tableSet: "builtin",
            tables: "ready",
            techniques: [
                { technique: "pawnWin", role: "attacker", levels: [5, 4, 3] },
                { technique: "pawnHold", role: "defender", levels: [2, 2] },
            ],
        },
        {
            family: "bishopKnightMate",
            tableSet: "builtin",
            tables: "ready",
            techniques: [{ technique: "bishopKnightMate", role: "attacker", levels: [1, 1, 1] }],
        },
    ],
};

const selection: EndgameSelection = {
    family: "kingPawnKing",
    role: "attacker",
    technique: null,
    level: null,
    colour: "white",
};

const exercise: EndgameExerciseAnswer = {
    kind: "exercise",
    fen: PAWN_WIN,
    trainee: "white",
    technique: "pawnWin",
    level: 1,
    index: 7,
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

function api() {
    return {
        endgameCatalog: vi.fn(async () => catalog),
        endgameNextExercise: vi.fn(
            async (_selection: EndgameSelection, _recent: EndgamePoolEntry[]) => exercise,
        ),
        endgameJudgeMove: vi.fn(
            async (_request: { startFen: string; role: string; moves: string[] }) =>
                ({ kind: "continue", reply: "e8d7" }) as EndgameJudgement,
        ),
    };
}

/** The tab's practice session records, as the Coach's store receives them. */
function fakeRecords() {
    return { append: vi.fn(), end: vi.fn() };
}

async function started(fake = api(), records = fakeRecords()) {
    const sessions = createEndgameSessions(fake, undefined, undefined, records);
    await sessions.next("tab", selection);
    return { sessions, fake, records };
}

describe("endgame sessions", () => {
    test("a move is judged with the whole list and the reply is played", async () => {
        const { sessions, fake } = await started();
        expect(sessions.get("tab")?.phase).toBe("playing");
        sessions.play("tab", "e1d2");
        expect(sessions.get("tab")?.phase).toBe("judging");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        expect(fake.endgameJudgeMove).toHaveBeenCalledWith({
            startFen: PAWN_WIN,
            role: "attacker",
            moves: ["e1d2"],
        });
        expect(sessions.get("tab")?.moves).toEqual(["e1d2", "e8d7"]);
        expect(sessions.get("tab")?.treeStore?.getState().position).toEqual([0, 0]);
    });

    test("moves are refused on the opponent's turn, while judging and off the end of the line", async () => {
        const fake = api();
        const pending = deferred<EndgameJudgement>();
        fake.endgameJudgeMove.mockReturnValueOnce(pending.promise);
        const { sessions } = await started(fake);
        sessions.play("tab", "e1d2");
        sessions.play("tab", "e1f2");
        expect(fake.endgameJudgeMove).toHaveBeenCalledTimes(1);
        pending.resolve({ kind: "continue", reply: "e8d7" });
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        sessions.get("tab")?.treeStore?.getState().goToStart();
        sessions.play("tab", "d2d3");
        expect(fake.endgameJudgeMove).toHaveBeenCalledTimes(1);
        expect(traineeToMove(["e1d2"])).toBe(false);
    });

    test("an answer for a list that is no longer current is dropped", async () => {
        const fake = api();
        const pending = deferred<EndgameJudgement>();
        fake.endgameJudgeMove.mockReturnValueOnce(pending.promise);
        const { sessions } = await started(fake);
        sessions.play("tab", "e2e4");
        // A new position replaces the exercise before the judgement arrives.
        await sessions.next("tab", selection);
        pending.resolve({ kind: "thrown", reason: "winLost", correctMove: "e1d2" });
        await Promise.resolve();
        expect(sessions.get("tab")?.phase).toBe("playing");
        expect(sessions.get("tab")?.moves).toEqual([]);
    });

    test("an answer for a closed tab finds no session", async () => {
        const fake = api();
        const pending = deferred<EndgameJudgement>();
        fake.endgameJudgeMove.mockReturnValueOnce(pending.promise);
        const { sessions } = await started(fake);
        sessions.play("tab", "e1d2");
        sessions.remove("tab");
        pending.resolve({ kind: "continue", reply: "e8d7" });
        await Promise.resolve();
        expect(sessions.get("tab")).toBeUndefined();
    });

    test("a thrown move stops play; taking it back lets the trainee move again", async () => {
        const fake = api();
        fake.endgameJudgeMove.mockResolvedValueOnce({
            kind: "thrown",
            reason: "winLost",
            correctMove: "e1d2",
        });
        const { sessions } = await started(fake);
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        expect(sessions.get("tab")?.thrown).toEqual({ reason: "winLost", correctMove: "e1d2" });
        sessions.play("tab", "e1d2");
        expect(fake.endgameJudgeMove).toHaveBeenCalledTimes(1);
        sessions.takeBack("tab");
        const state = sessions.get("tab")!;
        expect(state.phase).toBe("playing");
        expect(state.moves).toEqual([]);
        expect(state.tookBack).toBe(true);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        expect(fake.endgameJudgeMove).toHaveBeenLastCalledWith(
            expect.objectContaining({ moves: ["e1d2"] }),
        );
    });

    test("showing a correct move removes the thrown move, draws it and costs the solve", async () => {
        const fake = api();
        fake.endgameJudgeMove
            .mockResolvedValueOnce({ kind: "thrown", reason: "winLost", correctMove: "e1d2" })
            .mockResolvedValueOnce({ kind: "secured", reason: "checkmate", reply: null });
        const { sessions } = await started(fake);
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        sessions.showMove("tab");
        expect(sessions.get("tab")).toMatchObject({
            phase: "playing",
            moves: [],
            arrow: "e1d2",
            shownMove: true,
        });
        sessions.play("tab", "e1d2");
        expect(sessions.get("tab")?.arrow).toBeNull();
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        expect(sessions.get("tab")?.results).toEqual({
            firstTry: 0,
            withTakeBacks: 0,
            notSolved: 1,
        });
    });

    test("each exercise is stored for the Coach when solved or left unsolved, as the results count it", async () => {
        const fake = api();
        fake.endgameJudgeMove
            .mockResolvedValueOnce({ kind: "secured", reason: "materialChanged", reply: "e8d7" })
            .mockResolvedValueOnce({ kind: "thrown", reason: "winLost", correctMove: "e1d2" })
            .mockResolvedValueOnce({ kind: "secured", reason: "checkmate", reply: null })
            .mockResolvedValueOnce({ kind: "continue", reply: "e8d7" })
            .mockResolvedValueOnce({ kind: "thrown", reason: "winLost", correctMove: "e1d2" })
            .mockResolvedValueOnce({ kind: "secured", reason: "checkmate", reply: null })
            .mockResolvedValueOnce({ kind: "continue", reply: "e8d7" });
        const { sessions, records } = await started(fake);
        const stored = (index: number) => records.append.mock.calls[index];
        // Solved at the first try.
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        expect(stored(0)).toEqual([
            "tab",
            "Endgame trainer",
            expect.objectContaining({
                exercise: "kingPawnKing, attacker, pawnWin, level 1",
                fen: PAWN_WIN,
                result: "right",
                moves: ["Kd2"],
                retries: 0,
                hint: false,
                solutionShown: false,
            }),
            [],
        ]);
        // Solved after a take-back.
        await sessions.next("tab", selection);
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        sessions.takeBack("tab");
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        expect(stored(1)[2]).toMatchObject({ result: "right", moves: ["Kd2"], retries: 1 });
        // Left after a move: not solved. A fresh position left without a move is not stored.
        await sessions.next("tab", selection);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        await sessions.next("tab", selection);
        expect(stored(2)[2]).toMatchObject({ result: "wrong", moves: ["Kd2"] });
        await sessions.next("tab", selection);
        expect(records.append).toHaveBeenCalledTimes(3);
        // Solved after a shown move: not solved, with the solution shown.
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        sessions.showMove("tab");
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        expect(stored(3)[2]).toMatchObject({ result: "wrong", solutionShown: true });
        expect(sessions.get("tab")?.results).toEqual({
            firstTry: 1,
            withTakeBacks: 1,
            notSolved: 2,
        });
        // Closing the tab stores a started exercise as not solved and ends the tab's session.
        await sessions.next("tab", selection);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        sessions.remove("tab");
        expect(stored(4)[2]).toMatchObject({ result: "wrong", moves: ["Kd2"] });
        expect(records.end).toHaveBeenCalledWith("tab");
    });

    test("every wrong move is stored with its position and the correct move", async () => {
        const fake = api();
        const thrown = (correctMove: string | null): EndgameJudgement => ({
            kind: "thrown",
            reason: "winLost",
            correctMove,
        });
        const { sessions, records } = await started(fake);
        const play = async (uci: string, judgement: EndgameJudgement, phase: string) => {
            fake.endgameJudgeMove.mockResolvedValueOnce(judgement);
            sessions.play("tab", uci);
            await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe(phase));
        };
        const solve = { kind: "secured", reason: "checkmate", reply: null } as const;

        // Two wrong moves, both taken back, then solved.
        await play("e2e4", thrown("e1d2"), "thrown");
        sessions.takeBack("tab");
        await play("e1d2", { kind: "continue", reply: "e8d7" }, "playing");
        await play("d2c3", thrown(null), "thrown");
        sessions.takeBack("tab");
        await play("d2d3", solve, "secured");
        expect(records.append.mock.calls[0]!.slice(2)).toEqual([
            expect.objectContaining({ result: "right", moves: ["Kd2", "Kd3"], retries: 2 }),
            [
                { fen: PAWN_WIN, played: "e4", correct: "Kd2", reason: "winLost" },
                {
                    fen: "8/3k4/8/8/8/8/3KP3/8 w - - 2 2",
                    played: "Kc3",
                    correct: null,
                    reason: "winLost",
                },
            ],
        ]);

        // The next exercise starts without them; a take-back after a failed check is no wrong move.
        await sessions.next("tab", selection);
        fake.endgameJudgeMove.mockRejectedValueOnce(new Error("probe failed"));
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("failed"));
        sessions.takeBack("tab");
        await play("e1d2", solve, "secured");
        expect(records.append.mock.calls[1]!.slice(2)).toEqual([
            expect.objectContaining({ retries: 0 }),
            [],
        ]);

        // Seven wrong moves count as seven; the first five are named.
        await sessions.next("tab", selection);
        for (let index = 0; index < 7; index++) {
            await play("e2e4", thrown("e1d2"), "thrown");
            sessions.takeBack("tab");
        }
        await sessions.next("tab", selection);
        expect(records.append.mock.calls[2]![2]).toMatchObject({ result: "wrong", retries: 7 });
        expect(records.append.mock.calls[2]![3]).toHaveLength(MAX_RECORDED_MISTAKES);
    });

    test("a request names the positions this tab showed last, up to the bound", async () => {
        const fake = api();
        let index = 0;
        fake.endgameNextExercise.mockImplementation(async () => ({ ...exercise, index: index++ }));
        const { sessions } = await started(fake);
        const recent = () => fake.endgameNextExercise.mock.lastCall![1].map((entry) => entry.index);
        expect(recent()).toEqual([]);
        await sessions.next("tab", { ...selection, level: 2 });
        expect(fake.endgameNextExercise.mock.lastCall![1]).toEqual([
            { technique: "pawnWin", index: 0 },
        ]);
        for (let more = 0; more < MAX_RECENT_POSITIONS; more++)
            await sessions.next("tab", selection);
        expect(recent()).toEqual(
            Array.from({ length: MAX_RECENT_POSITIONS }, (_, position) => position + 1),
        );
        // Another tab has a history of its own.
        await sessions.next("other", selection);
        expect(recent()).toEqual([]);
    });

    test("an exercise stores the time from its position shown to its end", async () => {
        const fake = api();
        fake.endgameJudgeMove.mockResolvedValueOnce({
            kind: "secured",
            reason: "checkmate",
            reply: null,
        });
        let clock = 1_000;
        const timing: ReplyTiming = { delay: () => 0, now: () => clock, wait: async () => {} };
        const records = fakeRecords();
        const sessions = createEndgameSessions(fake, timing, undefined, records);
        await sessions.next("tab", selection);
        clock += 4_200;
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        expect(records.append.mock.calls[0][2]).toMatchObject({ responseMs: 4_200 });
    });

    test("Studio's trainer stores under the endgame trainer and its tab's close ends the session", async () => {
        native.endgameNextExercise.mockResolvedValue(exercise);
        native.endgameJudgeMove.mockResolvedValue({
            kind: "secured",
            reason: "checkmate",
            reply: null,
        });
        recorder.append.mockClear();
        recorder.end.mockClear();
        await endgameSessions.next("closing", selection);
        endgameSessions.play("closing", "e1d2");
        await vi.waitFor(() => expect(endgameSessions.get("closing")?.phase).toBe("secured"));
        expect(recorder.append).toHaveBeenCalledWith(
            expect.objectContaining({ surface: "endgames", subject: "Endgame trainer" }),
            expect.objectContaining({ result: "right", moves: ["Kd2"] }),
        );
        const id = recorder.append.mock.calls[0][0].id;
        disposeTabAtoms("closing");
        expect(endgameSessions.get("closing")).toBeUndefined();
        expect(recorder.end).toHaveBeenCalledWith(id);
    });

    test("show a correct move does nothing when the answer names no move", async () => {
        const fake = api();
        fake.endgameJudgeMove.mockResolvedValueOnce({
            kind: "thrown",
            reason: "drawLost",
            correctMove: null,
        });
        const { sessions } = await started(fake);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        sessions.showMove("tab");
        expect(sessions.get("tab")?.phase).toBe("thrown");
        expect(sessions.get("tab")?.arrow).toBeNull();
    });

    test("results count first-try solves, solves with take-backs and abandoned positions", async () => {
        const fake = api();
        fake.endgameJudgeMove
            .mockResolvedValueOnce({ kind: "secured", reason: "materialChanged", reply: "e8d7" })
            .mockResolvedValueOnce({ kind: "thrown", reason: "winLost", correctMove: "e1d2" })
            .mockResolvedValueOnce({ kind: "secured", reason: "checkmate", reply: null })
            .mockResolvedValueOnce({ kind: "continue", reply: "e8d7" });
        const { sessions } = await started(fake);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        expect(sessions.get("tab")?.moves).toEqual(["e1d2", "e8d7"]);
        expect(sessions.get("tab")?.secured).toBe("materialChanged");
        await sessions.next("tab", selection);
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        sessions.takeBack("tab");
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        await sessions.next("tab", selection);
        // A fresh position left without a move is not counted.
        await sessions.next("tab", selection);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        await sessions.next("tab", selection);
        expect(sessions.get("tab")?.results).toEqual({
            firstTry: 1,
            withTakeBacks: 1,
            notSolved: 1,
        });
    });

    test("a failed judgement keeps the move, locks the board and offers retry and take-back", async () => {
        const fake = api();
        fake.endgameJudgeMove.mockRejectedValueOnce(new Error("probe failed"));
        const { sessions } = await started(fake);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("failed"));
        expect(sessions.get("tab")?.failure).toEqual({
            operation: "judge",
            category: "unexpected",
        });
        expect(sessions.get("tab")?.moves).toEqual(["e1d2"]);
        sessions.play("tab", "e1f2");
        expect(fake.endgameJudgeMove).toHaveBeenCalledTimes(1);
        await sessions.retry("tab");
        expect(fake.endgameJudgeMove).toHaveBeenLastCalledWith(
            expect.objectContaining({ moves: ["e1d2"] }),
        );
        expect(sessions.get("tab")?.phase).toBe("playing");

        fake.endgameJudgeMove.mockRejectedValueOnce(new Error("probe failed"));
        sessions.play("tab", "d2d3");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("failed"));
        sessions.takeBack("tab");
        expect(sessions.get("tab")?.moves).toEqual(["e1d2", "e8d7"]);
        expect(sessions.get("tab")?.phase).toBe("playing");
    });

    test("a catalogue retry after a failed judgement leaves that failure and its take-back", async () => {
        const fake = api();
        const sessions = createEndgameSessions(fake, undefined, undefined, fakeRecords());
        await sessions.loadCatalog("tab");
        await sessions.next("tab", selection);
        fake.endgameJudgeMove.mockRejectedValueOnce(new Error("probe failed"));
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("failed"));
        fake.endgameCatalog.mockRejectedValueOnce(new Error("no"));
        await sessions.loadCatalog("tab");
        await sessions.loadCatalog("tab");
        expect(sessions.get("tab")?.catalogFailure).toBeNull();
        expect(sessions.get("tab")?.phase).toBe("failed");
        expect(sessions.get("tab")?.failure?.operation).toBe("judge");
        sessions.takeBack("tab");
        expect(sessions.get("tab")?.phase).toBe("playing");
        expect(sessions.get("tab")?.moves).toEqual([]);
    });

    test("a tables-missing answer returns to the selection and reloads the catalogue", async () => {
        const fake = api();
        fake.endgameNextExercise.mockResolvedValueOnce({
            kind: "tablesMissing",
            tableSet: "krpkr",
        });
        const sessions = createEndgameSessions(fake, undefined, undefined, fakeRecords());
        await sessions.loadCatalog("tab");
        expect(fake.endgameCatalog).toHaveBeenCalledTimes(1);
        await sessions.next("tab", { ...selection, family: "rookPawnRook" });
        await vi.waitFor(() => expect(fake.endgameCatalog).toHaveBeenCalledTimes(2));
        expect(sessions.get("tab")?.phase).toBe("idle");
        expect(sessions.get("tab")?.exercise).toBeNull();
        expect(sessions.get("tab")?.failure).toBeNull();

        // A judgement that finds the set gone does the same and drops the exercise.
        await sessions.next("tab", selection);
        fake.endgameJudgeMove.mockResolvedValueOnce({ kind: "tablesMissing", tableSet: "krpkr" });
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("idle"));
        expect(sessions.get("tab")?.exercise).toBeNull();
        await vi.waitFor(() => expect(fake.endgameCatalog).toHaveBeenCalledTimes(3));

        // The request stays, so opening cannot loop on a catalogue that still calls the set ready;
        // a changed choice to a ready endgame loads a position at once.
        const calls = fake.endgameNextExercise.mock.calls.length;
        await sessions.open("tab", selection, true);
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(calls);
        await sessions.select("tab", { ...selection, family: "bishopKnightMate" }, true);
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(calls + 1);
        expect(sessions.get("tab")?.phase).toBe("playing");
    });

    test("after an install a position starts only for the open, idle tab on that family", async () => {
        const rookFamily: Omit<EndgameCatalog["families"][number], "tables"> = {
            family: "rookPawnRook",
            tableSet: "krpkr",
            techniques: [{ technique: "lucena", role: "attacker", levels: [3, 2, 1] }],
        };
        const withRook = (tables: "ready" | "missing"): EndgameCatalog => ({
            families: [...catalog.families, { ...rookFamily, tables }],
        });
        const rookSelection: EndgameSelection = { ...selection, family: "rookPawnRook" };
        const fake = api();
        fake.endgameCatalog.mockResolvedValue(withRook("ready"));
        const sessions = createEndgameSessions(fake, undefined, undefined, fakeRecords());

        // A tab closed during the download is not brought back.
        await sessions.afterInstall("closed", "rookPawnRook", () => rookSelection);
        expect(sessions.get("closed")).toBeUndefined();
        expect(fake.endgameCatalog).not.toHaveBeenCalled();

        // An idle tab on the family starts with the selection current after the download.
        await sessions.loadCatalog("tab");
        const changed = { ...rookSelection, colour: "black" } as const;
        await sessions.afterInstall("tab", "rookPawnRook", () => changed);
        expect(fake.endgameNextExercise).toHaveBeenLastCalledWith(changed, expect.any(Array));

        // An exercise not yet started is replaced; a started one never is.
        await sessions.next("tab", selection);
        fake.endgameNextExercise.mockClear();
        await sessions.afterInstall("tab", "rookPawnRook", () => rookSelection);
        expect(fake.endgameNextExercise).toHaveBeenLastCalledWith(rookSelection, expect.any(Array));
        await sessions.next("tab", selection);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        fake.endgameNextExercise.mockClear();
        await sessions.afterInstall("tab", "rookPawnRook", () => rookSelection);
        expect(fake.endgameNextExercise).not.toHaveBeenCalled();

        // Another family's selection starts nothing.
        const idle = createEndgameSessions(fake);
        await idle.loadCatalog("tab");
        await idle.afterInstall("tab", "rookPawnRook", () => selection);
        expect(fake.endgameNextExercise).not.toHaveBeenCalled();

        // A catalogue that still says missing starts nothing.
        fake.endgameCatalog.mockResolvedValue(withRook("missing"));
        const stillMissing = createEndgameSessions(fake);
        await stillMissing.loadCatalog("tab");
        await stillMissing.afterInstall("tab", "rookPawnRook", () => rookSelection);
        expect(fake.endgameNextExercise).not.toHaveBeenCalled();

        // When the new catalogue already opened the tab on the selection, it is not asked twice.
        fake.endgameCatalog.mockResolvedValue(withRook("ready"));
        const pending = deferred<EndgameExerciseAnswer>();
        fake.endgameNextExercise.mockReturnValueOnce(pending.promise);
        const opened = createEndgameSessions(fake);
        await opened.loadCatalog("tab");
        const opening = opened.open("tab", rookSelection, true);
        await opened.afterInstall("tab", "rookPawnRook", () => rookSelection);
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(1);
        pending.resolve(exercise);
        await opening;
        expect(opened.get("tab")?.phase).toBe("playing");
    });

    test("an install in one tab, closed since or not, reaches every open tab", async () => {
        const withRook = (tables: "ready" | "missing"): EndgameCatalog => ({
            families: [
                ...catalog.families,
                {
                    family: "rookPawnRook",
                    tableSet: "krpkr",
                    tables,
                    techniques: [{ technique: "lucena", role: "attacker", levels: [3, 2, 1] }],
                },
            ],
        });
        const rookSelection: EndgameSelection = { ...selection, family: "rookPawnRook" };
        for (const closed of [false, true]) {
            const fake = api();
            fake.endgameCatalog.mockResolvedValue(withRook("missing"));
            const sessions = createEndgameSessions(fake, undefined, undefined, fakeRecords());
            await sessions.loadCatalog("installing");
            await sessions.loadCatalog("other");
            await sessions.loadCatalog("busy");
            await sessions.next("busy", selection);
            sessions.play("busy", "e1d2");
            await vi.waitFor(() => expect(sessions.get("busy")?.phase).toBe("playing"));
            fake.endgameCatalog.mockResolvedValue(withRook("ready"));
            fake.endgameNextExercise.mockClear();
            if (closed) sessions.remove("installing");
            await sessions.afterInstall("installing", "rookPawnRook", () => rookSelection);
            for (const tab of ["other", "busy"])
                expect(sessions.get(tab)?.catalog).toEqual(withRook("ready"));
            // Only the installing tab starts a position; a started exercise elsewhere stays.
            expect(sessions.get("other")?.phase).toBe("idle");
            expect(sessions.get("busy")?.moves).toEqual(["e1d2", "e8d7"]);
            expect(fake.endgameNextExercise).toHaveBeenCalledTimes(closed ? 0 : 1);
            expect(sessions.get("installing")?.phase).toBe(closed ? undefined : "playing");
        }
    });

    test("failed catalogue and next-exercise requests are retried as they were", async () => {
        const fake = api();
        fake.endgameCatalog.mockRejectedValueOnce(new Error("no"));
        fake.endgameNextExercise.mockRejectedValueOnce(new Error("no"));
        const sessions = createEndgameSessions(fake, undefined, undefined, fakeRecords());
        await sessions.loadCatalog("tab");
        expect(sessions.get("tab")?.catalogFailure).toBe("unexpected");
        // The catalogue never touches the exercise: its phase and failure stay as they were.
        expect(sessions.get("tab")?.phase).toBe("idle");
        expect(sessions.get("tab")?.failure).toBeNull();
        await sessions.loadCatalog("tab");
        expect(sessions.get("tab")?.catalog).toBe(catalog);
        expect(sessions.get("tab")?.catalogFailure).toBeNull();
        await sessions.next("tab", { ...selection, level: 2 });
        expect(sessions.get("tab")?.failure?.operation).toBe("next");
        await sessions.retry("tab");
        expect(fake.endgameNextExercise).toHaveBeenLastCalledWith(
            { ...selection, level: 2 },
            expect.any(Array),
        );
        expect(sessions.get("tab")?.phase).toBe("playing");
    });
});

describe("selection", () => {
    const stored: StoredEndgameSelection = {
        family: "kingPawnKing",
        role: "defender",
        technique: "pawnHold",
        level: 1,
        colour: "black",
    };

    test("a stored selection the catalogue offers is used as it is", () => {
        expect(effectiveSelection(stored, catalog)).toEqual({ ...stored });
    });

    test("entries the catalogue lacks fall back without changing the stored value", () => {
        const unknown = { ...stored, family: "rookPawnRook", technique: "lucena", level: 2 };
        const copy = structuredClone(unknown);
        expect(effectiveSelection(unknown, catalog)).toEqual({
            family: "kingPawnKing",
            role: "defender",
            technique: null,
            level: null,
            colour: "black",
        });
        expect(unknown).toEqual(copy);
        // A role the family lacks falls back to its first role.
        expect(effectiveSelection({ ...stored, family: "bishopKnightMate" }, catalog)?.role).toBe(
            "attacker",
        );
        expect(effectiveSelection(stored, { families: [] })).toBeNull();
    });

    test("the stored form is bounded identifiers, not today's catalogue", () => {
        expect(
            endgameSelectionSchema.safeParse({ ...stored, family: "someLaterFamily" }).success,
        ).toBe(true);
        expect(endgameSelectionSchema.safeParse({ ...stored, family: "" }).success).toBe(false);
        expect(
            endgameSelectionSchema.safeParse({ ...stored, family: "x".repeat(65) }).success,
        ).toBe(false);
        expect(endgameSelectionSchema.safeParse({ ...stored, colour: "green" }).success).toBe(
            false,
        );
    });

    test("level counts add up over techniques", () => {
        expect(levelCounts([{ levels: [1, 2, 3] }, { levels: [4, 5] }])).toEqual([5, 7, 3]);
    });
});

/** A clock the test moves by hand, and pauses it releases one at a time. */
function manualTiming(delay: number) {
    let clock = 0;
    const pauses: { milliseconds: number; release: () => void }[] = [];
    const timing: ReplyTiming = {
        delay: () => delay,
        now: () => clock,
        wait: (milliseconds) =>
            new Promise<void>((release) => {
                pauses.push({ milliseconds, release });
            }),
    };
    return {
        timing,
        pauses,
        advance: (milliseconds: number) => {
            clock += milliseconds;
        },
    };
}

describe("reply pause", () => {
    test("Studio's reply waits out the pause, which counts from the trainee's move", async () => {
        const fake = api();
        const pending = deferred<EndgameJudgement>();
        fake.endgameJudgeMove.mockReturnValueOnce(pending.promise);
        const { timing, pauses, advance } = manualTiming(700);
        const sessions = createEndgameSessions(fake, timing);
        await sessions.next("tab", selection);
        sessions.play("tab", "e1d2");
        advance(200);
        pending.resolve({ kind: "continue", reply: "e8d7" });
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("replying"));
        expect(pauses.map((pause) => pause.milliseconds)).toEqual([500]);
        // The trainee's move is on the board; the reply is not yet.
        expect(sessions.get("tab")?.moves).toEqual(["e1d2"]);
        sessions.play("tab", "d2d3");
        expect(fake.endgameJudgeMove).toHaveBeenCalledTimes(1);
        pauses[0]!.release();
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        expect(sessions.get("tab")?.moves).toEqual(["e1d2", "e8d7"]);
    });

    test("a judgement slower than the pause shows the reply at once", async () => {
        const fake = api();
        const pending = deferred<EndgameJudgement>();
        fake.endgameJudgeMove.mockReturnValueOnce(pending.promise);
        const { timing, pauses, advance } = manualTiming(700);
        const sessions = createEndgameSessions(fake, timing);
        await sessions.next("tab", selection);
        sessions.play("tab", "e1d2");
        advance(900);
        pending.resolve({ kind: "continue", reply: "e8d7" });
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        expect(pauses).toEqual([]);
        expect(sessions.get("tab")?.moves).toEqual(["e1d2", "e8d7"]);
    });

    test("a solving reply also waits, and a thrown move is shown without a pause", async () => {
        const fake = api();
        fake.endgameJudgeMove
            .mockResolvedValueOnce({ kind: "thrown", reason: "winLost", correctMove: "e1d2" })
            .mockResolvedValueOnce({ kind: "secured", reason: "checkmate", reply: "e8e7" });
        const { timing, pauses } = manualTiming(700);
        const sessions = createEndgameSessions(fake, timing);
        await sessions.next("tab", selection);
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        expect(pauses).toEqual([]);
        sessions.takeBack("tab");
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("replying"));
        pauses[0]!.release();
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        expect(sessions.get("tab")?.moves).toEqual(["e1d2", "e8e7"]);
    });

    test("a move that solves without a reply is shown without a pause", async () => {
        const fake = api();
        fake.endgameJudgeMove.mockResolvedValueOnce({
            kind: "secured",
            reason: "materialChanged",
            reply: null,
        });
        const { timing, pauses } = manualTiming(700);
        const sessions = createEndgameSessions(fake, timing);
        await sessions.next("tab", selection);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        expect(pauses).toEqual([]);
    });

    test("a new position or a closed tab during the pause drops the reply", async () => {
        const { timing, pauses } = manualTiming(700);
        const sessions = createEndgameSessions(api(), timing);
        await sessions.next("tab", selection);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("replying"));
        await sessions.next("tab", { ...selection, level: 2 });
        pauses[0]!.release();
        await Promise.resolve();
        await Promise.resolve();
        expect(sessions.get("tab")).toMatchObject({ phase: "playing", moves: [] });

        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("replying"));
        sessions.remove("tab");
        pauses[1]!.release();
        await Promise.resolve();
        expect(sessions.get("tab")).toBeUndefined();
    });
});

describe("selection changes", () => {
    /** A session with a freshly set-up exercise, changed by `patch`. */
    function session(patch: Partial<EndgameSession>): EndgameSession {
        return {
            ...initialSession(),
            catalog,
            phase: "playing",
            requested: selection,
            exercise: {
                fen: PAWN_WIN,
                trainee: "white",
                family: "kingPawnKing",
                role: "attacker",
                technique: "pawnWin",
                level: 1,
            },
            ...patch,
        };
    }

    test("a changed selection replaces an exercise not yet started at once", async () => {
        const { sessions, fake } = await started();
        const hard = { ...selection, level: 2 };
        await sessions.select("tab", hard, true);
        expect(fake.endgameNextExercise).toHaveBeenLastCalledWith(hard, expect.any(Array));
        expect(sessions.get("tab")).toMatchObject({ requested: hard, offer: null });
        // The selection the exercise was asked with changes nothing.
        await sessions.select("tab", hard, true);
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(2);
    });

    test("after the trainee moved, a change asks first, every time it is made", async () => {
        const { sessions, fake } = await started();
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        const easy = { ...selection, level: 0 };
        const hard = { ...selection, level: 2 };
        await sessions.select("tab", easy, true);
        expect(sessions.get("tab")?.offer).toEqual(easy);
        sessions.keepPlaying("tab");
        expect(sessions.get("tab")?.offer).toBeNull();
        await sessions.select("tab", hard, true);
        await sessions.select("tab", easy, true);
        // The declined selection is asked for again once it is chosen again.
        expect(sessions.get("tab")?.offer).toEqual(easy);
        // Back to the exercise's own selection, the question goes.
        await sessions.select("tab", selection, true);
        expect(sessions.get("tab")?.offer).toBeNull();
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(1);
        // New position clears the question and counts the started position as not solved.
        await sessions.select("tab", hard, true);
        await sessions.next("tab", hard);
        expect(sessions.get("tab")).toMatchObject({ offer: null, requested: hard });
        expect(sessions.get("tab")?.results.notSolved).toBe(1);
    });

    test("a family whose tables are not here starts nothing and asks nothing", async () => {
        const { sessions, fake } = await started();
        await sessions.select("tab", { ...selection, family: "rookPawnRook" }, false);
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(1);
        expect(sessions.get("tab")).toMatchObject({ offer: null, requested: selection });
        // Without a position on the board a ready change loads one at once (sheet row 61).
        const idle = createEndgameSessions(fake);
        await idle.loadCatalog("tab");
        await idle.select("tab", { ...selection, level: 2 }, true);
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(2);
        expect(idle.get("tab")).toMatchObject({ offer: null, phase: "playing" });
    });

    test("an opened tab sets up its first position once, and only when the tables are here", async () => {
        const fake = api();
        const sessions = createEndgameSessions(fake, undefined, undefined, fakeRecords());
        // A tab whose session does not exist yet, or was closed, asks for nothing.
        await sessions.open("tab", selection, true);
        expect(fake.endgameNextExercise).not.toHaveBeenCalled();
        await sessions.loadCatalog("tab");
        // Without the family's tables the board stays empty and the download is offered.
        await sessions.open("tab", { ...selection, family: "rookPawnRook" }, false);
        expect(fake.endgameNextExercise).not.toHaveBeenCalled();
        expect(sessions.get("tab")).toMatchObject({ phase: "idle", requested: null });
        // The first ready selection sets up a position.
        const opening = sessions.open("tab", selection, true);
        // A second call while it loads, as a re-render makes it, asks nothing more.
        await sessions.open("tab", selection, true);
        await opening;
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(1);
        expect(sessions.get("tab")).toMatchObject({ phase: "playing", requested: selection });
        // Once a position was asked for, opening again never replaces it.
        await sessions.open("tab", { ...selection, level: 2 }, true);
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(1);
    });

    test("an opened tab whose first request failed waits for the retry", async () => {
        const fake = api();
        fake.endgameNextExercise.mockRejectedValueOnce(new Error("tables broke"));
        const sessions = createEndgameSessions(fake, undefined, undefined, fakeRecords());
        await sessions.loadCatalog("tab");
        await sessions.open("tab", selection, true);
        expect(sessions.get("tab")?.phase).toBe("failed");
        await sessions.open("tab", selection, true);
        expect(fake.endgameNextExercise).toHaveBeenCalledTimes(1);
    });

    test("a shown move on the first move counts as started", async () => {
        const fake = api();
        fake.endgameJudgeMove.mockResolvedValueOnce({
            kind: "thrown",
            reason: "winLost",
            correctMove: "e1d2",
        });
        const { sessions } = await started(fake);
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        sessions.showMove("tab");
        expect(sessions.get("tab")?.moves).toEqual([]);
        await sessions.select("tab", { ...selection, level: 2 }, true);
        expect(sessions.get("tab")?.offer).toEqual({ ...selection, level: 2 });
        await sessions.next("tab", { ...selection, level: 2 });
        expect(sessions.get("tab")?.results.notSolved).toBe(1);
    });

    test("the question shows only for a running, started exercise and the changed selection", () => {
        const hard = { ...selection, level: 2 };
        const asked = session({ moves: ["e1d2", "e8d7"], offer: hard });
        expect(asksToSwitch(asked, hard)).toBe(true);
        // Another tab changed the shared stored selection: not this tab's question.
        expect(asksToSwitch(asked, { ...hard, colour: "black" })).toBe(false);
        expect(asksToSwitch(asked, null)).toBe(false);
        // Solved, thrown or gone after the question was raised: nothing left to switch from.
        expect(asksToSwitch({ ...asked, phase: "secured" }, hard)).toBe(false);
        expect(asksToSwitch({ ...asked, phase: "thrown" }, hard)).toBe(false);
        expect(asksToSwitch({ ...asked, exercise: null, phase: "idle" }, hard)).toBe(false);
        expect(asksToSwitch({ ...asked, offer: null }, hard)).toBe(false);
    });

    test("an unplayed, finished or loading exercise is replaced at once", () => {
        expect(replacesAtOnce(session({}))).toBe(true);
        expect(replacesAtOnce(session({ moves: ["e1d2", "e8d7"], phase: "secured" }))).toBe(true);
        expect(replacesAtOnce(session({ moves: ["e2e4"], phase: "thrown" }))).toBe(true);
        expect(replacesAtOnce(session({ exercise: null, phase: "loading" }))).toBe(true);
        expect(
            replacesAtOnce(
                session({
                    exercise: null,
                    phase: "failed",
                    failure: { operation: "next", category: "unexpected" },
                }),
            ),
        ).toBe(true);
    });

    test("a position the trainee has started, or no position at all, is not replaced", () => {
        for (const phase of ["playing", "judging", "replying"] as const)
            expect(replacesAtOnce(session({ moves: ["e1d2"], phase }))).toBe(false);
        expect(replacesAtOnce(session({ shownMove: true }))).toBe(false);
        expect(replacesAtOnce(session({ tookBack: true }))).toBe(false);
        expect(
            replacesAtOnce(
                session({
                    moves: ["e1d2"],
                    phase: "failed",
                    failure: { operation: "judge", category: "unexpected" },
                }),
            ),
        ).toBe(false);
        expect(replacesAtOnce(session({ exercise: null, phase: "idle", requested: null }))).toBe(
            false,
        );
    });

    test("the requested selection is kept for the exercise and its retry", async () => {
        const fake = api();
        fake.endgameNextExercise.mockRejectedValueOnce(new Error("boom"));
        const sessions = createEndgameSessions(fake, undefined, undefined, fakeRecords());
        const hard = { ...selection, level: 2 };
        await sessions.next("tab", hard);
        expect(sessions.get("tab")).toMatchObject({ phase: "failed", requested: hard });
        await sessions.retry("tab");
        expect(fake.endgameNextExercise).toHaveBeenLastCalledWith(hard, expect.any(Array));
        expect(sessions.get("tab")?.phase).toBe("playing");
        expect(sameSelection(hard, { ...hard })).toBe(true);
        expect(sameSelection(hard, selection)).toBe(false);
        expect(sameSelection(selection, { ...selection, colour: "random" })).toBe(false);
    });
});

describe("move sounds", () => {
    test("the trainee's move and Studio's reply sound when each enters the line", async () => {
        const fake = api();
        fake.endgameJudgeMove.mockResolvedValueOnce({ kind: "continue", reply: "e8d7" });
        const { timing, pauses } = manualTiming(700);
        const moveSound = vi.fn();
        const sessions = createEndgameSessions(fake, timing, moveSound);
        await sessions.next("tab", selection);
        expect(moveSound).not.toHaveBeenCalled();
        sessions.play("tab", "e1d2");
        expect(moveSound.mock.calls).toEqual([["Kd2"]]);
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("replying"));
        expect(moveSound).toHaveBeenCalledTimes(1);
        pauses[0]!.release();
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("playing"));
        expect(moveSound.mock.calls).toEqual([["Kd2"], ["Kd7"]]);
    });

    test("a solving reply sounds; a thrown move sounds once and no reply follows", async () => {
        const fake = api();
        fake.endgameJudgeMove
            .mockResolvedValueOnce({ kind: "secured", reason: "materialChanged", reply: "e8d7" })
            .mockResolvedValueOnce({ kind: "thrown", reason: "winLost", correctMove: "e1d2" });
        const moveSound = vi.fn();
        const sessions = createEndgameSessions(fake, undefined, moveSound);
        await sessions.next("tab", selection);
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("secured"));
        expect(moveSound.mock.calls).toEqual([["Kd2"], ["Kd7"]]);
        moveSound.mockClear();
        await sessions.next("tab", selection);
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        expect(moveSound.mock.calls).toEqual([["e4"]]);
    });

    test("take-back, a shown move, a new position and a retried judgement stay silent", async () => {
        const fake = api();
        fake.endgameJudgeMove
            .mockResolvedValueOnce({ kind: "thrown", reason: "winLost", correctMove: "e1d2" })
            .mockResolvedValueOnce({ kind: "thrown", reason: "winLost", correctMove: "e1d2" })
            .mockRejectedValueOnce(new Error("probe failed"))
            .mockResolvedValueOnce({ kind: "secured", reason: "checkmate", reply: null });
        const moveSound = vi.fn();
        const sessions = createEndgameSessions(fake, undefined, moveSound);
        await sessions.next("tab", selection);
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        moveSound.mockClear();
        sessions.takeBack("tab");
        expect(moveSound).not.toHaveBeenCalled();
        sessions.play("tab", "e2e4");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("thrown"));
        moveSound.mockClear();
        sessions.showMove("tab");
        expect(moveSound).not.toHaveBeenCalled();
        sessions.play("tab", "e1d2");
        await vi.waitFor(() => expect(sessions.get("tab")?.phase).toBe("failed"));
        moveSound.mockClear();
        await sessions.retry("tab");
        expect(sessions.get("tab")?.phase).toBe("secured");
        await sessions.next("tab", selection);
        expect(moveSound).not.toHaveBeenCalled();
    });
});
