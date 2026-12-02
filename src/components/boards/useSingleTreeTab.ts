import { useStore } from "zustand";
import { useOwnerTab } from "@/state/tabScope";
import type { TreeStore } from "@/state/store/tree";
import { isSingleTreeRepertoire, repertoireLayoutOf } from "@/utils/repertoireLayout";
import { getTabFile } from "@/utils/tabs";

/**
 * Whether the owner tab shows the one game of a single-tree repertoire file (O6 of the single-tree
 * plan): the file's type and game count from the tab, the layout tag from the tree's headers.
 */
export function useSingleTreeTab(store: TreeStore): boolean {
    const [currentTab] = useOwnerTab();
    const tabFile = currentTab?.type === "analysis" ? getTabFile(currentTab) : undefined;
    const layout = useStore(store, (state) => repertoireLayoutOf(state.headers));
    return (
        !!tabFile &&
        isSingleTreeRepertoire({
            type: tabFile.metadata.type,
            games: tabFile.numGames,
            layout,
        })
    );
}
