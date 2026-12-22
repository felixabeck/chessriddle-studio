import { Button, Group, Loader, ScrollArea, Text } from "@mantine/core";
import { ArrowDown, ArrowUp } from "lucide-react";
import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { CoachError } from "@/bindings";
import type { AiRunningTurnIdentity } from "@/state/aiTurnController";
import { openCoachUsage } from "@/state/coach";
import { AiModelSwitch } from "./AiModelSelection";
import { ChatQuestion } from "./ChatPictures";
import classes from "./CoachPanel.module.css";
import {
  anchorShift,
  captureAnchor,
  MESSAGE_ATTRIBUTE,
  questionAbove,
  type ReadingPosition,
  readingPosition,
  ROUND_ATTRIBUTE,
} from "./transcriptPosition";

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

/** The frame's scroll state when it was last looked at. */
type SeenScroll = { top: number; height: number; view: number };

function seenScroll(viewport: HTMLElement): SeenScroll {
  return { top: viewport.scrollTop, height: viewport.scrollHeight, view: viewport.clientHeight };
}

/**
 * Takes the reader's own scrolling since `seen` into `position`. It alone, the Latest button and
 * asking turn the following on. The browser also moves a transcript that became too short for its
 * scroll position; that clamp is no reader, and used to turn the following on (f-20261215-16).
 * Returns whether the reader scrolled.
 */
function readScroll(viewport: HTMLElement, position: ReadingPosition, seen: SeenScroll): boolean {
  const now = seenScroll(viewport);
  const moved = now.top - seen.top;
  if (Math.abs(moved) < 1) return false;
  const resized = now.height !== seen.height || now.view !== seen.view;
  const furthest = now.height - now.view;
  if (resized && furthest < seen.top && now.top >= furthest - 1) return false;
  // Measured against the content the reader scrolled, which may have changed since.
  position.following = seen.height - now.top - seen.view <= AT_END_SLACK_PX;
  if (position.following) position.anchor = null;
  else if (resized && position.anchor) position.anchor.offset -= moved;
  else position.anchor = captureAnchor(viewport);
  return true;
}

/** An answer being read aloud: its job, the chunk being spoken and whether it began by itself. */
export type SpokenReading = { jobId: string; chunk: number | null; byItself: boolean };

/** The room kept above a spoken sentence brought into view. */
const SPOKEN_ROOM_ABOVE_PX = 8;
/** The room kept below it, where the buttons to the question and the latest float. */
const SPOKEN_ROOM_BELOW_PX = 48;

/** How far down the view a spoken sentence brought into view goes, as a share of the view's height. */
const SPOKEN_TOP_VIEW_SHARE = 1 / 4;

/** Where the sentence or move being spoken is on screen; `null` when nothing is marked. */
function spokenPlace(viewport: HTMLElement): { top: number; bottom: number } | null {
  const marks = [...viewport.querySelectorAll("[data-spoken]")].map((mark) =>
    mark.getBoundingClientRect(),
  );
  if (marks.length === 0) return null;
  return {
    top: Math.min(...marks.map((mark) => mark.top)),
    bottom: Math.max(...marks.map((mark) => mark.bottom)),
  };
}

/**
 * The reading a transcript has seen, and whether the transcript goes along with it. `mayFollow` is
 * off for a reading that began by itself while its reader had scrolled up: the transcript goes along
 * with that one only once the reader is back at the end (2026-12-09). Both are decided at the first
 * sentence spoken; before it there is nothing to go along with.
 */
type SeenReading = { jobId: string; goesAlong: boolean; mayFollow: boolean };

/** The reader is at the end: a reading that had to leave them alone goes along from now on. */
function letFollow(reading: SeenReading): boolean {
  if (reading.mayFollow) return false;
  reading.mayFollow = true;
  reading.goesAlong = true;
  return true;
}

function showsSpoken(viewport: HTMLElement): boolean {
  const place = spokenPlace(viewport);
  const view = viewport.getBoundingClientRect();
  return place !== null && place.bottom > view.top && place.top < view.bottom;
}

/**
 * How far to scroll so that all of what is being spoken is clear of the frame's edges and its
 * floating buttons: 0 while it is, else to `SPOKEN_TOP_VIEW_SHARE`, so the next sentences follow
 * without a move each.
 */
