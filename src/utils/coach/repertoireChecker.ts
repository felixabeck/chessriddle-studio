import type { ChessDbAnswer, FileWorkspaceHandle } from "@/bindings";
import { RepertoireCheckCommandError } from "@/platform/coach";
import { normalizeError, warnSafely } from "@/platform/errors";
import { HttpError } from "@/platform/http";
import { tauri } from "@/platform/tauri";
import type {
    RepertoireCheck,
    RepertoireCheckPhase,
    RepertoireCheckProgress,
} from "@/state/repertoireCheck";
import {
    type IndexedRepertoireFile,
    type RepertoireSnapshot,
    repertoireUnreadable,
} from "@/state/repertoireIndex";
import { settledRepertoire } from "@/state/settledRepertoire";
import { type ChessDbPositionAnswer, queryKnownMoves } from "@/utils/chessdb/api";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { checkedRepertoire, filesInScope } from "./repertoireCheck";

/** ChessDB allows about five requests a second from one address; the engine panel uses it too. */
export const REQUEST_INTERVAL_MS = 1_000;
const FIRST_RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60 * 1000;
/** So many unusable answers in a row mean that ChessDB changed, not that the positions are odd. */
export const MAX_UNUSABLE_IN_A_ROW = 20;
/** Must match `MAX_KEYS_PER_READ` in `repertoire_checks.rs`. */
const ANSWERS_PER_READ = 1_000;
/** Another reader may refresh the index at the same moment: then it is not settled for this one. */
const SNAPSHOT_TRIES = 5;
const SNAPSHOT_RETRY_MS = 1_000;

const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;

/** When the next request may start. */
export type RequestPace = { nextAt: number };

/** What the runner needs from the window; tests give doubles. */
export type RepertoireCheckerDeps = {
    /** Whether the check still runs and the notice is accepted, asked right before each request. */
    mayAsk(): boolean;
    snapshot(): Promise<RepertoireSnapshot | null>;
    query(position: string, signal: AbortSignal): Promise<ChessDbPositionAnswer>;
    readAnswers(positions: string[]): Promise<ChessDbAnswer[]>;
    saveAnswer(answer: ChessDbAnswer): Promise<void>;
    onProgress(progress: RepertoireCheckProgress): void;
    now(): number;
    /** Shared by everything that asks about the repertoire, so together it keeps to one a second. */
    pace: RequestPace;
    /** Ends early, without an error, when `signal` aborts. */
    wait(ms: number, signal: AbortSignal): Promise<void>;
};

export type RepertoireCheckOutcome =
    | { kind: "finished"; failed: number; partial: boolean }
    | { kind: "stopped"; phase: RepertoireCheckPhase }
    | { kind: "aborted" };

/** What the store keeps of a usable answer. */
function storedAnswer(
    position: string,
    answer: Extract<ChessDbPositionAnswer, { kind: "known" | "unknown" }>,
    askedAt: number,
): ChessDbAnswer {
    return { position, askedAt, moves: answer.kind === "known" ? answer.moves : [] };
}

const ABORTED: RepertoireCheckOutcome = { kind: "aborted" };

/** The stored answers of `positions` by position, read in the batches the store takes. */
export async function readChessDbAnswers(
    positions: readonly string[],
    read: RepertoireCheckerDeps["readAnswers"] = (batch) => tauri.coachChessdbAnswers(batch),
): Promise<Map<string, ChessDbAnswer>> {
    const answers = new Map<string, ChessDbAnswer>();
    for (let start = 0; start < positions.length; start += ANSWERS_PER_READ) {
        const batch = positions.slice(start, start + ANSWERS_PER_READ);
        for (const answer of await read(batch)) answers.set(answer.position, answer);
    }
    return answers;
}

/** Why a request failed in a way that passes, or `null` when asking again would not help. */
function transientPhase(error: unknown): "limited" | "offline" | "serverError" | null {
    if (!(error instanceof HttpError)) return null;
    if (error.kind === "network" || error.kind === "timeout") return "offline";
    if (error.kind !== "status" || error.status === undefined) return null;
    if (error.status === HTTP_TOO_MANY_REQUESTS) return "limited";
    return error.status >= HTTP_SERVER_ERROR ? "serverError" : null;
}

const isUnreadFile = (file: IndexedRepertoireFile) => file.partial && file.chapters.length === 0;

/** How a failure of the answer store ends a run; `null` for a shutdown, which says nothing. */
function storePhase(error: unknown): RepertoireCheckPhase | null {
    const code = error instanceof RepertoireCheckCommandError ? error.code : "storage";
    if (code === "cancelled") return null;
    return code === "unavailable" ? "storeClosed" : "storeFailed";
}

