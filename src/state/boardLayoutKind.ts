import { type getDefaultStore, useAtomValue } from "jotai";
import { isRepertoireTab } from "@/utils/tabs";
import { currentTabAtom, tabsAtom } from "./atoms";
import {
    opponentPreparationAtom,
    type TabPreparationView,
    tabPreparationViewFamily,
} from "./atoms/preparation";
import type { BoardLayoutKind } from "./layoutPresets";
import { boardLayoutFamily } from "./layoutStorage";
import { useTabAtom } from "./tabScope";
import type { Tab } from "./workspaceTypes";

/**
 * Classifies an analysis tab into its layout kind:
 * - `"preparation"` when `view` is non-null and its `preparationId` matches the current preparation;
 * - `"repertoire"` when `isRepertoireTab(tab)` is true;
 * - `"game"` otherwise.
 */
export function classifyBoardLayoutKind(
    tab: Tab | undefined,
    preparationId: string | null,
    view: TabPreparationView | null,
): BoardLayoutKind {
    if (tab?.type !== "analysis") return "game";
    if (preparationId !== null && view !== null && view.preparationId === preparationId) {
        return "preparation";
    }
    return isRepertoireTab(tab) ? "repertoire" : "game";
}

/**
 * Resolves the layout kind of `tabId` from `store`. Reads `tabPreparationViewFamily` only when
 * `tabId` is an open analysis tab (and a preparation is active), avoiding orphan family entries.
 */
export function resolveBoardLayoutKind(
    store: ReturnType<typeof getDefaultStore>,
    tabId: string,
): BoardLayoutKind {
    const tab = store.get(tabsAtom).find((candidate) => candidate.value === tabId);
    if (!tab || tab.type !== "analysis") return "game";
    const preparation = store.get(opponentPreparationAtom);
    const view = preparation !== null ? store.get(tabPreparationViewFamily(tabId)) : null;
    return classifyBoardLayoutKind(tab, preparation?.id ?? null, view);
}

/** Shows the tab strip again for the active analysis tab's layout kind. */
export function showCurrentBoardTabs(store: ReturnType<typeof getDefaultStore>): void {
    const tab = store.get(currentTabAtom);
    if (tab?.type !== "analysis") return;
    const layoutAtom = boardLayoutFamily(resolveBoardLayoutKind(store, tab.value));
    const layout = store.get(layoutAtom);
    if (layout.tabsHidden) store.set(layoutAtom, { ...layout, tabsHidden: false });
}

/**
 * Subscribes to the layout kind of an open analysis `tab` (`"game"` for a missing or other tab).
 * Must be called inside a `WorkspaceTabScope` for `tab.value` so re-renders after `disposeTabAtoms` cannot recreate an
 * orphaned `tabPreparationViewFamily` entry.
 */
export function useAnalysisTabLayoutKind(tab: Tab | undefined): BoardLayoutKind {
    const preparation = useAtomValue(opponentPreparationAtom);
    const preparationViewAtom = useTabAtom(tabPreparationViewFamily);
    const view = useAtomValue(preparationViewAtom);
    return classifyBoardLayoutKind(tab, preparation?.id ?? null, view);
}
