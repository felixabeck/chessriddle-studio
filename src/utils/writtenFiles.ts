import type { FileWorkspaceHandle } from "@/bindings";
import { recordFileWrite } from "@/platform/fileWrites";
import { reconcileWorkspaceListing, type WorkspaceListingCache } from "./workspaceListing";

/**
 * Brings the open views to `files`, which native code changed on its own (a Library sync download,
 * a change by the Coach). The listing is read first: a file can hold fewer games than its views
 * still count, and they read by game number. They read again also when the listing failed, which
 * rejects. Without a `workspace` there is no listing to read.
 */
export async function refreshWrittenFiles(
    workspace: FileWorkspaceHandle | null,
    files: readonly FileWorkspaceHandle[],
    listingCache: WorkspaceListingCache,
): Promise<void> {
    try {
        if (workspace) await reconcileWorkspaceListing(workspace, listingCache);
    } finally {
        for (const file of files) recordFileWrite(file);
    }
}
