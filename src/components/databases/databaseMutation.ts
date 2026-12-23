import { notifications } from "@mantine/notifications";
import i18n from "@/i18n";
import type { DatabaseHandle, DbGameHeadersUpdate, FileWorkspaceHandle } from "@/bindings";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { collectSWRKeys, databaseHandleKey, sameDatabaseHandle } from "@/utils/db";
import {
    errorUnlessCancelled,
    logFailureSafely,
    runDestructiveWithRefresh,
    safeFailureContext,
} from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { notifyUnlessCancelled, runUnlessCancelled } from "@/components/files/notifyError";
import { type DatabaseConversionOperation, runDatabaseConversion } from "@/state/atoms";
import { type Cache, type ScopedMutator, unstable_serialize } from "swr";

/** How a failed list reload is logged. */
export type RefreshFailureLog = {
    operation: string;
    message: string;
    fallbackLabel: string;
    item?: string;
};

const IMPORT_REFRESH_LOG: RefreshFailureLog = {
    operation: "failed import database refresh",
    message: "Failed import database refresh failed",
    fallbackLabel: "Import refresh logging failed",
};

/**
 * Games an import leaves out because Studio cannot read or store them (a damaged ChessBase record,
 * a PGN game of another variant) are missing from the Library's count, so say how many there were.
 */
export function notifySkippedGames(count: number) {
    if (count === 0) return;
    const t = i18n.t.bind(i18n);
    notifications.show({
        color: "warning",
        message: t("Databases.Add.SkippedGames", { count }),
    });
}

/**
 * Runs a database write and then reloads the list, preserving the write's primary outcome: a failed
 * reload sets the refresh-failed state and replaces neither the result nor the error. It settles only
 * after the reload, so an import keeps its operation row, and a game copy its database's pending
 * entry, until the reload has finished, whether or not it succeeded.
 */
export async function refreshAfterDatabaseWrite<T>(
    write: () => Promise<T>,
    refresh: () => Promise<unknown>,
    setRefreshFailed: (failed: boolean) => void,
    notifyTitle: string,
    log: RefreshFailureLog = IMPORT_REFRESH_LOG,
): Promise<T> {
    const reload = async (notifyFailure: boolean) => {
        try {
            await refresh();
            setRefreshFailed(false);
        } catch (cause) {
            setRefreshFailed(true);
            const primaryFailure = safeFailureContext(cause);
            await logFailureSafely(
                `${log.message}: ${primaryFailure.message}`,
                {
                    operation: log.operation,
                    primaryFailure,
                    ...(log.item === undefined ? {} : { item: log.item }),
                },
                log.fallbackLabel,
            );
            if (notifyFailure) notifyUnlessCancelled(notifyTitle, cause, "database");
        }
    };
    let result: T;
    try {
        result = await write();
    } catch (cause) {
        await reload(!errorUnlessCancelled(cause));
        throw cause;
    }
    await reload(true);
    return result;
}

/** Refresh the admitted database's game, player and tournament queries after a game mutation.
 * Results are bounded by the original keys collected from this cache for this operation. */
export async function refreshDatabaseGameQueries(
    file: DatabaseHandle,
    cache: Cache,
    mutate: ScopedMutator,
): Promise<PromiseSettledResult<unknown>[]> {
    const keys = await collectSWRKeys(
        mutate,
        (key) =>
            Array.isArray(key) &&
            (key[0] === "games" || key[0] === "players" || key[0] === "tournaments") &&
            sameDatabaseHandle(key[1] as DatabaseHandle, file),
    );
    return Promise.allSettled(
        keys.map(async (key) => {
            // Committed game mutation invalidates old rows and historical errors even for inactive
            // keys. This does not start a refresh, so the next call owns active revalidation.
            await mutate(key, undefined, { revalidate: false });
            // Fetch failures live in cache state even when revalidation resolves normally.
            const data = await mutate(key);
            const error = cache.get(unstable_serialize(key))?.error;
            if (error !== undefined) throw error;
            return data;
        }),
    );
}