/** Waits for the next turn to send a request; ends early when `signal` aborts. */
async function takeTurn(
    { pace, now, wait }: Pick<RepertoireCheckerDeps, "pace" | "now" | "wait">,
    signal: AbortSignal,
): Promise<void> {
    const at = Math.max(now(), pace.nextAt);
    pace.nextAt = at + REQUEST_INTERVAL_MS;
    await wait(at - now(), signal);
}

export type AskedAgain = {
    answers: Map<string, ChessDbAnswer>;
    /** Positions ChessDB gave no usable answer for. */
    unusable: number;
    /** A limit, a lost connection, a server error or the store ended it early. */
    stopped: boolean;
};

/**
 * Asks ChessDB again about `positions`, in their order and at most one a second, until `until`, and
 * keeps each answer. For the few positions a Coach's answer is about to name, so unlike a check it
 * waits nothing out.
 */
export async function askAgain(
    positions: readonly string[],
    until: number,
    deps: Pick<RepertoireCheckerDeps, "mayAsk" | "query" | "saveAnswer" | "now" | "pace" | "wait">,
    signal: AbortSignal,
): Promise<AskedAgain> {
    const answers = new Map<string, ChessDbAnswer>();
    let unusable = 0;
    const outcome = (stopped: boolean): AskedAgain => ({ answers, unusable, stopped });
    const timeUp = new AbortController();
    const timer = setTimeout(() => timeUp.abort(), Math.max(0, until - deps.now()));
    const ends = AbortSignal.any([signal, timeUp.signal]);
    try {
        for (const position of positions) {
            if (deps.now() >= until || !deps.mayAsk()) break;
            await takeTurn(deps, ends);
            if (ends.aborted || !deps.mayAsk()) break;
            let answer: ChessDbPositionAnswer;
            try {
                answer = await deps.query(position, ends);
            } catch (cause) {
                if (ends.aborted) break;
                warnSafely(
                    `ChessDB check: asking again about ${position} failed: ${normalizeError(cause).message}`,
                );
                if (transientPhase(cause) !== null) return outcome(true);
                unusable += 1;
                continue;
            }
            if (answer.kind === "rateLimited") {
                warnSafely("ChessDB check: asking again reached ChessDB's limit");
                return outcome(true);
            }
            if (answer.kind === "refused") {
                warnSafely(`ChessDB check: ${position} was refused: ${answer.status}`);
                unusable += 1;
                continue;
            }
            const stored = storedAnswer(position, answer, deps.now());
            try {
                await deps.saveAnswer(stored);
            } catch (cause) {
                if (storePhase(cause) !== null) {
                    warnSafely(
                        `ChessDB check: the answer store failed: ${normalizeError(cause).message}`,
                    );
                }
                return outcome(true);
            }
            answers.set(position, stored);
        }
    } finally {
        clearTimeout(timer);
    }
    return outcome(false);
}

/**
 * Asks ChessDB for every position of `check` that has no answer young enough, one request at a time
 * and at most one a second, and keeps each answer. A limit, a lost connection and a server error are
 * waited out for as long as they last; a position without a usable answer is given up for this run.
 * Before it says that the check is finished it reads the repertoire again, so positions added
 * meanwhile are asked too. Aborting `signal` ends the request or the wait at once.
 */
