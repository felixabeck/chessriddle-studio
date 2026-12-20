/**
 * The opponent's own games for a preparation: read once per source from the starting position, so
 * the preparation can follow them through a move order the user's files do not hold.
 */
import { INITIAL_FEN } from "chessops/fen";
import type { DatabaseHandle, PositionSearchQuery, PositionStatsFilter } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { gameMainline, type MainlineStep } from "@/utils/gameMainline";
import { getBoardState } from "@/utils/treeReducer";

/** How many half-moves of each game are kept; deeper moves cannot start a transposition. */
const OPPONENT_GAME_PLIES = 60;

/** One of the opponent's games from the standard starting position: its main line, cut short. */
export type OpponentGame = readonly MainlineStep[];

const START_BOARD_STATE = getBoardState(INITIAL_FEN);

/**
 * The opponent's newest games (at most the 500 the position search returns) under `filter`, each
 * reduced to its first `OPPONENT_GAME_PLIES` moves. Games from another start or with unreadable
 * moves are left out one by one. `readOnly` never builds a search index.
 */
export async function fetchOpponentGames(
    file: DatabaseHandle,
    filter: PositionStatsFilter,
    signal: AbortSignal,
    readOnly: boolean,
): Promise<OpponentGame[]> {
    const query: PositionSearchQuery = {
        player1: filter.player1 ?? null,
        player2: filter.player2 ?? null,
        startDate: filter.startDate ?? null,
        includeUnknownResults: filter.includeUnknownResults ?? null,
        sampleOrder: "date",
        position: { fen: INITIAL_FEN, type_: "exact" },
        ...(readOnly ? { readOnly: true } : {}),
    };
    const [, games] = await tauri.searchPosition(
        file,
        query,
        // Its own progress id: a second search under one id cancels the first.
        `opponent-prep-games:${crypto.randomUUID()}`,
        { signal },
    );
    const reduced: OpponentGame[] = [];
    for (const game of games) {
        const mainline = gameMainline(game, OPPONENT_GAME_PLIES);
        if (mainline?.startBoardState !== START_BOARD_STATE || mainline.steps.length === 0)
            continue;
        reduced.push(mainline.steps);
    }
    return reduced;
}
