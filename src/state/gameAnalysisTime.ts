import { getDefaultStore } from "jotai";
import type { AnalysisSegmentInput } from "@/bindings";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
    isAnotherDaysTraining,
    LEFT_OPEN_PAUSE_MS,
    MAX_SESSION_PAUSE_MS,
} from "@/utils/coach/practiceSessionRecorder";
import { coachNotebookRevisionAtom } from "./coachNotebookRevision";
import { registerExitDrain } from "./quitGate";

/** The player's own game a board shows, as its time is recorded. */
export type AnalysedGame = Pick<AnalysisSegmentInput, "gameKey" | "white" | "black">;

/** Time is sent once this much of it is new. */
const SEND_AFTER_MS = 60_000;
/** The most segments kept until a send works, and the most one call may carry (native bound). */
const MAX_KEPT_SEGMENTS = 50;

type Segment = AnalysisSegmentInput & { sentMs: number };

/**
 * Measures how long the player works on their own games: the time from input to input while a board
 * shows one, a pause counting up to {@link MAX_SESSION_PAUSE_MS} and none of it after
 * {@link LEFT_OPEN_PAUSE_MS}, as in the trainers. It outlives the boards, so time a failed send
 * kept goes out with the next one. A segment always sends its whole time, and native keeps the
 * largest, so nothing counts twice.
 */
export function createGameAnalysisRecorder(
    send: (segments: AnalysisSegmentInput[]) => Promise<number>,
    { now = Date.now, warn = warnSafely }: { now?: () => number; warn?: typeof warnSafely } = {},
) {
    const segments = new Map<string, Segment>();
    let current: { game: AnalysedGame; segment: Segment } | null = null;
    let sending: Promise<number> | null = null;
    let failureLogged = false;

    const newSegment = (game: AnalysedGame, at: number): Segment => ({
        ...game,
        id: crypto.randomUUID(),
        lastAt: at,
        activeMs: 0,
        sentMs: 0,
    });
    const unsent = () => [...segments.values()].filter((one) => one.activeMs > one.sentMs);

    const keepWithinBound = () => {
        const waiting = unsent();
        for (const one of waiting.slice(0, Math.max(0, waiting.length - MAX_KEPT_SEGMENTS))) {
            segments.delete(one.id);
            warn("Time spent on an own game could not be saved and was dropped");
        }
    };

    const sendOnce = async (): Promise<number> => {
        keepWithinBound();
        const batch = unsent().map(({ sentMs: _, ...segment }) => segment);
        if (batch.length === 0) return 0;
        try {
            const written = await send(batch);
            failureLogged = false;
            for (const { id, activeMs } of batch) {
                const segment = segments.get(id);
                if (!segment) continue;
                segment.sentMs = activeMs;
                if (segment !== current?.segment && segment.activeMs === activeMs) {
                    segments.delete(id);
                }
            }
            return written;
        } catch (error) {
            if (!failureLogged) {
                failureLogged = true;
                warn(
                    `Saving the time spent on an own game failed: ${safeFailureContext(error).message}`,
                );
            }
            return 0;
        }
    };

    /** Sends what is new, after a send already on its way; answers the entries this one wrote. */
    const flush = (): Promise<number> => {
        const next = (sending ?? Promise.resolve(0)).then(sendOnce);
        sending = next;
        void next.then(() => {
            if (sending === next) sending = null;
        });
        return next;
    };

    return {
        /** A board shows `game` from now on. */
        begin(game: AnalysedGame): void {
            current = { game, segment: newSegment(game, now()) };
        },
        /** The player did something while the board shows the game. */
        input(): void {
            if (!current) return;
            const at = now();
            let { segment } = current;
            const pause = Math.max(0, at - segment.lastAt);
            if (isAnotherDaysTraining(segment.lastAt, at)) {
                segment = newSegment(current.game, at);
                current.segment = segment;
                return;
            }
            segment.lastAt = at;
            if (pause <= LEFT_OPEN_PAUSE_MS) {
                segment.activeMs += Math.min(pause, MAX_SESSION_PAUSE_MS);
            }
            if (segment.activeMs > 0) segments.set(segment.id, segment);
            if (!sending && segment.activeMs - segment.sentMs >= SEND_AFTER_MS) void flush();
        },
        /** The board no longer shows the game: its time ends at the last input. */
        end(): Promise<number> {
            current = null;
            return flush();
        },
        flush,
    };
}

const recorder = createGameAnalysisRecorder((segments) =>
    tauri.notebookRecordAnalysisTime(segments),
);
// Studio waits for what is not saved yet before it ends.
registerExitDrain(() => recorder.flush().then(() => undefined));

/** Records the time on `game` until the returned function is called. */
export function recordGameAnalysis(game: AnalysedGame): { input: () => void; end: () => void } {
    recorder.begin(game);
    return {
        input: recorder.input,
        end: () => {
            void recorder.end().then((written) => {
                // An open Training page reads the entry; while the game is still open it need not.
                if (written > 0) getDefaultStore().set(coachNotebookRevisionAtom, (n) => n + 1);
            });
        },
    };
}
