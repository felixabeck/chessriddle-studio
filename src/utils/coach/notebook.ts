import { classifyReviewTimeControl, type ReviewTimeClass } from "@/utils/timeControl";
import type { Chess, Move } from "chessops";
import { makeFen, parseFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import type { TFunction } from "i18next";
import type {
    BoardOrientation,
    GameNote,
    GameNotePrincipleMark,
    GameNoteTakeaway,
    MistakeCategory,
    NotebookEntry,
    NotebookEntryKind,
    Outcome,
    SaveGameNoteInput,
    SaveGameNoteTakeawayInput,
} from "@/bindings";
import { MAX_SOURCE_ID_BYTES } from "@/state/ownGamesIdentity";
import type { GameNotePendingTakeaway, GameNoteTakeawayRequest } from "@/state/atoms/boardPanels";
import { GAME_NOTE_MAX_TAKEAWAY_MOVES_BEFORE } from "@/state/atoms/gameNoteTakeaway";
import { getMainLine } from "@/utils/chess";
import { charCount } from "@/utils/coach/charCount";
import { positionFromFen } from "@/utils/chessops";
import {
    computeAnalysisKeyFromRoot,
    computeGameContentId,
    computeReviewDateKey,
} from "@/utils/coach/reviewDocuments";
import { formatNumberedMove, numberMoves } from "@/utils/format";
import {
    createNode,
    defaultTree,
    type GameHeaders,
    getBoardState,
    getNodeAtPath,
    normalizeFen,
    type TreeNode,
    type TreeState,
} from "@/utils/treeReducer";

export const NOTEBOOK_MAX_TITLE_CHARS = 200;
export const NOTEBOOK_MAX_BODY_BYTES = 16 * 1024;
export const NOTEBOOK_MAX_GROUP_CHARS = 64;
export const NOTEBOOK_MAX_SOURCE_CHARS = 200;
export const NOTEBOOK_MAX_WHEN_TO_USE_CHARS = 200;
export const NOTEBOOK_MAX_POSITION_FEN_CHARS = 128;
export const NOTEBOOK_MAX_LINE_MOVES = 40;
export const NOTEBOOK_MAX_LINE_MOVE_CHARS = 12;
export const NOTEBOOK_DEFAULT_LINE_MOVES = 10;
export const NOTEBOOK_MAX_FOCUS_PRINCIPLES = 5;
export const NOTEBOOK_RECOMMENDED_FOCUS_PRINCIPLES = 3;
export const NOTEBOOK_PAGE_SIZE = 200;

/**
 * Reads a list page by page from `offset` until it holds at least `wanted` rows or the list ends
 * (a page shorter than `pageSize`). `wanted` may read the number from a page, such as its total. A
 * reload asks for as many rows as the list shows, so it
 * neither shrinks nor jumps (2026-12-10). Returns `null` as soon as `isCurrent` turns false, and
 * otherwise the rows and the last page's result, whose counts and totals are the newest.
 */
export async function readNotebookRows<TResult, TRow>(
    readPage: (offset: number) => Promise<TResult>,
    rowsOf: (result: TResult) => readonly TRow[],
    pageSize: number,
    offset: number,
    wanted: number | ((result: TResult) => number),
    isCurrent: () => boolean,
): Promise<{ result: TResult; rows: TRow[] } | null> {
    const rows: TRow[] = [];
    let next = offset;
    for (;;) {
        const result = await readPage(next);
        if (!isCurrent()) return null;
        const page = rowsOf(result);
        rows.push(...page);
        next += page.length;
        const enough = typeof wanted === "function" ? wanted(result) : wanted;
        if (rows.length >= enough || page.length < pageSize) return { result, rows };
    }
}

/** Mirrors `MAX_SEARCH_CHARS` in `src-tauri/src/coach/notebook/entries.rs`. */
export const NOTEBOOK_MAX_SEARCH_CHARS = 200;

export type NotebookSearchError = "searchTooLong" | "searchInvalid";

/**
 * Validates a notebook search query against native bounds (`MAX_SEARCH_CHARS` and no NUL) before
 * sending it to `notebook_list_entries`.
 */
export function validateNotebookSearch(value: string): NotebookSearchError | null {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    if (charCount(trimmed) > NOTEBOOK_MAX_SEARCH_CHARS) return "searchTooLong";
    if (trimmed.includes("\0")) return "searchInvalid";
    return null;
}

export type NotebookDraft = {
    kind?: NotebookEntryKind;
    title: string;
    body: string;
    group: string;
    source: string;
    whenToUse?: string;
    positionFen?: string;
    lineText?: string;
};

export type NotebookFieldError =
    | "titleRequired"
    | "titleTooLong"
    | "titleControlChars"
    | "bodyTooLarge"
    | "bodyControlChars"
    | "groupTooLong"
    | "groupControlChars"
    | "sourceTooLong"
    | "sourceControlChars"
    | "whenToUseRequired"
    | "whenToUseTooLong"
    | "whenToUseControlChars"
    | "positionTooLong"
    | "positionInvalid"
    | "lineRequiresPosition"
    | "lineTooManyMoves"
    | "lineMoveTooLong"
    | "lineIllegalMove";

export type NotebookDraftErrors = {
    title?: NotebookFieldError;
    body?: NotebookFieldError;
    group?: NotebookFieldError;
    source?: NotebookFieldError;
    whenToUse?: NotebookFieldError;
    positionFen?: NotebookFieldError;
    line?: NotebookFieldError;
    invalidMove?: string;
};

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
    return utf8Encoder.encode(value).length;
}

export { charCount };

export function hasControlChars(value: string): boolean {
    for (const ch of value) {
        const code = ch.codePointAt(0) ?? 0;
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
            return true;
        }
    }
    return false;
}

export type PreparedNotebookDraft = {
    errors: NotebookDraftErrors;
    positionFen: string | null;
    lineSan: string[];
};

/**
 * Validates a notebook entry draft against all N1 bounds and chess rules in a single pass,
 * returning both any field errors and the normalised lesson position/line ready to send.
 */
