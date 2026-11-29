import type { Color } from "chessops";
import type { NormalizedGame, ReviewPlatform } from "@/bindings";

/** Highest game rating the review cache accepts; mirrors native `MAX_GAME_RATING`. The lowest is 1. */
export const MAX_GAME_RATING = 4_000;

/** The player's rating, the opponent's rating and the platform of one game (step 3c). */
export interface ReviewGameFacts {
    userRating: number | null;
    opponentRating: number | null;
    platform: ReviewPlatform;
}

function gameRating(value: number | null | undefined): number | null {
    return typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 1 &&
        value <= MAX_GAME_RATING
        ? value
        : null;
}

/**
 * Derives the three closed platform values from a game's `Site` header. The raw text is never
 * stored or sent: Lichess game addresses contain `lichess.org`; Chess.com downloads carry
 * `Chess.com` (sometimes with a suffix such as `Chess.com INT blitz`) or a `chess.com/` address.
 */
function reviewPlatformOfSite(site: string | null | undefined): ReviewPlatform {
    const normalized = (site ?? "").trim().toLowerCase();
    if (normalized.includes("lichess.org")) return "lichess";
    if (normalized.startsWith("chess.com") || normalized.includes("chess.com/")) return "chesscom";
    return "other";
}

/** Ratings outside 1 to MAX_GAME_RATING (inclusive) and non-integers become null, so the cache never refuses them. */
export function reviewGameFacts(
    game: Pick<NormalizedGame, "white_elo" | "black_elo" | "site">,
    userSide: Color,
): ReviewGameFacts {
    const whiteRating = gameRating(game.white_elo);
    const blackRating = gameRating(game.black_elo);
    return {
        userRating: userSide === "white" ? whiteRating : blackRating,
        opponentRating: userSide === "white" ? blackRating : whiteRating,
        platform: reviewPlatformOfSite(game.site),
    };
}
