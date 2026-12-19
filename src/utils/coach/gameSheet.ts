import type { Color } from "chessops";
import type { GameSheetInput, NormalizedGame, SheetUserResult } from "@/bindings";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import type { BoundedGoMode } from "@/utils/engines";
import { getMainLine, reportRootFingerprint } from "@/utils/chess";
import { coachGameContext } from "@/utils/coachContext";
import type { DerivedReport, ReviewJudgementEntry } from "@/utils/gameReview";
import { compareGameToRepertoire } from "@/utils/gameReviewRepertoire";
import type { GameHeaders, ReportSummary, TreeNode } from "@/utils/treeReducer";
import { gameClockTimes, MAX_CLOCK_TIMES_BYTES } from "./clockTimes";
import { formatDigestGameLine, GAME_LINE_MARKER } from "./gamesDigest";
import type { ReviewGameFacts } from "./reviewGameFacts";
import {
    cloneMainlineWithDerivedReport,
    type ReviewedGameSummaryDocument,
    truncateUtf8CodePoints,
} from "./reviewDocuments";
import { reviewPacketFromGame } from "./reviewPacket";

/**
 * The version of the sheet's format (step 4b L1). Raise it when the text's layout or the search
 * fields change: every reviewed game then gets its sheet again on the next pass, from its stored
 * analysis and without the engine.
 */
export const GAME_SHEET_VERSION = 4;

/**
 * The bound of a sheet's text; the native side refuses a larger one (L1). It holds the head, the
 * game's text, the review packet and the evaluations after it at their own bounds.
 */
export const MAX_GAME_SHEET_BYTES = 16 * 1024;
/** The head: players, date, event, result, time control, side, opening, and the headings of the game and the review. */
export const MAX_SHEET_HEAD_BYTES = 1024;
/** The game's text with the player's comments and side lines (step 4's `coachGameContext`). */
export const MAX_SHEET_GAME_TEXT_BYTES = 5.5 * 1024;
/** What the review found (step 4's `reviewPacketFromGame`, which adds the evaluations after it). */
export const MAX_SHEET_FINDINGS_BYTES = 5.5 * 1024;
/** The game's line for `find_games`. */
export const MAX_SHEET_LINE_BYTES = 512;
/** Both players' names for the activity line. */
export const MAX_SHEET_PLAYERS_BYTES = 200;
/** The opening's name for the search. */
export const MAX_SHEET_OPENING_CHARS = 128;
/** The opponent's name for the search; the summary's own bound. */
export const MAX_SHEET_OPPONENT_CHARS = 512;

// Bounds of the head's fields, in UTF-8 bytes; with the fixed words they keep the head under 1 KiB.
const MAX_HEAD_NAME_BYTES = 96;
const MAX_HEAD_DATE_BYTES = 32;
const MAX_HEAD_EVENT_BYTES = 96;
const MAX_HEAD_RESULT_BYTES = 16;
const MAX_HEAD_TIME_CONTROL_BYTES = 64;
const MAX_HEAD_OPENING_BYTES = 256;
const ECO_PATTERN = /^[A-E][0-9]{2}$/;

/**
 * The headings before the clock times and the review. The native side splits a stored sheet at
 * them (`StoredBoardReview` in `src-tauri/src/coach/personal.rs`).
 */
export const SHEET_CLOCK_HEADING = "\n\nClock times:\n";
export const SHEET_REVIEW_HEADING = "\n\nWhat the review found:\n";

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

/** A sheet whose text exceeds its bound counts as a sheet that cannot be built (L3). */
export class GameSheetTooLargeError extends Error {
    constructor(bytes: number) {
        super(`game sheet of ${bytes} bytes exceeds ${MAX_GAME_SHEET_BYTES}`);
        this.name = "GameSheetTooLargeError";
    }
}

/** Where the review's numbers come from: the stored analysis or the engine run just finished. */
export type SheetAnalysisSource = {
    engine: string;
    goMode: BoundedGoMode;
    analyzedAt: number;
};

