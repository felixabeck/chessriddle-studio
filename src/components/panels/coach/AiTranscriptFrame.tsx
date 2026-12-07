import { Button, Group, Loader, ScrollArea, Text } from "@mantine/core";
import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError } from "@/bindings";
import { openCoachUsage } from "@/state/coach";
import { AiModelSwitch } from "./AiModelSelection";
import { CoachText } from "./CoachText";
import classes from "./CoachPanel.module.css";

/** Whether `element` scrolls its content vertically and has more than it shows. */
function scrollsVertically(element: HTMLElement): boolean {
  const { overflowY } = getComputedStyle(element);
  return (
    (overflowY === "auto" || overflowY === "scroll") && element.scrollHeight > element.clientHeight
  );
}

/**
 * Scrolls the panel around the frame, the nearest scrolling ancestor, so the newest exchange (the
 * last element of `list`, an answer, and the question before it) shows: whole when it fits the
 * panel, else its end, as the frame's own scrolling does. Only that ancestor moves; the frame's
 * own scroll position stays where `scrollKey` put it.
 */
function revealNewestExchange(frame: HTMLElement, list: HTMLElement) {
  const answer = list.lastElementChild;
  if (!answer) return;
  const question = answer.previousElementSibling ?? answer;
  let panel = frame.parentElement;
  while (panel && !scrollsVertically(panel)) panel = panel.parentElement;
  if (!panel) return;
  const view = panel.getBoundingClientRect();
  // What the frame clips away cannot be shown by scrolling the panel.
  const shown = frame.getBoundingClientRect();
  const top = Math.max(question.getBoundingClientRect().top, shown.top);
  const bottom = Math.min(answer.getBoundingClientRect().bottom, shown.bottom);
  if (bottom - top > view.height || bottom > view.bottom) panel.scrollTop += bottom - view.bottom;
  else if (top < view.top) panel.scrollTop += top - view.top;
}

/**
 * Scrollable transcript frame shared by the Coach and the Assistant.
 * Keeps the newest content in view inside the frame whenever `scrollKey` changes. When
 * `newestMessageId` changes to another message, a turn has ended with an answer, an error or a
 * stop, and that exchange is also brought into view in the panel around the frame, which
 * scrolls when the window is too short for the transcript and the composer together. Without that
 * a short window stayed at the composer and hid the answer or error above it (2026-12-05). Not on
 * every streamed chunk: that would pull the panel away from the composer and its Stop button while
 * a turn runs (f-20261130-01).
 */
export function AiTranscriptFrame({
  isEmpty,
  emptyText,
  emptyContent,
  scrollKey,
  newestMessageId,
  children,
}: {
  isEmpty: boolean;
  emptyText?: string;
  /** Optional custom empty-state content; defaults to `emptyText`. */
  emptyContent?: ReactNode;
  scrollKey: string | number;
  /** The id of the conversation's last saved message. A turn saves its question and answer
   *  together when it ends; the oldest messages may be dropped then, so the count can stay the
   *  same. */
  newestMessageId: string | undefined;
  children: ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  // Also on a new newest message: at the conversation's size bound an unstreamed turn (a refusal)
  // ends with the same message count, so `scrollKey` can stay the same.
  useEffect(() => {
    viewport.current?.scrollTo({ top: viewport.current.scrollHeight });
  }, [scrollKey, newestMessageId]);
  const messages = useRef<HTMLDivElement>(null);
  const seenNewest = useRef(newestMessageId);
  useEffect(() => {
    const ended = newestMessageId !== undefined && newestMessageId !== seenNewest.current;
    seenNewest.current = newestMessageId;
    if (!ended) return;
    if (frame.current && messages.current) revealNewestExchange(frame.current, messages.current);
  }, [newestMessageId]);

  return (
    <ScrollArea ref={frame} className={classes.transcript} viewportRef={viewport}>
      {isEmpty ? (
        (emptyContent ?? (
          <Text className={classes.empty} c="dimmed">
            {emptyText}
          </Text>
        ))
      ) : (
        <div ref={messages} className={classes.messages}>
          {children}
        </div>
      )}
    </ScrollArea>
  );
}

/**
 * A running turn's question, streamed prose and live activity status. `structured` reads the
 * streamed text's headings and bullets as its finished answer will (the Coach's, not the
 * Assistant's).
 */
export function AiRunningTurnView({
  question,
  text,
  activity,
  testId,
  structured = false,
}: {
  question: string;
  text: string;
  activity: string;
  testId: string;
  structured?: boolean;
}) {
  return (
    <>
      <div className={classes.question}>{question}</div>
      <div data-testid={testId}>
        {text && (
          <div className={classes.answer}>
            <CoachText text={text} structure={structured ? "lineStart" : undefined} />
          </div>
        )}
        <Group gap="xs" className={classes.status} role="status" aria-live="polite">
          <Loader size="xs" aria-hidden />
          <Text size="sm" c="dimmed">
            {activity}
          </Text>
        </Group>
      </div>
    </>
  );
}

/**
 * Status lines below a finished answer: error text, plan-limit action, a switch to another model,
 * or stopped notice.
 */
export function AiAnswerStatus({
  state,
  error,
  errorText,
  failedModel,
  newest = false,
}: {
  state: "completed" | "cancelled" | "failed";
  error?: CoachError;
  errorText?: string;
  /** The model a failed turn asked. */
  failedModel?: string;
  /** The conversation's last message, with no turn running after it: only it offers a model switch. */
  newest?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {state === "failed" && errorText && (
        <Text size="sm" c="danger" className={classes.status} role="alert">
          {errorText}
        </Text>
      )}
      {/* At the plan's limit the way on is the provider's usage page. */}
      {error === "usageLimitReached" && (
        <div className={classes.status}>
          <Button size="xs" onClick={openCoachUsage}>
            {t("Coach.Plan.ManageUsage")}
          </Button>
        </div>
      )}
      {state === "failed" && newest && <AiModelSwitch error={error} failedModel={failedModel} />}
      {state === "cancelled" && (
        <Text size="sm" c="dimmed" className={classes.status}>
          {t("Coach.Stopped")}
        </Text>
      )}
    </>
  );
}
