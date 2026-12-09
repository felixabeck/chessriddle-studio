import { isRedirect } from "@tanstack/react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PAGE_TABS_STORAGE_KEY } from "@/state/pageTabs";
import { databaseTabStore } from "@/state/store/database";
import { readDatabaseTabs, resetDatabaseTabs } from "@/tests/databaseTabs";

vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@/state/persistError", () => ({ reportPersistError: vi.fn() }));

import { Route } from "./databases/$databaseId";

beforeEach(() => {
    sessionStorage.clear();
    resetDatabaseTabs();
});
afterEach(() => {
    vi.restoreAllMocks();
    resetDatabaseTabs();
});

/** Runs the route's `beforeLoad` and returns the redirect it throws. */
function load(preload = false) {
    try {
        Route.options.beforeLoad!({ params: { databaseId: "db-1" }, preload } as never);
    } catch (thrown) {
        if (isRedirect(thrown)) return thrown.options;
        throw thrown;
    }
    return null;
}

test("a link to a database opens one new tab for it and shows that tab", () => {
    const target = load();
    const [tab] = readDatabaseTabs();
    expect(tab?.database).toEqual({ id: { id: "db-1" }, kind: "database" });
    expect(databaseTabStore(tab!.id)!.getState().openPending).toBe(true);
    expect(target).toMatchObject({
        to: "/database-tabs/$tabId",
        params: { tabId: tab!.id },
        replace: true,
    });
    load();
    expect(readDatabaseTabs()).toHaveLength(2);
});

test("a preload opens nothing", () => {
    expect(load(true)).toBeNull();
    expect(readDatabaseTabs()).toEqual([]);
});

test("a refused open shows the Library", () => {
    const native = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
        if (this === sessionStorage && key === PAGE_TABS_STORAGE_KEY)
            throw new DOMException("quota", "QuotaExceededError");
        return native.call(this, key, value);
    });
    expect(load()).toMatchObject({ to: "/library", replace: true });
    expect(readDatabaseTabs()).toEqual([]);
});
