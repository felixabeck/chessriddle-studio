import type { Color, Move } from "chessops";
import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { normalizeEngineOptions } from "@/components/engines/engineOptions";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type {
    MistakeAttempt,
    MistakeExercise,
    MistakePracticePhase,
    MistakePracticeSession,
} from "@/state/atoms";
import type { ReportGoMode } from "@/state/reportSettings";
import { isMajorMistakeAnnotation, isMistakeAnnotation } from "@/utils/annotation";
import { uciNormalize } from "@/utils/chess";
import { lastMoveSquares, positionFromFen } from "@/utils/chessops";
import { type LocalEngine, withWinDrawLoss } from "@/utils/engines";
import type { KeyMomentItem } from "@/utils/gameReview";
import { judgeReport } from "@/utils/score";
import { getNodeAtPath, type TreeNode } from "@/utils/treeReducer";

/**
 * The engine's `?` and `??` moves of both sides, in game order. A mark the player changed or
 * removed is their decision, so that move is no exercise; neither is one without a better line.
 */
export function buildMistakeExercises(
    items: readonly KeyMomentItem[],
    root: TreeNode,
): Record<Color, MistakeExercise[]> {
    const exercises: Record<Color, MistakeExercise[]> = { white: [], black: [] };
    for (const item of items) {
        if (item.override || !isMajorMistakeAnnotation(item.engineMark)) continue;
        if (item.betterLine.length === 0) continue;
        exercises[item.color].push({
            fen: item.beforeFen,
            previousMove: lastMoveSquares(getNodeAtPath(root, item.beforePath)) ?? null,
            halfMoves: item.halfMoves,
            playedSan: item.san,
            betterLine: item.betterLine,
        });
    }
    return exercises;
}

export function startMistakePractice(
    source: Pick<MistakePracticeSession, "documentId" | "goMode" | "exercises">,
    side: Color,
): MistakePracticeSession {
    return {
        documentId: source.documentId,
        goMode: source.goMode,
        exercises: source.exercises,
        side,
        index: 0,
        phase: { kind: "solving" },
        found: 0,
    };
}

/** Whether the board takes a move: an exercise is open and no verdict is being waited for. */
export function takesAttempt(phase: MistakePracticePhase): boolean {
    return phase.kind === "solving" || phase.kind === "wrong" || phase.kind === "unchecked";
}

export function nextExercise(session: MistakePracticeSession): MistakePracticeSession {
    const index = session.index + 1;
    return index < session.exercises[session.side].length
        ? { ...session, index, phase: { kind: "solving" } }
        : { ...session, phase: { kind: "finished" } };
}

export type AttemptVerdict = "good" | "mistake" | "unknown";

/** The tried move as the report's move lists write it, or `null` when it is not legal. */
export function describeAttempt(fen: string, move: Move): MistakeAttempt | null {
    const [position] = positionFromFen(fen);
    if (!position?.isLegal(move)) return null;
    return { uci: uciNormalize(position, move), san: makeSan(position, move) };
}

/**
 * The verdict that needs no engine: the review's better move and checkmate are good, the move
 * played in the game is the mistake itself. `null` leaves every other move to the engine.
 */
export function knownVerdict(exercise: MistakeExercise, attempt: MistakeAttempt) {
    if (attempt.san === exercise.betterLine[0] || attempt.san.endsWith("#")) return "good";
    return attempt.san === exercise.playedSan ? "mistake" : null;
}

/**
 * Judges a tried move as the report judges a played one: the engine searches the position before
 * and after it to the review's limit, and `judgeReport` compares the two. A move the report would
 * mark `?!`, `?` or `??` is a mistake. Aborting `signal` cancels the native search.
 */
export async function checkAttempt({
    tab,
    engine,
    goMode,
    exercise,
    move,
    attempt,
    signal,
}: {
    tab: string;
    engine: LocalEngine;
    goMode: ReportGoMode;
    exercise: MistakeExercise;
    move: Move;
    attempt: MistakeAttempt;
    signal: AbortSignal;
}): Promise<AttemptVerdict> {
    const [after] = positionFromFen(exercise.fen);
    if (!after) return "unknown";
    after.play(move);

    const operationId = await tauri.prepareAnalysis(tab, { signal });
    const cancel = () => {
        tauri.cancelAnalysis(operationId).catch((error: unknown) => {
            warnSafely(
                `Practice mistakes: cancelling check ${operationId} failed (${safeFailureContext(error).message})`,
            );
        });
    };
    if (signal.aborted) {
        cancel();
        return "unknown";
    }
    signal.addEventListener("abort", cancel, { once: true });
    try {
        const { positions } = await tauri.analyzeGame(
            operationId,
            tab,
            engine.handle,
            engine.id,
            goMode,
            {
                annotateNovelties: false,
                fen: exercise.fen,
                referenceDb: null,
                moves: [attempt.uci],
            },
            withWinDrawLoss(normalizeEngineOptions(engine.settings ?? [])),
        );
        const [before, reached] = positions;
        const judged =
            before?.best.length > 0 &&
            reached !== undefined &&
            (reached.best.length > 0 || reached.terminal !== null);
        if (!judged) return "unknown";
        const marks = judgeReport(positions, [
            { fen: exercise.fen, move: null, halfMoves: exercise.halfMoves - 1 },
            { fen: makeFen(after.toSetup()), move, halfMoves: exercise.halfMoves },
        ]);
        return isMistakeAnnotation(marks[1]) ? "mistake" : "good";
    } finally {
        signal.removeEventListener("abort", cancel);
    }
}