export async function runRepertoireCheck(
    check: RepertoireCheck,
    deps: RepertoireCheckerDeps,
    signal: AbortSignal,
): Promise<RepertoireCheckOutcome> {
    /** Asked in this run, with or without a usable answer: never asked twice. */
    const asked = new Set<string>();
    const failed = new Set<string>();
    let unusableInARow = 0;

    const storeFailure = (error: unknown): RepertoireCheckOutcome => {
        if (signal.aborted) return ABORTED;
        const phase = storePhase(error);
        if (phase === null) return ABORTED;
        warnSafely(`ChessDB check: the answer store failed: ${normalizeError(error).message}`);
        return { kind: "stopped", phase };
    };
    const readSnapshot = async () => {
        for (let attempt = 0; attempt < SNAPSHOT_TRIES && !signal.aborted; attempt += 1) {
            const snapshot = await deps.snapshot();
            if (snapshot) return snapshot;
            await deps.wait(SNAPSHOT_RETRY_MS, signal);
        }
        return null;
    };
    /** One position's answer, however long its passing failures last; `null` when aborted. */
    const ask = async (
        position: string,
        report: (phase: RepertoireCheckPhase) => void,
    ): Promise<ChessDbPositionAnswer | null> => {
        for (let retry = FIRST_RETRY_MS; ; retry = Math.min(retry * 2, MAX_RETRY_MS)) {
            await takeTurn(deps, signal);
            if (signal.aborted || !deps.mayAsk()) return null;
            let phase: RepertoireCheckPhase = "limited";
            try {
                const answer = await deps.query(position, signal);
                if (answer.kind === "refused") {
                    warnSafely(`ChessDB check: ${position} was refused: ${answer.status}`);
                }
                if (answer.kind !== "rateLimited") return answer;
            } catch (error) {
                if (signal.aborted) return null;
                const passing = transientPhase(error);
                if (passing === null) {
                    warnSafely(
                        `ChessDB check: no usable answer for ${position}: ${normalizeError(error).message}`,
                    );
                    return { kind: "refused", status: "error" };
                }
                phase = passing;
            }
            if (signal.aborted) return null;
            report(phase);
            await deps.wait(retry, signal);
        }
    };

    for (;;) {
        const snapshot = await readSnapshot();
        if (signal.aborted) return ABORTED;
        const files =
            snapshot && !repertoireUnreadable(snapshot)
                ? filesInScope(snapshot, check.scope)
                : null;
        // Other files may have been read: a check of none of its own positions is not finished.
        if (!snapshot || !files || files.every(isUnreadFile)) {
            return { kind: "stopped", phase: "repertoireUnavailable" };
        }
        const { positions, partial } = checkedRepertoire(files, check.scope);
        const keys = positions.map(({ position }) => position);
        let answers: Map<string, ChessDbAnswer>;
        try {
            answers = await readChessDbAnswers(keys, deps.readAnswers);
        } catch (error) {
            return storeFailure(error);
        }
        if (signal.aborted) return ABORTED;
        const open = keys.filter((key) => {
            const answer = answers.get(key);
            return !asked.has(key) && (!answer || answer.askedAt < check.reuseSince);
        });
        let done = keys.length - open.length;
        const report = (phase: RepertoireCheckPhase) =>
            deps.onProgress({ id: check.id, phase, done, total: keys.length });
        report("asking");
        if (open.length === 0) {
            const held = new Set(keys);
            return {
                kind: "finished",
                failed: [...failed].filter((key) => held.has(key)).length,
                partial: partial || snapshot.partial,
            };
        }
        for (const position of open) {
            const answer = await ask(position, report);
            if (!answer || signal.aborted) return ABORTED;
            asked.add(position);
            if (answer.kind === "known" || answer.kind === "unknown") {
                unusableInARow = 0;
                try {
                    await deps.saveAnswer(storedAnswer(position, answer, deps.now()));
                } catch (error) {
                    return storeFailure(error);
                }
            } else {
                failed.add(position);
                unusableInARow += 1;
                if (unusableInARow >= MAX_UNUSABLE_IN_A_ROW) {
                    return { kind: "stopped", phase: "unreadableAnswers" };
                }
            }
            if (signal.aborted) return ABORTED;
            done += 1;
            report("asking");
        }
    }
}

/** Resolves after `ms`, or as soon as `signal` aborts. */
export function abortableWait(ms: number, signal: AbortSignal): Promise<void> {
    if (ms <= 0 || signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
        const end = () => {
            clearTimeout(timer);
            signal.removeEventListener("abort", end);
            resolve();
        };
        const timer = setTimeout(end, ms);
        signal.addEventListener("abort", end, { once: true });
    });
}

/** ChessDB, the native store and the clock, as the app has them. */
export const appAnswerDeps: Pick<
    RepertoireCheckerDeps,
    "query" | "saveAnswer" | "now" | "pace" | "wait"
> = {
    query: queryKnownMoves,
    saveAnswer: async (answer) => {
        await tauri.coachChessdbAnswerSave(answer);
    },
    now: () => Date.now(),
    pace: { nextAt: 0 },
    wait: abortableWait,
};

/** The runner's dependencies in the app: the window's Library, ChessDB and the native store. */
export function windowCheckerDeps(
    check: RepertoireCheck,
    workspace: () => FileWorkspaceHandle | null,
    rest: Pick<RepertoireCheckerDeps, "mayAsk" | "onProgress">,
): RepertoireCheckerDeps {
    return {
        ...appAnswerDeps,
        ...rest,
        // Another Library folder is another repertoire: there is nothing of this check in it.
        snapshot: async () => {
            const current = workspace();
            return current && fileWorkspaceKey(current) === check.workspace
                ? settledRepertoire(current)
                : null;
        },
        readAnswers: (positions) => tauri.coachChessdbAnswers(positions),
    };
}