export function prepareNotebookDraft(draft: NotebookDraft): PreparedNotebookDraft {
    const errors: NotebookDraftErrors = {};
    let positionFen: string | null = null;
    let lineSan: string[] = [];

    const trimmedTitle = draft.title.trim();
    if (trimmedTitle.length === 0) {
        errors.title = "titleRequired";
    } else if (charCount(trimmedTitle) > NOTEBOOK_MAX_TITLE_CHARS) {
        errors.title = "titleTooLong";
    } else if (hasControlChars(trimmedTitle)) {
        errors.title = "titleControlChars";
    }

    if (utf8ByteLength(draft.body) > NOTEBOOK_MAX_BODY_BYTES) {
        errors.body = "bodyTooLarge";
    } else if (draft.body.includes("\0")) {
        errors.body = "bodyControlChars";
    }

    const trimmedGroup = draft.group.trim();
    if (trimmedGroup.length > 0) {
        if (charCount(trimmedGroup) > NOTEBOOK_MAX_GROUP_CHARS) {
            errors.group = "groupTooLong";
        } else if (hasControlChars(trimmedGroup)) {
            errors.group = "groupControlChars";
        }
    }

    const trimmedSource = draft.source.trim();
    if (trimmedSource.length > 0) {
        if (charCount(trimmedSource) > NOTEBOOK_MAX_SOURCE_CHARS) {
            errors.source = "sourceTooLong";
        } else if (hasControlChars(trimmedSource)) {
            errors.source = "sourceControlChars";
        }
    }

    if (draft.kind === "procedure") {
        const trimmedWhen = (draft.whenToUse ?? "").trim();
        if (trimmedWhen.length === 0) {
            errors.whenToUse = "whenToUseRequired";
        } else if (charCount(trimmedWhen) > NOTEBOOK_MAX_WHEN_TO_USE_CHARS) {
            errors.whenToUse = "whenToUseTooLong";
        } else if (hasControlChars(trimmedWhen)) {
            errors.whenToUse = "whenToUseControlChars";
        }
    }

    if (draft.kind === "lesson") {
        const positionCheck = validateLessonPosition(draft.positionFen ?? "");
        const rawLine = (draft.lineText ?? "").trim();
        if (positionCheck.status === "error") {
            errors.positionFen = positionCheck.error;
        } else if (positionCheck.status === "empty") {
            if (rawLine.length > 0) {
                errors.line = "lineRequiresPosition";
            }
        } else {
            positionFen = positionCheck.fen;
            if (rawLine.length > 0) {
                const lineCheck = validateLessonLine(positionCheck.position, rawLine);
                if (lineCheck.status === "error") {
                    errors.line = lineCheck.error;
                    errors.invalidMove = lineCheck.invalidMove;
                } else if (lineCheck.status === "ok") {
                    lineSan = lineCheck.moves;
                }
            }
        }
    }

    return { errors, positionFen, lineSan };
}

export function hasNotebookDraftErrors(errors: NotebookDraftErrors): boolean {
    return Boolean(
        errors.title ||
        errors.body ||
        errors.group ||
        errors.source ||
        errors.whenToUse ||
        errors.positionFen ||
        errors.line,
    );
}

export type LessonPositionValidation =
    | { status: "empty" }
    | { status: "error"; error: "positionTooLong" | "positionInvalid" }
    | { status: "ok"; fen: string; position: Chess };

/** chessops `parseFen` accepts at most four digits; `toSetup` then caps halfmoves 150 / fullmoves 9999. */
function clampLessonFenClocks(fen: string): string {
    const parts = fen.split(" ");
    if (parts.length < 6) return fen;
    const halfmoves = Number(parts[4]);
    const fullmoves = Number(parts[5]);
    if (Number.isFinite(halfmoves) && halfmoves > 150) parts[4] = "150";
    if (Number.isFinite(fullmoves) && fullmoves > 9999) parts[5] = "9999";
    return parts.join(" ");
}

function isAsciiPrintable(value: string): boolean {
    for (let i = 0; i < value.length; i += 1) {
        const code = value.charCodeAt(i);
        if (code < 0x20 || code > 0x7e) {
            return false;
        }
    }
    return true;
}

/**
 * Validates a lesson position the same way native `validate_lesson_position_fen` does: analysis-board
 * setup (`positionFromFen`), clock clamp (halfmove 150, fullmove 9999), then
 * `makeFen(position.toSetup())` so stored FENs stay byte-equal to native (`normalizeFen` drops
 * impossible en passant).
 */
export function validateLessonPosition(rawFen: string): LessonPositionValidation {
    if (hasControlChars(rawFen)) {
        return { status: "error", error: "positionInvalid" };
    }
    const trimmed = rawFen.trim();
    if (trimmed.length === 0) {
        return { status: "empty" };
    }
    if (charCount(trimmed) > NOTEBOOK_MAX_POSITION_FEN_CHARS) {
        return { status: "error", error: "positionTooLong" };
    }
    if (!isAsciiPrintable(trimmed)) {
        return { status: "error", error: "positionInvalid" };
    }

    const normalized = clampLessonFenClocks(normalizeFen(trimmed));
    const [position, error] = positionFromFen(normalized);
    if (error || !position) {
        return { status: "error", error: "positionInvalid" };
    }

    const canonical = normalizeFen(makeFen(position.toSetup()));
    if (charCount(canonical) > NOTEBOOK_MAX_POSITION_FEN_CHARS) {
        return { status: "error", error: "positionTooLong" };
    }

    return { status: "ok", fen: canonical, position };
}

/**
 * Splits a user-typed move line into SAN tokens, ignoring move numbers such as `1.` or `15...`.
 */
export function parseLessonLineTokens(rawLine: string): string[] {
    const tokens: string[] = [];
    for (const part of rawLine.trim().split(/\s+/)) {
        if (!part) continue;
        const stripped = part.replace(/^\d+\.+/, "");
        if (stripped.length > 0) {
            tokens.push(stripped);
        }
    }
    return tokens;
}

export type LessonLineValidation =
    | { status: "empty"; moves: [] }
    | {
          status: "error";
          error: "lineTooManyMoves" | "lineMoveTooLong" | "lineIllegalMove";
          invalidMove?: string;
      }
    | { status: "ok"; moves: string[] };

