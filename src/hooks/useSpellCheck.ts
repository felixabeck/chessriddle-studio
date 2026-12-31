import { useAtomValue, useSetAtom } from "jotai";
import { useEffect } from "react";
import i18n from "@/i18n";
import { normalizeError, warnSafely } from "@/platform/errors";
import { spellCheckAtom, spellCheckDictionaryMissingAtom } from "@/state/atoms";
import { applySpellCheck } from "@/utils/spellCheck";

/**
 * Keeps the web view's spell checking in step with the setting and the app's language, and
 * publishes whether the system has a dictionary for it.
 */
export function useSpellCheck() {
    const enabled = useAtomValue(spellCheckAtom);
    const setDictionaryMissing = useSetAtom(spellCheckDictionaryMissingAtom);
    useEffect(() => {
        let newest = 0;
        const apply = async () => {
            const run = ++newest;
            let missing = false;
            try {
                missing = (await applySpellCheck(enabled)) === "noDictionary";
            } catch (cause) {
                warnSafely(`spell checking was not applied: ${normalizeError(cause).message}`);
            }
            if (run === newest) setDictionaryMissing(missing);
        };
        const onLanguageChanged = () => void apply();
        void apply();
        i18n.on("languageChanged", onLanguageChanged);
        return () => {
            newest = -1;
            i18n.off("languageChanged", onLanguageChanged);
        };
    }, [enabled, setDictionaryMissing]);
}
