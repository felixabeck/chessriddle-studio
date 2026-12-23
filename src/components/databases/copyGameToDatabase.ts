import { notifications } from "@mantine/notifications";
import { atom, type createStore } from "jotai";
import type { TFunction } from "i18next";
import type { Cache, ScopedMutator } from "swr";
import type { FileWorkspaceHandle, StampedGame } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import type { DatabaseDropTarget } from "@/components/library/dropTargets";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import { normalizeError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { databaseConversionRefreshFailedAtom } from "@/state/atoms";
import { parsePGN } from "@/utils/chess";
import { databaseHandleKey } from "@/utils/db";
import { readFileGame } from "@/utils/files";
import { refreshAfterDatabaseWrite, refreshWrittenDatabases } from "./databaseMutation";

/**
 * The database key of every game copy queued or running. The Library's drop target eligibility
 * refuses a database with an entry, which is what keeps this to one entry per database.
 */
export const databaseGameCopiesAtom = atom<readonly string[]>([]);

// Copies run one at a time, in drop order. A failed copy is reported and the next one still runs.
let queue: Promise<void> = Promise.resolve();

type GameCopy = {
    store: ReturnType<typeof createStore>;
    cache: Cache;
    mutate: ScopedMutator;
    t: TFunction;
    /** The dragged row, as it was loaded when the drag began. */
    game: Pick<StampedGame, "stamp" | "revision"> & {
        file: FileWorkspaceHandle;
        gameNumber: number;
    };
    target: DatabaseDropTarget;
    /** Reloads the list the row came from. */
    reloadGames: () => void;
};

/** The title of every notification that this copy did not happen. */
function copyFailedTitle({ t, target }: GameCopy) {
    return t("Library.DragDrop.CopyFailed", {
        defaultValue: "Copying a game to {{database}} failed",
        database: target.title,
    });
}

export function copyGameToDatabase(copy: GameCopy): Promise<void> {
    const key = databaseHandleKey(copy.target.database);
    copy.store.set(databaseGameCopiesAtom, (previous) => [...previous, key]);
    queue = queue
        .then(() => runGameCopy(copy))
        // Reports a failed read or parse, and whatever else the copy did not handle itself.
        .catch((cause: unknown) => notifyUnlessCancelled(copyFailedTitle(copy), cause))
        .finally(() => {
            copy.store.set(databaseGameCopiesAtom, (previous) =>
                previous.filter((entry) => entry !== key),
            );
        });
    return queue;
}

async function runGameCopy(copy: GameCopy) {
    const { store, cache, mutate, t, game, target, reloadGames } = copy;
    const failedTitle = copyFailedTitle(copy);
    const refuse = (message: string) =>
        notifications.show({ color: "danger", title: failedTitle, message });
    const current = await readFileGame(game.file, game.gameNumber);
    if (
        !current.present ||
        current.omission ||
        current.stamp !== game.stamp ||
        current.revision !== game.revision
    ) {
        refuse(
            t("Library.DragDrop.FileChanged", {
                defaultValue:
                    "The file changed, so the game was not copied. The list is refreshing.",
            }),
        );
        reloadGames();
        return;
    }
    // The native insert refuses a game without moves with the category of a missing resource,
    // so it is recognised here.
    if ((await parsePGN(current.pgn)).root.children.length === 0) {
        refuse(
            t("Library.DragDrop.GameWithoutMoves", {
                defaultValue: "A game without moves cannot be copied on its own.",
            }),
        );
        return;
    }
    try {
        await refreshAfterDatabaseWrite(
            () => tauri.insertDbGame(target.database, current.pgn),
            // The user may have left the Library by now.
            () =>
                refreshWrittenDatabases({
                    databases: [target.database],
                    refresh: () => publishDatabaseList(mutate),
                    cache,
                    mutate,
                    refreshFailedTitle: t("Databases.AddGames.RefreshFailed"),
                }),
            (failed) => store.set(databaseConversionRefreshFailedAtom, failed),
            // Titles a failed reload, which is not a failed copy.
            t("Common.Error"),
            {
                operation: "game copy database refresh",
                message: "Game copy database refresh failed",
                fallbackLabel: "Game copy refresh logging failed",
                item: databaseHandleKey(target.database),
            },
        );
        notifications.show({
            color: "success",
            message: t("Library.DragDrop.GameCopied", {
                defaultValue: "Game copied to {{database}}.",
                database: target.title,
            }),
        });
    } catch (cause) {
        if (normalizeError(cause).category === "applied-despite-error") {
            notifications.show({
                color: "warning",
                message: t("Library.DragDrop.ProbablyCopied", {
                    defaultValue:
                        "The game was probably copied to {{database}}. Check the database before copying it again.",
                    database: target.title,
                }),
            });
            return;
        }
        notifyUnlessCancelled(failedTitle, cause, "database");
    }
}
