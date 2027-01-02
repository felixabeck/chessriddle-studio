import { atom, getDefaultStore } from "jotai";
import i18n from "@/i18n";
import { normalizeError, warnSafely } from "@/platform/errors";
import { ask, check, platform, type Update } from "@/platform/native";
import { tauri } from "@/platform/tauri";
import { tabsAtom } from "./atoms";
import { hasChangedForm } from "./openForms";
import { isQuitGateInProgress, scanBlockingTabs, settleBeforeExit } from "./quitGate";
import { restartStudio } from "./quitWindow";

/** Upper bound for the startup update check; a slow or unreachable endpoint must not linger. */
export const UPDATE_CHECK_TIMEOUT_MS = 15_000;

/** What the plugin reports while it downloads. */
export type DownloadEvent = Parameters<NonNullable<Parameters<Update["download"]>[0]>>[0];

/** What `UpdateNotice` shows about the update the player accepted. */
export type AppUpdate = { version: string } & (
    | {
          phase: "downloading";
          /** Whole percent, or null while the size of the download is unknown. */
          percent: number | null;
      }
    | { phase: "installing" }
    | {
          phase: "ready";
          /** False on Windows, where the installer runs only at the restart. */
          installed: boolean;
          /** The last Restart now was held back because there may be unsaved changes. */
          heldBack: boolean;
          restart: () => void;
          dismiss: () => void;
      }
    | { phase: "restarting" }
    | { phase: "restartFailed"; dismiss: () => void }
    | { phase: "failed"; message: string; dismiss: () => void }
);

/** The accepted update of this run, in memory only; null when there is nothing to tell. */
export const appUpdateAtom = atom<AppUpdate | null>(null);

function show(update: AppUpdate | null): void {
    getDefaultStore().set(appUpdateAtom, update);
}

const dismiss = () => show(null);

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function shouldDeferUpdateRestart(): boolean {
    if (isQuitGateInProgress()) {
        warnSafely("Update restart deferred: a quit is already in progress");
        return true;
    }
    if (hasChangedForm()) {
        warnSafely("Update restart deferred: unsaved changes in an open form");
        return true;
    }
    try {
        if (scanBlockingTabs(getDefaultStore().get(tabsAtom)).length > 0) {
            warnSafely("Update restart deferred: unsaved work in open tabs");
            return true;
        }
        return false;
    } catch (e) {
        warnSafely(`Failed to inspect tabs before update restart: ${e}`);
        return true;
    }
}

/**
 * Stores what the page holds before an update ends the process. Call it before
 * `shouldDeferUpdateRestart`, so an edit made while it runs still defers the restart.
 */
function settleBeforeRestart(): Promise<void> {
    return settleBeforeExit(async () => {
        const { drainWorkspaceSession } = await import("@/state/workspaceSession");
        return drainWorkspaceSession();
    }, warnSafely);
}

/** On Windows the updater plugin starts the installer and ends the process inside `install()` (tauri-plugin-updater `install_inner` calls `std::process::exit`), so nothing after it runs. */
function installEndsProcess(): boolean {
    return platform() === "windows";
}

/** Turns the plugin's download events into the notice's percent. */
function downloadProgress(version: string, isCurrent: () => boolean) {
    let total = 0;
    let received = 0;
    let shown: number | null = null;
    return (event: DownloadEvent) => {
        if (!isCurrent()) return;
        if (event.event === "Started") total = event.data.contentLength ?? 0;
        if (event.event !== "Progress") return;
        received += event.data.chunkLength;
        if (total <= 0) return;
        const percent = Math.min(100, Math.floor((received / total) * 100));
        // One chunk is a few kilobytes: only a new whole percent is worth a render.
        if (percent === shown) return;
        shown = percent;
        show({ phase: "downloading", version, percent });
    };
}

/** Shows the ready notice and resolves with the player's answer; an unmount answers "later". */
function askForRestart(
    notice: { version: string; installed: boolean; heldBack: boolean },
    signal: AbortSignal,
): Promise<"restart" | "later"> {
    return new Promise((resolve) => {
        const later = () => resolve("later");
        signal.addEventListener("abort", later, { once: true });
        show({ phase: "ready", ...notice, restart: () => resolve("restart"), dismiss: later });
    });
}

