import { notifications } from "@mantine/notifications";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import type { DatabaseHandle, NormalizedGame } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { recordDatabaseWrite } from "@/platform/databaseWrites";
import { errorUnlessCancelled } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { forgetDeletedGame } from "./databaseTabGames";
import { refreshDatabaseGameQueriesOrNotify } from "./databaseMutation";

type DeleteSnapshot = {
    game: NormalizedGame;
    database: Pick<SuccessDatabaseInfo, "file" | "title">;
};

/**
 * The "Delete game" flow every database game list shares: the confirm dialog's target, the
 * delete (a linked collection's game through its collection, any other through the database),
 * the failure notice, and the refresh of the database's game, player and tournament lists.
 *
 * `onDeleted` runs once the game is gone and before the refresh, while the list still shows its
 * old rows; `onRefreshed` runs after the refresh settled, failed or not. Neither runs after a
 * failed delete. A delete is refused when the listed game changed, no longer exists or its number
 * now belongs to another game; the lists are then refreshed too. The delete goes on after
 * the owner unmounted, and a failure is still reported; every notice names the database, because
 * another one may be on screen by then.
 */
export function useDeleteDatabaseGame({
    onDeleted,
    onRefreshed,
}: {
    onDeleted?: (file: DatabaseHandle, gameId: number) => void;
    onRefreshed?: (file: DatabaseHandle, gameId: number) => void;
} = {}) {
    const { t } = useTranslation();
    const { cache, mutate: globalMutate } = useSWRConfig();
    const [deleting, setDeleting] = useState(false);
    const [snapshot, setSnapshot] = useState<DeleteSnapshot | null>(null);
    const deletionPending = useRef(false);
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);

    const requestDelete = useCallback(
        (game: NormalizedGame, database: DeleteSnapshot["database"]) => {
            setSnapshot({ game, database });
        },
        [],
    );

    const confirmDelete = async () => {
        if (!snapshot || deletionPending.current) return;
        const {
            game,
            database: { file, title },
        } = snapshot;
        deletionPending.current = true;
        setDeleting(true);
        const refreshLists = (refreshFailedTitle: string) =>
            refreshDatabaseGameQueriesOrNotify({
                file,
                cache,
                mutate: globalMutate,
                refreshFailedTitle,
            });
        try {
            try {
                if (game.linked) {
                    try {
                        await tauri.editLinkedCollection(
                            game.linked.collection,
                            game.linked.generation,
                            { kind: "delete", games: [game.linked] },
                        );
                    } finally {
                        // Readers keyed on the write revision re-read now, as after
                        // `deleteDbGame`, also when a failed edit may still have applied.
                        recordDatabaseWrite([file]);
                    }
                } else await tauri.deleteDbGame(file, game.id, game.stamp ?? "");
            } catch (error) {
                const failure = errorUnlessCancelled(error);
                if (
                    failure?.backendCategory === "stale-game" ||
                    (failure?.backendCategory === "missing-resource" &&
                        !failure.rootFailure &&
                        !game.linked)
                ) {
                    notifications.show({
                        color: "danger",
                        title,
                        message: t("Databases.Game.DeleteStale"),
                    });
                    await refreshLists(title);
                    return;
                }
                // A linked game lives in a PGN file, not in the database folder.
                notifyUnlessCancelled(title, error, game.linked ? undefined : "database");
                return;
            }

            // A linked collection's rebuilt index numbers its games anew, which clears selections.
            if (!game.linked) forgetDeletedGame(file, game.id);
            onDeleted?.(file, game.id);

            await refreshLists(`${title}: ${t("Databases.Game.DeletedRefreshFailed")}`);
            if (mounted.current) onRefreshed?.(file, game.id);
        } finally {
            deletionPending.current = false;
            if (mounted.current) setDeleting(false);
        }
    };

    /** Props for the shared `ConfirmModal`. */
    const confirmProps = {
        title: t("Databases.Game.Delete"),
        description: t("Databases.Game.DeleteConfirm", {
            white: snapshot?.game.white || "?",
            black: snapshot?.game.black || "?",
            date: snapshot?.game.date || "?",
        }),
        opened: snapshot !== null,
        onClose: () => setSnapshot(null),
        onConfirm: confirmDelete,
    };

    return { requestDelete, deleting, confirmProps };
}
