import { setFileFreshness } from "./fileFreshness";
import { clearPracticeFileFailures } from "./practiceStorage";
import type { Tab } from "./workspaceTypes";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabStoredFile, isFileBackedTab, withFileGameCount, type SetTabs } from "@/utils/tabs";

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
 * Moves the open game tabs of a file to their games' new numbers after a delete or a reorder, and
 * gives every tab of the file its new count when `numGames` is known. A tab is moved when its game
 * number is still the captured one. Its own count is not asked: a count can be old (a game added
 * elsewhere), while the number stays right, because an append moves no game.
 */
export function rebindFileTabsAfterStructureChange({
    setTabs,
    fileKey,
    captured,
    numGames,
    ordinals,
}: {
    setTabs: SetTabs;
    fileKey: string;
    /** The game number of each open game tab of the file before the change, by tab id. */
    captured: ReadonlyMap<string, number>;
    numGames?: number;
    ordinals: ReadonlyMap<number, number>;
}): { matched: boolean; saved: boolean } {
    let matched = false;
    const saved = setTabs((tabs) =>
        tabs.map((tab) => {
            let next = numGames === undefined ? tab : withFileGameCount(tab, fileKey, numGames);
            if (
                isFileBackedTab(next) &&
                fileWorkspaceKey(next.gameOrigin.file.handle) === fileKey &&
                captured.get(next.value) === next.gameOrigin.gameNumber
            ) {
                matched = true;
                const gameNumber = ordinals.get(next.gameOrigin.gameNumber);
                if (gameNumber !== undefined && gameNumber !== next.gameOrigin.gameNumber)
                    next = { ...next, gameOrigin: { ...next.gameOrigin, gameNumber } };
            }
            if (next !== tab) matched = true;
            return next;
        }),
    );
    return { matched, saved };
}

/**
 * A delete or reorder changes the file's game ordinals: no cached per-game damage survives it. The
 * file's own deck is not addressed by ordinal, so its atom stays (f-20261212-09).
 */
export function invalidateFileStructureCaches(fileKey: string): void {
    clearPracticeFileFailures(fileKey);
}
