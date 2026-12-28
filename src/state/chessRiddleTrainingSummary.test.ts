import { expect, test, vi } from "vitest";
import type { AccountStatus } from "@/bindings";
import { connectedAccount, ratedVerdict as verdict } from "@/tests/trainingFixtures";
import { createTrainingSummaryStore, trainingRating } from "./chessRiddleTrainingSummary";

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
        account: {
            handle: "one",
            user_id: "user-one",
            tactic_rating: 1500,
            positional_rating: null,
        },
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
        userId: "user-one",
        attempts: 2,
        correct: 1,
        // The unrated verdict carries no rating and leaves the rated one's.
        ratings: ratings(rated(1508, 8, 1)),
        error: null,
        loading: false,
    });
    store.accept(connectedAccount("one", { tactic_rating: 1400 }));
    expect(store.get().ratings.tactic.rating).toBe(1400);
    store.accept(connectedAccount("two", { tactic_rating: 1700 }));
    expect(store.get()).toEqual({
        handle: "two",
        userId: "user-two",
        attempts: 0,
        correct: 0,
        ratings: ratings(rated(1700)),
        error: null,
        loading: false,
    });
    store.accept({ status: "disconnected" });
    expect(store.get()).toEqual({
        handle: null,
        userId: null,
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
            account: {
                handle: "one",
                user_id: "user-one",
                tactic_rating: 1500,
                positional_rating: 1320,
            },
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
            account: {
                handle: "one",
                user_id: "user-one",
                tactic_rating: 1500,
                visualization_rating: 1210,
            },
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
            account: {
                handle: "one",
                user_id: "user-one",
                tactic_rating: 1500,
                evaluation_rating: 1430,
            },
            durability_uncertain: false,
        }),
    );
    await store.load();
    store.record({ ...verdict, ratingChange: -6, playerRating: 1424 }, "evaluation");
    expect(store.get().ratings).toEqual(
        ratings(rated(1500), rated(null), rated(null), rated(1424, -6, 1)),
    );
});

test("a profile read replaces a rating only when no rated verdict came in after it started", async () => {
    const profile = (tactic_rating: number, positional_rating: number) =>
        connectedAccount("one", { tactic_rating, positional_rating });
    let answer!: (status: AccountStatus) => void;
    const store = createTrainingSummaryStore(
        vi.fn(() => new Promise<AccountStatus>((resolve) => (answer = resolve))),
    );
    const load = store.load();
    store.record({ ...verdict, ratingChange: 20, playerRating: 1520 }, "tactic");
    answer(profile(1500, 1300));
    await load;
    // Only the rating the verdict changed is newer than this read.
    expect(store.get().ratings).toEqual(ratings(rated(1520, 20, 1), rated(1300)));
    const mark = store.readMark();
    store.record({ ...verdict, ratingChange: 10, playerRating: 1530 }, "tactic");
    store.accept(profile(1520, 1310), mark);
    expect(store.get().ratings).toEqual(ratings(rated(1530, 30, 2), rated(1310)));
    // An unrated verdict changes no rating, so it does not make this read an older one.
    const later = store.readMark();
    store.record({ ...verdict, rated: false, ratingChange: 0, playerRating: null }, "tactic");
    store.accept(profile(1490, 1310), later);
    expect(store.get().ratings).toEqual(ratings(rated(1490, 30, 2), rated(1310)));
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
        account.mockResolvedValueOnce(connectedAccount("account", { tactic_rating: 1550 }));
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

test("the first known handle after a failed profile read keeps finished attempts and takes the newer rating", async () => {
    const account = vi.fn<() => Promise<AccountStatus>>().mockRejectedValueOnce("network");
    const store = createTrainingSummaryStore(account);
    await store.load();
    expect(store.get()).toMatchObject({ handle: null, error: "network" });
    store.record(verdict, "tactic");
    account.mockResolvedValueOnce(connectedAccount("one", { tactic_rating: 1400 }));
    await store.load();
    expect(store.get()).toEqual({
        handle: "one",
        userId: "user-one",
        attempts: 1,
        correct: 1,
        // The profile was read after the verdict, so its rating is the newer one.
        ratings: ratings(rated(1400, 8, 1)),
        error: null,
        loading: false,
    });
    store.accept(connectedAccount("two", { tactic_rating: 1700 }));
    expect(store.get()).toEqual({
        handle: "two",
        userId: "user-two",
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
            store.accept(connectedAccount("replacement", { tactic_rating: 1700 }));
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
