import type { NormalizedGame } from "@/bindings";
import type { NativeReadOptions } from "@/platform/tauri";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { getBoardState, locateBoardState } from "@/utils/treeReducer";
import { formatSheetPlayers } from "./gameSheet";
import { lessonOriginLabel } from "./notebook";
import { computeAnalysisKeyFromRoot, computeReviewDateKey } from "./reviewDocuments";

/**
 * What still names a stored game after an edit of its comments, side lines or evaluations. Such an
 * edit replaces the content id, which covers the whole move text, so a link made before it finds
 * no game by that id.
 */
export type StoredGameIdentity =
    | {
          kind: "players";
          /** Both players as `formatSheetPlayers` writes them. */
          players: string;
          dateKey: string | null;
          /** Start position and main line; `null` on a link saved before links carried it. */
          analysisKey: string | null;
      }
    | {
          kind: "lesson";
          /** The origin label the lesson stored (`lessonOriginLabel`). */
          label: string;
          /** The lesson's position, which the game must hold. */
          positionFen: string | null;
      };

export function playersIdentity(game: {
    white: string;
    black: string;
    dateKey: string | null;
    analysisKey: string;
}): StoredGameIdentity {
    return {
        kind: "players",
        players: formatSheetPlayers(game.white, game.black),
        dateKey: game.dateKey,
        analysisKey: game.analysisKey,
    };
}

/**
 * Whether a match names the game by itself: it then has the same players, date and main line. Any
 * other match is good only as the single one of its source.
 */
export function identityIsDecisive(identity: StoredGameIdentity): boolean {
    return identity.kind === "players" && identity.analysisKey !== null;
}

/**
 * Whether `game` fits `identity`. Its moves are read only when the cheaper header fields fit.
 * Rejects when reading the moves fails or is cancelled.
 */
export async function gameFitsIdentity(
    game: NormalizedGame,
    identity: StoredGameIdentity,
    options?: NativeReadOptions,
): Promise<boolean> {
    if (identity.kind === "players") {
        if (
            formatSheetPlayers(game.white, game.black).toLowerCase() !==
                identity.players.toLowerCase() ||
            computeReviewDateKey(game.date) !== identity.dateKey
        ) {
            return false;
        }
        if (identity.analysisKey === null) return true;
        const { root } = await databaseGameToTree(game, undefined, options);
        return (await computeAnalysisKeyFromRoot(root)) === identity.analysisKey;
    }
    if (lessonOriginLabel(game) !== identity.label) return false;
    if (identity.positionFen === null) return true;
    const { root } = await databaseGameToTree(game, undefined, options);
    return locateBoardState(root, [], getBoardState(identity.positionFen)) !== null;
}
