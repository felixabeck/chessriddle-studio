import { useAtomValue } from "jotai";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { moveNotationTypeAtom } from "@/state/atoms";
import { formatSanForDisplay, pieceLettersFor } from "@/utils/moveNotation";

/**
 * Formats an English SAN move for display in the reader's chosen notation and app language. Use it
 * for every move shown on screen; never for a move that is stored, exported, copied or sent on.
 */
export function useFormatSan(): (san: string) => string {
    const moveNotationType = useAtomValue(moveNotationTypeAtom);
    const { i18n } = useTranslation();
    const language = i18n.resolvedLanguage || i18n.language;
    const letters = useMemo(
        () => pieceLettersFor(moveNotationType, language),
        [moveNotationType, language],
    );
    return useCallback((san: string) => formatSanForDisplay(san, letters), [letters]);
}