/** What the reviewer has in hand for one reviewed game when it writes the sheet. */
export type GameSheetSource = {
    /** The loaded game: its headers are the game's own (the parsed tree's are placeholders). */
    game: NormalizedGame;
    /** The parsed tree with the player's comments, marks and side lines. */
    root: TreeNode;
    /** The time-control headers the summary uses (the parsed tree's per-side controls). */
    timeControls: Pick<GameHeaders, "white_time_control" | "black_time_control">;
    userSide: Color;
    summary: ReviewedGameSummaryDocument;
    facts: ReviewGameFacts;
    derived: DerivedReport;
    analysis: SheetAnalysisSource;
    analysisKey: string;
    repertoireSnapshot: RepertoireSnapshot | null;
    /** The opening's name from the lookup, or `null` when no position of the line is named. */
    openingName: string | null;
};

function cut(text: string | null | undefined, maxBytes: number): string {
    return truncateUtf8CodePoints((text ?? "").trim(), maxBytes).trim();
}

/**
 * The review cache's `Players` field: each name cut to 96 UTF-8 bytes (or `?` when empty), joined
 * with ` – `, then truncated to 200 bytes. Open-note disambiguation compares this string.
 */
export function formatSheetPlayers(
    white: string | null | undefined,
    black: string | null | undefined,
): string {
    const whiteName = cut(white, MAX_HEAD_NAME_BYTES) || "?";
    const blackName = cut(black, MAX_HEAD_NAME_BYTES) || "?";
    return truncateUtf8CodePoints(`${whiteName} – ${blackName}`, MAX_SHEET_PLAYERS_BYTES);
}

function cutChars(text: string, maxChars: number): string {
    return Array.from(text).slice(0, maxChars).join("").trim();
}

/** The game's ECO code in upper case, or `null` for a missing or malformed tag. */
export function sheetEco(raw: string | null | undefined): string | null {
    const eco = (raw ?? "").trim().toUpperCase();
    return ECO_PATTERN.test(eco) ? eco : null;
}

/** The result from the player's side; any other token than the three results is unknown. */
export function sheetUserResult(result: string, userSide: Color): SheetUserResult {
    switch (result.trim()) {
        case "1-0":
            return userSide === "white" ? "win" : "loss";
        case "0-1":
            return userSide === "black" ? "win" : "loss";
        case "1/2-1/2":
            return "draw";
        default:
            return "unknown";
    }
}

/** The opening's name as the search stores it: at most 128 characters, or none. */
export function sheetOpeningName(name: string | null): string | null {
    const trimmed = cutChars(name ?? "", MAX_SHEET_OPENING_CHARS);
    return trimmed === "" ? null : trimmed;
}

function openingLabel(name: string | null, eco: string | null): string | null {
    if (name && eco) return `${name} (${eco})`;
    return name ?? eco;
}

/** The game's headers from the loaded game, as the game's text is written with them. */
function sheetHeaders(source: GameSheetSource): GameHeaders {
    const { game } = source;
    return {
        id: game.id,
        fen: game.fen,
        event: game.event,
        site: game.site,
        date: game.date ?? null,
        time: game.time ?? null,
        round: game.round ?? null,
        white: game.white,
        white_elo: game.white_elo ?? null,
        black: game.black,
        black_elo: game.black_elo ?? null,
        result: game.result,
        time_control: game.time_control ?? null,
        white_time_control: source.timeControls.white_time_control ?? null,
        black_time_control: source.timeControls.black_time_control ?? null,
        eco: game.eco ?? null,
    };
}

/**
 * The review packet from the reviewer's data: a main-line copy with the derived evaluations that
 * keeps the player's own marks, and the summary a finished review stores (the review's marks as
 * `judgement`, as `applyDerivedReport` writes them), handed to step 4's `reviewPacketFromGame`.
 */
function sheetReviewPacket(source: GameSheetSource, headers: GameHeaders): string {
    const scoredRoot = cloneMainlineWithDerivedReport(source.root, source.derived, {
        writeMarks: false,
    });
    const judgement: ReviewJudgementEntry[] = [];
    source.derived.marks.forEach((mark, index) => {
        if (index > 0 && mark !== null) judgement.push({ mainlineIndex: index, mark });
    });
    const summary: ReportSummary = {
        engine: source.analysis.engine,
        goMode: source.analysis.goMode,
        createdAt: source.analysis.analyzedAt,
        missingEvaluations: source.derived.missingEvaluations,
        novelty: "notRequested",
        fingerprint: reportRootFingerprint(scoredRoot.fen, getMainLine(scoredRoot)),
        judgement,
        ...(source.derived.facts.length > 0 ? { facts: source.derived.facts } : {}),
    };
    const repertoire = source.repertoireSnapshot
        ? compareGameToRepertoire(scoredRoot, source.repertoireSnapshot, source.userSide)
        : null;
    return (
        reviewPacketFromGame({
            root: scoredRoot,
            headers,
            summary,
            userSide: source.userSide,
            repertoire,
            maxFindingsBytes: MAX_SHEET_FINDINGS_BYTES,
        }) ?? "The review does not match these moves."
    );
}

