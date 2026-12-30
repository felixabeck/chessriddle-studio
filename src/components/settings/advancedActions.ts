import { ask } from "@/platform/native";
import { errorCategoryOf } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import i18n from "@/i18n";
import { initializePathOwners } from "@/state/pathOwners";
import { countUnsavedGames } from "@/state/quitGate";
import { tabStorage } from "@/state/store/tabStorage";
import { nativeUnsavedGames } from "@/state/unsavedGames";
import {
    getWorkspaceSessionMirror,
    nativeWorkspaceSession,
    type DrainResult,
    type WorkspaceSessionMirror,
    type WorkspaceSessionNative,
} from "@/state/workspaceSession";
import type { Tab } from "@/state/workspaceTypes";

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

export function reloadApp(): void {
    location.reload();
}

export async function openAppLogs(): Promise<void> {
    await tauri.openAppLog();
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** What is lost and what stays, with the open games whose unsaved changes go too. */
function clearSavedDataQuestion(tabs: readonly Tab[], t: Translate): string {
    const { unsaved, unchecked } = countUnsavedGames(tabs);
    const parts: string[] = [];
    if (unsaved > 0) parts.push(t("Menu.Help.ClearSavedData.UnsavedGames", { count: unsaved }));
    if (unchecked > 0) parts.push(t("Menu.Help.ClearSavedData.UnsavedUnknown"));
    parts.push(t("Menu.Help.ClearSavedData.Confirm"));
    return parts.join("\n\n");
}

/** Confirms, then clears saved data through the window's workspace session mirror. */
export async function clearSavedData(options: {
    tabs: readonly Tab[];
    mirror?: Pick<WorkspaceSessionMirror, "pause" | "resume" | "drain">;
    t?: Translate;
}): Promise<void> {
    const mirror =
        options.mirror ??
        getWorkspaceSessionMirror(() => {
            throw new Error("Workspace session mirror was not started");
        });
    const t = options.t ?? ((key, vars) => i18n.t(key, vars));
    if (
        !(await ask(clearSavedDataQuestion(options.tabs, t), {
            title: t("Menu.Help.ClearSavedData.Title"),
            kind: "warning",
        }))
    ) {
        return;
    }
    // Startup still reads the storage this clears; its failure does not keep the data.
    await initializePathOwners().catch(() => undefined);
    await clearWorkspaceAndUnsavedBeforeWipe({
        mirror,
        sessionNative: nativeWorkspaceSession,
        legacyNative: nativeUnsavedGames,
        wipe: () => {
            localStorage.clear();
            sessionStorage.clear();
            tabStorage.discardPending();
            location.reload();
        },
    });
}