export type ReplayedLessonStep = {
    san: string;
    move: Move;
    fenAfter: string;
};

export type LessonLineProgressError = {
    error: "lineTooManyMoves" | "lineMoveTooLong" | "lineIllegalMove";
    invalidMove?: string;
};

/**
 * The legal prefix of a typed line, plus the first error when one exists. The lesson dialog's
 * recording board shows `steps.at(-1)` and keeps this error on the Line field.
 */
export type LessonLineProgress = {
    moves: string[];
    steps: ReplayedLessonStep[];
    error?: LessonLineProgressError;
};

function walkLessonLineTokens(
    position: Chess,
    tokens: readonly string[],
    limit: number,
): LessonLineProgress {
    const cursor = position.clone();
    const moves: string[] = [];
    const steps: ReplayedLessonStep[] = [];
    const n = Math.min(tokens.length, limit);
    for (let i = 0; i < n; i += 1) {
        const token = tokens[i];
        if (charCount(token) > NOTEBOOK_MAX_LINE_MOVE_CHARS) {
            return { moves, steps, error: { error: "lineMoveTooLong", invalidMove: token } };
        }
        const move = parseSan(cursor, token);
        if (!move) {
            return { moves, steps, error: { error: "lineIllegalMove", invalidMove: token } };
        }
        const san = makeSan(cursor, move);
        if (charCount(san) > NOTEBOOK_MAX_LINE_MOVE_CHARS) {
            return { moves, steps, error: { error: "lineMoveTooLong", invalidMove: san } };
        }
        cursor.play(move);
        moves.push(san);
        steps.push({
            san,
            move,
            fenAfter: normalizeFen(makeFen(cursor.toSetup())),
        });
    }
    return { moves, steps };
}

/**
 * The legal prefix of `rawLine` from `position`, plus the first error when one exists. An
 * illegal or overlong token stops the walk; extra tokens beyond `maxMoves` keep the prefix and
 * set `lineTooManyMoves`.
 */
export function legalLessonLinePrefix(
    position: Chess,
    rawLine: string | readonly string[],
    maxMoves: number = NOTEBOOK_MAX_LINE_MOVES,
): LessonLineProgress {
    const tokens = typeof rawLine === "string" ? parseLessonLineTokens(rawLine) : [...rawLine];
    if (tokens.length === 0) {
        return { moves: [], steps: [] };
    }
    const walked = walkLessonLineTokens(position, tokens, maxMoves);
    if (walked.error) {
        return walked;
    }
    if (tokens.length > maxMoves) {
        return { ...walked, error: { error: "lineTooManyMoves" } };
    }
    return walked;
}

/**
 * Validates that every SAN move in `rawLine` is legal in turn from `position` and within the
 * configured move bound (defaults to N1's 40 moves for lessons; parameterised to 600 for game
 * note main lines and 1 for a single takeaway move).
 */
export function validateLessonLine(
    position: Chess,
    rawLine: string | readonly string[],
    maxMoves: number = NOTEBOOK_MAX_LINE_MOVES,
): LessonLineValidation {
    const tokens = typeof rawLine === "string" ? parseLessonLineTokens(rawLine) : [...rawLine];
    if (tokens.length === 0) {
        return { status: "empty", moves: [] };
    }
    if (tokens.length > maxMoves) {
        return { status: "error", error: "lineTooManyMoves" };
    }

    const walked = walkLessonLineTokens(position, tokens, maxMoves);
    if (walked.error) {
        return {
            status: "error",
            error: walked.error.error,
            invalidMove: walked.error.invalidMove,
        };
    }
    return { status: "ok", moves: walked.moves };
}

export type LessonLineReplay = { ok: true; steps: ReplayedLessonStep[] } | { ok: false };

/**
 * Replays a stored SAN line from `position`. Returns `{ ok: false }` if any move is no longer
 * legal or longer than a stored move may be, so the caller can show the line as plain text and
 * omit it when opening an analysis tab.
 */
export function replayLessonLine(position: Chess, lineSan: readonly string[]): LessonLineReplay {
    if (lineSan.length === 0) {
        return { ok: true, steps: [] };
    }
    const walked = walkLessonLineTokens(position, lineSan, lineSan.length);
    if (walked.error) {
        return { ok: false };
    }
    return { ok: true, steps: walked.steps };
}

/**
 * Formats a SAN line anchored to `positionFen`'s side to move and fullmove number (e.g. Black to
 * move at move 15 starts `15... `). `formatSan` applies the reader's piece notation for display;
 * its identity default keeps English SAN, which stored text and the editable line input need.
 */
export function formatLessonLine(
    positionFen: string,
    lineSan: readonly string[],
    formatSan: (san: string) => string = (san) => san,
): string {
    if (lineSan.length === 0) return "";
    const parsed = parseFen(positionFen);
    if (parsed.isErr) {
        return lineSan.map(formatSan).join(" ");
    }

    const startHalfMoves =
        (parsed.value.fullmoves - 1) * 2 + (parsed.value.turn === "black" ? 1 : 0);
    return numberMoves(lineSan, startHalfMoves)
        .map((move) => formatNumberedMove(move, formatSan))
        .join(" ");
}

/**
 * Appends a legal `move` after the line's last legal token and formats the result from
 * `positionFen`. `startPosition` is the lesson start (the validated position), not the position
 * after the typed prefix. Returns `null` when the move is illegal from that prefix or the cap is
 * full.
 */
export function appendLessonLineMove(
    positionFen: string,
    startPosition: Chess,
    lineText: string,
    move: Move,
): string | null {
    const progress = legalLessonLinePrefix(startPosition, lineText);
    if (progress.moves.length >= NOTEBOOK_MAX_LINE_MOVES) {
        return null;
    }
    const cursor = startPosition.clone();
    for (const step of progress.steps) {
        cursor.play(step.move);
    }
    if (!cursor.isLegal(move)) {
        return null;
    }
    const san = makeSan(cursor, move);
    if (charCount(san) > NOTEBOOK_MAX_LINE_MOVE_CHARS) {
        return null;
    }
    return formatLessonLine(positionFen, [...progress.moves, san]);
}

