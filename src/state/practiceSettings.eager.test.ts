import { createStore } from "jotai";
import { expect, test } from "vitest";

// Seed storage before the atoms are first evaluated, as a start of the application finds it.
localStorage.setItem("practice-new-per-session", "0");
localStorage.setItem("practice-train-minutes", "45");

const { initializeRendererState, practiceNewPerSessionAtom, practiceTrainMinutesAtom } =
    await import("./atoms");
initializeRendererState();

test("a run reads the stored practice settings without a mounted reader", () => {
    const store = createStore();
    expect(store.get(practiceNewPerSessionAtom)).toBe(0);
    expect(store.get(practiceTrainMinutesAtom)).toBe(45);
});
