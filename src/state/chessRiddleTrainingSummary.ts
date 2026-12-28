import type { AccountError, AccountStatus, TrainingPuzzleType, TrainingVerdict } from "@/bindings";
import { ChessRiddleCommandError } from "@/platform/chessriddle";
import { tauri } from "@/platform/tauri";
import { isOneDecision } from "@/utils/chessRiddleTraining";
import { visualizationType } from "@/utils/trainingVisualization";

/** The ratings of the account, as the website keeps them apart. */
export type TrainingRating = "tactic" | "positional" | "visualization" | "evaluation";

/** The rating a puzzle type counts for; the tactic rating while the type is still hidden. */
export function trainingRating(kind: TrainingPuzzleType | null): TrainingRating {
    if (visualizationType(kind)) return "visualization";
    if (isOneDecision(kind)) return "positional";
    return kind === "evaluation" ? kind : "tactic";
}

export type RatingSummary = {
    ratedAttempts: number;
    change: number;
    rating: number | null;
};
type Summary = {
    /** The stored sign-in; the same account gets a new one after its session has ended. */
    handle: string | null;
    /** The website's id of the account; null while it is not known. */
    userId: string | null;
    attempts: number;
    correct: number;
    ratings: Record<TrainingRating, RatingSummary>;
    error: AccountError | null;
    loading: boolean;
};
const emptyRating = (): RatingSummary => ({ ratedAttempts: 0, change: 0, rating: null });
const noRevisions = (): Record<TrainingRating, number> => ({
    tactic: 0,
    positional: 0,
    visualization: 0,
    evaluation: 0,
});
export function createTrainingSummaryStore(account: typeof tauri.chessriddleAccount) {
    const empty = (): Summary => ({
        handle: null,
        userId: null,
        attempts: 0,
        correct: 0,
        ratings: {
            tactic: emptyRating(),
            positional: emptyRating(),
            visualization: emptyRating(),
            evaluation: emptyRating(),
        },
        error: null,
        loading: false,
    });
    let state = empty();
    let generation = Symbol();
    let loaded = false;
    let pending: Promise<void> | null = null;
    // Each rating holds one value, from the newer source: a profile read replaces it unless a verdict
    // changed it after that read had started. A source without a rating leaves it unchanged.
    // `revision` counts the changes by verdicts and never starts over, so an old mark stays old.
    let revision = 0;
    let changedAt = noRevisions();
    const listeners = new Set<() => void>();
    const publish = () => listeners.forEach((listener) => listener());
    const reset = () => {
        generation = Symbol();
        loaded = false;
        pending = null;
        changedAt = noRevisions();
        state = empty();
        publish();
    };
    /** Takes a profile read; `started` is a `readMark` from before it was sent. */
    const accept = (status: AccountStatus, started = revision) => {
        if (status.status === "connected") {
            if (state.handle !== null && state.handle !== status.account.handle) {
                reset();
            }
            loaded = true;
            const read = (pool: TrainingRating, rating: number | null | undefined) => {
                const known = state.ratings[pool];
                return changedAt[pool] > started
                    ? known
                    : { ...known, rating: rating ?? known.rating };
            };
            state = {
                ...state,
                handle: status.account.handle,
                userId: status.account.user_id,
                ratings: {
                    tactic: read("tactic", status.account.tactic_rating),
                    positional: read("positional", status.account.positional_rating),
                    visualization: read("visualization", status.account.visualization_rating),
                    evaluation: read("evaluation", status.account.evaluation_rating),
                },
                error: null,
            };
            publish();
        } else if (status.status === "statusUnreadable") {
            loaded = false;
            state = { ...state, error: status.error };
            publish();
        } else reset();
    };
    return {
        get: () => state,
        identity: () => generation,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        /** Marks the start of a profile read, for `accept`. */
        readMark: () => revision,
        accept,
        reset,
        load() {
            if (pending) return pending;
            if (loaded) return Promise.resolve();
            state = { ...state, loading: true, error: null };
            publish();
            const identity = generation;
            const started = revision;
            const promise = account()
                .then((status) => {
                    if (generation === identity) accept(status, started);
                })
                .catch((cause: unknown) => {
                    if (generation !== identity) return;
                    state = { ...state, error: new ChessRiddleCommandError(cause).code };
                    publish();
                })
                .finally(() => {
                    if (pending === promise) {
                        pending = null;
                        state = { ...state, loading: false };
                        publish();
                    }
                });
            pending = promise;
            return promise;
        },
        /** Counts a finished attempt; its rating change belongs to the puzzle's type. */
        record(verdict: TrainingVerdict, kind: TrainingPuzzleType, identity = generation) {
            if (verdict.tooShort || identity !== generation) return;
            const pool = trainingRating(kind);
            const current = state.ratings[pool];
            if (verdict.playerRating !== null) changedAt[pool] = ++revision;
            state = {
                ...state,
                attempts: state.attempts + 1,
                correct: state.correct + Number(verdict.isCorrect),
                ratings: {
                    ...state.ratings,
                    [pool]: {
                        ratedAttempts: current.ratedAttempts + Number(verdict.rated),
                        change: current.change + (verdict.rated ? verdict.ratingChange : 0),
                        // An unrated verdict carries no rating.
                        rating: verdict.playerRating ?? current.rating,
                    },
                },
            };
            publish();
        },
    };
}
export const trainingSummary = createTrainingSummaryStore(() => tauri.chessriddleAccount());
