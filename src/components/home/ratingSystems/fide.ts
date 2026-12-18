import type { ReviewTimeClass } from "@/bindings";
import { RATING_SYSTEM_ID_RULES } from "@/state/playerRatingLinks";
import { parseTimeControl } from "@/utils/clock";
import {
    FIDE_RATING_KINDS,
    type FidePlayer,
    type FideRatingKind,
    getFidePlayerById,
    getFideRatingHistory,
    searchFidePlayers,
} from "@/utils/lichess/fide";
import type { RatedPlayer, RatingKind, RatingSystem } from "./index";

/** The native FIDE search refuses a query longer than this many UTF-8 bytes. */
const MAX_SEARCH_BYTES = 100;

/**
 * The name to send to the FIDE search, or `null` when it cannot be searched as a name: empty after
 * trimming, over the native byte bound, all digits (the native route treats digits as an ID), or
 * without any letter (such as the PGN placeholder "?").
 */
export function searchableFideName(name: string): string | null {
    const trimmed = name.trim();
    if (trimmed === "") return null;
    if (new TextEncoder().encode(trimmed).length > MAX_SEARCH_BYTES) return null;
    if (/^[0-9]+$/.test(trimmed)) return null;
    if (!/\p{L}/u.test(trimmed)) return null;
    return trimmed;
}

const kinds: readonly RatingKind[] = [
    { id: "standard", label: (t) => t("Databases.FIDE.Standard") },
    { id: "rapid", label: (t) => t("Databases.FIDE.Rapid") },
    { id: "blitz", label: (t) => t("Databases.FIDE.Blitz") },
];

// FIDE classifies a game by its time for 60 moves: base time plus 60 increments. Milliseconds, as
// `parseTimeControl` returns them.
const BLITZ_MAX_MS = 10 * 60_000;
const RAPID_MAX_MS = 60 * 60_000;
const FIDE_MOVES_FOR_DURATION = 60;

/** FIDE's kind for the time one player gets for 60 moves. */
function kindForDuration(milliseconds: number): FideRatingKind {
    if (milliseconds <= BLITZ_MAX_MS) return "blitz";
    if (milliseconds < RAPID_MAX_MS) return "rapid";
    return "standard";
}

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
/** Nobody starts a game with less than this, so a smaller base time is in minutes. */
const SHORTEST_BASE_MS = 15_000;
/** Below this base time an increment of `LONG_INCREMENT_MS` or more shows that it is in minutes. */
const BLITZ_BASE_MS = 3 * MINUTE_MS;
const LONG_INCREMENT_MS = 5_000;

/**
 * Whether a PGN base time, meant to be seconds, was written in minutes, as databases often do:
 * "3+2", "15+10" and "90+30", while "60+1" and "30+0" are the bullet games they say they are.
 */
function isBaseInMinutes(baseMs: number, incrementMs: number): boolean {
    if (baseMs === 0) return false;
    return (
        baseMs < SHORTEST_BASE_MS || (baseMs < BLITZ_BASE_MS && incrementMs >= LONG_INCREMENT_MS)
    );
}

const MINUTES_IN_WORDS = /(\d{1,3})\s*(?:min|m\b|['’′](?!['’′]))/i;
const SECONDS_IN_WORDS = /(\d{1,3})\s*(?:sec|s\b|["”″]|''|’’|′′)/i;

/** The kind a PGN time control tells, in PGN notation or in words; none when it tells none. */
function statedKind(timeControl: string | undefined): FideRatingKind | undefined {
    if (!timeControl) return undefined;
    const control = timeControl.trim().replace(/^(\d+)\s*\+\s*(\d+)$/, "$1+$2");
    const periods = parseTimeControl(control);
    if (periods) {
        const { seconds: base, increment = 0, moves } = periods[0];
        const inMinutes =
            periods.length === 1 && moves === undefined && isBaseInMinutes(base, increment);
        // `seconds` and `increment` are milliseconds, so a base in minutes is 60 times as long.
        return kindForDuration(
            (inMinutes ? base * 60 : base) + FIDE_MOVES_FOR_DURATION * increment,
        );
    }
    const minutes = MINUTES_IN_WORDS.exec(control);
    if (minutes) {
        const increment = Number(SECONDS_IN_WORDS.exec(control)?.[1] ?? 0);
        return kindForDuration(
            Number(minutes[1]) * MINUTE_MS + FIDE_MOVES_FOR_DURATION * increment * SECOND_MS,
        );
    }
    if (/blitz|bullet|armageddon/i.test(control)) return "blitz";
    if (/rapid|schnell/i.test(control)) return "rapid";
    if (/classical|standard/i.test(control)) return "standard";
    return undefined;
}

const KIND_OF_CLASS: Record<ReviewTimeClass, FideRatingKind> = {
    bullet: "blitz",
    blitz: "blitz",
    rapid: "rapid",
    classical: "standard",
};

/**
 * FIDE's rating kind for a game: blitz up to 10 minutes for 60 moves, rapid under 60 minutes,
 * standard otherwise. A control that tells no kind counts as standard, the usual case for an
 * over-the-board tournament game.
 */
export function fideKindForGame(timeControl: string | undefined): FideRatingKind {
    return statedKind(timeControl) ?? "standard";
}

/**
 * The rating kinds a game counts under. A time control that tells none leaves it to the speeds in
 * the event's name; a "Rapid & Blitz" event's games count under both, since nothing tells them
 * apart.
 */
export function fideKindsForGame(
    timeControl: string | undefined,
    eventClasses: readonly ReviewTimeClass[],
): readonly FideRatingKind[] {
    const stated = statedKind(timeControl);
    if (stated) return [stated];
    if (eventClasses.length === 0) return ["standard"];
    return [...new Set(eventClasses.map((speed) => KIND_OF_CLASS[speed]))];
}

function ratedPlayer(player: FidePlayer): RatedPlayer {
    return {
        id: String(player.id),
        name: player.name,
        federation: player.federation,
        title: player.title,
        birthYear: player.year,
        photo: player.photo?.small,
        ratings: Object.fromEntries(FIDE_RATING_KINDS.map((kind) => [kind, player[kind] || null])),
    };
}

export const fideRatingSystem: RatingSystem = {
    id: "fide",
    label: "FIDE",
    kinds,
    isValidId: (id) => RATING_SYSTEM_ID_RULES.fide(id),
    async search(name) {
        const query = searchableFideName(name);
        if (query === null) return [];
        return (await searchFidePlayers(query)).map(ratedPlayer);
    },
    async player(id) {
        return ratedPlayer(await getFidePlayerById(id));
    },
    history: (id) => getFideRatingHistory(id),
    profileUrl: (id) => `https://ratings.fide.com/profile/${id}`,
    kindForGame: fideKindForGame,
    kindsForGame: fideKindsForGame,
};
