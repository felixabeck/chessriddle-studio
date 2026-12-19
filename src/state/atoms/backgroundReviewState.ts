/** Non-persisted visible state and control atoms for the background reviewer driver (O7). */
import { atom } from "jotai";

export type BackgroundReviewPhase =
    | "notStarted"
    | "off"
    | "idle"
    | "noEngine"
    | "paused"
    | "waitingForUserReport"
    | "lookingForGames"
    | "reviewing"
    | "engineFailed"
    | "storeUnavailable"
    | "startFailed";

/** A player name found in a source's unmatched games, with the number of those games. */
export type BackgroundReviewNameSuggestion = { name: string; games: number };

export type BackgroundReviewSourceStatus =
    | {
          kind: "ok";
          unreadableRows: number;
          unmatchedGames: number;
          /** The player most of the unmatched games are played by, when there is one. */
          nameSuggestion?: BackgroundReviewNameSuggestion;
      }
    | { kind: "failed"; code: string; unreadableRows: number }
    | { kind: "missing" };

export type BackgroundReviewCurrentGame = {
    white: string;
    black: string;
    date: string | null;
    completedInPass: number;
    totalInPass: number;
};

export type BackgroundReviewState = {
    phase: BackgroundReviewPhase;
    reviewedCount: number;
    failedCount: number;
    currentGame: BackgroundReviewCurrentGame | null;
    sources: Record<string, BackgroundReviewSourceStatus>;
};

export const INITIAL_BACKGROUND_REVIEW_STATE: BackgroundReviewState = {
    phase: "notStarted",
    reviewedCount: 0,
    failedCount: 0,
    currentGame: null,
    sources: {},
};

/**
 * Derives the visible phase before the background reviewer driver has loaded and started (O7).
 * Never claims `"idle"` ("up to date") before a pass has completed.
 */
export function derivePreStartBackgroundReviewPhase(params: {
    enabled: boolean;
    /** Requested reviews wait: they run with automatic review off, too. */
    hasRequests: boolean;
    paused: boolean;
    hasLocalEngine: boolean;
    activeUserReports: number;
}): BackgroundReviewPhase {
    if (!params.enabled && !params.hasRequests) return "off";
    if (params.paused) return "paused";
    if (!params.hasLocalEngine) return "noEngine";
    if (params.activeUserReports > 0) return "waitingForUserReport";
    return "notStarted";
}

/** Visible status of the background reviewer, read by the Coach page and header link mark. */
export const backgroundReviewStateAtom = atom<BackgroundReviewState>(
    INITIAL_BACKGROUND_REVIEW_STATE,
);

/** Session-only pause flag controlled from the Coach page. */
export const backgroundReviewPausedAtom = atom(false);

/** Monotonic trigger bumped to request an immediate pass (e.g. when the Coach page opens). */
export const backgroundReviewTriggerAtom = atom(0);

/** Monotonic signal bumped to clear `engineFailed` and resume background review. */
export const backgroundReviewResumeAtom = atom(0);
