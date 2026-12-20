import { makeSanAndPlay, parseSan } from "chessops/san";
import type { PersonalSegment } from "@/bindings";
import { positionFromFen } from "@/utils/chessops";
import { REPERTOIRE_MARK_PREFIX } from "@/utils/coach/repertoireLinks";

/** What the inside of a mark of the Coach starts with that is no line (`answer.rs`). */
const GAME_MARK_PREFIX = "game:";
const PUZZLE_MARK_PREFIX = "puzzle:";
/** Marks that name no words: nothing of them is shown until the answer is finished. */
const LINK_PREFIXES = [GAME_MARK_PREFIX, PUZZLE_MARK_PREFIX, REPERTOIRE_MARK_PREFIX];
const MOVE_MARK_PREFIX = "move:";
/** What a line starts with that begins at another position of the game (`START_PREFIX`). */
const START_PREFIX = "at:";

/**
 * The longest unclosed `[[` at the very end that is taken for a mark still being written: room for
 * the longest line with its move numbers. A longer one is no mark.
 */
export const MAX_STARTED_MARK_CHARS = 600;

/** The longest line, in half-moves (`MAX_LINE_PLIES` in `lines.rs`). */
const MAX_LINE_PLIES = 40;

/** The most lines an answer shows as lines (`MAX_ANSWER_LINES` in `answer.rs`). */
const MAX_ANSWER_LINES = 80;

/** Hides a mark still being written at the very end, its first bracket included. */
function withoutStartedMark(rest: string): string {
    // A mark never spans lines, so only the last one can hold it.
    const open = rest.indexOf("[[", rest.lastIndexOf("\n") + 1);
    if (open < 0) return rest.endsWith("[") ? rest.slice(0, -1) : rest;
    return rest.length - open <= MAX_STARTED_MARK_CHARS ? rest.slice(0, open) : rest;
}

/** The longest move number a mark may carry (`MAX_MOVE_NUMBER_DIGITS`), with its dots. */
const NUMBERED = /^\s*\d{1,4}(?:\.|…)/;

/**
 * What a move or line mark names without the game it is from (`split_game` in `answer_games.rs`):
 * the identifier before the first colon that a move number follows.
 */
function withoutGame(named: string): string {
    if (NUMBERED.test(named)) return named;
    for (let colon = named.indexOf(":"); colon >= 0; colon = named.indexOf(":", colon + 1)) {
        const rest = named.slice(colon + 1);
        if (NUMBERED.test(rest)) return rest;
    }
    return named;
}

/** The moves written in a line mark, read as `move_tokens` in `lines.rs` reads them. */
function moveTokens(written: string): string[] {
    return written.split(/\s+/).flatMap((word) => {
        const bare = word.replace(/[!?,;]+$/, "");
        if (["1-0", "0-1", "1/2-1/2", "*"].includes(bare)) return [];
        const move = bare.replace(/^\d*[.…]+|^\d+$/, "");
        if (move === "") return [];
        return [move.startsWith("0-0") ? move.replaceAll("0", "O") : move];
    });
}

/** The line `written` names from `fen`, or `null` when one of its moves is not legal there. */
function legalLine(written: string, fen: string): string[] | null {
    const tokens = moveTokens(written);
    const [position] = positionFromFen(fen);
    if (!position || tokens.length === 0 || tokens.length > MAX_LINE_PLIES) return null;
    const line: string[] = [];
    for (const token of tokens) {
        const move = parseSan(position, token);
        if (!move) return null;
        line.push(makeSanAndPlay(position, move));
    }
    return line;
}

/**
 * Text of the personal Coach as it is shown while it is written, in the form the finished answer
 * will have (`Answer::parse`), so that finishing changes as little as possible: a line that is
 * legal from `fen` is a line, any other bracket its words, a move mark the move it names, not yet
 * clickable, and a game, puzzle or repertoire mark nothing. A line that starts elsewhere in the game (`at:`) is its words
 * until the answer is checked: only the native side knows the position. A mark that is still being written is hidden. Without `fen`
 * (no board) there are no lines.
 */
export function streamedSegments(text: string, fen?: string): PersonalSegment[] {
    const segments: PersonalSegment[] = [];
    let prose = "";
    let rest = text;
    let lines = 0;
    const endProse = () => {
        if (prose) segments.push({ type: "text", text: prose });
        prose = "";
    };
    for (;;) {
        const open = rest.indexOf("[[");
        const close = open < 0 ? -1 : rest.indexOf("]]", open + 2);
        if (close < 0) break;
        prose += rest.slice(0, open);
        const written = rest.slice(open + 2, close);
        rest = rest.slice(close + 2);
        if (LINK_PREFIXES.some((prefix) => written.startsWith(prefix))) continue;
        if (written.startsWith(MOVE_MARK_PREFIX)) {
            prose += withoutGame(written.slice(MOVE_MARK_PREFIX.length)).trim();
            continue;
        }
        if (written.startsWith(START_PREFIX)) {
            prose += withoutGame(written.slice(START_PREFIX.length))
                .replaceAll("|", " ")
                .trim()
                .replace(/\s+/g, " ");
            continue;
        }
        const san = fen && lines < MAX_ANSWER_LINES ? legalLine(written, fen) : null;
        if (!san) {
            prose += written;
            continue;
        }
        endProse();
        lines += 1;
        // The engine moves belong to the checked answer; nothing here reads them.
        segments.push({ type: "line", san, uci: [], startFen: null });
    }
    prose += withoutStartedMark(rest);
    endProse();
    return segments;
}

/**
 * The text of a cancelled or failed answer without its marks. Only what is shown changes; the
 * stored text keeps its marks.
 */
export function withoutCoachMarks(text: string): string {
    return streamedSegments(text)
        .map((segment) => (segment.type === "text" ? segment.text : ""))
        .join("");
}
