import { createStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const reportPreferenceStorageFailure = vi.hoisted(() => vi.fn());
vi.mock("./utils", () => ({ reportPreferenceStorageFailure }));
vi.mock("./persistError", () => ({ reportPersistError: vi.fn() }));

import { serializeStorageValue } from "./store/debouncedStorage";
import * as errors from "@/platform/errors";
import {
    commitPageTabsAtom,
    databaseTabsAtom,
    MAX_DATABASE_TABS,
    PAGE_TABS_STORAGE_KEY,
    pageTabsAtom,
    pageTabsValueAtom,
    readPageTabs,
    readPageTabsValue,
} from "./pageTabs";

beforeEach(() => {
    sessionStorage.clear();
    reportPreferenceStorageFailure.mockClear();
});

afterEach(() => {
    vi.restoreAllMocks();
});

test("a fresh store restores the page tabs a previous load saved", () => {
    const before = createStore();
    before.set(pageTabsAtom, (pages) => [...pages, "settings"]);
    before.set(pageTabsAtom, (pages) => [...pages, "accounts"]);

    const after = createStore();
    expect(after.get(pageTabsAtom)).toEqual(["settings", "accounts"]);

    after.set(pageTabsAtom, (pages) => pages.filter((page) => page !== "settings"));
    expect(createStore().get(pageTabsAtom)).toEqual(["accounts"]);
});

test("absent, corrupt and invalid values restore no page tabs while older and guide values restore", () => {
    expect(readPageTabs(sessionStorage)).toEqual([]);
    for (const stored of [
        "not json",
        '["accounts","accounts"]',
        '["guide","guide"]',
        '["boards"]',
        '{"accounts":true}',
        serializeStorageValue(["accounts", "engines", "settings", "accounts"]),
        serializeStorageValue(["accounts", "engines", "settings", "guide", "accounts"]),
    ]) {
        sessionStorage.setItem(PAGE_TABS_STORAGE_KEY, stored);
        expect(readPageTabs(sessionStorage)).toEqual([]);
    }
    sessionStorage.setItem(PAGE_TABS_STORAGE_KEY, serializeStorageValue(["engines"]));
    expect(readPageTabs(sessionStorage)).toEqual(["engines"]);
    sessionStorage.setItem(
        PAGE_TABS_STORAGE_KEY,
        serializeStorageValue(["accounts", "engines", "settings"]),
    );
    expect(readPageTabs(sessionStorage)).toEqual(["accounts", "engines", "settings"]);
    sessionStorage.setItem(PAGE_TABS_STORAGE_KEY, serializeStorageValue(["guide"]));
    expect(readPageTabs(sessionStorage)).toEqual(["guide"]);
    sessionStorage.setItem(
        PAGE_TABS_STORAGE_KEY,
        serializeStorageValue(["accounts", "engines", "settings", "guide"]),
    );
    expect(readPageTabs(sessionStorage)).toEqual(["accounts", "engines", "settings", "guide"]);
    expect(reportPreferenceStorageFailure).not.toHaveBeenCalled();
});

test("a refused read is reported and restores no page tabs", () => {
    const error = new DOMException("denied", "SecurityError");
    const storage = {
        getItem: () => {
            throw error;
        },
    };
    expect(readPageTabs(storage)).toEqual([]);
    expect(reportPreferenceStorageFailure).toHaveBeenCalledWith("read", error);
});

test("a refused write is reported and the tab stays open for this session", () => {
    const error = new DOMException("full", "QuotaExceededError");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw error;
    });
    const store = createStore();
    store.set(pageTabsAtom, (pages) => [...pages, "engines"]);
    expect(store.get(pageTabsAtom)).toEqual(["engines"]);
    expect(reportPreferenceStorageFailure).toHaveBeenCalledWith("save", error);
});

test("an unchanged list is not written again", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const store = createStore();
    store.set(pageTabsAtom, (pages) => pages);
    expect(setItem).not.toHaveBeenCalled();
});

