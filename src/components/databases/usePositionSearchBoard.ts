import { useNavigate } from "@tanstack/react-router";
import { useSetAtom, useStore } from "jotai";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle } from "@/bindings";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { explorerRevealAtom, tabsAtom } from "@/state/atoms";
import { openPinnedDatabaseBoard } from "./pinnedDatabaseBoard";

/**
 * Opens a board whose Database panel reads `file`, with its position search and matching games
 * shown, so the database's games can be filtered by a position set up or played on the board.
 */
export function usePositionSearchBoard() {
    const [pending, setPending] = useState(false);
    const setTabs = useSetAtom(tabsAtom);
    const atoms = useStore();
    const navigate = useNavigate();
    const { t } = useTranslation();

    const open = useCallback(
        async (file: DatabaseHandle, tabName: string) => {
            setPending(true);
            try {
                await openPinnedDatabaseBoard({
                    tabName,
                    explorer: { pinned: file },
                    // The header holds the position search and the games list its matches; the
                    // stored collapse preferences of every other tab stay as they are.
                    beforeNavigate: (tabId) =>
                        atoms.set(explorerRevealAtom, { tab: tabId, header: true, games: true }),
                    setTabs,
                    atoms,
                    navigate,
                    onError: (cause) => notifyUnlessCancelled(t("Common.Error"), cause),
                });
            } finally {
                setPending(false);
            }
        },
        [atoms, navigate, setTabs, t],
    );

    return { pending, open };
}
