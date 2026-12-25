import type { DatabaseHandle, Player } from "@/bindings";
import { useSameSubjectSWR } from "@/hooks/useSameSubjectSWR";
import {
    errorUnlessCancelled,
    failureUnlessCancelled,
    safeFailureContext,
    warnSafely,
} from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { useDatabaseContentRevision } from "@/state/linkedCollections";
import { databaseHandleKey } from "@/utils/db";

/**
 * The selected player of a player list. A player opened by id (a saved preparation) or restored
 * with the tab may lie beyond the rows the list has read, and is then read on his own. `listed` is
 * false while the list has no answer yet: nothing is read before the rows can be looked through.
 * `unavailable` says that the database's search index cannot be read. A failed read shows no older
 * answer.
 */
export function useSelectedPlayer(
    file: DatabaseHandle,
    id: number | undefined,
    records: readonly Player[],
    listed: boolean,
): { player: Player | undefined; error: unknown; unavailable: boolean } {
    const row = records.find((record) => record.id === id);
    const missing = listed && id !== undefined && row === undefined ? id : null;
    const { revision, unavailable } = useDatabaseContentRevision(missing === null ? null : file);
    const { data, error } = useSameSubjectSWR(
        missing !== null && revision && !unavailable
            ? (["selected-player", file, missing, ...revision] as const)
            : null,
        `${databaseHandleKey(file)}:${missing}`,
        ([, database, player]) => tauri.getPlayer(database, player),
        {
            shouldRetryOnError: false,
            onError: (cause) => {
                if (errorUnlessCancelled(cause)) {
                    warnSafely(
                        `The selected player could not be read: ${safeFailureContext(cause).message}`,
                    );
                }
            },
        },
    );
    if (missing === null) return { player: row, error: undefined, unavailable: false };
    const failed = unavailable || failureUnlessCancelled(error) !== undefined;
    return { player: failed ? undefined : (data ?? undefined), error, unavailable };
}
