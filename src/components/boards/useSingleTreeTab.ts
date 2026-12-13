import { useStore } from "zustand";
import { useOwnerTab } from "@/state/tabScope";
import type { TreeStore } from "@/state/store/tree";
import { isSingleTreeRepertoire, repertoireLayoutOf } from "@/utils/repertoireLayout";
import { getTabFile, isTreeTab } from "@/utils/tabs";

/**
 * Whether the owner tab shows the one game of a single-tree repertoire file (O6 of the single-tree
 * plan): the file's type and game count from the tab, the layout tag from the tree's headers.
 */
export function useSingleTreeTab(store: TreeStore): boolean {
    const [currentTab] = useOwnerTab();
    // Every repertoire's tree tab reads and edits like a single-tree repertoire (f-20261212-08).
    const treeTab = currentTab?.type === "analysis" && isTreeTab(currentTab);
    const tabFile = currentTab?.type === "analysis" ? getTabFile(currentTab) : undefined;
    const layout = useStore(store, (state) => repertoireLayoutOf(state.headers));
    return (
        treeTab ||
        (!!tabFile &&
            isSingleTreeRepertoire({
                type: tabFile.metadata.type,
                games: tabFile.numGames,
                layout,
            }))
    );
}
