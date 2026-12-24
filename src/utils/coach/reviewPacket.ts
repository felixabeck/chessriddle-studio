import type { Color } from "chessops";
import type { Score } from "@/bindings";
import { getGameStats, type GameStats } from "@/utils/chess";
import { formatMoveNumber } from "@/utils/format";
import {
    buildKeyMomentItems,
    getMoveTimeUsage,
    type GameTimeUsage,
    isMarkDecidedByPlayer,
    type KeyMomentItem,
    type MainlineJudgementsResult,
    resolveMainlineJudgements,
    summarizeGame,
} from "@/utils/gameReview";
import type { RepertoireComparison } from "@/utils/gameReviewRepertoire";
import { formatScore, getCPLoss } from "@/utils/score";
import { truncateUtf8CodePoints } from "./reviewDocuments";
import { MAX_REVIEW_EVALUATIONS_BYTES, reviewEvaluationsText } from "./reviewEvaluations";
import type { GameHeaders, ReportSummary, TreeNode } from "@/utils/treeReducer";

/** The bound of what the review found: the packet without the evaluations after it. */
export const MAX_REVIEW_FINDINGS_BYTES = 8 * 1024;
/**
 * The bound of the review packet a personal turn at the board carries (step 4, K2); must match
 * `MAX_REVIEW_PACKET_BYTES` in `src-tauri/src/coach/personal.rs`.
 */
export const MAX_REVIEW_PACKET_BYTES = MAX_REVIEW_FINDINGS_BYTES + MAX_REVIEW_EVALUATIONS_BYTES;
const EVALUATIONS_SEPARATOR = "\n\n";

/**
 * What the review packet is written from. Everything is plain data, so the board (from the tab)
 * and the background reviewer (from the loaded game, step 4b) build the same text.
 */
export type ReviewPacketInput = {
    headers: Pick<GameHeaders, "white" | "black" | "result" | "date" | "event">;
    /** The user's side by step 1's rule; `null` when it is not known. */
    userSide: Color | null;
    /** The judgements of the main line; a packet exists only while the review is current. */
    judgements: MainlineJudgementsResult;
    /** The key moments, joined by `buildKeyMomentItems`. */
    moments: readonly KeyMomentItem[];
    stats: Pick<GameStats, "white" | "black" | "phaseAccuracy">;
    timeUsage: GameTimeUsage;
    repertoire: RepertoireComparison | null;
};

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).length;
const SECONDS_PER_MINUTE = 60;
const TENTHS = 10;

function percent(value: number | null): string {
    return value === null ? "–" : `${Math.round(value)}%`;
}

function sideLabel(color: Color): string {
    return color === "white" ? "White" : "Black";
}

function evaluation(score: Score | null): string {
    return score ? formatScore(score.value) : "–";
}

function accuracyLine(stats: ReviewPacketInput["stats"], color: Color): string {
    const phases = stats.phaseAccuracy[color];
    return `${sideLabel(color)} ${percent(stats[color].accuracy)} (opening ${percent(phases.opening)}, middlegame ${percent(phases.middlegame)}, endgame ${percent(phases.endgame)})`;
}

function timeLine(usage: GameTimeUsage, color: Color): string | null {
    const moves = usage.moves.filter((move) => move.color === color && !move.estimated);
    if (moves.length === 0) return null;
    const spent = moves.reduce((sum, move) => sum + (move.spent ?? 0), 0);
    const inTrouble = moves.filter((move) => move.inTimeTrouble).length;
    const last = moves.at(-1)?.clock;
    // Minutes to one decimal place: tenths of a minute, rounded, then divided back.
    const minutes = (seconds: number) =>
        `${Math.round((seconds / SECONDS_PER_MINUTE) * TENTHS) / TENTHS} min`;
    return `${sideLabel(color)}: ${minutes(spent)} used over ${moves.length} moves${last !== null && last !== undefined ? `, ${minutes(last)} left at the end` : ""}, ${inTrouble} moves in time trouble`;
}

