import { makeFen } from "chessops/fen";
import { parsePgn } from "chessops/pgn";
import { makeSanAndPlay, parseSan } from "chessops/san";
import type { NormalizedGame } from "@/bindings";
import { positionFromFen } from "@/utils/chessops";
import { getBoardState, normalizeFen } from "@/utils/treeReducer";

/** One move of a game's main line: its SAN as chessops writes it, and the position after it. */
export type MainlineStep = { san: string; boardState: string };

export type GameMainline = {
    /** The normalized FEN the game starts from. */
    startFen: string;
    /** `getBoardState` of the start. */
    startBoardState: string;
    /** The legal prefix of the main line; comments, variations and NAGs are left out. */
    steps: MainlineStep[];
};

/**
 * The legal prefix of a database game's main line, at most `maxPlies` moves. `null` when the start
 * FEN or the move text cannot be read.
 */
export function gameMainline(
    game: Pick<NormalizedGame, "fen" | "moves">,
    maxPlies = Number.POSITIVE_INFINITY,
): GameMainline | null {
    const startFen = normalizeFen(game.fen);
    const [pos] = positionFromFen(startFen);
    if (!pos) return null;
    let parsed;
    try {
        parsed = parsePgn(game.moves ?? "")[0];
    } catch {
        return null;
    }
    if (!parsed) return null;
    const steps: MainlineStep[] = [];
    for (const node of parsed.moves.mainline()) {
        if (steps.length >= maxPlies) break;
        const move = parseSan(pos, node.san);
        if (!move) break;
        const san = makeSanAndPlay(pos, move);
        steps.push({ san, boardState: getBoardState(makeFen(pos.toSetup())) });
    }
    return { startFen, startBoardState: getBoardState(startFen), steps };
}
