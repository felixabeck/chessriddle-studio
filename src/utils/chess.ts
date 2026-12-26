import { cancellationError, tauri } from "@/platform/tauri";
import { normalizeError } from "@/platform/errors";
import { isAbsentHeader } from "@/state/gameSignature";
import {
    charToRole,
    type Color,
    makeSquare,
    makeUci,
    type Move,
    parseSquare,
    parseUci,
    type Role,
} from "chessops";
import { type Chess, normalizeMove } from "chessops/chess";
import { INITIAL_FEN, makeFen, parseFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import { match } from "ts-pattern";
import type { FileWorkspaceHandle, Outcome, Token } from "@/bindings";
import {
    type BasicAnnotation,
    isBasicAnnotation,
    isNagCode,
    nagGlyph,
    sortedNags,
} from "./annotation";
import { parseSanOrUci, positionFromFen } from "./chessops";
import { makePgnDrawings, PGN_COMMENT_COMMAND, toDrawShape } from "./drawings";
import { harmonicMean, mean } from "./misc";
import {
    ENGLISH_PIECE_LETTERS,
    type MoveNotationType,
    type PieceLetters,
    readPawnSan,
    readPieceSan,
} from "./moveNotation";
import { type GamePhases, getGamePhases } from "./phase";
import {
    DIAGRAM_MARKER,
    isValidCoachComment,
    nodeMarkCommands,
    splitPgnComment,
} from "./pgnComment";
import {
    formatScore,
    getAccuracy,
    getCPLoss,
    getWinChance,
    INITIAL_SCORE,
    normalizeScore,
} from "./score";
import {
    createNode,
    applyGameEndLoadDefault,
    defaultTree,
    GAME_END_COMMAND,
    GAME_END_PROSE,
    getEffectiveGameEnd,
    getEffectiveTermination,
    getResolvedPathLength,
    normalizeFen,
    sanitizeGameEndTermination,
    savedAnalysis,
    type FideNames,
    treeIterator,
    treeIteratorPlayedLine,
    type GameHeaders,
    type TreeNode,
    type TreeState,
} from "./treeReducer";

const MAX_START_PATH_LENGTH = 512;

// copied from chessops
export const makeClk = (seconds: number): string => {
    let s = Math.max(0, seconds);
    const hours = Math.floor(s / 3600);
    const minutes = Math.floor((s % 3600) / 60);
    s = (s % 3600) % 60;
    return `${hours}:${minutes.toString().padStart(2, "0")}:${s.toLocaleString("en", {
        minimumIntegerDigits: 2,
        maximumFractionDigits: 3,
    })}`;
};

function safeComment(text: string): string {
    return text.replace(/\}/g, "");
}

/**
 * How a written PGN carries the Coach's comments and line marks: as stored (`[%crcoach]` and
 * `[%crcoachline]`), readable for the Coach (`Coach: <text>` after the player's comment, no line
 * mark), or left out (where only the player's own words are collected).
 */
export type CoachMarks = "stored" | "readable" | "omit";

export function getMoveText(
    tree: TreeNode,
    opt: {
        glyphs: boolean;
        comments: boolean;
        extraMarkups: boolean;
        isFirst?: boolean;
        /** The move is written as a variation's first move: only then a Coach line mark goes. */
        variationStart?: boolean;
        omitGameEnd?: boolean;
        coachMarks?: CoachMarks;
        /** Writes arrows and square marks also without `extraMarkups`. */
        drawings?: boolean;
    },
): string {
    const isBlack = tree.halfMoves % 2 === 0;
    const moveNumber = Math.ceil(tree.halfMoves / 2);
    let moveText = "";

    // Verbatim except for closing braces, which PGN comments cannot contain: it may hold
    // commands as well as prose, and neither is modeled on the tree.
    if (tree.startingComment && opt.comments) {
        moveText += `{${safeComment(tree.startingComment)}} `;
    }

    if (tree.san) {
        if (isBlack) {
            if (opt.isFirst) {
                moveText += `${moveNumber}... `;
            }
        } else {
            moveText += `${moveNumber}. `;
        }
        moveText += tree.san;
        if (opt.glyphs) {
            for (const [index, code] of sortedNags(savedAnalysis(tree).nags).entries()) {
                const glyph = nagGlyph(code);
                moveText += index === 0 && glyph && isBasicAnnotation(glyph) ? glyph : ` $${code}`;
            }
        }
        moveText += " ";
    }

    if (opt.comments || opt.extraMarkups || opt.drawings) {
        let content = "{";

        if (opt.extraMarkups) {
            const evaluation = formatPgnEval(tree);
            if (evaluation) content += `[%eval ${evaluation}] `;
            if (tree.clock !== undefined) {
                content += `[%clk ${makeClk(tree.clock)}] `;
            }
        }

        if ((opt.extraMarkups || opt.drawings) && tree.shapes.length > 0) {
            content += makePgnDrawings(tree.shapes);
        }

        // The node's name, rank, folder and Coach marks lead its verbatim commands, so a further `crname`
        // or `crcoach` kept there is read back as the further one again.
        const coachMarks = opt.coachMarks ?? "stored";
        const nodeMarks = opt.comments
            ? nodeMarkCommands(
                  coachMarks === "stored"
                      ? tree
                      : {
                            positionName: tree.positionName,
                            positionOrder: tree.positionOrder,
                            folder: tree.folder,
                        },
                  { variationStart: opt.variationStart },
              )
            : [];
        if (nodeMarks.length > 0) {
            content += `${nodeMarks.join(" ")} `;
        }

        // They were part of the comment text before the tree modeled them, so they travel with the
        // comments: an "Update" from a PGN shown without extra markups must not drop them.
        if (opt.comments && tree.commands) {
            content += `${safeComment(tree.commands)} `;
        }

        // The marker leads the prose: the diagram is shown above its comment.
        if (opt.comments && tree.diagram) {
            const separated = content.endsWith("{") || content.endsWith(" ");
            content += `${separated ? "" : " "}${DIAGRAM_MARKER}${tree.comment !== "" ? " " : ""}`;
        }

        if (opt.comments && tree.comment !== "") {
            content += safeComment(tree.comment);
        }

        // Read by the Coach: its own comment after the player's, named, as plain prose.
        if (opt.comments && coachMarks === "readable" && isValidCoachComment(tree.coachComment)) {
            const separated = content.endsWith("{") || content.endsWith(" ");
            content += `${separated ? "" : " "}Coach: ${safeComment(tree.coachComment)}`;
        }
        content += "} ";

        if (content !== "{} ") {
            moveText += content;
        }
    }
    if (opt.comments && tree.san && tree.gameEnd && !opt.omitGameEnd) {
        const termination = sanitizeGameEndTermination(tree.gameEnd.termination ?? "");
        moveText += `{[%${GAME_END_COMMAND}${termination ? ` ${termination}` : ""}] ${GAME_END_PROSE}} `;
    }
    return moveText;
}

