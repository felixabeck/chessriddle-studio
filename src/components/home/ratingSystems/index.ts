import type { TFunction } from "i18next";
import type { ReviewTimeClass } from "@/bindings";
import type { MonthlyRating } from "@/utils/lichess/fide";
import { fideRatingSystem } from "./fide";

export type { MonthlyRating };

/** One kind of rating a system publishes, such as FIDE standard, rapid or blitz. */
export type RatingKind = { id: string; label: (t: TFunction) => string };

/** A player as an official rating system knows them, with their current rating per kind. */
export type RatedPlayer = {
    id: string;
    name: string;
    federation?: string | null;
    title?: string | null;
    birthYear?: number | null;
    photo?: string | null;
    /** Current rating per kind id; `null` when the player has no rating of that kind. */
    ratings: Record<string, number | null>;
};

/** Published ratings by month, per kind id, each list ordered by month. */
export type RatingHistory = Record<string, MonthlyRating[]>;

/**
 * An official rating system Studio can link a player to. FIDE is the only one today, and the
 * dialog and the card's ratings line name it directly; a national system adds one more of these
 * to `RATING_SYSTEMS`, its ID rule to `RATING_SYSTEM_ID_RULES` (the stored links cannot import
 * components), and its place in those two views.
 */
export type RatingSystem = {
    /** Stable id stored in player links. */
    id: string;
    label: string;
    /** The kinds of rating it publishes, in display order; the first is the main one. */
    kinds: readonly RatingKind[];
    isValidId: (id: string) => boolean;
    /** Candidates for a player name, best match first; no candidates for a name it cannot search. */
    search: (name: string) => Promise<RatedPlayer[]>;
    /** The player with this ID; a failure rejects. */
    player: (id: string) => Promise<RatedPlayer>;
    /** Absent when the system publishes no history. */
    history?: (id: string) => Promise<RatingHistory>;
    /** The kind id that applies to a game with this PGN time control (absent or unparseable too). */
    kindForGame: (timeControl: string | undefined) => string;
    /**
     * The kind ids a game counts under in statistics: `kindForGame`'s, or those of the speeds its
     * event's name names when the time control tells none.
     */
    kindsForGame: (
        timeControl: string | undefined,
        eventClasses: readonly ReviewTimeClass[],
    ) => readonly string[];
    profileUrl: (id: string) => string;
};

/** The rating systems this version ships, in display order. */
export const RATING_SYSTEMS: readonly RatingSystem[] = [fideRatingSystem];