/**
 * Drops the last legal move of a typed line and formats the remainder from `positionFen`.
 * `startPosition` is the lesson start (the validated position).
 */
export function takeBackLessonLine(
    positionFen: string,
    startPosition: Chess,
    lineText: string,
): string {
    const progress = legalLessonLinePrefix(startPosition, lineText);
    if (progress.moves.length === 0) {
        return "";
    }
    return formatLessonLine(positionFen, progress.moves.slice(0, -1));
}

function normalizeSingleLineText(raw: string | null | undefined): string {
    if (!raw) return "";
    let out = "";
    let lastWasSpace = false;
    for (const ch of raw) {
        const code = ch.codePointAt(0) ?? 0;
        if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
            if (!lastWasSpace) {
                out += " ";
                lastWasSpace = true;
            }
        } else {
            out += ch;
            lastWasSpace = false;
        }
    }
    return out.trim();
}

/** `value` within `maxChars` characters; a cut one is trimmed. */
export function cutToChars(value: string, maxChars: number): string {
    if (charCount(value) <= maxChars) return value;
    return Array.from(value).slice(0, maxChars).join("").trim();
}

function cleanHeaderValue(raw: string | null | undefined): string {
    const cleaned = normalizeSingleLineText(raw);
    return cleaned === "?" ? "" : cleaned;
}

function extractYearFromDate(rawDate: string | null | undefined): string {
    const cleaned = cleanHeaderValue(rawDate);
    const match = /^(\d{4})/.exec(cleaned);
    return match ? match[1] : "";
}

/**
 * Builds a lesson source string from game headers when player names are present, cut to the
 * 200-character source bound (N4).
 */
export function buildLessonSourceFromHeaders(
    headers: Pick<GameHeaders, "white" | "black" | "event" | "date">,
): string {
    const white = cleanHeaderValue(headers.white);
    const black = cleanHeaderValue(headers.black);
    if (!white && !black) {
        return "";
    }

    const players = white && black ? `${white} – ${black}` : white || black;
    const event = cleanHeaderValue(headers.event);
    const year = extractYearFromDate(headers.date);
    const context = [event, year].filter(Boolean).join(" ");

    const joined = context ? `${players}, ${context}` : players;
    return cutToChars(joined, NOTEBOOK_MAX_SOURCE_CHARS);
}

const ORIGIN_PLAYER_SEP = " – ";

function cutNonempty(value: string): string | null {
    const trimmed = value.trim();
    if (trimmed.length === 0) return null;
    const cut = cutToChars(trimmed, NOTEBOOK_MAX_SOURCE_CHARS);
    return cut.length === 0 ? null : cut;
}

/**
 * Lesson origin label from a stored game ("White – Black, Event Year"), mirroring
 * `lesson_origin_label` in `src-tauri/src/coach/notebook_note_tools.rs`.
 */
export function lessonOriginLabel(game: {
    white: string;
    black: string;
    event: string;
    date?: string | null;
}): string | null {
    const white = game.white.trim() || "?";
    const black = game.black.trim() || "?";
    const event = game.event.trim();
    const year = extractYearFromDate(game.date);
    const label =
        event && year
            ? `${white}${ORIGIN_PLAYER_SEP}${black}, ${event} ${year}`
            : event
              ? `${white}${ORIGIN_PLAYER_SEP}${black}, ${event}`
              : year
                ? `${white}${ORIGIN_PLAYER_SEP}${black}, ${year}`
                : `${white}${ORIGIN_PLAYER_SEP}${black}`;
    return cutNonempty(label);
}

/** White player's name for a listing walk, or `null` when empty after trim. */
export function lessonOriginWhite(game: { white: string }): string | null {
    return cutNonempty(game.white);
}

export type LessonBoardDefaults = {
    positionFen: string;
    orientation: BoardOrientation;
    lineSan: string[];
    lineText: string;
    source: string;
};

/**
 * Extracts read-only lesson defaults from an analysis board's tree state (N4): the selected
 * position, board orientation, up to 10 following moves along the line the cursor belongs to
 * (first continuation at each step), and a source string from headers when player names exist.
 */
export function buildLessonDefaultsFromTree(state: {
    root: TreeNode;
    position: number[];
    headers: GameHeaders;
}): LessonBoardDefaults {
    const node = getNodeAtPath(state.root, state.position);
    const positionFen = normalizeFen(node.fen);
    const orientation: BoardOrientation = state.headers.orientation === "black" ? "black" : "white";

    const lineSan: string[] = [];
    let cursor = node;
    while (cursor.children.length > 0 && lineSan.length < NOTEBOOK_DEFAULT_LINE_MOVES) {
        const next = cursor.children[0];
        if (!next.san) break;
        lineSan.push(next.san);
        cursor = next;
    }

    return {
        positionFen,
        orientation,
        lineSan,
        lineText: formatLessonLine(positionFen, lineSan),
        source: buildLessonSourceFromHeaders(state.headers),
    };
}

function appendReplayedSteps(root: TreeNode, steps: readonly ReplayedLessonStep[]): void {
    let parent = root;
    for (const step of steps) {
        const child = createNode({
            fen: step.fenAfter,
            move: step.move,
            san: step.san,
            halfMoves: parent.halfMoves + 1,
        });
        parent.children.push(child);
        parent = child;
    }
}

/**
 * Builds an analysis `TreeState` for opening a lesson on a new board tab (N3). Returns `null` if
 * the stored position no longer passes setup validation. If the stored line no longer replays,
 * the position still opens without the line.
 *
 * Headers (d-20261213-02): Event is the lesson title; Site is the origin label when the origin
 * triple is well-formed and the label is non-empty (the same rule as the notebook card), otherwise
 * the free-text source; White and Black stay empty.
 */
