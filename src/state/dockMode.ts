import { type createStore, useAtom, useAtomValue, useStore } from "jotai";
import { useCallback } from "react";
import { isBoardsPath } from "@/components/tabs/boardTabDom";
import { revealInSecondWindow } from "@/secondWindow/reveal";
import { currentTabAtom } from "./atoms";
import { assistantPanelOpenAtom } from "./coachAvailability";
import { type PersonalStartRequestInput, personalStartRequestAtom } from "./personalCoach";
import { secondWindowAreasAtom } from "./secondWindow";
import { selectStripTab } from "./stripTab";

type Atoms = ReturnType<typeof createStore>;

/** Where the window is: on an analysis tab the Coach is the board's own panel. */
type DockContext = { onAnalysisTab: boolean; activeTabId: string | null };

/** Shows the Coach: in the second window when it is there, otherwise in the dock (step 4, K5). */
export function openPersonalCoachDock(store: Atoms): void {
    if (revealInSecondWindow(store, "coach")) return;
    store.set(assistantPanelOpenAtom, true);
}

/**
 * Places the window's start request (K5), replacing an earlier one, and shows the Coach in the
 * dock, whose body consumes the request.
 */
export function startPersonalCoachWork(store: Atoms, request: PersonalStartRequestInput): void {
    store.set(personalStartRequestAtom, {
        ...request,
        id: crypto.randomUUID(),
        clickedAt: Date.now(),
    });
    openPersonalCoachDock(store);
}

/**
 * Shows the Coach wherever it is now (Help → Ask the Coach): the second window, the board's Coach
 * panel on an analysis tab, else the dock. Shown already, it stays.
 */
export function showPersonalCoach(store: Atoms, { onAnalysisTab, activeTabId }: DockContext): void {
    if (revealInSecondWindow(store, "coach")) return;
    if (onAnalysisTab && activeTabId) selectStripTab(store, activeTabId, "coach");
    else store.set(assistantPanelOpenAtom, true);
}

/** The header button: as {@link showPersonalCoach}, except that it closes the dock when that is open. */
export function togglePersonalCoachDock(store: Atoms, context: DockContext): void {
    const inDock = !context.onAnalysisTab && !store.get(secondWindowAreasAtom).has("coach");
    if (inDock && store.get(assistantPanelOpenAtom)) store.set(assistantPanelOpenAtom, false);
    else showPersonalCoach(store, context);
}

export type ShellCoachDock = {
    onAnalysisTab: boolean;
    /** The dock is open and the Coach is neither the board's panel nor in the second window. */
    dockVisible: boolean;
    showPersonalCoach: () => void;
    togglePersonalCoach: () => void;
    closeDock: () => void;
};

/** Shell-level wiring of the Coach's dock for the page at `pathname`. */
export function useShellCoachDock(pathname: string): ShellCoachDock {
    const store = useStore();
    const [opened, setOpened] = useAtom(assistantPanelOpenAtom);
    const currentTab = useAtomValue(currentTabAtom);
    const coachInWindow = useAtomValue(secondWindowAreasAtom).has("coach");
    const onAnalysisTab = isBoardsPath(pathname) && currentTab?.type === "analysis";
    const activeTabId = currentTab?.value ?? null;

    const show = useCallback(
        () => showPersonalCoach(store, { onAnalysisTab, activeTabId }),
        [store, onAnalysisTab, activeTabId],
    );
    const toggle = useCallback(
        () => togglePersonalCoachDock(store, { onAnalysisTab, activeTabId }),
        [store, onAnalysisTab, activeTabId],
    );
    const closeDock = useCallback(() => setOpened(false), [setOpened]);

    return {
        onAnalysisTab,
        dockVisible: opened && !onAnalysisTab && !coachInWindow,
        showPersonalCoach: show,
        togglePersonalCoach: toggle,
        closeDock,
    };
}
