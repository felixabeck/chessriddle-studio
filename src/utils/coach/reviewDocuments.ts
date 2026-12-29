import type { Color } from "chessops";
import { z } from "zod";
import type { NormalizedGame } from "@/bindings";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import type { ReportGoMode } from "@/state/reportSettings";
import { reviewFactSchema, scoreSchema } from "@/state/store/tabStorage";
import { ANNOTATION_INFO, BASIC_ANNOTATIONS, isMistakeAnnotation } from "@/utils/annotation";
import {
    type GamePhase,
    getGameStats,
    getMainLine,
    type PhaseAccuracy,
    phaseForPly,
    reportFingerprint,
    reportRootFingerprint,
} from "@/utils/chess";
import { boundedGoModeSchema } from "@/utils/engines";
import {
    type DerivedReport,
    getMoveTimeUsage,
    MAX_REVIEW_FACTS,
    MISTAKE_KINDS,
    type MistakeKind,
    REVIEW_RULES_VERSION,
} from "@/utils/gameReview";
import {
    compareGameToRepertoire,
    MAX_REPERTOIRE_DEVIATION_MOVES,
} from "@/utils/gameReviewRepertoire";
import {
    classifyReviewTimeControl,
    REVIEW_TIME_CLASSES,
    type ReviewTimeClass,
} from "@/utils/timeControl";
import { type ClockHeaders, moverOf } from "@/utils/clock";
import { type TreeNode, treeIteratorPlayedLine } from "@/utils/treeReducer";

const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const DATE_KEY_PATTERN = /^\d{8}$/;
export const MAX_STORED_TEXT_LENGTH = 512;
export const MAX_STORED_DATE_LENGTH = 64;
export const MAX_STORED_GAME_TIME_BYTES = 32;
export const MAX_STORED_RESULT_LENGTH = 32;
export const MAX_STORED_TIME_CONTROL_LENGTH = 128;
export const MAX_STORED_ERROR_CODE_LENGTH = 128;
export const MAX_STORED_SAN_LENGTH = 32;
const MAX_ANALYSIS_POSITIONS = 4096;
const MAX_DATE_TIMESTAMP_MS = 8_640_000_000_000_000;

const utf8Encoder = new TextEncoder();

/**
 * Truncates `value` to at most `maxBytes` UTF-8 bytes on a Unicode code-point boundary.
 * Because UTF-8 byte length is always >= UTF-16 code-unit length, the result satisfies both
 * Rust UTF-8 byte bounds and Zod `.max(maxBytes)` string length bounds.
 */
export function truncateUtf8CodePoints(value: string, maxBytes: number): string {
    if (maxBytes <= 0 || value.length === 0) return "";
    if (utf8Encoder.encode(value).length <= maxBytes) return value;
    let out = "";
    let usedBytes = 0;
    for (const ch of value) {
        const chBytes = utf8Encoder.encode(ch).length;
        if (usedBytes + chBytes > maxBytes) break;
        out += ch;
        usedBytes += chBytes;
    }
    return out;
}

export function boundOptionalDisplayText(
    value: string | null | undefined,
    maxBytes: number,
): string | null {
    if (value == null) return null;
    return truncateUtf8CodePoints(value, maxBytes);
}

export const MIN_REVIEW_MAINLINE_PLIES = 10;
export const MAX_REVIEW_MAINLINE_PLIES = 400;

export type MistakeKindCounts = Record<MistakeKind | "other", number>;
export type MistakePhaseCounts = Record<GamePhase, number>;

export type StoredRepertoireResult =
    | { status: "followed"; lastPly: number }
    | {
          status: "left";
          ply: number;
          moveNumber: number;
          played: string;
          /** Empty when the repertoire only holds the played move, marked as a mistake. */
          expected: string[];
          fileName: string;
      }
    | { status: "none" }
    | { status: "unknown" };

export interface StoredAnalysisDocument {
    rulesVersion: number;
    engine: string;
    goMode: ReportGoMode;
    analyzedAt: number;
    derived: DerivedReport;
}

export interface ReviewedGameSummaryDocument {
    state: "reviewed";
    rulesVersion: number;
    analysisKey: string;
    date: string | null;
    dateKey: string | null;
    time: string | null;
    white: string;
    black: string;
    userSide: Color;
    result: string;
    timeControl: string | null;
    timeClass: ReviewTimeClass | null;
    plyCount: number;
    accuracy: number | null;
    phaseAccuracy: PhaseAccuracy;
    mistakesByKind: MistakeKindCounts;
    mistakesByPhase: MistakePhaseCounts;
    clockedMoves: number;
    timeTroubleMoves: number;
    timeTroubleMistakes: number;
    repertoire: StoredRepertoireResult;
}

