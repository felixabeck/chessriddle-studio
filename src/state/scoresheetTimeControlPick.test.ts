import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/native")>()),
    warn: vi.fn().mockResolvedValue(undefined),
}));

const KEY = "scoresheet-time-control-pick";

/**
 * A fresh module and store, as after an app restart, read through a subscription the way the
 * Import photo pane reads it before any Photo panel has mounted.
 */
async function readAfterRestart() {
    vi.resetModules();
    const { scoresheetTimeControlPickAtom } = await import("./scoresheetPhotos");
    const store = createStore();
    const unsubscribe = store.sub(scoresheetTimeControlPickAtom, () => {});
    const value = store.get(scoresheetTimeControlPickAtom);
    unsubscribe();
    return value;
}

beforeEach(() => {
    localStorage.removeItem(KEY);
});

test("no time control is remembered by default", async () => {
    expect(await readAfterRestart()).toBe("");
});

test("a stored pick is read back after a restart", async () => {
    localStorage.setItem(KEY, JSON.stringify("40/5400+30:1800+30"));
    expect(await readAfterRestart()).toBe("40/5400+30:1800+30");
});

test("a pick written by one store is what the next start reads", async () => {
    vi.resetModules();
    const { scoresheetTimeControlPickAtom } = await import("./scoresheetPhotos");
    createStore().set(scoresheetTimeControlPickAtom, "3600+30");
    expect(await readAfterRestart()).toBe("3600+30");
});

test("a stored value Studio cannot use reads as no pick", async () => {
    for (const stored of [
        "not json",
        JSON.stringify("90 min"),
        JSON.stringify(5400),
        JSON.stringify("1".repeat(121)),
    ]) {
        localStorage.setItem(KEY, stored);
        expect(await readAfterRestart()).toBe("");
    }
});
