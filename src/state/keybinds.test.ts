import { expect, test, vi } from "vitest";
vi.mock("@/platform/native", () => ({ platform: () => "linux" }));
vi.mock("@/components/files/notifyError", () => ({ notifyListenerError: vi.fn() }));
import { notifyListenerError } from "@/components/files/notifyError";
import { createKeybindStorage } from "./keybinds";
import { createStore } from "jotai";
import {
    firedByNativeMenu,
    hasCommandModifier,
    keybindLabel,
    KEYBIND_ACTION_IDS,
    keyMapAtom,
    platformShortcut,
} from "./keybinds";
import { shortcutConflicts, shortcutHolders, swapShortcuts } from "./shortcutConflicts";
import type { TFunction } from "i18next";

const defaults = {
    OPEN: { name: "Open", keys: "ctrl+o" },
    CLOSE: { name: "Close", keys: "ctrl+w" },
};

test("shipped GO_TO_END and GO_TO_START defaults use arrow tokens", () => {
    localStorage.removeItem("keybinds");
    const map = createStore().get(keyMapAtom);
    expect(map.GO_TO_END.keys).toBe("shift+arrowdown");
    expect(map.GO_TO_START.keys).toBe("shift+arrowup");
});

test("shipped UNDO and REDO defaults are the platform modifier with z and shift+z", () => {
    localStorage.removeItem("keybinds");
    const map = createStore().get(keyMapAtom);
    expect(map.UNDO.keys).toBe("ctrl+z");
    expect(map.REDO.keys).toBe("ctrl+shift+z");
});

test("refused storage read reports the error and returns defaults without writing", () => {
    const refused = new DOMException("Storage unavailable", "SecurityError");
    const backing = {
        getItem: vi.fn(() => {
            throw refused;
        }),
        setItem: vi.fn(),
        removeItem: vi.fn(),
    };
    const storage = createKeybindStorage(defaults, backing);

    expect(storage.getItem("keybinds", defaults)).toBe(defaults);
    expect(backing.getItem).toHaveBeenCalledWith("keybinds");
    expect(backing.setItem).not.toHaveBeenCalled();
    expect(backing.removeItem).not.toHaveBeenCalled();
    expect(notifyListenerError).toHaveBeenCalledWith(refused);
});

test("keybind storage repairs malformed and stale records without throwing", () => {
    sessionStorage.clear();
    const storage = createKeybindStorage(defaults, sessionStorage);
    sessionStorage.setItem("keybinds", JSON.stringify({ OPEN: { name: "Wrong", keys: "" } }));

    expect(storage.getItem("keybinds", defaults)).toEqual(defaults);
    expect(JSON.parse(sessionStorage.getItem("keybinds")!)).toEqual(defaults);
});

test("older keymaps gain editor navigation defaults and preserve custom bindings", () => {
    const current = createStore().get(keyMapAtom);
    const { ANNOTATION_NEXT_MOVE: next, ANNOTATION_PREVIOUS_MOVE: previous, ...older } = current;
    older.NEXT_MOVE = { ...older.NEXT_MOVE, keys: "ctrl+n" };
    sessionStorage.setItem("keybinds", JSON.stringify(older));
    const repaired = createKeybindStorage(current, sessionStorage).getItem("keybinds", current);
    expect(repaired).toEqual({
        ...older,
        ANNOTATION_NEXT_MOVE: next,
        ANNOTATION_PREVIOUS_MOVE: previous,
    });
    expect(next).toEqual({ name: "Annotation editor: next move", keys: "tab" });
    expect(previous).toEqual({ name: "Annotation editor: previous move", keys: "shift+tab" });
});

