import { notifications } from "@mantine/notifications";
import { getDefaultStore } from "jotai";
import type { DatabaseHandle } from "@/bindings";
import i18n from "@/i18n";
import { commitPageTabsAtom, databaseTabsAtom, MAX_DATABASE_TABS } from "@/state/pageTabs";
import {
    databaseTabStore,
    type DatabaseViewStoreApi,
    dropDatabaseTabStore,
} from "@/state/store/database";
import { type SuccessDatabaseInfo, sameDatabaseHandle } from "@/utils/db";

export type DatabaseTabTarget = { to: "/database-tabs/$tabId"; params: { tabId: string } };

export function databaseTabTarget(tabId: string): DatabaseTabTarget {
    return { to: "/database-tabs/$tabId", params: { tabId } };
}

function isListedDatabase(
    database: SuccessDatabaseInfo | DatabaseHandle,
): database is SuccessDatabaseInfo {
    return "type" in database && database.type === "success";
}

/**
 * Opens a new database tab without navigating: a fresh record, and for a listed database its
 * opening view (today's `setDatabase` reset and last-opened reveal); a bare handle is opened when
 * its tab first meets the listing. `prepare` sets up the view further and must return true.
 * Returns the tab id, or `null` when the tab limit is reached (reported here) or a write was
 * refused (reported by the store); a refusal after the record was written closes it again.
 */
export function createDatabaseTab({
    database,
    prepare,
}: {
    database: SuccessDatabaseInfo | DatabaseHandle;
    prepare?: (store: DatabaseViewStoreApi) => boolean;
}): string | null {
    const jotai = getDefaultStore();
    if (jotai.get(databaseTabsAtom).length >= MAX_DATABASE_TABS) {
        notifications.show({
            color: "red",
            message: i18n.t("Databases.Tabs.Limit", {
                count: MAX_DATABASE_TABS,
                defaultValue: "At most {{count}} database tabs can be open. Close one first.",
            }),
        });
        return null;
    }
    const id = crypto.randomUUID();
    const handle = isListedDatabase(database) ? database.file : database;
    const created = jotai.set(
        commitPageTabsAtom,
        (value) => ({ ...value, databases: [...value.databases, { id, database: handle }] }),
        "refuse",
    );
    if (!created) return null;
    const store = databaseTabStore(id);
    const ready =
        store !== null &&
        (isListedDatabase(database)
            ? store.getState().setDatabase(database)
            : store.setState({ openPending: true })) &&
        (prepare?.(store) ?? true);
    if (!ready) {
        closeDatabaseTab(id);
        return null;
    }
    return id;
}

/**
 * Opens a new database tab and shows it; every in-app way of opening a database goes through
 * here. Navigates only once the tab and its view were stored (d-20261028-01).
 */
export function openDatabaseTab({
    database,
    navigate,
    prepare,
}: {
    database: SuccessDatabaseInfo | DatabaseHandle;
    navigate: (target: DatabaseTabTarget) => unknown;
    prepare?: (store: DatabaseViewStoreApi) => boolean;
}): boolean {
    const id = createDatabaseTab({ database, prepare });
    if (id === null) return false;
    void navigate(databaseTabTarget(id));
    return true;
}

/**
 * Closes database tab `id`: removes its record (kept closed for this session even when the write
 * is refused, which is reported), its view store and its in-memory reveal, selection and return
 * state. A shown tab is left by `TabCommandsProvider`, which watches for a vanished shown tab.
 */
export function closeDatabaseTab(id: string) {
    getDefaultStore().set(
        commitPageTabsAtom,
        (value) =>
            value.databases.some((record) => record.id === id)
                ? { ...value, databases: value.databases.filter((record) => record.id !== id) }
                : value,
        "failOpen",
    );
    dropDatabaseTabStore(id);
}

/** The ids of the open database tabs that show `database`. */
export function tabIdsOfDatabase(database: DatabaseHandle): string[] {
    return getDefaultStore()
        .get(databaseTabsAtom)
        .filter((record) => sameDatabaseHandle(record.database, database))
        .map((record) => record.id);
}

/**
 * The tabs of `previous` now show `next` (an opponent's replacement database): each keeps its
 * place with its ids cleared (`retargetDatabase`).
 */
export function retargetDatabaseTabs(previous: DatabaseHandle, next: DatabaseHandle) {
    for (const id of tabIdsOfDatabase(previous))
        databaseTabStore(id)?.getState().retargetDatabase(next);
}
