/** A repertoire's colour: the side its moves are prepared for. */
export type RepertoireColor = "white" | "black";

/**
 * A repertoire's colour (O2 of the three-views plan): the colour most of its usable games carry in
 * their own `Orientation`, White on a tie or when none has one. The one implementation, read by the
 * repertoire document and by the repertoire index.
 */
export function repertoireColorOf(
    games: readonly { usable: boolean; ownColor?: RepertoireColor | undefined }[],
): RepertoireColor {
    let white = 0;
    let black = 0;
    for (const game of games) {
        if (!game.usable) continue;
        if (game.ownColor === "white") white += 1;
        else if (game.ownColor === "black") black += 1;
    }
    return black > white ? "black" : "white";
}
