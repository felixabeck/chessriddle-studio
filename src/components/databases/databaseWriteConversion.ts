import type { TFunction } from "i18next";
import type { Cache, ScopedMutator } from "swr";
import type { DatabaseHandle } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import {
    type DatabaseConversionEntry,
    type DatabaseConversionOperation,
    runDatabaseConversion,
} from "@/state/atoms";
import {
    type RefreshFailureLog,
    refreshAfterDatabaseWrite,
    refreshWrittenDatabases,
} from "./databaseMutation";

// Kept apart from `databaseMutation.ts`, which the board route also loads.

/** What a caller of `runDatabaseWriteConversion` passes through from its component. */
export type DatabaseWriteConversionContext = {
    /** Reloads the database list after the write. */
    refresh: () => Promise<unknown>;
    cache: Cache;
    mutate: ScopedMutator;
    setConversionState: Parameters<typeof runDatabaseConversion>[0];
    setRefreshFailed: (failed: boolean) => void;
    t: TFunction;
};

/**
 * Runs a write into the existing database `file` as a conversion, with its progress row and
 * Cancel, then reloads the database list and the database's open lists. Rejects with the write's
 * own failure; failures to cancel or to reload are notified here.
 */
export function runDatabaseWriteConversion<T>(
    args: DatabaseWriteConversionContext & {
        file: DatabaseHandle;
        title: string;
        /** What the row shows besides the database. */
        row: Pick<DatabaseConversionEntry, "sourceFileName" | "removesDuplicates">;
        write: (operation: DatabaseConversionOperation) => Promise<T>;
        /** Titles a failure to cancel. */
        failedTitle: string;
        /** Titles a failure to reload the database's open lists. */
        refreshFailedTitle: string;
        refreshLog?: RefreshFailureLog;
    },
): Promise<T> {
    return runDatabaseConversion(
        args.setConversionState,
        { targetDatabase: args.file, targetDatabaseTitle: args.title, ...args.row },
        (operation) =>
            refreshAfterDatabaseWrite(
                () => {
                    operation.throwIfCancelled();
                    return args.write(operation);
                },
                () =>
                    refreshWrittenDatabases({
                        databases: [args.file],
                        refresh: args.refresh,
                        cache: args.cache,
                        mutate: args.mutate,
                        refreshFailedTitle: args.refreshFailedTitle,
                    }),
                args.setRefreshFailed,
                args.t("Common.Error"),
                args.refreshLog,
            ),
        { onCancelError: (cause) => notifyUnlessCancelled(args.failedTitle, cause, "database") },
    );
}
