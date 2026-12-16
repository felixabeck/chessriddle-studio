import { ImageOff, ScanSearch, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { PictureThumbnail } from "@/components/coach/PictureThumbnail";
import { IconAction } from "@/components/common/IconAction";
import { RetryableLazyPanel } from "@/components/common/PanelErrorBoundary";
import classes from "./CoachPanel.module.css";
import { MESSAGE_ATTRIBUTE, QUESTION_ATTRIBUTE } from "./transcriptPosition";

// The board editor and the reading load with the first "Read the position".
const loadChatPicturePositionDialog = () =>
  import("./ChatPicturePosition").then((module) => ({
    default: module.ChatPicturePositionDialog,
  }));

/** One picture of a question: small, larger on click. */
function ChatPicture({ src, testId }: { src: string; testId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <PictureThumbnail
      src={src}
      alt={t("Coach.ChatPictures.Alt")}
      showLargerLabel={t("Coach.Notebook.Picture.ShowLarger")}
      open={open}
      onOpenChange={setOpen}
      thumbnailTestId={testId}
      largeTestId={`${testId}-large`}
      className={classes.chatPictureThumb}
    />
  );
}

/** The composer's pictures before sending, each with Remove. */
export function ChatPicturePreviews({
  pictures,
  onRemove,
}: {
  pictures: readonly string[];
  onRemove: (index: number) => void;
}) {
  const { t } = useTranslation();
  if (pictures.length === 0) return null;
  return (
    <div
      className={`${classes.chatPictures} ${classes.composerPictures}`}
      data-testid="ai-composer-pictures"
    >
      {pictures.map((picture, index) => (
        // Pictures have no identity of their own: their place is their key.
        <div key={index} className={classes.chatPicture}>
          <ChatPicture src={picture} testId="ai-composer-picture" />
          <IconAction
            label={t("Coach.ChatPictures.Remove")}
            size="xs"
            radius="xl"
            variant="default"
            className={classes.chatPictureRemove}
            onClick={() => onRemove(index)}
          >
            <X size="0.625rem" aria-hidden />
          </IconAction>
        </div>
      ))}
    </div>
  );
}

/**
 * The pictures a question carried, above it in the transcript. A picture whose data the
 * conversation no longer keeps shows a small placeholder.
 */
export function ChatQuestionPictures({ pictures }: { pictures: readonly (string | null)[] }) {
  const { t } = useTranslation();
  if (pictures.length === 0) return null;
  return (
    <div
      className={`${classes.chatPictures} ${classes.questionPictures}`}
      data-testid="chat-question-pictures"
    >
      {pictures.map((picture, index) =>
        picture === null ? (
          <div
            key={index}
            className={classes.chatPictureGone}
            role="img"
            aria-label={t("Coach.ChatPictures.Gone")}
            data-tooltip={t("Coach.ChatPictures.Gone")}
            data-testid="chat-question-picture-gone"
          >
            <ImageOff size="1rem" aria-hidden />
          </div>
        ) : (
          <QuestionPicture key={index} picture={picture} />
        ),
      )}
    </div>
  );
}

/**
 * A question in a transcript: its pictures above its words, or its pictures alone. Without `messageId` it has no answer
 * yet (it waits), so the transcript offers no way back to it.
 */
export function ChatQuestion({
  messageId,
  text,
  pictures,
  testId,
}: {
  messageId?: string;
  text: string;
  pictures?: readonly (string | null)[];
  testId?: string;
}) {
  const place = {
    "data-testid": testId,
    ...(messageId && { [MESSAGE_ATTRIBUTE]: messageId, [QUESTION_ATTRIBUTE]: true }),
  };
  if (text.trim() === "" && pictures && pictures.length > 0) {
    return (
      <div {...place}>
        <ChatQuestionPictures pictures={pictures} />
      </div>
    );
  }
  return (
    <>
      {pictures && <ChatQuestionPictures pictures={pictures} />}
      <div className={classes.question} {...place}>
        {text}
      </div>
    </>
  );
}

/** A kept picture of a question, with "Read the position" for a board it shows. */
function QuestionPicture({ picture }: { picture: string }) {
  const { t } = useTranslation();
  const [positionOpen, setPositionOpen] = useState(false);
  return (
    <div className={classes.chatPicture}>
      <ChatPicture src={picture} testId="chat-question-picture" />
      <IconAction
        label={t("Coach.ChatPictures.ReadPosition")}
        size="xs"
        radius="xl"
        variant="default"
        className={classes.chatPictureRead}
        onClick={() => setPositionOpen(true)}
        data-testid="chat-question-picture-read"
      >
        <ScanSearch size="0.75rem" aria-hidden />
      </IconAction>
      {positionOpen && (
        <RetryableLazyPanel
          load={loadChatPicturePositionDialog}
          panelProps={{ picture, onClose: () => setPositionOpen(false) }}
          operation="chat-picture-position-load"
          logLabel="Chat picture position dialog failed to load"
          loadFailedText={t("Coach.ChatPictures.Position.LoadFailed")}
          retryLabel={t("Common.Retry")}
        />
      )}
    </div>
  );
}