export interface SkippedGameSummaryDocument {
    state: "skipped";
    rulesVersion: number;
    reason: "tooShort" | "tooLong";
    plyCount: number;
}

export interface FailedGameSummaryDocument {
    state: "failed";
    rulesVersion: number;
    code: string;
    attempts: number;
}

export type StoredGameSummaryDocument =
    | ReviewedGameSummaryDocument
    | SkippedGameSummaryDocument
    | FailedGameSummaryDocument;

export type GameContentIdFields = Pick<
    NormalizedGame,
    "white" | "black" | "date" | "time" | "result" | "time_control" | "fen" | "moves"
>;

const basicAnnotationSchema = z.enum(BASIC_ANNOTATIONS);

const derivedReportEvaluationSchema = z
    .object({
        score: scoreSchema.nullable(),
        depth: z.number().int().nonnegative().nullable(),
    })
    .strict();

const derivedReportSchema: z.ZodType<DerivedReport, z.ZodTypeDef, unknown> = z
    .object({
        evaluations: z.array(derivedReportEvaluationSchema).max(MAX_ANALYSIS_POSITIONS),
        marks: z.array(basicAnnotationSchema.nullable()).max(MAX_ANALYSIS_POSITIONS),
        facts: z.array(reviewFactSchema).max(MAX_REVIEW_FACTS),
        missingEvaluations: z.number().int().nonnegative(),
    })
    .strict()
    .refine(
        (report) => report.evaluations.length === report.marks.length,
        "evaluations and marks must have the same length",
    );

export const storedAnalysisSchema: z.ZodType<StoredAnalysisDocument, z.ZodTypeDef, unknown> = z
    .object({
        rulesVersion: z.number().int().min(1),
        engine: z.string().min(1).max(MAX_STORED_TEXT_LENGTH),
        goMode: boundedGoModeSchema,
        analyzedAt: z.number().finite().min(-MAX_DATE_TIMESTAMP_MS).max(MAX_DATE_TIMESTAMP_MS),
        derived: derivedReportSchema,
    })
    .strict();

const phaseAccuracySchema: z.ZodType<PhaseAccuracy, z.ZodTypeDef, unknown> = z
    .object({
        opening: z.number().finite().min(0).max(100).nullable(),
        middlegame: z.number().finite().min(0).max(100).nullable(),
        endgame: z.number().finite().min(0).max(100).nullable(),
    })
    .strict();

const nonNegativeInt = z.number().int().nonnegative();

export const mistakesByKindSchema: z.ZodType<MistakeKindCounts, z.ZodTypeDef, unknown> = z
    .object({
        allowsMate: nonNegativeInt,
        missesMate: nonNegativeInt,
        losesMaterial: nonNegativeInt,
        missesMaterial: nonNegativeInt,
        missesWin: nonNegativeInt,
        decisive: nonNegativeInt,
        other: nonNegativeInt,
    })
    .strict();

const mistakesByPhaseSchema: z.ZodType<MistakePhaseCounts, z.ZodTypeDef, unknown> = z
    .object({
        opening: nonNegativeInt,
        middlegame: nonNegativeInt,
        endgame: nonNegativeInt,
    })
    .strict();

const storedRepertoireSchema: z.ZodType<StoredRepertoireResult, z.ZodTypeDef, unknown> =
    z.discriminatedUnion("status", [
        z.object({ status: z.literal("followed"), lastPly: z.number().int().min(1) }).strict(),
        z
            .object({
                status: z.literal("left"),
                ply: z.number().int().min(1),
                moveNumber: z.number().int().min(1),
                played: z.string().min(1).max(MAX_STORED_SAN_LENGTH),
                expected: z
                    .array(z.string().min(1).max(MAX_STORED_SAN_LENGTH))
                    .max(MAX_REPERTOIRE_DEVIATION_MOVES),
                fileName: z.string().min(1).max(MAX_STORED_TEXT_LENGTH),
            })
            .strict(),
        z.object({ status: z.literal("none") }).strict(),
        z.object({ status: z.literal("unknown") }).strict(),
    ]);

