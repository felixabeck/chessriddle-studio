import { act } from "react";
import { createRoot } from "react-dom/client";
import { useCommandShortcut } from "@/hooks/useCommandShortcut";
import { useHotkeys } from "@/hooks/useHotkeys";
import { expect, test, vi } from "vitest";
vi.mock("@/platform/native", () => ({ platform: () => "macos" }));
vi.mock("@/components/files/notifyError", () => ({ notifyListenerError: vi.fn() }));
import { recordedHotkey } from "@/utils/hotkeys";
import type { TFunction } from "i18next";
import { createStore } from "jotai";
import {
  createKeybindStorage,
  firedByNativeMenu,
  hasCommandModifier,
  fullscreenShortcut,
  KEYBIND_ACTION_IDS,
  keyMapAtom,
  MACOS_MENU_KEYS,
  nativeMenuAccelerator,
} from "./keybinds";
import { shortcutConflicts, shortcutHolders } from "./shortcutConflicts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Listener({ keys, onFire }: { keys: string; onFire: () => void }) {
  useHotkeys(keys, onFire);
  return null;
}

test("macOS Command defaults are stored as meta and fire on a Command press", () => {
  localStorage.removeItem("keybinds");
  const map = createStore().get(keyMapAtom);
  expect(map.UNDO.keys).toBe("meta+z");
  expect(map.PROMOTE_VARIATION.keys).toBe("meta+arrowup");
  expect(map.DELETE_VARIATION.keys).toBe("meta+delete");

  const onFire = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(<Listener keys={map.PROMOTE_VARIATION.keys} onFire={onFire} />));
  for (const type of ["keydown", "keyup"] as const)
    act(() => {
      document.dispatchEvent(
        new KeyboardEvent(type, {
          key: "ArrowUp",
          code: "ArrowUp",
          metaKey: type === "keydown",
          bubbles: true,
        }),
      );
    });
  act(() => root.unmount());
  host.remove();

  expect(onFire).toHaveBeenCalledOnce();
});

test("stored macOS cmd bindings are repaired to meta and written back", () => {
  sessionStorage.clear();
  const defaults = { UNDO: { name: "Undo", keys: "meta+z" } };
  const storage = createKeybindStorage(defaults, sessionStorage);
  sessionStorage.setItem(
    "keybinds",
    JSON.stringify({ UNDO: { name: "Undo", keys: "cmd+shift+u" } }),
  );

  expect(storage.getItem("keybinds", defaults).UNDO.keys).toBe("meta+shift+u");
  expect(JSON.parse(sessionStorage.getItem("keybinds")!).UNDO.keys).toBe("meta+shift+u");
});

test("native menu accelerators name the Command key cmd", () => {
  expect(nativeMenuAccelerator("meta+t")).toBe("cmd+t");
  expect(nativeMenuAccelerator("ctrl+shift+arrowup")).toBe("ctrl+shift+up");
  // Fixed entries, Settings with its comma among them.
  for (const keys of Object.values(MACOS_MENU_KEYS)) expect(nativeMenuAccelerator(keys)).toBe(keys);
  expect(nativeMenuAccelerator(fullscreenShortcut(true))).toBe("ctrl+cmd+f");
});

function NewTabListener({ keys, onFire }: { keys: string; onFire: () => void }) {
  useCommandShortcut(keys, onFire, !firedByNativeMenu("NEW_TAB", keys));
  return null;
}

test.each([
  [{ key: "t", code: "KeyT", metaKey: true }, "cmd+t"],
  [{ key: "1", code: "Numpad1", metaKey: true }, "cmd+1"],
  [{ key: "F5", code: "F5" }, "f5"],
  [{ key: "F24", code: "F24" }, "f24"],
  [{ key: "PageUp", code: "PageUp", altKey: true }, "alt+pageup"],
  [{ key: "+", code: "NumpadAdd", metaKey: true }, undefined],
  [{ key: "ö", code: "Semicolon", metaKey: true }, undefined],
  [{ key: "<", code: "IntlBackslash", metaKey: true }, undefined],
  [{ key: "Enter", code: "Enter", metaKey: true }, undefined],
  [{ key: "Tab", code: "Tab", ctrlKey: true }, undefined],
  [{ key: "Meta", code: "MetaLeft", metaKey: true }, undefined],
])("a recorded press %o for New tab has one listener, the menu with %s", (press, accelerator) => {
  const event = () => new KeyboardEvent("keydown", { ...press, bubbles: true });
  const keys = recordedHotkey(event())!;
  expect(nativeMenuAccelerator(keys)).toBe(accelerator);

  const onFire = vi.fn();
  const root = createRoot(document.createElement("div"));
  act(() => root.render(<NewTabListener keys={keys} onFire={onFire} />));
  act(() => void document.dispatchEvent(event()));
  act(() => root.unmount());
  expect(onFire).toHaveBeenCalledTimes(accelerator === undefined ? 1 : 0);
});

