import { createStore, Provider } from "jotai";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { activeTabAtom, tabFamily, tabsAtom } from "./atoms";
import {
    assistantDockModeAtom,
    assistantPanelOpenAtom,
    coachConnectionHandlesAtom,
    coachEnabledAtom,
    assistantAvailableAtom,
} from "./coachAvailability";
import {
    deriveDockFrameState,
    fallbackDockModeIfCoachUnavailable,
    openAssistantDock,
    type ShellDockMode,
    toggleAssistantDock,
    openPersonalCoachDock,
    togglePersonalCoachDock,
    useShellDockMode,
} from "./dockMode";
import { personalCoachNoticeAcceptedAtom } from "./personalCoach";
import { secondWindowStateAtom, secondWindowViewAtom } from "./secondWindow";
import type { Tab } from "./workspaceTypes";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
    coachAvailable: vi.fn(),
    coachConnectionHandles: vi.fn(),
    focusSecondWindow: vi.fn(async () => undefined),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        coachAvailable: mocks.coachAvailable,
        coachConnectionHandles: mocks.coachConnectionHandles,
        focusSecondWindow: mocks.focusSecondWindow,
    },
}));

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
    expect(store.get(assistantAvailableAtom)).toBe(true);
    return store;
}

describe("dockMode (C6, C10)", () => {
    test("the Coach in the second window is shown there and never in the dock", async () => {
        const store = await makeReadyStore();
        store.set(secondWindowStateAtom, { version: 1, layout: "coach", screen: null });
        store.set(secondWindowViewAtom, {
            window,
            root: document.body,
            portalRoot: document.body,
            slot: () => document.createElement("div"),
        });
        togglePersonalCoachDock(store, { onAnalysisTab: false, activeTabId: null });
        openPersonalCoachDock(store);
        expect(mocks.focusSecondWindow).toHaveBeenCalledTimes(2);
        expect(store.get(assistantPanelOpenAtom)).toBe(false);
        const dock = { assistantOpened: true, coachUsable: true, onAnalysisTab: false };
        expect(
            deriveDockFrameState({ ...dock, dockMode: "coach", coachInWindow: true }),
        ).toMatchObject({
            dockVisible: false,
            showModeSwitch: false,
            personalCoachButtonOpened: false,
        });
        expect(
            deriveDockFrameState({ ...dock, dockMode: "assistant", coachInWindow: true })
                .dockVisible,
        ).toBe(true);
    });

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
                coachUsable: store.get(assistantAvailableAtom),
                onAnalysisTab: true,
                coachInWindow: false,
            }).dockVisible,
        ).toBe(false);

        openAssistantDock(store);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");
        expect(
            deriveDockFrameState({
                assistantOpened: store.get(assistantPanelOpenAtom),
                dockMode: store.get(assistantDockModeAtom),
                coachUsable: store.get(assistantAvailableAtom),
                onAnalysisTab: true,
                coachInWindow: false,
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
        // Off analysis tab, Coach mode, Coach usable.
        expect(
            deriveDockFrameState({
                assistantOpened: true,
                dockMode: "coach",
                coachUsable: true,
                onAnalysisTab: false,
                coachInWindow: false,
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
                coachUsable: true,
                onAnalysisTab: true,
                coachInWindow: false,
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
                coachUsable: true,
                onAnalysisTab: true,
                coachInWindow: false,
            }),
        ).toEqual({
            dockVisible: true,
            showModeSwitch: false,
            assistantButtonOpened: true,
            personalCoachButtonOpened: false,
            showPersonalCoachButton: true,
        });

        // No connection: no Coach header button, no mode switch.
        expect(
            deriveDockFrameState({
                assistantOpened: true,
                dockMode: "assistant",
                coachUsable: false,
                onAnalysisTab: false,
                coachInWindow: false,
            }),
        ).toEqual({
            dockVisible: true,
            showModeSwitch: false,
            assistantButtonOpened: true,
            personalCoachButtonOpened: false,
            showPersonalCoachButton: false,
        });
    });

    test("fallbackDockModeIfCoachUnavailable resets Coach mode to Assistant when the last connection is removed", async () => {
        const store = await makeReadyStore();
        store.set(assistantPanelOpenAtom, true);
        store.set(assistantDockModeAtom, "coach");

        // Still on: Coach mode is preserved.
        fallbackDockModeIfCoachUnavailable(store);
        expect(store.get(assistantDockModeAtom)).toBe("coach");

        // An unaccepted connection keeps the Coach usable: its notice is asked at the first question.
        store.set(coachConnectionHandlesAtom, ["conn-2"]);
        fallbackDockModeIfCoachUnavailable(store);
        expect(store.get(assistantDockModeAtom)).toBe("coach");

        // The last connection removed -> coachUsable becomes false.
        store.set(coachConnectionHandlesAtom, []);
        expect(store.get(assistantAvailableAtom)).toBe(false);
        fallbackDockModeIfCoachUnavailable(store);
        expect(store.get(assistantDockModeAtom)).toBe("assistant");
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
    });
});

