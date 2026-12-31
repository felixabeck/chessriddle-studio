import { expect, test } from "vitest";
import {
    CoachCommandError,
    coachErrorCode,
    isReviewCacheError,
    ReviewCacheCommandError,
    reviewCacheErrorCode,
} from "./coach";

test("only the Coach's own error codes survive; anything else becomes providerFailure", () => {
    expect(new CoachCommandError("keyRejected").code).toBe("keyRejected");
    expect(new CoachCommandError(new Error("rateLimited")).code).toBe("rateLimited");
    expect(new CoachCommandError("providerTimeout").code).toBe("providerTimeout");
    for (const foreign of ["server", "toString", "", 7, null, undefined, { code: "network" }]) {
        const error = new CoachCommandError(foreign);
        expect(error.code).toBe("providerFailure");
        expect(error.message).toBe("providerFailure");
        expect(error.known).toBe(false);
    }
    expect(new CoachCommandError("providerFailure").known).toBe(true);
    expect(new CoachCommandError(new Error("Bearer sk-secret")).message).toBe("providerFailure");
});

test("coachErrorCode reads the code of a Coach error and reduces every other cause", () => {
    expect(coachErrorCode(new CoachCommandError("storage"))).toBe("storage");
    expect(coachErrorCode(new CoachCommandError("photoStorage"))).toBe("photoStorage");
    expect(coachErrorCode("network")).toBe("network");
    expect(coachErrorCode(new TypeError("fetch failed"))).toBe("providerFailure");
});

test("ReviewCacheCommandError, isReviewCacheError and reviewCacheErrorCode preserve only the five closed codes", () => {
    for (const code of [
        "unavailable",
        "invalidInput",
        "tooLarge",
        "storage",
        "cancelled",
    ] as const) {
        expect(isReviewCacheError(code)).toBe(true);
        const err = new ReviewCacheCommandError(code);
        expect(err.name).toBe("ReviewCacheCommandError");
        expect(err.code).toBe(code);
        expect(err.message).toBe(code);
        expect(reviewCacheErrorCode(err)).toBe(code);
        expect(reviewCacheErrorCode(new Error(code))).toBe(code);
    }

    for (const foreign of [
        "SQLITE_CORRUPT: /home/user/.local/share/coach/reviews.db3",
        "providerFailure",
        "toString",
        "",
        42,
        null,
        undefined,
        { code: "unavailable" },
    ]) {
        expect(isReviewCacheError(foreign)).toBe(false);
        const err = new ReviewCacheCommandError(foreign);
        expect(err.code).toBe("storage");
        expect(err.message).toBe("storage");
        expect(reviewCacheErrorCode(foreign)).toBe("storage");
    }
});
