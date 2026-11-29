import { atom } from "jotai";
import { loadable } from "jotai/utils";
import { logFailureSafely, safeFailureContext } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { personalCoachNoticeAcceptedAtom } from "./personalCoach";

/**
 * Whether this build has the Coach. Read once per document: the native switch cannot change while
 * the app runs. A failed read counts as "not available" so nothing of the Coach is rendered.
 */
const coachAvailableAtom = atom(async () => {
    try {
        return await tauri.coachAvailable();
    } catch {
        return false;
    }
});
const coachAvailableLoadableAtom = loadable(coachAvailableAtom);

/** `true` only once the native side has confirmed the Coach; `false` while that is still unknown. */
export const coachEnabledAtom = atom((get) => {
    const available = get(coachAvailableLoadableAtom);
    return available.state === "hasData" && available.data;
});

/**
 * Connection handles in the native credential registry (answered without reading the keyring).
 * `null` until the first availability check has answered so startup never flashes the
 * introduction card, header button, or Settings empty state prematurely.
 */
export const coachConnectionHandlesAtom = atom<string[] | null>(null);
const coachConnectionHandlesRequestAtom = atom(0);

/**
 * Re-checks which AI connection handles exist in the credential registry (no keyring read).
 * Runs only when the Coach is available; unknown or failed answers keep entries hidden.
 */
export const refreshAssistantAvailabilityAtom = atom(null, async (get, set) => {
    const request = get(coachConnectionHandlesRequestAtom) + 1;
    set(coachConnectionHandlesRequestAtom, request);
    if (!get(coachEnabledAtom)) {
        set(coachConnectionHandlesAtom, null);
        return;
    }
    try {
        const handles = await tauri.coachConnectionHandles();
        if (get(coachConnectionHandlesRequestAtom) === request) {
            set(coachConnectionHandlesAtom, handles);
        }
    } catch (cause) {
        if (get(coachConnectionHandlesRequestAtom) === request) {
            set(coachConnectionHandlesAtom, []);
        }
        const primaryFailure = safeFailureContext(cause);
        void logFailureSafely(
            `Assistant availability check failed: ${primaryFailure.message}`,
            { operation: "assistant-availability", primaryFailure },
            "assistant-availability",
        );
    }
});

/** `true` only when the Coach is available and at least one connection has been confirmed. */
export const assistantAvailableAtom = atom(
    (get) => get(coachEnabledAtom) && (get(coachConnectionHandlesAtom)?.length ?? 0) > 0,
);

/**
 * `true` only when the Coach is available and the personal coach notice has been accepted for
 * at least one connection that still exists in the credential registry (C1, D16).
 */
export const personalCoachOnAtom = atom((get) => {
    if (!get(coachEnabledAtom)) return false;
    const handles = get(coachConnectionHandlesAtom);
    if (!handles || handles.length === 0) return false;
    const accepted = get(personalCoachNoticeAcceptedAtom);
    return handles.some((handle) => accepted.includes(handle));
});

/** Which mode the shared right dock displays in this window (in memory only, never stored). */
export type AssistantDockMode = "assistant" | "coach";
export const assistantDockModeAtom = atom<AssistantDockMode>("assistant");

/** Whether the docked Assistant/Coach panel is open in this window (in memory only). */
export const assistantPanelOpenAtom = atom(false);