export function getLastMainlinePosition(root: TreeNode): number[] {
    const position = [];
    for (let node = root; node.children.length > 0; node = node.children[0]) {
        position.push(0);
    }
    return position;
}

/** A line of moves as one text: its root FEN and its moves. */
export function reportRootFingerprint(fen: string, moves: string[]): string {
    return `${fen}\u0000${moves.join("\u0000")}`;
}

/** The identity of a game for a report: its root FEN and played moves (`getPlayedLine`). */
export function reportFingerprint(root: TreeNode): string {
    return reportRootFingerprint(root.fen, getPlayedLine(root));
}

export function getMainLine(root: TreeNode): string[] {
    return getVariationLine(root, getLastMainlinePosition(root));
}

/** The path of the last move of the game as it was played (`treeIteratorPlayedLine`). */
export function getLastPlayedPosition(root: TreeNode): number[] {
    return getEffectiveGameEnd(root)?.position ?? getLastMainlinePosition(root);
}

/** The moves a report covers: the main line without moves added after the game's end. */
export function getPlayedLine(root: TreeNode): string[] {
    return getVariationLine(root, getLastPlayedPosition(root));
}

export function uciNormalize(chess: Chess, move: Move) {
    const frcMove = normalizeMove(chess, move);
    return makeUci(frcMove);
}

// Advance the supplied position through the legal prefix, keeping UCI and SAN index-aligned.
export function replayUciMoves(pos: Chess, moves: readonly string[]) {
    const uciMoves: string[] = [];
    const sanMoves: string[] = [];
    for (const uci of moves) {
        const move = parseUci(uci);
        if (!move || !pos.isLegal(move)) break;
        uciMoves.push(uciNormalize(pos, move));
        sanMoves.push(makeSan(pos, move));
        pos.play(move);
    }
    return { uciMoves, sanMoves };
}

export function getVariationLine(root: TreeNode, position: number[]): string[] {
    const moves = [];
    let node = root;
    const [chess] = positionFromFen(root.fen);
    if (!chess) {
        return [];
    }
    for (const pos of position) {
        node = node.children[pos];
        if (node.move) {
            moves.push(uciNormalize(chess, node.move));
            chess.play(node.move);
        }
    }
    return moves;
}

const FIDE_ID_TAGS = { white: "WhiteFideId", black: "BlackFideId" } as const;

/** Binds the FIDE IDs in `other` to the names they stand beside; `undefined` without an ID. */
export function fideNamesOf(
    { white, black }: Pick<GameHeaders, "white" | "black">,
    other: Record<string, string>,
): FideNames | undefined {
    const names: FideNames = {};
    if (FIDE_ID_TAGS.white in other) names.white = white;
    if (FIDE_ID_TAGS.black in other) names.black = black;
    return names.white === undefined && names.black === undefined ? undefined : names;
}

/** Whether `tag` is the FIDE ID of a side that has been given another player's name since. */
function isFormerPlayersFideId(tag: string, game: GameHeaders): boolean {
    return (["white", "black"] as const).some((side) => {
        const name = game.fide_names?.[side];
        return (
            tag === FIDE_ID_TAGS[side] && name !== undefined && name.trim() !== game[side].trim()
        );
    });
}

function pgnTag(name: string, value: string | number): string {
    return `[${name} "${String(value).replace(/[\\"]/g, "\\$&")}"]\n`;
}

