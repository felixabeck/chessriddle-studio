/**
 * Which shortcuts are taken or changed, and the swap of two. Only Settings asks, so this stays
 * out of `keybinds.ts`, which loads at the start.
 */
import type { TFunction } from "i18next";
import { platform } from "@/platform/native";
import {
    defaultKeyMap,
    fullscreenShortcut,
    type KeybindActionId,
    type KeybindDefinition,
    keybindLabel,
    type KeyMap,
    MACOS_MENU_KEYS,
    platformModifier,
    tabDigitKeys,
} from "@/state/keybinds";
import { type Shortcut, shortcutParts } from "@/utils/hotkeys";
import { i18nKey } from "@/utils/i18nKey";

/**
 * The shortcuts that work in the whole app and cannot be changed, so no action may take one. Keys
 * that count only inside a training or practice session stay out: the annotation digits share them.
 */
const FIXED_SHORTCUTS: { labelKey: KeybindDefinition["labelKey"]; keys: string[] }[] = [
    {
        labelKey: i18nKey("Settings.Keybinds.GoToTab"),
        keys: [...tabDigitKeys("ctrl"), ...tabDigitKeys("alt")],
    },
    {
        labelKey: i18nKey("Menu.View.Fullscreen"),
        keys: [fullscreenShortcut(platform() === "macos")],
    },
    ...(platform() === "macos"
        ? [
              { labelKey: i18nKey("SideBar.Settings"), keys: [MACOS_MENU_KEYS.settings] },
              { labelKey: i18nKey("Menu.Application.Hide"), keys: [MACOS_MENU_KEYS.hide] },
              { labelKey: i18nKey("Menu.Application.Quit"), keys: [MACOS_MENU_KEYS.quit] },
          ]
        : []),
];

/** The order- and spelling-independent form of a binding; `matchesHotkey` reads the same parts. */
function normalizedShortcut(keys: string): string {
    // See `platformShortcut` for the names of the platform modifier.
    const tokens = shortcutParts(keys).map((key) =>
        key === "meta" || key === "cmd" || key === "mod" ? platformModifier : key,
    );
    return [...new Set(tokens)].sort().join("+");
}

/** Whether any action answers to other keys than its default ones. */
export function hasOwnShortcuts(keyMap: KeyMap): boolean {
    return Object.entries(defaultKeyMap).some(
        ([action, { keys }]) =>
            normalizedShortcut(keyMap[action].keys) !== normalizedShortcut(keys),
    );
}

/** The fixed shortcut that answers to `keys`, if there is one. */
function fixedShortcut(keys: string) {
    const wanted = normalizedShortcut(keys);
    return FIXED_SHORTCUTS.find((fixed) =>
        fixed.keys.some((fixedKeys) => normalizedShortcut(fixedKeys) === wanted),
    );
}

/** The other actions that already answer to `keys`. */
export function shortcutConflicts(keyMap: KeyMap, action: string, keys: string): string[] {
    const wanted = normalizedShortcut(keys);
    return Object.keys(keyMap).filter(
        (other) => other !== action && normalizedShortcut(keyMap[other].keys) === wanted,
    );
}

/** The labels of everything else that already answers to `keys`: a fixed shortcut, other actions. */
export function shortcutHolders(
    t: TFunction,
    keyMap: KeyMap,
    action: KeybindActionId,
    keys: string,
): string[] {
    const fixed = fixedShortcut(keys);
    return [
        ...(fixed ? [t(fixed.labelKey)] : []),
        ...shortcutConflicts(keyMap, action, keys).map((other) =>
            keybindLabel(t, other as KeybindActionId),
        ),
    ];
}

/**
 * The keymap in which `action` takes `shortcut` from the one action holding its keys, which gets
 * the previous shortcut of `action` in return, each with its label. `null` when that would leave
 * either of them in a clash.
 */
export function swapShortcuts(keyMap: KeyMap, action: string, shortcut: Shortcut): KeyMap | null {
    const { keys } = shortcut;
    const holders = shortcutConflicts(keyMap, action, keys);
    if (holders.length !== 1 || fixedShortcut(keys)) return null;
    const [holder] = holders;
    const previous = keyMap[action];
    if (fixedShortcut(previous.keys)) return null;
    const swapped = {
        ...keyMap,
        [action]: { ...shortcut, name: previous.name },
        [holder]: { ...previous, name: keyMap[holder].name },
    };
    return shortcutConflicts(swapped, holder, previous.keys).length === 0 ? swapped : null;
}
