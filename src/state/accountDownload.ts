import type { createStore } from "jotai";
import type { ScopedMutator } from "swr";
import type { DatabaseHandle, FileWorkspaceHandle, PathRef } from "@/bindings";
import {
    inDatabaseFolder,
    listedDefaultDatabaseFolder,
    lookupDatabaseByFilename,
} from "@/components/databases/databaseLookup";
import { accountDatabaseFilename, findAccountDatabase } from "@/components/home/accountDatabase";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import i18n from "@/i18n";
import { runWithAppliedRecovery, safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import type { DatabaseList, ManagedDatabaseInfo, SuccessDatabaseInfo } from "@/utils/db";
import { ensureFileWorkspace } from "@/utils/files";
import type { AccountSite, Session } from "@/utils/session";
import {
    accountCompletionKey,
    observeAccountCompletions,
    runAccountImport,
} from "./accountCompletions";
import {
    accountFetchProblem,
    clearAccountFetchProblem,
    watchAccountFetch,
} from "./accountFetchProblems";
import {
    accountCompletionsAtom,
    accountDownloadsInFlightAtom,
    accountDownloadsStartedEmptyAtom,
    downloadDestinationAtom,
    sessionsAtom,
} from "./atoms";

type Store = ReturnType<typeof createStore>;

export type ConnectedAccount = {
    provider: AccountSite;
    username: string;
    /** The name the account is shown under, which titles a plain account database. */
    title: string;
    /** Native credential handle of a signed-in Lichess account. */
    handle?: string;
};

export type DownloadableAccount = ConnectedAccount & { database: ManagedDatabaseInfo | null };

export type DownloadedAccount = ConnectedAccount & { database: SuccessDatabaseInfo };

export function accountKey({
    provider,
    username,
}: Pick<ConnectedAccount, "provider" | "username">) {
    return accountCompletionKey({ provider, account: username });
}

/** The last piece of work of each account. The next one starts only once it has settled. */
const accountWork = new Map<string, Promise<unknown>>();

/**
 * Runs `work` after every earlier work of the same account. Downloads and single added games
 * share it, so "is the game there, else add it" never overlaps another addition by Studio.
 */
export function runForAccount<T>(key: string, work: () => Promise<T>): Promise<T> {
    const result = (accountWork.get(key) ?? Promise.resolve()).then(work, work);
    accountWork.set(key, result);
    const forget = () => {
        if (accountWork.get(key) === result) accountWork.delete(key);
    };
    void result.then(forget, forget);
    return result;
}

function isPathRef(value: unknown): value is PathRef {
    return (
        typeof value === "object" && value !== null && "id" in value && typeof value.id === "string"
    );
}

/** The saved download folder, or the one the user picks now; `null` when `mayAsk` is off. */
async function ensureDownloadDestination(store: Store, mayAsk: boolean): Promise<PathRef | null> {
    const current = store.get(downloadDestinationAtom);
    if (isPathRef(current) && (await tauri.downloadDestinationIsKnown(current))) return current;
    if (!mayAsk) return null;
    if (current !== null) store.set(downloadDestinationAtom, null);
    const result = await tauri.issueDownloadDestination();
    store.set(downloadDestinationAtom, result);
    return result;
}

export async function ensureAccountDatabaseHandle(
    existing: DatabaseHandle | undefined,
    username: string,
    type: AccountSite,
): Promise<DatabaseHandle> {
    if (existing) return existing;
    const root = (await tauri.getDatabaseWorkspace()).root;
    const filename = accountDatabaseFilename(username, type);
    const listing = await tauri.listWorkspaceDatabases(root);
    // A re-download updates the account's database wherever the user put it. One that cannot be
    // told apart from a copy, or may sit in a folder that could not be read, stops the download
    // instead of creating a second one.
    const lookup = lookupDatabaseByFilename(listing.entries, listing.unread, filename);
    if (lookup.kind === "found") return lookup.database.handle;
    if (lookup.kind === "unavailable") throw new Error(i18n.t("Home.Accounts.HistoryUnavailable"));
    return runWithAppliedRecovery(
        () =>
            tauri.createWorkspaceDatabase(root, filename, {
                kind: "default",
                folder: "onlineGames",
            }),
        async () => {
            // Only the file in the folder this creation targeted counts as its own.
            const after = await tauri.listWorkspaceDatabases(root);
            const folder = listedDefaultDatabaseFolder(after.folders, "onlineGames");
            return folder
                ? after.entries.find(
                      (candidate) =>
                          candidate.filename === filename && inDatabaseFolder(candidate, folder),
                  )?.handle
                : undefined;
        },
    );
}

export type AccountDownloadResult =
    | { status: "finished" }
    /** Another download of the account runs, or there is no folder to save into. */
    | { status: "skipped" }
    /** The account has a plain database that the user must first link to a file. */
    | { status: "migration-required"; workspace: FileWorkspaceHandle };

type DownloadOptions = {
    mutate: ScopedMutator;
    /** For a download Studio starts by itself: it asks nothing and shows no failure. */
    quiet?: boolean;
};

async function importAccount(
    store: Store,
    { provider, username, title, handle, database }: DownloadableAccount,
    quiet: boolean,
): Promise<AccountDownloadResult> {
    let preparation: Awaited<ReturnType<typeof tauri.prepareAccountCollection>> = null;
    if (await tauri.linkedCollectionsSupported()) {
        const workspace = await ensureFileWorkspace();
        if (!workspace) return { status: "skipped" };
        preparation = await tauri.prepareAccountCollection(
            workspace,
            { provider, account: username },
            database?.file ?? null,
        );
        if (preparation?.migrationRequired) return { status: "migration-required", workspace };
        if (preparation && (!preparation.collection || preparation.collection.status !== "ready")) {
            throw new Error(i18n.t("Collections.Unavailable"));
        }
    }
    const since = preparation?.collection?.fetchSinceMs;
    const target = preparation?.collection
        ? { kind: "linked" as const, collection: preparation.collection.id }
        : {
              kind: "unlinked" as const,
              database: await ensureAccountDatabaseHandle(database?.file, username, provider),
              title: title + (provider === "lichess" ? " Lichess" : " Chess.com"),
          };
    // Only a download the user asked for may open the folder picker.
    const destination =
        preparation?.destination ?? (await ensureDownloadDestination(store, !quiet));
    if (!destination) return { status: "skipped" };
    await runAccountImport(
        store,
        {
            provider,
            account: username,
            accountHandle: handle ?? null,
            destination,
            pendingBatch: preparation?.pendingBatch ?? null,
            sinceMs: since ? BigInt(Number(since)) : null,
            target,
        },
        { quiet },
    );
    return { status: "finished" };
}

function markInFlight(store: Store, key: string, database: ManagedDatabaseInfo | null) {
    const empty = database === null || (database.type === "success" && database.game_count === 0);
    store.set(accountDownloadsInFlightAtom, (previous) => new Map(previous).set(key, null));
    store.set(accountDownloadsStartedEmptyAtom, (previous) => {
        const next = new Set(previous);
        if (empty) next.add(key);
        else next.delete(key);
        return next;
    });
}

function clearInFlight(store: Store, key: string) {
    store.set(accountDownloadsInFlightAtom, (previous) => {
        if (!previous.has(key)) return previous;
        const next = new Map(previous);
        next.delete(key);
        return next;
    });
    store.set(accountDownloadsStartedEmptyAtom, (previous) => {
        if (!previous.has(key)) return previous;
        const next = new Set(previous);
        next.delete(key);
        return next;
    });
}

/** The download itself, for a caller that already holds the account's turn (`runForAccount`). */
export async function downloadInAccountTurn(
    store: Store,
    account: DownloadableAccount,
    options: DownloadOptions,
): Promise<AccountDownloadResult> {
    const key = accountKey(account);
    // A mark set before belongs to the download that waits for its turn, and stays.
    const marks = !store.get(accountDownloadsInFlightAtom).has(key);
    if (marks) markInFlight(store, key, account.database);
    // A finished import stays with the native side until a surface of the account takes it, and
    // until then it answers every later download. The account's card can close at any moment, so
    // every download brings a surface of its own for when no card is there.
    const unobserve = observeAccountCompletions(store, key, {
        fallback: true,
        refresh: () => publishDatabaseList(options.mutate),
        collectionNotice: (visible) => {
            if (visible) warnSafely(`The index of account ${key} is not updated yet`);
        },
    });
    try {
        const result = await importAccount(store, account, options.quiet ?? false);
        if (result.status === "finished") {
            clearAccountFetchProblem(store, key);
            // The log's own failures stay its own: the download is finished either way.
            void import("./playedGamesLog")
                .then(({ logPlayedGames }) => logPlayedGames(store))
                .catch(() => undefined); // The run has logged it.
        }
        return result;
    } finally {
        unobserve();
        if (marks) clearInFlight(store, key);
    }
}

/**
 * Downloads the account's new games into its file or database, as the account card's button does.
 * Shows nothing itself: it rejects with the failure, and the caller decides what to show.
 */
export async function downloadAccountGames(
    store: Store,
    account: DownloadableAccount,
    options: DownloadOptions,
): Promise<AccountDownloadResult> {
    const key = accountKey(account);
    if (
        store.get(accountCompletionsAtom).get(key)?.outcome.state === "running" ||
        store.get(accountDownloadsInFlightAtom).has(key)
    ) {
        return { status: "skipped" };
    }
    markInFlight(store, key, account.database);
    try {
        return await runForAccount(key, () => downloadInAccountTurn(store, account, options));
    } finally {
        clearInFlight(store, key);
    }
}

/** Every connected account once, in the order the accounts were added. */
export function connectedAccounts(sessions: readonly Session[]): ConnectedAccount[] {
    const accounts = new Map<string, ConnectedAccount>();
    for (const { lichess, chessCom } of sessions) {
        const account: ConnectedAccount | null = lichess?.username
            ? {
                  provider: "lichess",
                  username: lichess.username,
                  title: lichess.account.username || lichess.username,
                  handle: lichess.handle,
              }
            : chessCom?.username
              ? {
                    provider: "chesscom",
                    username: chessCom.username,
                    title: chessCom.username,
                }
              : null;
        if (account && !accounts.has(accountKey(account))) {
            accounts.set(accountKey(account), account);
        }
    }
    return [...accounts.values()];
}

/**
 * The account with its database, when the user has downloaded its games before and the database
 * can be used now; otherwise `null`. A first download stays the user's own click.
 */
export function downloadedAccount(
    listing: DatabaseList,
    account: ConnectedAccount,
): DownloadedAccount | null {
    const database = findAccountDatabase(listing, account.provider, account.username);
    return database?.type === "success" &&
        database.game_count > 0 &&
        (!database.collection || database.collection.status === "ready")
        ? { ...account, database }
        : null;
}

/**
 * Fetches the new games of every account downloaded before, one account after another. A failure
 * raises no notification, only the line on the account's card; the next account still runs.
 */
export async function syncDownloadedAccounts(
    store: Store,
    mutate: ScopedMutator,
    signal: AbortSignal,
): Promise<void> {
    const accounts = connectedAccounts(store.get(sessionsAtom));
    if (accounts.length === 0) return;
    const listing = await publishDatabaseList(mutate);
    if (!listing) return;
    for (const account of accounts) {
        if (signal.aborted) return;
        const downloaded = downloadedAccount(listing, account);
        if (!downloaded) continue;
        const key = accountKey(account);
        const noteProblem = watchAccountFetch(store, key);
        try {
            const { status } = await downloadAccountGames(store, downloaded, {
                mutate,
                quiet: true,
            });
            if (status !== "finished") {
                warnSafely(`Fetching new games of ${key} did not run: ${status}`);
            }
            if (status === "migration-required") noteProblem("linkNeeded");
        } catch (error) {
            warnSafely(`Fetching new games of ${key} failed: ${safeFailureContext(error).message}`);
            const problem = accountFetchProblem(error);
            if (problem) noteProblem(problem);
        }
    }
}
