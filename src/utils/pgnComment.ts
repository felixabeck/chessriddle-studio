import { type Evaluation, parseComment } from "chessops/pgn";
import { extractPgnDrawings, PGN_COMMENT_COMMAND, type PgnDrawing } from "./drawings";
import {
    GAME_END_COMMAND,
    GAME_END_PROSE,
    KEEP_BOTH_COMMAND,
    MAX_POSITION_NAME_LENGTH,
    POSITION_NAME_COMMAND,
    REVIEW_MARK_COMMAND,
    type TreeNode,
} from "./treeReducer";

/** Drawings are extracted per entry before chessops parses the other modeled fields. */
const MODELED_COMMANDS = new Set(["eval", "clk"]);
/**
 * `++underline++` in comment Markdown: non-empty, on one line, without a nested `++`, and with
 * no whitespace just inside either delimiter, so chess prose such as `Qh7++ Kh8 Qg8++` stays
 * text. The notation reader and the Annotate editor both parse with it.
 */
export const COMMENT_UNDERLINE = /\+\+((?!\s)(?:(?!\+\+)[^\n])*?[^\s\n])\+\+/;

/** ChessBase's diagram marker inside a comment: "show a board of this position here". */
export const DIAGRAM_MARKER = "[#]";
const DIAGRAM_MARKER_PATTERN = /\s*\[#\]\s*/g;

/**
 * Lifts every diagram marker out of comment text. Each marker and the whitespace around it
 * becomes one space and the result is trimmed; text without a marker is returned untouched.
 */
export function extractDiagramMarker(comment: string): { text: string; diagram: boolean } {
    if (!comment.includes(DIAGRAM_MARKER)) return { text: comment, diagram: false };
    return { text: comment.replace(DIAGRAM_MARKER_PATTERN, " ").trim(), diagram: true };
}

export type SplitComment = {
    /** What a reader sees: the comment without any `[%…]` command. */
    text: string;
    /** Every command the tree does not model, verbatim, for writing back. Never longer than the
     *  comment it came from: the slices are concatenated with the whitespace they had. */
    commands: string;
    evaluation?: Evaluation;
    shapes: PgnDrawing[];
    clock?: number;
    gameEnds: NonNullable<TreeNode["gameEnd"]>[];
    /** The comment carried a diagram marker, which is not part of `text`. */
    diagram: boolean;
    /** The comment carried a Studio review mark (`[%crreview]`), never kept in `commands`. */
    reviewMark: boolean;
    /**
     * The first decodable `[%crname …]` of the comment, only when node marks are modeled and the
     * node has no name yet. Any other `crname` stays verbatim in `commands`, in source order.
     */
    positionName?: string;
    /** The comment carried `[%crkeep]`, only when node marks are modeled. */
    keepBoth: boolean;
};

export type SplitCommentOptions = {
    /** Lift `[%gameend …]` into `gameEnds` (a move, never the root). */
    modelGameEnd?: boolean;
    /** Lift `[%crname …]` and `[%crkeep]` (a move, never the root). */
    modelNodeMarks?: boolean;
    /** The node already holds a name: no `crname` is lifted, every one stays in `commands`. */
    named?: boolean;
};

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * A typed position name as stored: every run of whitespace (line breaks included) becomes one
 * space, the ends are trimmed, and unpaired surrogates, which no file can hold, are removed.
 * Empty means no name.
 */
export function normalizePositionName(name: string): string {
    return name.replace(LONE_SURROGATE, "").replace(/\s+/g, " ").trim();
}

/** A stored position name: non-empty, normalised and at most `MAX_POSITION_NAME_LENGTH` long. */
export function isValidPositionName(name: unknown): name is string {
    return (
        typeof name === "string" &&
        name !== "" &&
        name === normalizePositionName(name) &&
        [...name].length <= MAX_POSITION_NAME_LENGTH
    );
}

/**
 * Characters a name's command body cannot carry as they are: the escape itself, the brackets that
 * end a command (`]`) or a comment (`}`, stripped by the comment writer), their openers, the
 * whitespace the command grammar and line wrapping treat specially, and control characters.
 */
const NAME_ESCAPED_CHARACTER = /[%[\]{}\s\p{Cc}]/gu;
const NAME_BODY = /^(?:[^%[\]{}\s\p{Cc}]|%[0-9A-F]{2})+$/u;

/** Percent-encodes the characters of `NAME_ESCAPED_CHARACTER`; everything else stays readable. */
export function encodePositionName(name: string): string {
    return name.replace(NAME_ESCAPED_CHARACTER, (character) => encodeURIComponent(character));
}

/**
 * Reverses `encodePositionName`. Returns `undefined` unless `body` is exactly the encoding of a
 * valid name, so a body that decodes is always written back byte for byte.
 */
export function decodePositionName(body: string): string | undefined {
    if (!NAME_BODY.test(body)) return undefined;
    let name: string;
    try {
        name = decodeURIComponent(body);
    } catch {
        return undefined;
    }
    return isValidPositionName(name) && encodePositionName(name) === body ? name : undefined;
}

/**
 * The node marks a node writes into its comment, in writing order. They lead the node's verbatim
 * commands, so a second `crname` kept there is read back as the second one again. A name that is
 * not valid is not written.
 */
export function nodeMarkCommands(node: Pick<TreeNode, "positionName" | "keepBoth">): string[] {
    const marks: string[] = [];
    if (isValidPositionName(node.positionName)) {
        marks.push(`[%${POSITION_NAME_COMMAND} ${encodePositionName(node.positionName)}]`);
    }
    if (node.keepBoth) marks.push(`[%${KEEP_BOTH_COMMAND}]`);
    return marks;
}

/** A modeled command chessops accepts: parsing it alone leaves no text behind. */
function isWellFormedModeled(command: string): boolean {
    return parseComment(command).text === "";
}

/**
 * Splits one PGN comment into its prose and its embedded commands. Commands the tree does not
 * model (`%evp`, `%emt`, `%timestamp`, …) are kept verbatim so a save writes them back; a modeled
 * command chessops refuses as malformed is kept the same way rather than shown as prose. One pass
 * in source order, so the kept commands keep their order.
 *
 * `modelNodeMarks` lifts a decodable `[%crname …]` (unless the node is already `named`) and a
 * bare `[%crkeep]` out of the commands; without it (the root, or a reader that does not know the
 * node), both stay verbatim in `commands`, unlike `[%crreview]`, which is always lifted.
 */
export function splitPgnComment(
    comment: string,
    { modelGameEnd = false, modelNodeMarks = false, named = false }: SplitCommentOptions = {},
): SplitComment {
    const drawings = extractPgnDrawings(comment);
    const commands: string[] = [];
    const gameEnds: SplitComment["gameEnds"] = [];
    let reviewMark = false;
    let positionName: string | undefined;
    let keepBoth = false;
    const marker = extractDiagramMarker(drawings.text);
    const rest = marker.text.replace(PGN_COMMENT_COMMAND, (match, name: string, body?: string) => {
        if (modelGameEnd && name === GAME_END_COMMAND) {
            const termination = body?.trim();
            gameEnds.push(termination ? { termination } : {});
            return " ";
        }
        if (name === REVIEW_MARK_COMMAND) {
            reviewMark = true;
            return " ";
        }
        if (modelNodeMarks && name === KEEP_BOTH_COMMAND && body === undefined) {
            keepBoth = true;
            return " ";
        }
        if (
            modelNodeMarks &&
            !named &&
            name === POSITION_NAME_COMMAND &&
            positionName === undefined &&
            body !== undefined
        ) {
            const decoded = decodePositionName(body.slice(1));
            if (decoded !== undefined) {
                positionName = decoded;
                return " ";
            }
        }
        if (MODELED_COMMANDS.has(name) && isWellFormedModeled(match.trim())) return match;
        commands.push(match);
        return " ";
    });
    const parsed = parseComment(rest);
    return {
        text: gameEnds.length > 0 && parsed.text.trim() === GAME_END_PROSE ? "" : parsed.text,
        commands: commands.join("").trim(),
        evaluation: parsed.evaluation,
        shapes: drawings.shapes,
        clock: parsed.clock,
        gameEnds,
        diagram: marker.diagram,
        reviewMark,
        ...(positionName !== undefined ? { positionName } : {}),
        keepBoth,
    };
}

/** Every embedded command and diagram marker; a match may carry one adjacent space. */
const KEPT_COMMENT_MARKUP = new RegExp(
    `${PGN_COMMENT_COMMAND.source}|${DIAGRAM_MARKER.replace(/[[\]]/g, "\\$&")}`,
    "g",
);

/**
 * Replaces the prose of a verbatim PGN comment and keeps everything else it carries: each
 * embedded command and diagram marker stays, in its order, in front of the new prose. Reading the
 * result with `splitPgnComment` gives back `text` (trimmed). Empty when nothing is left.
 */
export function replacePgnCommentText(comment: string, text: string): string {
    const kept = (comment.match(KEPT_COMMENT_MARKUP) ?? []).map((part) => part.trim());
    return [...kept, text.trim()].filter((part) => part !== "").join(" ");
}
