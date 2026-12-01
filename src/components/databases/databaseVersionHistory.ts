import type { CopyDestination, DatabaseRootHandle, FileVersion } from "@/bindings";
import { versionNameStamp } from "@/components/library/versionTime";
import type { ManagedDatabaseInfo } from "@/utils/db";
import type { TFunction } from "i18next";

/** Linked collections are caches of their PGN file, which carries the history. */
export function hasVersionHistory(
    root: DatabaseRootHandle | null,
    database: Pick<ManagedDatabaseInfo, "collection">,
): root is DatabaseRootHandle {
    return root !== null && !database.collection;
}

/** "Restore as copy" for a database: a new file in the same folder, titled after the version. */
export function databaseCopyDestination(
    root: DatabaseRootHandle,
    database: Pick<ManagedDatabaseInfo, "parent">,
    name: string,
    version: FileVersion,
    t: TFunction,
): CopyDestination {
    return {
        kind: "database",
        root,
        target: database.parent ? { kind: "folder", folder: database.parent } : { kind: "root" },
        filename: `${crypto.randomUUID()}.db3`,
        title: t("VersionHistory.CopyName", {
            defaultValue: "{{name}} (version {{date}})",
            name,
            date: versionNameStamp(version.createdAt),
        }),
    };
}
