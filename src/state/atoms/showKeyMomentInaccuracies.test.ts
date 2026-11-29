import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/native")>()),
    warn: vi.fn().mockResolvedValue(undefined),
}));

const KEY = "key-moments-inaccuracies";

/** A fresh module and store, as after an app restart, read the way a mounted component reads it. */
async function readAfterRestart() {
    vi.resetModules();
    const { showKeyMomentInaccuraciesAtom } = await import("./preferences");
    const store = createStore();
    const unsubscribe = store.sub(showKeyMomentInaccuraciesAtom, () => {});
    const value = store.get(showKeyMomentInaccuraciesAtom);
    unsubscribe();
    return value;
}

beforeEach(() => {
    localStorage.removeItem(KEY);
});

test("the Key moments list shows inaccuracies by default", async () => {
    expect(await readAfterRestart()).toBe(true);
});

test("switching inaccuracies off is remembered after a restart, and on again too", async () => {
    vi.resetModules();
    const { showKeyMomentInaccuraciesAtom } = await import("./preferences");
    const store = createStore();
    store.set(showKeyMomentInaccuraciesAtom, false);
    expect(localStorage.getItem(KEY)).toBe("false");
    expect(await readAfterRestart()).toBe(false);
    store.set(showKeyMomentInaccuraciesAtom, true);
    expect(await readAfterRestart()).toBe(true);
});

test("an unreadable stored value falls back to on", async () => {
    localStorage.setItem(KEY, "not json");
    expect(await readAfterRestart()).toBe(true);
    localStorage.setItem(KEY, JSON.stringify("off"));
    expect(await readAfterRestart()).toBe(true);
});
