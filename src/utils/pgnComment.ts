import { type Evaluation, isPawns, parseComment } from "chessops/pgn";
import type { ScoreValue } from "@/bindings";
import { extractPgnDrawings, PGN_COMMENT_COMMAND, type PgnDrawing } from "./drawings";
import {
    COACH_COMMENT_COMMAND,
    COACH_LINE_COMMAND,
    FOLDER_COMMAND,
    GAME_END_COMMAND,
    GAME_END_PROSE,
    KEEP_BOTH_COMMAND,
    MAIN_FOLDER,
    MAX_COACH_COMMENT_BYTES,
    MAX_POSITION_NAME_LENGTH,
    MAX_POSITION_ORDER,
    PAUSE_COMMAND,
    POSITION_NAME_COMMAND,
    POSITION_ORDER_COMMAND,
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

/** A `[%eval]` as the tree stores it: centipawns or a mate, White's view, with its depth if given. */
export type CommentEvaluation = { score: ScoreValue; depth: number | null };

export type SplitComment = {
    /** What a reader sees: the comment without any `[%…]` command. */
    text: string;
    /** Every command the tree does not model, verbatim, for writing back. Never longer than the
     *  comment it came from: the slices are concatenated with the whitespace they had. */
    commands: string;
    evaluation?: CommentEvaluation;
    shapes: PgnDrawing[];
    clock?: number;
    gameEnds: NonNullable<TreeNode["gameEnd"]>[];
    /** The comment carried a diagram marker, which is not part of `text`. */
    diagram: boolean;
    /**
     * The comment carried a mark that was lifted and dropped: the retired `[%crreview]` anywhere,
     * a bare `[%crkeep]` where node marks are modeled, a redundant well-formed `[%crorder …]`
     * (a second one, or one on a node without a name), or a redundant readable `[%crfolder …]`.
     * None sets anything.
     */
    droppedMarks: boolean;
    /**
     * The first decodable `[%crname …]` of the comment, only when node marks are modeled and the
     * node has no name yet. Any other `crname` stays verbatim in `commands`, in source order.
     */
    positionName?: string;
    /**
     * The first well-formed `[%crorder …]` of the comment, only when node marks are modeled, the
     * node has no rank yet, and it is named (`named`) or this comment names it. Every other
     * well-formed `crorder` is dropped (`droppedMarks`); a malformed one stays verbatim in
     * `commands`.
     */
    positionOrder?: number;
    /**
     * The first readable `[%crfolder …]` of the comment (a folder name, or `MAIN_FOLDER` for a bare
     * one), only when node marks are modeled and the node holds no folder yet. Every other readable
     * one is dropped (`droppedMarks`); an unreadable one stays verbatim in `commands`.
     */
    folder?: string;
    /** The first decodable `[%crcoach …]`, only when node marks are modeled and none is held. */
    coachComment?: string;
    /** A bare `[%crcoachline]`, only when node marks are modeled on a variation's first move. */
    coachLine?: true;
    /** A bare `[%crpause]`, only when node marks are modeled; repeated ones count as one. */
    trainingPaused?: true;
};

export type SplitCommentOptions = {
    /** Lift `[%gameend …]` into `gameEnds` (a move, never the root). */
    modelGameEnd?: boolean;
    /**
     * Lift `[%crname …]`, `[%crorder …]` beside a name, `[%crfolder …]` and `[%crcoach …]`, a bare `[%crcoachline]`
     * on a variation's first move, and drop a bare `[%crkeep]` and redundant ranks (a move, never
     * the root); a redundant readable `[%crfolder …]` is dropped as well. A bare `[%crpause]` is
     * lifted.
     */
    modelNodeMarks?: boolean;
    /** The node already holds a name: no `crname` is lifted, every one stays in `commands`. */
    named?: boolean;
    /** The node already holds a rank: no `crorder` is lifted; well-formed ones are dropped. */
    ordered?: boolean;
    /** The node already holds a folder: no `crfolder` is lifted; readable ones are dropped. */
    foldered?: boolean;
    /** The node already holds a Coach comment: no `crcoach` is lifted. */
    coached?: boolean;
    /** The node opens a variation: a bare `crcoachline` is lifted (elsewhere it stays verbatim). */
    variationStart?: boolean;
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

/** A stored rank of a named position: an integer from 1 to `MAX_POSITION_ORDER`. */
export function isValidPositionOrder(order: unknown): order is number {
    return (
        Number.isInteger(order) && (order as number) >= 1 && (order as number) <= MAX_POSITION_ORDER
    );
}

/**
 * The rank a `crorder` command body holds (the text after its separating space): a decimal number
 * without a leading zero within `MAX_POSITION_ORDER`. `undefined` for anything else, so a body
 * that reads is always written back byte for byte.
 */
export function decodePositionOrder(body: string): number | undefined {
    if (!/^[1-9][0-9]*$/.test(body)) return undefined;
    const order = Number(body);
    return isValidPositionOrder(order) ? order : undefined;
}

/**
 * A folder name as stored: a valid position name (normalised, 1 to `MAX_POSITION_NAME_LENGTH`
 * characters) that is not "Main" in any letter case, the name the Folders view gives the lines
 * without a folder.
 */
export function isValidFolderName(name: unknown): name is string {
    return isValidPositionName(name) && name.toLowerCase() !== "main";
}

/** A stored folder mark: a folder name, or `MAIN_FOLDER` (a bare `[%crfolder]`). */
export function isValidFolderMark(mark: unknown): mark is string {
    return mark === MAIN_FOLDER || isValidFolderName(mark);
}

/**
 * The folder name a `crfolder` command body holds (the text after its separating space; a bare
 * command is the Main mark and has none): `undefined` unless it is the encoding of a valid folder
 * name, so a body that reads is always written back byte for byte.
 */
export function decodeFolderName(body: string): string | undefined {
    const name = decodePositionName(body);
    return isValidFolderName(name) ? name : undefined;
}

/** The PGN command of a valid folder mark. */
function folderMarkCommand(mark: string): string {
    return mark === MAIN_FOLDER
        ? `[%${FOLDER_COMMAND}]`
        : `[%${FOLDER_COMMAND} ${encodePositionName(mark)}]`;
}

/**
 * A Coach comment as stored, as `normalize_coach_comment` in `game_comment_edit.rs` makes it: line
 * breaks become LF, each line is trimmed and its runs of spaces collapse, blank lines at either
 * end go. `undefined` when nothing is left or it is longer than `MAX_COACH_COMMENT_BYTES`.
 */
export function normalizeCoachComment(text: string): string | undefined {
    const normalized = text
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((line) =>
            line.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, "").replace(/ +/g, " "),
        )
        .join("\n")
        .replace(/^\n+|\n+$/g, "");
    if (
        normalized === "" ||
        new TextEncoder().encode(normalized).length > MAX_COACH_COMMENT_BYTES
    ) {
        return undefined;
    }
    return normalized;
}

/** Characters a Coach comment's command body cannot carry as they are. */
const COACH_ESCAPED_CHARACTER = /[%[\]{}\p{Cc}]/gu;

/** The command body of a normalised Coach comment: escaped characters as upper-case `%XX`. */
export function encodeCoachComment(text: string): string {
    return text.replace(COACH_ESCAPED_CHARACTER, (character) => encodeURIComponent(character));
}

/**
 * Reverses `encodeCoachComment`. `undefined` unless `body` is exactly the encoding of a valid
 * normalised comment, so a body that decodes is always written back byte for byte.
 */
export function decodeCoachComment(body: string): string | undefined {
    if (/%(?![0-9A-F]{2})/.test(body)) return undefined;
    let text: string;
    try {
        text = decodeURIComponent(body);
    } catch {
        return undefined;
    }
    return normalizeCoachComment(text) === text && encodeCoachComment(text) === body
        ? text
        : undefined;
}

/** A stored Coach comment: normalised, non-empty and within `MAX_COACH_COMMENT_BYTES`. */
export function isValidCoachComment(text: unknown): text is string {
    return typeof text === "string" && normalizeCoachComment(text) === text;
}

/**
 * The node marks a node writes into its comment, in writing order: its name and its rank beside
 * it, its folder, the training pause, the Coach's comment, and the Coach line mark when `variationStart`. They lead the node's verbatim commands, so a
 * second `crname` or `crcoach` kept there is read back as the second one again. An invalid name
 * or Coach comment is not written.
 */
export function nodeMarkCommands(
    node: Pick<
        TreeNode,
        | "positionName"
        | "positionOrder"
        | "folder"
        | "trainingPaused"
        | "coachComment"
        | "coachLine"
    >,
    { variationStart = false }: { variationStart?: boolean } = {},
): string[] {
    const marks: string[] = [];
    if (isValidPositionName(node.positionName)) {
        marks.push(`[%${POSITION_NAME_COMMAND} ${encodePositionName(node.positionName)}]`);
        // A rank only stands beside a name: an unnamed node's rank is not written.
        if (isValidPositionOrder(node.positionOrder)) {
            marks.push(`[%${POSITION_ORDER_COMMAND} ${node.positionOrder}]`);
        }
    }
    if (isValidFolderMark(node.folder)) marks.push(folderMarkCommand(node.folder));
    if (node.trainingPaused) marks.push(`[%${PAUSE_COMMAND}]`);
    if (isValidCoachComment(node.coachComment)) {
        marks.push(`[%${COACH_COMMENT_COMMAND} ${encodeCoachComment(node.coachComment)}]`);
    }
    // Only a move written as a variation's first move carries the mark, so no derived line (an
    // excerpt, a path export) can carry it onto a main line.
    if (node.coachLine === true && variationStart) marks.push(`[%${COACH_LINE_COMMAND}]`);
    return marks;
}

/** ChessBase's evaluation: a whole number with a depth. With a depth, Lichess and Studio write decimals. */
const CHESSBASE_EVAL = /^\[%eval\s([+-]?\d+),\d+\]$/;
/** ChessBase writes a mate in n as this number minus n, with the sign of the winning side; the
 *  number itself, or a larger one, states no score. */
const CHESSBASE_MATE = 32767;
/** The lowest magnitude read as a mate; below it the number is centipawns. */
const CHESSBASE_MATE_MIN = 32000;

/**
 * The score of one well-formed `[%eval …]`, which chessops read as `evaluation`. A whole number with a depth is ChessBase's spelling and
 * counts centipawns; every other number counts pawns. `undefined` when it states no score:
 * ChessBase writes -32767 in won and in drawn games alike.
 */
function readEvaluation(command: string, evaluation: Evaluation): CommentEvaluation | undefined {
    const depth = evaluation.depth ?? null;
    if (!isPawns(evaluation)) return { score: { type: "mate", value: evaluation.mate }, depth };
    const chessBase = CHESSBASE_EVAL.exec(command);
    if (!chessBase) {
        return { score: { type: "cp", value: Math.round(evaluation.pawns * 100) }, depth };
    }
    const value = Number(chessBase[1]);
    const size = Math.abs(value);
    if (size >= CHESSBASE_MATE) return undefined;
    if (size < CHESSBASE_MATE_MIN) return { score: { type: "cp", value }, depth };
    return { score: { type: "mate", value: Math.sign(value) * (CHESSBASE_MATE - size) }, depth };
}

/**
 * Splits one PGN comment into its prose and its embedded commands. Commands the tree does not
 * model (`%evp`, `%emt`, `%timestamp`, …) are kept verbatim so a save writes them back; a modeled
 * command chessops refuses as malformed, or an evaluation that states no score, is kept the same
 * way rather than shown as prose. One pass in source order, so the kept commands keep their order.
 *
 * `modelNodeMarks` lifts a decodable `[%crname …]` (unless the node is already `named`), the
 * first well-formed `[%crorder …]` when the node is or becomes named (unless already `ordered`;
 * other well-formed ranks are dropped), the first readable `[%crfolder …]` (unless already
 * `foldered`; other readable ones are dropped), a decodable `[%crcoach …]` (unless already `coached`), a bare `[%crpause]`, a bare `[%crcoachline]` where the node is
 * a `variationStart`, and drops a bare `[%crkeep]`; without it (the root, or a reader that does
 * not know the node), all of them stay verbatim in `commands`. The retired `[%crreview]` is always dropped. Dropped marks set nothing
 * (`droppedMarks` only tells a migration that the commands changed).
 */
export function splitPgnComment(
    comment: string,
    {
        modelGameEnd = false,
        modelNodeMarks = false,
        named = false,
        ordered = false,
        foldered = false,
        coached = false,
        variationStart = false,
    }: SplitCommentOptions = {},
): SplitComment {
    const drawings = extractPgnDrawings(comment);
    const commands: string[] = [];
    const gameEnds: SplitComment["gameEnds"] = [];
    let droppedMarks = false;
    let positionName: string | undefined;
    let positionOrder: number | undefined;
    let folder: string | undefined;
    // The comment's first well-formed rank; it counts once the pass shows the node is named.
    let pendingOrder: number | undefined;
    let coachComment: string | undefined;
    let coachLine = false;
    let trainingPaused = false;
    let evaluation: CommentEvaluation | undefined;
    const marker = extractDiagramMarker(drawings.text);
    const rest = marker.text.replace(PGN_COMMENT_COMMAND, (match, name: string, body?: string) => {
        if (modelGameEnd && name === GAME_END_COMMAND) {
            const termination = body?.trim();
            gameEnds.push(termination ? { termination } : {});
            return " ";
        }
        if (
            name === REVIEW_MARK_COMMAND ||
            (modelNodeMarks && name === KEEP_BOTH_COMMAND && body === undefined)
        ) {
            droppedMarks = true;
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
        if (modelNodeMarks && name === POSITION_ORDER_COMMAND && body?.startsWith(" ")) {
            const decoded = decodePositionOrder(body.slice(1));
            if (decoded !== undefined) {
                // The first one ranks a named node; any other well-formed rank is redundant and
                // dropped, so a kept copy can never become the rank of a name given later.
                if (!ordered && pendingOrder === undefined) pendingOrder = decoded;
                else droppedMarks = true;
                return " ";
            }
        }
        if (modelNodeMarks && name === FOLDER_COMMAND) {
            const decoded =
                body === undefined
                    ? MAIN_FOLDER
                    : body.startsWith(" ")
                      ? decodeFolderName(body.slice(1))
                      : undefined;
            if (decoded !== undefined) {
                // The first one is the node's folder; any other readable one is redundant and
                // dropped, so a kept copy can never become the folder once the first is changed.
                if (!foldered && folder === undefined) folder = decoded;
                else droppedMarks = true;
                return " ";
            }
        }
        if (
            modelNodeMarks &&
            !coached &&
            name === COACH_COMMENT_COMMAND &&
            coachComment === undefined &&
            body?.startsWith(" ")
        ) {
            // Exactly one space after the name, as `game_comment_edit.rs` reads it.
            const decoded = decodeCoachComment(body.slice(1));
            if (decoded !== undefined) {
                coachComment = decoded;
                return " ";
            }
        }
        if (modelNodeMarks && name === PAUSE_COMMAND && body === undefined) {
            trainingPaused = true;
            return " ";
        }
        if (modelNodeMarks && variationStart && name === COACH_LINE_COMMAND && body === undefined) {
            coachLine = true;
            return " ";
        }
        if (MODELED_COMMANDS.has(name)) {
            const command = match.trim();
            const single = parseComment(command);
            // A command chessops accepts leaves no text behind when it is parsed alone.
            if (single.text === "") {
                if (!single.evaluation) return match;
                const read = readEvaluation(command, single.evaluation);
                if (read) {
                    evaluation = read;
                    return match;
                }
            }
        }
        commands.push(match);
        return " ";
    });
    if (pendingOrder !== undefined) {
        if (named || positionName !== undefined) positionOrder = pendingOrder;
        else droppedMarks = true;
    }
    const parsed = parseComment(rest);
    return {
        text: gameEnds.length > 0 && parsed.text.trim() === GAME_END_PROSE ? "" : parsed.text,
        commands: commands.join("").trim(),
        evaluation,
        shapes: drawings.shapes,
        clock: parsed.clock,
        gameEnds,
        diagram: marker.diagram,
        droppedMarks,
        ...(positionName !== undefined ? { positionName } : {}),
        ...(positionOrder !== undefined ? { positionOrder } : {}),
        ...(folder !== undefined ? { folder } : {}),
        ...(coachComment !== undefined ? { coachComment } : {}),
        ...(coachLine ? { coachLine: true as const } : {}),
        ...(trainingPaused ? { trainingPaused: true as const } : {}),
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
