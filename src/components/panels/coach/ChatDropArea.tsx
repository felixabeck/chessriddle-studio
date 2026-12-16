import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import classes from "./CoachPanel.module.css";
import type { ChatAttachments } from "./useChatAttachments";

/**
 * A Coach or Assistant chat as the place pictures are dropped on: the conversation and the
 * composer alike. `attachments` is `null` while the chat shows no composer, so nothing is taken.
 */
export function ChatDropArea({
  attachments,
  children,
}: {
  attachments: ChatAttachments | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <div className={classes.dropArea} ref={attachments?.zoneRef}>
      {children}
      {attachments?.dragOver && (
        <div className={classes.dropHint} data-testid="chat-drop-hint">
          <span className={classes.dropHintLabel}>{t("Coach.ChatPictures.DropHere")}</span>
        </div>
      )}
    </div>
  );
}