test.each([
    ["x", false, "shift+c"],
    ["ctrl+p", false, "ctrl+p"],
    ["x", true, "x"],
] as const)("previous branch %s, migrated=%s hydrates as %s", (binding, migrated, expected) => {
    const current = createStore().get(keyMapAtom);
    const persisted: typeof current = {
        ...current,
        PREVIOUS_BRANCH: { name: "Previous branch", keys: binding },
    };
    if (!migrated) delete persisted.TOGGLE_THREAT_MODE;
    sessionStorage.setItem("keybinds", JSON.stringify(persisted));
    const storage = createKeybindStorage(current, sessionStorage);
    const repaired = storage.getItem("keybinds", current);
    expect(repaired.PREVIOUS_BRANCH.keys).toBe(expected);
    expect(repaired.PLAY_BEST_ENGINE_MOVE.keys).toBe("space");
    expect(repaired.TOGGLE_THREAT_MODE.keys).toBe("x");
    expect(storage.getItem("keybinds", current)).toEqual(repaired);
    expect(JSON.parse(sessionStorage.getItem("keybinds")!)).toEqual(repaired);
});

test.each(["repair", "migration", "invalid"])(
    "refused %s write preserves stored bytes and in-memory bindings",
    (kind) => {
        const current = createStore().get(keyMapAtom);
        const persisted: typeof current = {
            ...current,
            NEXT_MOVE: { name: "Next move", keys: "ctrl+n" },
        };
        if (kind === "repair") delete persisted.PLAY_BEST_ENGINE_MOVE;
        if (kind === "migration") {
            delete persisted.TOGGLE_THREAT_MODE;
            persisted.PREVIOUS_BRANCH = { name: "Previous branch", keys: "x" };
        }
        const bytes = kind === "invalid" ? "broken JSON" : JSON.stringify(persisted);
        const refused = new DOMException("Storage full", "QuotaExceededError");
        const backing = {
            getItem: () => bytes,
            setItem: vi.fn(() => {
                throw refused;
            }),
            removeItem: vi.fn(),
        };
        const storage = createKeybindStorage(current, backing);
        const repaired = storage.getItem("keybinds", current);
        expect(repaired.NEXT_MOVE.keys).toBe(
            kind === "invalid" ? current.NEXT_MOVE.keys : "ctrl+n",
        );
        expect(repaired.PREVIOUS_BRANCH.keys).toBe("shift+c");
        expect(backing.getItem()).toBe(bytes);
        expect(backing.setItem).toHaveBeenCalledOnce();
        expect(notifyListenerError).toHaveBeenCalledWith(refused);
    },
);

const translate = ((key: string) => `translated:${key}`) as unknown as TFunction;

test("an action is labelled through its translation key", () => {
    expect(keybindLabel(translate, "NEW_TAB")).toBe("translated:Settings.Keybinds.Actions.NEW_TAB");
});

test.each([
    ["ctrl+1", "Settings.Keybinds.GoToTab"],
    ["ctrl+numpad9", "Settings.Keybinds.GoToTab"],
    ["alt+9", "Settings.Keybinds.GoToTab"],
    ["f11", "Menu.View.Fullscreen"],
])("the fixed shortcut %s is held by %s and cannot be swapped away", (keys, label) => {
    const map = createStore().get(keyMapAtom);
    expect(shortcutHolders(translate, map, "NEXT_MOVE", keys)).toEqual([`translated:${label}`]);

    const clashing = { ...map, PREVIOUS_MOVE: { ...map.PREVIOUS_MOVE, keys } };
    expect(shortcutHolders(translate, clashing, "NEXT_MOVE", keys)).toEqual([
        `translated:${label}`,
        "translated:Settings.Keybinds.Actions.PREVIOUS_MOVE",
    ]);
    expect(swapShortcuts(clashing, "NEXT_MOVE", { keys })).toBeNull();
    // Nor does a swap hand a fixed shortcut on to the other action.
    expect(swapShortcuts(clashing, "PREVIOUS_MOVE", map.NEXT_MOVE)).toBeNull();
});