function repertoireLine(repertoire: RepertoireComparison | null): string | null {
    if (!repertoire) return null;
    switch (repertoire.kind) {
        case "none":
            return "Repertoire: the player's repertoire files do not cover this opening.";
        case "partial":
            return "Repertoire: the repertoire files were only partly read.";
        case "followed":
            return `Repertoire: the game followed the player's repertoire up to ${formatMoveNumber(repertoire.lastMove.halfMoves)} ${repertoire.lastMove.san}.`;
        case "deviation":
            if (repertoire.repertoireMoves.length === 0)
                return `Repertoire: the game left the player's repertoire with ${formatMoveNumber(repertoire.move.halfMoves)} ${repertoire.move.san}, which the repertoire marks as a mistake (${repertoire.fileName}).`;
            return `Repertoire: the game left the player's repertoire with ${formatMoveNumber(repertoire.move.halfMoves)} ${repertoire.move.san}; the repertoire plays ${repertoire.repertoireMoves.join(" or ")} (${repertoire.fileName}).`;
    }
}

/**
 * The engine's mark on a moment beside the mark in the game, naming the player as its author only
 * where the player is known to have set, changed or removed it (`markOrigin`, `override`): a
 * mark's presence, its difference from the engine, or a review mark left untouched says nothing
 * about the player's view.
 */
function marksText(moment: KeyMomentItem): string {
    if (moment.reviewMarkStands) {
        return `mark ${moment.engineMark ?? moment.playerMark ?? "–"} (written by the review, unchanged)`;
    }
    const engine = moment.engineMark ?? "none";
    if (moment.override === "removed") {
        return `engine ${engine}; the player removed the review's mark`;
    }
    if (moment.override === "changed") {
        return `engine ${engine}; the player changed the review's mark to ${moment.playerMark ?? "none"}`;
    }
    if (!moment.playerMark) return `engine ${engine}; no mark in the game`;
    const byPlayer = isMarkDecidedByPlayer(moment);
    if (moment.playerMark === moment.engineMark) {
        return byPlayer
            ? `mark ${moment.playerMark} (the player's own mark matches the engine)`
            : `mark ${moment.playerMark} (the engine matches the game's mark, origin unknown)`;
    }
    return byPlayer
        ? `engine ${engine}; the player's own mark ${moment.playerMark}`
        : `engine ${engine}; the game's mark ${moment.playerMark} (origin unknown)`;
}

/** Said once below the moments when a mark in them has no known author. */
const UNKNOWN_ORIGIN_NOTE =
    "A mark of unknown origin may come from an import or an earlier review: it is not the player's view.";

function hasMarkOfUnknownOrigin(moment: KeyMomentItem): boolean {
    return !moment.reviewMarkStands && moment.playerMark !== null && !isMarkDecidedByPlayer(moment);
}

function momentLine(moment: KeyMomentItem, userSide: Color | null): string {
    const who =
        userSide === null
            ? sideLabel(moment.color)
            : moment.isOpponent
              ? `${sideLabel(moment.color)}, the opponent`
              : `${sideLabel(moment.color)}, the player`;
    const parts = [
        `${formatMoveNumber(moment.halfMoves)} ${moment.san} (${who})`,
        marksText(moment),
    ];
    if (moment.mistakeKind) parts.push(`kind: ${moment.mistakeKind}`);
    parts.push(`evaluation ${evaluation(moment.before)} → ${evaluation(moment.after)}`);
    if (moment.betterLine.length > 0) parts.push(`better: ${moment.betterLine.join(" ")}`);
    if (moment.isTurningPoint) parts.push("the turning point");
    if (moment.inTimeTrouble) parts.push("in time trouble");
    if (moment.isOpponent && moment.replyOutcome) {
        parts.push(
            moment.replyOutcome === "punished"
                ? "the player's reply punished it"
                : "the player's reply missed it",
        );
    }
    return `- ${parts.join("; ")}`;
}

/** How much a moment cost its mover, in centipawns; the largest are kept when space is short. */
function loss(moment: KeyMomentItem): number {
    if (!moment.before || !moment.after) return 0;
    return getCPLoss(moment.before.value, moment.after.value, moment.color);
}

/**
 * The review of a game as the Coach reads it (step 4, K2): the game, the user's side or "not
 * known", accuracy by side and phase, the time usage, the repertoire note, the key moments in
 * order with both marks, who set the game's mark where that is known, and the player's changes, and the moves where the player removed the
 * review's mark. Within `maxBytes`; when moments do not fit, the largest losses are kept (of the
 * user's side when it is known, of both sides otherwise) and a line says how many were left out.
 * `null` while the review is not current for the moves.
 */
