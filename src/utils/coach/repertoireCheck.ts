import { parseUci } from "chessops";
import { makeSan, parseSan } from "chessops/san";
import type { ChessDbMove } from "@/bindings";
import type { RepertoireCheckScope } from "@/state/repertoireCheck";
import {
    type IndexedRepertoireChapter,
    type IndexedRepertoireFile,
    indexedChapterColor,
    onOwnMistakeLine,
    onPausedLine,
    type RepertoireSnapshot,
} from "@/state/repertoireIndex";
import { CHESSDB_DECISIVE_SCORE } from "@/utils/chessdb/api";
import { isSameMove, positionFromFen } from "@/utils/chessops";
import { isUserToMove } from "@/utils/practiceScope";
import { CP_CEILING } from "@/utils/score";

/** Where the repertoire plays an own move: the node after it. */
export type CheckPlace = {
    file: IndexedRepertoireFile;
    chapter: IndexedRepertoireChapter;
    nodeIndex: number;
    /** Its training is paused, by its line or its chapter. */
    paused: boolean;
};

/** A move the repertoire plays, named by the position after it (`getBoardState`). */
export type OwnMove = { after: string; san: string; places: CheckPlace[] };

/** A position at which the player is to move, once however many lines reach it. */
export type CheckedPosition = {
    /** `getBoardState` of the position. */
    position: string;
    color: "white" | "black";
    moves: OwnMove[];
};

export type CheckedRepertoire = {
    positions: CheckedPosition[];
    /** Chapters the repertoire's own rules do not use; they are not checked. */
    unusableChapters: number;
    /** A part of the scope could not be read. */
    partial: boolean;
};

/**
 * The files of `scope` in `snapshot`, or `null` when one of them is not there: a check of what is
 * left would pass for a check of what was asked for.
 */
export function filesInScope(
    snapshot: RepertoireSnapshot,
    scope: RepertoireCheckScope,
): readonly IndexedRepertoireFile[] | null {
    if (scope.files === null) return snapshot.files.length > 0 ? snapshot.files : null;
    const files = scope.files.map((path) => snapshot.files.find((file) => file.path === path));
    return files.every((file) => file !== undefined) ? files : null;
}

/**
 * The positions a check covers: the player is to move and the repertoire plays a move that is no
 * marked mistake. Paused lines and chapters count and say so.
 */
export function checkedRepertoire(
    files: readonly IndexedRepertoireFile[],
    scope: Pick<RepertoireCheckScope, "chapters" | "color">,
): CheckedRepertoire {
    const positions = new Map<string, CheckedPosition>();
    let unusableChapters = 0;
    for (const file of files) {
        for (const chapter of file.chapters) {
            if (scope.chapters && !scope.chapters.includes(chapter.chapter + 1)) continue;
            const color = indexedChapterColor(chapter, file);
            if (scope.color && color !== scope.color) continue;
            if (chapter.usable === false) {
                unusableChapters += 1;
                continue;
            }
            const { nodes } = chapter;
            const mistakes = onOwnMistakeLine(nodes, color);
            const paused = onPausedLine(nodes);
            for (const [nodeIndex, node] of nodes.entries()) {
                const before = nodes[node.parent];
                if (!before || node.san === null || mistakes[nodeIndex]) continue;
                if (!isUserToMove(before.halfMoves, color)) continue;
                let position = positions.get(before.boardState);
                if (!position) {
                    position = { position: before.boardState, color, moves: [] };
                    positions.set(before.boardState, position);
                }
                let move = position.moves.find(({ after }) => after === node.boardState);
                if (!move) {
                    move = { after: node.boardState, san: node.san, places: [] };
                    position.moves.push(move);
                }
                move.places.push({
                    file,
                    chapter,
                    nodeIndex,
                    paused: paused[nodeIndex] || chapter.trainingPaused === true,
                });
            }
        }
    }
    return {
        positions: [...positions.values()],
        unusableChapters,
        partial: files.some((file) => file.partial),
    };
}

/** An evaluation from the side to move, in centipawns within the ceiling the app compares with. */
export type CheckScore = { cp: number; decisive: boolean };

function checkScore(score: number): CheckScore {
    const decisive = Math.abs(score) > CHESSDB_DECISIVE_SCORE;
    const cp = decisive
        ? Math.sign(score) * CP_CEILING
        : Math.max(-CP_CEILING, Math.min(CP_CEILING, score));
    return { cp, decisive };
}

export type MoveVerdict = {
    move: OwnMove;
    /** `null` when ChessDB has no evaluation of the move. */
    known: { score: CheckScore; lossCp: number } | null;
};

export type PositionVerdict = {
    best: { san: string; score: CheckScore };
    moves: MoveVerdict[];
};

/**
 * Compares the repertoire's moves with ChessDB's best one. Moves are matched as moves of the
 * position, because the two sides write castling differently. `null` when ChessDB knows no move.
 */
export function positionVerdict(
    { position, moves }: Pick<CheckedPosition, "position" | "moves">,
    answer: readonly ChessDbMove[],
): PositionVerdict | null {
    const [chess] = positionFromFen(`${position} 0 1`);
    if (!chess) return null;
    const scored = answer.flatMap(({ uci, score }) => {
        const move = parseUci(uci);
        return move && chess.isLegal(move) ? [{ move, score: checkScore(score), raw: score }] : [];
    });
    if (scored.length === 0) return null;
    const best = scored.reduce((top, next) => (next.raw > top.raw ? next : top));
    return {
        best: { san: makeSan(chess, best.move), score: best.score },
        moves: moves.map((own) => {
            const move = parseSan(chess, own.san);
            const found = move && scored.find((known) => isSameMove(chess, known.move, move));
            return {
                move: own,
                known: found
                    ? {
                          score: found.score,
                          lossCp: Math.max(0, Math.round(best.score.cp - found.score.cp)),
                      }
                    : null,
            };
        }),
    };
}
