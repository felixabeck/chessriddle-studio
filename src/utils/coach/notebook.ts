import type { Chess, Move } from "chessops";
import { makeFen, parseFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import type { BoardOrientation, NotebookEntry, NotebookEntryKind } from "@/bindings";
import { positionFromFen } from "@/utils/chessops";
import { formatNumberedMove, numberMoves } from "@/utils/format";
import {
    defaultTree,
    type GameHeaders,
    getNodeAtPath,
    normalizeFen,
    type TreeNode,
    type TreeState,
} from "@/utils/treeReducer";

export const NOTEBOOK_MAX_TITLE_CHARS = 200;
export const NOTEBOOK_MAX_BODY_BYTES = 16 * 1024;
export const NOTEBOOK_MAX_GROUP_CHARS = 64;
export const NOTEBOOK_MAX_SOURCE_CHARS = 200;
export const NOTEBOOK_MAX_POSITION_FEN_CHARS = 128;
export const NOTEBOOK_MAX_LINE_MOVES = 40;
export const NOTEBOOK_MAX_LINE_MOVE_CHARS = 12;
export const NOTEBOOK_DEFAULT_LINE_MOVES = 10;
export const NOTEBOOK_MAX_FOCUS_PRINCIPLES = 5;
export const NOTEBOOK_RECOMMENDED_FOCUS_PRINCIPLES = 3;
export const NOTEBOOK_PAGE_SIZE = 200;
/** Mirrors `MAX_SEARCH_CHARS` in `src-tauri/src/coach/notebook.rs`. */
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
    positionFen?: NotebookFieldError;
    line?: NotebookFieldError;
    invalidMove?: string;
};

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
    return utf8Encoder.encode(value).length;
}

export function charCount(value: string): number {
    let count = 0;
    for (const _ of value) {
        count += 1;
    }
    return count;
}

function hasControlChars(value: string): boolean {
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
        errors.positionFen ||
        errors.line,
    );
}

export type LessonPositionValidation =
    | { status: "empty" }
    | { status: "error"; error: "positionTooLong" | "positionInvalid" }
    | { status: "ok"; fen: string; position: Chess };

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
 * Validates a lesson position with the same setup validation the analysis board uses
 * (`positionFromFen`) and returns it in normalised form (`normalizeFen`, which drops impossible
 * en-passant squares).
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

    const normalized = normalizeFen(trimmed);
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

/**
 * Validates that every SAN move in `rawLine` is legal in turn from `position` and within N1's
 * bounds (at most 40 moves of at most 12 characters each).
 */
export function validateLessonLine(
    position: Chess,
    rawLine: string | readonly string[],
): LessonLineValidation {
    const tokens = typeof rawLine === "string" ? parseLessonLineTokens(rawLine) : [...rawLine];
    if (tokens.length === 0) {
        return { status: "empty", moves: [] };
    }
    if (tokens.length > NOTEBOOK_MAX_LINE_MOVES) {
        return { status: "error", error: "lineTooManyMoves" };
    }

    const cursor = position.clone();
    const canonicalMoves: string[] = [];
    for (const token of tokens) {
        if (charCount(token) > NOTEBOOK_MAX_LINE_MOVE_CHARS) {
            return { status: "error", error: "lineMoveTooLong", invalidMove: token };
        }
        const move = parseSan(cursor, token);
        if (!move) {
            return { status: "error", error: "lineIllegalMove", invalidMove: token };
        }
        const san = makeSan(cursor, move);
        if (charCount(san) > NOTEBOOK_MAX_LINE_MOVE_CHARS) {
            return { status: "error", error: "lineMoveTooLong", invalidMove: san };
        }
        cursor.play(move);
        canonicalMoves.push(san);
    }

    return { status: "ok", moves: canonicalMoves };
}

export type ReplayedLessonStep = {
    san: string;
    move: Move;
    fenAfter: string;
};

export type LessonLineReplay = { ok: true; steps: ReplayedLessonStep[] } | { ok: false };