const reviewedGameSummarySchema = z
    .object({
        state: z.literal("reviewed"),
        rulesVersion: z.number().int().min(1),
        analysisKey: z.string().regex(SHA256_HEX_PATTERN),
        date: z.string().max(MAX_STORED_DATE_LENGTH).nullable(),
        dateKey: z.string().regex(DATE_KEY_PATTERN).nullable(),
        time: z.string().max(MAX_STORED_GAME_TIME_BYTES).nullable(),
        white: z.string().max(MAX_STORED_TEXT_LENGTH),
        black: z.string().max(MAX_STORED_TEXT_LENGTH),
        userSide: z.enum(["white", "black"]),
        result: z.string().max(MAX_STORED_RESULT_LENGTH),
        timeControl: z.string().max(MAX_STORED_TIME_CONTROL_LENGTH).nullable(),
        timeClass: z.enum(REVIEW_TIME_CLASSES).nullable(),
        plyCount: nonNegativeInt,
        accuracy: z.number().finite().min(0).max(100).nullable(),
        phaseAccuracy: phaseAccuracySchema,
        mistakesByKind: mistakesByKindSchema,
        mistakesByPhase: mistakesByPhaseSchema,
        clockedMoves: nonNegativeInt,
        timeTroubleMoves: nonNegativeInt,
        timeTroubleMistakes: nonNegativeInt,
        repertoire: storedRepertoireSchema,
    })
    .strict();

const skippedGameSummarySchema = z
    .object({
        state: z.literal("skipped"),
        rulesVersion: z.number().int().min(1),
        reason: z.enum(["tooShort", "tooLong"]),
        plyCount: nonNegativeInt,
    })
    .strict();

const failedGameSummarySchema = z
    .object({
        state: z.literal("failed"),
        rulesVersion: z.number().int().min(1),
        code: z.string().min(1).max(MAX_STORED_ERROR_CODE_LENGTH),
        attempts: z.number().int().min(1),
    })
    .strict();

export const storedGameSummarySchema: z.ZodType<StoredGameSummaryDocument, z.ZodTypeDef, unknown> =
    z.discriminatedUnion("state", [
        reviewedGameSummarySchema,
        skippedGameSummarySchema,
        failedGameSummarySchema,
    ]);

/** Lowercase 64-character hex SHA-256 digest of a UTF-8 string. */
export async function sha256Hex(input: string): Promise<string> {
    const encoded = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest("SHA-256", encoded);
    const bytes = new Uint8Array(digest);
    let hex = "";
    for (const byte of bytes) {
        hex += byte.toString(16).padStart(2, "0");
    }
    return hex;
}

/**
 * Computes the O6 analysis key: SHA-256 of a root FEN and a line of moves.
 * Identical for the same parsed mainline regardless of database vs PGN file origin.
 */
export function computeAnalysisKey(fen: string, moves: string[]): Promise<string> {
    return sha256Hex(reportRootFingerprint(fen, moves));
}

/**
 * The identity of a game for notes, game sheets and stored links: its whole main line, moves added
 * after the end included. `game_note_game.rs` computes the same key (d-20261129-02).
 */
export function computeAnalysisKeyFromRoot(root: TreeNode): Promise<string> {
    return computeAnalysisKey(root.fen, getMainLine(root));
}

/**
 * The key a game's analysis is stored under: the moves that were analysed, which end where the
 * game ended. Equal to `computeAnalysisKeyFromRoot` for a game without moves added after its end.
 */
export function computeStoredAnalysisKey(root: TreeNode): Promise<string> {
    return sha256Hex(reportFingerprint(root));
}

/**
 * Computes the O6 game content id: SHA-256 of the listed game fields (both player names, date,
 * time, result, time control, start position, and move text). Independent of row number (`id`).
 */
export function computeGameContentId(game: GameContentIdFields): Promise<string> {
    const payload = JSON.stringify([
        game.white,
        game.black,
        game.date ?? null,
        game.time ?? null,
        game.result,
        game.time_control ?? null,
        game.fen,
        game.moves,
    ]);
    return sha256Hex(payload);
}

/**
 * Computes the O6 date key (`YYYYMMDD`, with unknown month or day as `00`, or `null` when the year
 * is not four ASCII digits or the date is malformed).
 */
