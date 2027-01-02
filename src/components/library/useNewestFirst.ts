import { notifications } from "@mantine/notifications";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { useSameSubjectSWR } from "@/hooks/useSameSubjectSWR";
import { errorUnlessCancelled, normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { capabilityKey } from "@/utils/pathCapabilities";
import type { LinkedCollectionController } from "./LinkedCollection";

/**
 * A games file's games by their place in the file, newest first; `null` while that is being read,
 * `undefined` when the file cannot be listed that way.
 */
export type NewestFirst = readonly number[] | null | undefined;

const isStaleGame = (error: unknown) => normalizeError(error).backendCategory === "stale-game";

/** A file that changed during the read is read once more; a second time it is a failure. */
async function readNewestFirst(index: DatabaseHandle, signal: AbortSignal) {
    try {
        return await tauri.linkedGamesNewestFirst(index, { signal });
    } catch (error) {
        if (signal.aborted || !isStaleGame(error)) throw error;
        return await tauri.linkedGamesNewestFirst(index, { signal });
    }
}

/**
 * The newest-first order of a linked collection's PGN file, read from its search index. Without a
 * collection, with an index that is unavailable, or after a failed read the list keeps the file's
 * order. The caller passes the collection's state: a subscription to it from here would take its
 * first answer for a change and list the whole Library again.
 */
export function useNewestFirst(
    linked: Pick<LinkedCollectionController, "current" | "ready" | "unavailable"> | null,
    fileName: string,
): NewestFirst {
    const { t } = useTranslation();
    const index = linked?.current.database ?? null;
    const key =
        linked?.ready && index
            ? (["linked-games-newest-first", index, linked.current.generation] as const)
            : null;
    const owner = useNativeRequestOwner(key);
    const { data, isLoading, error } = useSameSubjectSWR(
        key,
        index ? capabilityKey(index) : "",
        ([, database]) => owner!.run((signal) => readNewestFirst(database, signal)),
        {
            shouldRetryOnError: false,
            onError: (error) => {
                if (isStaleGame(error))
                    notifications.show({
                        color: "danger",
                        title: fileName,
                        message: t("Files.LineSection.Stale"),
                    });
                else notifyUnlessCancelled(fileName, error);
            },
        },
    );
    if (!linked || linked.unavailable) return undefined;
    // The order before is not the order of the file as it is now.
    if (!isLoading && error && errorUnlessCancelled(error)) return undefined;
    if (data) return data;
    return isLoading || !linked.ready ? null : undefined;
}

/**
 * The order for a file of `total` games. Between a write and the next read the order may be one of
 * another number of games: games it does not know were added at the file's end, so they are the
 * newest, and games the file no longer has are left out.
 */
export function orderOfGames(order: readonly number[], total: number): readonly number[] {
    if (order.length === total) return order;
    const known = new Set(order);
    const added: number[] = [];
    for (let index = total - 1; index >= 0; index -= 1) if (!known.has(index)) added.push(index);
    return [...added, ...order.filter((index) => index < total)];
}
