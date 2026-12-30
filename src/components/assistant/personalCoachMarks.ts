import type { PersonalSegment } from "@/bindings";
import { REPERTOIRE_MARK_PREFIX } from "@/utils/coach/repertoireLinks";
import { STUDIO_MARK_PREFIX } from "@/utils/coach/studioMarks";

/** What the inside of a mark of the Coach starts with that is no line (`answer.rs`). */
const GAME_MARK_PREFIX = "game:";
const PUZZLE_MARK_PREFIX = "puzzle:";
/** Marks that name no words: nothing of them is shown until they are resolved. */
const LINK_PREFIXES = [
    GAME_MARK_PREFIX,
    PUZZLE_MARK_PREFIX,
    REPERTOIRE_MARK_PREFIX,
    STUDIO_MARK_PREFIX,
];
const MOVE_MARK_PREFIX = "move:";
/** What a line starts with that begins at another position of the game (`START_PREFIX`). */
const START_PREFIX = "at:";

/**
 * The longest unclosed `[[` at the very end that is taken for a mark still being written: room for
 * the longest line with its move numbers. A longer one is no mark.
 */
export const MAX_STARTED_MARK_CHARS = 600;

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

/** The marks of a running answer the native side has resolved so far, by the text inside them. */
export type ResolvedMarks = ReadonlyMap<string, PersonalSegment>;

const NO_MARKS: ResolvedMarks = new Map();

/** What a mark that is not resolved shows: the words it names, or nothing. */
function markWords(written: string): string {
    if (LINK_PREFIXES.some((prefix) => written.startsWith(prefix))) return "";
    if (written.startsWith(MOVE_MARK_PREFIX)) {
        return withoutGame(written.slice(MOVE_MARK_PREFIX.length)).trim();
    }
    if (written.startsWith(START_PREFIX)) {
        return withoutGame(written.slice(START_PREFIX.length))
            .replaceAll("|", " ")
            .trim()
            .replace(/\s+/g, " ");
    }
    return written;
}

/**
 * Drops the emphasis right around a move button, as the finished answer does
 * (`without_emphasis_around_moves` in `personal_game_moves.rs`).
 */
function withoutEmphasisAroundMoves(segments: PersonalSegment[]): PersonalSegment[] {
    segments.forEach((segment, index) => {
        const before = segments[index - 1];
        const after = segments[index + 1];
        if (segment.type !== "gameMove" || before?.type !== "text" || after?.type !== "text") {
            return;
        }
        const mark = ["**", "*"].find(
            (mark) => before.text.endsWith(mark) && after.text.startsWith(mark),
        );
        if (!mark) return;
        before.text = before.text.slice(0, -mark.length);
        after.text = after.text.slice(mark.length);
    });
    return segments.filter((segment) => segment.type !== "text" || segment.text !== "");
}

/**
 * Text of the personal Coach as it is shown while it is written, in the form the finished answer
 * will have, so that finishing changes as little as possible: a mark in `marks` is what the native
 * side made of it, any other one its words, and a mark that is still being written is hidden.
 */
export function streamedSegments(text: string, marks = NO_MARKS): PersonalSegment[] {
    const segments: PersonalSegment[] = [];
    let prose = "";
    let rest = text;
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
        const resolved = marks.get(written);
        if (resolved) {
            endProse();
            segments.push(resolved);
        } else {
            prose += markWords(written);
        }
    }
    prose += withoutStartedMark(rest);
    endProse();
    return withoutEmphasisAroundMoves(segments);
}

/**
 * What a stopped or failed answer keeps of the marks that were resolved while it was written, or
 * `undefined` when there were none: such an answer shows its text.
 */
export function stoppedSegments(
    text: string,
    marks: ResolvedMarks | undefined,
): PersonalSegment[] | undefined {
    const segments = streamedSegments(text, marks);
    return segments.some((segment) => segment.type !== "text") ? segments : undefined;
}

/**
 * The text of a cancelled or failed answer without its marks, when none of them was resolved. Only what is shown changes; the
 * stored text keeps its marks.
 */
export function withoutCoachMarks(text: string): string {
    return streamedSegments(text)
        .map((segment) => (segment.type === "text" ? segment.text : ""))
        .join("");
}
