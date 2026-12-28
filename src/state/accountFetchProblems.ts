import { atom, type createStore } from "jotai";
import { errorUnlessCancelled } from "@/platform/errors";
import { type AccountFailure, accountFailure } from "./accountFailure";

/** Why Studio could not fetch an account's new games by itself. */
export type AccountFetchProblem =
    | AccountFailure
    | "noConnection"
    /** The account's plain database must first be linked to a file. */
    | "linkNeeded";

type AccountFetchState = { problem: AccountFetchProblem | null; connectionFailures: number };

/** Being offline for a while is normal, so only this many failures in a row are worth a line. */
const CONNECTION_FAILURES_SHOWN = 3;

/**
 * In-memory only: how the automatic fetches of each account went since the last success, by
 * `accountCompletionKey`. The account card shows the problem.
 */
export const accountFetchStatesAtom = atom<ReadonlyMap<string, AccountFetchState>>(new Map());

type Store = ReturnType<typeof createStore>;

/** The problem behind a failed fetch, or `null` for a cancelled one, which says nothing. */
export function accountFetchProblem(error: unknown): AccountFetchProblem | null {
    const failure = errorUnlessCancelled(error);
    if (!failure || failure.backendCategory === "cancellation") return null;
    if (!failure.remoteHttpRejection && failure.backendCategory === "network") {
        return "noConnection";
    }
    return accountFailure({ ...failure, category: failure.backendCategory });
}

function setState(store: Store, key: string, state: AccountFetchState) {
    store.set(accountFetchStatesAtom, (previous) => new Map(previous).set(key, state));
}

/** Forgets the account's failures: games arrived, or what kept them away was dealt with. */
export function clearAccountFetchProblem(store: Store, key: string) {
    setState(store, key, { problem: null, connectionFailures: 0 });
}

/**
 * Call before an automatic fetch. The returned function notes what stopped it, unless the
 * account's failures were cleared meanwhile, as by a new sign-in: the fetch then says nothing
 * about the account as it is now.
 */
export function watchAccountFetch(store: Store, key: string) {
    const before = store.get(accountFetchStatesAtom).get(key);
    return (problem: AccountFetchProblem) => {
        if (store.get(accountFetchStatesAtom).get(key) !== before) return;
        if (problem !== "noConnection") {
            setState(store, key, { problem, connectionFailures: 0 });
            return;
        }
        const connectionFailures = (before?.connectionFailures ?? 0) + 1;
        setState(store, key, {
            problem:
                connectionFailures >= CONNECTION_FAILURES_SHOWN
                    ? problem
                    : (before?.problem ?? null),
            connectionFailures,
        });
    };
}
