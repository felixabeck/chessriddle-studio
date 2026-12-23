import { useAtomValue } from "jotai";
import { useEffect, useMemo, useRef } from "react";
import type { DatabaseHandle } from "@/bindings";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { useSameSubjectSWR } from "@/hooks/useSameSubjectSWR";
import { useDatabaseWritesRevision } from "@/platform/databaseWrites";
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
 * name is one of the user's names. The names and the databases are the subject: another identity
 * discards an earlier lookup. The content of those databases is in the key too, so a changed one is
 * looked up again while the sources found before stay. A lookup with a failed database is repeated
 * on the next mount.
 */
export function useOwnTournamentSources(): {
    data: OwnTournamentSources | undefined;
    error: unknown;
} {
    const sessions = useAtomValue(sessionsAtom);
    const identity = useAtomValue(ownGamesIdentityAtom);
    const ownNames = useAtomValue(effectiveOwnNamesAtom);
    const { data: listing, error: listingError } = useDatabaseList();

    const candidates = useMemo<(Candidate & { generation: string | null })[] | undefined>(() => {
        if (!listing) return undefined;
        const generations = new Map(
            listing.collections?.map(({ id, generation }) => [id, generation]),
        );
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
                          generation:
                              item.markedSource.kind === "collection"
                                  ? (generations.get(item.markedSource.id) ?? null)
                                  : null,
                      },
                  ]
                : [],
        );
    }, [listing, sessions, identity]);

    const names = useMemo(() => [...ownNames].sort(), [ownNames]);
    const writes = useDatabaseWritesRevision(candidates?.map(({ file }) => file) ?? []);
    const subject = JSON.stringify([
        names,
        candidates?.map(({ file, title }) => [databaseHandleKey(file), title]),
    ]);
    const key =
        candidates === undefined || names.length === 0
            ? null
            : ([
                  "own-tournament-sources",
                  subject,
                  candidates.map(({ generation }) => generation),
                  writes,
              ] as const);
    const owner = useNativeRequestOwner(key);
    const { data, error, reread } = useSameSubjectSWR(key, subject, () =>
        owner!.run((signal) => lookUpOwnSources(candidates ?? [], new Set(names), signal)),
    );
    // Only an answer kept from an earlier mount is there on the first render.
    const atMount = useRef({ data, reread });
    useEffect(() => {
        const { data: kept, reread: readAgain } = atMount.current;
        if (kept && kept.failed.length > 0) readAgain();
    }, []);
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
