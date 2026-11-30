import type { useNavigate } from "@tanstack/react-router";
import type { useStore } from "jotai";
import { selectStripTab } from "@/state/stripTab";
import type { TabExplorer } from "@/state/workspaceTypes";
import { createTab, runTabCreation, type SetTabs } from "@/utils/tabs";
import type { TreeState } from "@/utils/treeReducer";

export type PinnedDatabaseBoardDeps = {
    setTabs: SetTabs;
    atoms: ReturnType<typeof useStore>;
    navigate: ReturnType<typeof useNavigate>;
    onError: (cause: unknown) => void;
};

/**
 * Opens a new analysis tab and goes to the board. With an `explorer`, the tab's Database panel
 * reads that pinned database and is the selected panel tab; `beforeNavigate` runs with the new
 * tab's id once it exists, before the board is shown.
 */
export function openPinnedDatabaseBoard({
    tabName,
    explorer,
    initialTree,
    beforeNavigate,
    setTabs,
    atoms,
    navigate,
    onError,
}: {
    tabName: string;
    explorer?: TabExplorer;
    initialTree?: TreeState;
    beforeNavigate?: (tabId: string) => void;
} & PinnedDatabaseBoardDeps): Promise<string | null> {
    return runTabCreation({
        create: () =>
            createTab({
                tab: { type: "analysis", name: tabName, ...(explorer ? { explorer } : {}) },
                setTabs,
                initialTree,
            }),
        onSuccess: (id) => {
            if (explorer) selectStripTab(atoms, id, "database");
            beforeNavigate?.(id);
            return navigate({ to: "/" });
        },
        onError,
    });
}
