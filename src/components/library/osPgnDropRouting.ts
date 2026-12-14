import { notifications } from "@mantine/notifications";
import type { TFunction } from "i18next";
import type { createStore } from "jotai";
import type { Cache, ScopedMutator } from "swr";
import type { FileWorkspaceDescriptor, PgnFileDrag } from "@/bindings";
import { addGamesToDatabase } from "@/components/databases/databaseMutation";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import { databaseConversionRefreshFailedAtom, databaseConversionStateAtom } from "@/state/atoms";
import { pgnFileMetadata, pgnFileName } from "@/utils/files";
import { formatSkippedAndFailed } from "@/utils/format";
import { openFile } from "@/utils/openFile";
import type { SetTabs } from "@/utils/tabs";
import type { DatabaseDropHit } from "./dropTargets";

/** What the router acts through. It is passed per event, so a drop uses the current language. */
export type OsPgnDropContext = {
    t: TFunction;
    store: ReturnType<typeof createStore>;
    cache: Cache;
    mutate: ScopedMutator;
    setTabs: SetTabs;
    showBoard: () => void | Promise<unknown>;
};

type PgnDrop = Extract<PgnFileDrag, { kind: "drop" }>;

/** Opens one board tab per file; a file that fails does not stop the others. */
async function openAsTabs(files: FileWorkspaceDescriptor[], context: OsPgnDropContext) {
    let opened = false;
    for (const descriptor of files) {
        try {
            const file = await pgnFileMetadata(descriptor);
            if ((await openFile(file, context.setTabs)) !== null) opened = true;
        } catch (cause) {
            notifyUnlessCancelled(
                context.t("Library.DragDrop.OpenFailed", {
                    defaultValue: "Opening {{file}} failed",
                    file: descriptor.displayName,
                }),
                cause,
            );
        }
    }
    if (opened) await context.showBoard();
}

/** Adds all files of a drop in one import, which has its own progress row and Cancel. */
function importIntoDatabase(
    [first, ...further]: FileWorkspaceDescriptor[],
    target: DatabaseDropHit,
    context: OsPgnDropContext,
) {
    const { t, store, cache, mutate } = context;
    return addGamesToDatabase({
        database: { file: target.database, title: target.title },
        pgnSource: async () => ({
            handle: first.handle,
            furtherHandles: further.map((file) => file.handle),
            name: pgnFileName(first),
        }),
        // The user may have left the Library, or never opened it.
        refresh: () => publishDatabaseList(mutate),
        cache,
        mutate,
        viewRefreshFailedTitle: t("Databases.AddGames.RefreshFailed"),
        setConversionState: (update) => store.set(databaseConversionStateAtom, update),
        setRefreshFailed: (failed) => store.set(databaseConversionRefreshFailedAtom, failed),
        errorTitle: t("Common.Error"),
    });
}

/** Sends the granted files of a drop to what it was released on; `null` is the board. */
export function routeDrop(
    drop: PgnDrop,
    target: DatabaseDropHit | null,
    context: OsPgnDropContext,
    /** Runs `open` after the board drops before it, so two drops never interleave. */
    openInTurn: (open: () => Promise<void>, onError: (cause: unknown) => void) => Promise<void>,
) {
    const { t } = context;
    const counts = formatSkippedAndFailed(drop, {
        skipped: (count) => t("Library.DragDrop.FilesSkipped", { count }),
        failed: (count) => t("Library.DragDrop.FilesUnreadable", { count }),
    });
    if (counts) notifications.show({ color: "warning", message: counts });
    if (drop.files.length === 0) return;
    if (!target) {
        return openInTurn(
            () => openAsTabs(drop.files, context),
            (cause) => notifyUnlessCancelled(t("Common.Error"), cause),
        );
    }
    if (!target.eligible) {
        notifications.show({
            color: "danger",
            message: t("Library.DragDrop.DatabaseUnavailable", {
                defaultValue: "{{database}} cannot take games right now.",
                database: target.title,
            }),
        });
        return;
    }
    // Not queued: an import may run for minutes and holds back no other drop.
    return importIntoDatabase(drop.files, target, context);
}
