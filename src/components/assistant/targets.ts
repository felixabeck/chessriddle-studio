import type { createStore } from "jotai";
import type { PersonalFeedbackDraft } from "@/bindings";
import type { FeedbackDraft } from "@/components/feedback/openFeedbackContext";
import {
    describeSettings,
    settingCategoryTitle,
    visibleSettingCategories,
    type SettingsBuildFacts,
    type SettingsTranslator,
} from "@/components/settings/settingsDescription";
import { coachDockOpenAtom, coachUsableAtom } from "@/state/coachAvailability";
import { requestSettingsNavigation } from "@/state/settingsNavigation";

export type HelpTargetActions = {
    createNewTab: () => void | Promise<unknown>;
    openLibrary: () => void | Promise<unknown>;
    openCoach: () => void | Promise<unknown>;
    openCoachNotebook: () => void | Promise<unknown>;
    openCoachTraining: () => void | Promise<unknown>;
    openEngines: () => void | Promise<unknown>;
    openAccounts: () => void | Promise<unknown>;
    openSettings: () => void | Promise<unknown>;
    openFeedback: (draft?: FeedbackDraft) => void;
    store: ReturnType<typeof createStore>;
};

export type HelpTargetEntry = {
    readonly id: string;
    readonly label: string;
    /** Opens nothing behind the Coach: a form above it, or the Coach itself. */
    readonly keepsCoachOpen?: true;
    readonly open: (
        actions: HelpTargetActions,
        draft?: PersonalFeedbackDraft | null,
    ) => void | Promise<unknown>;
};

/**
 * Closed registry of every navigation target the Guide and the Coach may link to in this build.
 * Labels always come from the app's translations, never from the model.
 */
export function buildHelpTargets(
    t: SettingsTranslator,
    facts: SettingsBuildFacts,
): ReadonlyMap<string, HelpTargetEntry> {
    const targets = new Map<string, HelpTargetEntry>();
    const add = (entry: HelpTargetEntry) => {
        targets.set(entry.id, entry);
    };

    add({
        id: "page:new-tab",
        label: t("Tab.NewTab"),
        open: (actions) => actions.createNewTab(),
    });
    add({
        id: "page:library",
        label: t("SideBar.Library"),
        open: (actions) => actions.openLibrary(),
    });
    add({
        id: "page:coach",
        label: t("SideBar.Coach"),
        open: (actions) => actions.openCoach(),
    });
    if (facts.coachEnabled) {
        add({
            id: "page:personal-coach",
            label: t("PersonalCoach.Intro.Title"),
            keepsCoachOpen: true,
            open: (actions) => {
                if (actions.store.get(coachUsableAtom)) {
                    actions.store.set(coachDockOpenAtom, true);
                }
                return actions.openCoach();
            },
        });
    }
    add({
        id: "page:coach-notebook",
        label: t("Coach.Section.Notebook"),
        open: (actions) => actions.openCoachNotebook(),
    });
    add({
        id: "page:coach-training",
        label: t("Coach.Section.Training"),
        open: (actions) => actions.openCoachTraining(),
    });
    add({
        id: "page:engines",
        label: t("SideBar.Engines"),
        open: (actions) => actions.openEngines(),
    });
    add({
        id: "page:accounts",
        label: t("SideBar.Accounts"),
        open: (actions) => actions.openAccounts(),
    });
    add({
        id: "page:settings",
        label: t("SideBar.Settings"),
        open: (actions) => actions.openSettings(),
    });
    add({
        id: "feedback",
        label: t("Menu.Help.SendFeedback"),
        keepsCoachOpen: true,
        open: (actions, draft) =>
            actions.openFeedback(
                draft ? { type: draft.feedbackType, message: draft.message } : undefined,
            ),
    });

    for (const category of visibleSettingCategories(facts)) {
        add({
            id: `settings-category:${category}`,
            label: settingCategoryTitle(t, category),
            open: (actions) => {
                requestSettingsNavigation({ kind: "category", category }, actions.store);
                return actions.openSettings();
            },
        });
    }

    for (const setting of describeSettings(t, facts)) {
        if (!setting.shown) continue;
        add({
            id: `setting:${setting.id}`,
            label: setting.title,
            open: (actions) => {
                requestSettingsNavigation(
                    { kind: "setting", settingId: setting.id },
                    actions.store,
                );
                return actions.openSettings();
            },
        });
    }

    return targets;
}
