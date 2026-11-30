import { type createStore, useAtom, useAtomValue, useStore } from "jotai";
import { useCallback, useEffect } from "react";
import { isBoardsPath } from "@/components/tabs/boardTabDom";
import { currentTabAtom } from "./atoms";
import {
    type AssistantDockMode,
    assistantDockModeAtom,
    assistantPanelOpenAtom,
    personalCoachOnAtom,
} from "./coachAvailability";
import { type PersonalStartRequestInput, personalStartRequestAtom } from "./personalCoach";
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

/** Opens the dock in Coach mode (step 4, K5). */
export function openPersonalCoachDock(store: Atoms): void {
    store.set(assistantDockModeAtom, "coach");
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

export type ShellDockMode = {
    onAnalysisTab: boolean;
    dockMode: AssistantDockMode;
    setDockMode: (mode: AssistantDockMode) => void;
    dockFrame: DockFrameState;
    openAssistant: () => void;
    toggleAssistant: () => void;
    togglePersonalCoach: () => void;
    closeAssistant: () => void;
};

/**
 * Shell-level wiring for the shared Assistant / Personal Coach dock (C6, C10):
 * - derives whether the user is on a board tab of type `"analysis"` (boards path AND analysis tab),
 * - falls back from Coach mode to Assistant mode when the last accepted connection goes,
 * - binds `openAssistant` (Help → Assistant), the header toggles, and close.
 */
export function useShellDockMode(pathname: string): ShellDockMode {
    const store = useStore();
    const [assistantOpened, setAssistantOpened] = useAtom(assistantPanelOpenAtom);
    const [dockMode, setDockMode] = useAtom(assistantDockModeAtom);
    const personalCoachOn = useAtomValue(personalCoachOnAtom);
    const currentTab = useAtomValue(currentTabAtom);
    const onAnalysisTab = isBoardsPath(pathname) && currentTab?.type === "analysis";

    useEffect(() => {
        fallbackDockModeIfPersonalCoachOff(store);
    }, [personalCoachOn, dockMode, store]);

    const openAssistant = useCallback(() => openAssistantDock(store), [store]);
    const toggleAssistant = useCallback(() => toggleAssistantDock(store), [store]);
    const togglePersonalCoach = useCallback(
        () =>
            togglePersonalCoachDock(store, {
                onAnalysisTab,
                activeTabId: currentTab?.value ?? null,
            }),
        [store, onAnalysisTab, currentTab],
    );
    const closeAssistant = useCallback(() => setAssistantOpened(false), [setAssistantOpened]);
    const dockFrame = deriveDockFrameState({
        assistantOpened,
        dockMode,
        personalCoachOn,
        onAnalysisTab,
    });

    return {
        onAnalysisTab,
        dockMode,
        setDockMode,
        dockFrame,
        openAssistant,
        toggleAssistant,
        togglePersonalCoach,
        closeAssistant,
    };
}
