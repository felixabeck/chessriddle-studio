import type { PracticeAttemptInput, PracticeSessionStart, PracticeSurface } from "@/bindings";
import type { Chess, Move } from "chessops";
import { makeSan } from "chessops/san";
import { uciMove, uciPosition } from "@/utils/uciLine";
import {
    isAnotherDaysTraining,
    MAX_RECORDED_MOVES,
    MAX_RECORDED_MS,
    type PracticeSessionRecorder,
    practiceSessionRecorder,
} from "@/utils/coach/practiceSessionRecorder";

/**
 * One practice session per tab for a trainer that keeps no session of its own: the offline
 * puzzles and the endgame trainer (d-20261220-20). The tab's first recorded exercise starts it, an
 * exercise of another subject (another puzzle database) or of another day's training
 * ({@link isAnotherDaysTraining}) ends it and starts the next one, and
 * `end` (the tab's close) ends it. An attempt is cut to the bounds the store takes, so a long
 * endgame is never refused.
 */
export function createTabPracticeSessions(
    surface: PracticeSurface,
    recorder: Pick<PracticeSessionRecorder, "append" | "end"> = practiceSessionRecorder,
    id: () => string = () => crypto.randomUUID(),
) {
    const sessions = new Map<string, { start: PracticeSessionStart; last: number }>();
    const end = (tabId: string) => {
        const session = sessions.get(tabId);
        if (!session) return;
        sessions.delete(tabId);
        recorder.end(session.start.id);
    };
    return {
        append(tabId: string, subject: string, attempt: PracticeAttemptInput) {
            const open = sessions.get(tabId);
            const goesOn =
                open?.start.subject === subject && !isAnotherDaysTraining(open.last, attempt.at);
            if (!goesOn) end(tabId);
            const start = goesOn ? open.start : { id: id(), surface, subject };
            sessions.set(tabId, { start, last: attempt.at });
            void recorder.append(start, {
                ...attempt,
                moves: attempt.moves.slice(0, MAX_RECORDED_MOVES),
                responseMs: Math.min(MAX_RECORDED_MS, Math.max(0, Math.round(attempt.responseMs))),
            });
        },
        end,
    };
}

export type TabPracticeSessions = ReturnType<typeof createTabPracticeSessions>;

/**
 * The SAN of every move of the UCI `line` from `fen` that the side to move at `fen` played: the
 * first, third, fifth… An illegal move ends the line there.
 */
export function ownMovesSan(fen: string, line: readonly string[]): string[] {
    const own: string[] = [];
    let pos: Chess;
    try {
        pos = uciPosition(fen);
    } catch {
        return own;
    }
    for (const [index, token] of line.entries()) {
        let move: Move;
        try {
            move = uciMove(pos, token);
        } catch {
            break;
        }
        if (index % 2 === 0) own.push(makeSan(pos, move));
        pos.play(move);
    }
    return own;
}
