import { createStore } from "jotai";
import { expect, test } from "vitest";
import { autoSaveAtom } from "./preferences";

test("autosave reads a stored off before first use, so a restored unsaved tab is not written on the default", () => {
    localStorage.setItem("auto-save", JSON.stringify(false));
    expect(createStore().get(autoSaveAtom)).toBe(false);
});
