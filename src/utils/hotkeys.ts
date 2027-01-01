/**
 * The one rule for which key a press counts as. The keyboard hooks (`@/hooks/useHotkeys`), the
 * recorder in Settings and the check for shortcuts used twice all read it, so a shortcut that can
 * be recorded also fires.
 */

/**
 * A shortcut as it is kept. `keys` is what a press is matched against. `label` is the character its
 * key typed when it was recorded, for a key whose name in `keys` is only its place on a US keyboard.
 */
export type Shortcut = { keys: string; label?: string };

const MODIFIERS = ["ctrl", "alt", "shift", "meta"] as const;
type Modifier = (typeof MODIFIERS)[number];

/** `KeyboardEvent.key` of the modifier keys. AltGraph types characters and is no modifier here. */
const MODIFIER_KEYS: Readonly<Record<string, Modifier | null>> = {
    Control: "ctrl",
    Alt: "alt",
    Shift: "shift",
    Meta: "meta",
    OS: "meta",
    AltGraph: null,
};

/** Keys that count as what they do, whatever their place: a keypad without NumLock, a remapped key. */
const NAMED_KEYS = new Set([
    "enter",
    "escape",
    "tab",
    "backspace",
    "delete",
    "insert",
    "home",
    "end",
    "pageup",
    "pagedown",
    "left",
    "right",
    "up",
    "down",
]);

/** One name per key: "KeyK" and "k", "Digit1", "Numpad1" and "1", "ArrowLeft" and "left". */
function keyName(name: string): string {
    return name
        .trim()
        .toLowerCase()
        .replace(/^(key|digit|numpad|arrow)(?=.)/, "");
}

/**
 * The key of a press; null for a modifier or AltGr alone and for a key the browser cannot name. A
 * Latin letter or a digit the key types counts as that character, so a German Z is "z", and keys
 * like Enter, the arrows and F5 count as what they do. Any other key (Cyrillic, the French digit
 * row, Option on macOS, punctuation) counts by its place on a US keyboard.
 */
export function pressedKey(event: Pick<KeyboardEvent, "key" | "code">): string | null {
    const { key, code } = event;
    // A browser's autofill sends key events without a key.
    if (key === undefined || key in MODIFIER_KEYS) return null;
    if (/^[a-z0-9]$/i.test(key)) return key.toLowerCase();
    if (key === " ") return "space";
    const named = keyName(key);
    if (NAMED_KEYS.has(named) || /^f\d+$/.test(named)) return named;
    const pressed = keyName(code) || named;
    return pressed === "" || pressed === "unidentified" ? null : pressed;
}

/** The held modifiers. A modifier's own press counts, whether or not the event's flag has it yet. */
function heldModifiers(event: KeyboardEvent): Set<Modifier> {
    const held = new Set<Modifier>();
    if (event.ctrlKey) held.add("ctrl");
    if (event.altKey) held.add("alt");
    if (event.shiftKey) held.add("shift");
    if (event.metaKey) held.add("meta");
    const own = MODIFIER_KEYS[event.key];
    if (own) held.add(own);
    return held;
}

/**
 * The keys held down now, for a shortcut of several keys. The page has one keyboard, so these
 * listeners live as long as the module; the set never holds more than the keys pressed at once.
 */
const heldKeys = new Set<string>();
if (typeof document !== "undefined") {
    document.addEventListener("keydown", (event) => {
        // macOS sends no keyup for a key released while Cmd is held.
        if (event.metaKey) heldKeys.clear();
        const pressed = pressedKey(event);
        if (pressed !== null) heldKeys.add(pressed);
    });
    document.addEventListener("keyup", (event) => {
        const released = pressedKey(event);
        if (released !== null) heldKeys.delete(released);
        if (event.key === "Meta") heldKeys.clear();
    });
    window.addEventListener("blur", () => heldKeys.clear());
}

/** The parts of one "+"-joined shortcut, modifiers and keys under their one name. */
export function shortcutParts(shortcut: string): string[] {
    return shortcut
        .split("+")
        .map(keyName)
        .map((key) => (key === "control" ? "ctrl" : key));
}

/** The keys of a shortcut's parts without its modifiers; none for a modifier alone. */
function keysWithoutModifiers(parts: string[]): string[] {
    return parts.filter((part) => part !== "mod" && !MODIFIERS.includes(part as Modifier));
}

/** Whether a shortcut is more than modifiers alone; false for an empty one, whose only part is "". */
export function hasNonModifierKey(shortcut: string): boolean {
    return keysWithoutModifiers(shortcutParts(shortcut)).some((key) => key !== "");
}

function matchesShortcut(shortcut: string, event: KeyboardEvent, ignoreModifiers: boolean) {
    const parts = shortcutParts(shortcut);
    if (!ignoreModifiers) {
        const held = heldModifiers(event);
        // "mod" is Ctrl or Cmd, whichever is held.
        const mod = parts.includes("mod");
        if (mod && !held.has("ctrl") && !held.has("meta")) return false;
        for (const modifier of MODIFIERS) {
            if (mod && (modifier === "ctrl" || modifier === "meta")) continue;
            if (parts.includes(modifier) !== held.has(modifier)) return false;
        }
    }
    const keys = keysWithoutModifiers(parts);
    const pressed = pressedKey(event);
    if (keys.length === 0) return Boolean(MODIFIER_KEYS[event.key]);
    // A shortcut may also name the character itself, like "?".
    const isPressed = (key: string) => key === pressed || key === event.key;
    // Earlier builds could record several keys held together.
    return keys.some(isPressed) && keys.every((key) => isPressed(key) || heldKeys.has(key));
}

/** Whether a press is one of the comma-separated shortcuts in `shortcuts`. */
export function matchesHotkey(
    shortcuts: string,
    event: KeyboardEvent,
    ignoreModifiers = false,
): boolean {
    return shortcuts
        .split(",")
        .some((shortcut) => matchesShortcut(shortcut, event, ignoreModifiers));
}

/** A press as a shortcut to store, or null for a key that cannot be one. */
export function recordedHotkey(event: KeyboardEvent): string | null {
    const pressed = pressedKey(event);
    // AltGr alone arrives with Ctrl and Alt held on Windows and is no shortcut either.
    if (pressed === null && !MODIFIER_KEYS[event.key]) return null;
    const held = heldModifiers(event);
    const modifiers = MODIFIERS.filter((modifier) => held.has(modifier));
    return [...modifiers, ...(pressed === null ? [] : [pressed])].join("+");
}