export function buildLessonAnalysisTree(
    entry: Pick<NotebookEntry, "positionFen" | "orientation" | "lineSan"> &
        Partial<
            Pick<
                NotebookEntry,
                "title" | "source" | "originLabel" | "sourceId" | "contentId" | "rowNumberHint"
            >
        >,
): TreeState | null {
    if (!entry.positionFen) return null;
    const validated = validateLessonPosition(entry.positionFen);
    if (validated.status !== "ok") return null;

    const tree = defaultTree(validated.fen);
    tree.headers.orientation = entry.orientation === "black" ? "black" : "white";
    tree.headers.event = entry.title ?? "";
    const originLabel = entry.originLabel?.trim() || "";
    if (wellFormedNoteOrigin(entry) && originLabel) {
        tree.headers.site = originLabel;
    } else if (entry.source) {
        tree.headers.site = entry.source;
    }

    if (entry.lineSan.length > 0) {
        const replay = replayLessonLine(validated.position, entry.lineSan);
        if (replay.ok) {
            appendReplayedSteps(tree.root, replay.steps);
        }
    }

    return tree;
}

export type NotebookEntryGroup = {
    label: string | null;
    entries: NotebookEntry[];
};

export type GroupedNotebookEntries = {
    groups: NotebookEntryGroup[];
};

/**
 * Splits entries into grouped cards with ungrouped entries (`label === null`) first, preserving
 * the native store's order within each bucket. A principle in focus is grouped like any other
 * entry, by its group label: the card marks the focus itself, so toggling it never moves the card.
 */
export function groupNotebookEntries(entries: readonly NotebookEntry[]): GroupedNotebookEntries {
    const ungrouped: NotebookEntry[] = [];
    const namedGroups = new Map<string, NotebookEntry[]>();

    for (const entry of entries) {
        const label = entry.group?.trim() || null;
        if (label === null) {
            ungrouped.push(entry);
        } else {
            const bucket = namedGroups.get(label);
            if (bucket) {
                bucket.push(entry);
            } else {
                namedGroups.set(label, [entry]);
            }
        }
    }

    const groups: NotebookEntryGroup[] = [];
    if (ungrouped.length > 0) {
        groups.push({ label: null, entries: ungrouped });
    }
    for (const [label, bucket] of namedGroups) {
        groups.push({ label, entries: bucket });
    }

    return { groups };
}

// ---------------------------------------------------------------------------
// Game notes and mistake categories (G1–G4)
// ---------------------------------------------------------------------------

export const GAME_NOTE_MAX_CONCLUSION_BYTES = 4 * 1024;
export const GAME_NOTE_MAX_TAKEAWAYS = 30;
export const GAME_NOTE_MAX_TAKEAWAY_TEXT_BYTES = 1024;
export const GAME_NOTE_MAX_CATEGORIES = 16;
export const GAME_NOTE_MAX_CATEGORY_NAME_CHARS = 64;
export const GAME_NOTE_MAX_PRINCIPLE_MARKS = 10;
export const GAME_NOTE_MAX_META_CHARS = 200;
export const GAME_NOTE_MAX_MOVE_LABEL_CHARS = 16;
export const GAME_NOTE_MAX_MOVES_BEFORE = GAME_NOTE_MAX_TAKEAWAY_MOVES_BEFORE;
export const GAME_NOTE_MAX_MAINLINE_MOVES = 600;
/** Mirrors `MAX_GAME_NOTES_PAGE_LIMIT` in `src-tauri/src/coach/notebook/game_notes.rs` (G1). */
export const GAME_NOTE_PAGE_SIZE = 50;

export type MistakeCategoryNameError =
    | "nameRequired"
    | "nameTooLong"
    | "nameControlChars"
    | "nameDuplicate";

/**
 * Validates a mistake category name against G1/G3 bounds (1..=64 chars, no control chars,
 * case-insensitively unique among existing categories).
 */
export function validateMistakeCategoryName(
    raw: string,
    existing: readonly Pick<MistakeCategory, "id" | "name">[],
    excludeId?: string,
): MistakeCategoryNameError | null {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return "nameRequired";
    if (charCount(trimmed) > GAME_NOTE_MAX_CATEGORY_NAME_CHARS) return "nameTooLong";
    if (hasControlChars(trimmed)) return "nameControlChars";
    const lower = trimmed.toLowerCase();
    for (const cat of existing) {
        if (excludeId && cat.id === excludeId) continue;
        if (cat.name.trim().toLowerCase() === lower) {
            return "nameDuplicate";
        }
    }
    return null;
}

/**
 * Cleans control characters and cuts a game metadata field (player name, date, result, event)
 * to G1's 200-character bound.
 */
export function cutGameMetaField(raw: string | null | undefined): string {
    return cutToChars(normalizeSingleLineText(raw), GAME_NOTE_MAX_META_CHARS);
}

/**
 * Returns true when a stored game note's player names or date differ from the open game's
 * headers, compared after the same 200-character cut (G2).
 */
export function gameNoteHeadersDiffer(
    stored: { white: string; black: string; date: string },
    current: { white: string; black: string; date: string },
): boolean {
    return (
        cutGameMetaField(stored.white) !== cutGameMetaField(current.white) ||
        cutGameMetaField(stored.black) !== cutGameMetaField(current.black) ||
        cutGameMetaField(stored.date) !== cutGameMetaField(current.date)
    );
}

export type GameNoteMainlineMoveOption = {
    /** Number of mainline moves played before this move (0 for the first move). */
    movesBefore: number;
    positionFen: string;
    moveSan: string;
    moveLabel: string;
};

export type GameNoteBoardSnapshot = {
    analysisKey: string;
    white: string;
    black: string;
    date: string;
    dateKey: string | null;
    result: string;
    event: string;
    mainlinePlies: number;
    startFen: string;
    orientation: BoardOrientation;
    mainlineSan: string[];
    mainlineMoves: GameNoteMainlineMoveOption[];
    /** The class of the game's time control; absent or null when it states none. */
    timeClass?: ReviewTimeClass | null;
    sourceId?: string | null;
    contentId?: string | null;
    rowNumberHint?: number | null;
};

const SHA256_HEX = /^[0-9a-f]{64}$/;

