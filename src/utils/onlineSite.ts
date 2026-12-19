/** The online servers Studio tells apart by a game's `Site` header. */
export type OnlinePlatform = "lichess" | "chesscom";

/**
 * Pages of a server that relay a tournament or hold games from anywhere: the headers there are the
 * tournament's own, with over-the-board ratings. Mirrors `RELAY_PAGES` in
 * `src-tauri/src/db/online_game.rs`; `onlineSite.contract.json` holds both rules to the same sites.
 */
const RELAY_PAGES = ["lichess.org/broadcast/", "lichess.org/study/", "chess.com/events/"] as const;

/**
 * The online server a game's `Site` header names, or `null` for an over-the-board, relayed or
 * unknown site. Lichess sites start with `lichess` (also `en.lichess.org`, or a database's
 * `lichess.org INT`); Chess.com downloads carry `Chess.com` (sometimes with a suffix such as
 * `Chess.com INT blitz`) or a `chess.com` address. A relay page, Lichess's bare address (where
 * relayed tournaments without a page of their own are stored) and a hybrid event are over the
 * board, as in the native rule `db::online_game`.
 */
export function onlinePlatformOfSite(site: string | null | undefined): OnlinePlatform | null {
    const normalized = (site ?? "").trim().toLowerCase();
    if (normalized.split(/[^\p{L}\p{N}]+/u).includes("hybrid")) return null;
    const withoutScheme = normalized.replace(/^https?:\/\//, "");
    const hasScheme = withoutScheme !== normalized;
    const address = withoutScheme.replace(/^www\./, "").replace(/^en\./, "");
    if (RELAY_PAGES.some((page) => address.startsWith(page))) return null;
    if (hasScheme && address.replace(/\/+$/, "") === "lichess.org") return null;
    if (address.startsWith("lichess")) return "lichess";
    if (address.startsWith("chess.com")) return "chesscom";
    return null;
}
