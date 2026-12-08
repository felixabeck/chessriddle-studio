import type { AccountError, AccountStatus, TrainingPuzzleType, TrainingVerdict } from "@/bindings";
import { ChessRiddleCommandError } from "@/platform/chessriddle";
import { tauri } from "@/platform/tauri";

/** One rating of the account: the website keeps a tactic and a positional rating apart. */
export type RatingSummary = {
    ratedAttempts: number;
    change: number;
    rating: number | null;
};
type Summary = {
    handle: string | null;
    attempts: number;
    correct: number;
    ratings: Record<TrainingPuzzleType, RatingSummary>;
    error: AccountError | null;
    loading: boolean;
};
const emptyRating = (): RatingSummary => ({ ratedAttempts: 0, change: 0, rating: null });
export function createTrainingSummaryStore(account: typeof tauri.chessriddleAccount) {
    const empty = (): Summary => ({
        handle: null,
        attempts: 0,
        correct: 0,
        ratings: { tactic: emptyRating(), positional: emptyRating() },
        error: null,
        loading: false,
    });
    let state = empty();
    let generation = Symbol();
    let loaded = false;
    let pending: Promise<void> | null = null;
    // The newest verdict's rating wins over the profile read, per rating.
    let verdictRatings: Record<TrainingPuzzleType, number | null> = {
        tactic: null,
        positional: null,
    };
    let profileRatings: Record<TrainingPuzzleType, number | null> = {
        tactic: null,
        positional: null,
    };
    const shown = (kind: TrainingPuzzleType) => verdictRatings[kind] ?? profileRatings[kind];
    const listeners = new Set<() => void>();
    const publish = () => listeners.forEach((listener) => listener());
    const reset = () => {
        generation = Symbol();
        loaded = false;
        pending = null;
        verdictRatings = { tactic: null, positional: null };
        profileRatings = { tactic: null, positional: null };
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
            };
            state = {
                ...state,
                handle: status.account.handle,
                ratings: {
                    tactic: { ...state.ratings.tactic, rating: shown("tactic") },
                    positional: { ...state.ratings.positional, rating: shown("positional") },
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
            verdictRatings = { ...verdictRatings, [kind]: verdict.playerRating };
            const current = state.ratings[kind];
            state = {
                ...state,
                attempts: state.attempts + 1,
                correct: state.correct + Number(verdict.isCorrect),
                ratings: {
                    ...state.ratings,
                    [kind]: {
                        ratedAttempts: current.ratedAttempts + Number(verdict.rated),
                        change: current.change + (verdict.rated ? verdict.ratingChange : 0),
                        rating: shown(kind),
                    },
                },
            };
            publish();
        },
    };
}
export const trainingSummary = createTrainingSummaryStore(() => tauri.chessriddleAccount());
