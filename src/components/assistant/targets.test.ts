import {
    createMemoryHistory,
    createRootRoute,
    createRoute,
    createRouter,
    RouterProvider,
} from "@tanstack/react-router";
import { createStore, Provider } from "jotai";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, test, vi } from "vitest";
import {
    describeSettings,
    visibleSettingCategories,
    type SettingsBuildFacts,
} from "@/components/settings/settingsDescription";
import {
    assistantDockModeAtom,
    assistantPanelOpenAtom,
    coachConnectionHandlesAtom,
    coachEnabledAtom,
} from "@/state/coachAvailability";
import { personalCoachNoticeAcceptedAtom } from "@/state/personalCoach";
import { settingsNavigationRequestAtom } from "@/state/settingsNavigation";
import {
    assistantLinkTargets,
    assistantSettingsPayload,
    buildAssistantTargets,
    type AssistantTargetActions,
} from "./targets";
import { useAssistantTargetActions } from "./useAssistantTargetActions";

const targetActionMocks = vi.hoisted(() => ({
    openFeedback: vi.fn(),
    coachAvailable: vi.fn(),
}));

vi.mock("@/components/feedback/openFeedbackContext", () => ({
    useOpenFeedback: () => targetActionMocks.openFeedback,
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        coachAvailable: targetActionMocks.coachAvailable,
    },
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const t = (key: string) => key;

function createActions(store = createStore()) {
    return {
        createNewTab: vi.fn<() => void>(),
        openLibrary: vi.fn<() => void>(),
        openCoach: vi.fn<() => void>(),
        openCoachNotebook: vi.fn<() => void>(),
        openCoachTraining: vi.fn<() => void>(),
        openEngines: vi.fn<() => void>(),
        openAccounts: vi.fn<() => void>(),
        openSettings: vi.fn<() => void>(),
        openFeedback: vi.fn<AssistantTargetActions["openFeedback"]>(),
        store,
    };
}

describe("assistant target registry", () => {
    const facts: SettingsBuildFacts = { platform: "linux", coachEnabled: true };

    test("every target opens what it names", () => {
        const targets = buildAssistantTargets(t, facts);
        const actions = createActions();

        targets.get("page:new-tab")!.open(actions);
        expect(actions.createNewTab).toHaveBeenCalledOnce();

        targets.get("page:library")!.open(actions);
        expect(actions.openLibrary).toHaveBeenCalledOnce();

        targets.get("page:coach")!.open(actions);
        expect(actions.openCoach).toHaveBeenCalledOnce();

        actions.openCoach.mockClear();
        const personalCoach = targets.get("page:personal-coach");
        expect(personalCoach?.label).toBe("PersonalCoach.Intro.Title");
        personalCoach!.open(actions);
        expect(actions.openCoach).toHaveBeenCalledOnce();

        const coachNotebook = targets.get("page:coach-notebook");
        expect(coachNotebook?.label).toBe("Coach.Section.Notebook");
        coachNotebook!.open(actions);
        expect(actions.openCoachNotebook).toHaveBeenCalledOnce();

        const coachTraining = targets.get("page:coach-training");
        expect(coachTraining?.label).toBe("Coach.Section.Training");
        coachTraining!.open(actions);
        expect(actions.openCoachTraining).toHaveBeenCalledOnce();

        targets.get("page:engines")!.open(actions);
        expect(actions.openEngines).toHaveBeenCalledOnce();

        targets.get("page:accounts")!.open(actions);
        expect(actions.openAccounts).toHaveBeenCalledOnce();

        targets.get("page:settings")!.open(actions);
        expect(actions.openSettings).toHaveBeenCalledOnce();

        for (const category of visibleSettingCategories(facts)) {
            actions.openSettings.mockClear();
            const entry = targets.get(`settings-category:${category}`);
            expect(entry).toBeDefined();
            entry!.open(actions);
            expect(actions.store.get(settingsNavigationRequestAtom)?.target).toEqual({
                kind: "category",
                category,
            });
            expect(actions.openSettings).toHaveBeenCalledOnce();
        }

        const shownSettings = describeSettings(t, facts).filter((s) => s.shown);
        for (const setting of shownSettings) {
            actions.openSettings.mockClear();
            const entry = targets.get(`setting:${setting.id}`);
            expect(entry).toBeDefined();
            expect(entry!.label).toBe(setting.title);
            entry!.open(actions);
            expect(actions.store.get(settingsNavigationRequestAtom)?.target).toEqual({
                kind: "setting",
                settingId: setting.id,
            });
            expect(actions.openSettings).toHaveBeenCalledOnce();
        }
    });

    test("feedback target opens prefilled when a draft is provided and empty otherwise", () => {
        const targets = buildAssistantTargets(t, facts);
        const actions = createActions();
        const feedback = targets.get("feedback")!;

        feedback.open(actions, { feedbackType: "bug", message: "Board froze after promotion." });
        expect(actions.openFeedback).toHaveBeenLastCalledWith({
            type: "bug",
            message: "Board froze after promotion.",
        });

        feedback.open(actions, null);
        expect(actions.openFeedback).toHaveBeenLastCalledWith(undefined);

        feedback.open(actions);
        expect(actions.openFeedback).toHaveBeenLastCalledWith(undefined);
    });

    test("omits Coach category, personal-coach target, and Coach settings when Coach is disabled", () => {
        const disabledFacts: SettingsBuildFacts = { platform: "darwin", coachEnabled: false };
        const targets = buildAssistantTargets(t, disabledFacts);
        expect(targets.has("page:personal-coach")).toBe(false);
        expect(targets.has("settings-category:coach")).toBe(false);
        expect(targets.has("setting:coach-engine")).toBe(false);
        expect(targets.has("setting:native-bar")).toBe(false);

        const linkList = assistantLinkTargets(targets);
        expect(linkList.length).toBe(targets.size);

        const settingsPayload = assistantSettingsPayload(t, disabledFacts);
        expect(settingsPayload.every((s) => targets.has(s.targetId))).toBe(true);
    });

    test("page:personal-coach navigates to /coach via real router and opens Coach dock only when personal coach is on", async () => {
        targetActionMocks.coachAvailable.mockResolvedValue(true);
        const store = createStore();
        store.sub(coachEnabledAtom, () => {});
        await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
        store.set(coachConnectionHandlesAtom, ["conn-1"]);
        store.set(personalCoachNoticeAcceptedAtom, []);
        store.set(assistantPanelOpenAtom, false);
        store.set(assistantDockModeAtom, "assistant");

        const targets = buildAssistantTargets(t, facts);
        const personalCoach = targets.get("page:personal-coach")!;

        let captured: AssistantTargetActions | null = null;
        const rootRoute = createRootRoute({
            component: () => {
                captured = useAssistantTargetActions({
                    createNewTab: vi.fn(),
                    openAccounts: vi.fn(),
                    openEngines: vi.fn(),
                    openSettings: vi.fn(),
                });
                return null;
            },
        });
        const guideRoute = createRoute({ getParentRoute: () => rootRoute, path: "/guide" });
        const coachRoute = createRoute({ getParentRoute: () => rootRoute, path: "/coach" });
        const router = createRouter({
            routeTree: rootRoute.addChildren([guideRoute, coachRoute]),
            history: createMemoryHistory({ initialEntries: ["/guide"] }),
        });

        const host = document.createElement("div");
        const root = createRoot(host);
        try {
            await act(async () => {
                await router.load();
            });
            await act(async () => {
                root.render(
                    createElement(Provider, { store }, createElement(RouterProvider, { router })),
                );
            });

            // When personal coach is off, navigates to /coach without opening the dock.
            await act(async () => {
                await personalCoach.open(captured!);
            });
            expect(router.state.location.pathname).toBe("/coach");
            expect(store.get(assistantPanelOpenAtom)).toBe(false);
            expect(store.get(assistantDockModeAtom)).toBe("assistant");

            // Navigate back to /guide, turn personal coach on, and open the target again.
            await act(async () => {
                await router.navigate({ to: "/guide" });
            });
            store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
            await act(async () => {
                await personalCoach.open(captured!);
            });
            expect(router.state.location.pathname).toBe("/coach");
            expect(store.get(assistantPanelOpenAtom)).toBe(true);
            expect(store.get(assistantDockModeAtom)).toBe("coach");
        } finally {
            await act(async () => root.unmount());
        }
    });
});