/** A stored origin is all three fields well-formed, or none. A partial triple is dropped. */
export function wellFormedNoteOrigin(origin: {
    sourceId?: string | null;
    contentId?: string | null;
    rowNumberHint?: number | null;
}): { sourceId: string; contentId: string; rowNumberHint: number } | null {
    const sourceId = origin.sourceId ?? null;
    const contentId = origin.contentId ?? null;
    const rowNumberHint = origin.rowNumberHint ?? null;
    if (sourceId === null || contentId === null || rowNumberHint === null) return null;
    const sourceBytes = utf8ByteLength(sourceId);
    if (sourceId.length === 0 || sourceBytes > MAX_SOURCE_ID_BYTES) return null;
    if (!SHA256_HEX.test(contentId)) return null;
    if (!Number.isInteger(rowNumberHint) || rowNumberHint < 1) return null;
    return { sourceId, contentId, rowNumberHint };
}

/** Origin from a loaded Library or database game, or `null` when `sourceId` is missing or malformed. */
export async function originFromLoadedGame(
    sourceId: string | null | undefined,
    game: Parameters<typeof computeGameContentId>[0] & { id: number },
): Promise<{ sourceId: string; contentId: string; rowNumberHint: number } | null> {
    if (!sourceId) return null;
    return wellFormedNoteOrigin({
        sourceId,
        contentId: await computeGameContentId(game),
        rowNumberHint: game.id,
    });
}

function moveOptionFromNode(
    nodeBeforeMove: TreeNode,
    movesBefore: number,
): GameNoteMainlineMoveOption | null {
    const next = nodeBeforeMove.children[0];
    if (!next?.san) return null;
    const positionFen = normalizeFen(nodeBeforeMove.fen);
    const moveLabel = formatLessonLine(positionFen, [next.san]);
    return {
        movesBefore,
        positionFen,
        moveSan: next.san,
        moveLabel: cutToChars(moveLabel, GAME_NOTE_MAX_MOVE_LABEL_CHARS),
    };
}

/**
 * Builds the short translated prefilled takeaway text for a key moment's "Note" action (G4).
 * Uses literal keys so i18next extraction retains both variants.
 */
export function buildKeyMomentNoteText(
    t: TFunction,
    moveLabel: string,
    betterMove?: string | null,
): string {
    return betterMove
        ? t("Board.Analysis.Report.NoteText", { move: moveLabel, better: betterMove })
        : t("Board.Analysis.Report.NoteTextPlayed", { move: moveLabel });
}

/**
 * Compares two FENs by canonicalising both through the board's setup validation
 * (`validateLessonPosition`) and comparing their board states (`getBoardState`).
 * Returns `false` when either FEN is not accepted by the board.
 */
export function sameGamePosition(fenA: string, fenB: string): boolean {
    const a = validateLessonPosition(fenA);
    if (a.status !== "ok") return false;
    const b = validateLessonPosition(fenB);
    if (b.status !== "ok") return false;
    return getBoardState(a.fen) === getBoardState(b.fen);
}

/**
 * Resolves a lightweight takeaway request against a board snapshot's `mainlineMoves`. Returns
 * `null` for the root, any side-line path, an out-of-range / beyond-bound path, or when the
 * mainline move at `path` no longer matches the clicked move's SAN and preceding position.
 */
export function resolveTakeawayRequest(
    mainlineMoves: readonly GameNoteMainlineMoveOption[],
    request: GameNoteTakeawayRequest,
    t: TFunction,
): GameNotePendingTakeaway | null {
    const { path, moveSan, beforeFen, reviewBetterSan } = request;
    if (
        path.length === 0 ||
        path.length - 1 > GAME_NOTE_MAX_MOVES_BEFORE ||
        !path.every((index) => index === 0)
    ) {
        return null;
    }
    const option = mainlineMoves[path.length - 1];
    if (!option) return null;
    if (option.moveSan !== moveSan || !sameGamePosition(option.positionFen, beforeFen)) {
        return null;
    }
    const text =
        reviewBetterSan !== undefined
            ? buildKeyMomentNoteText(t, option.moveLabel, reviewBetterSan)
            : "";
    return { ...option, text };
}

/**
 * Extracts read-only game note metadata, analysis key, validated start position and main line
 * (omitted when > 600 moves, G2) from an analysis board's tree state.
 */
export async function buildGameNoteSnapshotFromTree(state: {
    root: TreeNode;
    headers: GameHeaders;
}): Promise<GameNoteBoardSnapshot | null> {
    const mainline = getMainLine(state.root);
    if (mainline.length === 0) {
        return null;
    }
    const posCheck = validateLessonPosition(state.root.fen);
    if (posCheck.status !== "ok") {
        return null;
    }
    const rawStartFen = state.root.fen.trim();
    const analysisKey = await computeAnalysisKeyFromRoot(state.root);

    const mainlineMoves: GameNoteMainlineMoveOption[] = [];
    const mainlineRawSan: string[] = [];
    let cursor = state.root;
    let index = 0;
    while (cursor.children.length > 0 && index <= GAME_NOTE_MAX_MOVES_BEFORE) {
        const option = moveOptionFromNode(cursor, index);
        if (!option) break;
        mainlineMoves.push(option);
        mainlineRawSan.push(option.moveSan);
        cursor = cursor.children[0];
        index += 1;
    }

    let mainlineSan: string[] = [];
    if (mainlineRawSan.length <= GAME_NOTE_MAX_MAINLINE_MOVES) {
        const lineCheck = validateLessonLine(
            posCheck.position,
            mainlineRawSan,
            GAME_NOTE_MAX_MAINLINE_MOVES,
        );
        if (lineCheck.status === "ok") {
            mainlineSan = lineCheck.moves;
        }
    }

    return {
        analysisKey,
        white: cutGameMetaField(state.headers.white || "?"),
        black: cutGameMetaField(state.headers.black || "?"),
        date: cutGameMetaField(state.headers.date ?? ""),
        dateKey: computeReviewDateKey(state.headers.date),
        result: cutGameMetaField(state.headers.result ?? "*"),
        event: cutGameMetaField(state.headers.event ?? ""),
        mainlinePlies: mainline.length,
        startFen: rawStartFen,
        orientation: state.headers.orientation === "black" ? "black" : "white",
        mainlineSan,
        mainlineMoves,
        timeClass: classifyReviewTimeControl(state.headers.time_control),
    };
}

