import { useStore } from "jotai";
import { useEffect } from "react";
import { useSWRConfig } from "swr";
import { safeFailureContext, warnSafely } from "@/platform/errors";

/** Lets the window show and the saved tabs load before the network and the database are used. */
const START_DELAY_MS = 5000;

/**
 * Fetches the new games of the connected accounts once after Studio starts. The download code
 * loads only then, so it adds nothing to the start itself.
 */
export function useAccountStartSync() {
    const store = useStore();
    const { mutate } = useSWRConfig();
    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => {
            void import("@/state/accountDownload")
                .then(({ syncDownloadedAccounts }) =>
                    syncDownloadedAccounts(store, mutate, controller.signal),
                )
                .catch((error: unknown) =>
                    warnSafely(
                        `Fetching new account games stopped: ${safeFailureContext(error).message}`,
                    ),
                );
        }, START_DELAY_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [store, mutate]);
}
