import { getPGN, getVariationLine, type CoachMarks } from "@/utils/chess";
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
 * The game text within `maxBytes` and whether it kept the variations. For the Coach's own reading
 * (`coachMarks` "readable") each step with comments is tried with arrows and square marks first: the PGN with comments and
 * variations when that fits; otherwise only the line through `position`, first with and then
 * (unless `keepComments`) without comments; an empty text when nothing fits.
 */
function fitGameText(
    root: TreeNode,
    headers: GameHeaders,
    position: readonly number[],
    maxBytes: number,
    keepComments: boolean,
    coachMarks: CoachMarks,
): { text: string; variations: boolean } {
    const fits = (text: string) => encoder.encode(text).length <= maxBytes;
    // Arrows and square marks are for the Coach's own reading, never among the player's words.
    const readable = coachMarks === "readable";
    const write = (tree: TreeNode, comments: boolean, variations: boolean, drawings = false) =>
        getPGN(tree, {
            headers,
            glyphs: true,
            comments,
            variations,
            extraMarkups: false,
            coachMarks,
            drawings,
        });
    if (readable) {
        const drawn = write(root, true, true, true);
        if (fits(drawn)) return { text: drawn, variations: true };
    }
    const whole = write(root, true, true);
    if (fits(whole)) return { text: whole, variations: true };
    const line = currentLine(root, position);
    if (readable) {
        const drawn = write(line, true, false, true);
        if (fits(drawn)) return { text: drawn, variations: false };
    }
    const commented = write(line, true, false);
    if (fits(commented)) return { text: commented, variations: false };
    if (keepComments) return { text: "", variations: false };
    const bare = write(line, false, false);
    return { text: fits(bare) ? bare : "", variations: false };
}

/**
 * The game as the Coach is told it: the PGN with comments and variations when that fits the
 * bound; otherwise only the line the board is on (always whole up to the board's position), first
 * with and then without comments. A game whose bare line is still too long is left out. The
 * caller gives the headers, the root and the bound; the board's turns use 24 KiB.
 * The import of annotated games, which never drops comments, uses `commentedGameText` (Coach 5b,
 * H2); both go through `fitGameText`, whose one choice is whether comments may be dropped.
 * `coachMarks` says how the Coach's own comments appear: readable where the Coach reads the game,
 * left out where only the player's words are collected. Where the Coach reads the game, its arrows
 * and square marks are written too, and are the first to go when the text is too long.
 */
export function coachGameContext(
    root: TreeNode,
    headers: GameHeaders,
    position: readonly number[],
    maxBytes: number,
    coachMarks: CoachMarks,
): string {
    return fitGameText(root, headers, position, maxBytes, false, coachMarks).text;
}

/**
 * The game text a caller that never drops comments sends (the main line when the variations do
 * not fit), and whether it kept the variations: `null` when even the main line with its comments
 * is longer than `maxBytes`.
 */
export function commentedGameText(
    root: TreeNode,
    headers: GameHeaders,
    coachMarks: CoachMarks,
    maxBytes: number = MAX_COACH_GAME_BYTES,
): { text: string; variations: boolean } | null {
    const fitted = fitGameText(root, headers, [], maxBytes, true, coachMarks);
    return fitted.text === "" ? null : fitted;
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
        game: coachGameContext(root, headers, position, MAX_COACH_GAME_BYTES, "readable"),
    };
}