export type GameNoteTakeawayDraft = {
    localId: string;
    movesBefore: number | null;
    positionFen: string | null;
    moveSan: string | null;
    moveLabel: string | null;
    categoryId: string | null;
    text: string;
};

export type GameNoteFieldError =
    | "conclusionTooLarge"
    | "conclusionInvalid"
    | "tooManyTakeaways"
    | "takeawayTextRequired"
    | "takeawayTextTooLarge"
    | "takeawayTextInvalid"
    | "takeawayPositionInvalid"
    | "takeawayMoveInvalid"
    | "takeawayCategoryInvalid"
    | "tooManyPrincipleMarks"
    | "gamePositionInvalid"
    | "gameLineInvalid";

export type GameNoteDraftValidation = {
    isEmpty: boolean;
    conclusionError?: GameNoteFieldError;
    takeawaysError?: GameNoteFieldError;
    takeawayErrors: Record<string, GameNoteFieldError>;
    formError?: GameNoteFieldError;
    payload?: SaveGameNoteInput;
};

/**
 * Validates a game note draft against all G1 bounds and step 2a's chess legality rules
 * (Contract check difference 3) before sending `notebookSaveGameNote`.
 */
export function validateGameNoteDraft(args: {
    snapshot: Omit<GameNoteBoardSnapshot, "mainlineMoves">;
    conclusion: string;
    principleMarks: readonly GameNotePrincipleMark[];
    takeaways: readonly GameNoteTakeawayDraft[];
    validCategoryIds?: ReadonlySet<string>;
}): GameNoteDraftValidation {
    const { snapshot, conclusion, principleMarks, takeaways, validCategoryIds } = args;
    const takeawayErrors: Record<string, GameNoteFieldError> = {};
    let conclusionError: GameNoteFieldError | undefined;
    let takeawaysError: GameNoteFieldError | undefined;
    let formError: GameNoteFieldError | undefined;

    if (utf8ByteLength(conclusion) > GAME_NOTE_MAX_CONCLUSION_BYTES) {
        conclusionError = "conclusionTooLarge";
    } else if (conclusion.includes("\0")) {
        conclusionError = "conclusionInvalid";
    }

    if (principleMarks.length > GAME_NOTE_MAX_PRINCIPLE_MARKS) {
        formError = "tooManyPrincipleMarks";
    }

    if (takeaways.length > GAME_NOTE_MAX_TAKEAWAYS) {
        takeawaysError = "tooManyTakeaways";
    }

    const posCheck = validateLessonPosition(snapshot.startFen);
    if (posCheck.status !== "ok") {
        formError ??= "gamePositionInvalid";
    } else if (snapshot.mainlineSan.length > 0) {
        const lineCheck = validateLessonLine(
            posCheck.position,
            snapshot.mainlineSan,
            GAME_NOTE_MAX_MAINLINE_MOVES,
        );
        if (lineCheck.status !== "ok") {
            formError ??= "gameLineInvalid";
        }
    }

    const validatedTakeaways: SaveGameNoteTakeawayInput[] = [];
    for (const item of takeaways) {
        if (item.text.includes("\0")) {
            takeawayErrors[item.localId] = "takeawayTextInvalid";
            continue;
        }
        if (utf8ByteLength(item.text) > GAME_NOTE_MAX_TAKEAWAY_TEXT_BYTES) {
            takeawayErrors[item.localId] = "takeawayTextTooLarge";
            continue;
        }
        const trimmedText = item.text.trim();
        if (trimmedText.length === 0) {
            takeawayErrors[item.localId] = "takeawayTextRequired";
            continue;
        }
        if (item.categoryId && validCategoryIds && !validCategoryIds.has(item.categoryId)) {
            takeawayErrors[item.localId] = "takeawayCategoryInvalid";
            continue;
        }

        if (item.movesBefore !== null) {
            if (
                !Number.isInteger(item.movesBefore) ||
                item.movesBefore < 0 ||
                item.movesBefore > GAME_NOTE_MAX_MOVES_BEFORE ||
                !item.positionFen ||
                !item.moveSan ||
                !item.moveLabel
            ) {
                takeawayErrors[item.localId] = "takeawayMoveInvalid";
                continue;
            }
            const tPos = validateLessonPosition(item.positionFen);
            if (tPos.status !== "ok") {
                takeawayErrors[item.localId] = "takeawayPositionInvalid";
                continue;
            }
            const tMove = validateLessonLine(tPos.position, [item.moveSan], 1);
            if (tMove.status !== "ok") {
                takeawayErrors[item.localId] = "takeawayMoveInvalid";
                continue;
            }
            validatedTakeaways.push({
                movesBefore: item.movesBefore,
                positionFen: tPos.fen,
                moveSan: tMove.moves[0],
                moveLabel: cutToChars(item.moveLabel.trim(), GAME_NOTE_MAX_MOVE_LABEL_CHARS),
                categoryId: item.categoryId || null,
                text: trimmedText,
            });
        } else {
            validatedTakeaways.push({
                movesBefore: null,
                positionFen: null,
                moveSan: null,
                moveLabel: null,
                categoryId: item.categoryId || null,
                text: trimmedText,
            });
        }
    }

    const isEmpty =
        conclusion.trim().length === 0 && principleMarks.length === 0 && takeaways.length === 0;

    const hasError = Boolean(
        conclusionError || takeawaysError || formError || Object.keys(takeawayErrors).length > 0,
    );

    if (hasError || isEmpty || posCheck.status !== "ok") {
        return { isEmpty, conclusionError, takeawaysError, takeawayErrors, formError };
    }

    validatedTakeaways.sort((a, b) => {
        if (a.movesBefore === null && b.movesBefore === null) return 0;
        if (a.movesBefore === null) return 1;
        if (b.movesBefore === null) return -1;
        return a.movesBefore - b.movesBefore;
    });

    const cutMarks: GameNotePrincipleMark[] = principleMarks.map((mark) => ({
        principleId: mark.principleId,
        principleTitle: cutToChars(mark.principleTitle.trim(), NOTEBOOK_MAX_TITLE_CHARS),
        kept: mark.kept,
    }));

    const origin = wellFormedNoteOrigin(snapshot);

    return {
        isEmpty: false,
        takeawayErrors,
        payload: {
            analysisKey: snapshot.analysisKey,
            white: cutGameMetaField(snapshot.white),
            black: cutGameMetaField(snapshot.black),
            date: cutGameMetaField(snapshot.date),
            dateKey: snapshot.dateKey,
            result: cutGameMetaField(snapshot.result),
            event: cutGameMetaField(snapshot.event),
            mainlinePlies: snapshot.mainlinePlies,
            startFen: snapshot.startFen.trim(),
            orientation: snapshot.orientation,
            mainlineSan: snapshot.mainlineSan,
            conclusion,
            principleMarks: cutMarks,
            takeaways: validatedTakeaways,
            sourceId: origin?.sourceId ?? null,
            contentId: origin?.contentId ?? null,
            rowNumberHint: origin?.rowNumberHint ?? null,
            ...(snapshot.timeClass ? { timeClass: snapshot.timeClass } : {}),
        },
    };
}

