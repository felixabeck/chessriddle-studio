// The atoms load first, as in the app: tab families register while they initialise.
import "./atoms";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createStore } from "jotai";
import type { AccountStatus, CoordinatesSubmission, PracticeSessionStart } from "@/bindings";
import type { CoordinateSquare } from "./coordinateSquares";
import {
    CHOICE_REARM_MS,
    type CoordinatesRoundConfig,
    FLASH_MS,
    REVEAL_MS,
    coordinatesBoardFen,
    coordinatesSettingsSchema,
    createCoordinatesSessions,
    roundConfig,
} from "./coordinatesTraining";

const TAB = "tab-1";
const find: CoordinatesRoundConfig = {
    mode: "findSquare",
    side: "white",
    seconds: 30,
    showCoordinates: true,
    showPieces: true,
};
const name: CoordinatesRoundConfig = { ...find, mode: "nameSquare" };
const unlimited: CoordinatesRoundConfig = { ...find, seconds: null };

const account = (
    findBest: number | null,
    nameBest: number | null,
    handle = "one",
    userId: string | null = `user-${handle}`,
) =>
    ({
        status: "connected",
        account: {
            handle,
            user_id: userId,
            username: "Alex",
            plan: "free",
            tactic_rating: null,
            positional_rating: null,
            visualization_rating: null,
            evaluation_rating: null,
            best_find_square_score: findBest,
            best_name_square_score: nameBest,
        },
        durability_uncertain: false,
    }) satisfies AccountStatus;

function setup() {
    const api = {
        chessriddleAccount: vi
            .fn<() => Promise<AccountStatus>>()
            .mockResolvedValue(account(20, null)),
        chessriddleCoordinatesSubmit: vi
            .fn<(request: CoordinatesSubmission) => Promise<{ newRecord: boolean }>>()
            .mockResolvedValue({ newRecord: false }),
    };
    const recorder = { append: vi.fn().mockResolvedValue(1), end: vi.fn() };
    let ids = 0;
    const today = { now: 1_765_620_000_000 };
    const sessions = createCoordinatesSessions(api, recorder, {
        random: () => 0.3,
        now: () => performance.now(),
        date: () => today.now,
        id: () => `id-${++ids}`,
    });
    const round = () => sessions.get(TAB)!.round!;
    const other = (): CoordinateSquare => (round().target === "a8" ? "b8" : "a8");
    /** Picks `choice` once the names take an answer again. */
    const choose = (choice: CoordinateSquare) => {
        vi.advanceTimersByTime(CHOICE_REARM_MS);
        sessions.choose(TAB, choice);
    };
    return { api, recorder, sessions, round, other, choose, today };
}

beforeEach(() => {
    vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance"],
    });
});
afterEach(() => {
    vi.useRealTimers();
});

describe("finding squares", () => {
    test("a right click scores and asks for another square at once", () => {
        const { sessions, round } = setup();
        sessions.start(TAB, find);
        const first = round().target;
        sessions.click(TAB, first);
        expect(round()).toMatchObject({
            score: 1,
            mistakes: 0,
            wrong: false,
            flash: { square: first, correct: true },
            answer: { correct: true, solution: null, count: 1 },
        });
        expect(round().target).not.toBe(first);
        vi.advanceTimersByTime(FLASH_MS);
        expect(round().flash).toBeNull();
    });

    test("the second wrong click shows the square, and a second later the next one is asked", () => {
        const { sessions, round, other } = setup();
        sessions.start(TAB, find);
        const first = round().target;
        sessions.click(TAB, other());
        expect(round()).toMatchObject({ wrong: true, revealed: false, mistakes: 1 });
        expect(round().answer).toMatchObject({ correct: false, solution: null });
        sessions.click(TAB, other());
        expect(round()).toMatchObject({ target: first, revealed: true, mistakes: 2, score: 0 });
        expect(round().answer).toMatchObject({ correct: false, solution: first });
        // The square counts as missed once, however many clicks it took.
        expect(round().missed).toEqual([first]);
        vi.advanceTimersByTime(REVEAL_MS - 1);
        expect(round().target).toBe(first);
        vi.advanceTimersByTime(1);
        expect(round()).toMatchObject({ wrong: false, revealed: false });
        expect(round().target).not.toBe(first);
        // The wrong clicks of the last square do not count against this one.
        sessions.click(TAB, other());
        expect(round().revealed).toBe(false);
    });

    test("clicking the shown square still scores, and it is not skipped twice", () => {
        const { sessions, round, other } = setup();
        sessions.start(TAB, find);
        sessions.click(TAB, other());
        sessions.click(TAB, other());
        sessions.click(TAB, round().target);
        const next = round().target;
        expect(round().score).toBe(1);
        vi.advanceTimersByTime(REVEAL_MS);
        expect(round().target).toBe(next);
    });

    test("names are no answer here", () => {
        const { sessions, round, choose } = setup();
        sessions.start(TAB, find);
        expect(round().choices).toEqual([]);
        choose(round().target);
        expect(round().score).toBe(0);
    });
});

