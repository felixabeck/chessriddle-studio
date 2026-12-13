import { setFileFreshness } from "./fileFreshness";
import { clearPracticeFileMigrationFailures } from "./practiceStorage";
import type { Tab } from "./workspaceTypes";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabStoredFile } from "@/utils/tabs";

export function markFileTabsFreshness(
    tabs: readonly Tab[],
    fileKey: string,
    state: "conflict" | "unverified",
    /** A tab that records its own write's outcome and is left as it is. */
    except?: string,
): void {
    for (const tab of tabs) {
        if (tab.value === except) continue;
        // A file's game tabs and its tree tab.
        const file = getTabStoredFile(tab);
        if (file && fileWorkspaceKey(file.handle) === fileKey) {
            setFileFreshness(
                tab.value,
                state,
                state === "conflict" ? { conflictReason: "changed" } : undefined,
            );
        }
    }
}

/**
 * A delete or reorder changes the file's game ordinals: no cached per-game damage survives it. The
 * file's own deck is not addressed by ordinal, so its atom stays (f-20261212-09).
 */
export function invalidateFileStructureCaches(fileKey: string): void {
    clearPracticeFileMigrationFailures(fileKey);
}
