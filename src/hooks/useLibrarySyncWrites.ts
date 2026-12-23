import { useCallback } from "react";
import { useSWRConfig } from "swr";
import type { LibrarySyncChanged } from "@/bindings";
import { notifyListenerError } from "@/components/files/notifyError";
import { DATABASE_LIST_KEY } from "@/hooks/useDatabaseList";
import { recordDatabaseWrite } from "@/platform/databaseWrites";
import { recordFileWrite } from "@/platform/fileWrites";
import { tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";
import { reconcileWorkspaceListing } from "@/utils/workspaceListing";

/**
 * Refreshes open views after Library sync wrote a website version into a database or a PGN
 * file in the background.
 *
 * Mounted application-wide: a download from another device can arrive while the Library page is
 * closed, and an open database or file list must not keep showing the old content.
 */
export function useLibrarySyncWrites() {
    const { cache, mutate } = useSWRConfig();
    const subscribe = useCallback(
        (listener: (event: { payload: LibrarySyncChanged }) => void) =>
            tauriSubscriptions.librarySyncChanged(listener),
        [],
    );
    useTauriListener(
        subscribe,
        async ({ payload }) => {
            const refreshes: Promise<unknown>[] = [];
            if (payload.writtenDatabases.length > 0) {
                recordDatabaseWrite(payload.writtenDatabases);
                // Loaded on the first download, so the window's shell does not carry it.
                refreshes.push(
                    import("@/components/databases/databaseTabGames").then(
                        ({ refreshReplacedDatabases }) =>
                            refreshReplacedDatabases({
                                databases: payload.writtenDatabases,
                                refresh: () => mutate(DATABASE_LIST_KEY),
                                cache,
                                mutate,
                            }),
                    ),
                );
            }
            if (payload.writtenWorkspace) {
                refreshes.push(
                    // The listing first: the new version can hold fewer games than the file's
                    // views still count. They read again also when the listing failed.
                    reconcileWorkspaceListing(payload.writtenWorkspace, { cache, mutate }).finally(
                        () => payload.writtenFiles.forEach((file) => recordFileWrite(file)),
                    ),
                );
            }
            // A failed refresh reaches the listener's error notice.
            await Promise.all(refreshes);
        },
        { onError: notifyListenerError },
    );
}
