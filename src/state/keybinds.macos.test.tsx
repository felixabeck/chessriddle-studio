import { act } from "react";
import { createRoot } from "react-dom/client";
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
  KEYBIND_ACTION_IDS,
  keyMapAtom,
  nativeMenuAccelerator,
  shortcutConflicts,
  shortcutHolders,
} from "./keybinds";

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
  expect(nativeMenuAccelerator("cmd+,")).toBe("cmd+,");
  expect(nativeMenuAccelerator("ctrl+shift+tab")).toBe("ctrl+shift+tab");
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
    ].every((id) => firedByNativeMenu(id as never)),
  ).toBe(true);
  expect(firedByNativeMenu("UNDO")).toBe(false);
  expect(firedByNativeMenu("PROMOTE_VARIATION")).toBe(false);
  expect(firedByNativeMenu("APPLY_LAYOUT_1")).toBe(false);
  expect(firedByNativeMenu("APPLY_LAYOUT_2")).toBe(false);
  expect(firedByNativeMenu("APPLY_LAYOUT_3")).toBe(false);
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
