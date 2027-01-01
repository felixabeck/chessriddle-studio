import { Group, Text, Textarea, useMantineTheme } from "@mantine/core";
import { ArrowUp, Paperclip, Square } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { MAX_QUESTION_CHARS } from "@/state/coach";
import { charCount } from "@/utils/coach/charCount";
import { formatNumber } from "@/utils/format";
import inputClasses from "@/styles/Input.module.css";
import { AiConnectionProblem } from "./AiModelSelection";
import { AiSelectionHint } from "./AiSelectionHint";
import { ChatPicturePreviews } from "./ChatPictures";
import type { ChatAttachments } from "./useChatAttachments";
import type { VoiceInputControl } from "@/components/assistant/useCoachVoiceInput";
import classes from "./CoachPanel.module.css";

/** The counter shows from this share of the limit on. */
const COUNTER_FROM = 0.8;

/** A question's length as the native check counts it: characters (code points) of the trimmed text. */
export function questionLength(draft: string): number {
  return charCount(draft.trim());
}

/**
 * Shared question composer of the Coach: one framed box with the auto-sizing
 * question field across its full width, and below it a toolbar holding the panel's own controls
 * (model button, new conversation) on the left and the Send/Stop action on the right. Enter sends;
 * the missing-selection hint sits under the box, a connection that failed above it. Nothing typed
 * or pasted is ever cut: near the limit a counter shows, and over it the composer refuses to send on every path (button, form
 * submit, Enter) and says by how much the text is too long. With `attachments` (the personal
 * Coach) the composer also takes pictures: a paperclip in the toolbar, a picture
 * pasted into the field, and photo files dropped on the chat (`ChatDropArea`), shown as removable
 * previews; Send waits while one is being read. With `sendWhileRunning` (the personal Coach) Send stays beside Stop
 * while an answer runs, and the panel lets the question wait for that answer; `onRecall` is ↑ in
 * the empty field, which brings a waiting question back to edit, and `onSendNow` is Enter in the
 * empty composer, which sends the waiting question at once; a held Enter never does. With `voiceInput` (the personal
 * Coach only) a microphone sits beside the paperclip; while it is in use, Enter never
 * sends and ends a recording that runs.
 */
