import { useAtomValue } from "jotai";
import { useMemo } from "react";
import useSWRImmutable from "swr/immutable";
import type { DatabaseHandle } from "@/bindings";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { errorUnlessCancelled, failureUnlessCancelled } from "@/platform/errors";
import { effectiveOwnNamesAtom, ownGamesIdentityAtom, sessionsAtom } from "@/state/atoms";
import { normalizeOwnName } from "@/state/ownGamesIdentity";
import { resolveGameSourceCatalog } from "@/utils/coach/gameSources";
import { databaseHandleKey, query_players } from "@/utils/db";
import type { PlayerTournamentSource, TournamentsTabView } from "./usePlayerTournamentRows";

/** The most players one name search returns; `get_players` pages hold at most 1000 rows. */
export const OWN_PLAYER_SEARCH_PAGE_SIZE = 1000;

export type OwnSourceFailure = { file: DatabaseHandle; title: string; error: unknown };

export type OwnTournamentSources = {
    /** The user's own databases with an own player, with every matching player id. */
    sources: PlayerTournamentSource[];
    /** Databases whose own-player lookup failed. */
    failed: OwnSourceFailure[];
};

type Candidate = { file: DatabaseHandle; title: string; writable: boolean };

/** The search text for one own name: its longest word, so "Beck, Felix" and "Felix Beck" meet. */
export function ownNameSearchToken(name: string): string {
    return name
        .split(/[\s,]+/)
        .filter(Boolean)
        .reduce((longest, word) => (word.length > longest.length ? word : longest), "");
}

/**
 * Looks up the own players of each candidate database. Every matching id is kept (the native
 * command refuses an over-cap set as a failure, never a silent subset). A database whose lookup
 * fails is reported and the others continue; a cancellation ends the whole lookup.
 */
export async function lookUpOwnSources(
    candidates: readonly Candidate[],
    ownNames: ReadonlySet<string>,
    signal: AbortSignal,
): Promise<OwnTournamentSources> {
    const tokens = [...new Set([...ownNames].map(ownNameSearchToken).filter(Boolean))];
    const sources: PlayerTournamentSource[] = [];
    const failed: OwnSourceFailure[] = [];
    for (const { file, title, writable } of candidates) {
        const ids = new Set<number>();
        try {
            for (const token of tokens) {
                const players = await query_players(
                    file,
                    {
                        name: token,
                        options: {
                            direction: "asc",
                            sort: "id",
                            skipCount: true,
                            page: 1,
                            pageSize: OWN_PLAYER_SEARCH_PAGE_SIZE,
                        },
                    },
                    { signal },
                );
                for (const player of players.data) {
                    const normalized = normalizeOwnName(player.name);
                    if (normalized !== null && ownNames.has(normalized)) ids.add(player.id);
                }
            }
        } catch (error) {
            if (signal.aborted || errorUnlessCancelled(error) === null) throw error;
            failed.push({ file, title, error });
            continue;
        }
        if (ids.size > 0) {
            sources.push({
                file,
                playerIds: [...ids].sort((a, b) => a - b),
                databaseTitle: title,
                writable,
            });
        }
    }
    return { sources, failed };
}

/**
 * The databases holding the user's own games — the Coach's own-games identity: connected
 * accounts not switched off and sources marked by hand — with the ids of the players there whose
 * name is one of the user's names. Keyed by the names and the databases, so a changed identity
 * discards an earlier lookup by key, never by arrival order.
 */
export function useOwnTournamentSources(): {
    data: OwnTournamentSources | undefined;
    error: unknown;
} {
    const sessions = useAtomValue(sessionsAtom);
    const identity = useAtomValue(ownGamesIdentityAtom);
    const ownNames = useAtomValue(effectiveOwnNamesAtom);
    const { data: listing, error: listingError } = useDatabaseList();

    const candidates = useMemo<Candidate[] | undefined>(() => {
        if (!listing) return undefined;
        return resolveGameSourceCatalog({
            collectionsSupported: listing.collections !== undefined,
            collections: listing.collections ?? [],
            databases: listing.databases,
            unread: listing.unread,
            sessions,
            identity,
        }).flatMap((item) =>
            item.active && item.status === "ready" && item.database
                ? [
                      {
                          file: item.database,
                          title: item.databaseTitle ?? item.title,
                          // A linked collection's database is its search index.
                          writable: item.markedSource.kind !== "collection",
                      },
                  ]
                : [],
        );
    }, [listing, sessions, identity]);

    const names = useMemo(() => [...ownNames].sort(), [ownNames]);
    const key =
        candidates === undefined || names.length === 0
            ? null
            : ([
                  "own-tournament-sources",
                  names,
                  candidates.map(({ file, title }) => [databaseHandleKey(file), title]),
              ] as const);
    const owner = useNativeRequestOwner(key);
    const { data, error } = useSWRImmutable(key, () =>
        owner!.run((signal) => lookUpOwnSources(candidates ?? [], new Set(names), signal)),
    );
    // A listing error matters only while there is no lookup result; a failed revalidation keeps the
    // last listing and never discards sources already found.
    const failure =
        data === undefined
            ? (failureUnlessCancelled(error) ?? failureUnlessCancelled(listingError))
            : undefined;
    const noNames = names.length === 0;
    return useMemo(
        () => (noNames ? { data: NO_OWN_SOURCES, error: undefined } : { data, error: failure }),
        [noNames, data, failure],
    );
}

const NO_OWN_SOURCES: OwnTournamentSources = { sources: [], failed: [] };

/** The Personal card's Tournaments tab from the own-player lookup, with each failure's typed message. */
export function ownTournamentsView(
    own: ReturnType<typeof useOwnTournamentSources>,
    fallback: string,
): TournamentsTabView {
    const message = (error: unknown) =>
        inlineFailureMessage(error, "database", fallback) ?? fallback;
    if (own.error !== undefined) return { kind: "failed", notices: [message(own.error)] };
    if (!own.data) return { kind: "loading" };
    const { sources, failed } = own.data;
    if (sources.length === 0 && failed.length === 0) return { kind: "none" };
    return {
        kind: "ready",
        sources,
        notices: failed.map(({ title, error }) => `${title}: ${message(error)}`),
    };
}