export function buildReviewPacket(
    input: ReviewPacketInput,
    maxBytes: number = MAX_REVIEW_FINDINGS_BYTES,
): string | null {
    if (!input.judgements.summaryCurrent) return null;
    const { headers, userSide } = input;
    const head: string[] = [
        `Game: ${headers.white ?? "?"} vs ${headers.black ?? "?"}, ${headers.result ?? "*"}${headers.date ? `, ${headers.date}` : ""}${headers.event ? `, ${headers.event}` : ""}.`,
        `The player's side: ${userSide === null ? "not known" : sideLabel(userSide)}.`,
        `Accuracy: ${accuracyLine(input.stats, "white")}; ${accuracyLine(input.stats, "black")}.`,
    ];
    const time = [timeLine(input.timeUsage, "white"), timeLine(input.timeUsage, "black")].filter(
        (line): line is string => line !== null,
    );
    if (time.length > 0) head.push(`Time: ${time.join("; ")}.`);
    const repertoire = repertoireLine(input.repertoire);
    if (repertoire) head.push(repertoire);

    const removed = input.judgements.moves.filter(
        (move) => move.override === "removed" && !move.isKeyMoment,
    );
    const removedLine =
        removed.length > 0
            ? `Moves where the player removed the review's mark (the player disagrees with the engine there): ${removed
                  .map(
                      (move) =>
                          `${formatMoveNumber(move.halfMoves)} (${sideLabel(move.color)}, engine ${move.engineMark ?? "none"})`,
                  )
                  .join(", ")}.`
            : null;

    const write = (moments: readonly KeyMomentItem[], leftOut: number) => {
        const lines = [...head];
        lines.push(
            moments.length > 0 ? "Key moments, in the order of the game:" : "No key moments.",
        );
        for (const moment of moments) lines.push(momentLine(moment, userSide));
        if (moments.some(hasMarkOfUnknownOrigin)) lines.push(UNKNOWN_ORIGIN_NOTE);
        if (leftOut > 0) {
            lines.push(`${leftOut} more key moments were left out to keep this short.`);
        }
        if (removedLine) lines.push(removedLine);
        return lines.join("\n");
    };

    const all = [...input.moments];
    let text = write(all, 0);
    if (bytes(text) <= maxBytes) return text;

    // Keep the largest losses: of the user's side when it is known, of both sides otherwise.
    const candidates = all.filter((moment) => userSide === null || moment.color === userSide);
    const ranked = [...candidates].sort((a, b) => loss(b) - loss(a));
    for (let keep = ranked.length; keep >= 0; keep--) {
        const kept = new Set(ranked.slice(0, keep));
        const moments = all.filter((moment) => kept.has(moment));
        text = write(moments, all.length - moments.length);
        if (bytes(text) <= maxBytes) return text;
    }
    // Even the head does not fit: cut it on a character boundary, never the bound.
    return truncateUtf8CodePoints(text, maxBytes);
}

/**
 * The review packet of a game in hand: the tree with its review, the user's own names and the
 * repertoire comparison. Computes the same judgements and key moments the Review panel shows, and
 * adds what made the review and the evaluation after every move, within
 * `MAX_REVIEW_EVALUATIONS_BYTES` beside the findings' `maxFindingsBytes`.
 */
export function reviewPacketFromGame({
    root,
    headers,
    summary,
    userSide,
    repertoire,
    maxFindingsBytes,
}: {
    root: TreeNode;
    headers: GameHeaders;
    summary: ReportSummary | null;
    userSide: Color | null;
    repertoire: RepertoireComparison | null;
    maxFindingsBytes?: number;
}): string | null {
    const judgements = resolveMainlineJudgements({ root, summary, userSide });
    if (!summary || !judgements.summaryCurrent) return null;
    const timeUsage = getMoveTimeUsage(root, headers);
    const moments = buildKeyMomentItems({
        root,
        judgements,
        facts: summary.facts,
        gameSummary: summarizeGame(root),
        timeUsage,
    });
    const findings = buildReviewPacket(
        {
            headers,
            userSide,
            judgements,
            moments,
            stats: getGameStats(root),
            timeUsage,
            repertoire,
        },
        maxFindingsBytes,
    );
    if (findings === null) return null;
    const evaluations = reviewEvaluationsText(
        root,
        summary,
        MAX_REVIEW_EVALUATIONS_BYTES - bytes(EVALUATIONS_SEPARATOR),
    );
    return `${findings}${EVALUATIONS_SEPARATOR}${evaluations}`;
}