function spokenShift(viewport: HTMLElement): number {
  const place = spokenPlace(viewport);
  if (!place) return 0;
  const view = viewport.getBoundingClientRect();
  const top = place.top - view.top;
  const height = place.bottom - place.top;
  const lowest = view.height - SPOKEN_ROOM_BELOW_PX - height;
  if (top >= 0 && top <= lowest) return 0;
  return (
    top - Math.max(SPOKEN_ROOM_ABOVE_PX, Math.min(view.height * SPOKEN_TOP_VIEW_SHARE, lowest))
  );
}

/**
 * Calls `onBeforeUpdate` before React changes the page for new `children`, which only a class
 * component can. While an answer is replaced WebKit lays the emptied transcript out and sets
 * its scroll position to 0; what the reader scrolled can be told from that only before it happens.
 */
class BeforeUpdate extends Component<{ onBeforeUpdate: () => void; children: ReactNode }> {
  override getSnapshotBeforeUpdate() {
    this.props.onBeforeUpdate();
    return null;
  }
  // React requires it beside `getSnapshotBeforeUpdate`.
  override componentDidUpdate() {}
  override render() {
    return this.props.children;
  }
}

/**
 * Scrollable transcript frame shared by the Coach and the Assistant.
 *
 * Sticks to the end: while the reader is at the end of the transcript, it stays there whenever
 * the content grows or the frame shrinks, whatever grew it (a streamed chunk, a status line, the
 * notebook changes loaded after an answer, a board). It used to follow a hand-made key of a few
 * signals and missed everything else, and showed a sent question only once the first chunk
 * arrived (2026-12-09). A reader who scrolls up stops the following and is offered a button back
 * to the end; reaching the end again resumes it. Asking (a newer `asked`) always returns to the
 * end.
 *
 * A reader away from the end keeps the line they are at in place (`transcriptPosition.ts`), also
 * when the finished answer replaces the streamed one, and finds it again when the transcript is
 * shown again (f-20261215-16). A second button leads to the question of the answer being read
 * when that is out of view above, so a long answer can be read from its start (f-20261215-20).
 *
 * When `newestMessageId` changes to another message, a turn has ended with an answer, an error or
 * a stop, and for a reader at the end that exchange is also brought into view in the panel around
 * the frame, which
 * scrolls when the window is too short for the transcript and the composer together. Without that
 * a short window stayed at the composer and hid the answer or error above it (2026-12-05). Not on
 * every streamed chunk: that would pull the panel away from the composer and its Stop button while
 * a turn runs (f-20261130-01).
 *
 * While an answer is read aloud (`reading`) the transcript goes along, so the sentence being spoken
 * shows. A reader who scrolls it out of view is left alone until it shows again; a reading
 * that began by itself goes along only for a reader who is at the end or comes back to it.
 */
