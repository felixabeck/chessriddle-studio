import { getDefaultStore } from "jotai";
import { commitPageTabsAtom, type DatabaseTabRecord, databaseTabsAtom } from "@/state/pageTabs";
import {
    type DatabaseViewStoreApi,
    forgetDatabaseTabTransients,
    resetDatabaseTabStoresForTests,
} from "@/state/store/database";

/** Closes every database tab of the app's default store and forgets their view stores. */
export function resetDatabaseTabs() {
    resetDatabaseTabStoresForTests();
    getDefaultStore().set(
        commitPageTabsAtom,
        (value) =>
            value.pages.length === 0 && value.databases.length === 0
                ? value
                : { pages: [], databases: [] },
        "failOpen",
    );
}

/** The open database tab records, in opening order. */
export function readDatabaseTabs(): readonly DatabaseTabRecord[] {
    return getDefaultStore().get(databaseTabsAtom);
}

/** Puts a test's view store back to a fresh tab: no database, default views, no transients. */
export function resetViewStore(store: DatabaseViewStoreApi) {
    forgetDatabaseTabTransients(store.getState().id);
    store.setState(store.getInitialState(), true);
}