describe("naming squares", () => {
    test("a right name scores; a wrong one shows the answer for a second and takes no other", () => {
        const { sessions, round, choose } = setup();
        sessions.start(TAB, name);
        choose(round().target);
        expect(round()).toMatchObject({ score: 1, picked: null });
        const asked = round().target;
        const wrong = round().choices.find((choice) => choice !== asked)!;
        choose(wrong);
        expect(round()).toMatchObject({
            target: asked,
            revealed: true,
            picked: wrong,
            mistakes: 1,
        });
        choose(asked);
        expect(round()).toMatchObject({ score: 1, mistakes: 1 });
        vi.advanceTimersByTime(REVEAL_MS);
        expect(round()).toMatchObject({ revealed: false, picked: null });
        expect(round().target).not.toBe(asked);
        expect(round().choices).toContain(round().target);
    });

    test("the second click of a double click is no answer to the next square", () => {
        const { sessions, round, choose } = setup();
        sessions.start(TAB, name);
        choose(round().target);
        sessions.choose(TAB, round().choices.find((choice) => choice !== round().target)!);
        expect(round()).toMatchObject({ score: 1, mistakes: 0 });
        sessions.click(TAB, round().target);
        expect(round().score).toBe(1);
    });
});

describe("the end of a round", () => {
    test("a 30-second round ends by itself, is kept for the Coach and saved on the account", async () => {
        const { api, recorder, sessions, round, other } = setup();
        await sessions.refresh(TAB);
        expect(sessions.get(TAB)!.best).toEqual({ findSquare: 20, nameSquare: null });
        sessions.start(TAB, find);
        expect(round().clock).toBe(30);
        const missed = round().target;
        sessions.click(TAB, other());
        sessions.click(TAB, missed);
        vi.advanceTimersByTime(20_000);
        expect(round().clock).toBe(10);
        api.chessriddleCoordinatesSubmit.mockResolvedValueOnce({ newRecord: true });
        await vi.advanceTimersByTimeAsync(10_000);
        expect(sessions.get(TAB)).toMatchObject({
            round: null,
            saving: false,
            result: { timed: true, score: 1, mistakes: 1, newRecord: true },
            // The website compares with its own best; the higher one stays shown.
            best: { findSquare: 20, nameSquare: null },
        });
        expect(api.chessriddleCoordinatesSubmit).toHaveBeenCalledExactlyOnceWith({
            mode: "findSquare",
            score: 1,
            attemptId: "id-1",
            finishedAt: 1_765_620_000_000,
        });
        expect(recorder.append).toHaveBeenCalledExactlyOnceWith(
            { id: "id-2", surface: "coordinates", subject: "Coordinates" },
            expect.objectContaining({
                exercise: "findSquare",
                result: "finished",
                responseMs: 30_000,
                at: 1_765_620_000_000,
                round: { ...find, score: 1, mistakes: 1, missed: [missed] },
            }),
        );
    });

    test("an answer after the deadline ends the round instead of scoring", () => {
        const { sessions, round } = setup();
        let time = 0;
        const late = createCoordinatesSessions(
            {
                chessriddleAccount: vi.fn(),
                chessriddleCoordinatesSubmit: vi.fn().mockResolvedValue({ newRecord: false }),
            },
            { append: vi.fn().mockResolvedValue(1), end: vi.fn() },
            { random: () => 0.3, now: () => time, date: () => 1, id: () => "id" },
        );
        late.start(TAB, find);
        late.click(TAB, late.get(TAB)!.round!.target);
        // A hidden window runs no timers, so only the click can notice the time.
        time = 30_000;
        late.click(TAB, late.get(TAB)!.round!.target);
        expect(late.get(TAB)).toMatchObject({ round: null, result: { score: 1 } });
        sessions.start(TAB, find);
        expect(round().score).toBe(0);
        late.remove(TAB);
    });

    test("a round without a limit counts up, ends with Stop and is not an account's round", async () => {
        const { api, recorder, sessions, round } = setup();
        sessions.start(TAB, unlimited);
        vi.advanceTimersByTime(95_000);
        expect(round().clock).toBe(95);
        sessions.click(TAB, round().target);
        sessions.stop(TAB);
        expect(sessions.get(TAB)!.result).toMatchObject({
            timed: false,
            score: 1,
            attemptId: null,
        });
        expect(recorder.append.mock.calls[0]![1]).toMatchObject({
            responseMs: 95_000,
            round: { seconds: null },
        });
        expect(api.chessriddleCoordinatesSubmit).not.toHaveBeenCalled();
    });

    test("a training plan's round of another length is not an account's round either", async () => {
        const { api, recorder, sessions, round } = setup();
        sessions.start(TAB, { ...find, seconds: 60 });
        sessions.click(TAB, round().target);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(recorder.append).toHaveBeenCalledOnce();
        expect(api.chessriddleCoordinatesSubmit).not.toHaveBeenCalled();
    });

    test.each(["abort", "leave"] as const)("%s throws a timed round away", async (way) => {
        const { api, recorder, sessions, round } = setup();
        sessions.start(TAB, find);
        sessions.click(TAB, round().target);
        sessions[way](TAB);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(sessions.get(TAB)).toMatchObject({ round: null, result: null });
        expect(recorder.append).not.toHaveBeenCalled();
        expect(api.chessriddleCoordinatesSubmit).not.toHaveBeenCalled();
    });

    test("leaving the tab ends a round without a limit as Stop does", () => {
        const { recorder, sessions, round } = setup();
        sessions.start(TAB, unlimited);
        sessions.click(TAB, round().target);
        sessions.leave(TAB);
        expect(sessions.get(TAB)!.result).toMatchObject({ score: 1 });
        expect(recorder.append).toHaveBeenCalledOnce();
    });

    test("a round nobody answered leaves no trace", async () => {
        const { api, recorder, sessions } = setup();
        sessions.start(TAB, find);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(sessions.get(TAB)!.result).toMatchObject({ score: 0, mistakes: 0 });
        expect(recorder.append).not.toHaveBeenCalled();
        expect(api.chessriddleCoordinatesSubmit).not.toHaveBeenCalled();
    });

    test("a round with only wrong answers counts as played", async () => {
        const { api, recorder, sessions, other } = setup();
        sessions.start(TAB, find);
        sessions.click(TAB, other());
        await vi.advanceTimersByTimeAsync(30_000);
        expect(recorder.append.mock.calls[0]![1].round).toMatchObject({ score: 0, mistakes: 1 });
        expect(api.chessriddleCoordinatesSubmit).toHaveBeenCalledOnce();
    });

    test("closing the tab ends its one record for the Coach and every timer", async () => {
        const { recorder, sessions, round } = setup();
        for (let played = 0; played < 2; played++) {
            sessions.start(TAB, unlimited);
            sessions.click(TAB, round().target);
            sessions.stop(TAB);
        }
        expect(new Set(recorder.append.mock.calls.map(([start]) => start.id)).size).toBe(1);
        sessions.start(TAB, find);
        sessions.remove(TAB);
        expect(recorder.end).toHaveBeenCalledExactlyOnceWith(recorder.append.mock.calls[0]![0].id);
        expect(sessions.get(TAB)).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });

    test("a round of another day opens another record, one of a training session never does", () => {
        const { recorder, sessions, round, today } = setup();
        const play = (record: PracticeSessionStart | null = null) => {
            sessions.start(TAB, unlimited, record);
            sessions.click(TAB, round().target);
            sessions.stop(TAB);
            return recorder.append.mock.calls.at(-1)![0].id;
        };
        const nextDay = () => (today.now += 24 * 3_600_000);
        const first = play();
        nextDay();
        const second = play();
        expect(second).not.toBe(first);
        expect(recorder.end).toHaveBeenCalledExactlyOnceWith(first);
        sessions.endRecord(TAB);
        recorder.end.mockClear();

        const run = { id: "run-7", surface: "chessriddle", subject: "Quickstart" } as const;
        expect(play(run)).toBe("run-7");
        nextDay();
        expect(play(run)).toBe("run-7");
        expect(recorder.end).not.toHaveBeenCalled();
    });
});

