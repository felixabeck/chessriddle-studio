import type { MonthlyRating, RatingHistory, RatingSystem } from "./index";

/** A published rating for one game: the rating and the month ("YYYY-MM") of the list it is from. */
export type GameRating = { rating: number; month: string };

/**
 * The game's month as "YYYY-MM" from a PGN date as stored (`2026.03.15`, `2026.3.??`), or `null`
 * when the year or the month is unknown or the month is outside 1–12. The day is not needed.
 */
export function gameMonth(date: string | null | undefined): string | null {
    const match = date?.trim().match(/^(\d{4})\.(\d{1,2})\.[\d?]{1,2}$/);
    if (!match) return null;
    const month = Number(match[2]);
    if (month < 1 || month > 12) return null;
    return `${match[1]}-${String(month).padStart(2, "0")}`;
}

/**
 * The rating valid at the game's date: the latest list published in or before the game's month.
 * `null` for an unknown month or a game before the first published list.
 */
export function ratingAtGameDate(
    history: readonly MonthlyRating[],
    date: string | null | undefined,
): GameRating | null {
    const month = gameMonth(date);
    if (month === null) return null;
    let found: MonthlyRating | null = null;
    for (const entry of history) {
        if (entry.month > month) break;
        found = entry;
    }
    return found ? { rating: found.rating, month: found.month } : null;
}

/**
 * The system's rating for one game: the kind its time control falls under, at the game's date.
 * There is no fallback to another kind: a rapid game of a player without a rapid rating gets none.
 * The suggestion in Game info and the card's fill both use this one rule.
 */
export function ratingForGame(
    system: Pick<RatingSystem, "kindForGame">,
    history: RatingHistory,
    game: { date: string | null | undefined; timeControl: string | null | undefined },
): GameRating | null {
    const kind = system.kindForGame(game.timeControl ?? undefined);
    return ratingAtGameDate(history[kind] ?? [], game.date);
}
