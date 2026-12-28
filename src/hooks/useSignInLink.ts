import { useCallback, useState } from "react";
import type { SignInLink } from "@/bindings";
import { warn } from "@/platform/native";
import { tauri, tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";

/** Links kept for attempts this window may still be starting; older ones are dropped first. */
export const KEPT_LINKS = 8;

/**
 * The link of the browser sign-in `attempt`, once the native side has handed it over: the user
 * can open it by hand when the system browser did not open.
 *
 * The listener lives as long as the component that starts sign-ins, so it is registered before the
 * user can start one. A link is kept even when it arrives before the render that knows its
 * attempt (the native side sends it while the command still runs, which can be before React has
 * committed the waiting state that names the attempt), and is matched when it is read; a link of
 * any other attempt is never returned. `null` while no sign-in waits or before its link arrived.
 */
export function useSignInLink(attempt: string | null): string | null {
    const [received, setReceived] = useState<readonly SignInLink[]>([]);
    const subscribe = useCallback(
        (listener: (event: { payload: SignInLink }) => void) =>
            tauriSubscriptions.signInLink(listener),
        [],
    );
    useTauriListener(
        subscribe,
        ({ payload }) => setReceived((links) => [payload, ...links].slice(0, KEPT_LINKS)),
        {
            onError: (error) => {
                void warn(`The sign-in link could not be received: ${error.message}`);
            },
        },
    );
    if (attempt === null) return null;
    return received.find((link) => link.attempt === attempt)?.url ?? null;
}

/**
 * Ends the sign-in `attempt` that waits for the browser, whichever account it is for. The command
 * that started it settles by itself, as cancelled, so nothing is waited for here.
 */
export function cancelSignIn(attempt: string): void {
    tauri.cancelSignIn(attempt).catch((cause: unknown) => {
        void warn(`The sign-in could not be cancelled: ${String(cause)}`);
    });
}
