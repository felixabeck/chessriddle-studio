import { createStore, Provider } from "jotai";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { activeTabAtom, tabFamily, tabsAtom } from "./atoms";
import {
    assistantPanelOpenAtom,
    coachConnectionHandlesAtom,
    coachEnabledAtom,
    assistantAvailableAtom,
} from "./coachAvailability";
import {
    openPersonalCoachDock,
    type ShellCoachDock,
    showPersonalCoach,
    startPersonalCoachWork,
    togglePersonalCoachDock,
    useShellCoachDock,
} from "./dockMode";
import { personalCoachNoticeAcceptedAtom, personalStartRequestAtom } from "./personalCoach";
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

function showSecondWindowWithCoach(store: ReturnType<typeof createStore>) {
    store.set(secondWindowStateAtom, { version: 1, layout: "coach", screen: null });
    store.set(secondWindowViewAtom, {
        window,
        root: document.body,
        portalRoot: document.body,
        slot: () => document.createElement("div"),
    });
}

describe("where the Coach opens", () => {
    const offAnalysis = { onAnalysisTab: false, activeTabId: null };
    const atBoard = { onAnalysisTab: true, activeTabId: "tab-analysis-1" };

    test("the Coach in the second window is shown there and never in the dock", async () => {
        const store = await makeReadyStore();
        showSecondWindowWithCoach(store);
        togglePersonalCoachDock(store, offAnalysis);
        showPersonalCoach(store, atBoard);
        openPersonalCoachDock(store);
        expect(mocks.focusSecondWindow).toHaveBeenCalledTimes(3);
        expect(store.get(assistantPanelOpenAtom)).toBe(false);
        expect(store.get(tabFamily("tab-analysis-1"))).not.toBe("coach");
    });

    test("a dock left open does not keep the header button from the Coach's second window", async () => {
        const store = await makeReadyStore();
        store.set(assistantPanelOpenAtom, true);
        showSecondWindowWithCoach(store);
        togglePersonalCoachDock(store, offAnalysis);
        expect(mocks.focusSecondWindow).toHaveBeenCalledTimes(1);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
    });

    test("off the board the header button opens and closes the dock, and Help keeps it open", async () => {
        const store = await makeReadyStore();
        togglePersonalCoachDock(store, offAnalysis);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
        togglePersonalCoachDock(store, offAnalysis);
        expect(store.get(assistantPanelOpenAtom)).toBe(false);

        showPersonalCoach(store, offAnalysis);
        showPersonalCoach(store, offAnalysis);
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
    });

    test("on an analysis tab both select the board's Coach panel and leave the dock as it was", async () => {
        const store = await makeReadyStore();
        for (const dockOpen of [false, true]) {
            for (const open of [togglePersonalCoachDock, showPersonalCoach]) {
                store.set(assistantPanelOpenAtom, dockOpen);
                store.set(tabFamily("tab-analysis-1"), "analysis");
                open(store, atBoard);
                expect(store.get(tabFamily("tab-analysis-1"))).toBe("coach");
                expect(store.get(assistantPanelOpenAtom)).toBe(dockOpen);
            }
        }
    });

    test("started work is requested once and opens the dock", async () => {
        const store = await makeReadyStore();
        startPersonalCoachWork(store, { kind: "reviewTalk", question: "How do I start?" });
        expect(store.get(personalStartRequestAtom)).toMatchObject({
            kind: "reviewTalk",
            question: "How do I start?",
            id: expect.any(String),
        });
        expect(store.get(assistantPanelOpenAtom)).toBe(true);
    });
});

describe("useShellCoachDock", () => {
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

    async function mountShellDock(store: ReturnType<typeof createStore>, pathname: string) {
        const latest = { current: undefined as unknown as ShellCoachDock };
        function Probe({ path }: { path: string }) {
            latest.current = useShellCoachDock(path);
            return null;
        }
        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        const show = (path: string) =>
            act(async () => {
                root!.render(createElement(Provider, { store }, createElement(Probe, { path })));
            });
        await show(pathname);
        return { latest, show };
    }

    test("the open dock hides only at an analysis board and while the Coach is in the second window", async () => {
        const store = await makeReadyStore();
        store.set(assistantPanelOpenAtom, true);
        const tabs = (["new", "play", "puzzles", "analysis"] as const).map((type) =>
            makeTab(`tab-${type}`, type),
        );
        store.set(tabsAtom, tabs, "tab-new");
        const { latest, show } = await mountShellDock(store, "/");

        for (const tab of ["tab-new", "tab-play", "tab-puzzles"]) {
            await act(async () => store.set(activeTabAtom, tab));
            expect(latest.current).toMatchObject({ onAnalysisTab: false, dockVisible: true });
        }
        await act(async () => store.set(activeTabAtom, "tab-analysis"));
        expect(latest.current).toMatchObject({ onAnalysisTab: true, dockVisible: false });

        // Another page while the analysis tab stays the active one.
        await show("/coach");
        expect(latest.current).toMatchObject({ onAnalysisTab: false, dockVisible: true });

        await act(async () => showSecondWindowWithCoach(store));
        expect(latest.current.dockVisible).toBe(false);
    });

    test("its actions open, keep and close the dock of the page", async () => {
        const store = await makeReadyStore();
        const { latest } = await mountShellDock(store, "/coach");
        await act(async () => latest.current.showPersonalCoach());
        expect(latest.current.dockVisible).toBe(true);
        await act(async () => latest.current.togglePersonalCoach());
        expect(latest.current.dockVisible).toBe(false);
        await act(async () => latest.current.togglePersonalCoach());
        await act(async () => latest.current.closeDock());
        expect(store.get(assistantPanelOpenAtom)).toBe(false);
    });
});
