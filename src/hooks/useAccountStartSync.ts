import { useStore } from "jotai";
import { useEffect } from "react";
import { useSWRConfig } from "swr";
import { safeFailureContext, warnSafely } from "@/platform/errors";
import { onWindowReturn } from "./windowReturn";

/** Lets the window show and the saved tabs load before the network and the database are used. */
const START_DELAY_MS = 5000;
/** The least time between two fetches, so going back and forth between windows asks no one twice. */
const MIN_INTERVAL_MS = 5 * 60_000;
/** While the window is visible, new games are fetched this often. */
const VISIBLE_INTERVAL_MS = 30 * 60_000;

/**
 * Fetches the new games of the connected accounts after Studio starts, when the player comes back
 * to the window (a game was just played in the browser) and every half hour while it is visible. A
 * return too soon after the last fetch is made up for once the time has passed. The download code
 * loads only then, so it adds nothing to the start itself.
 */
export function useAccountStartSync() {
    const store = useStore();
    const { mutate } = useSWRConfig();
    useEffect(() => {
        const controller = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        let lastStart = Number.NEGATIVE_INFINITY;
        let startDelayOver = false;
        let fetching = false;
        const arm = (delay: number) => {
            clearTimeout(timer);
            timer = setTimeout(fetchNow, delay);
        };
        const fetchNow = () => {
            startDelayOver = true;
            // Without a visible window there is no one to fetch for; the return fetches.
            if (fetching || document.visibilityState !== "visible") {
                arm(VISIBLE_INTERVAL_MS);
                return;
            }
            fetching = true;
            lastStart = Date.now();
            void import("@/state/accountDownload")
                .then(({ syncDownloadedAccounts }) =>
                    syncDownloadedAccounts(store, mutate, controller.signal),
                )
                .catch((error: unknown) =>
                    warnSafely(
                        `Fetching new account games stopped: ${safeFailureContext(error).message}`,
                    ),
                )
                .finally(() => {
                    fetching = false;
                    if (!controller.signal.aborted) arm(VISIBLE_INTERVAL_MS);
                });
        };
        arm(START_DELAY_MS);
        const stopWatching = onWindowReturn(() => {
            if (fetching || !startDelayOver) return;
            // With no fetch yet, `lastStart` is minus infinity and the fetch starts at once.
            arm(Math.max(0, lastStart + MIN_INTERVAL_MS - Date.now()));
        });
        return () => {
            clearTimeout(timer);
            stopWatching();
            controller.abort();
        };
    }, [store, mutate]);
}
