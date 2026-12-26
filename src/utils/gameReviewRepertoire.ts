import type { Color } from "chessops";
import { matchUserSide } from "@/state/ownGamesIdentity";
import {
    type RepertoirePartialReason,
    type RepertoireSnapshot,
    indexedRepertoireColor,
    onOwnMistakeLine,
} from "@/state/repertoireIndex";
import { ANNOTATION_INFO } from "./annotation";
import type { ReviewFact } from "./gameReview";
import {
    type GameHeaders,
    getBoardState,
    type TreeNode,
    treeIteratorPlayedLine,
} from "./treeReducer";
import { chapterOrientation } from "@/utils/preparationNotation";

/** Maximum number of repertoire candidate moves named in a deviation sentence. */
export const MAX_REPERTOIRE_DEVIATION_MOVES = 3;

export interface MainlineNovelty {
    /** 1-based mainline index (`mainline[mainlineIndex]`). */
    mainlineIndex: number;
    halfMoves: number;
    san: string;
    /** Path to the position before the novelty move. */
    beforePath: number[];
    /** Full FEN of the position before the novelty move. */
    beforeFen: string;
    /** First move of a better line when one exists, else `null`. */
    betterSan: string | null;
}

export interface RepertoireWalkMove {
    /** 1-based mainline index (`mainline[mainlineIndex]`). */
    mainlineIndex: number;
    /** Path of the played move itself. */
    path: number[];
    /** Path to the position before the played move. */
    beforePath: number[];
    /** Full FEN of the position before the played move. */
    beforeFen: string;
    halfMoves: number;
    san: string;
}

export type RepertoireComparison =
    | { kind: "partial"; reason: RepertoirePartialReason }
    | {
          kind: "deviation";
          move: RepertoireWalkMove;
          /**
           * What the repertoire plays here; empty when it only holds the played move, marked as a
           * mistake.
           */
          repertoireMoves: string[];
          /** `IndexedRepertoireFile.label`. */
          fileName: string;
      }
    | { kind: "followed"; lastMove: RepertoireWalkMove }
    | { kind: "none" };

/**
 * Resolves the user's side for a game: the side whose player name matches `ownNames` (effective
 * normalized own names from hand-entered names and connected accounts). When both sides or neither
 * match, falls back to `headers.orientation`, or White when absent (D7, D8).
 */
export function resolveUserSide(
    headers: Pick<GameHeaders, "white" | "black" | "orientation">,
    ownNames: ReadonlySet<string>,
): Color {
    return (
        matchUserSide(headers.white, headers.black, ownNames) ??
        chapterOrientation(headers.orientation)
    );
}

/**
 * Finds the played move carrying the novelty mark (`N` / NAG 146), together with its
 * before-position and optional first better-line move.
 */
export function findMainlineNovelty(
    root: TreeNode,
    facts?: readonly ReviewFact[],
    summaryCurrent = false,
): MainlineNovelty | null {
    const noveltyNag = ANNOTATION_INFO.N.nag;
    let beforeNode = root;
    const beforePath: number[] = [];

    for (const { node, position } of treeIteratorPlayedLine(root)) {
        if (node === root) continue;
        const mainlineIndex = position.length;
        if (node.nags.includes(noveltyNag) && node.san) {
            const factBetter =
                summaryCurrent && facts
                    ? (facts.find((fact) => fact.mainlineIndex === mainlineIndex)?.betterLine[0] ??
                      null)
                    : null;
            const treeBetter =
                beforeNode.children.slice(1).find((child) => child.reportLine)?.san ?? null;
            return {
                mainlineIndex,
                halfMoves: node.halfMoves,
                san: node.san,
                beforePath: [...beforePath],
                beforeFen: beforeNode.fen,
                betterSan: factBetter ?? treeBetter,
            };
        }
        beforePath.push(0);
        beforeNode = node;
    }

    return null;
}

type IndexedPositionMoves = {
    moves: string[];
    moveSet: Set<string>;
    fileName: string;
};

