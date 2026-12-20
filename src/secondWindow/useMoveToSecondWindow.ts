import { useStore } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { normalizeError, warnSafely } from "@/platform/errors";
import type { WindowAreaId } from "@/state/secondWindow";
import { loadSecondWindow } from "./load";

/** Moves an area to the second window, or tells the user that no window opened. */
export function useMoveToSecondWindow(): (area: WindowAreaId) => void {
    const { t } = useTranslation();
    const store = useStore();
    return useCallback(
        (area) => {
            loadSecondWindow()
                .then(async ({ moveToSecondWindow }) => {
                    if (await moveToSecondWindow(store, area)) return;
                    throw new Error("the system opened no window");
                })
                .catch((error: unknown) => {
                    warnSafely(`Second window: ${normalizeError(error).message}`);
                    notifyUnlessCancelled(t("Common.Error"), {
                        category: "unexpected",
                        message: t("Board.SecondWindow.OpenFailed"),
                    });
                });
        },
        [store, t],
    );
}
