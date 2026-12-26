import { expect, test } from "vitest";
import { matchesHotkey, pressedKey, recordedHotkey } from "./hotkeys";

function press(key: string, code: string, modifiers: KeyboardEventInit = {}) {
    return new KeyboardEvent("keydown", { key, code, ...modifiers });
}
const ctrl = { ctrlKey: true };

test.each([
    // US
    ["w", "KeyW", "w"],
    ["W", "KeyW", "w"],
    [";", "Semicolon", "semicolon"],
    // German: Z and Y change places, umlauts sit on punctuation keys
    ["z", "KeyY", "z"],
    ["y", "KeyZ", "y"],
    ["ö", "Semicolon", "semicolon"],
    // French: the digit row types other characters, letters move
    ["&", "Digit1", "1"],
    ["1", "Digit1", "1"],
    ["a", "KeyQ", "a"],
    ["m", "Semicolon", "m"],
    // Russian
    ["ц", "KeyW", "w"],
    // Option on macOS
    ["¡", "Digit1", "1"],
    ["Dead", "KeyE", "e"],
    // Keypad with and without NumLock
    ["1", "Numpad1", "1"],
    ["ArrowLeft", "Numpad4", "left"],
    ["Enter", "NumpadEnter", "enter"],
    // Remapped key
    ["Escape", "CapsLock", "escape"],
    [" ", "Space", "space"],
    ["ArrowLeft", "ArrowLeft", "left"],
    ["F12", "F12", "f12"],
    ["PageDown", "PageDown", "pagedown"],
    // Not a key of its own
    ["Shift", "ShiftLeft", null],
    ["AltGraph", "AltRight", null],
    ["Unidentified", "", null],
    // An event without a place
    ["ц", "", "ц"],
])("%j on %s counts as %j", (key, code, expected) => {
    expect(pressedKey(press(key, code))).toBe(expected);
});

test.each([
    ["ctrl+w", press("ц", "KeyW", ctrl), true],
    ["ctrl+w", press("w", "KeyW", ctrl), true],
    ["ctrl+w", press("w", "KeyW"), false],
    ["ctrl+w", press("w", "KeyW", { ctrlKey: true, shiftKey: true }), false],
    ["z", press("z", "KeyY"), true],
    ["z", press("y", "KeyZ"), false],
    ["1", press("&", "Digit1"), true],
    ["ctrl+alt+2", press("²", "Digit2", { ctrlKey: true, altKey: true }), true],
    ["alt+1", press("&", "Digit1", { altKey: true }), true],
    ["shift+1", press("!", "Digit1", { shiftKey: true }), true],
    ["1", press("!", "Digit1", { shiftKey: true }), false],
    // Spellings of defaults and of shortcuts recorded by earlier builds
    ["arrowright", press("ArrowRight", "ArrowRight"), true],
    ["right", press("ArrowRight", "ArrowRight"), true],
    ["semicolon", press("ö", "Semicolon"), true],
    ["control+keyk", press("k", "KeyK", ctrl), true],
    ["mod+f", press("f", "KeyF", ctrl), true],
    ["mod+f", press("f", "KeyF", { metaKey: true }), true],
    ["mod+f", press("f", "KeyF"), false],
    ["meta+f", press("f", "KeyF", ctrl), false],
    ["enter,a", press("a", "KeyA"), true],
    ["enter,a", press("b", "KeyB"), false],
    // A modifier alone, with or without its flag set on its own press
    ["ctrl", press("Control", "ControlLeft"), true],
    ["ctrl", press("Control", "ControlLeft", ctrl), true],
    ["ctrl", press("k", "KeyK", ctrl), false],
])("%s matches the press: case %#", (shortcut, event, expected) => {
    expect(matchesHotkey(shortcut, event)).toBe(expected);
});

test("a shortcut can name a character, whatever is held to type it", () => {
    expect(matchesHotkey("?", press("?", "Slash", { shiftKey: true }), true)).toBe(true);
    expect(matchesHotkey("?", press("?", "Digit7", { shiftKey: true }), true)).toBe(true);
    expect(matchesHotkey("?", press("/", "Slash"), true)).toBe(false);
});

test("two keys recorded together by an earlier build fire only while both are held", () => {
    const second = press("b", "KeyB");
    expect(matchesHotkey("a+b", second)).toBe(false);
    document.dispatchEvent(press("a", "KeyA"));
    expect(matchesHotkey("a+b", second)).toBe(true);
    document.dispatchEvent(new KeyboardEvent("keyup", { key: "a", code: "KeyA" }));
    expect(matchesHotkey("a+b", second)).toBe(false);
    // Without a keyup: the window lost the keyboard, or Cmd was held on macOS.
    for (const end of [
        () => window.dispatchEvent(new Event("blur")),
        () => document.dispatchEvent(new KeyboardEvent("keyup", { key: "Meta" })),
        () => document.dispatchEvent(press("c", "KeyC", { metaKey: true })),
    ]) {
        document.dispatchEvent(press("a", "KeyA"));
        expect(matchesHotkey("a+b", second)).toBe(true);
        end();
        expect(matchesHotkey("a+b", second)).toBe(false);
    }
});

test.each([
    [press("y", "KeyZ", ctrl), "ctrl+y"],
    [press("ц", "KeyW", ctrl), "ctrl+w"],
    [press("ü", "BracketLeft", { altKey: true }), "alt+bracketleft"],
    [press("!", "Digit1", { shiftKey: true }), "shift+1"],
    [press("ArrowUp", "ArrowUp", { shiftKey: true, ctrlKey: true }), "ctrl+shift+up"],
    [press("Shift", "ShiftLeft", { shiftKey: true }), "shift"],
])("a recorded press fires again: %#", (event, expected) => {
    const recorded = recordedHotkey(event)!;
    expect(recorded).toBe(expected);
    expect(matchesHotkey(recorded, event)).toBe(true);
});

test("an autofill event, which has no key, is no press", () => {
    const autofill = new Event("keydown") as KeyboardEvent;
    expect(pressedKey(autofill)).toBeNull();
    expect(recordedHotkey(autofill)).toBeNull();
    for (const shortcut of ["k", "ctrl", "?"])
        expect(matchesHotkey(shortcut, autofill)).toBe(false);
});

test("a key that cannot be a shortcut records nothing", () => {
    expect(recordedHotkey(press("AltGraph", "AltRight"))).toBeNull();
    const windows = press("AltGraph", "AltRight", { ctrlKey: true, altKey: true });
    expect(recordedHotkey(windows)).toBeNull();
});
