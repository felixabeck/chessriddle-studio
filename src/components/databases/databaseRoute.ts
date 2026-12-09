import {
    databaseHandleKey,
    sameDatabaseHandle,
    type ManagedDatabaseInfo,
    type SuccessDatabaseInfo,
} from "@/utils/db";

export type DatabaseRouteResolution =
    | { status: "loading" }
    | { status: "not_found" }
    | { status: "unavailable"; database: Extract<ManagedDatabaseInfo, { type: "error" }> }
    | { status: "synchronizing"; database: SuccessDatabaseInfo }
    | { status: "ready"; database: SuccessDatabaseInfo };

/**
 * Resolves a database tab's database in the listing. The tab record's handle (`routeKey`) is
 * authoritative; the tab's view store holds only the listing entry it last saw, and must catch up
 * with the current one before database children may render.
 */
export function resolveDatabaseRoute(
    databases: readonly ManagedDatabaseInfo[] | undefined,
    routeKey: string,
    active: SuccessDatabaseInfo | undefined,
): DatabaseRouteResolution {
    if (!databases) return { status: "loading" };
    const database = databases.find((candidate) => databaseHandleKey(candidate.file) === routeKey);
    if (!database) return { status: "not_found" };
    if (database.type === "error") {
        return database.transient || database.upgradeFailed
            ? { status: "unavailable", database }
            : { status: "not_found" };
    }
    return sameDatabaseHandle(database.file, active?.file)
        ? { status: "ready", database }
        : { status: "synchronizing", database };
}
