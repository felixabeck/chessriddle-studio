import { useNavigate } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { tabsAtom } from "@/state/atoms";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { photoGameDialogAtom } from "@/state/photoGame";
import { createTab } from "@/utils/tabs";
import AppModal from "../common/AppModal";
import { RetryableLazyPanel } from "../common/PanelErrorBoundary";
import type { ImportPhotoPaneProps } from "./ImportPhotoPane";

/**
 * "Game from photo": the scoresheet reader on its own, opened from a database's Actions row or the
 * application menu. The read game opens in a new analysis tab whose Save goes to the collection the dialog
 * was opened for (an unsaved game when opened from the menu).
 */
export default function PhotoGameDialog() {
  const { t } = useTranslation();
  const [dialog, setDialog] = useAtom(photoGameDialogAtom);
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const setTabs = useSetAtom(tabsAtom);
  const navigate = useNavigate();
  const [reading, setReading] = useState(false);
  const origin = dialog?.origin ?? null;

  const close = useCallback(() => setDialog(null), [setDialog]);

  // Switching AI features off ends the dialog (its reader unmounts and aborts), so it cannot
  // reappear later when they come back.
  useEffect(() => {
    if (!coachEnabled && dialog !== null) setDialog(null);
  }, [coachEnabled, dialog, setDialog]);

  const openImportedGame = useCallback<ImportPhotoPaneProps["openImportedGame"]>(
    async (_ownerId, tab, tree) => {
      // No ownerId: the game gets a tab of its own instead of replacing a New Tab.
      const id = await createTab({
        tab,
        gameOrigin: origin ?? { kind: "none" },
        initialTree: tree,
        setTabs,
      });
      if (id === null) return undefined;
      // The tab exists; a failed navigation is not a failed import and must not invite a retry.
      void (async () => {
        try {
          await navigate({ to: "/" });
        } catch (cause) {
          notifyUnlessCancelled(t("Common.Error"), cause);
        }
      })();
      return { kind: "committed", id };
    },
    [navigate, origin, setTabs, t],
  );

  return (
    <AppModal
      opened={dialog !== null && coachEnabled}
      onClose={() => {
        if (reading) return;
        close();
      }}
      title={t("Import.PhotoGame")}
      pending={reading}
    >
      {dialog !== null && coachEnabled && (
        <RetryableLazyPanel
          load={() => import("./ImportPhotoPane")}
          panelProps={{
            ownerId: "",
            onClose: close,
            openImportedGame,
            onReadingChange: setReading,
          }}
          operation="scoresheet-photo-game-pane-load"
          logLabel="Scoresheet photo game pane failed to load"
          loadFailedText={t("Scoresheet.LoadFailed")}
          retryLabel={t("Common.Retry")}
        />
      )}
    </AppModal>
  );
}
