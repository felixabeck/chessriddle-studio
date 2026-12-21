import { createStore } from "jotai";
import { beforeEach, expect, test } from "vitest";
import { activeTabAtom, tabsAtom } from "@/state/atoms";
import type { Tab } from "@/state/workspaceTypes";
import { takeBackTrainerOpen, trainerOfSurface } from "./openTrainer";

function tab(type: Tab["type"], name: string): Tab {
    return { value: crypto.randomUUID(), name, type, gameOrigin: { kind: "none" } } as Tab;
}

let store: ReturnType<typeof createStore>;
beforeEach(() => {
    localStorage.clear();
    store = createStore();
});

test("a Start that opened a tab takes it back and shows the tab that was active (#21)", () => {
    const game = tab("new", "Game");
    const other = tab("new", "Other");
    const opened = tab("endgames", "Endgames");
    expect(store.set(tabsAtom, [game, other, opened], opened.value)).toBe(true);

    takeBackTrainerOpen(store, { tabId: opened.value, reused: false }, game.value);

    expect(store.get(tabsAtom).map((entry) => entry.value)).toEqual([game.value, other.value]);
    expect(store.get(activeTabAtom)).toBe(game.value);
});

test("a Start that switched to an open trainer keeps that tab and shows the one before (#21)", () => {
    const game = tab("new", "Game");
    const endgames = tab("endgames", "Endgames");
    expect(store.set(tabsAtom, [game, endgames], endgames.value)).toBe(true);

    takeBackTrainerOpen(store, { tabId: endgames.value, reused: true }, game.value);

    expect(store.get(tabsAtom)).toHaveLength(2);
    expect(store.get(activeTabAtom)).toBe(game.value);
});

test("a tab that was active before and is gone since is not looked for (#21)", () => {
    const opened = tab("coordinates", "Coordinates");
    const left = tab("new", "Left");
    expect(store.set(tabsAtom, [left, opened], opened.value)).toBe(true);

    takeBackTrainerOpen(store, { tabId: opened.value, reused: false }, "gone");

    expect(store.get(tabsAtom).map((entry) => entry.value)).toEqual([left.value]);
    expect(store.get(activeTabAtom)).toBe(left.value);
});

test("repertoire practice has no trainer tab: it starts from the due positions (#21)", () => {
    expect(trainerOfSurface("practice")).toBeNull();
    expect(trainerOfSurface("chessriddle")).toBe("puzzles");
    expect(trainerOfSurface("offlinePuzzles")).toBe("offlinePuzzles");
});
