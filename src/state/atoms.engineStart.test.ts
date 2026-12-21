import { createStore } from "jotai";
import { expect, test, vi } from "vitest";
vi.mock("@/platform/tauri", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/platform/tauri")>();
    return {
        ...actual,
        tauri: {
            ...actual.tauri,
            reconcileEngineAttachments: vi.fn().mockResolvedValue(undefined),
        },
    };
});
import {
    copyTabEngineSettingsAtom,
    disposeTabAtoms,
    enableAllByHandFamily,
    enableAllFamily,
    engineStartModeAtom,
    enginesAtom,
    lastUsedEnginesAtom,
    rememberTabEnginesAtom,
    startTabEnginesOnceAtom,
    tabEngineSettingsFamily,
    type EngineStartMode,
} from "./atoms";

// Two engines with the same name and the same file, told apart only by id, plus one not loaded.
function localEngine(id: string, loaded: boolean) {
    return {
        type: "local" as const,
        id,
        name: "Same name",
        version: "17",
        filename: "stockfish",
        handle: { id: { id: `${id}-handle` }, kind: "engine" as const },
        loaded,
    };
}

async function setup(mode: EngineStartMode, lastUsed: string[]) {
    const store = createStore();
    await store.set(enginesAtom, [
        localEngine("engine-a", true),
        localEngine("engine-b", true),
        localEngine("engine-c", false),
    ]);
    store.set(engineStartModeAtom, mode);
    store.set(lastUsedEnginesAtom, lastUsed);
    return store;
}

function running(store: ReturnType<typeof createStore>, tab: string) {
    return ["engine-a", "engine-b", "engine-c"].filter(
        (engineId) => store.get(tabEngineSettingsFamily({ tab, engineId })).enabled,
    );
}

test("a new board starts the remembered engines that are still loaded, by id, once", async () => {
    const store = await setup("lastUsed", ["engine-b", "engine-c"]);
    store.set(startTabEnginesOnceAtom, "remembered");
    expect(running(store, "remembered")).toEqual(["engine-b"]);

    // The player's pause holds: a second call (the board shown again) starts nothing.
    store.set(tabEngineSettingsFamily({ tab: "remembered", engineId: "engine-b" }), (s) => ({
        ...s,
        enabled: false,
    }));
    store.set(startTabEnginesOnceAtom, "remembered");
    expect(running(store, "remembered")).toEqual([]);

    // Closing the tab forgets that it started; the remembered engines are kept.
    disposeTabAtoms("remembered");
    store.set(startTabEnginesOnceAtom, "remembered");
    expect(running(store, "remembered")).toEqual(["engine-b"]);
    expect(store.get(lastUsedEnginesAtom)).toEqual(["engine-b", "engine-c"]);
});

test.each([
    { mode: "off" as const, expected: [] },
    { mode: "allLoaded" as const, expected: ["engine-a", "engine-b"] },
])("the $mode setting starts $expected", async ({ mode, expected }) => {
    const store = await setup(mode, ["engine-b"]);
    store.set(startTabEnginesOnceAtom, `mode-${mode}`);
    expect(running(store, `mode-${mode}`)).toEqual(expected);
});

test("a board shown before the engine list is read starts once the list arrives", async () => {
    const store = createStore();
    store.set(engineStartModeAtom, "lastUsed");
    store.set(lastUsedEnginesAtom, ["engine-b"]);
    // A fresh store has not read the engine list yet: nothing starts and the start stays due.
    expect(store.get(enginesAtom)).toBeUndefined();
    store.set(startTabEnginesOnceAtom, "early");
    await store.set(enginesAtom, [localEngine("engine-a", true), localEngine("engine-b", true)]);
    store.set(startTabEnginesOnceAtom, "early");
    expect(running(store, "early")).toEqual(["engine-b"]);
});

test("nothing remembered yet starts nothing", async () => {
    const store = await setup("lastUsed", []);
    store.set(startTabEnginesOnceAtom, "fresh");
    expect(running(store, "fresh")).toEqual([]);
});

test("hand choices are remembered, a pause keeps them, an automatic start does not count", async () => {
    const store = await setup("lastUsed", []);
    store.set(enableAllByHandFamily("hand"), true);
    expect(store.get(lastUsedEnginesAtom)).toEqual(["engine-a", "engine-b"]);

    store.set(tabEngineSettingsFamily({ tab: "hand", engineId: "engine-a" }), (s) => ({
        ...s,
        enabled: false,
    }));
    store.set(rememberTabEnginesAtom, "hand");
    expect(store.get(lastUsedEnginesAtom)).toEqual(["engine-b"]);

    store.set(enableAllByHandFamily("hand"), false);
    expect(store.get(lastUsedEnginesAtom)).toEqual(["engine-b"]);

    // Training's automatic start goes through enableAllFamily and leaves the memory alone.
    store.set(enableAllFamily("training"), true);
    expect(store.get(lastUsedEnginesAtom)).toEqual(["engine-b"]);
});

test("a choice made before the first start, or a running engine, is left as it is", async () => {
    const store = await setup("allLoaded", ["engine-a"]);
    store.set(enableAllByHandFamily("chose-first"), false);
    store.set(startTabEnginesOnceAtom, "chose-first");
    expect(running(store, "chose-first")).toEqual([]);

    store.set(tabEngineSettingsFamily({ tab: "already", engineId: "engine-b" }), (s) => ({
        ...s,
        enabled: true,
    }));
    store.set(startTabEnginesOnceAtom, "already");
    expect(running(store, "already")).toEqual(["engine-b"]);
});

test("a board replacing another keeps its engines and does not start them again", async () => {
    const store = await setup("allLoaded", []);
    store.set(startTabEnginesOnceAtom, "old");
    store.set(enableAllByHandFamily("old"), false);
    store.set(copyTabEngineSettingsAtom, { from: "old", to: "successor" });
    store.set(startTabEnginesOnceAtom, "successor");
    expect(running(store, "successor")).toEqual([]);

    // A replaced board that never had its start passes that on: the successor still starts.
    store.set(copyTabEngineSettingsAtom, { from: "never-shown", to: "successor-2" });
    store.set(startTabEnginesOnceAtom, "successor-2");
    expect(running(store, "successor-2")).toEqual(["engine-a", "engine-b"]);
});