test("the menu gets no binding of several keys from an earlier build", () => {
  expect(nativeMenuAccelerator("meta+a+b")).toBeUndefined();
  expect(firedByNativeMenu("NEW_TAB", "meta+a+b")).toBe(false);
});

test("only the shortcuts the native macOS menu carries are left to it", () => {
  expect(
    [
      "NEW_TAB",
      "NEW_ANALYSIS",
      "PHOTO_GAME",
      "OPEN_FILE",
      "SAVE_FILE",
      "PRINT_GAME",
      "TOGGLE_FOCUS_MODE",
    ].every((id) => firedByNativeMenu(id as never, "meta+t")),
  ).toBe(true);
  expect(firedByNativeMenu("UNDO", "meta+t")).toBe(false);
  expect(firedByNativeMenu("PROMOTE_VARIATION", "meta+t")).toBe(false);
  expect(firedByNativeMenu("APPLY_LAYOUT_1", "meta+t")).toBe(false);
  expect(firedByNativeMenu("APPLY_LAYOUT_2", "meta+t")).toBe(false);
  expect(firedByNativeMenu("APPLY_LAYOUT_3", "meta+t")).toBe(false);
});

test("Print game defaults to Cmd+P on macOS", () => {
  localStorage.removeItem("keybinds");
  expect(createStore().get(keyMapAtom).PRINT_GAME.keys).toBe("meta+p");
});

test("Game from photo defaults to Cmd+Shift+P on macOS", () => {
  localStorage.removeItem("keybinds");
  expect(createStore().get(keyMapAtom).PHOTO_GAME.keys).toBe("meta+shift+p");
});

test("Apply layout 1/2/3 defaults use meta+alt on macOS", () => {
  localStorage.removeItem("keybinds");
  const map = createStore().get(keyMapAtom);
  expect(map.APPLY_LAYOUT_1.keys).toBe("meta+alt+1");
  expect(map.APPLY_LAYOUT_2.keys).toBe("meta+alt+2");
  expect(map.APPLY_LAYOUT_3.keys).toBe("meta+alt+3");
});

test("on macOS Command and Control are different shortcuts, whatever Command is called", () => {
  const map = {
    COMMAND: { name: "Command", keys: "meta+z" },
    CONTROL: { name: "Control", keys: "ctrl+z" },
    OTHER: { name: "Other", keys: "f9" },
  };
  expect(shortcutConflicts(map, "OTHER", "cmd+z")).toEqual(["COMMAND"]);
  expect(shortcutConflicts(map, "OTHER", "mod+z")).toEqual(["COMMAND"]);
  expect(shortcutConflicts(map, "OTHER", "control+z")).toEqual(["CONTROL"]);
});

test("Option alone types a character on macOS, so it is no command while typing", () => {
  expect(hasCommandModifier("alt+h")).toBe(false);
  expect(hasCommandModifier("option+shift+h")).toBe(false);
  expect(hasCommandModifier("alt+meta+h")).toBe(true);
  expect(hasCommandModifier("ctrl+tab")).toBe(true);
});

test.each([
  [{ key: ",", code: "Comma", metaKey: true }, "SideBar.Settings"],
  [{ key: "h", code: "KeyH", metaKey: true }, "Menu.Application.Hide"],
  [{ key: "q", code: "KeyQ", metaKey: true }, "Menu.Application.Quit"],
  [{ key: "f", code: "KeyF", metaKey: true, ctrlKey: true }, "Menu.View.Fullscreen"],
  [{ key: "¡", code: "Digit1", altKey: true }, "Settings.Keybinds.GoToTab"],
])("a recorded press of a fixed macOS shortcut %o is held by %s", (press, label) => {
  const keys = recordedHotkey(new KeyboardEvent("keydown", press))!;
  const t = ((key: string) => key) as unknown as TFunction;
  localStorage.removeItem("keybinds");
  const map = createStore().get(keyMapAtom);
  expect(shortcutHolders(t, map, "NEXT_MOVE", keys)).toEqual([label]);
  expect(shortcutHolders(t, map, "NEXT_MOVE", "f11")).toEqual([]);
  for (const action of KEYBIND_ACTION_IDS)
    expect(shortcutHolders(t, map, action, map[action].keys)).toEqual([]);
});
