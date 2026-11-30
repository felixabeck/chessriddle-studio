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

/**
 * FIDE's rating kind for a game: blitz up to 10 minutes for 60 moves, rapid under 60 minutes,
 * standard otherwise. A missing or unreadable control counts as standard, the usual case for an
 * over-the-board tournament game.
 */
export function fideKindForGame(timeControl: string | undefined): FideRatingKind {
    const first = timeControl ? parseTimeControl(timeControl.trim())?.[0] : undefined;
    if (!first) return "standard";
    const duration = first.seconds + FIDE_MOVES_FOR_DURATION * (first.increment ?? 0);
    if (duration <= BLITZ_MAX_MS) return "blitz";
    if (duration < RAPID_MAX_MS) return "rapid";
    return "standard";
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
};