export function computeReviewDateKey(raw: string | null | undefined): string | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    const parts = trimmed.split(".");
    if (parts.length !== 3) return null;
    const [year, month, day] = parts;
    if (!/^\d{4}$/.test(year) || year === "0000") return null;

    let parsedMonth: number;
    if (month === "?" || month === "??") {
        parsedMonth = 0;
    } else if (/^\d{1,2}$/.test(month)) {
        const m = Number(month);
        if (m < 1 || m > 12) return null;
        parsedMonth = m;
    } else {
        return null;
    }

    let parsedDay: number;
    if (day === "?" || day === "??") {
        parsedDay = 0;
    } else if (/^\d{1,2}$/.test(day)) {
        const d = Number(day);
        if (d < 1 || d > 31) return null;
        parsedDay = d;
    } else {
        return null;
    }

    const effectiveDay = parsedMonth === 0 ? 0 : parsedDay;
    return `${year}${String(parsedMonth).padStart(2, "0")}${String(effectiveDay).padStart(2, "0")}`;
}

/**
 * Newest game first, by date and then time, as a database lists them (`GameSort::Newest`); games
 * without a date come last and equal ones keep their order.
 */
export function newestGamesFirst<T>(
    items: readonly T[],
    gameOf: (item: T) => Pick<NormalizedGame, "date" | "time">,
): T[] {
    const descending = (a: string, b: string) => (a === b ? 0 : a < b ? 1 : -1);
    return items
        .map((item) => {
            const { date, time } = gameOf(item);
            return { item, dateKey: computeReviewDateKey(date) ?? "", time: time ?? "" };
        })
        .sort((a, b) => descending(a.dateKey, b.dateKey) || descending(a.time, b.time))
        .map(({ item }) => item);
}

/**
 * Returns `true` iff `dateKey` is a full eight-digit `yyyymmdd` date key (neither month nor
 * day is `00`). Partial date keys (`yyyymm00`, `yyyy0000`) belong to no review period and carry
 * no dated rating.
 */
export function isFullReviewDateKey(dateKey: string | null | undefined): boolean {
    if (!dateKey || !DATE_KEY_PATTERN.test(dateKey)) return false;
    const month = dateKey.slice(4, 6);
    const day = dateKey.slice(6, 8);
    return month !== "00" && day !== "00";
}

/**
 * Decides whether a game with `dateKey` falls inside the O7 review window.
 * With `includeOlder` on, every game counts (including undated games). With it off, a game counts
 * only when its year is known and its date (unknown month or day read as 1) is within 12 months
 * of `now`.
 */
export function isWithinReviewWindow(
    dateKey: string | null,
    includeOlder: boolean,
    now: Date = new Date(),
): boolean {
    if (includeOlder) return true;
    if (!dateKey || !DATE_KEY_PATTERN.test(dateKey)) return false;
    const year = Number(dateKey.slice(0, 4));
    const month = Number(dateKey.slice(4, 6)) || 1;
    const day = Number(dateKey.slice(6, 8)) || 1;
    const gameUtc = Date.UTC(year, month - 1, day);
    const cutoffUtc = Date.UTC(now.getFullYear() - 1, now.getMonth(), now.getDate());
    return gameUtc >= cutoffUtc;
}

export function buildStoredAnalysisDocument(params: {
    derived: DerivedReport;
    engine: string;
    goMode: ReportGoMode;
    analyzedAt?: number;
    rulesVersion?: number;
}): StoredAnalysisDocument {
    const doc: StoredAnalysisDocument = {
        rulesVersion: params.rulesVersion ?? REVIEW_RULES_VERSION,
        engine: truncateUtf8CodePoints(params.engine, MAX_STORED_TEXT_LENGTH) || "engine",
        goMode: params.goMode,
        analyzedAt: params.analyzedAt ?? Date.now(),
        derived: params.derived,
    };
    return storedAnalysisSchema.parse(doc);
}

/**
 * Parses and validates a stored analysis JSON document. Returns `null` when malformed or invalid.
 */
