import { afterEach, expect, test, vi } from "vitest";
import { platform } from "@/platform/native";
import { recordedLabel } from "./recordedLabel";

vi.mock("@/platform/native", () => ({ platform: vi.fn(() => "linux") }));

afterEach(() => void vi.mocked(platform).mockReturnValue("linux"));

function press(key: string, code: string, modifiers: KeyboardEventInit = {}) {
    return new KeyboardEvent("keydown", { key, code, ...modifiers });
}
const ctrl = { ctrlKey: true };

test.each([
    ["-", "Slash", {}, "-"],
    ["-", "Slash", ctrl, "-"],
    ["_", "Slash", { shiftKey: true }, "_"],
    ["ü", "BracketLeft", {}, "ü"],
    ["<", "IntlBackslash", {}, "<"],
    ["+", "NumpadAdd", {}, "+"],
    ["ц", "KeyW", {}, "ц"],
    // Alt alone leaves the character as it is, except on macOS
    ["-", "Slash", { altKey: true }, "-"],
    // AltGr, also as Windows reports it
    ["\\", "Minus", { modifierAltGraph: true }, undefined],
    ["\\", "Minus", { ctrlKey: true, altKey: true }, undefined],
    // Named by what they type or do
    ["z", "KeyY", {}, undefined],
    ["1", "Digit1", {}, undefined],
    ["&", "Digit1", {}, undefined],
    [" ", "Space", {}, undefined],
    ["Enter", "Enter", {}, undefined],
    ["Dead", "Backquote", {}, undefined],
    ["Control", "ControlLeft", ctrl, undefined],
])("recording %j on %s with %j labels it %j", (key, code, modifiers, label) => {
    expect(recordedLabel(press(key, code, modifiers))).toBe(label);
});

test("Option on macOS types another character, which is no label", () => {
    vi.mocked(platform).mockReturnValue("macos");
    expect(recordedLabel(press("–", "Slash", { altKey: true }))).toBeUndefined();
    expect(recordedLabel(press("-", "Slash", { metaKey: true }))).toBe("-");
});