export function decodePgnTagValue(value: string): string {
    return value.replace(/\\([\\"])/g, "$1");
}

export function headersToPGN(game: GameHeaders): string {
    let headers =
        pgnTag("Event", isAbsentHeader(game.event, "name") ? "?" : game.event) +
        pgnTag("Site", isAbsentHeader(game.site, "name") ? "?" : game.site) +
        pgnTag("Date", game.date || "????.??.??") +
        pgnTag("Round", game.round || "?") +
        pgnTag("White", isAbsentHeader(game.white, "name") ? "?" : game.white) +
        pgnTag("Black", isAbsentHeader(game.black, "name") ? "?" : game.black) +
        pgnTag("Result", game.result);
    if (game.time) {
        headers += pgnTag("UTCTime", game.time);
    }
    const whiteElo = game.white_elo;
    const blackElo = game.black_elo;
    const emitWhiteElo = typeof whiteElo === "number" && Number.isFinite(whiteElo);
    const emitBlackElo = typeof blackElo === "number" && Number.isFinite(blackElo);
    if (emitWhiteElo) {
        headers += pgnTag("WhiteElo", whiteElo === 0 ? "-" : whiteElo);
    }
    if (emitBlackElo) {
        headers += pgnTag("BlackElo", blackElo === 0 ? "-" : blackElo);
    }
    if (game.start && game.start.length > 0) {
        headers += pgnTag("Start", JSON.stringify(game.start));
    }
    if (game.orientation) {
        headers += pgnTag("Orientation", game.orientation);
    }
    if (game.time_control) {
        headers += pgnTag("TimeControl", game.time_control);
    }
    if (game.white_time_control) {
        headers += pgnTag("WhiteTimeControl", game.white_time_control);
    }
    if (game.black_time_control) {
        headers += pgnTag("BlackTimeControl", game.black_time_control);
    }
    if (game.eco) {
        headers += pgnTag("ECO", game.eco);
    }
    if (game.variant) {
        headers += pgnTag("Variant", game.variant);
    }
    for (const [key, value] of Object.entries(game.other ?? {})) {
        // writePGN owns root-position tags; skip copies persisted in `other` before they were modeled.
        // A renamed side's FIDE ID belongs to the former player.
        if (
            (key === "WhiteElo" && emitWhiteElo) ||
            (key === "BlackElo" && emitBlackElo) ||
            key === "SetUp" ||
            key === "FEN" ||
            isFormerPlayersFideId(key, game)
        ) {
            continue;
        }
        headers += pgnTag(key, value);
    }
    return headers;
}

export function defaultPGN() {
    return `[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "?"]\n[Black "?"]\n[Result "*"]\n\n*`;
}

/**
 * A node's saved evaluation as `[%eval]` carries it (`0.29,20`, `#3`), or `""` when none is written
 * (no score, or a tablebase score).
 */
export function formatPgnEval(
    node: Pick<TreeNode, "score" | "depth" | "nags" | "reportMark" | "shownReview">,
): string {
    const saved = savedAnalysis(node);
    if (saved.score === null) return "";
    const depth = saved.depth === null ? "" : `,${saved.depth}`;
    const score = saved.score.value;
    return match(score.type)
        .with("cp", () => `${formatScore(score)}${depth}`)
        .with("mate", () => `#${score.value}${depth}`)
        .with("dtz", () => "")
        .exhaustive();
}

/**
 * Whether the game saves less than a review that is only shown on it (`TreeNode.shownReview`,
 * `shownLine`): an evaluation as PGN carries it, a mark, or a better line.
 */
export function hasUnsavedReview(root: TreeNode): boolean {
    for (const { node } of treeIterator(root)) {
        if (node.shownLine || node.shownReview?.mark) return true;
        if (
            node.shownReview &&
            formatPgnEval(node) !== formatPgnEval({ ...node, shownReview: undefined })
        )
            return true;
    }
    return false;
}

/** The PGN a tree is saved as: headers, comments, markup, glyphs and variations. */
export function serializeTree(state: Pick<TreeState, "root" | "headers">): string {
    return `${getPGN(state.root, {
        headers: state.headers,
        comments: true,
        extraMarkups: true,
        glyphs: true,
        variations: true,
    })}\n\n`;
}

export function getPGN(tree: TreeNode, options: Parameters<typeof writePGN>[1]): string {
    const end = getEffectiveGameEnd(tree);
    const termination = options.headers
        ? getEffectiveTermination({ root: tree, headers: options.headers })
        : undefined;
    const headers = options.headers && {
        ...options.headers,
        other: { ...options.headers.other },
    };
    if (headers) {
        delete headers.other.Termination;
        if (termination !== undefined) headers.other.Termination = termination;
    }
    const omitGameEnd =
        end &&
        end.node.children.length === 0 &&
        end.node.gameEnd?.termination === undefined &&
        headers &&
        headers.result !== "*"
            ? end.node
            : undefined;
    return writePGN(tree, { ...options, headers }, omitGameEnd);
}

/**
 * Soft line-length ceiling for PGN movetext, well below the native scanner's 1 MiB
 * `MAX_LINE_LEN`. Lines are broken between tokens outside `{…}` comments once adding
 * the next token would reach this limit, leaving ordinary games byte-identical.
 */
export const MAX_PGN_MOVETEXT_LINE_BYTES = 64 * 1024;

/**
 * Hard physical line-length limit enforced by the native PGN scanner (`MAX_LINE_LEN` in
 * `src-tauri/src/pgn.rs`, 1 MiB). A line reaching this length cannot be scanned back.
 */
export const MAX_PGN_SCANNER_LINE_BYTES = 1024 * 1024;

export function utf8ByteLength(text: string): number {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) {
            bytes += 1;
        } else if (code < 0x800) {
            bytes += 2;
        } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                bytes += 4;
                i++;
            } else {
                bytes += 3;
            }
        } else {
            bytes += 3;
        }
    }
    return bytes;
}

function wrapPgnMovetext(movetext: string): string {
    if (
        movetext.length * 3 < MAX_PGN_MOVETEXT_LINE_BYTES ||
        utf8ByteLength(movetext) < MAX_PGN_MOVETEXT_LINE_BYTES
    ) {
        return movetext;
    }
    const parts: string[] = [];
    let lineBytes = 0;
    let i = 0;
    const len = movetext.length;

    while (i < len) {
        const spaceStart = i;
        while (i < len && movetext[i] === " ") i++;
        const spaceRun = movetext.slice(spaceStart, i);
        if (i >= len) {
            parts.push(spaceRun);
            break;
        }

        const tokenStart = i;
        let inComment = false;
        while (i < len) {
            const ch = movetext[i];
            if (inComment) {
                if (ch === "}") inComment = false;
                i++;
            } else if (ch === "{") {
                inComment = true;
                i++;
            } else if (ch === " ") {
                break;
            } else {
                i++;
            }
        }
        const token = movetext.slice(tokenStart, i);

        const firstNl = token.indexOf("\n");
        const firstLineBytes =
            firstNl === -1 ? utf8ByteLength(token) : utf8ByteLength(token.slice(0, firstNl));

        if (
            spaceRun.length > 0 &&
            lineBytes > 0 &&
            lineBytes + spaceRun.length + firstLineBytes >= MAX_PGN_MOVETEXT_LINE_BYTES
        ) {
            parts.push("\n", token);
            lineBytes =
                firstNl === -1
                    ? firstLineBytes
                    : utf8ByteLength(token.slice(token.lastIndexOf("\n") + 1));
        } else {
            parts.push(spaceRun, token);
            if (firstNl === -1) {
                lineBytes += spaceRun.length + firstLineBytes;
            } else {
                lineBytes = utf8ByteLength(token.slice(token.lastIndexOf("\n") + 1));
            }
        }
    }
    return parts.join("");
}

/** The side lines beside `node`'s main continuation that belong to the game. */
function savedSideLines(node: TreeNode): TreeNode[] {
    return node.children.slice(1).filter((child) => child.shownLine !== true);
}