test("no shipped default is a fixed shortcut, and macOS menu keys are free elsewhere", () => {
    const map = createStore().get(keyMapAtom);
    for (const action of KEYBIND_ACTION_IDS)
        expect(shortcutHolders(translate, map, action, map[action].keys)).toEqual([]);
    for (const keys of ["ctrl+comma", "ctrl+h", "ctrl+q", "ctrl+0", "1"])
        expect({
            keys,
            held: shortcutHolders(translate, map, "ANNOTATION_BRILLIANT", keys),
        }).toEqual({
            keys,
            held: [],
        });
});

test("a keymap saved before the open-variation shortcut gains its default and keeps overrides", () => {
    const current = createStore().get(keyMapAtom);
    expect(current.NEXT_OPEN_VARIATION).toEqual({ name: "Next open variation", keys: "u" });
    const { NEXT_OPEN_VARIATION: added, ...older } = current;
    sessionStorage.setItem("keybinds", JSON.stringify(older));
    const storage = createKeybindStorage(current, sessionStorage);
    expect(storage.getItem("keybinds", current).NEXT_OPEN_VARIATION).toEqual(added);

    sessionStorage.setItem(
        "keybinds",
        JSON.stringify({ ...current, NEXT_OPEN_VARIATION: { ...added, keys: "ctrl+u" } }),
    );
    expect(storage.getItem("keybinds", current).NEXT_OPEN_VARIATION.keys).toBe("ctrl+u");
});

test("no other default shares the open-variation shortcut's key", () => {
    const current = createStore().get(keyMapAtom);
    const sharing = Object.entries(current)
        .filter(([, binding]) => binding.keys === current.NEXT_OPEN_VARIATION.keys)
        .map(([id]) => id);
    expect(sharing).toEqual(["NEXT_OPEN_VARIATION"]);
});

test("off macOS no shortcut is left to a native menu", () => {
    expect(firedByNativeMenu("NEW_TAB", "ctrl+t")).toBe(false);
    expect(firedByNativeMenu("SAVE_FILE", "ctrl+s")).toBe(false);
});

test("older keymaps gain edit-position, snapshot, and save-to-database defaults and preserve custom overrides", () => {
    const current = createStore().get(keyMapAtom);
    expect(current.EDIT_POSITION).toEqual({ name: "Edit position", keys: "e" });
    expect(current.TAKE_SNAPSHOT).toEqual({ name: "Take snapshot", keys: "ctrl+shift+s" });
    expect(current.SAVE_TO_DATABASE).toEqual({
        name: "Save a copy",
        keys: "ctrl+shift+d",
    });

    const { EDIT_POSITION, TAKE_SNAPSHOT, SAVE_TO_DATABASE, ...older } = current;
    sessionStorage.setItem("keybinds", JSON.stringify(older));
    const storage = createKeybindStorage(current, sessionStorage);
    const hydrated = storage.getItem("keybinds", current);
    expect(hydrated.EDIT_POSITION).toEqual(EDIT_POSITION);
    expect(hydrated.TAKE_SNAPSHOT).toEqual(TAKE_SNAPSHOT);
    expect(hydrated.SAVE_TO_DATABASE).toEqual(SAVE_TO_DATABASE);

    sessionStorage.setItem(
        "keybinds",
        JSON.stringify({ ...current, EDIT_POSITION: { ...EDIT_POSITION, keys: "ctrl+e" } }),
    );
    expect(storage.getItem("keybinds", current).EDIT_POSITION.keys).toBe("ctrl+e");
});

test("edit-position, snapshot, and save-to-database defaults collide with no existing default", () => {
    const current = createStore().get(keyMapAtom);
    for (const id of ["EDIT_POSITION", "TAKE_SNAPSHOT", "SAVE_TO_DATABASE"] as const) {
        const sharing = Object.entries(current)
            .filter(([, binding]) => binding.keys === current[id].keys)
            .map(([actionId]) => actionId);
        expect(sharing).toEqual([id]);
    }
});