/**
 * Compares the game's played moves against `snapshot` for `userSide` (O6).
 *
 * Refuses to draw conclusions from a partial index (for any of the three partial reasons), and
 * compares only positions where `userSide` is to move, deriving colour from root-anchored
 * `halfMoves` rather than `path.length % 2`. A position no file holds is passed over, not the end:
 * the game may come back to the files by another move order. A move of the user's own marked as a
 * mistake is no move of the repertoire, nor is anything below it: playing one leaves the repertoire.
 */
export function compareGameToRepertoire(
    root: TreeNode,
    snapshot: RepertoireSnapshot,
    userSide: Color,
): RepertoireComparison {
    if (
        snapshot.partial ||
        snapshot.partialReason !== null ||
        snapshot.files.some((file) => file.partial)
    ) {
        return { kind: "partial", reason: snapshot.partialReason ?? "read-failed" };
    }

    const movesByBoardState = new Map<string, IndexedPositionMoves>();
    /** Per position the user's moves marked as mistakes, with the file that marks each. */
    const mistakesByBoardState = new Map<string, Map<string, string>>();
    for (const file of snapshot.files) {
        const fileColor = indexedRepertoireColor(file);
        for (const chapter of file.chapters) {
            if (chapterOrientation(chapter.headers.orientation, fileColor) !== userSide) continue;
            const { nodes } = chapter;
            const mistakeLine = onOwnMistakeLine(nodes, userSide);
            for (const [index, node] of nodes.entries()) {
                if (node.parent < 0 || node.san === null) continue;
                const parentNode = nodes[node.parent];
                if (!parentNode) continue;
                if (mistakeLine[index]) {
                    // Only the marked move itself is known as a mistake, not what follows it.
                    if (mistakeLine[node.parent]) continue;
                    let mistakes = mistakesByBoardState.get(parentNode.boardState);
                    if (!mistakes) {
                        mistakes = new Map();
                        mistakesByBoardState.set(parentNode.boardState, mistakes);
                    }
                    if (!mistakes.has(node.san)) mistakes.set(node.san, file.label);
                    continue;
                }
                let entry = movesByBoardState.get(parentNode.boardState);
                if (!entry) {
                    entry = { moves: [], moveSet: new Set(), fileName: file.label };
                    movesByBoardState.set(parentNode.boardState, entry);
                }
                if (!entry.moveSet.has(node.san)) {
                    entry.moveSet.add(node.san);
                    entry.moves.push(node.san);
                }
            }
        }
    }

    let beforeNode = root;
    const beforePath: number[] = [];
    let lastFollowed: RepertoireWalkMove | null = null;

    for (const { node, position: path } of treeIteratorPlayedLine(root)) {
        if (node === root) continue;
        const mainlineIndex = path.length;
        if (!node.san) break;

        const mover: Color = node.halfMoves % 2 === 1 ? "white" : "black";
        if (mover === userSide) {
            const boardState = getBoardState(beforeNode.fen);
            const entry = movesByBoardState.get(boardState);
            const mistakeFile = mistakesByBoardState.get(boardState)?.get(node.san);
            const walkMove: RepertoireWalkMove = {
                mainlineIndex,
                path,
                beforePath: [...beforePath],
                beforeFen: beforeNode.fen,
                halfMoves: node.halfMoves,
                san: node.san,
            };
            if (entry?.moveSet.has(node.san)) {
                lastFollowed = walkMove;
            } else if (entry || mistakeFile !== undefined) {
                return {
                    kind: "deviation",
                    move: walkMove,
                    repertoireMoves: entry?.moves.slice(0, MAX_REPERTOIRE_DEVIATION_MOVES) ?? [],
                    fileName: entry?.fileName ?? mistakeFile ?? "",
                };
            }
        }

        beforePath.push(0);
        beforeNode = node;
    }

    return lastFollowed ? { kind: "followed", lastMove: lastFollowed } : { kind: "none" };
}