export function AiTranscriptFrame({
  conversationId,
  isEmpty,
  emptyText,
  emptyContent,
  asked,
  newestMessageId,
  reading = null,
  children,
}: {
  /** The conversation shown: its reading position is kept for the window's lifetime. */
  conversationId: string;
  isEmpty: boolean;
  emptyText?: string;
  /** Optional custom empty-state content; defaults to `emptyText`. */
  emptyContent?: ReactNode;
  /** When the newest running or waiting question was asked (`nextAsked`): a new one is shown. */
  asked: number | undefined;
  /** The id of the conversation's last saved message. A turn saves its question and answer
   *  together when it ends; the oldest messages may be dropped then, so the count can stay the
   *  same. */
  newestMessageId: string | undefined;
  /** The answer of this transcript being read aloud, if any. */
  reading?: SpokenReading | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const viewport = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const messages = useRef<HTMLDivElement>(null);
  const shown = useRef<{ conversationId: string; position: ReadingPosition } | null>(null);
  // `null` until the transcript is first placed, and while it is not laid out (a hidden tab).
  const seen = useRef<SeenScroll | null>(null);
  const spoken = useRef<SeenReading | null>(null);
  const [awayFromEnd, setAwayFromEnd] = useState(false);
  const [hasQuestionAbove, setHasQuestionAbove] = useState(false);

  const offerWays = useCallback((element: HTMLElement) => {
    const atEnd = distanceFromEnd(element) <= AT_END_SLACK_PX;
    setAwayFromEnd(!atEnd);
    setHasQuestionAbove(questionAbove(element, atEnd) !== null);
  }, []);

  // The reader went elsewhere: the transcript goes along only while what is spoken still shows, and
  // with a reading that had to leave them alone from when they are at the end.
  const decideToGoAlong = useCallback((element: HTMLElement) => {
    if (!spoken.current) return;
    if (shown.current?.position.following && letFollow(spoken.current)) return;
    if (!spokenPlace(element)) return;
    spoken.current.goesAlong = spoken.current.mayFollow && showsSpoken(element);
  }, []);

  const toEnd = useCallback(() => {
    const element = viewport.current;
    if (!element) return;
    if (shown.current) {
      shown.current.position.following = true;
      shown.current.position.anchor = null;
    }
    element.scrollTo({ top: element.scrollHeight });
    seen.current = seenScroll(element);
    offerWays(element);
  }, [offerWays]);

  const toLatest = () => {
    toEnd();
    if (viewport.current) decideToGoAlong(viewport.current);
  };

  const toQuestion = () => {
    const element = viewport.current;
    if (!element || !shown.current) return;
    const question = questionAbove(element, distanceFromEnd(element) <= AT_END_SLACK_PX);
    if (!question) return;
    element.scrollTop += question.getBoundingClientRect().top - element.getBoundingClientRect().top;
    shown.current.position.following = false;
    shown.current.position.anchor = captureAnchor(element);
    seen.current = seenScroll(element);
    offerWays(element);
    decideToGoAlong(element);
  };

  // Takes the reader's scrolling in, also when its event has not arrived yet.
  const takeScroll = useCallback(() => {
    const element = viewport.current;
    if (!element || !seen.current || !shown.current || element.clientHeight === 0) return;
    const scrolled = readScroll(element, shown.current.position, seen.current);
    if (scrolled) decideToGoAlong(element);
    // A change of size is still to be settled, against the size seen before it.
    seen.current = { ...seen.current, top: element.scrollTop };
  }, [decideToGoAlong]);

  const scrollTaken = useRef(false);
  const takeScrollBeforeUpdate = useCallback(() => {
    takeScroll();
    scrollTaken.current = true;
  }, [takeScroll]);

  // Puts the transcript where its reader is, after anything that may have moved it.
  const settle = useCallback(() => {
    const element = viewport.current;
    if (!element || !shown.current) return;
    if (element.clientHeight === 0) {
      seen.current = null;
      return;
    }
    const { position } = shown.current;
    if (position.following) {
      toEnd();
      return;
    }
    position.anchor ??= captureAnchor(element);
    const shift = position.anchor && anchorShift(element, position.anchor);
    if (shift !== null && Math.abs(shift) >= 1) element.scrollTop += shift;
    seen.current = seenScroll(element);
    offerWays(element);
  }, [offerWays, toEnd]);

  // Every render may change the content: placed before it is painted. Asking shows the question
  // at once, wherever the reader had scrolled to.
  useLayoutEffect(() => {
    // A render that changed nothing in the frame was not announced by `BeforeUpdate`.
    if (!scrollTaken.current) takeScroll();
    scrollTaken.current = false;
    if (shown.current?.conversationId !== conversationId) {
      shown.current = { conversationId, position: readingPosition(conversationId) };
      seen.current = null;
    }
    const { position } = shown.current;
    if (asked !== undefined && asked > position.asked) {
      position.asked = asked;
      position.following = true;
      position.anchor = null;
      seen.current = null;
    }
    settle();
  });

  // Goes along with the reading, after `settle` put the transcript where its reader is.
  const jobId = reading?.jobId ?? null;
  const chunk = reading?.chunk ?? null;
  const byItself = reading?.byItself ?? false;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!element || !shown.current) return;
    const { position } = shown.current;
    // What the reader does before the first sentence is settled by it, not counted before.
    if (jobId === null || chunk === null) {
      spoken.current = null;
      return;
    }
    if (spoken.current?.jobId !== jobId) {
      const mayFollow = !byItself || position.following;
      spoken.current = { jobId, goesAlong: mayFollow, mayFollow };
    }
    if (element.clientHeight === 0) return;
    // The voice has come to where the reader is.
    if (spoken.current.mayFollow && showsSpoken(element)) spoken.current.goesAlong = true;
    if (!spoken.current.goesAlong) return;
    const before = element.scrollTop;
    element.scrollTop += spokenShift(element);
    if (element.scrollTop === before) return;
    position.following = distanceFromEnd(element) <= AT_END_SLACK_PX;
    position.anchor = position.following ? null : captureAnchor(element);
    seen.current = seenScroll(element);
    offerWays(element);
  }, [byItself, chunk, jobId, offerWays]);

  useEffect(() => {
    const element = viewport.current;
    if (!element) return undefined;
    const onScroll = () => {
      if (!seen.current) return;
      takeScroll();
      offerWays(element);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => element.removeEventListener("scroll", onScroll);
  }, [offerWays, takeScroll]);

  // A change of size without a render of the frame, of the content or of the frame itself.
  // `isEmpty` re-runs it: the message list mounts and unmounts with it.
  useEffect(() => {
    const element = viewport.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(() => {
      takeScroll();
      settle();
    });
    observer.observe(element);
    if (messages.current) observer.observe(messages.current);
    return () => observer.disconnect();
  }, [isEmpty, settle, takeScroll]);

  const seenNewest = useRef(newestMessageId);
  useEffect(() => {
    const ended = newestMessageId !== undefined && newestMessageId !== seenNewest.current;
    seenNewest.current = newestMessageId;
    // A reader who scrolled up to read is left where they are: nothing moves, inside the frame
    // or around it, until they return to the end (2026-12-09).
    if (!ended || !shown.current?.position.following) return;
    // A turn that ends without growing the transcript (a refusal at the conversation's size
    // bound replaces as much as it adds) still shows its end.
    toEnd();
    if (frame.current && messages.current) revealNewestExchange(frame.current, messages.current);
  }, [newestMessageId, toEnd]);

  return (
    <ScrollArea ref={frame} className={classes.transcript} viewportRef={viewport}>
      <BeforeUpdate onBeforeUpdate={takeScrollBeforeUpdate}>
        {isEmpty ? (
          (emptyContent ?? (
            <Text className={classes.empty} c="dimmed">
              {emptyText}
            </Text>
          ))
        ) : (
          <div
            ref={messages}
            className={classes.messages}
            data-way-back={hasQuestionAbove || undefined}
          >
            {children}
          </div>
        )}
        {/* Outside the message list, whose last child is the newest answer. It sticks to the
          frame's lower edge and takes no room in the transcript. */}
        <div className={classes.toEndDock}>
          {!isEmpty && (hasQuestionAbove || awayFromEnd) && (
            <div className={classes.toEnd}>
              {hasQuestionAbove && (
                <Button
                  size="compact-sm"
                  radius="xl"
                  variant="default"
                  leftSection={<ArrowUp size={14} aria-hidden />}
                  onClick={toQuestion}
                >
                  {t("Coach.ToQuestion")}
                </Button>
              )}
              {awayFromEnd && (
                <Button
                  size="compact-sm"
                  radius="xl"
                  variant="default"
                  leftSection={<ArrowDown size={14} aria-hidden />}
                  onClick={toLatest}
                >
                  {t("Coach.ToLatest")}
                </Button>
              )}
            </div>
          )}
        </div>
      </BeforeUpdate>
    </ScrollArea>
  );
}

/**
 * A running turn's question, the texts of its rounds and live activity status. Earlier rounds
 * stay shown above the running one; the finished answer replaces them all at once. A round is the
 * caller's to render (`renderText`), as its finished answer will be.
 */
export function AiRunningTurnView({
  turn,
  activity,
  testId,
  renderText,
}: {
  turn: AiRunningTurnIdentity & {
    question: string;
    text: string;
    /** The running question's pictures. */
    pictures?: readonly string[];
  };
  activity: string;
  testId: string;
  renderText: (text: string) => ReactNode;
}) {
  return (
    <>
      <ChatQuestion messageId={turn.questionId} text={turn.question} pictures={turn.pictures} />
      <div data-testid={testId} {...{ [MESSAGE_ATTRIBUTE]: turn.answerId }}>
        {[...turn.earlier, turn.text].map(
          (text, round) =>
            text && (
              <div key={round} className={classes.round} {...{ [ROUND_ATTRIBUTE]: round }}>
                {renderText(text)}
              </div>
            ),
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