test("only a binding with Ctrl, Cmd or Alt counts as a command that may act while typing", () => {
    for (const keys of ["ctrl+shift+f", "meta+shift+f", "Ctrl+K", "alt+h", "mod+s", "cmd+q"]) {
        expect({ keys, command: hasCommandModifier(keys) }).toEqual({ keys, command: true });
    }
    for (const keys of ["h", "shift+h", "f11", "shift+arrowup", "space"]) {
        expect({ keys, command: hasCommandModifier(keys) }).toEqual({ keys, command: false });
    }
});

test("Apply layout 1/2/3 defaults are ctrl+alt+1..3, collision-free, and hydrated into older keymaps", () => {
    const current = createStore().get(keyMapAtom);
    expect(current.APPLY_LAYOUT_1).toEqual({ name: "Apply layout 1", keys: "ctrl+alt+1" });
    expect(current.APPLY_LAYOUT_2).toEqual({ name: "Apply layout 2", keys: "ctrl+alt+2" });
    expect(current.APPLY_LAYOUT_3).toEqual({ name: "Apply layout 3", keys: "ctrl+alt+3" });

    for (const id of ["APPLY_LAYOUT_1", "APPLY_LAYOUT_2", "APPLY_LAYOUT_3"] as const) {
        const sharing = Object.entries(current)
            .filter(([, binding]) => binding.keys === current[id].keys)
            .map(([actionId]) => actionId);
        expect(sharing).toEqual([id]);
    }

    const { APPLY_LAYOUT_1, APPLY_LAYOUT_2, APPLY_LAYOUT_3, ...older } = current;
    sessionStorage.setItem("keybinds", JSON.stringify(older));
    const storage = createKeybindStorage(current, sessionStorage);
    const hydrated = storage.getItem("keybinds", current);
    expect(hydrated.APPLY_LAYOUT_1).toEqual(APPLY_LAYOUT_1);
    expect(hydrated.APPLY_LAYOUT_2).toEqual(APPLY_LAYOUT_2);
    expect(hydrated.APPLY_LAYOUT_3).toEqual(APPLY_LAYOUT_3);
});

test("EDIT_GAME_DATA default is f2, collision-free, and hydrated into older keymaps", () => {
    const current = createStore().get(keyMapAtom);
    expect(current.EDIT_GAME_DATA).toEqual({ name: "Edit game data", keys: "f2" });

    const sharing = Object.entries(current)
        .filter(([, binding]) => binding.keys === current.EDIT_GAME_DATA.keys)
        .map(([actionId]) => actionId);
    expect(sharing).toEqual(["EDIT_GAME_DATA"]);

    const { EDIT_GAME_DATA, ...older } = current;
    sessionStorage.setItem("keybinds", JSON.stringify(older));
    const storage = createKeybindStorage(current, sessionStorage);
    expect(storage.getItem("keybinds", current).EDIT_GAME_DATA).toEqual(EDIT_GAME_DATA);
});

test("no two shipped defaults share a shortcut", () => {
    localStorage.removeItem("keybinds");
    const map = createStore().get(keyMapAtom);
    const clashing = Object.entries(map).filter(
        ([action, { keys }]) => shortcutConflicts(map, action, keys).length > 0,
    );
    expect(clashing).toEqual([]);
});

test.each([
    ["shift+ctrl+z", "ctrl+shift+z"],
    ["left", "arrowleft"],
    ["CTRL+Z", "control+z"],
    ["meta+z", "ctrl+z"],
    ["mod+z", "ctrl+z"],
    ["1", "digit1"],
    ["1", "numpad1"],
    ["k", "keyk"],
])("%s and %s are the same shortcut", (recorded, stored) => {
    const map = { A: { name: "A", keys: "f9" }, B: { name: "B", keys: stored } };
    expect(shortcutConflicts(map, "A", recorded)).toEqual(["B"]);
    expect(shortcutConflicts(map, "B", recorded)).toEqual([]);
});

