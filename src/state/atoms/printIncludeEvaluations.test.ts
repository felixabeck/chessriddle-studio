import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("@/platform/native", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/native")>()),
    warn: vi.fn().mockResolvedValue(undefined),
}));

const KEY = "print-include-evaluations";

/** A fresh module and store, as after an app restart, read the way a mounted component reads it. */
async function readAfterRestart() {
    vi.resetModules();
    const { printIncludeEvaluationsAtom } = await import("./preferences");
    const store = createStore();
    const unsubscribe = store.sub(printIncludeEvaluationsAtom, () => {});
    const value = store.get(printIncludeEvaluationsAtom);
    unsubscribe();
    return value;
}

beforeEach(() => {
    localStorage.removeItem(KEY);
});

test("printed evaluations are off by default", async () => {
    expect(await readAfterRestart()).toBe(false);
});

test("ticking evaluations is remembered after a restart", async () => {
    vi.resetModules();
    const { printIncludeEvaluationsAtom } = await import("./preferences");
    createStore().set(printIncludeEvaluationsAtom, true);
    expect(localStorage.getItem(KEY)).toBe("true");
    expect(await readAfterRestart()).toBe(true);
});

test("an unreadable stored value falls back to off", async () => {
    localStorage.setItem(KEY, "not json");
    expect(await readAfterRestart()).toBe(false);
});
