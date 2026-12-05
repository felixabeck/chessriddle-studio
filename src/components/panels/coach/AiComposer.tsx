import { Group, Text, Textarea, useMantineTheme } from "@mantine/core";
import { ArrowUp, Square } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { IconAction } from "@/components/common/IconAction";
import { MAX_QUESTION_CHARS } from "@/state/coach";
import { charCount } from "@/utils/coach/charCount";
import { AiSelectionHint } from "./AiSelectionHint";
import classes from "./CoachPanel.module.css";

/** The counter shows from this share of the limit on. */
const COUNTER_FROM = 0.8;

/** A question's length as the native check counts it: characters (code points) of the trimmed text. */
export function questionLength(draft: string): number {
  return charCount(draft.trim());
}

/**
 * Shared question composer for the Coach and the Assistant: one framed box with the auto-sizing
 * question field across its full width, and below it a toolbar holding the panel's own controls
 * (model button, new conversation) on the left and the Send/Stop action on the right. Enter sends;
 * the missing-selection hint sits under the box. Nothing typed or pasted is ever cut: near the
 * limit a counter shows, and over it the composer refuses to send on every path (button, form
 * submit, Enter) and says by how much the text is too long.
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
  onRetryModels,
  controls,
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
  missingChoice: string | null;
  /** Set while the model list failed: the hint then offers to read it again. */
  onRetryModels?: () => void;
  controls: ReactNode;
}) {
  const { t } = useTranslation();
  const theme = useMantineTheme();
  const length = questionLength(draft);
  const overLimit = length > MAX_QUESTION_CHARS;
  const submit = () => {
    if (!overLimit) onSubmit();
  };
  return (
    <form
      className={classes.composer}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <div className={classes.composerBox}>
        <Textarea
          classNames={{ input: classes.composerInput }}
          variant="unstyled"
          autosize
          minRows={2}
          maxRows={8}
          aria-label={ariaLabel}
          error={overLimit}
          placeholder={placeholder}
          value={draft}
          onChange={(event) => onDraftChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
        />
        <Group className={classes.composerToolbar} justify="space-between" gap={4} wrap="nowrap">
          <Group className={classes.composerControls} gap={4} wrap="nowrap">
            {controls}
          </Group>
          {running ? (
            <IconAction
              label={t("Coach.Stop")}
              variant="default"
              radius="xl"
              disabled={stopping}
              onClick={onStop}
            >
              <Square size="0.75rem" fill="currentColor" aria-hidden />
            </IconAction>
          ) : (
            <IconAction
              label={t("Coach.Send")}
              type="submit"
              variant="filled"
              color={theme.primaryColor}
              radius="xl"
              disabled={!canSend || overLimit}
            >
              <ArrowUp size="1rem" aria-hidden />
            </IconAction>
          )}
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
              length: length.toLocaleString(),
              limit: MAX_QUESTION_CHARS.toLocaleString(),
            })}
          </Text>
        </Group>
      )}
      {missingChoice && <AiSelectionHint text={missingChoice} onRetry={onRetryModels} mt={4} />}
    </form>
  );
}