function writePGN(
    tree: TreeNode,
    {
        headers,
        glyphs,
        comments,
        variations,
        extraMarkups,
        coachMarks = "stored",
        drawings = false,
        root = true,
        path = null,
    }: {
        headers: GameHeaders | null;
        glyphs: boolean;
        comments: boolean;
        variations: boolean;
        extraMarkups: boolean;
        /** How the Coach's comments and line marks are written (default: as stored). */
        coachMarks?: CoachMarks;
        /** Writes arrows and square marks also without `extraMarkups`. */
        drawings?: boolean;
        root?: boolean;
        path?: number[] | null;
    },
    omitGameEnd?: TreeNode,
): string {
    if (path && path.length === 0) {
        return "";
    }
    let headerPrefix = "";
    if (headers) {
        headerPrefix += headersToPGN(headers);
    }
    if (root && tree.fen !== INITIAL_FEN) {
        headerPrefix += '[SetUp "1"]\n';
        headerPrefix += `[FEN "${tree.fen}"]\n`;
    }
    if (root) {
        headerPrefix += "\n";
    }
    let movetext = "";
    if (root && tree.comment !== null) {
        movetext += `${getMoveText(tree, {
            glyphs,
            comments,
            extraMarkups,
            coachMarks,
            drawings,
        })}`;
    }
    const variationsPGN = variations
        ? savedSideLines(tree).map(
              (variation) =>
                  `${getMoveText(variation, {
                      glyphs,
                      comments,
                      extraMarkups,
                      coachMarks,
                      drawings,
                      isFirst: true,
                      variationStart: true,
                      omitGameEnd: variation === omitGameEnd,
                  })} ${writePGN(
                      variation,
                      {
                          headers: null,
                          glyphs,
                          comments,
                          variations,
                          extraMarkups,
                          coachMarks,
                          drawings,
                          root: false,
                          path: null,
                      },
                      omitGameEnd,
                  )}`,
          )
        : [];
    if (tree.children.length > 0) {
        const child = tree.children[path ? path[0] : 0];
        movetext += getMoveText(child, {
            glyphs: glyphs,
            comments,
            extraMarkups,
            coachMarks,
            drawings,
            isFirst: root,
            omitGameEnd: child === omitGameEnd,
        });
    }
    if (!path) {
        for (const variation of variationsPGN) {
            movetext += ` (${variation}) `;
        }
    }

    if (tree.children.length > 0) {
        movetext += writePGN(
            tree.children[path ? path[0] : 0],
            {
                headers: null,
                glyphs,
                comments,
                variations,
                extraMarkups,
                coachMarks,
                drawings,
                root: false,
                path: path ? path.slice(1) : null,
            },
            omitGameEnd,
        );
    }
    if (root && headers) {
        movetext += ` ${headers.result}`;
    }
    if (root) {
        return (headerPrefix + wrapPgnMovetext(movetext)).trim();
    }
    return movetext.trim();
}

/** A complete UCI move, whose promotion letter is the engine's and never the app language's. */
const UCI_MOVE = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
/** A move written with both squares, whose first file is no piece letter ("b1-d3" is no bishop). */
const TWO_SQUARES = /^[a-h][1-8][-x]?[a-h][1-8]/;

