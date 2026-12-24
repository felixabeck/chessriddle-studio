import { type Board, type Color, isNormal, type Move, makeUci, opposite, parseUci } from "chessops";
import { normalizeMove } from "chessops/chess";
import { INITIAL_FEN, makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import type { ReportPosition, Score, ScoreValue } from "@/bindings";
import {
    ANNOTATION_INFO,
    type BasicAnnotation,
    isBasicAnnotation,
    isMajorMistakeAnnotation,
    isMistakeAnnotation,
    type MomentAnnotation,
    nagGlyph,
} from "./annotation";
import { reportFingerprint } from "./chess";
import { positionFromFen } from "./chessops";
import {
    type ClockHeaders,
    clockMoveNumber,
    instantMovesClock,
    moverOf,
    moveTimeSpent,
    readClock,
    type SideTiming,
    sideTiming,
    timePerMove,
} from "./clock";
import { splitPgnComment } from "./pgnComment";
import { getWinChance, INITIAL_SCORE, judgeReport, normalizeScore, whiteWinChance } from "./score";
import { type ReportSummary, type TreeNode, treeIteratorPlayedLine } from "./treeReducer";

/**
 * Version of the review derivation rules (`judgeReport`, `classifyMistake`, `buildReviewFacts`,
 * `deriveReport`, and time-trouble thresholds). Raise whenever a threshold, kind, or rule that
 * changes a stored review's marks, facts, mistake kinds or missing count changes. Extra score
 * detail that old reviews simply lack (the terminal draw's win/draw/loss) does not raise it:
 * readers fall back when it is absent, and raising it would re-review every stored game. Nor does
 * the native sacrifice rule: `correctStoredSacrificeMarks` corrects stored marks on reading, and
 * can go when this version is raised. Nor does the reading of the clocks (`sideTiming`): no
 * analysis depends on it, and raising `GAME_SHEET_VERSION` writes every summary again.
 */
export const REVIEW_RULES_VERSION = 1;

/** Win-chance thresholds (0–100) for ahead / behind bands and mistake kinds (D3). */
export const WIN_CHANCE_AHEAD_THRESHOLD = 75;
export const WIN_CHANCE_BEHIND_THRESHOLD = 25;
/** Minimum pawn-equivalent swing for material mistake kinds (D3). */
export const MATERIAL_SWING_THRESHOLD = 2;
/** Maximum plies walked to find a quiet point for material swing (D3). */
export const MATERIAL_SWING_MAX_PLIES = 8;
/** Time-trouble floor in seconds and base-time fraction (D3). */
export const TIME_TROUBLE_MIN_SECONDS = 30;
export const TIME_TROUBLE_BASE_FRACTION = 0.05;
/** Minimum fraction of mainline moves carrying a clock to show the time strip (D3). */
export const TIME_STRIP_MIN_CLOCK_FRACTION = 0.5;
/** Maximum review facts persisted in a report summary (D3). */
export const MAX_REVIEW_FACTS = 256;
/** Maximum plies stored for a generated report variation or review-fact better line. */
export const MAX_GENERATED_ANALYSIS_VARIATION_PLIES = 10;
/** Upper bound on a single SAN token stored inside a review fact. */
export const MAX_REVIEW_FACT_SAN_LENGTH = 16;

const PIECE_VALUES = {
    pawn: 1,
    knight: 3,
    bishop: 3,
    rook: 5,
    queen: 9,
} as const;

const DRAW_SCORE: ScoreValue = { type: "cp", value: 0 };
/** A finished draw, as per-mille win/draw/loss: certain. */
const TERMINAL_DRAW_WDL: [number, number, number] = [0, 1000, 0];

export const MISTAKE_KINDS = [
    "allowsMate",
    "missesMate",
    "losesMaterial",
    "missesMaterial",
    "missesWin",
    "decisive",
] as const;

export type MistakeKind = (typeof MISTAKE_KINDS)[number];

/** Shared translated label for the six classified Game Review mistake kinds. */
export function formatMistakeKind(t: (key: string) => string, kind: MistakeKind): string {
    switch (kind) {
        case "allowsMate":
            return t("Board.Analysis.Report.MistakeKind.AllowsMate");
        case "missesMate":
            return t("Board.Analysis.Report.MistakeKind.MissesMate");
        case "losesMaterial":
            return t("Board.Analysis.Report.MistakeKind.LosesMaterial");
        case "missesMaterial":
            return t("Board.Analysis.Report.MistakeKind.MissesMaterial");
        case "missesWin":
            return t("Board.Analysis.Report.MistakeKind.MissesWin");
        case "decisive":
            return t("Board.Analysis.Report.MistakeKind.Decisive");
    }
}

/** Persisted review fact for one mainline move marked `?!`, `?` or `??`. */
export interface ReviewFact {
    /** 1-based mainline index (`mainline[mainlineIndex]`). */
    mainlineIndex: number;
    kind: MistakeKind | null;
    /** Engine's better line from the position before the move, in SAN. */
    betterLine: string[];
}

/** One engine move-quality mark from a finished review, persisted in `ReportSummary.judgement`. */
export interface ReviewJudgementEntry {
    /** 1-based mainline index (`mainline[mainlineIndex]`). */
    mainlineIndex: number;
    mark: BasicAnnotation;
}

export interface PlayedUciStep {
    move: Move;
    san: string;
    fen: string;
    isCapture: boolean;
    isCheckmate: boolean;
    isStalemate: boolean;
    material: Record<Color, number>;
}

function sideMaterial(board: Board, color: Color): number {
    const pieces = board[color];
    return (
        pieces.intersect(board.pawn).size() * PIECE_VALUES.pawn +
        pieces.intersect(board.knight).size() * PIECE_VALUES.knight +
        pieces.intersect(board.bishop).size() * PIECE_VALUES.bishop +
        pieces.intersect(board.rook).size() * PIECE_VALUES.rook +
        pieces.intersect(board.queen).size() * PIECE_VALUES.queen
    );
}

function boardMaterial(board: Board): Record<Color, number> {
    return {
        white: sideMaterial(board, "white"),
        black: sideMaterial(board, "black"),
    };
}

function isCaptureMove(
    board: Board,
    turn: Color,
    epSquare: number | undefined,
    move: Move,
): boolean {
    if (!isNormal(move)) return false;
    return (
        board[opposite(turn)].has(move.to) || (board.pawn.has(move.from) && move.to === epSquare)
    );
}

/**
 * Plays up to `maxPlies` UCI moves from `fen` using chessops, stopping at the first unparsable or
 * illegal move. Shared by `buildReviewFacts` and material-swing calculation.
 */
export function playUciLine(
    fen: string,
    uciMoves: readonly string[],
    maxPlies: number,
): PlayedUciStep[] {
    const [position] = positionFromFen(fen);
    if (!position) return [];
    const steps: PlayedUciStep[] = [];
    for (const uci of uciMoves.slice(0, maxPlies)) {
        const parsed = parseUci(uci);
        if (!parsed) break;
        const move = normalizeMove(position, parsed);
        if (!position.isLegal(move)) break;
        const isCapture = isCaptureMove(position.board, position.turn, position.epSquare, move);
        const san = makeSan(position, move);
        position.play(move);
        steps.push({
            move,
            san,
            fen: makeFen(position.toSetup()),
            isCapture,
            isCheckmate: position.isCheckmate(),
            isStalemate: position.isStalemate(),
            material: boardMaterial(position.board),
        });
    }
    return steps;
}

/**
 * Mover-relative material swing of `uciMoves` from `fenBefore`, evaluated at the latest quiet
 * point within the first `MATERIAL_SWING_MAX_PLIES` plies. Returns `null` when the FEN is invalid
 * or the line has no quiet point.
 */
export function computeMaterialSwing(
    fenBefore: string,
    uciMoves: readonly string[],
    mover: Color,
): number | null {
    const [position] = positionFromFen(fenBefore);
    if (!position) return null;
    const enemy = opposite(mover);
    const initial = sideMaterial(position.board, mover) - sideMaterial(position.board, enemy);
    // Play one extra ply so ply `MATERIAL_SWING_MAX_PLIES` can see whether the next move captures.
    const steps = playUciLine(fenBefore, uciMoves, MATERIAL_SWING_MAX_PLIES + 1);
    const maxIndex = Math.min(steps.length, MATERIAL_SWING_MAX_PLIES);
    let latestQuietSwing: number | null = null;
    for (let i = 0; i < maxIndex; i++) {
        const step = steps[i];
        const next = steps[i + 1];
        const isQuiet =
            step.isCheckmate || step.isStalemate || (next !== undefined && !next.isCapture);
        if (isQuiet) {
            latestQuietSwing = step.material[mover] - step.material[enemy] - initial;
        }
    }
    return latestQuietSwing;
}

function moverValue(score: ScoreValue, color: Color): number {
    return color === "white" ? score.value : -score.value;
}

export interface ClassifyMistakeInput {
    fenBefore: string;
    playedMove: Move | null;
    color: Color;
    beforeScore: ScoreValue;
    afterScore: ScoreValue;
    betterLineUci: readonly string[];
    afterLineUci: readonly string[];
}

/**
 * Classifies a mistake (mover-relative, first matching rule wins). Returns `null` when none of the
 * six rules match.
 */
export function classifyMistake({
    fenBefore,
    playedMove,
    color,
    beforeScore,
    afterScore,
    betterLineUci,
    afterLineUci,
}: ClassifyMistakeInput): MistakeKind | null {
    const beforeView = moverValue(beforeScore, color);
    const afterView = moverValue(afterScore, color);
    const beforeBeingMated = beforeScore.type === "mate" && beforeView < 0;
    const afterBeingMated = afterScore.type === "mate" && afterView < 0;
    if (!beforeBeingMated && afterBeingMated) return "allowsMate";

    const beforeHadMate = beforeScore.type === "mate" && beforeView > 0;
    const afterHasMate = afterScore.type === "mate" && afterView > 0;
    if (beforeHadMate && !afterHasMate) return "missesMate";

    const betterSwing = computeMaterialSwing(fenBefore, betterLineUci, color);
    const playedSwing = playedMove
        ? computeMaterialSwing(fenBefore, [makeUci(playedMove), ...afterLineUci], color)
        : null;
    if (playedSwing !== null && betterSwing !== null) {
        if (
            playedSwing <= -MATERIAL_SWING_THRESHOLD &&
            playedSwing <= betterSwing - MATERIAL_SWING_THRESHOLD
        ) {
            return "losesMaterial";
        }
        if (
            betterSwing >= MATERIAL_SWING_THRESHOLD &&
            betterSwing >= playedSwing + MATERIAL_SWING_THRESHOLD
        ) {
            return "missesMaterial";
        }
    }

    const beforeWin = getWinChance(normalizeScore(beforeScore, color));
    const afterWin = getWinChance(normalizeScore(afterScore, color));
    if (beforeWin >= WIN_CHANCE_AHEAD_THRESHOLD && afterWin < WIN_CHANCE_AHEAD_THRESHOLD) {
        return "missesWin";
    }
    if (beforeWin > WIN_CHANCE_BEHIND_THRESHOLD && afterWin <= WIN_CHANCE_BEHIND_THRESHOLD) {
        return "decisive";
    }

    return null;
}

/**
 * Builds persisted review facts for a finished report: one entry per mainline move marked `?!`,
 * `?` or `??`, capped at `MAX_REVIEW_FACTS` in game order.
 */
export function buildReviewFacts(
    positions: readonly ReportPosition[],
    nodes: readonly Pick<TreeNode, "fen" | "move" | "halfMoves">[],
    marks: readonly (BasicAnnotation | null)[],
): ReviewFact[] {
    const length = Math.min(positions.length, nodes.length, marks.length);
    const facts: ReviewFact[] = [];
    for (let i = 1; i < length; i++) {
        const mark = marks[i];
        if (!isMistakeAnnotation(mark)) continue;
        if (facts.length >= MAX_REVIEW_FACTS) break;

        const before = positions[i - 1];
        const after = positions[i];
        const parentNode = nodes[i - 1];
        const movedNode = nodes[i];
        const color = moverOf(movedNode);

        const betterLineUci = before.best[0]?.uciMoves ?? [];
        const betterLine = playUciLine(
            parentNode.fen,
            betterLineUci,
            MAX_GENERATED_ANALYSIS_VARIATION_PLIES,
        ).map((step) => step.san);

        const beforeScore = before.best[0]?.score.value;
        const afterScore = after.terminal === "draw" ? DRAW_SCORE : after.best[0]?.score.value;
        const kind =
            beforeScore && afterScore
                ? classifyMistake({
                      fenBefore: parentNode.fen,
                      playedMove: movedNode.move,
                      color,
                      beforeScore,
                      afterScore,
                      betterLineUci,
                      afterLineUci: after.best[0]?.uciMoves ?? [],
                  })
                : null;

        facts.push({ mainlineIndex: i, kind, betterLine });
    }
    return facts;
}

export interface DerivedReportEvaluation {
    score: Score | null;
    depth: number | null;
}

/** Pure derivation result produced from a whole-game engine analysis and its mainline nodes (O5). */
export interface DerivedReport {
    evaluations: DerivedReportEvaluation[];
    marks: (BasicAnnotation | null)[];
    facts: ReviewFact[];
    missingEvaluations: number;
}

/**
 * Derives per-position scores and depths, move marks, review facts, and the missing-evaluation
 * count from engine `positions` and the corresponding mainline `nodes` (root first).
 */
export function deriveReport(
    positions: readonly ReportPosition[],
    nodes: readonly Pick<TreeNode, "fen" | "move" | "halfMoves">[],
): DerivedReport {
    const length = Math.min(positions.length, nodes.length);
    const marks = judgeReport(positions, nodes);
    const evaluations: DerivedReportEvaluation[] = [];
    let drawWritten = false;
    let missingEvaluations = 0;

    for (let index = 0; index < length; index++) {
        const position = positions[index];
        if (position.best.length > 0) {
            evaluations.push({
                score: position.best[0].score,
                depth: position.best[0].depth,
            });
        } else if (position.terminal === "draw" && !drawWritten) {
            // Bare kings included: the renderer's chess library may still see legal moves there.
            evaluations.push({
                score: { value: DRAW_SCORE, wdl: TERMINAL_DRAW_WDL },
                depth: null,
            });
            drawWritten = true;
        } else {
            evaluations.push({ score: null, depth: null });
            if (position.terminal === null) {
                missingEvaluations += 1;
            }
        }
    }

    const facts = buildReviewFacts(positions, nodes, marks);

    return {
        evaluations,
        marks,
        facts,
        missingEvaluations,
    };
}

export interface SummaryMoveRef {
    /** 1-based mainline index (`mainline[mainlineIndex]`). */
    mainlineIndex: number;
    halfMoves: number;
    moveNumber: number;
    color: Color;
    san: string;
}

export type GameSummary =
    | {
          kind: "stayedBalanced";
          turningPoint: null;
      }
    | {
          kind: "tookLead";
          side: Color;
          move: SummaryMoveRef;
          turningPoint: number;
      }
    | {
          kind: "turnedGame";
          side: Color;
          move: SummaryMoveRef;
          turningPoint: number;
      }
    | {
          kind: "balancedAgain";
          side: Color;
          aheadMove: SummaryMoveRef;
          balancedMove: SummaryMoveRef;
          turningPoint: null;
      };

type EvalBand = "white" | "black" | "balanced";

function bandForWinChance(winChance: number): EvalBand {
    if (winChance >= WIN_CHANCE_AHEAD_THRESHOLD) return "white";
    if (winChance <= WIN_CHANCE_BEHIND_THRESHOLD) return "black";
    return "balanced";
}

function toSummaryMoveRef(mainlineIndex: number, node: TreeNode): SummaryMoveRef {
    return {
        mainlineIndex,
        halfMoves: node.halfMoves,
        moveNumber: Math.ceil(node.halfMoves / 2),
        color: moverOf(node),
        san: node.san ?? "",
    };
}

/**
 * Summarises the played moves from their White-relative win chances (O3). Returns `null` when the game
 * has no moves, any played position lacks a saved evaluation and is not terminal, or the start
 * position is outside the balanced band.
 */
export function summarizeGame(root: TreeNode): GameSummary | null {
    const mainline = Array.from(treeIteratorPlayedLine(root));
    if (mainline.length < 2) return null;

    const bands: EvalBand[] = [];
    for (const { node } of mainline) {
        const winChance = whiteWinChance(node.score, node.fen);
        if (winChance === null) return null;
        bands.push(bandForWinChance(winChance));
    }

    if (bands[0] !== "balanced") return null;

    const finalBand = bands[bands.length - 1];
    let finalStart = bands.length - 1;
    while (finalStart > 0 && bands[finalStart - 1] === finalBand) {
        finalStart -= 1;
    }

    if (finalBand === "balanced") {
        if (finalStart === 0) {
            return { kind: "stayedBalanced", turningPoint: null };
        }
        const aheadSide = bands[finalStart - 1] as Color;
        let aheadStart = finalStart - 1;
        while (aheadStart > 0 && bands[aheadStart - 1] === aheadSide) {
            aheadStart -= 1;
        }
        return {
            kind: "balancedAgain",
            side: aheadSide,
            aheadMove: toSummaryMoveRef(aheadStart, mainline[aheadStart].node),
            balancedMove: toSummaryMoveRef(finalStart, mainline[finalStart].node),
            turningPoint: null,
        };
    }

    const otherSide = opposite(finalBand);
    let otherAheadEarlier = false;
    for (let i = 1; i < finalStart; i++) {
        if (bands[i] === otherSide) {
            otherAheadEarlier = true;
            break;
        }
    }

    return {
        kind: otherAheadEarlier ? "turnedGame" : "tookLead",
        side: finalBand,
        move: toSummaryMoveRef(finalStart, mainline[finalStart].node),
        turningPoint: finalStart,
    };
}

export interface MoveTimeEntry {
    /** 1-based mainline index (`mainline[mainlineIndex]`). */
    mainlineIndex: number;
    halfMoves: number;
    color: Color;
    san: string;
    /** Mover's remaining clock after the move, in seconds, or `null` when absent. */
    clock: number | null;
    /** Seconds spent on this move, or `null` when unknown or time was added. */
    spent: number | null;
    /** Whether the mover's clock after this move is at or below the time-trouble threshold. */
    inTimeTrouble: boolean;
    /**
     * Set when the move has no recorded clock and lies before its side's first recorded one:
     * `clock` is then the opening fill (`instantMovesClock`) and `spent` is 0, an assumption, not a
     * reading.
     */
    estimated?: true;
}

export interface GameTimeUsage {
    moves: MoveTimeEntry[];
    /** True when at least half of the played moves carry a recorded clock. */
    showTimeStrip: boolean;
}

/** Whether a remaining clock (in seconds) is at or below the time-trouble threshold (O4). */
export function isTimeTrouble(clock: number | null, baseSeconds: number | null): boolean {
    if (clock === null || !Number.isFinite(clock)) return false;
    const threshold =
        baseSeconds !== null && Number.isFinite(baseSeconds)
            ? Math.max(TIME_TROUBLE_MIN_SECONDS, baseSeconds * TIME_TROUBLE_BASE_FRACTION)
            : TIME_TROUBLE_MIN_SECONDS;
    return clock <= threshold;
}

/**
 * Derives per-move time spent, time trouble and time-strip eligibility for the played moves (O4).
 */
export function getMoveTimeUsage(root: TreeNode, headers: ClockHeaders): GameTimeUsage {
    const timing: Record<Color, SideTiming> = {
        white: sideTiming(headers, "white", root),
        black: sideTiming(headers, "black", root),
    };
    const startingTime = ({ control }: SideTiming) =>
        control ? control[0].seconds / 1000 : undefined;
    const base: Record<Color, number | undefined> = {
        white: startingTime(timing.white),
        black: startingTime(timing.black),
    };
    const previousClock: Record<Color, number | undefined> = { ...base };
    const recordedClock = (node: TreeNode) =>
        node.clock !== undefined && Number.isFinite(node.clock) ? node.clock : null;

    // The opening fill covers a side's moves before its first recorded clock, and only when that
    // side records one at all.
    const recordsClock: Record<Color, boolean> = { white: false, black: false };
    const played = Array.from(treeIteratorPlayedLine(root), ({ node }) => node).slice(1);
    for (const node of played) {
        if (recordedClock(node) !== null) recordsClock[moverOf(node)] = true;
    }
    const inOpening: Record<Color, boolean> = { white: true, black: true };
    const firstMove: Record<Color, number | null> = { white: null, black: null };

    const moves: MoveTimeEntry[] = [];
    let clockedMoves = 0;

    for (const [index, node] of played.entries()) {
        const mainlineIndex = index + 1;
        const color = moverOf(node);
        const { control } = timing[color];
        const moveNumber = clockMoveNumber(node.halfMoves);
        firstMove[color] ??= moveNumber;
        const recorded = recordedClock(node);
        if (recorded !== null) {
            clockedMoves += 1;
            inOpening[color] = false;
        }
        const estimated =
            recorded === null && inOpening[color] && recordsClock[color] && control !== null;

        let clock: number | null = null;
        let spent: number | null = null;
        if (estimated) {
            clock = instantMovesClock(control, firstMove[color], moveNumber);
            spent = 0;
        } else if (recorded !== null) {
            clock = readClock(recorded, timing[color]).left;
            spent =
                moveTimeSpent({
                    timing: timing[color],
                    recorded,
                    previous: previousClock[color],
                    moveNumber,
                    isFirstMove: moveNumber === firstMove[color],
                }) ?? null;
        }
        previousClock[color] = clock ?? undefined;

        moves.push({
            mainlineIndex,
            halfMoves: node.halfMoves,
            color,
            san: node.san ?? "",
            clock,
            spent,
            // A filled clock is an assumption: it never marks time trouble. Nor does a time per
            // move, which is full again on the next one.
            inTimeTrouble:
                !estimated &&
                timePerMove(control) === null &&
                isTimeTrouble(clock, base[color] ?? null),
            ...(estimated ? { estimated: true as const } : {}),
        });
    }

    return {
        moves,
        showTimeStrip:
            moves.length > 0 && clockedMoves / moves.length >= TIME_STRIP_MIN_CLOCK_FRACTION,
    };
}

/** NAG codes of the six move-quality marks (`!`, `?`, `!!`, `??`, `!?`, `?!`) among `nags`. */
export function moveQualityNagCodes(nags: readonly number[]): number[] {
    return nags.filter((code) => {
        const glyph = nagGlyph(code);
        return glyph !== undefined && isBasicAnnotation(glyph);
    });
}

/**
 * What became of a move-quality mark a game report wrote on a move. The single definition read by
 * `writeReportMarks`, `setAnnotation`, `resolveMainlineJudgements` and `isGameAnnotatedByPlayer`:
 *
 * - `"report"`: the report's mark stands untouched. `node.reportMark` names the node's one
 *   move-quality mark; the engine's judgement decides whether the move is a key moment, and a
 *   later report replaces the mark in every marks mode.
 * - `"changed"`: the report wrote a mark and the player replaced it with another
 *   (`node.reportMarkOverridden` and a move-quality mark is present). Only the player's mark
 *   decides whether the move is a key moment; a later report leaves it unless it runs with "All
 *   moves".
 * - `"removed"`: the report wrote a mark and the player removed it (`node.reportMarkOverridden`
 *   and no move-quality mark). The engine's judgement no longer makes the move a key moment, and
 *   a later report writes no mark there unless it runs with "All moves".
 * - `null`: no report mark is involved. Any move-quality mark is the game's own: set by the
 *   player, brought in with an import or written by an earlier review before the game was saved
 *   (`getPlayerSetMark` names the first case while the session knows it), and both the game's and
 *   the engine's marks count. A stale `reportMark` that no longer names the move's one mark (an edit that bypassed
 *   `setAnnotation`) also reads as `null`.
 *
 * Both fields live in session and tab storage only, never in PGN, so a saved and reopened game
 * reads `null` on every move.
 */
export type ReportMarkState = "report" | "changed" | "removed" | null;

export function getReportMarkState(
    node: Pick<TreeNode, "nags" | "reportMark" | "reportMarkOverridden">,
): ReportMarkState {
    const present = moveQualityNagCodes(node.nags);
    if (node.reportMarkOverridden === true) return present.length > 0 ? "changed" : "removed";
    if (node.reportMark === undefined) return null;
    return present.length === 1 && present[0] === node.reportMark ? "report" : null;
}

/**
 * Returns the move-quality mark a game report wrote on `node` while it still stands
 * (`getReportMarkState` is `"report"`), or `null`.
 */
export function getReportOwnedMark(
    node: Pick<TreeNode, "nags" | "reportMark" | "reportMarkOverridden">,
): BasicAnnotation | null {
    if (getReportMarkState(node) !== "report") return null;
    const glyph = nagGlyph(node.reportMark!);
    return glyph && isBasicAnnotation(glyph) ? glyph : null;
}

/** The NAGs of `node` to show: without the mark a game report wrote unless `engineMarks`. */
export function shownNags(
    node: Pick<TreeNode, "nags" | "reportMark" | "reportMarkOverridden">,
    engineMarks: boolean,
): readonly number[] {
    if (engineMarks || getReportMarkState(node) !== "report") return node.nags;
    return node.nags.filter((code) => code !== node.reportMark);
}

/**
 * Returns the move-quality mark the player set by hand on `node` in this session while it is still
 * the move's one move-quality mark, or `null`. A mark without it is of unknown origin.
 */
export function getPlayerSetMark(
    node: Pick<TreeNode, "nags" | "playerSetMark">,
): BasicAnnotation | null {
    if (node.playerSetMark === undefined) return null;
    const present = moveQualityNagCodes(node.nags);
    if (present.length !== 1 || present[0] !== node.playerSetMark) return null;
    const glyph = nagGlyph(node.playerSetMark);
    return glyph && isBasicAnnotation(glyph) ? glyph : null;
}

/**
 * Records that the player is setting, changing or removing `node`'s move-quality mark
 * (`setAnnotation`, before the nags change). A mark the report wrote becomes an override
 * (`"changed"` or `"removed"` once the nags are updated); an override stays one; a stale
 * `reportMark` is dropped. `recordPlayerMarkSet` follows once the nags are updated.
 */
export function recordPlayerMarkEdit(node: TreeNode): void {
    if (getReportMarkState(node) === "report") node.reportMarkOverridden = true;
    delete node.reportMark;
}

/**
 * Records, after the player's edit of `node`'s move-quality mark (`setAnnotation`), the mark the
 * player set there by hand, or none when the edit left the move without one.
 */
export function recordPlayerMarkSet(node: TreeNode): void {
    const present = moveQualityNagCodes(node.nags);
    if (present.length === 1) node.playerSetMark = present[0];
    else delete node.playerSetMark;
}

/**
 * Records that a report wrote `code` (or nothing) on `node` and now owns the move's mark: the
 * report's mark replaces whatever stood, and any earlier override and the player's hand-set mark
 * end.
 */
export function recordReportMarkWrite(node: TreeNode, code: number | undefined): void {
    delete node.reportMarkOverridden;
    delete node.playerSetMark;
    if (code === undefined) delete node.reportMark;
    else node.reportMark = code;
}

function nodeHasPlayerAnnotation(node: TreeNode): boolean {
    if (node.comment.trim().length > 0) return true;
    if (node.startingComment && splitPgnComment(node.startingComment).text.trim().length > 0) {
        return true;
    }
    const markState = getReportMarkState(node);
    // Removing the report's mark is the player acting on the game too.
    if (markState === "removed") return true;
    const reportOwnedCode = markState === "report" ? node.reportMark : undefined;
    const noveltyCode = ANNOTATION_INFO.N.nag;
    for (const code of node.nags) {
        if (code === noveltyCode) continue;
        if (reportOwnedCode !== undefined && code === reportOwnedCode) continue;
        return true;
    }
    return false;
}

/**
 * Whether the player has annotated this game (F6): any node of the tree outside the report's own
 * lines carries a written comment (`comment` with text, or `startingComment` whose prose has text;
 * `commands`, the clock and a command-only starting comment do not count) or a symbol the report
 * did not write (any NAG except the novelty mark and except a move-quality mark that `reportMark`
 * names), or a move whose report mark the player removed (`getReportMarkState` `"removed"`).
 *
 * The report's own lines match `removeReportLines`: a child at index > 0 of a main-line node with
 * `reportLine === true`, with its subtree. A promoted report line at `children[0]` is the played
 * move and is examined like any other node.
 */
export function isGameAnnotatedByPlayer(root: TreeNode): boolean {
    const stack: { node: TreeNode; onMainline: boolean }[] = [{ node: root, onMainline: true }];
    while (stack.length > 0) {
        const { node, onMainline } = stack.pop()!;
        if (nodeHasPlayerAnnotation(node)) return true;
        for (let i = 0; i < node.children.length; i++) {
            const child = node.children[i];
            if (onMainline && i > 0 && child.reportLine === true) continue;
            stack.push({ node: child, onMainline: onMainline && i === 0 });
        }
    }
    return false;
}

type KeyMomentMoverRole = "userOrUnknown" | "opponent";

interface KeyMomentRuleRow {
    engine: ReadonlySet<BasicAnnotation>;
    player: ReadonlySet<MomentAnnotation>;
}

/**
 * F3 key-moment inclusion table, one row per mover role. The interesting mark `!?` makes no key
 * moment from either source (d-20261129-71); removing `□` from a row (D9's reversal of
 * d-20261129-38) is a one-row edit here.
 */
const KEY_MOMENT_RULES: Record<KeyMomentMoverRole, KeyMomentRuleRow> = {
    userOrUnknown: {
        engine: new Set<BasicAnnotation>(["!", "!!", "?", "??", "?!"]),
        player: new Set<MomentAnnotation>(["!", "!!", "?", "??", "?!", "□"]),
    },
    opponent: {
        engine: new Set<BasicAnnotation>(["?", "??"]),
        player: new Set<MomentAnnotation>(["?", "??", "!", "!!", "□"]),
    },
};

/** One mark through which a move qualifies as a key moment, and whose mark it is. */
export interface KeyMomentReason {
    source: "engine" | "player";
    mark: MomentAnnotation;
}

/** How the player overrode the review's mark on a move: changed it or removed it (`getReportMarkState`). */
export type ReportMarkOverride = "changed" | "removed";

/**
 * Who set the game's own mark on a move (`playerMark`): `"player"` when this session saw the
 * player set it by hand (`getPlayerSetMark`, or a change of the review's mark), `"unknown"`
 * otherwise: an import, an earlier review saved into the game, or the player in an earlier session
 * look the same in a PGN.
 */
export type GameMarkOrigin = "player" | "unknown";

/**
 * Whether the game's mark on a move, or its absence, is known to be the player's doing: a mark
 * this session saw the player set (`markOrigin`), or a review mark the player changed or removed
 * (`override`). The Review panel says "You" and the Coach "the player" only where this holds.
 */
export function isMarkDecidedByPlayer(move: {
    markOrigin?: GameMarkOrigin | null;
    override?: ReportMarkOverride | null;
}): boolean {
    return move.markOrigin === "player" || move.override != null;
}

export interface MainlineMoveJudgement {
    /** 1-based mainline index (`mainline[mainlineIndex]`). */
    mainlineIndex: number;
    /** Path to this move from `root` (`[0, 0, ...]`, length === `mainlineIndex`). */
    path: number[];
    halfMoves: number;
    /** Mover colour derived from root-anchored `node.halfMoves`, never from `mainlineIndex`. */
    color: Color;
    /** True when `userSide` is known and this move was played by the other side. */
    isOpponent: boolean;
    /**
     * Engine's mark from a current judgement, or from `reportMark` when `summaryCurrent` is true
     * and `summary.judgement` is absent (stand-in for an earlier build's summary).
     */
    engineMark: BasicAnnotation | null;
    /**
     * The game's own move-quality mark or `□`, excluding a mark the report wrote. Who set it is
     * `markOrigin`; `isMarkDecidedByPlayer` decides whether it is named as the player's.
     */
    playerMark: MomentAnnotation | null;
    /** Who set `playerMark`; `null` when there is none. */
    markOrigin: GameMarkOrigin | null;
    /**
     * Whether the player changed (`"changed"`) or removed (`"removed"`) the mark the review wrote
     * on this move, or `null`. Where it is set, only the player's mark can make a key moment.
     */
    override: ReportMarkOverride | null;
    /**
     * Whether the move carries the review's own mark untouched (`getReportMarkState` is
     * `"report"`): the row shows it as the review's one mark, neither a disagreement with the
     * engine nor an unmarked move. Left untouched, it is no sign that the player agrees.
     */
    reviewMarkStands: boolean;
    /**
     * The marks through which this move qualifies as a key moment under the F3 table (engine
     * first), empty when it does not qualify. Lets a list filter, for example, moves that are key
     * moments only through an inaccuracy.
     */
    keyMomentReasons: KeyMomentReason[];
    /** Whether this move qualifies as a key moment (`keyMomentReasons` is not empty). */
    isKeyMoment: boolean;
}

export interface MainlineJudgementsResult {
    /** Whether `summary` exists and matches the fingerprint of the played moves. */
    summaryCurrent: boolean;
    /**
     * Whether a valid `summary.judgement` is active for this mainline (present, possibly `[]`,
     * and every index strictly increasing within `1..moves.length`).
     */
    hasCurrentJudgement: boolean;
    /** Whether at least one played move carries a mark of the game's own (D5). */
    hasPlayerMarks: boolean;
    /** One entry per played move in game order (`mainlineIndex` 1..N). */
    moves: MainlineMoveJudgement[];
}

export interface ResolveMainlineJudgementsInput {
    root: TreeNode;
    summary: Pick<ReportSummary, "fingerprint" | "judgement"> | null | undefined;
    /** User's colour from `matchUserSide` (never board orientation), or `null` when unknown. */
    userSide: Color | null;
}

function buildUsableJudgementMap(
    judgement: readonly ReviewJudgementEntry[],
    mainlineLength: number,
): Map<number, BasicAnnotation> | null {
    const byIndex = new Map<number, BasicAnnotation>();
    let previousIndex = 0;
    for (const entry of judgement) {
        if (
            !Number.isInteger(entry.mainlineIndex) ||
            entry.mainlineIndex <= previousIndex ||
            entry.mainlineIndex >= mainlineLength ||
            !isBasicAnnotation(entry.mark)
        ) {
            return null;
        }
        previousIndex = entry.mainlineIndex;
        byIndex.set(entry.mainlineIndex, entry.mark);
    }
    return byIndex;
}

function extractPlayerMark(
    nags: readonly number[],
    reportOwnedMark: BasicAnnotation | null,
): MomentAnnotation | null {
    let hasOnlyMove = false;
    for (const code of nags) {
        const glyph = nagGlyph(code);
        if (!glyph) continue;
        if (reportOwnedMark === null && isBasicAnnotation(glyph)) {
            return glyph;
        }
        if (glyph === "□") {
            hasOnlyMove = true;
        }
    }
    return hasOnlyMove ? "□" : null;
}

/**
 * Resolves the engine's mark, the game's own mark with who set it, and key-moment status for every
 * played move (F2, F3). Pure over the tree, the report summary, and the user's side from `matchUserSide`.
 */
export function resolveMainlineJudgements({
    root,
    summary,
    userSide,
}: ResolveMainlineJudgementsInput): MainlineJudgementsResult {
    const mainline = Array.from(treeIteratorPlayedLine(root));
    const summaryCurrent = !!summary && summary.fingerprint === reportFingerprint(root);

    let engineMarksByIndex: Map<number, BasicAnnotation> | null = null;
    let hasCurrentJudgement = false;
    let usesStandIn = false;

    if (summaryCurrent) {
        if (summary.judgement !== undefined) {
            engineMarksByIndex = buildUsableJudgementMap(summary.judgement, mainline.length);
            hasCurrentJudgement = engineMarksByIndex !== null;
        } else {
            usesStandIn = true;
        }
    }

    const moves: MainlineMoveJudgement[] = [];
    let hasPlayerMarks = false;

    for (let index = 1; index < mainline.length; index++) {
        const { node, position } = mainline[index];
        const color = moverOf(node);
        const isOpponent = userSide !== null && color !== userSide;
        const markState = getReportMarkState(node);
        const override = markState === "changed" || markState === "removed" ? markState : null;
        const reportOwnedMark = getReportOwnedMark(node);

        let engineMark: BasicAnnotation | null = null;
        if (hasCurrentJudgement && engineMarksByIndex) {
            engineMark = engineMarksByIndex.get(index) ?? null;
        } else if (usesStandIn && reportOwnedMark !== null) {
            engineMark = reportOwnedMark;
        }

        const playerMark = extractPlayerMark(node.nags, reportOwnedMark);
        if (playerMark !== null) hasPlayerMarks = true;
        const markOrigin: GameMarkOrigin | null =
            playerMark === null
                ? null
                : override === "changed" || getPlayerSetMark(node) === playerMark
                  ? "player"
                  : "unknown";

        const rule = KEY_MOMENT_RULES[isOpponent ? "opponent" : "userOrUnknown"];
        const keyMomentReasons: KeyMomentReason[] = [];
        // Where the player changed or removed the review's mark, the player's mark decides.
        if (override === null && engineMark !== null && rule.engine.has(engineMark)) {
            keyMomentReasons.push({ source: "engine", mark: engineMark });
        }
        if (playerMark !== null && rule.player.has(playerMark)) {
            keyMomentReasons.push({ source: "player", mark: playerMark });
        }

        moves.push({
            mainlineIndex: index,
            path: position,
            halfMoves: node.halfMoves,
            color,
            isOpponent,
            engineMark,
            playerMark,
            markOrigin,
            override,
            reviewMarkStands: markState === "report",
            keyMomentReasons,
            isKeyMoment: keyMomentReasons.length > 0,
        });
    }

    return {
        summaryCurrent,
        hasCurrentJudgement,
        hasPlayerMarks,
        moves,
    };
}

/** User's reply outcome after an opponent's mistake (`?`) or blunder (`??`) (F4, D4). */
export type OpponentReplyOutcome = "punished" | "missed";

export interface ClassifyOpponentReplyInput {
    /** Whether a current judgement exists (never true for an earlier build's stand-in). */
    hasCurrentJudgement: boolean;
    /** Whether the move being judged was played by the opponent. */
    isOpponent: boolean;
    /** Engine's mark on the opponent's move. */
    engineMark: BasicAnnotation | null;
    /** Position immediately before the user's reply (the opponent's move node). */
    beforeReply: Pick<TreeNode, "score" | "fen"> | null;
    /** Position immediately after the user's reply (the next main-line move node). */
    afterReply: Pick<TreeNode, "score" | "fen"> | null;
    /** Engine's mark on the user's reply, or `null` when unmarked. */
    replyEngineMark: BasicAnnotation | null;
}

/**
 * Classifies the user's reply to an opponent's mistake or blunder (F4, D4).
 * Single home of the three-outcome rule (D4's reversal changes only this function):
 * - `"missed"` when the engine marks the reply `?` or `??`;
 * - `"punished"` when the engine gives the reply no mistake mark;
 * - `null` when the reply is `?!`, absent, lacks a judgement basis, or no current judgement exists.
 */
export function classifyOpponentReply({
    hasCurrentJudgement,
    isOpponent,
    engineMark,
    beforeReply,
    afterReply,
    replyEngineMark,
}: ClassifyOpponentReplyInput): OpponentReplyOutcome | null {
    if (!hasCurrentJudgement || !isOpponent) return null;
    if (!isMajorMistakeAnnotation(engineMark)) return null;
    if (!beforeReply || !afterReply) return null;
    if (
        whiteWinChance(beforeReply.score, beforeReply.fen) === null ||
        whiteWinChance(afterReply.score, afterReply.fen) === null
    ) {
        return null;
    }
    if (isMajorMistakeAnnotation(replyEngineMark)) return "missed";
    if (replyEngineMark === "?!") return null;
    return "punished";
}

/**
 * One key moment of a reviewed game as the Review panel and the Coach's review packet (step 4,
 * K2) both use it.
 */
export interface KeyMomentItem {
    /** Mainline path of the move's node (`[0, ...]`, length === `mainlineIndex`). */
    path: number[];
    /** 1-based mainline index (`mainline[mainlineIndex]`). */
    mainlineIndex: number;
    halfMoves: number;
    san: string;
    /** Mover colour derived from root-anchored `halfMoves` (never `path.length % 2`). */
    color: Color;
    /** Saved evaluations (White-relative) before and after the move. */
    before: Score | null;
    after: Score | null;
    /** Engine's mark from a current judgement, or from `reportMark` in stand-in mode. */
    engineMark: BasicAnnotation | null;
    /**
     * The game's own move-quality mark or `□`, excluding a mark the report wrote. Who set it is
     * `markOrigin`; `isMarkDecidedByPlayer` decides whether it is named as the player's.
     */
    playerMark: MomentAnnotation | null;
    /**
     * Who set `playerMark` (`GameMarkOrigin`). Optional for items built by hand in tests, where it
     * reads as unknown; `buildKeyMomentItems` always sets it.
     */
    markOrigin?: GameMarkOrigin | null;
    /**
     * Whether the move carries the review's own mark untouched: the row shows that one mark, never
     * "You … Engine …".
     */
    reviewMarkStands: boolean;
    /**
     * Whether the player changed or removed the review's own mark on this move
     * (`ReportMarkOverride`). Optional for items built by hand in tests; `buildKeyMomentItems`
     * always sets it.
     */
    override?: ReportMarkOverride | null;
    /** True when the user's side is known and this move was played by the opponent. */
    isOpponent: boolean;
    /** User's reply outcome after an opponent's mistake or blunder, or `null`. */
    replyOutcome: OpponentReplyOutcome | null;
    /** Path to the position before the move (D4). */
    beforePath: number[];
    /** Full FEN of the position before the move. */
    beforeFen: string;
    /** Mistake kind from a current summary's review fact, or `null`. */
    mistakeKind: MistakeKind | null;
    /** Better line in SAN (from review fact when usable, else tree's `reportLine` sibling). */
    betterLine: string[];
    /** Path to the child of `beforeNode` matching `betterLine[0]`, when present. */
    betterChildPath: number[] | null;
    /** Whether this move is `summarizeGame`'s turning point. */
    isTurningPoint: boolean;
    /** Whether this move was played in time trouble. */
    inTimeTrouble: boolean;
    /**
     * Whether every mark that makes this move a key moment is an inaccuracy (`?!`), so the list's
     * Inaccuracies switch hides it.
     */
    onlyThroughInaccuracy: boolean;
}

/**
 * Joins `resolveMainlineJudgements`'s key moments with the mainline nodes, current review facts
 * (F3), opponent reply statements (F4), turning point (O3) and time trouble (O4).
 */
export function buildKeyMomentItems({
    root,
    judgements,
    facts,
    gameSummary,
    timeUsage,
}: {
    root: TreeNode;
    judgements: MainlineJudgementsResult;
    facts: readonly ReviewFact[] | undefined;
    gameSummary: GameSummary | null;
    timeUsage: GameTimeUsage;
}): KeyMomentItem[] {
    const mainlineNodes = Array.from(treeIteratorPlayedLine(root), ({ node }) => node);

    const factsByIndex = new Map<number, ReviewFact>();
    if (judgements.summaryCurrent && facts) {
        for (const fact of facts) {
            factsByIndex.set(fact.mainlineIndex, fact);
        }
    }

    const timeTroubleByIndex = new Map<number, boolean>();
    for (const entry of timeUsage.moves) {
        timeTroubleByIndex.set(entry.mainlineIndex, entry.inTimeTrouble);
    }

    const rootScore = root.score ?? (root.fen === INITIAL_FEN ? INITIAL_SCORE : null);
    const items: KeyMomentItem[] = [];
    for (const move of judgements.moves) {
        if (!move.isKeyMoment) continue;

        const beforeNode = mainlineNodes[move.mainlineIndex - 1];
        const movedNode = mainlineNodes[move.mainlineIndex];
        if (!beforeNode || !movedNode) continue;

        const beforePath = move.path.slice(0, -1);
        const beforeScore = move.mainlineIndex === 1 ? rootScore : beforeNode.score;
        const lookupFact = judgements.hasCurrentJudgement
            ? isMistakeAnnotation(move.engineMark)
            : judgements.summaryCurrent && isMistakeAnnotation(move.engineMark ?? move.playerMark);
        const fact = lookupFact ? (factsByIndex.get(move.mainlineIndex) ?? null) : null;

        // A promoted report line keeps its marker at children[0]: it is the played move,
        // so the better move is a report line beside it.
        const reportSiblingBetterMove =
            beforeNode.children.slice(1).find((child) => child.reportLine)?.san ?? null;
        const betterLine =
            fact && fact.betterLine.length > 0
                ? fact.betterLine
                : reportSiblingBetterMove
                  ? [reportSiblingBetterMove]
                  : [];
        const firstBetter = betterLine[0] ?? null;
        const betterChildIndex = firstBetter
            ? beforeNode.children.findIndex((child) => child.san === firstBetter)
            : -1;

        const nextMove = judgements.moves[move.mainlineIndex];
        const afterReplyNode = mainlineNodes[move.mainlineIndex + 1] ?? null;
        const replyOutcome = classifyOpponentReply({
            hasCurrentJudgement: judgements.hasCurrentJudgement,
            isOpponent: move.isOpponent,
            engineMark: move.engineMark,
            beforeReply: movedNode,
            afterReply: afterReplyNode,
            replyEngineMark:
                nextMove && nextMove.mainlineIndex === move.mainlineIndex + 1
                    ? nextMove.engineMark
                    : null,
        });

        items.push({
            path: move.path,
            mainlineIndex: move.mainlineIndex,
            halfMoves: move.halfMoves,
            san: movedNode.san ?? "",
            color: move.color,
            before: beforeScore,
            after: movedNode.score,
            engineMark: move.engineMark,
            playerMark: move.playerMark,
            markOrigin: move.markOrigin,
            reviewMarkStands: move.reviewMarkStands,
            override: move.override,
            isOpponent: move.isOpponent,
            replyOutcome,
            beforePath,
            beforeFen: beforeNode.fen,
            mistakeKind: fact?.kind ?? null,
            betterLine,
            betterChildPath: betterChildIndex >= 0 ? [...beforePath, betterChildIndex] : null,
            isTurningPoint: gameSummary?.turningPoint === move.mainlineIndex,
            inTimeTrouble: timeTroubleByIndex.get(move.mainlineIndex) ?? false,
            onlyThroughInaccuracy: move.keyMomentReasons.every((reason) => reason.mark === "?!"),
        });
    }
    return items;
}
