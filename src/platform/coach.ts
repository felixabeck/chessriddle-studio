import type { CoachError, ReviewCacheError } from "@/bindings";

const coachErrors: Record<CoachError, true> = {
    unavailable: true,
    notFound: true,
    invalidInput: true,
    invalidAddressFormat: true,
    invalidAddressCredentials: true,
    invalidAddressScheme: true,
    keyRequired: true,
    tooManyConnections: true,
    needsRepair: true,
    keyRejected: true,
    storage: true,
    network: true,
    rateLimited: true,
    providerFailure: true,
    providerTimeout: true,
    busy: true,
    engineFailed: true,
    modelUnavailable: true,
    noFunctionCalling: true,
    effortRejected: true,
    answerCutOff: true,
    contentFiltered: true,
    limitExceeded: true,
    cancelled: true,
    signInAgain: true,
    signInFailed: true,
    subscriptionNotEligible: true,
    usageLimitReached: true,
    creditsExhausted: true,
    photoUnreadable: true,
    photoStorage: true,
    clipboardEmpty: true,
    imagesUnsupported: true,
    scoresheetUnreadable: true,
};

export function isCoachError(value: unknown): value is CoachError {
    return typeof value === "string" && Object.hasOwn(coachErrors, value);
}

/** Only the Coach's closed native error vocabulary crosses this boundary. */
export class CoachCommandError extends Error {
    readonly code: CoachError;

    constructor(cause: unknown) {
        const value = cause instanceof Error ? cause.message : cause;
        const code = isCoachError(value) ? value : "providerFailure";
        super(code);
        this.name = "CoachCommandError";
        this.code = code;
    }
}

/** The code of any failure of a Coach command, including one that never reached the native side. */
export function coachErrorCode(cause: unknown): CoachError {
    return cause instanceof CoachCommandError ? cause.code : new CoachCommandError(cause).code;
}

const reviewCacheErrors: Record<ReviewCacheError, true> = {
    unavailable: true,
    invalidInput: true,
    tooLarge: true,
    storage: true,
    cancelled: true,
};

export function isReviewCacheError(value: unknown): value is ReviewCacheError {
    return typeof value === "string" && Object.hasOwn(reviewCacheErrors, value);
}

/** Only the review cache's closed native error vocabulary crosses this boundary (O2). */
export class ReviewCacheCommandError extends Error {
    readonly code: ReviewCacheError;

    constructor(cause: unknown) {
        const value = cause instanceof Error ? cause.message : cause;
        const code = isReviewCacheError(value) ? value : "storage";
        super(code);
        this.name = "ReviewCacheCommandError";
        this.code = code;
    }
}

/** The code of any failure of a review cache command, including one that never reached the native side. */
export function reviewCacheErrorCode(cause: unknown): ReviewCacheError {
    return cause instanceof ReviewCacheCommandError
        ? cause.code
        : new ReviewCacheCommandError(cause).code;
}