const VALID_GAME_RESULTS: ReadonlySet<string> = new Set<Outcome>(["1-0", "0-1", "1/2-1/2", "*"]);

/**
 * Normalises a stored game-note result to one of the four valid chess game results (`headersSchema`
 * in `tabStorage.ts`); any other stored string opens as `*` (G5).
 */
export function sanitizeGameNoteResult(raw: string | null | undefined): Outcome {
    if (raw && VALID_GAME_RESULTS.has(raw)) {
        return raw as Outcome;
    }
    return "*";
}

/**
 * Builds an analysis `TreeState` for opening a stored game note's main line in a new tab (G5).
 * Returns `null` when the note has no stored main line, the start position is not accepted by the
 * board, or the line no longer replays legally.
 */
export function buildGameNoteAnalysisTree(
    note: Pick<
        GameNote,
        "white" | "black" | "date" | "result" | "event" | "startFen" | "orientation" | "mainlineSan"
    >,
): TreeState | null {
    if (note.mainlineSan.length === 0) return null;
    const validated = validateLessonPosition(note.startFen);
    if (validated.status !== "ok") return null;

    const replay = replayLessonLine(validated.position, note.mainlineSan);
    if (!replay.ok) return null;

    const tree = defaultTree(note.startFen);
    tree.headers.white = note.white || "?";
    tree.headers.black = note.black || "?";
    tree.headers.date = note.date || undefined;
    tree.headers.result = sanitizeGameNoteResult(note.result);
    tree.headers.event = note.event || "";
    tree.headers.orientation = note.orientation === "black" ? "black" : "white";

    appendReplayedSteps(tree.root, replay.steps);
    tree.position = [];
    return tree;
}

/**
 * Builds an analysis `TreeState` for opening a takeaway's position in a new tab (G5).
 * Returns `null` when the takeaway has no stored position or its stored position is not accepted
 * by the board. When `movesBefore` is `n` and the note's main line replays with the position
 * after the first `n` moves equal to the takeaway's stored position by `getBoardState`, opens
 * the full game tab positioned at those `n` moves; otherwise opens the takeaway's position alone.
 */
export function buildTakeawayAnalysisTree(
    note: Pick<
        GameNote,
        "white" | "black" | "date" | "result" | "event" | "startFen" | "orientation" | "mainlineSan"
    >,
    takeaway: Pick<GameNoteTakeaway, "movesBefore" | "positionFen">,
): TreeState | null {
    if (!takeaway.positionFen) return null;
    const takeawayPos = validateLessonPosition(takeaway.positionFen);
    if (takeawayPos.status !== "ok") return null;

    if (takeaway.movesBefore !== null && note.mainlineSan.length > 0) {
        const gameTree = buildGameNoteAnalysisTree(note);
        if (gameTree !== null && takeaway.movesBefore <= note.mainlineSan.length) {
            let cursor = gameTree.root;
            let walked = true;
            for (let i = 0; i < takeaway.movesBefore; i += 1) {
                const next = cursor.children[0];
                if (!next) {
                    walked = false;
                    break;
                }
                cursor = next;
            }
            if (walked && sameGamePosition(cursor.fen, takeawayPos.fen)) {
                gameTree.position = Array<number>(takeaway.movesBefore).fill(0);
                return gameTree;
            }
        }
    }

    const soloTree = defaultTree(takeawayPos.fen);
    soloTree.headers.orientation = note.orientation === "black" ? "black" : "white";
    return soloTree;
}

/**
 * Builds a `GameNoteBoardSnapshot` from an existing stored `GameNote` so `GameNoteDialog` can
 * edit it from the Coach page without an open board tab (G5).
 */
export function buildGameNoteSnapshotFromNote(note: GameNote): GameNoteBoardSnapshot {
    const mainlineMoves: GameNoteMainlineMoveOption[] = [];
    const posCheck = validateLessonPosition(note.startFen);
    if (posCheck.status === "ok" && note.mainlineSan.length > 0) {
        const replay = replayLessonLine(posCheck.position, note.mainlineSan);
        if (replay.ok) {
            let fenBefore = posCheck.fen;
            for (let i = 0; i < replay.steps.length; i += 1) {
                const step = replay.steps[i];
                const moveLabel = cutToChars(
                    formatLessonLine(fenBefore, [step.san]),
                    GAME_NOTE_MAX_MOVE_LABEL_CHARS,
                );
                mainlineMoves.push({
                    movesBefore: i,
                    positionFen: fenBefore,
                    moveSan: step.san,
                    moveLabel,
                });
                fenBefore = step.fenAfter;
            }
        }
    }

    return {
        analysisKey: note.analysisKey,
        white: note.white,
        black: note.black,
        date: note.date,
        dateKey: note.dateKey,
        result: note.result,
        event: note.event,
        mainlinePlies: note.mainlinePlies,
        startFen: note.startFen,
        orientation: note.orientation,
        mainlineSan: note.mainlineSan,
        mainlineMoves,
        sourceId: note.sourceId ?? null,
        contentId: note.contentId ?? null,
        rowNumberHint: note.rowNumberHint ?? null,
    };
}