/** Refresh a database's game, player and tournament queries and notify any refresh failure
 * separately under the `"database"` domain without turning a committed mutation into a write error. */
export async function refreshDatabaseGameQueriesOrNotify(args: {
    file: DatabaseHandle;
    cache: Cache;
    mutate: ScopedMutator;
    refreshFailedTitle: string;
    shouldNotify?: () => boolean;
}): Promise<void> {
    const canNotify = args.shouldNotify ?? (() => true);
    try {
        const refreshed = await refreshDatabaseGameQueries(args.file, args.cache, args.mutate);
        for (const result of refreshed) {
            if (result.status === "rejected" && canNotify()) {
                notifyUnlessCancelled(args.refreshFailedTitle, result.reason, "database");
            }
        }
    } catch (error) {
        if (canNotify()) notifyUnlessCancelled(args.refreshFailedTitle, error, "database");
    }
}

/**
 * Reloads what shows `databases` after games were written into them: the database list (`refresh`),
 * then those databases' game, player and tournament lists, also when the list reload fails. That
 * failure is thrown; a failed reload of the others is notified under `refreshFailedTitle`.
 */
export async function refreshWrittenDatabases(args: {
    databases: readonly DatabaseHandle[];
    refresh: () => Promise<unknown>;
    cache: Cache;
    mutate: ScopedMutator;
    refreshFailedTitle: string;
}): Promise<void> {
    const { cache, mutate, refreshFailedTitle } = args;
    try {
        await args.refresh();
    } finally {
        await Promise.all(
            args.databases.map((file) =>
                refreshDatabaseGameQueriesOrNotify({ file, cache, mutate, refreshFailedTitle }),
            ),
        );
    }
}

/** Save updated game headers, then refresh the database's queries and report any refresh failure
 * separately without turning a committed write into a save error. */
export async function saveDbGameHeaders(args: {
    file: DatabaseHandle;
    gameId: number;
    headers: DbGameHeadersUpdate;
    expectedStamp: string;
    cache: Cache;
    mutate: ScopedMutator;
    refreshFailedTitle: string;
    onSaved?: (stamp: string) => void;
}): Promise<string> {
    const stamp = await tauri.writeDbGameHeaders(
        args.file,
        args.gameId,
        args.headers,
        args.expectedStamp,
    );
    args.onSaved?.(stamp);
    await refreshDatabaseGameQueriesOrNotify({
        file: args.file,
        cache: args.cache,
        mutate: args.mutate,
        refreshFailedTitle: args.refreshFailedTitle,
    });
    return stamp;
}

export type DatabaseRemovalState = {
    selected: string | null;
    reference: DatabaseHandle | null;
};

/** Clears every renderer state slot that could still target a deleted capability. */
export function invalidateDeletedDatabase(
    deleted: DatabaseHandle,
    state: DatabaseRemovalState,
): DatabaseRemovalState {
    return {
        selected: state.selected === databaseHandleKey(deleted) ? null : state.selected,
        reference: sameDatabaseHandle(state.reference, deleted) ? null : state.reference,
    };
}

/** Native deletion is the commit point. Renderer state is cleared after success
 * and after `applied-despite-error`, because that category means the primary
 * was already destroyed even though the command rejected. */
export async function deleteDatabaseAndInvalidate(
    deleted: DatabaseHandle,
    remove: (database: DatabaseHandle) => Promise<unknown>,
    invalidate: (database: DatabaseHandle) => void,
): Promise<void> {
    await runDestructiveWithRefresh(
        () => remove(deleted),
        () => invalidate(deleted),
    );
}

/**
 * An export to a PGN file the user picks in the Save dialog: a database, a selection of its games,
 * or a Library file. The button shows loading until it ends; a closed dialog ends it silently and
 * any other failure is notified under `notifyTitle`.
 */
