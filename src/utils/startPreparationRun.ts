import type { createStore } from "jotai";
import { cardTrainingGames } from "@/components/panels/practice/fileDeckSources";
import type { TrainingTarget } from "@/components/panels/practice/runPlanner";
import { timedRunLaunchAtom } from "@/state/atoms";
import { savedPreparationsAtom } from "@/state/preparationPreferences";
import { currentRepertoireDocument } from "@/state/repertoireDocument";
import {
    type PreparationOwner,
    type PreparationSettings,
    withStartedPreparation,
} from "@/state/savedPreparations";
import { progressPositions } from "@/utils/preparationProgress";
import {
    buildPreparationRunCandidates,
    type PreparationTarget,
    readPreparationDecks,
} from "@/utils/preparationRun";

export type PreparationStart =
    /** `skippedChapters` were left out because their practice data could not be read. */
    | { kind: "started"; skippedChapters: number }
    | { kind: "no-positions" }
    | { kind: "practice-unreadable" }
    /** Nothing is left to train because the chapters that hold it are paused. */
    | { kind: "paused" }
    /** Aborted, or the tab was refused. */
    | { kind: "cancelled" };

/**
 * Trains a preparation's positions: reads the files' decks and documents, hands the run to the New
 * Tab `openTab` names (`null`: refused), and saves the preparation under its `owner`. `show` brings
 * that tab up; when it fails the run is taken back and nothing is saved. A failed read, tab or
 * navigation is thrown.
 */
export async function startPreparationRun({
    store,
    owner,
    opponent,
    settings,
    targets,
    signal,
    openTab,
    show,
}: {
    store: ReturnType<typeof createStore>;
    /** `null`: the opponent's database has no known file, so nothing can be saved. */
    owner: PreparationOwner | null;
    /** The opponent's short name, for the card that names his move order. */
    opponent: string;
    settings: PreparationSettings;
    targets: readonly PreparationTarget[];
    signal: AbortSignal;
    openTab: () => Promise<string | null> | string | null;
    show?: () => void | Promise<void>;
}): Promise<PreparationStart> {
    if (targets.length === 0) return { kind: "no-positions" };
    try {
        const files = new Map(
            targets.flatMap(({ sources }) =>
                sources.map(({ workspaceKey, file }) => [workspaceKey, file] as const),
            ),
        );
        const decks = await readPreparationDecks(store, [...files.keys()], signal);
        signal.throwIfAborted();
        // Each file's training games (A10), from a document read in full; without one the file's
        // chapters are left out and counted.
        const trainingGames = new Map<string, Map<string, TrainingTarget>>();
        let paused = false;
        for (const [workspaceKey, file] of files) {
            const document = await currentRepertoireDocument(file.handle);
            signal.throwIfAborted();
            if (document.status === "ready" && document.complete) {
                trainingGames.set(workspaceKey, cardTrainingGames(document));
                paused ||= document.games.some((game) => game.trainingPaused);
            }
        }
        const { candidates, chapters, skippedChapters } = buildPreparationRunCandidates(
            targets,
            decks,
            trainingGames,
        );
        if (candidates.length === 0) {
            return { kind: skippedChapters === 0 && paused ? "paused" : "practice-unreadable" };
        }

        const newTabId = await openTab();
        if (newTabId === null) return { kind: "cancelled" };
        signal.throwIfAborted();
        const id = crypto.randomUUID();
        const startedAt = Date.now();
        const orders = new Map(
            targets.flatMap(({ boardState, transposed }) =>
                transposed ? [[boardState, transposed] as const] : [],
            ),
        );
        store.set(timedRunLaunchAtom, {
            id,
            deadline: startedAt + settings.minutes * 60 * 1000,
            startedAt,
            newTabId,
            candidates,
            chapters,
            ...(orders.size > 0 ? { transpositions: { opponent, orders } } : {}),
        });
        try {
            await show?.();
        } catch (error) {
            if (store.get(timedRunLaunchAtom)?.id === id) store.set(timedRunLaunchAtom, null);
            throw error;
        }
        if (owner) {
            store.set(savedPreparationsAtom, (entries) =>
                withStartedPreparation(
                    entries,
                    { ...owner, ...settings, positions: progressPositions(targets) },
                    startedAt,
                    crypto.randomUUID(),
                ),
            );
        }
        return { kind: "started", skippedChapters };
    } catch (error) {
        if (signal.aborted) return { kind: "cancelled" };
        throw error;
    }
}
