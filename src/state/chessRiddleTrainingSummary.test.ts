import { expect, test, vi } from "vitest";
import type { AccountStatus, TrainingVerdict } from "@/bindings";
import { createTrainingSummaryStore, trainingRating } from "./chessRiddleTrainingSummary";

const verdict: TrainingVerdict = {
    isCorrect: true,
    tooShort: false,
    ratingChange: 8,
    playerRating: 1508,
    puzzleRating: 1500,
    rated: true,
    ratingPending: false,
    feedback: { code: "correct" },
    correctVariation: [],
    incorrectMove: null,
    correctMove: null,
    incorrectMovePath: null,
};
const rated = (rating: number | null, change = 0, ratedAttempts = 0) => ({
    ratedAttempts,
    change,
    rating,
});
const ratings = (
    tactic: ReturnType<typeof rated>,
    positional = rated(null),
    visualization = rated(null),
    evaluation = rated(null),
) => ({
    tactic,
    positional,
    visualization,
    evaluation,
});
test("summary counts finished attempts and rated deltas across consumers and resets with account identity", async () => {
    const api = vi.fn().mockResolvedValue({
        status: "connected",
        account: { handle: "one", tactic_rating: 1500, positional_rating: null },
        durability_uncertain: false,
    });
    const store = createTrainingSummaryStore(api);
    const one = vi.fn();
    const two = vi.fn();
    const stopOne = store.subscribe(one);
    const stopTwo = store.subscribe(two);
    await Promise.all([store.load(), store.load()]);
    expect(api).toHaveBeenCalledOnce();
    expect(store.get().ratings.tactic.rating).toBe(1500);
    store.record({ ...verdict, tooShort: true }, "tactic");
    expect(store.get().attempts).toBe(0);
    store.record(verdict, "tactic");
    store.record(
        {
            ...verdict,
            isCorrect: false,
            rated: false,
            ratingChange: -20,
            playerRating: null,
        },
        "tactic",
    );
    expect(store.get()).toEqual({
        handle: "one",
        attempts: 2,
        correct: 1,
        ratings: ratings(rated(1500, 8, 1)),
        error: null,
        loading: false,
    });
    store.accept({
        status: "connected",
        account: {
            handle: "one",
            username: "Renamed",
            plan: "gold",
            tactic_rating: 1400,
            positional_rating: null,
            visualization_rating: null,
            evaluation_rating: null,
            best_find_square_score: null,
            best_name_square_score: null,
        },
        durability_uncertain: false,
    });
    expect(store.get().ratings.tactic.rating).toBe(1400);
    store.accept({
        status: "connected",
        account: {
            handle: "two",
            username: "Other",
            plan: "free",
            tactic_rating: 1700,
            positional_rating: null,
            visualization_rating: null,
            evaluation_rating: null,
            best_find_square_score: null,
            best_name_square_score: null,
        },
        durability_uncertain: false,
    });
    expect(store.get()).toEqual({
        handle: "two",
        attempts: 0,
        correct: 0,
        ratings: ratings(rated(1700)),
        error: null,
        loading: false,
    });
    store.accept({ status: "disconnected" });
    expect(store.get()).toEqual({
        handle: null,
        attempts: 0,
        correct: 0,
        ratings: ratings(rated(null)),
        error: null,
        loading: false,
    });
    expect(one.mock.calls.length).toBe(two.mock.calls.length);
    stopOne();
    stopTwo();
});

test("a zero rating change appears only after a finished rated attempt", () => {
    const store = createTrainingSummaryStore(vi.fn());
    store.record({ ...verdict, rated: false, ratingChange: 0 }, "tactic");
    expect(store.get().ratings.tactic.ratedAttempts).toBe(0);
    store.record({ ...verdict, tooShort: true, ratingChange: 0 }, "tactic");
    expect(store.get().ratings.tactic.ratedAttempts).toBe(0);
    store.record({ ...verdict, ratingChange: 0 }, "tactic");
    expect(store.get().ratings.tactic.ratedAttempts).toBe(1);
    expect(store.get().ratings.tactic.change).toBe(0);
});

test("a positional verdict changes only the positional rating, which the profile seeds", async () => {
    const store = createTrainingSummaryStore(
        vi.fn().mockResolvedValue({
            status: "connected",
            account: { handle: "one", tactic_rating: 1500, positional_rating: 1320 },
            durability_uncertain: false,
        }),
    );
    await store.load();
    expect(store.get().ratings).toEqual(ratings(rated(1500), rated(1320)));
    store.record({ ...verdict, ratingChange: 12, playerRating: 1332 }, "positional");
    expect(store.get()).toMatchObject({
        attempts: 1,
        correct: 1,
        ratings: ratings(rated(1500), rated(1332, 12, 1)),
    });
});

test("the three visualization types share one rating, which the profile seeds", async () => {
    const store = createTrainingSummaryStore(
        vi.fn().mockResolvedValue({
            status: "connected",
            account: { handle: "one", tactic_rating: 1500, visualization_rating: 1210 },
            durability_uncertain: false,
        }),
    );
    await store.load();
    expect(store.get().ratings).toEqual(ratings(rated(1500), rated(null), rated(1210)));
    store.record({ ...verdict, ratingChange: 12, playerRating: 1222 }, "preMoves");
    store.record({ ...verdict, ratingChange: -4, playerRating: 1218 }, "pieceless");
    store.record({ ...verdict, ratingChange: 5, playerRating: 1223 }, "openingBlunder");
    expect(store.get().ratings).toEqual(ratings(rated(1500), rated(null), rated(1223, 13, 3)));
});