/** The move `san` names, "ambiguous" when more than one piece it may mean can go there, else null. */
function readTypedSan(pos: Chess, san: string | null): Move | "ambiguous" | null {
    if (san === null) return null;
    const move = parseSan(pos, san);
    if (move) return move;
    // parseSan answers the same for no piece and for several, so count the ones it could mean.
    const parts = /^([KQRBN])([a-h]?)([1-8]?)[-x]?([a-h][1-8])[+#]?$/.exec(san);
    if (!parts) return null;
    const [, piece, file, rank, target] = parts;
    const role = charToRole(piece);
    const to = parseSquare(target);
    if (!role || to === undefined) return null;
    let fits = 0;
    for (const from of pos.board.pieces(pos.turn, role)) {
        const name = makeSquare(from);
        if (name.startsWith(file) && name.endsWith(rank) && pos.dests(from).has(to)) fits += 1;
    }
    // One fit is a king on its rook's square, which is how chessops writes castling.
    return fits > 1 ? "ambiguous" : null;
}

/**
 * The legal move the user typed at `fen`: squares ("g1f3"), castling, or SAN with English piece
 * letters or `localLetters`, the app language's. Pawn moves are read before piece moves. Where the
 * two letter sets name different moves, `notation` decides; figurines name no letters, so there the
 * answer is "ambiguous", as it is when the letters fit several pieces. Null is no legal move.
 */
export function parseKeyboardMove(
    text: string,
    fen: string,
    notation: MoveNotationType = "english",
    localLetters: PieceLetters = ENGLISH_PIECE_LETTERS,
): Move | "ambiguous" | null {
    const [pos] = positionFromFen(fen);
    if (!pos) return null;

    // Castling: O, o, or 0 with optional hyphens
    if (/^[oO0]-?[oO0]-?[oO0][+#]?$/.test(text)) return parseSan(pos, "O-O-O") ?? null;
    if (/^[oO0]-?[oO0][+#]?$/.test(text)) return parseSan(pos, "O-O") ?? null;
    if (UCI_MOVE.test(text)) return parseSanOrUci(pos, text);

    const readers = TWO_SQUARES.test(text) ? [readPawnSan] : [readPawnSan, readPieceSan];
    for (const read of readers) {
        const english = readTypedSan(pos, read(text, ENGLISH_PIECE_LETTERS));
        const local = readTypedSan(pos, read(text, localLetters));
        if (!english || !local) {
            const only = english ?? local;
            if (only) return only;
            continue;
        }
        if (
            english !== "ambiguous" &&
            local !== "ambiguous" &&
            makeUci(english) === makeUci(local)
        ) {
            return english;
        }
        if (notation === "symbols") return "ambiguous";
        return notation === "letters" ? local : english;
    }
    return null;
}

/** The full FENs from the root along `position`, stopping at the first index with no such child. */
export function openingLineFens(root: TreeNode, position: number[]): string[] {
    const fens: string[] = [root.fen];
    let currentNode = root;

    for (const index of position) {
        if (!currentNode.children || index >= currentNode.children.length) {
            break;
        }
        currentNode = currentNode.children[index];
        fens.push(currentNode.fen);
    }

    return fens;
}

export async function getOpening(root: TreeNode, position: number[]): Promise<string> {
    return await tauri.getOpeningFromFens(openingLineFens(root, position));
}

/** Display of `Error::NoOpeningFound` in src-tauri/src/error.rs. */
const NO_OPENING_FOUND = "No opening found";

/**
 * Whether an opening lookup rejected because no position of the line is named: the normal answer
 * for an unusual opening or a set-up position, which means "no name", not a failure.
 */
export function isNoOpeningFound(error: unknown): boolean {
    return normalizeError(error).message === NO_OPENING_FOUND;
}

/**
 * A move that could not be read or played: its text, the ply it would complete, and whether that
 * happened on the main line.
 */
export type MoveLegalityFailure = {
    reason: string;
    mainLine: boolean;
    text: string;
    halfMoves: number;
};

type PgnParseReport = {
    losses: string[];
    /** In reading order, variations included. */
    moveLegalityFailures: MoveLegalityFailure[];
};

function innerParsePGN(
    tokens: Token[],
    report: PgnParseReport,
    // Whether these tokens end up as the game's main line.
    mainLine: boolean,
    fen: string = INITIAL_FEN,
    halfMoves?: number,
): TreeState {
    const { losses } = report;
    const tree = defaultTree(fen);
    // Only the recursive variation call passes halfMoves.
    const isVariation = halfMoves !== undefined;
    // The cursor: the node the next comment, NAG or move attaches to.
    let node = tree.root;
    let prevNode = node;
    let ended = false;
    // The first move that cannot be played ends its own line, as in the database importer: a later
    // move would be read from the wrong position. The rest of the line is recorded as loss.
    let unplayable = false;
    let clocks = 0;
    let evaluations = 0;
    if (halfMoves !== undefined) node.halfMoves = halfMoves;
    const recordFailure = (reason: string, text: string) => {
        losses.push(reason);
        report.moveLegalityFailures.push({
            reason,
            mainLine,
            text,
            halfMoves: node.halfMoves + 1,
        });
    };

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];

        if (unplayable) {
            if (token.type === "Unparsed") {
                recordFailure("Unparsed content", token.value);
            } else if (token.type !== "Outcome") {
                losses.push("Content after unplayable move");
            }
            continue;
        }

        if (ended && (token.type !== "Comment" || isVariation)) {
            losses.push("Content after outcome");
            continue;
        }

        if (token.type === "Comment") {
            for (const match of token.value.matchAll(PGN_COMMENT_COMMAND)) {
                // Use the same command reduction as the comment branch, including its
                // definition of a well-formed clock or evaluation.
                const field = splitPgnComment(match[0]);
                if (field.clock !== undefined && ++clocks > 1) losses.push("Multiple clocks");
                if (field.evaluation && ++evaluations > 1) losses.push("Multiple evaluations");
            }
            if (isVariation && node === tree.root) {
                losses.push("Comment on discarded variation root");
            }
            const isMove = node !== tree.root;
            const comment = splitPgnComment(token.value, {
                modelGameEnd: isMove,
                modelNodeMarks: isMove,
                named: node.positionName !== undefined,
                ordered: node.positionOrder !== undefined,
                foldered: node.folder !== undefined,
                coached: node.coachComment !== undefined,
                // A variation's parse root stands for the move before it: its moves open the line.
                variationStart: isVariation && isMove && prevNode === tree.root,
            });
            for (const gameEnd of comment.gameEnds) {
                if (node.gameEnd) losses.push("Multiple game ends on one node");
                else node.gameEnd = gameEnd;
            }

            if (comment.evaluation) {
                node.score = { value: comment.evaluation.score, wdl: null };
                // Paired with the score it came with, so a save writes `[%eval x,depth]` back.
                node.depth = comment.evaluation.depth;
            }

            if (comment.shapes.length > 0) {
                node.shapes.push(...comment.shapes.map(toDrawShape));
            }

            if (comment.clock !== undefined) {
                node.clock = comment.clock;
            }

            if (comment.diagram) node.diagram = true;
            if (comment.positionName !== undefined) node.positionName = comment.positionName;
            if (comment.positionOrder !== undefined) node.positionOrder = comment.positionOrder;
            if (comment.folder !== undefined) node.folder = comment.folder;
            if (comment.coachComment !== undefined) node.coachComment = comment.coachComment;
            if (comment.coachLine) node.coachLine = true;

            if (comment.text) {
                // Match starting comments: a space replaces the boundary between comment tokens.
                node.comment = node.comment ? `${node.comment} ${comment.text}` : comment.text;
            }
            if (comment.commands) {
                // The space stands in for the braces around this comment, so `commands` never
                // grows past its source.
                node.commands = node.commands
                    ? `${node.commands} ${comment.commands}`
                    : comment.commands;
            }
        } else if (token.type === "ParenOpen") {
            const variation: Token[] = [];
            let subvariations = 0;
            i++;
            while (i < tokens.length && (subvariations > 0 || tokens[i].type !== "ParenClose")) {
                if (tokens[i].type === "ParenOpen") {
                    subvariations++;
                } else if (tokens[i].type === "ParenClose") {
                    subvariations--;
                }
                variation.push(tokens[i]);
                i++;
            }
            // A comment before the variation's first move belongs to that move, not to the
            // throwaway node the recursive parse would put it on.
            const startingComments: string[] = [];
            let leading = variation[0];
            while (leading?.type === "Comment") {
                startingComments.push(leading.value);
                variation.shift();
                leading = variation[0];
            }
            const newTree = innerParsePGN(
                variation,
                report,
                // A variation with nothing before it becomes the main move. Only malformed text has
                // one, so any failure in it counts as the main line's.
                mainLine && prevNode.children.length === 0,
                prevNode.fen,
                prevNode.halfMoves,
            );
            // `newTree.root` stands for `prevNode` itself, so every child it has is an
            // alternative from `prevNode` — a variation nested at the variation's first move included.
            const [first] = newTree.root.children;
            if (first && startingComments.length > 0) {
                if (first.startingComment) losses.push("Overwritten variation starting comment");
                first.startingComment = startingComments.join(" ");
            } else if (startingComments.length > 0) {
                losses.push("Starting comment without a variation move");
            }
            // A variation with nothing before it becomes the main move, which opens no variation.
            if (prevNode.children.length === 0 && newTree.root.children[0]) {
                delete newTree.root.children[0].coachLine;
            }
            prevNode.children.push(...newTree.root.children);
        } else if (token.type === "ParenClose") {
            losses.push("Unmatched variation close");
        } else if (token.type === "Unparsed") {
            recordFailure("Unparsed content", token.value);
        } else if (token.type === "Nag") {
            const code = /^\$\d+$/.test(token.value) ? Number(token.value.slice(1)) : NaN;
            if (isNagCode(code)) {
                if (node === tree.root) losses.push("NAG on parse root");
                node.nags.push(code);
            } else {
                losses.push("Invalid NAG");
            }
        } else if (token.type === "San") {
            const [pos, error] = positionFromFen(node.fen);
            if (error) {
                recordFailure("Invalid move position", token.value);
                continue;
            }
            const move = parseSanOrUci(pos, token.value);
            if (!move) {
                recordFailure("Unplayable move", token.value);
                unplayable = true;
                continue;
            }
            const san = makeSan(pos, move);
            pos.play(move);

            const newTree = createNode({
                fen: makeFen(pos.toSetup()),
                move,
                san,
                halfMoves: node.halfMoves + 1,
            });
            node.children.push(newTree);

            prevNode = node;
            node = newTree;
            clocks = 0;
            evaluations = 0;
        } else if (token.type === "Outcome") {
            if (isVariation) losses.push("Outcome inside variation");
            ended = true;
        }
    }
    return tree;
}

/**
 * Builds a `TreeState` from already-lexed PGN tokens, reporting move-legality failures
 * ("Invalid move position", "Unplayable move", "Unparsed content") separately from
 * preservation-only losses. Shared by single-game and multi-game PGN parsing.
 */
export function parsePgnTokens(
    tokens: Token[],
    initialFen?: string,
): { tree: TreeState } & PgnParseReport {
    const headers = getPgnHeaders(tokens);
    const fen = initialFen?.trim() || headers.fen.trim();

    const report: PgnParseReport = { losses: [], moveLegalityFailures: [] };
    const tree = innerParsePGN(tokens, report, true, fen);
    // The validated path replaces the raw tag, so an unresolvable Start never reaches the store.
    const start = parseStartHeader(headers.start, tree.root);
    tree.headers = { ...headers, fen: tree.root.fen, start };
    tree.position = start;
    applyGameEndLoadDefault(tree);
    return { tree, ...report };
}

/**
 * A game whose main line is legal from a legal start, or null. `shortened` says that a sideline
 * holds a move that cannot be played or read, so not all of it is in the tree.
 */
export function parseMainLineLegalGame(
    tokens: Token[],
): { tree: TreeState; shortened: boolean } | null {
    const { tree, moveLegalityFailures } = parsePgnTokens(tokens);
    if (moveLegalityFailures.some((failure) => failure.mainLine)) return null;
    const [pos] = positionFromFen(tree.root.fen);
    if (!pos) return null;
    return { tree, shortened: moveLegalityFailures.length > 0 };
}

/** A game with legal moves from a legal start, and whether saving it would lose content. */
export function parseGameTokens(tokens: Token[]): { tree: TreeState; lossy: boolean } | null {
    const { tree, losses, moveLegalityFailures } = parsePgnTokens(tokens);
    if (moveLegalityFailures.length > 0) return null;
    const [pos] = positionFromFen(tree.root.fen);
    if (!pos) return null;
    return { tree, lossy: losses.length > 0 };
}

export async function parsePGN(
    pgn: string,
    initialFen?: string,
    options?: { signal?: AbortSignal },
): Promise<TreeState> {
    return (await parsePGNWithLossReport(pgn, initialFen, options)).tree;
}

/** Parse once, reporting content the tree cannot preserve when saved. */
export async function parsePGNWithLossReport(
    pgn: string,
    initialFen?: string,
    options?: { signal?: AbortSignal },
): Promise<{ tree: TreeState } & PgnParseReport> {
    if (options?.signal?.aborted) {
        throw cancellationError();
    }
    const tokens = await tauri.lexPgn(pgn, options);
    if (options?.signal?.aborted) {
        throw cancellationError();
    }

    const parsed = parsePgnTokens(tokens, initialFen);
    if (options?.signal?.aborted) {
        throw cancellationError();
    }
    return parsed;
}

export class PgnPageError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "PgnPageError";
    }
}

export type PgnGamePage = {
    start: number;
    games: Awaited<ReturnType<typeof tauri.readGames>>;
};

/**
 * Streams validated pages of PGN games from `handle` up to `totalGames`, advancing by each
 * returned page's length.
 *
 * - Aborts with `cancellationError()` before or after any read when `signal` is aborted.
 * - Requests `[next, min(totalGames - 1, next + pageSize - 1)]` via `tauri.readGames`.
 * - Throws `PgnPageError` if a page is empty before `totalGames`, overflows `totalGames`, or
 *   carries a `revision` different from `expectedRevision` (or the first game's revision when
 *   omitted).
 * - Propagates any error from `tauri.readGames` unchanged.
 */
export async function* readPgnGamePages(options: {
    handle: FileWorkspaceHandle;
    totalGames: number;
    pageSize: number;
    signal?: AbortSignal;
    expectedRevision?: string;
}): AsyncGenerator<PgnGamePage> {
    const { handle, totalGames, pageSize, signal } = options;
    let expectedRevision = options.expectedRevision ?? null;
    let next = 0;

    while (next < totalGames) {
        if (signal?.aborted) throw cancellationError();
        const end = Math.min(totalGames - 1, next + pageSize - 1);
        const games = await tauri.readGames(handle, next, end, signal ? { signal } : undefined);
        if (signal?.aborted) throw cancellationError();

        if (games.length === 0) {
            throw new PgnPageError(`Empty game page returned at chapter ${next} of ${totalGames}`);
        }
        if (next + games.length > totalGames) {
            throw new PgnPageError(
                `Game page exceeded counted chapters (${next + games.length} > ${totalGames})`,
            );
        }

        for (const game of games) {
            if (expectedRevision === null) {
                expectedRevision = game.revision;
            } else if (game.revision !== expectedRevision) {
                throw new PgnPageError(
                    `File revision changed during read (expected ${expectedRevision}, got ${game.revision})`,
                );
            }
        }

        yield { start: next, games };
        next += games.length;
    }
}

/**
 * `Start` is user-controlled PGN metadata.  Keep it bounded and prove that it
 * names an existing branch before it becomes renderer state.
 */
export function parseStartHeader(start: unknown, root: TreeNode): number[] {
    if (!Array.isArray(start) || start.length > MAX_START_PATH_LENGTH) return [];
    if (getResolvedPathLength(root, start) !== start.length) return [];
    return start.filter((value): value is number => typeof value === "number");
}

/**
 * "-" is unrated (0). A trimmed all-digit tag becomes that integer. Any other
 * non-empty tag is stored under its original key in `other` so it round-trips
 * instead of becoming NaN.
 */
function parseEloTag(
    raw: string | undefined,
    key: "WhiteElo" | "BlackElo",
    other: Record<string, string>,
): number | undefined {
    if (!raw) return undefined;
    if (raw === "-") return 0;
    const trimmed = raw.trim();
    if (/^\d+$/.test(trimmed)) {
        const parsed = Number.parseInt(trimmed, 10);
        if (Number.isSafeInteger(parsed)) return parsed;
    }
    other[key] = raw;
    return undefined;
}

// Keep file-open hydration aligned with normalize_pgn_result in src-tauri/src/db/mod.rs.
function normalizePgnResult(value: string | undefined): Outcome {
    switch (value?.trim()) {
        case "1-0":
            return "1-0";
        case "0-1":
            return "0-1";
        case "1/2-1/2":
        case "1/2":
        case "½-½":
            return "1/2-1/2";
        default:
            return "*";
    }
}

function getPgnHeaders(tokens: Token[]): GameHeaders {
    const headersN = new Map<string, string>();
    let variationDepth = 0;

    for (const token of tokens) {
        if (token.type === "Header") {
            const { tag, value } = token.value;
            headersN.set(tag, decodePgnTagValue(value));
        } else if (token.type === "ParenOpen") {
            variationDepth += 1;
        } else if (token.type === "ParenClose") {
            if (variationDepth > 0) {
                variationDepth -= 1;
            }
        } else if (token.type === "Outcome" && variationDepth === 0 && token.value !== "*") {
            // Same mainline-marker rule as Importer::outcome in src-tauri/src/db/mod.rs.
            headersN.set("Result", token.value);
        }
    }

    const {
        Black,
        White,
        BlackElo,
        WhiteElo,
        Date,
        Site,
        Event,
        Result,
        FEN,
        Round,
        Start,
        Orientation,
        TimeControl,
        Variant,
        WhiteTimeControl,
        BlackTimeControl,
        ECO,
        UTCTime,
        SetUp: _SetUp,
        ...other
    } = Object.fromEntries(headersN);

    const isValidOrientation = (value: string): value is "white" | "black" => {
        return ["white", "black"].includes(value);
    };

    const headers: GameHeaders = {
        id: 0,
        fen: normalizeFen(FEN),
        result: normalizePgnResult(Result),
        black: Black ?? "?",
        white: White ?? "?",
        round: Round ?? "?",
        black_elo: parseEloTag(BlackElo, "BlackElo", other),
        white_elo: parseEloTag(WhiteElo, "WhiteElo", other),
        date: Date ?? "",
        site: Site ?? "",
        event: Event ?? "",
        start: parseRawStartHeader(Start),
        ...(isValidOrientation(Orientation) ? { orientation: Orientation } : {}),
        time_control: TimeControl,
        white_time_control: WhiteTimeControl,
        black_time_control: BlackTimeControl,
        eco: ECO,
        time: UTCTime,
        variant: Variant,
        other: other,
    };
    const fideNames = fideNamesOf(headers, other);
    if (fideNames) headers.fide_names = fideNames;
    return headers;
}

function parseRawStartHeader(value: string | undefined): number[] | undefined {
    if (!value) return [];
    try {
        const parsed: unknown = JSON.parse(value);
        if (
            !Array.isArray(parsed) ||
            parsed.length > MAX_START_PATH_LENGTH ||
            !parsed.every((item) => Number.isSafeInteger(item) && item >= 0)
        ) {
            return [];
        }
        return parsed;
    } catch {
        return [];
    }
}

type ColorMap<T> = {
    [key in Color]: T;
};

export type AnnotationCounts = Record<BasicAnnotation, number>;

export type SideStats = {
    /** Game accuracy (0–100), or null when the side has no scored move. */
    accuracy: number | null;
    /** Average centipawn loss, or null when the side has no scored move. */
    acpl: number | null;
    annotations: AnnotationCounts;
};

export type GamePhase = "opening" | "middlegame" | "endgame";

export type PhaseAccuracy = Record<GamePhase, number | null>;

export type GameStats = ColorMap<SideStats> & {
    /** Mainline positions, the root included, with a saved evaluation. */
    scoredPositions: number;
    /** Mainline phase boundaries, computed once for both the scoreboard and the chart. */
    phases: GamePhases;
    /** Per-side accuracy restricted to each game phase, or `null` when a phase has no scored move. */
    phaseAccuracy: ColorMap<PhaseAccuracy>;
};

export function emptyCounts(): AnnotationCounts {
    return { "??": 0, "?": 0, "?!": 0, "!!": 0, "!": 0, "!?": 0 };
}

/** Volatility weights of the moves of a game: bounds and window size (Lichess's method). */
const MIN_VOLATILITY_WEIGHT = 0.5;
const MAX_VOLATILITY_WEIGHT = 12;
const MIN_VOLATILITY_WINDOW = 2;
const MAX_VOLATILITY_WINDOW = 8;
/** Between the bounds, the window holds one position per this many moves. */
const MOVES_PER_VOLATILITY_WINDOW_POSITION = 10;

function populationStandardDeviation(values: number[]): number {
    const average = mean(values);
    return Math.sqrt(mean(values.map((value) => (value - average) ** 2)));
}

/**
 * The weight of each move (index `k − 1` for the move reaching position `k`): the population
 * standard deviation of the White-relative win chances of the `s` positions ending at `k`; the
 * first `s − 1` moves, whose own window would start before the root, use the first `s` positions
 * (Lichess pads `s − 2` copies before its first sliding window). A window with an unscored
 * position gets the minimum weight.
 */
function volatilityWeights(winChances: (number | null)[]): number[] {
    const moves = winChances.length - 1;
    const size = Math.min(
        MAX_VOLATILITY_WINDOW,
        Math.max(MIN_VOLATILITY_WINDOW, Math.floor(moves / MOVES_PER_VOLATILITY_WINDOW_POSITION)),
    );
    const weights: number[] = [];
    for (let k = 1; k <= moves; k++) {
        const end = Math.max(k, size - 1);
        const window = winChances.slice(end - size + 1, end + 1);
        weights.push(
            window.some((value) => value === null)
                ? MIN_VOLATILITY_WEIGHT
                : Math.min(
                      MAX_VOLATILITY_WEIGHT,
                      Math.max(
                          MIN_VOLATILITY_WEIGHT,
                          populationStandardDeviation(window as number[]),
                      ),
                  ),
        );
    }
    return weights;
}

function aggregateAccuracy(
    scored: readonly { accuracy: number; move: number }[],
    weights: readonly number[],
): number | null {
    if (scored.length === 0) return null;
    const harmonic = harmonicMean(scored.map((entry) => entry.accuracy));
    const totalWeight = scored.reduce((sum, entry) => sum + weights[entry.move], 0);
    const weighted =
        scored.reduce((sum, entry) => sum + entry.accuracy * weights[entry.move], 0) / totalWeight;
    return (harmonic + weighted) / 2;
}

export function phaseForPly(ply: number, phases: GamePhases): GamePhase {
    if (phases.endgamePly !== null && ply >= phases.endgamePly) return "endgame";
    if (phases.middlegamePly !== null && ply >= phases.middlegamePly) return "middlegame";
    return "opening";
}

/**
 * Per-side accuracy, ACPL, per-phase accuracy and notation-mark counts from one walk over the
 * played moves. Reads the saved evaluation (`node.score`), never the live engine; a standard start
 * position without one counts as +0.15.
 */
export function getGameStats(root: TreeNode): GameStats {
    const annotations: ColorMap<AnnotationCounts> = { white: emptyCounts(), black: emptyCounts() };
    const cplosses: ColorMap<number[]> = { white: [], black: [] };
    const accuracies: ColorMap<{ accuracy: number; move: number }[]> = { white: [], black: [] };
    const boards: Chess[] = [];
    const [rootBoard] = positionFromFen(root.fen);
    if (rootBoard) boards.push(rootBoard);

    const rootScore = root.score ?? (root.fen === INITIAL_FEN ? INITIAL_SCORE : null);
    const winChances: (number | null)[] = [
        rootScore ? getWinChance(normalizeScore(rootScore.value, "white")) : null,
    ];
    let parentScore = rootScore;
    let scoredPositions = root.score ? 1 : 0;
    for (const { node } of treeIteratorPlayedLine(root)) {
        if (node === root) continue;
        const [board] = positionFromFen(node.fen);
        if (board) boards.push(board);
        const color: Color = node.halfMoves % 2 === 1 ? "white" : "black";
        const score = node.score;
        for (const code of node.nags) {
            const annotation = nagGlyph(code);
            if (annotation && isBasicAnnotation(annotation)) {
                annotations[color][annotation]++;
            }
        }
        if (parentScore && score) {
            cplosses[color].push(getCPLoss(parentScore.value, score.value, color));
            accuracies[color].push({
                accuracy: getAccuracy(parentScore.value, score.value, color),
                move: winChances.length - 1,
            });
        }
        if (score) scoredPositions++;
        winChances.push(score ? getWinChance(normalizeScore(score.value, "white")) : null);
        parentScore = score;
    }

    const phases = getGamePhases(boards);
    const weights = volatilityWeights(winChances);
    const side = (color: Color): SideStats => {
        const accuracy = aggregateAccuracy(accuracies[color], weights);
        if (accuracy === null) {
            return { accuracy: null, acpl: null, annotations: annotations[color] };
        }
        return {
            accuracy,
            acpl: mean(cplosses[color]),
            annotations: annotations[color],
        };
    };
    const sidePhases = (color: Color): PhaseAccuracy => {
        const byPhase: Record<GamePhase, { accuracy: number; move: number }[]> = {
            opening: [],
            middlegame: [],
            endgame: [],
        };
        for (const entry of accuracies[color]) {
            byPhase[phaseForPly(entry.move + 1, phases)].push(entry);
        }
        return {
            opening: aggregateAccuracy(byPhase.opening, weights),
            middlegame: aggregateAccuracy(byPhase.middlegame, weights),
            endgame: aggregateAccuracy(byPhase.endgame, weights),
        };
    };
    return {
        white: side("white"),
        black: side("black"),
        scoredPositions,
        phases,
        phaseAccuracy: { white: sidePhases("white"), black: sidePhases("black") },
    };
}

export type PiecesCount = {
    p: number;
    n: number;
    b: number;
    r: number;
    q: number;
};

/** The capturable roles in ascending value, keyed as in `PiecesCount`. */
export const MATERIAL_ROLES: readonly { key: keyof PiecesCount; role: Role }[] = [
    { key: "p", role: "pawn" },
    { key: "n", role: "knight" },
    { key: "b", role: "bishop" },
    { key: "r", role: "rook" },
    { key: "q", role: "queen" },
];

export function getMaterialDiff(fen: string) {
    const res = parseFen(fen);
    if (res.isErr) {
        return null;
    }
    const board = res.unwrap().board;
    const { white, black } = board;

    const startingCounts = { p: 8, n: 2, b: 2, r: 2, q: 1 };

    const pieces: PiecesCount = { p: 0, n: 0, b: 0, r: 0, q: 0 };
    const whiteCaptured: PiecesCount = { p: 0, n: 0, b: 0, r: 0, q: 0 };
    const blackCaptured: PiecesCount = { p: 0, n: 0, b: 0, r: 0, q: 0 };
    let whitePromotions = 0;
    let blackPromotions = 0;

    for (const { key, role } of MATERIAL_ROLES) {
        const whiteCount = white.intersect(board[role]).size();
        const blackCount = black.intersect(board[role]).size();
        pieces[key] = whiteCount - blackCount;
        whiteCaptured[key] = Math.max(0, startingCounts[key] - blackCount);
        blackCaptured[key] = Math.max(0, startingCounts[key] - whiteCount);
        if (key !== "p") {
            whitePromotions += Math.max(0, whiteCount - startingCounts[key]);
            blackPromotions += Math.max(0, blackCount - startingCounts[key]);
        }
    }

    // Surplus pieces account for promoted pawns, not captures. FEN alone cannot reveal
    // promotions that replaced captured pieces or promoted pieces that were later captured.
    whiteCaptured.p = Math.max(0, whiteCaptured.p - blackPromotions);
    blackCaptured.p = Math.max(0, blackCaptured.p - whitePromotions);

    const diff = pieces.p * 1 + pieces.n * 3 + pieces.b * 3 + pieces.r * 5 + pieces.q * 9;

    return { pieces, whiteCaptured, blackCaptured, diff };
}
