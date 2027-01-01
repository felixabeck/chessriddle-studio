import { platform } from "@/platform/native";
import { pressedKey } from "@/utils/hotkeys";

/**
 * The `label` of a recorded press: the character it typed, if `pressedKey` names the key by its
 * place. A digit key needs none, the digit is printed on it. Nor is there one while AltGr (on
 * Windows reported as Ctrl and Alt), or Option on macOS, makes the key type another character.
 */
export function recordedLabel(event: KeyboardEvent): string | undefined {
    const typesAnother =
        event.getModifierState("AltGraph") ||
        (event.altKey && (event.ctrlKey || platform() === "macos"));
    const needsLabel = /^[^a-z0-9\s]$/iu.test(event.key) && !/^\d$/.test(pressedKey(event) ?? "");
    return needsLabel && !typesAnother ? event.key : undefined;
}
