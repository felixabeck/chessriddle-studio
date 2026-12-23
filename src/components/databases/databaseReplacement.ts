import type { createStore } from "jotai";
import type { ScopedMutator } from "swr";
import type { DatabaseHandle } from "@/bindings";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import { readDatabaseChoices, restoreDatabaseChoicesAtom } from "@/state/atoms";
import { catalogRootRow, type CatalogLeafIdentity } from "@/utils/db";

/** Gives the stored choices of a deleted database to the copy that replaces it. */
export type CarryChoicesTo = (replacement: DatabaseHandle) => void;

/**
 * Deletes a database that an update installs again. The deletion clears every stored choice that
 * names it, so they are read first; the returned function gives them to the new copy. It works on
 * the store, because the dialog that started the update may be closed by then. When the
 * install fails, the returned function is not called and the choices stay cleared.
 */
export async function deleteForReplacement(
    installed: DatabaseHandle,
    deleteDatabase: (file: DatabaseHandle) => Promise<void>,
    store: ReturnType<typeof createStore>,
): Promise<CarryChoicesTo> {
    const choices = readDatabaseChoices(store.get, installed);
    await deleteDatabase(installed);
    return (replacement) =>
        store.set(restoreDatabaseChoicesAtom, { choices, database: replacement });
}

/**
 * Publishes the Library after a catalog download and gives the new copy the choices of the one it
 * replaced. The copy counts even while Studio still prepares it: its handle stays the same.
 */
export async function publishCatalogCopy(
    mutate: ScopedMutator,
    entry: CatalogLeafIdentity,
    carryTo?: CarryChoicesTo,
): Promise<void> {
    const listing = await publishDatabaseList(mutate);
    const copy = catalogRootRow(listing?.databases ?? [], entry);
    if (copy) carryTo?.(copy.file);
}