const handle = (id: string) => ({ id: { id }, kind: "database" as const });
const uuid = (n: number) => `8b0c8f0e-5f3a-4f0e-9d3e-${String(n).padStart(12, "0")}`;

test("an older list of page ids reads as pages with no database tabs", () => {
    sessionStorage.setItem(PAGE_TABS_STORAGE_KEY, serializeStorageValue(["settings"]));
    expect(readPageTabsValue(sessionStorage)).toEqual({ pages: ["settings"], databases: [] });
});

test("unreadable, duplicate and surplus database tabs are dropped on their own and logged", () => {
    const warn = vi.spyOn(errors, "warnSafely").mockImplementation(() => {});
    const records = Array.from({ length: MAX_DATABASE_TABS + 2 }, (_, index) => ({
        id: uuid(index),
        database: handle(`db-${index}`),
        view: { activeTab: "players" },
    }));
    sessionStorage.setItem(
        PAGE_TABS_STORAGE_KEY,
        serializeStorageValue({
            pages: ["guide"],
            databases: [
                records[0],
                { id: "not-a-uuid", database: handle("bad") },
                { id: uuid(99), database: { id: "flat", kind: "database" } },
                records[0],
                ...records.slice(1),
            ],
        }),
    );
    const value = readPageTabsValue(sessionStorage);
    expect(value.pages).toEqual(["guide"]);
    expect(value.databases).toEqual(records.slice(0, MAX_DATABASE_TABS));
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Dropped 5"));
});

test("a page change keeps the database tabs and a database tab change keeps the pages", () => {
    const store = createStore();
    store.set(
        commitPageTabsAtom,
        (value) => ({ ...value, databases: [{ id: uuid(1), database: handle("a") }] }),
        "refuse",
    );
    store.set(pageTabsAtom, (pages) => [...pages, "settings"]);
    expect(store.get(databaseTabsAtom)).toEqual([{ id: uuid(1), database: handle("a") }]);
    store.set(
        commitPageTabsAtom,
        (value) => ({
            ...value,
            databases: value.databases.map((record) => ({
                ...record,
                view: { activeTab: "players" },
            })),
        }),
        "refuse",
    );
    expect(store.get(pageTabsAtom)).toEqual(["settings"]);
    // A reload reads back both parts.
    expect(createStore().get(pageTabsValueAtom)).toEqual({
        pages: ["settings"],
        databases: [{ id: uuid(1), database: handle("a"), view: { activeTab: "players" } }],
    });
});

test("every change of the value notifies its subscribers, so the workspace session mirrors view edits", () => {
    const store = createStore();
    const mirrored = vi.fn();
    store.sub(pageTabsValueAtom, mirrored);
    store.set(
        commitPageTabsAtom,
        (value) => ({ ...value, databases: [{ id: uuid(1), database: handle("a") }] }),
        "refuse",
    );
    store.set(
        commitPageTabsAtom,
        (value) => ({
            ...value,
            databases: value.databases.map((record) => ({
                ...record,
                view: { activeTab: "players" },
            })),
        }),
        "refuse",
    );
    expect(mirrored).toHaveBeenCalledTimes(2);
});

test("a refused write: refuse publishes nothing, failOpen publishes for the session and reports", () => {
    const store = createStore();
    const failure = new DOMException("quota", "QuotaExceededError");
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
        throw failure;
    });
    expect(
        store.set(
            commitPageTabsAtom,
            (value) => ({ ...value, databases: [{ id: uuid(1), database: handle("a") }] }),
            "refuse",
        ),
    ).toBe(false);
    expect(store.get(databaseTabsAtom)).toEqual([]);
    expect(reportPreferenceStorageFailure).not.toHaveBeenCalled();
    store.set(pageTabsAtom, (pages) => [...pages, "engines"]);
    expect(store.get(pageTabsAtom)).toEqual(["engines"]);
    expect(reportPreferenceStorageFailure).toHaveBeenCalledExactlyOnceWith("save", failure);
});