export function AiComposer({
  draft,
  onDraftChange,
  onSubmit,
  onStop,
  running,
  stopping,
  canSend,
  placeholder,
  ariaLabel,
  missingChoice,
  problem,
  onReconnect,
  connecting = false,
  controls,
  attachments,
  sendWhileRunning = false,
  onRecall,
  onSendNow,
  voiceInput,
  inputRef,
}: {
  draft: string;
  onDraftChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  running: boolean;
  stopping: boolean;
  canSend: boolean;
  placeholder: string;
  ariaLabel: string;
  /** What is still to be chosen before anything can be sent. */
  missingChoice: string | null;
  /** Why the chosen model cannot answer, shown above the question with Retry. */
  problem?: string | null;
  onReconnect?: () => void;
  /** The question waits for the connection and then goes out by itself. */
  connecting?: boolean;
  controls: ReactNode;
  attachments?: ChatAttachments;
  sendWhileRunning?: boolean;
  /** ↑ in the empty field; returns whether it brought something back. */
  onRecall?: () => boolean;
  /** Enter in the empty composer, set while a question waits that can go out now. */
  onSendNow?: () => void;
  voiceInput?: VoiceInputControl;
  /** The question field, for placing recognized text at its cursor. */
  inputRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const { t, i18n } = useTranslation();
  const theme = useMantineTheme();
  const length = questionLength(draft);
  const overLimit = length > MAX_QUESTION_CHARS;
  const isEmpty = draft === "" && !attachments?.busy && !attachments?.pictures.length;
  const submit = () => {
    // Enter and the form submit wait for a picture being read, like the Send button.
    if (!overLimit && !attachments?.busy) onSubmit();
  };
  return (
    <form
      className={classes.composer}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {problem && <AiConnectionProblem text={problem} onRetry={onReconnect} />}
      {/* One framed field: the question spans the full width, the toolbar line under it holds every
          control, so no line is spent on a single button and nothing wraps. The frame takes the
          theme's class directly: `composes` would put a second copy of the input styles into this
          chunk, and that copy, loaded later, overrides the app's own field styles. */}
      <div className={inputClasses.input}>
        {attachments && (
          <ChatPicturePreviews pictures={attachments.pictures} onRemove={attachments.remove} />
        )}
        <Textarea
          classNames={{ input: classes.composerInput }}
          variant="unstyled"
          autosize
          minRows={2}
          maxRows={8}
          ref={inputRef}
          aria-label={ariaLabel}
          error={overLimit}
          placeholder={placeholder}
          value={draft}
          onChange={(event) => onDraftChange(event.currentTarget.value)}
          onPaste={attachments?.onPaste}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              // During voice input Enter never sends; it ends a recording that runs.
              if (voiceInput?.active) voiceInput.stop();
              else if (isEmpty && onSendNow) {
                // The key that sent the question may still be held down.
                if (!event.repeat) onSendNow();
              } else submit();
            } else if (
              event.key === "ArrowUp" &&
              draft === "" &&
              !event.nativeEvent.isComposing &&
              onRecall?.()
            ) {
              event.preventDefault();
            }
          }}
        />
        <Group
          className={classes.composerToolbar}
          justify="space-between"
          gap={4}
          wrap="nowrap"
          data-attachments={attachments ? "" : undefined}
        >
          <Group className={classes.composerControls} gap={4} wrap="nowrap">
            {controls}
          </Group>
          {/* The paperclip sits beside Send, so the model button and its popover keep their place. */}
          <Group gap={4} wrap="nowrap">
            {voiceInput?.button}
            {attachments && (
              <IconAction
                label={t("Coach.ChatPictures.Attach")}
                variant="subtle"
                color="gray"
                radius="xl"
                pending={attachments.busy}
                disabled={attachments.busy}
                onClick={attachments.choose}
                data-testid="ai-composer-attach"
              >
                <Paperclip size="1rem" aria-hidden />
              </IconAction>
            )}
            {running && (
              <IconAction
                label={t("Coach.Stop")}
                variant="default"
                radius="xl"
                disabled={stopping}
                onClick={onStop}
              >
                <Square size="0.75rem" fill="currentColor" aria-hidden />
              </IconAction>
            )}
            {(!running || sendWhileRunning) && (
              <IconAction
                label={running ? t("Coach.SendAfterAnswer") : t("Coach.Send")}
                type="submit"
                variant="filled"
                color={theme.primaryColor}
                radius="xl"
                disabled={!canSend || overLimit || Boolean(attachments?.busy)}
              >
                <ArrowUp size="1rem" aria-hidden />
              </IconAction>
            )}
          </Group>
        </Group>
      </div>
      {length >= MAX_QUESTION_CHARS * COUNTER_FROM && (
        <Group justify="space-between" gap="xs" wrap="nowrap" mt={4}>
          <Text size="xs" c="danger" role={overLimit ? "alert" : undefined}>
            {overLimit ? t("Coach.Composer.TooLong", { count: length - MAX_QUESTION_CHARS }) : ""}
          </Text>
          <Text
            size="xs"
            c={overLimit ? "danger" : "dimmed"}
            className={classes.composerCount}
            data-testid="ai-composer-count"
          >
            {t("Coach.Composer.Count", {
              length: formatNumber(length, i18n.language),
              limit: formatNumber(MAX_QUESTION_CHARS, i18n.language),
            })}
          </Text>
        </Group>
      )}
      {voiceInput?.status && <div className={classes.composerVoice}>{voiceInput.status}</div>}
      {attachments?.status && (
        <Text size="xs" c="dimmed" mt={4} role="status" data-testid="ai-composer-pictures-status">
          {attachments.status}
        </Text>
      )}
      {connecting ? (
        <Text size="xs" c="dimmed" mt={4} role="status" data-testid="ai-composer-connecting">
          {t("Coach.Connecting")}
        </Text>
      ) : (
        missingChoice && <AiSelectionHint text={missingChoice} mt={4} />
      )}
    </form>
  );
}
