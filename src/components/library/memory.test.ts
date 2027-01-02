import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";

// An invalid stored value is logged, which needs the native side.
vi.mock("@/platform/native", async (original) => ({
    ...(await original<typeof import("@/platform/native")>()),
    warn: vi.fn(),
}));

beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
});

test.each([
    [null, "newest"],
    ['"file"', "file"],
    ['"by rating"', "newest"],
])("the order stored as %s is %s at the first read after a start", async (stored, order) => {
    if (stored) localStorage.setItem("library-game-order", stored);
    const { libraryGameOrderAtom } = await import("./memory");
    expect(createStore().get(libraryGameOrderAtom)).toBe(order);
});
