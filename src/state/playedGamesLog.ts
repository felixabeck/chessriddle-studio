import type { createStore } from "jotai";
import type { NormalizedGame, PlayedGameInput, TrainingLogged } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { loadGameSources, resolveGameSourceCatalog } from "@/utils/coach/gameSources";
import { computeGameContentId } from "@/utils/coach/reviewDocuments";
import { walkSourceListing } from "@/utils/coach/sourceListing";
import { timePerMove } from "@/utils/clock";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { getMoveTimeUsage } from "@/utils/gameReview";
import { classifyReviewTimeControl, readTimeControl } from "@/utils/timeControl";
import { ownGamesIdentityAtom, sessionsAtom } from "./atoms";
import { coachNotebookRevisionAtom } from "./coachNotebookRevision";
import { effectiveOwnNames, matchUserSide } from "./ownGamesIdentity";

type Store = ReturnType<typeof createStore>;

const DAY_MS = 24 * 60 * 60_000;
/** Studio may have been closed for a while; games older than this are not logged any more. */
const MAX_LOOK_BACK_MS = 31 * DAY_MS;
/** One call carries at most this many games (`MAX_GAMES_PER_CALL` natively). */
const GAMES_PER_CALL = 500;

/** The game's start from its UTC date and time; `null` when one of them is missing. */
export function startOfGame({ date, time }: Pick<NormalizedGame, "date" | "time">): number | null {
    const day = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(date ?? "");
    const clock = /^(\d{2}):(\d{2}):(\d{2})/.exec(time ?? "");
    if (!day || !clock) return null;
    const at = Date.UTC(+day[1], +day[2] - 1, +day[3], +clock[1], +clock[2], +clock[3]);
    return Number.isFinite(at) ? at : null;
}

/** The time both sides spent on the played moves; 0 for a game without clock times. */
async function playedMs(game: NormalizedGame): Promise<number> {
    const { root, headers } = await databaseGameToTree(game);
    const { moves } = getMoveTimeUsage(root, headers);
    const seconds = moves.reduce((sum, move) => sum + (move.estimated ? 0 : (move.spent ?? 0)), 0);
    return Math.round(seconds * 1000);
}

/** Ids of the games native has taken since Studio started. */
const taken = new Set<string>();

type CollectedGames = {
    games: PlayedGameInput[];
    /** `false` when a source's list could not be read; a later run may find its games. */
    complete: boolean;
};

async function collectGames(store: Store, since: number): Promise<CollectedGames> {
    const identity = store.get(ownGamesIdentityAtom);
    const sessions = store.get(sessionsAtom);
    const ownNames = effectiveOwnNames(identity.names, sessions);
    const catalog = resolveGameSourceCatalog({ ...(await loadGameSources()), sessions, identity });
    // The day before too: a page is ordered by date, and a missing time sorts anywhere in its day.
    const oldest = Math.max(since, Date.now() - MAX_LOOK_BACK_MS) - DAY_MS;
    const oldestDate = new Date(oldest).toISOString().slice(0, 10).replaceAll("-", ".");
    const found = new Map<string, PlayedGameInput>();
    let complete = true;

    const readGame = async (game: NormalizedGame) => {
        const startedAt = startOfGame(game);
        const timeClass = classifyReviewTimeControl(game.time_control);
        if (startedAt === null || startedAt < since || timeClass === null) return;
        // A daily game's clocks run for days: its time is not time at the board.
        if (timePerMove(readTimeControl(game.time_control)?.periods ?? null)) return;
        if (game.result === "*" || matchUserSide(game.white, game.black, ownNames) === null) return;
        const contentId = await computeGameContentId(game);
        if (taken.has(contentId) || found.has(contentId)) return;
        const { white, black } = game;
        found.set(contentId, {
            contentId,
            startedAt,
            playedMs: await playedMs(game),
            timeClass,
            white,
            black,
        });
    };

    for (const source of catalog) {
        if (!source.automatic || !source.active || !source.database) continue;
        let failed = 0;
        let lastError: unknown;
        const outcome = await walkSourceListing(
            source.database,
            { getGames: (handle, query, options) => tauri.getGames(handle, query, options) },
            async (game) => {
                if (game.date && game.date < oldestDate) return "stop";
                try {
                    await readGame(game);
                } catch (error) {
                    failed += 1;
                    lastError = error;
                }
                return "continue";
            },
        );
        // Cancelled too: the database folder may have changed while the list was read.
        if (outcome.status !== "ok") complete = false;
        if (outcome.status === "failed") {
            failed += 1;
            lastError = outcome.error;
        } else if (outcome.status === "ok" && outcome.unreadableRows > 0) {
            failed += outcome.unreadableRows;
            lastError ??= outcome.lastRowError;
        }
        if (failed > 0) {
            logOnce(
                `source ${source.sourceId}`,
                `${failed} part(s) of a game list could not be read for the training log: ${safeFailureContext(lastError).message}`,
            );
        } else {
            logged.delete(`source ${source.sourceId}`);
        }
    }
    return { games: [...found.values()], complete };
}

/** The failures logged since they last went away, so one that stays is logged once. */
const logged = new Set<string>();
const NOTEBOOK_KIND = "notebook ";

function logOnce(kind: string, message: string): void {
    if (logged.has(kind)) return;
    logged.add(kind);
    warnSafely(message);
}

/** One run; a failure is logged once until a run works again. */
async function runOnce(store: Store): Promise<TrainingLogged> {
    try {
        const result = await writeGames(store);
        for (const kind of logged) if (kind.startsWith(NOTEBOOK_KIND)) logged.delete(kind);
        return result;
    } catch (error) {
        logOnce(
            `${NOTEBOOK_KIND}${notebookErrorCode(error)}`,
            `Online games could not be written into the training log: ${safeFailureContext(error).message}`,
        );
        throw error;
    }
}

async function writeGames(store: Store): Promise<TrainingLogged> {
    const since = await tauri.notebookPlayedGamesSince();
    if (since === null) return { written: 0, complete: true };
    const { games, complete } = await collectGames(store, since);
    let written = 0;
    for (let from = 0; from < games.length; from += GAMES_PER_CALL) {
        const batch = games.slice(from, from + GAMES_PER_CALL);
        written += await tauri.notebookLogPlayedGames(batch);
        for (const { contentId } of batch) taken.add(contentId);
    }
    if (written > 0) store.set(coachNotebookRevisionAtom, (n) => n + 1);
    return { written, complete };
}

let running: Promise<TrainingLogged> | null = null;
let following: Promise<TrainingLogged> | null = null;

/**
 * Writes the player's online games that the training log does not have yet, and answers how many
 * entries it wrote and whether it could read every source. One run at a time: a call during a run gets the one run that follows it, so
 * games downloaded meanwhile are not missed. Rejects with the notebook's error.
 */
export function logPlayedGames(store: Store): Promise<TrainingLogged> {
    if (following) return following;
    const start = (): Promise<TrainingLogged> => {
        const run = runOnce(store).finally(() => {
            if (running === run) running = null;
        });
        running = run;
        return run;
    };
    if (!running) return start();
    const next = running
        .catch(() => undefined)
        .then(() => {
            following = null;
            return start();
        });
    following = next;
    return next;
}
