import { useNavigate } from "@tanstack/react-router";
import { useSetAtom, useStore } from "jotai";
import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import {
  type PicturePositionReading,
  PicturePositionDialog,
} from "@/components/coach/PicturePositionDialog";
import { tabsAtom } from "@/state/atoms";
import { chatPictureNoticeAcceptedAtom } from "@/state/coach";
import { createTab } from "@/utils/tabs";
import { defaultTree } from "@/utils/treeReducer";

const EMPTY_BOARD = "8/8/8/8/8/8/8/8";

/**
 * "Read the position" of a picture attached to a Coach or Assistant question: the shared picture
 * position dialog, starting from an empty board, with the chat picture's own notice and the
 * picture error messages. "Analyze on a new board" opens an analysis tab at the confirmed
 * position (its tree built from that FEN, so the side to move and the move number are its own)
 * and shows the board, where the engine analyses it.
 */
export function ChatPicturePositionDialog({
  picture,
  onClose,
}: {
  picture: string;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const store = useStore();
  const setTabs = useSetAtom(tabsAtom);
  const navigate = useNavigate();
  const [opening, setOpening] = useState(false);
  const reading = useMemo<PicturePositionReading>(
    () => ({
      notice: {
        acceptedAtom: chatPictureNoticeAcceptedAtom,
        title: t("Coach.ChatPictures.Notice.Title"),
        body: (provider) => t("Coach.ChatPictures.Notice.Body", { provider }),
        accept: t("Coach.ChatPictures.Notice.Accept"),
      },
      readLabel: (connection) => t("Coach.ChatPictures.Position.ReadWithAi", { connection }),
      readingLabel: t("Coach.ChatPictures.Position.Reading"),
      noBoardText: t("Coach.ChatPictures.Position.NoBoard"),
    }),
    [t],
  );
  const analyse = useCallback(
    async (fen: string) => {
      setOpening(true);
      try {
        const tabId = await createTab({
          tab: { name: t("Coach.ChatPictures.Position.TabName"), type: "analysis" },
          setTabs,
          initialTree: defaultTree(fen),
          store,
        });
        if (tabId !== null) {
          onClose();
          await navigate({ to: "/" });
        }
      } catch (error) {
        notifyUnlessCancelled(t("Coach.ChatPictures.Position.OpenFailed"), error);
      } finally {
        setOpening(false);
      }
    },
    [navigate, onClose, setTabs, store, t],
  );
  return (
    <PicturePositionDialog
      title={t("Coach.ChatPictures.Position.Title")}
      testIdPrefix="chat-picture-position"
      picture={picture}
      pictureAlt={t("Coach.ChatPictures.Alt")}
      startPlacement={EMPTY_BOARD}
      chooseSideText={t("Coach.ChatPictures.Position.ChooseSide")}
      reading={reading}
      analyseLabel={t("Coach.ChatPictures.Position.Analyse")}
      analysing={opening}
      onAnalyse={(fen) => void analyse(fen)}
      onClose={onClose}
    />
  );
}
