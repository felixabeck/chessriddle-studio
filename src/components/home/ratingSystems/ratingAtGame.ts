import type { ReviewTimeClass } from "@/bindings";
import type { MonthlyRating, RatingHistory, RatingSystem } from "./index";

/** A published rating for one game: the rating and the month ("YYYY-MM") of the list it is from. */
export type GameRating = { rating: number; month: string };

/** The facts of a game its official rating is picked by. */
export type RatingGameFacts = {
    date: string | null | undefined;
    timeControl: string | null | undefined;
    /** The speeds the event's name names (`eventNameClasses`). */
    eventClasses: readonly ReviewTimeClass[];
};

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
 * The system's rating for one game: the kind it is played in, at the game's date. The time
 * control tells the kind, else the event's name. A game that may be of two kinds ("Rapid & Blitz")
 * gets none, and there is no fallback to another kind: a rapid game of a player without a rapid
 * rating gets none.
 * The suggestion in Game info and the card's fill both use this one rule.
 */
export function ratingForGame(
    system: Pick<RatingSystem, "kindsForGame">,
    history: RatingHistory,
    game: RatingGameFacts,
): GameRating | null {
    const [kind, ...otherKinds] = system.kindsForGame(
        game.timeControl ?? undefined,
        game.eventClasses,
    );
    if (kind === undefined || otherKinds.length > 0) return null;
    return ratingAtGameDate(history[kind] ?? [], game.date);
}
