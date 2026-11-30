import { useAtomValue } from "jotai";
import useSWR from "swr/immutable";
import { linkedRatingId, playerRatingLinksAtom } from "@/state/playerRatingLinks";
import { normalizePlayerName } from "@/state/playerNameLinks";
import type { RatedPlayer, RatingHistory, RatingSystem } from "./index";

// Lookups never retry on their own: a failed request shows its message and a Retry action, so a
// rate-limited or offline service is not asked again and again. Results are kept per system and
// ID (or name) for the session, so the card line and the dialog share one request.
const LOOKUP_OPTIONS = { shouldRetryOnError: false } as const;

/** The ID the player is linked to in this rating system, if any. */
export function useLinkedRatingId(system: RatingSystem, playerName: string): string | undefined {
    const links = useAtomValue(playerRatingLinksAtom);
    return linkedRatingId(links, playerName, system.id);
}

export function useRatedPlayer(system: RatingSystem, id: string | undefined) {
    return useSWR<RatedPlayer>(
        id === undefined ? null : ["rating-player", system.id, id],
        () => system.player(id!),
        LOOKUP_OPTIONS,
    );
}

/** Absent data and no request when the system publishes no history. */
export function useRatingHistory(system: RatingSystem, id: string | undefined) {
    const history = system.history;
    return useSWR<RatingHistory>(
        id === undefined || !history ? null : ["rating-history", system.id, id],
        () => history!(id!),
        LOOKUP_OPTIONS,
    );
}

/** Called only while candidates are shown, so mounting is what starts the search. */
export function useRatingCandidates(system: RatingSystem, playerName: string) {
    return useSWR<RatedPlayer[]>(
        ["rating-search", system.id, normalizePlayerName(playerName)],
        () => system.search(playerName),
        LOOKUP_OPTIONS,
    );
}
