import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { tabFamily } from "./atoms";
import {
    assistantDockModeAtom,
    assistantPanelOpenAtom,
    coachConnectionHandlesAtom,
    coachEnabledAtom,
    personalCoachOnAtom,
} from "./coachAvailability";
import {
    deriveDockFrameState,
    fallbackDockModeIfPersonalCoachOff,
    openAssistantDock,
    toggleAssistantDock,
    togglePersonalCoachDock,
} from "./dockMode";
import { personalCoachNoticeAcceptedAtom } from "./personalCoach";

const mocks = vi.hoisted(() => ({
    coachAvailable: vi.fn(),
    coachConnectionHandles: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        coachAvailable: mocks.coachAvailable,
        coachConnectionHandles: mocks.coachConnectionHandles,
    },
}));

describe("dockMode (C6, C10)", () => {
    beforeEach(() => {
        localStorage.clear();
        vi.clearAllMocks();
        mocks.coachAvailable.mockResolvedValue(true);
        mocks.coachConnectionHandles.mockResolvedValue(["conn-1"]);
    });

    async function makeReadyStore() {
        const store = createStore();
        store.sub(coachEnabledAtom, () => {});
        await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
        store.set(coachConnectionHandlesAtom, ["conn-1"]);
        store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
        expect(store.get(personalCoachOnAtom)).toBe(true);
        return store;
    }

    test("header buttons from closed, showing Coach, and showing Assistant", async () => {
        const store = await makeReadyStore();
        const offAnalysis = { onAnalysisTab: false, activeTabId: null };

        // Closed -> Ask the Coach -> opens in Coach mode.
        expect(store.get(assistantPanelOpenAtom)).toBe(false);
        togglePersonalCoachDock(store, offAnalysis);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        expect(store.get(assistantDockModeAtom)).toBe("coach");

        // Showing Coach -> Ask the Coach -> closes.
        togglePersonalCoachDock(store, offAnalysis);
        expect(store.get(assistantPanelOpenAtom)).toBe(false);

        // Closed -> Assistant -> opens in Assistant mode.
        toggleAssistantDock(store);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");

        // Showing Assistant -> Ask the Coach -> stays open, switches to Coach mode.
        togglePersonalCoachDock(store, offAnalysis);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        expect(store.get(assistantDockModeAtom)).toBe("coach");

        // Showing Coach -> Assistant -> stays open, switches to Assistant mode.
        toggleAssistantDock(store);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");

        // Showing Assistant -> Assistant -> closes.
        toggleAssistantDock(store);
        expect(store.get(assistantPanelOpenAtom)).toBe(false);
    });

    test("Help -> Assistant from closed, showing Coach, showing Assistant, and hidden Coach mode on an analysis tab", async () => {
        const store = await makeReadyStore();

        // From closed.
        openAssistantDock(store);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");

        // From showing Assistant (stays open in Assistant).
        openAssistantDock(store);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");

        // From showing Coach.
        store.set(assistantDockModeAtom, "coach");
        openAssistantDock(store);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");

        // From hidden Coach mode on an analysis tab.
        store.set(assistantDockModeAtom, "coach");
        store.set(assistantPanelOpenAtom, true);
        expect(
            deriveDockFrameState({
                assistantOpened: store.get(assistantPanelOpenAtom),
                dockMode: store.get(assistantDockModeAtom),
                personalCoachOn: store.get(personalCoachOnAtom),
                onAnalysisTab: true,
            }).dockVisible,
        ).toBe(false);

        openAssistantDock(store);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");
        expect(
            deriveDockFrameState({
                assistantOpened: store.get(assistantPanelOpenAtom),
                dockMode: store.get(assistantDockModeAtom),
                personalCoachOn: store.get(personalCoachOnAtom),
                onAnalysisTab: true,
            }),
        ).toMatchObject({
            dockVisible: true,
            showModeSwitch: false,
            assistantButtonOpened: true,
            personalCoachButtonOpened: false,
        });
    });

    test("Ask the Coach on an analysis tab selects the board Coach strip tab without changing dock state", async () => {
        const store = await makeReadyStore();
        store.set(assistantPanelOpenAtom, false);
        store.set(assistantDockModeAtom, "assistant");

        togglePersonalCoachDock(store, { onAnalysisTab: true, activeTabId: "tab-analysis-1" });

        expect(store.get(tabFamily("tab-analysis-1"))).toBe("coach");
        expect(store.get(assistantPanelOpenAtom)).toBe(false);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");
    });

    test("deriveDockFrameState hides dock in Coach mode and mode switch on an analysis tab, and hides Coach button when off", () => {
        // Off analysis tab, Coach mode, personal coach on.
        expect(
            deriveDockFrameState({
                assistantOpened: true,
                dockMode: "coach",
                personalCoachOn: true,
                onAnalysisTab: false,
            }),
        ).toEqual({
            dockVisible: true,
            showModeSwitch: true,
            assistantButtonOpened: false,
            personalCoachButtonOpened: true,
            showPersonalCoachButton: true,
        });

        // On analysis tab, Coach mode: dock hidden, switch hidden, Coach header button not active.
        expect(
            deriveDockFrameState({
                assistantOpened: true,
                dockMode: "coach",
                personalCoachOn: true,
                onAnalysisTab: true,
            }),
        ).toEqual({
            dockVisible: false,
            showModeSwitch: false,
            assistantButtonOpened: false,
            personalCoachButtonOpened: false,
            showPersonalCoachButton: true,
        });

        // On analysis tab, Assistant mode: dock visible, switch still hidden.
        expect(
            deriveDockFrameState({
                assistantOpened: true,
                dockMode: "assistant",
                personalCoachOn: true,
                onAnalysisTab: true,
            }),
        ).toEqual({
            dockVisible: true,
            showModeSwitch: false,
            assistantButtonOpened: true,
            personalCoachButtonOpened: false,
            showPersonalCoachButton: true,
        });

        // Personal coach off: no Coach header button, no mode switch.
        expect(
            deriveDockFrameState({
                assistantOpened: true,
                dockMode: "assistant",
                personalCoachOn: false,
                onAnalysisTab: false,
            }),
        ).toEqual({
            dockVisible: true,
            showModeSwitch: false,
            assistantButtonOpened: true,
            personalCoachButtonOpened: false,
            showPersonalCoachButton: false,
        });
    });

    test("fallbackDockModeIfPersonalCoachOff resets Coach mode to Assistant when the last accepted connection is removed or turned off", async () => {
        const store = await makeReadyStore();
        store.set(assistantPanelOpenAtom, true);
        store.set(assistantDockModeAtom, "coach");

        // Still on: Coach mode is preserved.
        fallbackDockModeIfPersonalCoachOff(store);
        expect(store.get(assistantDockModeAtom)).toBe("coach");

        // Accepted connection removed while another unaccepted one remains -> personalCoachOn becomes false.
        store.set(coachConnectionHandlesAtom, ["conn-2"]);
        expect(store.get(personalCoachOnAtom)).toBe(false);
        fallbackDockModeIfPersonalCoachOff(store);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
    });
});