/** The game's line for `find_games`: the digest's line without its marker, with the opening. */
function sheetLine(source: GameSheetSource, opening: string | null): string {
    const digestLine = formatDigestGameLine(source.summary, source.facts).slice(
        GAME_LINE_MARKER.length,
    );
    const line = opening ? `${digestLine} | opening ${opening}` : digestLine;
    return truncateUtf8CodePoints(line, MAX_SHEET_LINE_BYTES);
}

/**
 * Writes one reviewed game's sheet (step 4b L1): the head, the game's text with the player's
 * comments and side lines (step 4's `coachGameContext`, 5.5 KiB), the clock times in the space the
 * other parts leave (at most 4 KiB, shortened before anything else) and the review packet (step
 * 4's `reviewPacketFromGame`, 5.5 KiB, and 4 KiB of evaluations), and the fields the search and the activity line need. Throws
 * `GameSheetTooLargeError` when the text exceeds 16 KiB.
 */
export function buildGameSheet(source: GameSheetSource): GameSheetInput {
    const { game, summary, userSide } = source;
    const headers = sheetHeaders(source);
    const eco = sheetEco(game.eco);
    const openingName = sheetOpeningName(source.openingName);
    const opening = openingLabel(openingName, eco);

    const white = cut(game.white, MAX_HEAD_NAME_BYTES) || "?";
    const black = cut(game.black, MAX_HEAD_NAME_BYTES) || "?";
    const headLines = [
        `Game: ${white} vs ${black}`,
        `Date: ${cut(game.date, MAX_HEAD_DATE_BYTES) || "unknown"}`,
        `Event: ${cut(game.event, MAX_HEAD_EVENT_BYTES) || "unknown"}`,
        `Result: ${cut(game.result, MAX_HEAD_RESULT_BYTES) || "*"}`,
        `Time control: ${cut(game.time_control, MAX_HEAD_TIME_CONTROL_BYTES) || "unknown"}`,
        `The player had ${userSide === "white" ? "White" : "Black"}.`,
        `Opening: ${opening ? cut(opening, MAX_HEAD_OPENING_BYTES) : "unknown"}`,
    ];
    const gameHeading = "\n\nThe game with the player's own comments and side lines:\n";
    const head = truncateUtf8CodePoints(
        headLines.join("\n"),
        MAX_SHEET_HEAD_BYTES - byteLength(gameHeading) - byteLength(SHEET_REVIEW_HEADING),
    );

    const gameText =
        // The player's own comments: the Coach's comments and line marks are left out.
        coachGameContext(source.root, headers, [], MAX_SHEET_GAME_TEXT_BYTES, "omit") ||
        "The game is too long to include.";
    const packet = sheetReviewPacket(source, headers);
    const others = [head, gameHeading, gameText, SHEET_REVIEW_HEADING, packet, SHEET_CLOCK_HEADING];
    const clockTimes = gameClockTimes(
        source.root,
        headers,
        Math.min(MAX_CLOCK_TIMES_BYTES, MAX_GAME_SHEET_BYTES - byteLength(others.join(""))),
    );
    const clockPart = clockTimes ? `${SHEET_CLOCK_HEADING}${clockTimes}` : "";
    const sheet = `${head}${gameHeading}${gameText}${clockPart}${SHEET_REVIEW_HEADING}${packet}`;
    const bytes = byteLength(sheet);
    if (bytes > MAX_GAME_SHEET_BYTES) throw new GameSheetTooLargeError(bytes);

    const opponent = cutChars(
        userSide === "white" ? summary.black : summary.white,
        MAX_SHEET_OPPONENT_CHARS,
    );
    return {
        analysisKey: source.analysisKey,
        players: formatSheetPlayers(game.white, game.black),
        opponent,
        userResult: sheetUserResult(summary.result, userSide),
        opening: openingName,
        eco,
        line: sheetLine(source, opening),
        text: sheet,
    };
}
