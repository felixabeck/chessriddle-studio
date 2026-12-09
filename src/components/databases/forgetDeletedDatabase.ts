import type { createStore } from "jotai";
import type { ScopedMutator } from "swr";
import type { DatabaseHandle } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { forgetExplorerDatabaseAtom, referenceDbAtom } from "@/state/atoms";
import { closeDatabaseTab, tabIdsOfDatabase, retargetDatabaseTabs } from "./openDatabaseTab";
import { DATABASE_LIST_KEY } from "@/hooks/useDatabaseList";
import { sameDatabaseHandle, withoutDeletedDatabase, type DatabaseList } from "@/utils/db";

type Store = ReturnType<typeof createStore>;

/**
 * Forgets every stored choice and cached result that names a deleted database: the reference
 * database, the explorer's saved filters and comparison, its database tabs, each result cache
 * bound to its handle, and its row and leaf in the database list (so the list stays right even
 * when the reload after the deletion fails). Whoever deletes a database calls this once it is
 * gone. With `replacedBy` (an opponent's updated games) its database tabs show the replacement
 * instead of closing.
 */
export function forgetDeletedDatabase(
    deleted: DatabaseHandle,
    store: Store,
    mutateCache: ScopedMutator,
    { replacedBy }: { replacedBy?: DatabaseHandle } = {},
): void {
    if (sameDatabaseHandle(store.get(referenceDbAtom), deleted)) {
        store.set(referenceDbAtom, null);
        void tauri.clearGames();
    }
    store.set(forgetExplorerDatabaseAtom, deleted);
    void mutateCache<DatabaseList>(
        DATABASE_LIST_KEY,
        (current) => withoutDeletedDatabase(current, deleted),
        { revalidate: false },
    );
    if (replacedBy) retargetDatabaseTabs(deleted, replacedBy);
    else for (const id of tabIdsOfDatabase(deleted)) closeDatabaseTab(id);
    // Clear every result-set cache bound to this exact opaque handle. A later
    // revalidation must never resurrect data belonging to the deleted database.
    void mutateCache(
        (key) =>
            Array.isArray(key) &&
            key.length > 1 &&
            typeof key[1] === "object" &&
            key[1] !== null &&
            "id" in key[1] &&
            "kind" in key[1] &&
            key[1].kind === "database" &&
            sameDatabaseHandle(key[1] as DatabaseHandle, deleted),
        undefined,
        { revalidate: false },
    );
}
