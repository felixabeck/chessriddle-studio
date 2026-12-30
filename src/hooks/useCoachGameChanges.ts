import { useStore } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import type { CoachFolderRenamed, CoachGameChanged } from "@/bindings";
import { notifyListenerError } from "@/components/files/notifyError";
import { recordDatabaseWrite } from "@/platform/databaseWrites";
import { tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";
import { fileWorkspaceAtom, tabsAtom } from "@/state/atoms";
import { refreshWrittenFiles } from "@/utils/writtenFiles";

/**
 * Brings open views to a game the Coach wrote or restored, whatever started it (a turn, Undo in
 * an answer or on the Notebook page, the Coach's own undo tool), and the Library to a folder it
 * gave another name.
 *
 * Mounted application-wide: a turn keeps writing while the Coach page is closed, and an undo can
 * come from the Notebook page while the game's tab is in the background.
 */
export function useCoachGameChanges() {
    const { t } = useTranslation();
    const { cache, mutate } = useSWRConfig();
    const store = useStore();
    const subscribe = useCallback(
        (listener: (event: { payload: CoachGameChanged }) => void) =>
            tauriSubscriptions.coachGameChanged(listener),
        [],
    );
    useTauriListener(
        subscribe,
        async ({ payload }) => {
            // Loaded on the first change, so the window's shell does not carry it.
            const refreshes: Promise<unknown>[] = [
                import("@/state/coachGameTabs").then(({ refreshCoachGameTabs }) =>
                    refreshCoachGameTabs(
                        {
                            getTabs: () => store.get(tabsAtom),
                            setTabs: (update) => store.set(tabsAtom, update),
                        },
                        payload,
                    ),
                ),
            ];
            const { database, file } = payload;
            if (file) {
                refreshes.push(
                    refreshWrittenFiles(store.get(fileWorkspaceAtom), [file], { cache, mutate }),
                );
            }
            if (database) {
                recordDatabaseWrite([database]);
                refreshes.push(
                    import("@/components/databases/databaseMutation").then(
                        ({ refreshDatabaseGameQueriesOrNotify }) =>
                            refreshDatabaseGameQueriesOrNotify({
                                file: database,
                                cache,
                                mutate,
                                refreshFailedTitle: t("Databases.Game.SavedRefreshFailed"),
                            }),
                    ),
                );
            }
            await Promise.all(refreshes);
        },
        { onError: notifyListenerError },
    );
    const subscribeToFolders = useCallback(
        (listener: (event: { payload: CoachFolderRenamed }) => void) =>
            tauriSubscriptions.coachFolderRenamed(listener),
        [],
    );
    useTauriListener(
        subscribeToFolders,
        async ({ payload }) => {
            const { reconcileWorkspaceListing } = await import("@/utils/workspaceListing");
            await reconcileWorkspaceListing(payload.workspace, { cache, mutate });
        },
        { onError: notifyListenerError },
    );
}
