import type { PracticeAttemptInput, PracticeRun, PracticeSessionStart } from "@/bindings";
import { coachErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { getDefaultStore } from "jotai";
import { coachNotebookRevisionAtom } from "@/state/coachNotebookRevision";
import { tauri } from "@/platform/tauri";

/**
 * What became of a practice session's writes (f-20261212-03): how many attempts were stored,
 * whether the session reached its attempt bound (`cut`, not a failure), and whether any other
 * write failed.
 */
export type PracticeSessionOutcome = { stored: number; cut: boolean; failed: boolean };

/**
 * The record of the website's training session `run`: all its exercises are one practice session,
 * whichever trainer they use (`is_run_session` in `run_records.rs`).
 */
export const runSessionId = (run: number) => `run-${run}`;

/**
 * The most of a pause that counts as training (`MAX_ACTIVE_GAP_MS` natively); a longer one may end a
 * trainer's session ({@link isAnotherDaysTraining}).
 */
export const MAX_SESSION_PAUSE_MS = 10 * 60_000;

/** After a pause longer than this the board was left open: none of it counts (`LEFT_OPEN_RESPONSE_MS` natively). */
export const LEFT_OPEN_PAUSE_MS = 60 * 60_000;

/**
 * Whether an exercise finished at `at` starts another session than the tab's last one, finished at
 * `last`: on another local day and after a pause. A tab stays open for days, and its session is
 * dated on the day it started (`auto_log.rs`). Both are asked, so that an evening that passes
 * midnight stays one session. A training session of the website ({@link runSessionId}) goes on when
 * it is resumed and is never split.
 */
export function isAnotherDaysTraining(last: number | null, at: number): boolean {
    return (
        last !== null &&
        at - last > MAX_SESSION_PAUSE_MS &&
        new Date(last).toDateString() !== new Date(at).toDateString()
    );
}

/** The most moves one stored attempt keeps (`MAX_MOVES_PLAYED` in `practice_sessions.rs`). */
export const MAX_RECORDED_MOVES = 10;
/** The most wrong moves one stored attempt names (`MAX_MISTAKES` in `played_line.rs`). */
export const MAX_RECORDED_MISTAKES = 5;
/** The longest time one stored attempt names: a day. */
export const MAX_RECORDED_MS = 86_400_000;
/** The most plies of a shown line one stored attempt keeps (`MAX_SHOWN_PLIES` natively). */
export const MAX_RECORDED_SHOWN_PLIES = 40;

/** The longest subject the store takes, in UTF-8 bytes (`MAX_SUBJECT_BYTES` natively). */
export const MAX_RECORDED_SUBJECT_BYTES = 300;

/**
 * A session's subject as the store takes it: control characters, which a file name may hold,
 * become spaces, and a long one is cut between two characters; one with nothing left reads
 * "Practice session", as the store takes no blank subject. A subject is a name the Coach reads, never
 * a key.
 */
export function storedSubject(subject: string): string {
    const encoder = new TextEncoder();
    let out = "";
    let bytes = 0;
    for (const char of subject.replace(/\p{Cc}/gu, " ")) {
        const size = encoder.encode(char).length;
        if (bytes + size > MAX_RECORDED_SUBJECT_BYTES) break;
        out += char;
        bytes += size;
    }
    return out.trim() || "Practice session";
}

/** Settled sessions whose outcome stays readable after their end. */
export const KEPT_PRACTICE_SESSION_OUTCOMES = 50;

type RecorderApi = Pick<
    typeof tauri,
    "coachPracticeSessionAppend" | "coachPracticeSessionEnd" | "coachPracticeSessionRun"
>;

type Entry = {
    start: PracticeSessionStart;
    /** Every write of the session runs after the one queued before it. */
    chain: Promise<void>;
    outcome: PracticeSessionOutcome;
    /** A failure is logged once per session. */
    logged: boolean;
};

/**
 * The only writer of practice session records, shared by every trainer that keeps them: repertoire
 * Practice, ChessRiddle Training, coordinates, the offline puzzles and the endgame trainer. Writes of one session run in the order they were queued, whichever tab queued them
 * (a timed run's segments live in several tabs), so an end always follows the appends queued
 * before it. Practice never waits for a write and never stops because one failed; a failure is
 * logged once per session. After a session's end its chain is released and its outcome stays
 * readable for the newest {@link KEPT_PRACTICE_SESSION_OUTCOMES} sessions. Only a training session
 * ({@link runSessionId}) takes another append after its end: it goes on when it is resumed.
 */
export function createPracticeSessionRecorder(api: RecorderApi, warn = warnSafely) {
    const live = new Map<string, Entry>();
    const kept = new Map<string, PracticeSessionOutcome>();
    /** Per session, what its owner still holds: called once, right before the session ends. */
    const pending = new Map<string, () => void>();

    const entryOf = (start: PracticeSessionStart): Entry => {
        const sent = { ...start, subject: storedSubject(start.subject) };
        let entry = live.get(start.id);
        if (entry) {
            entry.start = sent;
        } else {
            entry = {
                start: sent,
                chain: Promise.resolve(),
                outcome: kept.get(start.id) ?? { stored: 0, cut: false, failed: false },
                logged: false,
            };
            live.set(start.id, entry);
            kept.delete(start.id);
        }
        return entry;
    };

    const fail = (entry: Entry, operation: string, cause: unknown) => {
        entry.outcome = { ...entry.outcome, failed: true };
        if (entry.logged) return;
        entry.logged = true;
        warn(
            `Practice session ${entry.start.id} (${entry.start.surface}): ${operation} failed (${coachErrorCode(cause)})`,
        );
    };

    const keep = (id: string, outcome: PracticeSessionOutcome) => {
        kept.delete(id);
        kept.set(id, outcome);
        while (kept.size > KEPT_PRACTICE_SESSION_OUTCOMES) {
            const oldest = kept.keys().next().value;
            if (oldest === undefined) break;
            kept.delete(oldest);
        }
    };

    return {
        /**
         * Queues one attempt of session `start.id`; the first one creates the session, and the
         * newest subject names it: a file's folder may be known only after the first attempt.
         * Answers the attempt's number in the session once it is stored, `null` when it was not.
         */
        append(start: PracticeSessionStart, attempt: PracticeAttemptInput): Promise<number | null> {
            const entry = entryOf(start);
            let number: number | null = null;
            entry.chain = entry.chain.then(async () => {
                try {
                    const result = await api.coachPracticeSessionAppend(entry.start, [attempt]);
                    entry.outcome = {
                        stored: entry.outcome.stored + result.stored,
                        cut: entry.outcome.cut || result.cut,
                        failed: entry.outcome.failed,
                    };
                    number = result.lastNumber;
                } catch (cause) {
                    fail(entry, "append", cause);
                }
            });
            return entry.chain.then(() => number);
        },

        /**
         * Queues the end of session `id` after every write queued before it. A session this
         * recorder never wrote has nothing to end.
         */
        end(id: string): void {
            // The owner's attempt still in progress goes before the end, whoever ends the session
            // (a timed run ends its session while a segment's card may still be open).
            const flush = pending.get(id);
            pending.delete(id);
            flush?.();
            const entry = live.get(id);
            if (!entry) return;
            entry.chain = entry.chain.then(async () => {
                try {
                    await api.coachPracticeSessionEnd(id);
                } catch (cause) {
                    fail(entry, "end", cause);
                }
                if (live.get(id) === entry) {
                    live.delete(id);
                    keep(id, entry.outcome);
                }
            });
        },

        /**
         * Keeps the plan and the results of training session `id`, after every write queued before
         * it. Answers whether the Coach now has that session: `false` when none of its exercises
         * was stored here, or when the write failed.
         */
        describe(id: string, run: PracticeRun): Promise<boolean> {
            const entry = live.get(id);
            const written = (entry?.chain ?? Promise.resolve()).then(async () => {
                try {
                    return await api.coachPracticeSessionRun(id, run);
                } catch (cause) {
                    warn(
                        `Practice session ${id}: keeping its results failed (${coachErrorCode(cause)})`,
                    );
                    return false;
                }
            });
            if (entry) entry.chain = written.then(() => undefined);
            return written;
        },

        /**
         * Lets the owner of session `id` hand over its attempt in progress when the session is
         * ended from elsewhere. Returns the release; a newer owner replaces an older one.
         */
        holdPending(id: string, flush: () => void): () => void {
            pending.set(id, flush);
            return () => {
                if (pending.get(id) === flush) pending.delete(id);
            };
        },

        /**
         * Resolves once every write of session `id` queued so far has settled, with its outcome,
         * or with `null` for a session this window does not know (any more).
         */
        async settled(id: string): Promise<PracticeSessionOutcome | null> {
            const entry = live.get(id);
            if (!entry) return kept.get(id) ?? null;
            await entry.chain;
            return live.get(id) === entry ? entry.outcome : (kept.get(id) ?? entry.outcome);
        },
    };
}

export type PracticeSessionRecorder = ReturnType<typeof createPracticeSessionRecorder>;

/**
 * The end of a session through the native command, which also runs the training log's pass before
 * it answers (#21). An end the store recorded (`true`) refreshes the Training page, which reads
 * whatever the pass wrote; a failed end or one for a session the store does not hold leaves it as
 * it is.
 */
export async function endAndRefresh(
    end: (id: string) => Promise<boolean>,
    refresh: () => void,
    id: string,
): Promise<boolean> {
    const ended = await end(id);
    if (ended) refresh();
    return ended;
}

/** The window's recorder's native commands; the end refreshes an open Training page. */
export const nativeRecorderApi: RecorderApi = {
    coachPracticeSessionAppend: (session, attempts) =>
        tauri.coachPracticeSessionAppend(session, attempts),
    coachPracticeSessionEnd: (id) =>
        endAndRefresh(
            (session) => tauri.coachPracticeSessionEnd(session),
            () => getDefaultStore().set(coachNotebookRevisionAtom, (n) => n + 1),
            id,
        ),
    coachPracticeSessionRun: (id, run) => tauri.coachPracticeSessionRun(id, run),
};

/** The window's recorder, writing through the native commands. */
export const practiceSessionRecorder = createPracticeSessionRecorder(nativeRecorderApi);
