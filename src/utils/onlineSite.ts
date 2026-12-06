/** The online servers Studio tells apart by a game's `Site` header. */
export type OnlinePlatform = "lichess" | "chesscom";

/**
 * The online server a game's `Site` header names, or `null` for an over-the-board or unknown
 * site. Lichess game addresses contain `lichess.org` (also `en.lichess.org`, or a database's
 * `lichess.org INT`); Chess.com downloads carry `Chess.com` (sometimes with a suffix such as
 * `Chess.com INT blitz`) or a `chess.com` address.
 */
export function onlinePlatformOfSite(site: string | null | undefined): OnlinePlatform | null {
    const normalized = (site ?? "").trim().toLowerCase();
    if (normalized.includes("lichess.org")) return "lichess";
    const address = normalized.replace(/^https?:\/\//, "").replace(/^www\./, "");
    if (address.startsWith("chess.com") || normalized.includes("chess.com/")) return "chesscom";
    return null;
}