describe("useShellDockMode (rendered shell wiring, C6, C10)", () => {
    let host: HTMLDivElement | null = null;
    let root: Root | null = null;

    afterEach(async () => {
        if (root) {
            const currentRoot = root;
            root = null;
            await act(async () => {
                currentRoot.unmount();
            });
        }
        host?.remove();
        host = null;
    });

    function makeTab(id: string, type: Tab["type"]): Tab {
        return {
            value: id,
            name: id,
            type,
            gameOrigin: { kind: "none" },
        };
    }

    async function mountShellDock(
        store: ReturnType<typeof createStore>,
        pathname: string,
        onState: (state: ShellDockMode) => void,
    ) {
        function Probe({ path }: { path: string }) {
            const state = useShellDockMode(path);
            onState(state);
            return createElement("div", {
                "data-testid": "shell-dock-probe",
                "data-dock-visible": String(state.dockFrame.dockVisible),
                "data-show-switch": String(state.dockFrame.showModeSwitch),
                "data-dock-mode": state.dockMode,
            });
        }

        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        await act(async () => {
            root!.render(
                createElement(Provider, { store }, createElement(Probe, { path: pathname })),
            );
        });
        return {
            rerender: async (nextPath: string) => {
                await act(async () => {
                    root!.render(
                        createElement(
                            Provider,
                            { store },
                            createElement(Probe, { path: nextPath }),
                        ),
                    );
                });
            },
        };
    }

    test("falls back from Coach mode to Assistant mode when the last connection goes", async () => {
        const store = await makeReadyStore();
        store.set(assistantPanelOpenAtom, true);
        store.set(assistantDockModeAtom, "coach");

        let latest!: ShellDockMode;
        await mountShellDock(store, "/coach", (s) => {
            latest = s;
        });

        expect(latest.dockMode).toBe("coach");
        expect(latest.dockFrame.dockVisible).toBe(true);
        expect(latest.dockFrame.showModeSwitch).toBe(true);

        // Remove the last connection.
        await act(async () => {
            store.set(coachConnectionHandlesAtom, []);
        });

        await vi.waitFor(() => expect(store.get(assistantDockModeAtom)).toBe("assistant"));
        expect(latest.dockMode).toBe("assistant");
        expect(latest.dockFrame.dockVisible).toBe(true);
        expect(latest.dockFrame.showModeSwitch).toBe(false);
        expect(latest.dockFrame.showPersonalCoachButton).toBe(false);
    });

    test("shows dock and switch on board tabs of type new/play/puzzles and hides in Coach mode only on analysis", async () => {
        const store = await makeReadyStore();
        store.set(assistantPanelOpenAtom, true);
        store.set(assistantDockModeAtom, "coach");

        const tabs: Tab[] = [
            makeTab("tab-new", "new"),
            makeTab("tab-play", "play"),
            makeTab("tab-puzzles", "puzzles"),
            makeTab("tab-analysis", "analysis"),
        ];
        store.set(tabsAtom, tabs, "tab-new");

        let latest!: ShellDockMode;
        const { rerender } = await mountShellDock(store, "/", (s) => {
            latest = s;
        });

        for (const tabId of ["tab-new", "tab-play", "tab-puzzles"] as const) {
            await act(async () => {
                store.set(activeTabAtom, tabId);
            });
            expect(latest.onAnalysisTab).toBe(false);
            expect(latest.dockFrame.dockVisible).toBe(true);
            expect(latest.dockFrame.showModeSwitch).toBe(true);
        }

        // Switching to the analysis tab on "/" hides the Coach-mode dock and switch.
        await act(async () => {
            store.set(activeTabAtom, "tab-analysis");
        });
        expect(latest.onAnalysisTab).toBe(true);
        expect(latest.dockFrame.dockVisible).toBe(false);
        expect(latest.dockFrame.showModeSwitch).toBe(false);

        // Leaving "/" while the analysis tab stays active restores the dock and switch.
        await rerender("/coach");
        expect(latest.onAnalysisTab).toBe(false);
        expect(latest.dockFrame.dockVisible).toBe(true);
        expect(latest.dockFrame.showModeSwitch).toBe(true);
    });

    test("Help -> Assistant (openAssistant) switches to Assistant from Coach mode and from hidden Coach mode on an analysis tab", async () => {
        const store = await makeReadyStore();
        store.set(tabsAtom, [makeTab("tab-analysis", "analysis")], "tab-analysis");
        store.set(assistantPanelOpenAtom, true);
        store.set(assistantDockModeAtom, "coach");

        let latest!: ShellDockMode;
        const { rerender } = await mountShellDock(store, "/coach", (s) => {
            latest = s;
        });

        // From visible Coach mode on /coach.
        expect(latest.dockMode).toBe("coach");
        expect(latest.dockFrame.dockVisible).toBe(true);
        await act(async () => {
            latest.openAssistant();
        });
        expect(store.get(assistantDockModeAtom)).toBe("assistant");
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        expect(latest.dockMode).toBe("assistant");
        expect(latest.dockFrame.dockVisible).toBe(true);

        // From hidden Coach mode on an analysis tab at "/".
        await act(async () => {
            store.set(assistantDockModeAtom, "coach");
            store.set(assistantPanelOpenAtom, true);
        });
        await rerender("/");
        expect(latest.onAnalysisTab).toBe(true);
        expect(latest.dockFrame.dockVisible).toBe(false);

        await act(async () => {
            latest.openAssistant();
        });
        expect(store.get(assistantDockModeAtom)).toBe("assistant");
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        expect(latest.dockMode).toBe("assistant");
        expect(latest.dockFrame.dockVisible).toBe(true);
        expect(latest.dockFrame.showModeSwitch).toBe(false);
    });
});