test.each([
    ["z", "ctrl+z"],
    ["shift+z", "ctrl+shift+z"],
    ["", "z"],
])("%j and %j are different shortcuts", (recorded, stored) => {
    const map = { A: { name: "A", keys: "f9" }, B: { name: "B", keys: stored } };
    expect(shortcutConflicts(map, "A", recorded)).toEqual([]);
});

test("a swap exchanges the two shortcuts and leaves the keymap it was given alone", () => {
    const map = {
        A: { name: "A", keys: "a" },
        B: { name: "B", keys: "b" },
        C: { name: "C", keys: "c" },
    };
    expect(swapShortcuts(map, "A", { keys: "b" })).toEqual({
        A: { name: "A", keys: "b" },
        B: { name: "B", keys: "a" },
        C: { name: "C", keys: "c" },
    });
    expect(map.A.keys).toBe("a");
});

test.each([
    ["the keys are free", { A: "a", B: "b", C: "c" }, "x"],
    ["two actions already hold the keys", { A: "a", B: "b", C: "b" }, "b"],
    ["the previous keys are the clashing ones", { A: "b", B: "b", C: "c" }, "b"],
    ["a third action holds the previous keys", { A: "a", B: "b", C: "a" }, "b"],
])("no swap when %s", (_, keys, recorded) => {
    const map = Object.fromEntries(
        Object.entries(keys).map(([action, value]) => [action, { name: action, keys: value }]),
    );
    expect(swapShortcuts(map, "A", { keys: recorded })).toBeNull();
});

test("a swap moves each label with its keys and leaves none behind", () => {
    const map = {
        A: { name: "A", keys: "ctrl+slash", label: "-" },
        B: { name: "B", keys: "semicolon", label: "ö" },
        C: { name: "C", keys: "c" },
    };
    expect(swapShortcuts(map, "A", { keys: "semicolon", label: ";" })).toEqual({
        A: { name: "A", keys: "semicolon", label: ";" },
        B: { name: "B", keys: "ctrl+slash", label: "-" },
        C: { name: "C", keys: "c" },
    });
    const withPlainKey = swapShortcuts(map, "A", { keys: "c" })!;
    expect(withPlainKey.A).toEqual({ name: "A", keys: "c" });
    expect(withPlainKey.C).toEqual({ name: "C", keys: "ctrl+slash", label: "-" });
});

test("a stored label is loaded, and a broken one costs only itself", () => {
    const defaults = { A: { name: "A", keys: "a" }, B: { name: "B", keys: "b" } };
    const storage = createKeybindStorage(defaults, sessionStorage);
    sessionStorage.setItem(
        "keybinds",
        JSON.stringify({
            A: { name: "A", keys: "ctrl+slash", label: "-" },
            B: { name: "B", keys: "x", label: 5 },
        }),
    );
    expect(storage.getItem("keybinds", defaults)).toEqual({
        A: { name: "A", keys: "ctrl+slash", label: "-" },
        B: { name: "B", keys: "x" },
    });
});

test("Ctrl and Super recorded together are kept as one ctrl", () => {
    expect(platformShortcut("ctrl+meta+j")).toBe("ctrl+j");
    expect(platformShortcut("shift+meta+j")).toBe("shift+ctrl+j");
});

test("a clash saved by an earlier build is loaded unchanged and reported for both actions", () => {
    const saved = {
        OPEN: { name: "Open", keys: "ctrl+o" },
        CLOSE: { name: "Close", keys: "ctrl+o" },
    };
    const bytes = JSON.stringify(saved);
    sessionStorage.setItem("keybinds", bytes);
    const loaded = createKeybindStorage(defaults, sessionStorage).getItem("keybinds", defaults);
    expect(loaded).toEqual(saved);
    expect(sessionStorage.getItem("keybinds")).toBe(bytes);
    expect(shortcutConflicts(loaded, "OPEN", "ctrl+o")).toEqual(["CLOSE"]);
    expect(shortcutConflicts(loaded, "CLOSE", "ctrl+o")).toEqual(["OPEN"]);
});
