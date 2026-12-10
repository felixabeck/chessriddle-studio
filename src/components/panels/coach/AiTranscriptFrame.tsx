import { Button, Group, Loader, ScrollArea, Text } from "@mantine/core";
import { ArrowDown } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { CoachError } from "@/bindings";
import { openCoachUsage } from "@/state/coach";
import { AiModelSwitch } from "./AiModelSelection";
import { ChatQuestion } from "./ChatPictures";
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
 * own scroll position stays where its stick-to-end following put it.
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
 * How far above its end the transcript may be scrolled and still count as at the end: a
 * fractional scroll offset at a non-100 % zoom, or a nudge of the wheel, does not stop the
 * following.
 */
const AT_END_SLACK_PX = 24;

function distanceFromEnd(viewport: HTMLElement): number {
  return viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
}

/**
 * Scrollable transcript frame shared by the Coach and the Assistant.
 *
 * Sticks to the end: while the reader is at the end of the transcript, it stays there whenever
 * the content grows or the frame shrinks, whatever grew it (a streamed chunk, a status line, the
 * notebook changes loaded after an answer, a board). It used to follow a hand-made key of a few
 * signals and missed everything else, and showed a sent question only once the first chunk
 * arrived (2026-12-09). A reader who scrolls up stops the following and is offered a button back
 * to the end; reaching the end again resumes it. Asking (`running` turning on) always returns to
 * the end.
 *
 * When `newestMessageId` changes to another message, a turn has ended with an answer, an error or
 * a stop, and for a reader at the end that exchange is also brought into view in the panel around
 * the frame, which
 * scrolls when the window is too short for the transcript and the composer together. Without that
 * a short window stayed at the composer and hid the answer or error above it (2026-12-05). Not on
 * every streamed chunk: that would pull the panel away from the composer and its Stop button while
 * a turn runs (f-20261130-01).
 */
export function AiTranscriptFrame({
  isEmpty,
  emptyText,
  emptyContent,
  running,
  newestMessageId,
  askedKey,
  children,
}: {
  isEmpty: boolean;
  emptyText?: string;
  /** Optional custom empty-state content; defaults to `emptyText`. */
  emptyContent?: ReactNode;
  /** A turn is running and shown. Turning on means the reader has just asked. */
  running: boolean;
  /** The id of the conversation's last saved message. A turn saves its question and answer
   *  together when it ends; the oldest messages may be dropped then, so the count can stay the
   *  same. */
  newestMessageId: string | undefined;
  /** Changes when the reader asks without starting a turn (a question that waits): shown at once. */
  askedKey?: number;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  // Starts at the end: an opened conversation shows its newest exchange.
  const atEnd = useRef(true);
  const [awayFromEnd, setAwayFromEnd] = useState(false);

  const toEnd = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    atEnd.current = true;
    setAwayFromEnd(false);
    element.scrollTo({ top: element.scrollHeight });
  }, []);

  // The reader's own scrolling decides whether the transcript follows. Growth alone fires no
  // scroll event, so a following transcript stays following until it is moved to its new end.
  useEffect(() => {
    const element = viewport.current;
    if (!element) return undefined;
    const onScroll = () => {
      atEnd.current = distanceFromEnd(element) <= AT_END_SLACK_PX;
      setAwayFromEnd(!atEnd.current);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, []);

  // Any change of size, of the content or of the frame, keeps a following transcript at its end.
  // `isEmpty` re-runs it: the message list mounts and unmounts with it.
  useEffect(() => {
    const element = viewport.current;
    if (!element) return undefined;
    const follow = () => {
      if (atEnd.current) toEnd();
      else setAwayFromEnd(distanceFromEnd(element) > AT_END_SLACK_PX);
    };
    follow();
    const observer = new ResizeObserver(follow);
    observer.observe(element);
    if (messages.current) observer.observe(messages.current);
    return () => observer.disconnect();
  }, [isEmpty, toEnd]);

  // Asking shows the question at once, wherever the reader had scrolled to.
  useEffect(() => {
    if (running) toEnd();
  }, [running, toEnd]);
  useEffect(() => {
    if (askedKey !== undefined) toEnd();
  }, [askedKey, toEnd]);

  const seenNewest = useRef(newestMessageId);
  useEffect(() => {
    const ended = newestMessageId !== undefined && newestMessageId !== seenNewest.current;
    seenNewest.current = newestMessageId;
    // A reader who scrolled up to read is left where they are: nothing moves, inside the frame
    // or around it, until they return to the end (2026-12-09).
    if (!ended || !atEnd.current) return;
    // A turn that ends without growing the transcript (a refusal at the conversation's size
    // bound replaces as much as it adds) still shows its end.
    toEnd();
    if (frame.current && messages.current) revealNewestExchange(frame.current, messages.current);
  }, [newestMessageId, toEnd]);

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
      {/* Outside the message list, whose last child is the newest answer. It sticks to the
          frame's lower edge and takes no room in the transcript. */}
      <div className={classes.toEndDock}>
        {awayFromEnd && !isEmpty && (
          <Button
            size="compact-sm"
            radius="xl"
            variant="default"
            className={classes.toEnd}
            leftSection={<ArrowDown size={14} aria-hidden />}
            onClick={toEnd}
          >
            {t("Coach.ToLatest")}
          </Button>
        )}
      </div>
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
  pictures,
}: {
  question: string;
  text: string;
  activity: string;
  testId: string;
  structured?: boolean;
  /** The running question's pictures. */
  pictures?: readonly string[];
}) {
  return (
    <>
      <ChatQuestion text={question} pictures={pictures} />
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
