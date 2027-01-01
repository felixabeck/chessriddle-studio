import { expect, test, vi } from "vitest";
import { platform } from "@/platform/native";
import { formatKeymap, keycaps } from "./formatKeymap";

vi.mock("@/platform/native", () => ({ platform: vi.fn() }));

test.each([
    ["macos", "meta+ctrl+shift+alt+tab", "⌘+⌃+⇧+⌥+Tab"],
    ["macos", "cmd+a", "⌘+a"],
    ["macos", "tab", "Tab"],
    ["macos", "shift+tab", "⇧+Tab"],
    ["linux", "meta+ctrl+shift+alt+tab", "Ctrl+Ctrl+Shift+Alt+Tab"],
    ["linux", "cmd+a", "Cmd+a"],
    ["linux", "tab", "Tab"],
    ["linux", "shift+tab", "Shift+Tab"],
    ["linux", "", ""],
    ["linux", "arrowleft", "←"],
    ["linux", "arrowright", "→"],
    ["linux", "ctrl+ArrowUp", "Ctrl+↑"],
    ["macos", "shift+arrowdown", "⇧+↓"],
    ["linux", "shift+down", "Shift+↓"],
    ["macos", "shift+down", "⇧+↓"],
    ["linux", "left", "←"],
    ["linux", "ctrl+up", "Ctrl+↑"],
    ["macos", "shift+right", "⇧+→"],
    ["linux", "space", "Space"],
    ["linux", "delete", "Delete"],
    ["linux", "pageup", "PageUp"],
    ["linux", "pagedown", "PageDown"],
    ["linux", "f12", "F12"],
    ["linux", "k", "k"],
    ["linux", "ctrl+comma", "Ctrl+,"],
    ["linux", "slash", "/"],
    ["linux", "bracketleft", "["],
] as const)("formats %s keymap %s as %s", (os, keys, expected) => {
    vi.mocked(platform).mockReturnValue(os);
    expect(formatKeymap(keys)).toBe(expected);
});

test.each([
    [{ keys: "ctrl+slash", label: "-" }, ["Ctrl", "-"]],
    [{ keys: "shift+bracketright", label: "+" }, ["Shift", "+"]],
    [{ keys: "ctrl+slash" }, ["Ctrl", "/"]],
    [{ keys: "" }, []],
])("the keycaps of %j are %j", (shortcut, expected) => {
    vi.mocked(platform).mockReturnValue("linux");
    expect(keycaps(shortcut)).toEqual(expected);
});
