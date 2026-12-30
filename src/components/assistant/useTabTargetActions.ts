import { useNavigate } from "@tanstack/react-router";
import { useStore as useAtomStore } from "jotai";
import { useMemo } from "react";
import { useOpenFeedback } from "@/components/feedback/openFeedbackContext";
import { useTabCommands } from "@/components/tabs/TabCommands";
import type { AssistantTargetActions } from "./targets";

/** What a link target of the Guide or of a Coach answer opens: its pages open as the application's tabs. */
export function useTabTargetActions(): AssistantTargetActions {
    const { newTab, showPageTab } = useTabCommands();
    const navigate = useNavigate();
    const store = useAtomStore();
    const openFeedback = useOpenFeedback();

    return useMemo<AssistantTargetActions>(
        () => ({
            createNewTab: newTab,
            openLibrary: () => navigate({ to: "/library" }),
            openCoach: () => navigate({ to: "/coach" }),
            openCoachNotebook: () => navigate({ to: "/coach", search: { section: "notebook" } }),
            openCoachTraining: () => navigate({ to: "/coach", search: { section: "training" } }),
            openEngines: () => showPageTab("engines"),
            openAccounts: () => showPageTab("accounts"),
            openSettings: () => showPageTab("settings"),
            openFeedback,
            store,
        }),
        [navigate, newTab, openFeedback, showPageTab, store],
    );
}