/**
 * Downloads the update the player accepted and offers the restart. Studio never restarts by
 * itself: it ends only when the player presses Restart now and no tab or form may lose unsaved work.
 * Until then this call, and with it the caller's update handle, stays open.
 */
async function installUpdate(update: Update, signal: AbortSignal): Promise<void> {
    const { version } = update;
    const accepted = await ask(i18n.t("Updater.Available", { version }), {
        title: i18n.t("Updater.Title"),
        kind: "info",
    });
    if (!accepted || signal.aborted) return;

    const reportFailure = (e: unknown) => {
        if (signal.aborted) return;
        warnSafely(`Failed to install update ${version}: ${e}`);
        show({ phase: "failed", version, message: normalizeError(e).message, dismiss });
    };
    show({ phase: "downloading", version, percent: null });
    // A late event of the plugin's channel must not bring the progress back.
    let downloading = true;
    try {
        await update.download(downloadProgress(version, () => downloading && !signal.aborted));
    } catch (e) {
        reportFailure(e);
        return;
    } finally {
        downloading = false;
    }
    if (signal.aborted) return;

    const installsBeforeRestart = !installEndsProcess();
    if (installsBeforeRestart) {
        show({ phase: "installing", version });
        try {
            await update.install();
        } catch (e) {
            reportFailure(e);
            return;
        }
        // The plugin API takes no AbortSignal: an install that settles after unmount offers nothing.
        if (signal.aborted) return;
    }

    let heldBack = false;
    for (;;) {
        if (
            (await askForRestart(
                { version, installed: installsBeforeRestart, heldBack },
                signal,
            )) === "later"
        ) {
            dismiss();
            return;
        }
        show({ phase: "restarting", version });
        await settleBeforeRestart();
        if (signal.aborted) return;
        if (!shouldDeferUpdateRestart()) break;
        heldBack = true;
    }

    let installFailure: { cause: unknown } | undefined;
    if (!installsBeforeRestart) {
        try {
            await tauri.shutDownBeforeUpdate();
        } catch (e) {
            // Refused only while Studio is closing already: that exit is not turned into a restart.
            reportFailure(e);
            return;
        }
        try {
            await update.install();
            return;
        } catch (e) {
            // The backend is shut down for good, so only a restart makes Studio usable again.
            warnSafely(`Failed to install update ${version}, restarting without it: ${e}`);
            installFailure = { cause: e };
        }
    }
    try {
        await restartStudio();
    } catch (e) {
        warnSafely(`Failed to restart after update ${version}: ${e}`);
        if (signal.aborted) return;
        if (installFailure) {
            reportFailure(installFailure.cause);
            return;
        }
        show({ phase: "restartFailed", version, dismiss });
    }
}

function closeUpdate(update: Update | null) {
    if (!update) return;
    void update.close().catch((e) => warnSafely(`Failed to release update handle: ${e}`));
}

/** Runs after the window reveal and the startup sequence settled and never blocks the reveal;
 * every failure ends in `warn`. */
export async function checkForAppUpdate(signal: AbortSignal): Promise<void> {
    let update: Update | null;
    let pendingUpdate: Promise<Update | null> | undefined;
    try {
        pendingUpdate = check();
        update = await withTimeout(pendingUpdate, UPDATE_CHECK_TIMEOUT_MS);
    } catch (e) {
        // The plugin check cannot be cancelled. Release any handle delivered after timeout,
        // and consume a late rejection even after startup has unmounted.
        void pendingUpdate?.then(closeUpdate, () => undefined);
        if (!signal.aborted) warnSafely(`Update check failed: ${e}`);
        return;
    }
    if (!update) return;
    signal.addEventListener("abort", dismiss, { once: true });
    try {
        if (!signal.aborted) await installUpdate(update, signal);
    } catch (e) {
        if (!signal.aborted) warnSafely(`Update failed: ${e}`);
        dismiss();
    } finally {
        closeUpdate(update);
    }
}