/**
 * Replays a stored SAN line from `position`. Returns `{ ok: false }` if any move is no longer
 * legal so the caller can show the line as plain text and omit it when opening an analysis tab.
 */
export function replayLessonLine(position: Chess, lineSan: readonly string[]): LessonLineReplay {
    if (lineSan.length === 0) {
        return { ok: true, steps: [] };
    }
    const cursor = position.clone();
    const steps: ReplayedLessonStep[] = [];
    for (const token of lineSan) {
        const move = parseSan(cursor, token);
        if (!move) {
            return { ok: false };
        }
        const san = makeSan(cursor, move);
        cursor.play(move);
        steps.push({
            san,
            move,
            fenAfter: normalizeFen(makeFen(cursor.toSetup())),
        });
    }
    return { ok: true, steps };
}

/**
 * Formats a SAN line anchored to `positionFen`'s side to move and fullmove number (e.g. Black to
 * move at move 15 starts `15... `).
 */
export function formatLessonLine(positionFen: string, lineSan: readonly string[]): string {
    if (lineSan.length === 0) return "";
    const parsed = parseFen(positionFen);
    if (parsed.isErr) {
        return lineSan.join(" ");
    }

    const startHalfMoves =
        (parsed.value.fullmoves - 1) * 2 + (parsed.value.turn === "black" ? 1 : 0);
    return numberMoves(lineSan, startHalfMoves)
        .map((move) => formatNumberedMove(move))
        .join(" ");
}

function cleanHeaderValue(raw: string | null | undefined): string {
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
    const cleaned = out.trim();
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
    if (charCount(joined) <= NOTEBOOK_MAX_SOURCE_CHARS) {
        return joined;
    }
    return Array.from(joined).slice(0, NOTEBOOK_MAX_SOURCE_CHARS).join("").trim();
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

/**
 * Builds an analysis `TreeState` for opening a lesson on a new board tab (N3). Returns `null` if
 * the stored position no longer passes setup validation. If the stored line no longer replays,
 * the position still opens without the line.
 */
export function buildLessonAnalysisTree(
    entry: Pick<NotebookEntry, "positionFen" | "orientation" | "lineSan">,
): TreeState | null {
    if (!entry.positionFen) return null;
    const validated = validateLessonPosition(entry.positionFen);
    if (validated.status !== "ok") return null;

    const tree = defaultTree(validated.fen);
    tree.headers.orientation = entry.orientation === "black" ? "black" : "white";

    if (entry.lineSan.length > 0) {
        const replay = replayLessonLine(validated.position, entry.lineSan);
        if (replay.ok) {
            let parent = tree.root;
            for (const step of replay.steps) {
                const child: TreeNode = {
                    fen: step.fenAfter,
                    move: step.move,
                    san: step.san,
                    children: [],
                    score: null,
                    depth: null,
                    halfMoves: parent.halfMoves + 1,
                    shapes: [],
                    nags: [],
                    comment: "",
                };
                parent.children.push(child);
                parent = child;
            }
        }
    }

    return tree;
}

export type NotebookEntryGroup = {
    label: string | null;
    entries: NotebookEntry[];
};

export type GroupedNotebookEntries = {
    focused: NotebookEntry[];
    groups: NotebookEntryGroup[];
};

/**
 * Splits entries into focused principles (shown first under their own heading) and grouped cards
 * with ungrouped entries (`label === null`) first, preserving the native store's order within each
 * bucket.
 */
export function groupNotebookEntries(entries: readonly NotebookEntry[]): GroupedNotebookEntries {
    const focused: NotebookEntry[] = [];
    const ungrouped: NotebookEntry[] = [];
    const namedGroups = new Map<string, NotebookEntry[]>();

    for (const entry of entries) {
        if (entry.kind === "principle" && entry.inFocus && !entry.archived) {
            focused.push(entry);
            continue;
        }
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

    return { focused, groups };
}
