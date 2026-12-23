import { notifications } from "@mantine/notifications";
import type { DatabaseHandle } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { tauri } from "@/platform/tauri";
import { databaseHandleKey } from "@/utils/db";
import { formatNumber } from "@/utils/format";
import {
    type DatabaseWriteConversionContext,
    runDatabaseWriteConversion,
} from "./databaseWriteConversion";

/**
 * Removes the copies of games from a database as a conversion and says how many were removed.
 * Reports the outcome itself and never rejects, so the confirmation can close at once.
 */
export async function removeDuplicateGames(
    args: DatabaseWriteConversionContext & { file: DatabaseHandle; name: string; locale: string },
): Promise<void> {
    const { file, name, t } = args;
    const failedTitle = t("Common.Error");
    try {
        const removed = await runDatabaseWriteConversion({
            ...args,
            title: name,
            row: { sourceFileName: null, removesDuplicates: true },
            write: (operation) => tauri.deleteDuplicatedGames(file, operation.id, operation.ticket),
            failedTitle,
            refreshFailedTitle: failedTitle,
            refreshLog: {
                operation: "failed duplicate removal database refresh",
                message: "Failed duplicate removal database refresh failed",
                fallbackLabel: "Duplicate removal refresh logging failed",
                item: databaseHandleKey(file),
            },
        });
        notifications.show({
            color: "success",
            message: t("Databases.RemoveDup.Done", {
                count: removed,
                number: formatNumber(removed, args.locale),
                name,
            }),
        });
    } catch (cause) {
        notifyUnlessCancelled(failedTitle, cause, "database");
    }
}
