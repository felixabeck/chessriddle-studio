import { tauri } from "@/platform/tauri";
import { getDefaultStore } from "jotai";
import type { AuthenticationFailure, AuthenticationStatus } from "@/bindings";
import { accountCompletionKey } from "@/state/accountCompletions";
import { clearAccountFetchProblem } from "@/state/accountFetchProblems";
import { sessionsAtom } from "@/state/atoms";
import { getLichessAccount } from "@/utils/lichess/api";
import { upsertLichessSession } from "@/utils/session";

const POLL_INTERVAL_MS = 500;

// OAuth completion belongs to the application, rather than a mounted account-modal instance.
// The stable normalized username is the request key, so same-tick clicks cannot open two browser
// jobs before native returns the job correlation id. Different aliases may share one account.
export type LichessAuthenticationResult =
    | { ok: true; durabilityUncertain: boolean }
    | { ok: false; reason: AuthenticationFailure };

// Each job carries the sign-in attempt id the native side tags its browser link with. A caller that
// joins a running job gets the same id; the link itself is sent once, to the listeners registered
// when the job started.
const activeJobs = new Map<
    string,
    { attempt: string; completion: Promise<LichessAuthenticationResult> }
>();

async function poll(job: string): Promise<AuthenticationStatus> {
    while (true) {
        const status = await tauri.getAuthenticationStatus(job);
        if (status.state !== "pending") return status;
        await new Promise((resolve) => window.setTimeout(resolve, POLL_INTERVAL_MS));
    }
}

/**
 * Signs `username` in through the browser. `onAttempt` receives the id of the browser sign-in
 * before it starts (or of the running one this call joins): the native side hands the sign-in's
 * link to the waiting window under that id, for when the system browser does not open.
 */
export async function authenticateLichess(
    alias: string,
    username: string,
    onAttempt?: (attempt: string) => void,
): Promise<LichessAuthenticationResult> {
    const key = username.trim().toLocaleLowerCase();
    if (!key) throw new Error("authentication username is required");
    const existing = activeJobs.get(key);
    if (existing) {
        onAttempt?.(existing.attempt);
        return existing.completion;
    }
    const attempt = crypto.randomUUID();
    onAttempt?.(attempt);
    const completion = (async (): Promise<LichessAuthenticationResult> => {
        const started = await tauri.authenticate(username, attempt);
        const completed = await poll(started);
        if (completed.state !== "succeeded") {
            return {
                ok: false,
                reason: completed.state === "failed" ? completed.reason : "other",
            };
        }
        const metadata = completed.account;
        const account = (await getLichessAccount({ handle: metadata.handle }).catch(
            () => null,
        )) ?? {
            id: metadata.username.toLocaleLowerCase(),
            username: metadata.username,
        };
        const store = getDefaultStore();
        store.set(sessionsAtom, (sessions) =>
            upsertLichessSession(sessions, alias, {
                handle: metadata.handle,
                username: metadata.username,
                account,
            }),
        );
        clearAccountFetchProblem(
            store,
            accountCompletionKey({ provider: "lichess", account: metadata.username }),
        );
        return {
            ok: true,
            durabilityUncertain: completed.durability_uncertain ?? false,
        };
    })().finally(() => activeJobs.delete(key));
    activeJobs.set(key, { attempt, completion });
    return completion;
}
