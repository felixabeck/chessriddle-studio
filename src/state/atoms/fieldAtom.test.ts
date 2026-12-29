import { atom, createStore } from "jotai";
import { expect, test } from "vitest";
import { fieldAtom } from "./fieldAtom";

test("a field is set by value or from its last value, and the other fields stay", () => {
    const settings = atom({ on: false, count: 1 });
    const count = fieldAtom(settings, "count");
    const store = createStore();
    store.set(count, 4);
    store.set(count, (last) => last + 1);
    expect(store.get(count)).toBe(5);
    expect(store.get(settings)).toEqual({ on: false, count: 5 });
});