test("evaluation puzzles have a rating of their own, which the profile seeds", async () => {
    const store = createTrainingSummaryStore(
        vi.fn().mockResolvedValue({
            status: "connected",
            account: { handle: "one", tactic_rating: 1500, evaluation_rating: 1430 },
            durability_uncertain: false,
        }),
    );
    await store.load();
    store.record({ ...verdict, ratingChange: -6, playerRating: 1424 }, "evaluation");
    expect(store.get().ratings).toEqual(
        ratings(rated(1500), rated(null), rated(null), rated(1424, -6, 1)),
    );
});

test.each(["rejected", "unreadable", "raw"] as const)(
    "a %s profile read retains a typed error and a later load retries successfully",
    async (failure) => {
        const account = vi.fn<() => Promise<AccountStatus>>();
        if (failure === "unreadable")
            account.mockResolvedValueOnce({ status: "statusUnreadable", error: "storage" });
        else account.mockRejectedValueOnce(failure === "raw" ? "private server text" : "network");
        const store = createTrainingSummaryStore(account);
        await store.load();
        expect(store.get()).toMatchObject({
            ratings: ratings(rated(null)),
            loading: false,
            error: failure === "unreadable" ? "storage" : failure === "raw" ? "server" : "network",
        });
        account.mockResolvedValueOnce({
            status: "connected",
            account: {
                handle: "account",
                username: "Player",
                plan: "gold",
                tactic_rating: 1550,
                positional_rating: null,
                visualization_rating: null,
                evaluation_rating: null,
                best_find_square_score: null,
                best_name_square_score: null,
            },
            durability_uncertain: false,
        });
        await store.load();
        expect(account).toHaveBeenCalledTimes(2);
        expect(store.get()).toMatchObject({
            ratings: { tactic: { rating: 1550 } },
            error: null,
            loading: false,
        });
        await store.load();
        expect(account).toHaveBeenCalledTimes(2);
    },
);

test("the first known handle after a failed profile read keeps finished attempts and the verdict rating", async () => {
    const account = vi.fn<() => Promise<AccountStatus>>().mockRejectedValueOnce("network");
    const store = createTrainingSummaryStore(account);
    await store.load();
    expect(store.get()).toMatchObject({ handle: null, error: "network" });
    store.record(verdict, "tactic");
    account.mockResolvedValueOnce({
        status: "connected",
        account: {
            handle: "one",
            username: "Player",
            plan: "gold",
            tactic_rating: 1400,
            positional_rating: null,
            visualization_rating: null,
            evaluation_rating: null,
            best_find_square_score: null,
            best_name_square_score: null,
        },
        durability_uncertain: false,
    });
    await store.load();
    expect(store.get()).toEqual({
        handle: "one",
        attempts: 1,
        correct: 1,
        ratings: ratings(rated(1508, 8, 1)),
        error: null,
        loading: false,
    });
    store.accept({
        status: "connected",
        account: {
            handle: "two",
            username: "Other",
            plan: "free",
            tactic_rating: 1700,
            positional_rating: null,
            visualization_rating: null,
            evaluation_rating: null,
            best_find_square_score: null,
            best_name_square_score: null,
        },
        durability_uncertain: false,
    });
    expect(store.get()).toEqual({
        handle: "two",
        attempts: 0,
        correct: 0,
        ratings: ratings(rated(1700)),
        error: null,
        loading: false,
    });
});

test.each(["disconnect", "replacement"])(
    "a deferred profile rejection after reset leaves the %s summary unchanged",
    async (outcome) => {
        let reject!: (cause: unknown) => void;
        const profile = new Promise<AccountStatus>((_resolve, fail) => {
            reject = fail;
        });
        const store = createTrainingSummaryStore(vi.fn().mockReturnValue(profile));
        const load = store.load();
        store.reset();
        if (outcome === "replacement") {
            store.accept({
                status: "connected",
                account: {
                    handle: "replacement",
                    username: "Other",
                    plan: "free",
                    tactic_rating: 1700,
                    positional_rating: null,
                    visualization_rating: null,
                    evaluation_rating: null,
                    best_find_square_score: null,
                    best_name_square_score: null,
                },
                durability_uncertain: false,
            });
            store.record(verdict, "tactic");
        }
        const replacement = store.get();
        const listener = vi.fn();
        const unsubscribe = store.subscribe(listener);
        reject("network");
        await load;
        expect(store.get()).toBe(replacement);
        expect(store.get().error).toBeNull();
        expect(listener).not.toHaveBeenCalled();
        unsubscribe();
    },
);

test.each([
    ["tactic", "tactic"],
    ["positional", "positional"],
    ["conversion", "positional"],
    ["resistance", "positional"],
    ["pieceless", "visualization"],
    ["evaluation", "evaluation"],
    [null, "tactic"],
] as const)("a %s puzzle counts for the %s rating", (kind, rating) => {
    expect(trainingRating(kind)).toBe(rating);
});
