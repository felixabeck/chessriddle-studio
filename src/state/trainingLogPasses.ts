import type { createStore } from "jotai";
import type { TrainingLogged } from "@/bindings";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { coachNotebookRevisionAtom } from "./coachNotebookRevision";

type Store = ReturnType<typeof createStore>;

/**
 * How long the training figures wait for the passes. The account pass ends by itself after five
 * seconds (`ACCOUNT_LOG_WAIT` natively); reading the online games of a slow disk may take longer.
 */
export const TRAINING_LOG_WAIT_MS = 6_000;

type TrainingLogPasses = {
    /** Practice sessions of this computer. */
    sessions: Promise<TrainingLogged>;
    /** ChessRiddle puzzles solved on the website or in the app. */
    account: Promise<TrainingLogged>;
    /** The player's online games: the renderer knows their databases, so it hands them over. */
    games: Promise<TrainingLogged>;
};

/** Starts every pass that writes training into the log that no pass has logged yet. */
export function startTrainingLogPasses(store: Store): TrainingLogPasses {
    return {
        sessions: tauri.notebookLogPendingSessions(),
        account: tauri.notebookLogAccountTraining(),
        games: import("./playedGamesLog").then(({ logPlayedGames }) => logPlayedGames(store)),
    };
}

/**
 * Brings the training log up to date before its minutes are read into a review, which keeps them.
 * Never rejects. Answers whether the log is complete: `false` when a pass failed or could not read
 * its source, or when the wait ended first, so figures read now may be too low.
 */
export async function updateTrainingLog(store: Store): Promise<boolean> {
    const { sessions, account, games } = startTrainingLogPasses(store);
    // Also after the wait has ended: what a late pass wrote is read again by the open views. The
    // online games raise the revision themselves.
    const raiseRevision = (logged: TrainingLogged) => {
        if (logged.written > 0) store.set(coachNotebookRevisionAtom, (n) => n + 1);
        return logged;
    };
    // One failed pass does not end the wait for the others.
    const missing = new Set<string>();
    const settle = async (name: string, pass: Promise<TrainingLogged>) => {
        missing.add(name);
        try {
            if ((await pass).complete) missing.delete(name);
        } catch (error) {
            warnSafely(`coach: the ${name} log pass failed: ${safeFailureContext(error).message}`);
        }
    };
    const ended = Promise.all([
        settle("sessions", sessions.then(raiseRevision)),
        settle("account", account.then(raiseRevision)),
        settle("online games", games),
    ]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, TRAINING_LOG_WAIT_MS);
    });
    await Promise.race([ended, waited]);
    clearTimeout(timer);
    if (missing.size === 0) return true;
    warnSafely(`coach: a review's figures may lack training of: ${[...missing].join(", ")}`);
    return false;
}
