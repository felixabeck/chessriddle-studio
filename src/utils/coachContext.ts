import { getPGN, getVariationLine } from "@/utils/chess";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";

/** The bound the native side enforces on the game text of a turn. */
export const MAX_COACH_GAME_BYTES = 24 * 1024;

const encoder = new TextEncoder();

/**
 * The line through `position` and on along the first continuation, without side variations. The
 * nodes are shallow copies: only their child lists differ from the game's.
 */
function currentLine(root: TreeNode, position: readonly number[]): TreeNode {
    const copy: TreeNode = { ...root, children: [] };
    let source = root;
    let target = copy;
    for (let depth = 0; ; depth++) {
        const next = source.children[depth < position.length ? position[depth] : 0];
        if (!next) return copy;
        const child: TreeNode = { ...next, children: [] };
        target.children = [child];
        source = next;
        target = child;
    }
}

/**
 * The game as the Coach is told it: the PGN with comments and variations when that fits the
 * bound; otherwise only the line the board is on (always whole up to the board's position), first
 * with and then without comments. A game whose bare line is still too long is left out. The
 * caller gives the headers, the root and the bound; the board's turns use 24 KiB.
 */
export function coachGameContext(
    root: TreeNode,
    headers: GameHeaders,
    position: readonly number[],
    maxBytes: number = MAX_COACH_GAME_BYTES,
): string {
    const fits = (text: string) => encoder.encode(text).length <= maxBytes;
    const write = (tree: TreeNode, comments: boolean, variations: boolean) =>
        getPGN(tree, { headers, glyphs: true, comments, variations, extraMarkups: false });
    const whole = write(root, true, true);
    if (fits(whole)) return whole;
    const line = currentLine(root, position);
    const commented = write(line, true, false);
    if (fits(commented)) return commented;
    const bare = write(line, false, false);
    return fits(bare) ? bare : "";
}

/** What a turn at the board is told about the game: its root, the moves to the position and the game. */
export type BoardTurnGame = {
    startFen: string;
    moves: string[];
    game: string;
};

/**
 * The game part of a turn at the board, shared by the board's own turn and a personal turn with
 * a board part (step 4, K1): the root's FEN, the UCI moves from the root to `position`, and the
 * game text within the board's 24 KiB.
 */
export function boardTurnGame(
    root: TreeNode,
    headers: GameHeaders,
    position: readonly number[],
): BoardTurnGame {
    return {
        startFen: root.fen,
        moves: getVariationLine(root, [...position]),
        game: coachGameContext(root, headers, position),
    };
}
