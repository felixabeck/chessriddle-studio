/**
 * Whether the native `workspace-session` store holds a session this process could not take over.
 *
 * Import-free on purpose: `pathOwners.ts` reads it during startup, and importing
 * `workspaceSession.ts` there would close an import cycle through the atoms.
 */
export const WORKSPACE_SESSION_UNAVAILABLE_KEY = "workspace-session-unavailable";

/** Backs up the marker, because full or refused session storage can refuse the marker itself. */
let unavailableInThisDocument = false;

/**
 * The marker survives a webview reload and ends with the process. `session` is a getter because
 * reading `sessionStorage` itself may throw.
 */
export function markWorkspaceSessionUnavailable(session: () => Pick<Storage, "setItem">): void {
    unavailableInThisDocument = true;
    try {
        session().setItem(WORKSPACE_SESSION_UNAVAILABLE_KEY, "1");
    } catch {
        // The in-memory flag still protects this load.
    }
}

export function isWorkspaceSessionUnavailable(session: Pick<Storage, "getItem">): boolean {
    if (unavailableInThisDocument) return true;
    try {
        return session.getItem(WORKSPACE_SESSION_UNAVAILABLE_KEY) === "1";
    } catch {
        return false;
    }
}

/** Forgets what this document knew; a marker from before a reload stays in force. */
export function forgetUnavailableInThisDocument(): void {
    unavailableInThisDocument = false;
}

/** The store was cleared completely, so nothing is left that this process could overwrite. */
export function clearWorkspaceSessionUnavailable(session: Pick<Storage, "removeItem">): void {
    unavailableInThisDocument = false;
    try {
        session.removeItem(WORKSPACE_SESSION_UNAVAILABLE_KEY);
    } catch {
        // Best effort: the store itself is already empty.
    }
}
