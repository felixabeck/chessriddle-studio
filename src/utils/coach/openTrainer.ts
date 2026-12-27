import type { StudioTrainer, TrainingActivity } from "@/bindings";
import i18n from "@/i18n";
import {
    activeTabAtom,
    closeWorkspaceTabAtom,
    closingTabsAtom,
    replaceWorkspaceTabAtom,
    tabsAtom,
} from "@/state/atoms";
import type { Atoms } from "@/state/aiTurnController";
import type { Tab } from "@/state/workspaceTypes";
import { createTab, genID, type SetTabs } from "@/utils/tabs";

/** A trainer's board tab, as the Coach's `open_in_studio` and the training day open it. */
function trainerTab(trainer: StudioTrainer): Omit<Tab, "value" | "gameOrigin"> {
    const t = i18n.t.bind(i18n);
    switch (trainer) {
        case "puzzles":
            return { name: t("Home.PuzzleTraining"), type: "puzzles", puzzleSource: "chessriddle" };
        case "offlinePuzzles":
            return { name: t("Home.PuzzleTraining"), type: "puzzles", puzzleSource: "offline" };
        case "lessons":
            return { name: t("LessonTraining.TabName"), type: "puzzles", puzzleSource: "lessons" };
        case "endgames":
            return { name: t("Home.Card.Endgames.Title"), type: "endgames" };
        case "coordinates":
            return { name: t("Coordinates.Title"), type: "coordinates" };
        case "play":
            return { name: t("Home.NewGame"), type: "play" };
    }
}

/** Whether an open tab is the trainer's: a puzzle tab without a source is the offline one. */
function isTrainerTab(tab: Tab, wanted: Omit<Tab, "value" | "gameOrigin">): boolean {
    if (tab.type !== wanted.type) return false;
    return wanted.type !== "puzzles" || (tab.puzzleSource ?? "offline") === wanted.puzzleSource;
}

/**
 * What the Start of a task's activity opens (#21). Repertoire practice has no trainer tab of its
 * own: it starts from the due positions (Train openings). Games are played elsewhere and worked on
 * from the player's own list, so they have no Start (`null`).
 */
export function startOfActivity(activity: TrainingActivity): StudioTrainer | "duePositions" | null {
    switch (activity) {
        case "chessriddle":
            return "puzzles";
        case "offlinePuzzles":
            return "offlinePuzzles";
        case "endgames":
            return "endgames";
        case "coordinates":
            return "coordinates";
        case "practice":
            return "duePositions";
        case "onlineGames":
        case "gameAnalysis":
            return null;
    }
}

/** How an open of a trainer ended. */
export type TrainerOpen =
    | { kind: "shown"; tabId: string; reused: boolean }
    /** The tab was refused or not confirmed (storage full, a closing window). */
    | { kind: "refused" }
    | { kind: "cancelled" };

/**
 * Brings up the trainer's tab: the open one that already shows it, or a new tab. No other tab's
 * content is replaced. The caller navigates to the boards afterwards.
 */
export async function openTrainer(
    atoms: Atoms,
    trainer: StudioTrainer,
    signal?: AbortSignal,
): Promise<TrainerOpen> {
    const tab = trainerTab(trainer);
    const closing = atoms.get(closingTabsAtom);
    const shown = atoms
        .get(tabsAtom)
        .find((candidate) => !closing.has(candidate.value) && isTrainerTab(candidate, tab));
    if (signal?.aborted) return { kind: "cancelled" };
    if (shown) {
        return atoms.set(activeTabAtom, shown.value)
            ? { kind: "shown", tabId: shown.value, reused: true }
            : { kind: "refused" };
    }
    const setTabs: SetTabs = (update, activeTab, onSaved) =>
        atoms.set(tabsAtom, update, activeTab, onSaved);
    const tabId = await createTab({ tab, setTabs, store: atoms, signal });
    if (tabId) return { kind: "shown", tabId, reused: false };
    return signal?.aborted ? { kind: "cancelled" } : { kind: "refused" };
}

/**
 * Takes back what a Start did when the boards could not be shown (#21): a tab it opened is closed,
 * and the tab that was active before is active again. A tab that took the place of the window's
 * only, empty New Tab (`commitNewTab`) gives way to a New Tab again, never to an empty workspace.
 */
export function takeBackTrainerOpen(
    atoms: Atoms,
    opened: { tabId: string; reused: boolean },
    previousActive: string | null,
    newTabName: string,
): void {
    if (!opened.reused) {
        const tabs = atoms.get(tabsAtom);
        if (tabs.length === 1 && tabs[0].value === opened.tabId) {
            atoms.set(replaceWorkspaceTabAtom, opened.tabId, {
                value: genID(),
                name: newTabName,
                type: "new",
                gameOrigin: { kind: "none" },
            });
            return;
        }
        atoms.set(closeWorkspaceTabAtom, opened.tabId);
    }
    if (
        previousActive !== null &&
        atoms.get(tabsAtom).some((tab) => tab.value === previousActive)
    ) {
        atoms.set(activeTabAtom, previousActive);
    }
}
