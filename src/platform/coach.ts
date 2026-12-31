import type {
    CoachError,
    NotebookError,
    ReviewCacheError,
    RepertoireCheckError,
    SavedConversationError,
} from "@/bindings";

interface ClosedCommandError<Code extends string> extends Error {
    readonly code: Code;
    /** False when the cause was no code of the vocabulary, so `code` is only the fallback. */
    readonly known: boolean;
}

interface ClosedCommandErrorConstructor<Code extends string> {
    new (cause: unknown): ClosedCommandError<Code>;
}

function createClosedCommandError<Code extends string>(
    errorName: string,
    codes: Record<Code, true>,
    fallback: NoInfer<Code>,
): {
    isError: (value: unknown) => value is Code;
    CommandError: ClosedCommandErrorConstructor<Code>;
    errorCode: (cause: unknown) => Code;
} {
    const isError = (value: unknown): value is Code =>
        typeof value === "string" && Object.hasOwn(codes, value);

    class BoundaryError extends Error implements ClosedCommandError<Code> {
        readonly code: Code;
        readonly known: boolean;

        constructor(cause: unknown) {
            const value = cause instanceof Error ? cause.message : cause;
            const known = isError(value);
            const code = known ? value : fallback;
            super(code);
            this.name = errorName;
            this.code = code;
            this.known = known;
        }
    }

    const errorCode = (cause: unknown): Code =>
        cause instanceof BoundaryError ? cause.code : new BoundaryError(cause).code;

    return { isError, CommandError: BoundaryError, errorCode };
}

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
    providerOverloaded: true,
    requestTooLong: true,
    busy: true,
    engineFailed: true,
    modelUnavailable: true,
    noFunctionCalling: true,
    effortRejected: true,
    answerCutOff: true,
    contentFiltered: true,
    emptyAnswer: true,
    limitExceeded: true,
    cancelled: true,
    signInAgain: true,
    signInFailed: true,
    subscriptionNotEligible: true,
    chatGptSignInRefused: true,
    usageLimitReached: true,
    creditsExhausted: true,
    photoUnreadable: true,
    photoStorage: true,
    clipboardEmpty: true,
    imagesUnsupported: true,
    scoresheetUnreadable: true,
    positionUnreadable: true,
    bookMovesUnreadable: true,
    documentUnsupported: true,
    documentTooLarge: true,
    documentUnreadable: true,
    proposalsUnreadable: true,
    materialEmpty: true,
    materialNoText: true,
    materialStoreFull: true,
    conflict: true,
    practiceSessionUnreadable: true,
};

const coachBoundary = createClosedCommandError("CoachCommandError", coachErrors, "providerFailure");

export const isCoachError = coachBoundary.isError;
/** Only the Coach's closed native error vocabulary crosses this boundary. */
export const CoachCommandError = coachBoundary.CommandError;
export type CoachCommandError = ClosedCommandError<CoachError>;
/** The code of any failure of a Coach command, including one that never reached the native side. */
export const coachErrorCode = coachBoundary.errorCode;

const reviewCacheErrors: Record<ReviewCacheError, true> = {
    unavailable: true,
    invalidInput: true,
    tooLarge: true,
    storage: true,
    cancelled: true,
};

const reviewCacheBoundary = createClosedCommandError(
    "ReviewCacheCommandError",
    reviewCacheErrors,
    "storage",
);

export const isReviewCacheError = reviewCacheBoundary.isError;
/** Only the review cache's closed native error vocabulary crosses this boundary (O2). */
export const ReviewCacheCommandError = reviewCacheBoundary.CommandError;
export type ReviewCacheCommandError = ClosedCommandError<ReviewCacheError>;
/** The code of any failure of a review cache command, including one that never reached the native side. */
export const reviewCacheErrorCode = reviewCacheBoundary.errorCode;

const savedConversationErrors: Record<SavedConversationError, true> = {
    unavailable: true,
    invalidInput: true,
    tooLarge: true,
    notFound: true,
    storage: true,
    cancelled: true,
};

const savedConversationBoundary = createClosedCommandError(
    "SavedConversationCommandError",
    savedConversationErrors,
    "storage",
);

/** Only the saved conversations' closed native error vocabulary crosses this boundary. */
export const SavedConversationCommandError = savedConversationBoundary.CommandError;
export type SavedConversationCommandError = ClosedCommandError<SavedConversationError>;
/** The code of any failure of a saved-conversation command, a refused call included. */
export const savedConversationErrorCode = savedConversationBoundary.errorCode;

const repertoireCheckErrors: Record<RepertoireCheckError, true> = {
    unavailable: true,
    invalidInput: true,
    storage: true,
    cancelled: true,
};

const repertoireCheckBoundary = createClosedCommandError(
    "RepertoireCheckCommandError",
    repertoireCheckErrors,
    "storage",
);

/** Only the repertoire check's closed native error vocabulary crosses this boundary. */
export const RepertoireCheckCommandError = repertoireCheckBoundary.CommandError;
export type RepertoireCheckCommandError = ClosedCommandError<RepertoireCheckError>;

const notebookErrors: Record<NotebookError, true> = {
    unavailable: true,
    damaged: true,
    tooNew: true,
    invalidInput: true,
    notFound: true,
    full: true,
    focusLimit: true,
    storage: true,
    writeFailed: true,
    cancelled: true,
    gameNotRestored: true,
    conflict: true,
};

const notebookBoundary = createClosedCommandError(
    "NotebookCommandError",
    notebookErrors,
    "storage",
);

export const isNotebookError = notebookBoundary.isError;
/** Only the notebook's closed native error vocabulary crosses this boundary (N1). */
export const NotebookCommandError = notebookBoundary.CommandError;
export type NotebookCommandError = ClosedCommandError<NotebookError>;
/** The code of any failure of a notebook command, including one that never reached the native side. */
export const notebookErrorCode = notebookBoundary.errorCode;