export function parseStoredAnalysisDocument(raw: string): StoredAnalysisDocument | null {
    try {
        const json: unknown = JSON.parse(raw);
        const parsed = storedAnalysisSchema.safeParse(json);
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/**
 * Parses a stored analysis document and verifies it matches `rulesVersion` and the expected
 * number of mainline positions (root + moves). Returns `null` when invalid or unusable.
 */
export function parseUsableStoredAnalysis(
    raw: string,
    expectedPositions: number,
    rulesVersion: number = REVIEW_RULES_VERSION,
): StoredAnalysisDocument | null {
    const parsed = parseStoredAnalysisDocument(raw);
    if (!parsed) return null;
    if (parsed.rulesVersion !== rulesVersion) return null;
    if (parsed.derived.evaluations.length !== expectedPositions) return null;
    return parsed;
}

/**
 * Parses and validates a stored game summary JSON document. Returns `null` when malformed or invalid.
 */
export function parseStoredGameSummaryDocument(raw: string): StoredGameSummaryDocument | null {
    try {
        const json: unknown = JSON.parse(raw);
        const parsed = storedGameSummarySchema.safeParse(json);
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/**
 * A copy of the main line with the derived evaluations. With `writeMarks` (the summary's copy, the
 * default) the review's marks replace the move-quality marks; without it (the game sheet's review
 * packet, which reads the review's marks from the summary's `judgement`) the game's own marks
 * stay.
 */
export function cloneMainlineWithDerivedReport(
    root: TreeNode,
    derived: DerivedReport,
    { writeMarks = true }: { writeMarks?: boolean } = {},
): TreeNode {
    const basicNags = new Set(BASIC_ANNOTATIONS.map((a) => ANNOTATION_INFO[a].nag));
    const reviewMarks = (nags: number[], index: number): number[] => {
        const mark = derived.marks[index];
        const filtered = nags.filter((nag) => !basicNags.has(nag));
        if (mark) filtered.push(ANNOTATION_INFO[mark].nag);
        return filtered;
    };
    const cloneNode = (node: TreeNode, index: number): TreeNode => {
        const evalEntry = derived.evaluations[index];
        const nags = writeMarks ? reviewMarks(node.nags, index) : node.nags;
        const nextChild = node.children.length > 0 ? [cloneNode(node.children[0], index + 1)] : [];
        return {
            ...node,
            score: evalEntry ? evalEntry.score : null,
            depth: evalEntry ? evalEntry.depth : null,
            nags,
            children: nextChild,
        };
    };
    return cloneNode(root, 0);
}

export function emptyMistakesByKind(): MistakeKindCounts {
    const counts = { other: 0 } as MistakeKindCounts;
    for (const kind of MISTAKE_KINDS) {
        counts[kind] = 0;
    }
    return counts;
}

function emptyMistakesByPhase(): MistakePhaseCounts {
    return { opening: 0, middlegame: 0, endgame: 0 };
}

function clampAccuracy(value: number | null | undefined): number | null {
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    if (value < 0) return 0;
    if (value > 100) return 100;
    return value;
}

function clampPhaseAccuracy(phase: PhaseAccuracy): PhaseAccuracy {
    return {
        opening: clampAccuracy(phase.opening),
        middlegame: clampAccuracy(phase.middlegame),
        endgame: clampAccuracy(phase.endgame),
    };
}

export function buildReviewedGameSummary(params: {
    game: GameContentIdFields;
    root: TreeNode;
    headers: ClockHeaders;
    userSide: Color;
    analysisKey: string;
    derived: DerivedReport;
    repertoireSnapshot: RepertoireSnapshot | null;
    rulesVersion?: number;
}): ReviewedGameSummaryDocument {
    const { game, root, headers, userSide, analysisKey, derived, repertoireSnapshot } = params;
    const scoredRoot = cloneMainlineWithDerivedReport(root, derived);
    const stats = getGameStats(scoredRoot);
    const mainline = Array.from(treeIteratorPlayedLine(scoredRoot));
    const plyCount = Math.max(0, mainline.length - 1);

    const timeUsage = getMoveTimeUsage(scoredRoot, headers);
    const timeEntryByIndex = new Map(timeUsage.moves.map((entry) => [entry.mainlineIndex, entry]));
    let clockedMoves = 0;
    let timeTroubleMoves = 0;
    for (const entry of timeUsage.moves) {
        if (entry.color !== userSide) continue;
        if (entry.clock !== null && !entry.estimated) clockedMoves += 1;
        if (entry.inTimeTrouble) timeTroubleMoves += 1;
    }

    const factByIndex = new Map(derived.facts.map((fact) => [fact.mainlineIndex, fact]));
    const mistakesByKind = emptyMistakesByKind();
    const mistakesByPhase = emptyMistakesByPhase();
    let timeTroubleMistakes = 0;

    for (let index = 1; index < mainline.length; index++) {
        const { node } = mainline[index];
        const mover = moverOf(node);
        if (mover !== userSide) continue;
        const mark = derived.marks[index];
        if (!isMistakeAnnotation(mark)) continue;
        const kind = factByIndex.get(index)?.kind ?? "other";
        mistakesByKind[kind] += 1;
        const phase = phaseForPly(index, stats.phases);
        mistakesByPhase[phase] += 1;
        if (timeEntryByIndex.get(index)?.inTimeTrouble) {
            timeTroubleMistakes += 1;
        }
    }

    let repertoire: StoredRepertoireResult;
    if (!repertoireSnapshot) {
        repertoire = { status: "unknown" };
    } else {
        const comparison = compareGameToRepertoire(scoredRoot, repertoireSnapshot, userSide);
        switch (comparison.kind) {
            case "partial":
                repertoire = { status: "unknown" };
                break;
            case "none":
                repertoire = { status: "none" };
                break;
            case "followed":
                repertoire = {
                    status: "followed",
                    lastPly: comparison.lastMove.mainlineIndex,
                };
                break;
            case "deviation":
                repertoire = {
                    status: "left",
                    ply: comparison.move.mainlineIndex,
                    moveNumber: Math.ceil(comparison.move.halfMoves / 2),
                    played:
                        truncateUtf8CodePoints(comparison.move.san, MAX_STORED_SAN_LENGTH) || "?",
                    expected: comparison.repertoireMoves
                        .map((m) => truncateUtf8CodePoints(m, MAX_STORED_SAN_LENGTH))
                        .filter((m) => m.length > 0),
                    fileName:
                        truncateUtf8CodePoints(comparison.fileName, MAX_STORED_TEXT_LENGTH) ||
                        "repertoire",
                };
                break;
        }
    }

    const rawDate = game.date ?? null;
    const rawTime = game.time ?? null;
    const rawTimeControl = game.time_control ?? null;

    // Compute dateKey and timeClass from the full untrusted values before truncating display fields.
    const dateKey = computeReviewDateKey(rawDate);
    const timeClass = classifyReviewTimeControl(rawTimeControl);

    const doc: ReviewedGameSummaryDocument = {
        state: "reviewed",
        rulesVersion: params.rulesVersion ?? REVIEW_RULES_VERSION,
        analysisKey,
        date: boundOptionalDisplayText(rawDate, MAX_STORED_DATE_LENGTH),
        dateKey,
        time: boundOptionalDisplayText(rawTime, MAX_STORED_GAME_TIME_BYTES),
        white: truncateUtf8CodePoints(game.white, MAX_STORED_TEXT_LENGTH),
        black: truncateUtf8CodePoints(game.black, MAX_STORED_TEXT_LENGTH),
        userSide,
        result: truncateUtf8CodePoints(game.result, MAX_STORED_RESULT_LENGTH),
        timeControl: boundOptionalDisplayText(rawTimeControl, MAX_STORED_TIME_CONTROL_LENGTH),
        timeClass,
        plyCount,
        accuracy: clampAccuracy(stats[userSide].accuracy),
        phaseAccuracy: clampPhaseAccuracy(stats.phaseAccuracy[userSide]),
        mistakesByKind,
        mistakesByPhase,
        clockedMoves,
        timeTroubleMoves,
        timeTroubleMistakes,
        repertoire,
    };
    return reviewedGameSummarySchema.parse(doc);
}

export function buildSkippedGameSummary(params: {
    plyCount: number;
    rulesVersion?: number;
}): SkippedGameSummaryDocument {
    const reason = params.plyCount < MIN_REVIEW_MAINLINE_PLIES ? "tooShort" : "tooLong";
    return skippedGameSummarySchema.parse({
        state: "skipped",
        rulesVersion: params.rulesVersion ?? REVIEW_RULES_VERSION,
        reason,
        plyCount: params.plyCount,
    });
}

export function buildFailedGameSummary(params: {
    code: string;
    attempts: number;
    rulesVersion?: number;
}): FailedGameSummaryDocument {
    return failedGameSummarySchema.parse({
        state: "failed",
        rulesVersion: params.rulesVersion ?? REVIEW_RULES_VERSION,
        code: truncateUtf8CodePoints(params.code, MAX_STORED_ERROR_CODE_LENGTH) || "unknown",
        attempts: params.attempts,
    });
}
