import type { createStore } from "jotai";
import {
    type AssistantDockMode,
    assistantDockModeAtom,
    assistantPanelOpenAtom,
    personalCoachOnAtom,
} from "./coachAvailability";
import { selectStripTab } from "./stripTab";

type Atoms = ReturnType<typeof createStore>;

export type DockFrameInput = {
    assistantOpened: boolean;
    dockMode: AssistantDockMode;
    personalCoachOn: boolean;
    onAnalysisTab: boolean;
};

export type DockFrameState = {
    dockVisible: boolean;
    showModeSwitch: boolean;
    assistantButtonOpened: boolean;
    personalCoachButtonOpened: boolean;
    showPersonalCoachButton: boolean;
};

/**
 * Derives the shell dock and header button visibility for the current route and mode (C6, C10).
 * On an analysis tab, Coach mode hides the dock and the mode switch while Assistant mode keeps
 * the dock visible without the mode switch.
 */
export function deriveDockFrameState(input: DockFrameInput): DockFrameState {
    const { assistantOpened, dockMode, personalCoachOn, onAnalysisTab } = input;
    return {
        dockVisible: assistantOpened && !(onAnalysisTab && dockMode === "coach"),
        showModeSwitch: personalCoachOn && !onAnalysisTab,
        assistantButtonOpened: assistantOpened && dockMode === "assistant",
        personalCoachButtonOpened: assistantOpened && dockMode === "coach" && !onAnalysisTab,
        showPersonalCoachButton: personalCoachOn,
    };
}

/**
 * Opens the dock in Assistant mode (used by Help → Assistant).
 * Works from closed, Coach mode, Assistant mode, and hidden Coach mode on an analysis tab.
 */
export function openAssistantDock(store: Atoms): void {
    store.set(assistantDockModeAtom, "assistant");
    store.set(assistantPanelOpenAtom, true);
}

/**
 * Toggles the Assistant header button: closes if already showing Assistant, otherwise opens in
 * Assistant mode (switching from Coach mode if open in Coach mode).
 */
export function toggleAssistantDock(store: Atoms): void {
    if (store.get(assistantPanelOpenAtom) && store.get(assistantDockModeAtom) === "assistant") {
        store.set(assistantPanelOpenAtom, false);
    } else {
        store.set(assistantDockModeAtom, "assistant");
        store.set(assistantPanelOpenAtom, true);
    }
}

/**
 * Handles the "Ask the Coach" header button:
 * - On an analysis tab, reveals the board's Coach strip tab without opening the dock.
 * - Elsewhere, closes the dock if already showing Coach, otherwise opens in Coach mode.
 */
export function togglePersonalCoachDock(
    store: Atoms,
    context: { onAnalysisTab: boolean; activeTabId: string | null },
): void {
    if (context.onAnalysisTab && context.activeTabId) {
        selectStripTab(store, context.activeTabId, "coach");
        return;
    }
    if (store.get(assistantPanelOpenAtom) && store.get(assistantDockModeAtom) === "coach") {
        store.set(assistantPanelOpenAtom, false);
    } else {
        store.set(assistantDockModeAtom, "coach");
        store.set(assistantPanelOpenAtom, true);
    }
}

/**
 * Falls back to Assistant mode when the personal coach is turned off for every existing
 * connection (C1, C6).
 */
export function fallbackDockModeIfPersonalCoachOff(store: Atoms): void {
    if (!store.get(personalCoachOnAtom) && store.get(assistantDockModeAtom) === "coach") {
        store.set(assistantDockModeAtom, "assistant");
    }
}
