import type { Color } from "chessops";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { scheduleBoardFocusCheck } from "@/utils/boardFocus";
import { boardFocusTarget } from "@/utils/keyboardOwnership";
import { boardColorLabel } from "./boardAccessibility";

/**
 * The attributes of the element that holds the keyboard while a tab's board is shown (see
 * `boardFocus.ts`). A board that mounts takes the focus from the clicked tab, unless
 * `takesOnMount` is false.
 */
export function useBoardFocusTarget(orientation: Color, takesOnMount = true) {
    const { t } = useTranslation();
    useEffect(() => {
        if (takesOnMount) scheduleBoardFocusCheck();
    }, [takesOnMount]);
    return {
        ...boardFocusTarget,
        // It holds focus only so the keys reach their shortcuts and is never a Tab stop, so
        // Mantine's focus-never class keeps every focus ring off it.
        className: "mantine-focus-never",
        role: "group",
        // Focusable from code only: keys pressed here reach the document's hotkeys.
        tabIndex: -1,
        "aria-label": t("Board.AccessibleName", {
            defaultValue: "Chessboard, {{orientation}} orientation",
            orientation: boardColorLabel(t, orientation),
        }),
    };
}
