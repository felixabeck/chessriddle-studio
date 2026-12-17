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
    handle: string | null;
    attempts: number;
    correct: number;
    ratings: Record<TrainingRating, RatingSummary>;
    error: AccountError | null;
    loading: boolean;
};
const emptyRating = (): RatingSummary => ({ ratedAttempts: 0, change: 0, rating: null });
const noRatings = (): Record<TrainingRating, number | null> => ({
    tactic: null,
    positional: null,
    visualization: null,
    evaluation: null,
});
export function createTrainingSummaryStore(account: typeof tauri.chessriddleAccount) {
    const empty = (): Summary => ({
        handle: null,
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
    // The newest verdict's rating wins over the profile read, per rating.
    let verdictRatings = noRatings();
    let profileRatings = noRatings();
    const shown = (rating: TrainingRating) => verdictRatings[rating] ?? profileRatings[rating];
    const listeners = new Set<() => void>();
    const publish = () => listeners.forEach((listener) => listener());
    const reset = () => {
        generation = Symbol();
        loaded = false;
        pending = null;
        verdictRatings = noRatings();
        profileRatings = noRatings();
        state = empty();
        publish();
    };
    const accept = (status: AccountStatus) => {
        if (status.status === "connected") {
            if (state.handle !== null && state.handle !== status.account.handle) {
                reset();
            }
            loaded = true;
            profileRatings = {
                tactic: status.account.tactic_rating ?? null,
                positional: status.account.positional_rating ?? null,
                visualization: status.account.visualization_rating ?? null,
                evaluation: status.account.evaluation_rating ?? null,
            };
            state = {
                ...state,
                handle: status.account.handle,
                ratings: {
                    tactic: { ...state.ratings.tactic, rating: shown("tactic") },
                    positional: { ...state.ratings.positional, rating: shown("positional") },
                    visualization: {
                        ...state.ratings.visualization,
                        rating: shown("visualization"),
                    },
                    evaluation: { ...state.ratings.evaluation, rating: shown("evaluation") },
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
        accept,
        reset,
        load() {
            if (pending) return pending;
            if (loaded) return Promise.resolve();
            state = { ...state, loading: true, error: null };
            publish();
            const identity = generation;
            const promise = account()
                .then((status) => {
                    if (generation === identity) accept(status);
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
            verdictRatings = { ...verdictRatings, [pool]: verdict.playerRating };
            const current = state.ratings[pool];
            state = {
                ...state,
                attempts: state.attempts + 1,
                correct: state.correct + Number(verdict.isCorrect),
                ratings: {
                    ...state.ratings,
                    [pool]: {
                        ratedAttempts: current.ratedAttempts + Number(verdict.rated),
                        change: current.change + (verdict.rated ? verdict.ratingChange : 0),
                        rating: shown(pool),
                    },
                },
            };
            publish();
        },
    };
}
export const trainingSummary = createTrainingSummaryStore(() => tauri.chessriddleAccount());
