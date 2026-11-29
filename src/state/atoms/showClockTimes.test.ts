import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/native")>()),
    warn: vi.fn().mockResolvedValue(undefined),
}));

const KEY = "notation-clock-times";

/** A fresh module and store, as after an app restart, read the way a mounted component reads it. */
async function readAfterRestart() {
    vi.resetModules();
    const { showClockTimesAtom } = await import("./preferences");
    const store = createStore();
    const unsubscribe = store.sub(showClockTimesAtom, () => {});
    const value = store.get(showClockTimesAtom);
    unsubscribe();
    return value;
}

beforeEach(() => {
    localStorage.removeItem(KEY);
});

test("clock times in the notation are on by default", async () => {
    expect(await readAfterRestart()).toBe(true);
});

test("switching clock times off is stored and read back after a restart", async () => {
    vi.resetModules();
    const { showClockTimesAtom } = await import("./preferences");
    createStore().set(showClockTimesAtom, false);
    expect(localStorage.getItem(KEY)).toBe("false");
    expect(await readAfterRestart()).toBe(false);
});

test("an unreadable stored value falls back to on", async () => {
    localStorage.setItem(KEY, "not json");
    expect(await readAfterRestart()).toBe(true);
    localStorage.setItem(KEY, JSON.stringify("yes"));
    expect(await readAfterRestart()).toBe(true);
});
