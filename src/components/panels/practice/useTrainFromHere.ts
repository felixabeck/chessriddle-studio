import { useStore } from "jotai";
import { useCallback, useRef } from "react";
import type { TreeStore } from "@/state/store/tree";
import { selectStripTab } from "@/state/stripTab";
import { useOwnerTab } from "@/state/tabScope";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabGameNumber, getTabStoredFile, isRepertoireTab, isTreeTab } from "@/utils/tabs";
import { partCards } from "./trainingScope";
import { useOpeningsRun } from "./useOpeningsRun";

/**
 * "Train from here" in a repertoire tab's notation: a timed run, in this tab, over the cards at and
 * below a move. Undefined in a tab without a repertoire file.
 */
export function useTrainFromHere(tree: TreeStore): ((path: number[]) => void) | undefined {
    const store = useStore();
    const [tab] = useOwnerTab();
    const run = useOpeningsRun({
        kind: "fromBoard",
        prepare: () => {
            if (tab) selectStripTab(store, tab.value, "practice");
        },
    });
    const start = (path: number[]) => {
        const file = getTabStoredFile(tab);
        if (!tab || !file) return;
        const { root, headers } = tree.getState();
        const picked = partCards({
            root,
            orientation: headers.orientation,
            start: headers.start ?? [],
            path,
            target: isTreeTab(tab) ? "tree" : getTabGameNumber(tab),
        });
        void run.start([{ key: fileWorkspaceKey(file.handle), metadata: file, picked }]);
    };
    // One function for the notation's memoized move cells.
    const latest = useRef(start);
    latest.current = start;
    const trainFrom = useCallback((path: number[]) => latest.current(path), []);
    return isRepertoireTab(tab) && getTabStoredFile(tab) ? trainFrom : undefined;
}
