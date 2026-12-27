import { ask } from "@/platform/native";
import { errorCategoryOf } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import i18n from "@/i18n";
import { initializePathOwners } from "@/state/pathOwners";
import type { PracticeDeckInventory } from "@/bindings";
import { refreshPracticeInventory } from "@/state/practiceStorage";
import { nativeUnsavedGames } from "@/state/unsavedGames";
import {
    getWorkspaceSessionMirror,
    nativeWorkspaceSession,
    type DrainResult,
    type WorkspaceSessionMirror,
    type WorkspaceSessionNative,
} from "@/state/workspaceSession";

async function clearNativeStoreOrResume(
    clear: () => Promise<string[]>,
    resume: () => void,
): Promise<void> {
    let leftover: string[];
    try {
        leftover = await clear();
    } catch (error) {
        resume();
        throw new Error(
            i18n.t("Menu.Help.ClearSavedData.UnsavedFailed", { category: errorCategoryOf(error) }),
        );
    }
    if (leftover.length > 0) {
        resume();
        throw new Error(
            i18n.t("Menu.Help.ClearSavedData.UnsavedLeftover", { count: leftover.length }),
        );
    }
}

/**
 * Drains the session mirror, clears both the durable session store and the legacy unsaved-games
 * store, and wipes web storage. On any failure keeps the session and resumes the mirror (clearing
 * store-unavailable mode only if the session store itself was cleared completely).
 */
export async function clearWorkspaceAndUnsavedBeforeWipe(deps: {
    mirror: Pick<WorkspaceSessionMirror, "pause" | "resume" | "drain">;
    sessionNative: Pick<WorkspaceSessionNative, "clear">;
    legacyNative: { clear: () => Promise<string[]> };
    wipe: () => void;
}): Promise<void> {
    deps.mirror.pause();
    let drained: DrainResult;
    try {
        drained = await deps.mirror.drain();
    } catch (error) {
        deps.mirror.resume({ clearedCompletely: false });
        throw new Error(
            i18n.t("Menu.Help.ClearSavedData.UnsavedFailed", { category: errorCategoryOf(error) }),
        );
    }
    if (!drained.finished) {
        deps.mirror.resume({ clearedCompletely: false });
        throw new Error(i18n.t("Menu.Help.ClearSavedData.UnsavedPending"));
    }

    await clearNativeStoreOrResume(
        () => deps.sessionNative.clear(),
        () => deps.mirror.resume({ clearedCompletely: false }),
    );
    await clearNativeStoreOrResume(
        () => deps.legacyNative.clear(),
        () => deps.mirror.resume({ clearedCompletely: true }),
    );

    try {
        deps.wipe();
    } catch (error) {
        // Both stores are empty now; the session goes on, so every key is rewritten from it.
        deps.mirror.resume({ clearedCompletely: true });
        throw error;
    }
}

export type ClearSavedDataAfterConfirmationDeps = {
    blockedMessage: (decks: string[]) => string;
    clear: () => void | Promise<void>;
};

function affectedPracticeDecks(inventory: PracticeDeckInventory | null): string[] {
    if (!inventory) return [i18n.t("Board.Practice.Data")];
    const affected = new Set(
        inventory.anomalies.map((anomaly) =>
            anomaly.fileId !== null && anomaly.game !== null
                ? `${anomaly.fileId} (${anomaly.game})`
                : anomaly.leaf,
        ),
    );
    return [...affected].sort();
}

export async function clearSavedDataAfterConfirmation(
    deps: ClearSavedDataAfterConfirmationDeps,
): Promise<void> {
    // Startup still reads the storage this clears; its failure does not keep the data.
    await initializePathOwners().catch(() => undefined);
    const affected = affectedPracticeDecks(await refreshPracticeInventory());
    if (affected.length > 0) {
        throw new Error(deps.blockedMessage(affected));
    }
    await deps.clear();
}

export function reloadApp(): void {
    location.reload();
}

export async function openAppLogs(): Promise<void> {
    await tauri.openAppLog();
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** Confirms, then clears saved data through the window's workspace session mirror. */
export async function clearSavedData(options?: {
    mirror?: Pick<WorkspaceSessionMirror, "pause" | "resume" | "drain">;
    t?: Translate;
}): Promise<void> {
    const mirror =
        options?.mirror ??
        getWorkspaceSessionMirror(() => {
            throw new Error("Workspace session mirror was not started");
        });
    const t = options?.t ?? ((key, vars) => i18n.t(key, vars));
    if (
        !(await ask(t("Menu.Help.ClearSavedData.Confirm"), {
            title: t("Menu.Help.ClearSavedData.Title"),
            kind: "warning",
        }))
    ) {
        return;
    }
    await clearSavedDataAfterConfirmation({
        blockedMessage: (decks) =>
            t("Menu.Help.ClearSavedData.PracticeBlocked", {
                decks: decks.join(", "),
                practiceData: t("Board.Practice.Data"),
            }),
        clear: () =>
            clearWorkspaceAndUnsavedBeforeWipe({
                mirror,
                sessionNative: nativeWorkspaceSession,
                legacyNative: nativeUnsavedGames,
                wipe: () => {
                    localStorage.clear();
                    sessionStorage.clear();
                    location.reload();
                },
            }),
    });
}