export async function runPgnExport(args: {
    issueDestination: () => Promise<{ handle: FileWorkspaceHandle }>;
    write: (destination: FileWorkspaceHandle) => Promise<unknown>;
    notifyTitle: string;
    setLoading: (loading: boolean) => void;
}): Promise<void> {
    args.setLoading(true);
    try {
        await runUnlessCancelled(args.notifyTitle, async () => {
            const destination = await args.issueDestination();
            await args.write(destination.handle);
        });
    } finally {
        args.setLoading(false);
    }
}

export async function runAddGamesToDatabase(args: {
    /**
     * The PGN to add: the native picker, or files already chosen by dragging them. Several files
     * go into one conversion, which is named after the first until it reports its progress.
     */
    pgnSource: () => Promise<{
        handle: FileWorkspaceHandle;
        name: string;
        furtherHandles?: FileWorkspaceHandle[];
    } | null>;
    convertPgn: (
        progressId: string,
        files: FileWorkspaceHandle[],
        dest: DatabaseHandle,
        ticket: string | null,
    ) => Promise<unknown>;
    dest: DatabaseHandle;
    notifyTitle: string;
    runConversion: (
        sourceFileName: string,
        convert: (operation: DatabaseConversionOperation) => Promise<void>,
    ) => Promise<void>;
}): Promise<void> {
    await runUnlessCancelled(args.notifyTitle, async () => {
        const selected = await args.pgnSource();
        if (!selected) return;
        await args.runConversion(selected.name, async (operation) => {
            operation.throwIfCancelled();
            await args.convertPgn(
                operation.id,
                [selected.handle, ...(selected.furtherHandles ?? [])],
                args.dest,
                operation.ticket,
            );
        });
    });
}

/**
 * Add games, as the Library, an open database and a drop from the operating system run it: the
 * conversion has its progress entry and Cancel, the database list and then the database's game,
 * player and tournament lists are reloaded afterwards (so a view of it that is open shows the new
 * games), and every failure is notified here, so the returned promise does not reject.
 */
export function addGamesToDatabase(args: {
    database: Pick<SuccessDatabaseInfo, "file" | "title">;
    pgnSource: Parameters<typeof runAddGamesToDatabase>[0]["pgnSource"];
    /** Reloads the database list after the import. */
    refresh: () => Promise<unknown>;
    /** The SWR cache whose game, player and tournament lists of the database are reloaded. */
    cache: Cache;
    mutate: ScopedMutator;
    /** Reported when those lists cannot be reloaded; the import's own outcome is unaffected. */
    viewRefreshFailedTitle: string;
    setConversionState: Parameters<typeof runDatabaseConversion>[0];
    setRefreshFailed: (failed: boolean) => void;
    errorTitle: string;
}): Promise<void> {
    const dest = args.database.file;
    const refresh = () =>
        refreshWrittenDatabases({
            databases: [dest],
            refresh: args.refresh,
            cache: args.cache,
            mutate: args.mutate,
            refreshFailedTitle: args.viewRefreshFailedTitle,
        });
    return runAddGamesToDatabase({
        pgnSource: args.pgnSource,
        convertPgn: async (progressId, files, destination, ticket) => {
            const summary = await refreshAfterDatabaseWrite(
                () => tauri.convertPgn(progressId, files, destination, "", null, ticket, null),
                refresh,
                args.setRefreshFailed,
                args.errorTitle,
            );
            notifySkippedGames(summary.skipped_games);
        },
        dest,
        notifyTitle: args.errorTitle,
        runConversion: (sourceFileName, convert) =>
            runDatabaseConversion(
                args.setConversionState,
                {
                    targetDatabase: dest,
                    targetDatabaseTitle: args.database.title,
                    sourceFileName,
                },
                convert,
                {
                    onCancelError: (cause) =>
                        notifyUnlessCancelled(args.errorTitle, cause, "database"),
                },
            ),
    });
}