describe("the account", () => {
    async function playRound(context: ReturnType<typeof setup>) {
        context.sessions.start(TAB, find);
        context.sessions.click(TAB, context.round().target);
        await vi.advanceTimersByTimeAsync(30_000);
    }

    test("a round it did not take waits for Retry under the same id", async () => {
        const context = setup();
        const { api, sessions } = context;
        api.chessriddleCoordinatesSubmit
            .mockRejectedValueOnce("network")
            .mockRejectedValueOnce("updateRequired");
        await playRound(context);
        await playRound(context);
        expect(sessions.get(TAB)).toMatchObject({ saving: false, saveError: "updateRequired" });
        expect(sessions.get(TAB)!.unsaved).toHaveLength(2);
        const sent = api.chessriddleCoordinatesSubmit.mock.calls.map(([request]) => request);
        await sessions.retry(TAB);
        expect(sessions.get(TAB)).toMatchObject({ unsaved: [], saveError: null });
        expect(
            api.chessriddleCoordinatesSubmit.mock.calls.slice(2).map(([request]) => request),
        ).toEqual(sent);
    });

    test.each([
        ["notConnected", true],
        ["unavailable", false],
        ["invalidRequest", false],
    ] as const)("%s is no failed save", async (code, disconnected) => {
        const context = setup();
        context.api.chessriddleCoordinatesSubmit.mockRejectedValue(code);
        await playRound(context);
        expect(context.sessions.get(TAB)).toMatchObject({
            disconnected,
            unsaved: [],
            saveError: null,
            result: { score: 1, newRecord: false },
        });
    });

    test("only the answer of the newest account read counts", async () => {
        const { api, sessions } = setup();
        let answerFirst!: (status: AccountStatus) => void;
        api.chessriddleAccount.mockReturnValueOnce(
            new Promise((resolve) => {
                answerFirst = resolve;
            }),
        );
        const first = sessions.refresh(TAB);
        await sessions.refresh(TAB);
        answerFirst({ status: "disconnected" });
        await first;
        expect(sessions.get(TAB)).toMatchObject({ disconnected: false, best: { findSquare: 20 } });
        // A read that failed on the way leaves the scores as they are.
        api.chessriddleAccount.mockResolvedValue({ status: "statusUnreadable", error: "network" });
        await sessions.refresh(TAB);
        expect(sessions.get(TAB)!.best.findSquare).toBe(20);
    });

    test("a late answer marks no other round as the record and never lowers the best", async () => {
        const context = setup();
        const { api, sessions, round } = context;
        let answerFirst!: (saved: { newRecord: boolean }) => void;
        api.chessriddleCoordinatesSubmit
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    answerFirst = resolve;
                }),
            )
            .mockResolvedValueOnce({ newRecord: true });
        await playRound(context);
        sessions.start(TAB, find);
        for (let click = 0; click < 2; click++) sessions.click(TAB, round().target);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(sessions.get(TAB)!.best.findSquare).toBe(2);
        await playRound(context);
        answerFirst({ newRecord: true });
        await vi.advanceTimersByTimeAsync(0);
        expect(sessions.get(TAB)).toMatchObject({
            best: { findSquare: 2 },
            result: { score: 1, newRecord: false },
        });
    });

    test("Retry stops at the first failure and keeps the other rounds", async () => {
        const context = setup();
        const { api, sessions } = context;
        api.chessriddleCoordinatesSubmit.mockRejectedValue("network");
        await playRound(context);
        await playRound(context);
        await sessions.retry(TAB);
        expect(api.chessriddleCoordinatesSubmit).toHaveBeenCalledTimes(3);
        expect(sessions.get(TAB)!.unsaved).toHaveLength(2);
        // Only the tab, closed while the first round is on its way, stops the second one now.
        api.chessriddleCoordinatesSubmit.mockImplementation(async () => {
            sessions.remove(TAB);
            return { newRecord: false };
        });
        await sessions.retry(TAB);
        expect(api.chessriddleCoordinatesSubmit).toHaveBeenCalledTimes(4);
    });

    describe("Retry with the rounds of a known account", () => {
        /** Two rounds of account "one" that it did not take. */
        async function unsavedRounds() {
            const context = setup();
            const { api, sessions } = context;
            await sessions.refresh(TAB);
            api.chessriddleCoordinatesSubmit
                .mockRejectedValueOnce("invalidGrant")
                .mockRejectedValueOnce("network");
            await playRound(context);
            await playRound(context);
            expect(sessions.get(TAB)!.unsaved).toHaveLength(2);
            const sent = () =>
                api.chessriddleCoordinatesSubmit.mock.calls.map(([request]) => request);
            return { ...context, sent, first: sent() };
        }

        test("sends each under its own id once that account is back under a new handle", async () => {
            const { api, sessions, sent, first } = await unsavedRounds();
            api.chessriddleAccount.mockResolvedValue(account(20, null, "new", "user-one"));
            await sessions.retry(TAB);
            expect(sent().slice(2)).toEqual(first);
            expect(sessions.get(TAB)).toMatchObject({ unsaved: [], saveError: null });
        });

        test.each([
            ["another account", account(null, null, "two"), "ownerNotConnected"],
            ["an account without an id", account(null, null, "one", null), "ownerNotConnected"],
            ["no account", { status: "disconnected" }, "ownerNotConnected"],
            ["a session that has ended", { status: "reconnectNeeded" }, "ownerNotConnected"],
            ["an unreadable one", { status: "statusUnreadable", error: "server" }, "server"],
        ] satisfies [string, AccountStatus, string][])(
            "sends nothing to %s and keeps them",
            async (_, status, saveError) => {
                const { api, sessions, sent } = await unsavedRounds();
                api.chessriddleAccount.mockResolvedValue(status);
                await sessions.retry(TAB);
                expect(sent()).toHaveLength(2);
                expect(sessions.get(TAB)!.unsaved).toHaveLength(2);
                expect(sessions.get(TAB)!.saveError).toBe(saveError);
            },
        );

        test("sends nothing when the account cannot be asked for", async () => {
            const { api, sessions, sent } = await unsavedRounds();
            api.chessriddleAccount.mockRejectedValue("busy");
            await sessions.retry(TAB);
            expect(sent()).toHaveLength(2);
            expect(sessions.get(TAB)!.saveError).toBe("busy");
        });

        test("sends nothing when the tab closes while the account is read", async () => {
            const { api, sessions, sent } = await unsavedRounds();
            api.chessriddleAccount.mockImplementation(async () => {
                sessions.remove(TAB);
                return account(20, null);
            });
            await sessions.retry(TAB);
            expect(sent()).toHaveLength(2);
        });

        test("sends the connected account's own rounds and keeps the others", async () => {
            const context = await unsavedRounds();
            const { api, sessions, sent, first } = context;
            api.chessriddleAccount.mockResolvedValue(account(null, null, "two"));
            await sessions.refresh(TAB);
            api.chessriddleCoordinatesSubmit.mockRejectedValueOnce("network");
            await playRound(context);
            await sessions.retry(TAB);
            expect(sent()).toHaveLength(4);
            expect(sent()[3]).toEqual(sent()[2]);
            expect(sessions.get(TAB)!.unsaved.map(({ submission }) => submission)).toEqual(first);
            expect(sessions.get(TAB)!.saveError).toBe("ownerNotConnected");
        });

        test("a round played while the account could not be read is sent as before", async () => {
            const context = setup();
            const { api, sessions } = context;
            await sessions.refresh(TAB);
            api.chessriddleAccount.mockResolvedValue({
                status: "statusUnreadable",
                error: "network",
            });
            await sessions.refresh(TAB);
            api.chessriddleCoordinatesSubmit.mockRejectedValueOnce("network");
            await playRound(context);
            await sessions.retry(TAB);
            expect(api.chessriddleCoordinatesSubmit).toHaveBeenCalledTimes(2);
            expect(sessions.get(TAB)!.unsaved).toEqual([]);
        });
    });

    test("a record set while the account is read stays; another account's does not", async () => {
        const { api, sessions, round } = setup();
        let answer!: (status: AccountStatus) => void;
        api.chessriddleAccount.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            }),
        );
        const reading = sessions.refresh(TAB);
        api.chessriddleCoordinatesSubmit.mockResolvedValue({ newRecord: true });
        sessions.start(TAB, name);
        vi.advanceTimersByTime(CHOICE_REARM_MS);
        sessions.choose(TAB, round().target);
        await vi.advanceTimersByTimeAsync(30_000);
        answer(account(20, null));
        await reading;
        expect(sessions.get(TAB)!.best).toEqual({ findSquare: 20, nameSquare: 1 });
        api.chessriddleAccount.mockResolvedValue(account(null, null, "two"));
        await sessions.refresh(TAB);
        expect(sessions.get(TAB)!.best).toEqual({ findSquare: null, nameSquare: null });
        api.chessriddleAccount.mockResolvedValue({ status: "disconnected" });
        await sessions.refresh(TAB);
        expect(sessions.get(TAB)!.disconnected).toBe(true);
    });

    test("an account that cannot be read changes nothing", async () => {
        const { api, sessions } = setup();
        api.chessriddleAccount.mockRejectedValue("network");
        await sessions.refresh(TAB);
        expect(sessions.get(TAB)).toMatchObject({ disconnected: false, saveError: null });
    });

    test("an account read that ends after the tab closed brings nothing back", async () => {
        const { sessions } = setup();
        const reading = sessions.refresh(TAB);
        sessions.remove(TAB);
        await reading;
        expect(sessions.get(TAB)).toBeUndefined();
    });
});

