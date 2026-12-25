import type {
    PracticeAttemptInput,
    PracticeMistake,
    PracticeSessionStart,
    PracticeSurface,
} from "@/bindings";
import type { Chess, Move } from "chessops";
import { makeSan } from "chessops/san";
import { uciMove, uciPosition, walkUciLine } from "@/utils/uciLine";
import {
    isAnotherDaysTraining,
    MAX_RECORDED_MISTAKES,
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
 * endgame is never refused; its `line` then names how many moves there were, and the wrong moves the
 * trainer passes, at most {@link MAX_RECORDED_MISTAKES}.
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
        append(
            tabId: string,
            subject: string,
            attempt: Omit<PracticeAttemptInput, "line">,
            mistakes: readonly PracticeMistake[] = [],
        ) {
            const open = sessions.get(tabId);
            const goesOn =
                open?.start.subject === subject && !isAnotherDaysTraining(open.last, attempt.at);
            if (!goesOn) end(tabId);
            const start = goesOn ? open.start : { id: id(), surface, subject };
            sessions.set(tabId, { start, last: attempt.at });
            const ownMoves = attempt.moves.length;
            void recorder.append(start, {
                ...attempt,
                ...((ownMoves > MAX_RECORDED_MOVES || mistakes.length > 0) && {
                    line: { ownMoves, mistakes: mistakes.slice(0, MAX_RECORDED_MISTAKES) },
                }),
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

/**
 * The last move of the UCI `line` from `fen` as a wrong move: the position it was played in, its SAN
 * and that of `correct`. `null` for a line that cannot be walked.
 */
export function mistakeOf(
    fen: string,
    line: readonly string[],
    correct: string | null,
    reason: PracticeMistake["reason"],
): PracticeMistake | null {
    try {
        const [before, played] = walkUciLine(fen, line).slice(-2);
        if (!before || !played) return null;
        return {
            fen: before.fen,
            played: played.san,
            correct: correct && walkUciLine(before.fen, [correct])[1]!.san,
            reason,
        };
    } catch {
        return null;
    }
}
