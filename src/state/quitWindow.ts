import { warnSafely } from "@/platform/errors";
import { exit, getCurrentWebviewWindow, platform } from "@/platform/native";
import { tauri } from "@/platform/tauri";

/** How long the quit waits for WebKit to confirm the page's last writes. */
export const PAGE_SETTLE_LIMIT_MS = 1_000;

/**
 * Runs the page's closing work and waits until WebKit's storage process has its last writes.
 *
 * Everything that saves on close listens for `pagehide` and for `beforeunload`, which
 * `settleBeforeExit` sends while the durable store can still be written. Cache Storage and
 * `localStorage` share one ordered connection to the storage process, so an answer from the first
 * proves that every earlier `localStorage` write has arrived. Returns whether that was proven in
 * time.
 */
async function settlePage(): Promise<boolean> {
    window.dispatchEvent(new Event("pagehide"));
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(
            () => reject(new Error(`no answer within ${PAGE_SETTLE_LIMIT_MS} ms`)),
            PAGE_SETTLE_LIMIT_MS,
        );
    });
    try {
        await Promise.race([caches.has("quit"), limit]);
        return true;
    } catch (error) {
        warnSafely(
            `Quit: the page's last writes are unconfirmed, so its process exits on its own: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Destroys the main window at quit; the page never runs again afterwards.
 *
 * On Linux WebKit's page process often crashes while it exits (f-20260830-50), so a settled page is
 * ended by the app instead. An unsettled one is never killed: its last writes could be lost.
 */
export async function destroyMainWindow(): Promise<void> {
    if (platform() === "linux" && (await settlePage())) {
        await tauri.closeSettledWindow();
        return;
    }
    await getCurrentWebviewWindow().destroy();
}

/**
 * Ends Studio the way a quit does, with its whole shutdown, and starts it again. Call it after
 * `settleBeforeExit`. Rejects when the process could not be ended; then nothing restarts later.
 */
export async function restartStudio(): Promise<void> {
    await tauri.setRestartAtExit(true);
    try {
        await destroyMainWindow();
    } catch (error) {
        warnSafely(
            `Restart: the window could not be destroyed, so the process is ended: ${
                error instanceof Error ? error.message : String(error)
            }`,
        );
        try {
            await exit(0);
        } catch (exitError) {
            await tauri
                .setRestartAtExit(false)
                .catch((e) => warnSafely(`Restart: it could not be taken back: ${e}`));
            throw exitError;
        }
    }
}