test("a training session's rounds go into its record, which it ends itself", () => {
    const { recorder, sessions, round } = setup();
    const record = {
        id: "run-7",
        surface: "chessriddle",
        subject: "ChessRiddle training session, saved plan",
    } as const;
    const play = (into?: typeof record) => {
        sessions.start(TAB, find, into);
        sessions.click(TAB, round().target);
        vi.advanceTimersByTime(31_000);
    };
    play(record);
    expect(sessions.get(TAB)!.result).not.toBeNull();
    sessions.clearResult(TAB);
    expect(sessions.get(TAB)!.result).toBeNull();
    sessions.endRecord(TAB);
    const [first] = recorder.append.mock.calls[0]!;
    expect(first).toEqual(record);
    expect(recorder.end).toHaveBeenCalledExactlyOnceWith(first.id);
    play();
    const [second] = recorder.append.mock.calls[1]!;
    expect(second.id).not.toBe(first.id);
    expect(second).toMatchObject({ surface: "coordinates", subject: "Coordinates" });
});

test("the last choices are there from the first read on", async () => {
    const stored = {
        mode: "nameSquare",
        side: "black",
        timed: false,
        showCoordinates: false,
        showPieces: false,
    };
    localStorage.setItem("coordinates-training", JSON.stringify(stored));
    vi.resetModules();
    await import("./atoms");
    const { coordinatesSettingsAtom } = await import("./coordinatesTraining");
    expect(createStore().get(coordinatesSettingsAtom)).toEqual(stored);
    localStorage.clear();
});

test("the stored choices become a round of the website's length or one without a limit", () => {
    const settings = {
        mode: "nameSquare",
        side: "black",
        timed: true,
        showCoordinates: false,
        showPieces: false,
    } as const;
    expect(coordinatesSettingsSchema.safeParse(settings).success).toBe(true);
    expect(coordinatesSettingsSchema.safeParse({ ...settings, side: "random" }).success).toBe(
        false,
    );
    expect(roundConfig(settings)).toEqual({
        mode: "nameSquare",
        side: "black",
        seconds: 30,
        showCoordinates: false,
        showPieces: false,
    });
    expect(roundConfig({ ...settings, timed: false }).seconds).toBeNull();
    expect(coordinatesBoardFen(false)).toBe("8/8/8/8/8/8/8/8");
});
