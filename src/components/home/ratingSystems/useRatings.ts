import { useAtomValue } from "jotai";
import { useCallback } from "react";
import { unstable_serialize, useSWRConfig } from "swr";
import useSWR from "swr/immutable";
import { linkedRatingId, playerRatingLinksAtom } from "@/state/playerRatingLinks";
import { normalizePlayerName } from "@/state/playerNameLinks";
import type { RatedPlayer, RatingHistory, RatingSystem } from "./index";

// Lookups never retry on their own: a failed request shows its message and a Retry action, so a
// rate-limited or offline service is not asked again and again. Results are kept per system and
// ID (or name) for the session, so the card line and the dialog share one request.
const LOOKUP_OPTIONS = { shouldRetryOnError: false } as const;

/** The ID the player is linked to in this rating system, if any; none without a system. */
export function useLinkedRatingId(
    system: RatingSystem | undefined,
    playerName: string,
): string | undefined {
    const links = useAtomValue(playerRatingLinksAtom);
    return system === undefined ? undefined : linkedRatingId(links, playerName, system.id);
}

export function useRatedPlayer(system: RatingSystem, id: string | undefined) {
    return useSWR<RatedPlayer>(
        id === undefined ? null : ["rating-player", system.id, id],
        () => system.player(id!),
        LOOKUP_OPTIONS,
    );
}

function ratingHistoryKey(system: RatingSystem, id: string) {
    return ["rating-history", system.id, id] as const;
}

/** Absent data and no request without a system, without an ID, or when it publishes no history. */
export function useRatingHistory(system: RatingSystem | undefined, id: string | undefined) {
    const history = system?.history;
    return useSWR<RatingHistory>(
        system === undefined || id === undefined || !history ? null : ratingHistoryKey(system, id),
        () => history!(id!),
        LOOKUP_OPTIONS,
    );
}

/**
 * Loads a player's rating history for an explicit user action: a history already loaded this
 * session is reused, while a missing entry or an earlier failure is requested again. The result is
 * stored where `useRatingHistory` reads it; a failure rejects. `undefined` when the system
 * publishes no history.
 */
export function useLoadRatingHistory() {
    const { cache, mutate } = useSWRConfig();
    return useCallback(
        async (system: RatingSystem, id: string): Promise<RatingHistory | undefined> => {
            const history = system.history;
            if (!history) return undefined;
            const key = ratingHistoryKey(system, id);
            const cached = cache.get(unstable_serialize(key))?.data as RatingHistory | undefined;
            if (cached) return cached;
            return mutate<RatingHistory>(key, history(id), { revalidate: false });
        },
        [cache, mutate],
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
