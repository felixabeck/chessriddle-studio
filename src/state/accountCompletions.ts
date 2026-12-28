import type { createStore } from "jotai";
import type { AccountCompletion, AccountImportRequest } from "@/bindings";
import { tauri, tauriSubscriptions, TauriCommandError } from "@/platform/tauri";
import {
    isErrorReported,
    logFailureSafely,
    markErrorReported,
    safeFailureContext,
    warnSafely,
} from "@/platform/errors";
import { notifyListenerError, notifyUnlessCancelled } from "@/components/files/notifyError";
import { notifications } from "@mantine/notifications";
import i18n from "@/i18n";
import { accountCompletionsAtom, databaseConversionStateAtom } from "./atoms";

export const accountCompletionKey = (request: Pick<AccountImportRequest, "provider" | "account">) =>
    `${request.provider}_${request.account.toLowerCase()}`;

type Surface = {
    refresh: () => Promise<unknown>;
    collectionNotice: (visible: boolean) => void;
    /** Takes a result only while no other surface of the account is there, such as its card. */
    fallback?: boolean;
};
type Store = ReturnType<typeof createStore>;
type AccountObserver = {
    observe: (key: string, surface: Surface) => () => void;
    run: (request: AccountImportRequest, quiet: boolean) => Promise<void>;
};

