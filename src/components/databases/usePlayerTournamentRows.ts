import type { TFunction } from "i18next";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle, PlayerTournament } from "@/bindings";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { useSameSubjectSWR } from "@/hooks/useSameSubjectSWR";
import { failureUnlessCancelled } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { useDatabaseContentRevision } from "@/state/linkedCollections";
import { databaseHandleKey } from "@/utils/db";

/** One database and the ids its player (or the user) has there. */
export type PlayerTournamentSource = {
    file: DatabaseHandle;
    playerIds: readonly number[];
    /** Shown under each tournament when the table merges several databases. */
    databaseTitle?: string;
    /** False for a linked collection's search index, which is never written. */
    writable?: boolean;
};

/**
 * What a card's Tournaments tab shows: the user's own tournaments on the Personal card, a database
 * player's on the player card.
 */
export type TournamentsTabView =
    | { kind: "loading" }
    /** No own name or no own player in any database: the tab points to Coach → Your games. */
    | { kind: "none" }
    /** The lookup as a whole failed (the database listing could not be read). */
    | { kind: "failed"; notices: string[] }
    | { kind: "ready"; sources: PlayerTournamentSource[]; notices: string[] };

export type PlayerTournamentRowsState =
    /** No source: nothing is read. */
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ready"; rows: PlayerTournament[] }
    | { kind: "failed"; message: string };

/** The ids sorted and without duplicates: the native command counts distinct ids. */
export function distinctIds(ids: readonly number[]): number[] {
    return [...new Set(ids)].sort((a, b) => a - b);
}

/** The message for a database whose search index cannot be read. */
export function unavailableIndexMessage(t: TFunction): string {
    return t("Collections.Unavailable", {
        defaultValue:
            "The search index is unavailable. Retry, or select the collection's source file again.",
    });
}

/**
 * One source's tournaments, keyed by its database content revision; the rows before stay until the
 * new ones arrive. A cancelled read changes nothing; only a real failure gives a (typed) message.
 * A `null` source reads nothing (`idle`).
 */
export function usePlayerTournamentRows(
    source: PlayerTournamentSource | null,
): PlayerTournamentRowsState {
    const { t } = useTranslation();
    const { revision, unavailable } = useDatabaseContentRevision(source?.file);
    const playerIds = source?.playerIds;
    const ids = useMemo(() => (playerIds ? distinctIds(playerIds) : []), [playerIds]);
    const requestKey =
        source && revision && !unavailable
            ? (["player-tournaments", source.file, ids, ...revision] as const)
            : null;
    const owner = useNativeRequestOwner(requestKey);
    const { data, error } = useSameSubjectSWR(
        requestKey,
        source ? `${databaseHandleKey(source.file)}:${ids.join()}` : "",
        ([, file, requested]) =>
            owner!.run((signal) => tauri.getPlayerTournaments(file, requested, { signal })),
    );
    const failure =
        source && unavailable
            ? unavailableIndexMessage(t)
            : inlineFailureMessage(
                  failureUnlessCancelled(error),
                  "database",
                  t("Databases.LoadError.Title"),
              );
    const hasSource = source !== null;
    return useMemo(
        () =>
            !hasSource
                ? { kind: "idle" }
                : failure !== undefined
                  ? { kind: "failed", message: failure }
                  : data
                    ? { kind: "ready", rows: data }
                    : { kind: "loading" },
        [data, failure, hasSource],
    );
}
