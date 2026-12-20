import { type createStore, useAtom, useAtomValue, useStore } from "jotai";
import { useCallback, useEffect } from "react";
import { isBoardsPath } from "@/components/tabs/boardTabDom";
import { currentTabAtom } from "./atoms";
import {
    type AssistantDockMode,
    assistantDockModeAtom,
    assistantPanelOpenAtom,
    assistantAvailableAtom,
} from "./coachAvailability";
import { type PersonalStartRequestInput, personalStartRequestAtom } from "./personalCoach";
import { secondWindowAreasAtom } from "./secondWindow";
import { selectStripTab } from "./stripTab";
import { revealInSecondWindow } from "@/secondWindow/reveal";

type Atoms = ReturnType<typeof createStore>;

export type DockFrameInput = {
    assistantOpened: boolean;
    dockMode: AssistantDockMode;
    coachUsable: boolean;
    onAnalysisTab: boolean;
    /** The Coach is in the second window, so the dock never shows it. */
    coachInWindow: boolean;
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
 * the dock visible without the mode switch. With the Coach in the second window the same holds on
 * every page.
 */
export function deriveDockFrameState(input: DockFrameInput): DockFrameState {
    const { assistantOpened, dockMode, coachUsable, onAnalysisTab, coachInWindow } = input;
    const coachElsewhere = onAnalysisTab || coachInWindow;
    return {
        dockVisible: assistantOpened && !(coachElsewhere && dockMode === "coach"),
        showModeSwitch: coachUsable && !coachElsewhere,
        assistantButtonOpened: assistantOpened && dockMode === "assistant",
        personalCoachButtonOpened: assistantOpened && dockMode === "coach" && !coachElsewhere,
        showPersonalCoachButton: coachUsable,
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

/** Shows the Coach: in the second window when it is there, otherwise in the dock (step 4, K5). */
export function openPersonalCoachDock(store: Atoms): void {
    if (revealInSecondWindow(store, "coach")) return;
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
 * - With the Coach in the second window, brings that window forward.
 * - On an analysis tab, reveals the board's Coach strip tab without opening the dock.
 * - Elsewhere, closes the dock if already showing Coach, otherwise opens in Coach mode.
 */
export function togglePersonalCoachDock(
    store: Atoms,
    context: { onAnalysisTab: boolean; activeTabId: string | null },
): void {
    if (revealInSecondWindow(store, "coach")) return;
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
 * Falls back to Assistant mode when no AI connection is left (C1, C6).
 */
export function fallbackDockModeIfCoachUnavailable(store: Atoms): void {
    if (!store.get(assistantAvailableAtom) && store.get(assistantDockModeAtom) === "coach") {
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
 * - falls back from Coach mode to Assistant mode when the last connection goes,
 * - binds `openAssistant` (Help → Assistant), the header toggles, and close.
 */
export function useShellDockMode(pathname: string): ShellDockMode {
    const store = useStore();
    const [assistantOpened, setAssistantOpened] = useAtom(assistantPanelOpenAtom);
    const [dockMode, setDockMode] = useAtom(assistantDockModeAtom);
    const coachUsable = useAtomValue(assistantAvailableAtom);
    const currentTab = useAtomValue(currentTabAtom);
    const coachInWindow = useAtomValue(secondWindowAreasAtom).has("coach");
    const onAnalysisTab = isBoardsPath(pathname) && currentTab?.type === "analysis";

    useEffect(() => {
        fallbackDockModeIfCoachUnavailable(store);
    }, [coachUsable, dockMode, store]);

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
        coachUsable,
        onAnalysisTab,
        coachInWindow,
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