function createAccountObserver(store: Store): AccountObserver {
    /** Each surface with the first snapshot read for it, which settles once that was applied. */
    const surfaces = new Map<string, Map<Surface, Promise<void>>>();
    const applications = new Map<string, { attempt: number; result: Promise<void> }>();
    const settled = new Map<string, number>();
    let live = 0;
    let running = new Map<string, number>();
    let sequence = Promise.resolve();
    let observations = Promise.resolve();
    let unlisten: (() => void) | undefined;
    let initialization: Promise<void> | undefined;
    let active = true;
    /** Accounts whose current run Studio started by itself: its failure goes to the log only. */
    const quietRuns = new Set<string>();

    function report(error: unknown, key: string) {
        if (isErrorReported(error)) return error;
        if (quietRuns.has(key)) {
            warnSafely(
                `Background download of ${key} failed: ${safeFailureContext(error).message}`,
            );
        } else {
            notifyUnlessCancelled(i18n.t("Common.Error"), error, "database");
        }
        markErrorReported(error);
        return error;
    }

    function surfaceOf(key: string): Surface | undefined {
        const views = [...(surfaces.get(key)?.keys() ?? [])];
        return views.find((view) => !view.fallback) ?? views[0];
    }

    function isSettledRunning(entry: AccountCompletion): boolean {
        if (entry.outcome.state !== "running") return false;
        const settledAttempt = settled.get(entry.id);
        return settledAttempt !== undefined && settledAttempt >= entry.attempt;
    }

    function settle(completion: AccountCompletion) {
        if (!active || completion.outcome.state === "running") return;
        const runningAttempt = running.get(completion.id);
        if (runningAttempt === undefined || runningAttempt <= completion.attempt) {
            const conversionId = `conversion:${completion.id}`;
            store.set(databaseConversionStateAtom, (previous) =>
                previous.some((entry) => entry.id === conversionId)
                    ? previous.filter((entry) => entry.id !== conversionId)
                    : previous,
            );
            running.delete(completion.id);
        }
        const key = accountCompletionKey(completion.request);
        store.set(accountCompletionsAtom, (previous) => {
            const current = previous.get(key);
            if (
                current?.id !== completion.id ||
                current.outcome.state !== "running" ||
                current.attempt > completion.attempt
            ) {
                return previous;
            }
            const next = new Map(previous);
            next.set(key, completion);
            return next;
        });
        const previousSettled = settled.get(completion.id);
        if (previousSettled === undefined || completion.attempt > previousSettled) {
            settled.set(completion.id, completion.attempt);
        }
    }

    function apply(completion: AccountCompletion): Promise<void> {
        if (!active || completion.outcome.state === "running") return Promise.resolve();
        const previous = applications.get(completion.id);
        if (previous?.attempt === completion.attempt) return previous.result;
        const key = accountCompletionKey(completion.request);
        const surface = surfaceOf(key);
        if (!surface) return Promise.resolve();
        const failure =
            completion.outcome.state === "failed"
                ? new TauriCommandError(completion.outcome.result)
                : undefined;
        const result = sequence
            .then(async () => {
                if (!active) return;
                const retained = await tauri.pendingAccountCompletions();
                if (!active) return;
                if (!retained.some((entry) => entry.id === completion.id)) {
                    // A delayed command or snapshot keeps its rejection after another observer's ack.
                    if (failure) {
                        markErrorReported(failure);
                        throw failure;
                    }
                    return;
                }
                settle(completion);
                if (completion.publication && completion.publication.durability !== "Durable") {
                    notifications.show({
                        message: i18n.t("Home.Accounts.DownloadDurabilityUncertain"),
                        color: "warning",
                    });
                }
                if (failure) {
                    report(failure, key);
                } else if (completion.outcome.state === "succeeded") {
                    surface.collectionNotice(completion.outcome.result.collectionNotice);
                }
                try {
                    if (completion.publication || completion.stored) await surface.refresh();
                } catch (error) {
                    if (!failure) throw report(error, key);
                    // The import's own failure stays the one shown, and is still acknowledged.
                    const primaryFailure = safeFailureContext(error);
                    await logFailureSafely(
                        `Account import database refresh failed for ${key}: ${primaryFailure.message}`,
                        { operation: "account import database refresh", primaryFailure },
                        `Account import refresh logging failed for ${key}`,
                    );
                }
                if (!active) return;
                await tauri.acknowledgeAccountCompletion(completion.id);
                if (!active) return;
                if (!completion.deletionPending) {
                    store.set(accountCompletionsAtom, (previous) => {
                        const next = new Map(previous);
                        next.delete(key);
                        return next;
                    });
                }
                if (failure) throw failure;
            })
            .catch((error) => {
                throw failure ? report(failure, key) : error;
            })
            .finally(() => {
                // Only unfinished deletion needs a local receipt. Other replays read native absence.
                if (!completion.deletionPending) applications.delete(completion.id);
            });
        applications.set(completion.id, { attempt: completion.attempt, result });
        sequence = result.catch(() => undefined);
        return result;
    }

    async function readSnapshot() {
        const snapshot = await tauri.pendingAccountCompletions();
        if (!active) return;
        const known = new Set(
            [...store.get(accountCompletionsAtom).values(), ...snapshot].map(
                (entry) => `conversion:${entry.id}`,
            ),
        );
        store.set(databaseConversionStateAtom, (previous) => {
            const importing = new Map(
                snapshot
                    .filter((entry) => entry.importing && !isSettledRunning(entry))
                    .map((entry) => [`conversion:${entry.id}`, entry]),
            );
            const next = previous.filter(
                (entry) => !known.has(entry.id) || importing.delete(entry.id),
            );
            for (const [id, completion] of importing) {
                const { target, account, provider } = completion.request;
                if (completion.outcome.state === "running" && target.kind === "unlinked") {
                    next.push({
                        id,
                        totalGames: 0,
                        elapsedSeconds: 0,
                        targetDatabase: target.database,
                        targetDatabaseTitle: target.title,
                        sourceFileName: `${account}_${provider}.pgn`,
                    });
                }
            }
            return next;
        });
        store.set(accountCompletionsAtom, (previous) => {
            const next = new Map<string, AccountCompletion>();
            for (const entry of snapshot) {
                const key = accountCompletionKey(entry.request);
                if (isSettledRunning(entry)) {
                    const current = previous.get(key);
                    if (
                        current?.id === entry.id &&
                        (current.outcome.state !== "running" || current.attempt > entry.attempt)
                    ) {
                        next.set(key, current);
                    }
                } else {
                    next.set(key, entry);
                }
            }
            return next;
        });
        running = new Map(
            snapshot
                .filter((entry) => entry.outcome.state === "running" && !isSettledRunning(entry))
                .map((entry) => [entry.id, entry.attempt]),
        );
        const snapshotIds = new Set(snapshot.map((entry) => entry.id));
        for (const id of settled.keys()) {
            if (!snapshotIds.has(id)) settled.delete(id);
        }
        for (const completion of snapshot) await apply(completion).catch(notifyListenerError);
        disposeIfIdle();
    }

    function refresh() {
        const run = observations.then(readSnapshot);
        observations = run.catch(() => undefined);
        return run;
    }

    function initialize() {
        initialization ??= (async () => {
            // Subscribe before the snapshot so a terminal result cannot fall into a delivery gap.
            const disposeSubscription = await tauriSubscriptions.completionChanged(() => {
                if (active) void refresh().catch(notifyListenerError);
            });
            if (!active) return disposeSubscription();
            unlisten = disposeSubscription;
            window.addEventListener("pagehide", dispose, { once: true });
        })().catch((error) => {
            initialization = undefined;
            throw error;
        });
        return initialization;
    }

    function dispose() {
        if (!active) return;
        active = false;
        unlisten?.();
        window.removeEventListener("pagehide", dispose);
        if (observers.get(store) === self) observers.delete(store);
    }

    function disposeIfIdle() {
        if (!surfaces.size && !live && !running.size) dispose();
    }

    const self: AccountObserver = {
        observe(key: string, surface: Surface) {
            let views = surfaces.get(key);
            if (!views) surfaces.set(key, (views = new Map()));
            views.set(surface, initialize().then(refresh).catch(notifyListenerError));
            return () => {
                views.delete(surface);
                if (!views.size) surfaces.delete(key);
                disposeIfIdle();
            };
        },
        async run(request: AccountImportRequest, quiet: boolean) {
            const key = accountCompletionKey(request);
            live++;
            if (quiet) quietRuns.add(key);
            if (!initialization) void initialize().then(refresh).catch(notifyListenerError);
            try {
                // A result kept from before, as after a reload, would answer the import instead of
                // a new download. The first snapshot of a surface takes it; a failed one has been
                // reported and stops nothing.
                await Promise.all(surfaces.get(key)?.values() ?? []);
                const completion = await tauri.importAccountGames(request);
                if (completion.outcome.state !== "running") {
                    settle(completion);
                }
                await apply(completion);
                if (completion.outcome.state === "failed") {
                    throw new TauriCommandError(completion.outcome.result);
                }
            } finally {
                quietRuns.delete(key);
                live--;
                disposeIfIdle();
            }
        },
    };
    return self;
}

const observers = new WeakMap<Store, AccountObserver>();
function observerFor(store: Store) {
    let observer = observers.get(store);
    if (!observer) {
        observer = createAccountObserver(store);
        observers.set(store, observer);
    }
    return observer;
}

export function observeAccountCompletions(store: Store, key: string, surface: Surface) {
    return observerFor(store).observe(key, surface);
}

/**
 * The caller still rejects with its own command-path error, marked by the shared reporter.
 * `quiet` is for a run the user did not ask for: whichever surface applies it, a failure is
 * logged instead of shown.
 */
export async function runAccountImport(
    store: Store,
    request: AccountImportRequest,
    { quiet = false }: { quiet?: boolean } = {},
): Promise<void> {
    return observerFor(store).run(request, quiet);
}
