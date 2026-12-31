import type { SpellCheckOutcome } from "@/bindings";
import { currentLocale } from "@/i18n";
import { tauri } from "@/platform/tauri";
import { inTurn, type Turns } from "@/utils/inTurn";

const changes: Turns = new Map();

/**
 * Applies the Spell Check setting to the web view, for the app's language now. One change at a
 * time and in the order asked, so the newest is the one that stays.
 */
export function applySpellCheck(enabled: boolean): Promise<SpellCheckOutcome> {
    const language = currentLocale();
    return inTurn(changes, "spellCheck", () => tauri.setSpellCheck(enabled, language));
}
