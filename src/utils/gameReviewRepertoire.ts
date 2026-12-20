import type { Color } from "chessops";
import { matchUserSide } from "@/state/ownGamesIdentity";
import {
    type RepertoirePartialReason,
    type RepertoireSnapshot,
    indexedRepertoireColor,
} from "@/state/repertoireIndex";
import { ANNOTATION_INFO } from "./annotation";
import type { ReviewFact } from "./gameReview";
import { type GameHeaders, getBoardState, type TreeNode } from "./treeReducer";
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
          repertoireMoves: string[];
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
 * Finds the mainline move carrying the novelty mark (`N` / NAG 146), together with its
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

    while (beforeNode.children.length > 0) {
        const node = beforeNode.children[0];
        const mainlineIndex = beforePath.length + 1;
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
 * Compares the game's mainline against `snapshot` for `userSide` (O6).
 *
 * Refuses to draw conclusions from a partial index (for any of the three partial reasons), and
 * compares only positions where `userSide` is to move, deriving colour from root-anchored
 * `halfMoves` rather than `path.length % 2`.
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
    for (const file of snapshot.files) {
        const fileColor = indexedRepertoireColor(file);
        for (const chapter of file.chapters) {
            if (chapterOrientation(chapter.headers.orientation, fileColor) !== userSide) continue;
            const { nodes } = chapter;
            for (const node of nodes) {
                if (node.parent < 0 || node.san === null) continue;
                const parentNode = nodes[node.parent];
                if (!parentNode) continue;
                let entry = movesByBoardState.get(parentNode.boardState);
                if (!entry) {
                    entry = { moves: [], moveSet: new Set(), fileName: file.file.name };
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

    while (beforeNode.children.length > 0) {
        const node = beforeNode.children[0];
        const mainlineIndex = beforePath.length + 1;
        const path = [...beforePath, 0];
        if (!node.san) break;

        const mover: Color = node.halfMoves % 2 === 1 ? "white" : "black";
        if (mover === userSide) {
            const entry = movesByBoardState.get(getBoardState(beforeNode.fen));
            if (!entry || entry.moves.length === 0) break;

            const walkMove: RepertoireWalkMove = {
                mainlineIndex,
                path,
                beforePath: [...beforePath],
                beforeFen: beforeNode.fen,
                halfMoves: node.halfMoves,
                san: node.san,
            };
            if (entry.moveSet.has(node.san)) {
                lastFollowed = walkMove;
            } else {
                return {
                    kind: "deviation",
                    move: walkMove,
                    repertoireMoves: entry.moves.slice(0, MAX_REPERTOIRE_DEVIATION_MOVES),
                    fileName: entry.fileName,
                };
            }
        }

        beforePath.push(0);
        beforeNode = node;
    }

    return lastFollowed ? { kind: "followed", lastMove: lastFollowed } : { kind: "none" };
}
