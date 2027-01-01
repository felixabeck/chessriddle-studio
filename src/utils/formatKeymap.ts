import { platform } from "@/platform/native";
import type { Shortcut } from "./hotkeys";

/** Keys shown as a sign, or spelled unlike their name with a capital. Punctuation is the US one. */
const KEYCAPS: Readonly<Record<string, string>> = {
    left: "←",
    right: "→",
    up: "↑",
    down: "↓",
    pageup: "PageUp",
    pagedown: "PageDown",
    comma: ",",
    period: ".",
    slash: "/",
    backslash: "\\",
    semicolon: ";",
    quote: "'",
    bracketleft: "[",
    bracketright: "]",
    minus: "-",
    equal: "=",
    backquote: "`",
};

const MACOS_KEYCAPS: Readonly<Record<string, string>> = {
    meta: "⌘",
    cmd: "⌘",
    ctrl: "⌃",
    shift: "⇧",
    alt: "⌥",
};

function keycap(key: string): string {
    const name = key.toLowerCase().replace(/^arrow/, "");
    const isMacos = platform() === "macos";
    if (isMacos && MACOS_KEYCAPS[name]) return MACOS_KEYCAPS[name];
    if (!isMacos && name === "meta") return "Ctrl";
    if (KEYCAPS[name]) return KEYCAPS[name];
    // A letter stays as it is; a name is spelled as in the Guide: Ctrl, Space, F5.
    return key.length > 1 ? key[0].toUpperCase() + key.slice(1) : key;
}

/** The keycaps of a shortcut. A list, because "+" can itself be one of them. */
export function keycaps(shortcut: string | Shortcut): string[] {
    const { keys, label }: Shortcut = typeof shortcut === "string" ? { keys: shortcut } : shortcut;
    if (keys === "") return [];
    const caps = keys.split("+").map(keycap);
    // A recorded shortcut ends with its one key.
    return label ? [...caps.slice(0, -1), label] : caps;
}

/** A shortcut as text. Pass the whole binding, not only its `keys`: the label is part of it. */
export function formatKeymap(shortcut: string | Shortcut): string {
    return keycaps(shortcut).join("+");
}
