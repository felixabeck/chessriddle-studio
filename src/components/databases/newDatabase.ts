import type { DatabaseHandle } from "@/bindings";
import { tauri } from "@/platform/tauri";
import {
    errorUnlessCancelled,
    logFailureSafely,
    runWithAppliedRecovery,
    safeFailureContext,
} from "@/platform/errors";
import { useSetAtom } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import {
    databaseConversionRefreshFailedAtom,
    databaseConversionStateAtom,
    runDatabaseConversion,
    type DatabaseConversionEntry,
    type DatabaseConversionOperation,
} from "@/state/atoms";
import { refreshAfterDatabaseWrite } from "./databaseMutation";
import { inDatabaseFolder } from "./databaseLookup";

/**
 * Creates the database `filename` at the root of the Databases tree, reports it
 * through `onCreated`, and runs `build` into it. A failed or cancelled build
 * deletes the new database again and rethrows the build's failure. A failure of
 * that cleanup is logged; it is passed to `onSecondaryFailure` only when the build
 * was cancelled, because a failed build is already reported. PGN import and the
 * database merge share this.
 */
export async function buildIntoNewDatabase(
    filename: string,
    onCreated: (handle: DatabaseHandle) => void,
    build: (handle: DatabaseHandle) => Promise<unknown>,
    operation?: Pick<DatabaseConversionOperation, "throwIfCancelled">,
    onSecondaryFailure?: (cause: unknown) => void,
): Promise<DatabaseHandle> {
    const root = (await tauri.getDatabaseWorkspace()).root;
    const dbPath = await runWithAppliedRecovery(
        () => tauri.createWorkspaceDatabase(root, filename, { kind: "root" }),
        async () =>
            (await tauri.listWorkspaceDatabases(root)).entries.find(
                (candidate) => candidate.filename === filename && inDatabaseFolder(candidate, null),
            )?.handle,
    );
    onCreated(dbPath);
    try {
        operation?.throwIfCancelled();
        await build(dbPath);
    } catch (cause) {
        try {
            await tauri.deleteDatabase(dbPath);
        } catch (cleanupCause) {
            const primaryFailure = safeFailureContext(cleanupCause);
            await logFailureSafely(
                `Failed import database cleanup failed: ${primaryFailure.message}`,
                { operation: "failed import database cleanup", primaryFailure },
                "Import cleanup logging failed",
            );
            if (!errorUnlessCancelled(cause)) onSecondaryFailure?.(cleanupCause);
        }
        throw cause;
    }
    return dbPath;
}

/**
 * Runs `work` as a Library conversion: a Library row with progress and Cancel, a
 * refresh of the Library afterwards, and failures notified under the database
 * domain. `work` receives the operation and the callback for a secondary failure.
 * PGN import and the reference database build share this.
 */
export function useLibraryConversion(reloadDatabases: () => Promise<unknown>) {
    const { t } = useTranslation();
    const setConversionState = useSetAtom(databaseConversionStateAtom);
    const setRefreshFailed = useSetAtom(databaseConversionRefreshFailedAtom);
    return useCallback(
        <T>(
            target: {
                title: string;
                sourceFileName: string;
                build?: DatabaseConversionEntry["build"];
            },
            work: (
                operation: DatabaseConversionOperation,
                onSecondaryFailure: (cause: unknown) => void,
            ) => Promise<T>,
        ) => {
            const notify = (cause: unknown) =>
                notifyUnlessCancelled(t("Common.Error"), cause, "database");
            return runDatabaseConversion(
                setConversionState,
                {
                    targetDatabase: null,
                    targetDatabaseTitle: target.title,
                    sourceFileName: target.sourceFileName,
                    ...(target.build ? { build: target.build } : {}),
                },
                (operation) =>
                    refreshAfterDatabaseWrite(
                        () => work(operation, notify),
                        async () => {
                            await reloadDatabases();
                        },
                        setRefreshFailed,
                        t("Common.Error"),
                    ),
                { onCancelError: notify },
            );
        },
        [reloadDatabases, setConversionState, setRefreshFailed, t],
    );
}
