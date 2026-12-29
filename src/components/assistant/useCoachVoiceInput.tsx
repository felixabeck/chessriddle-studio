import { Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { Mic, Square } from "lucide-react";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import type { VoiceInputError } from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import classes from "@/components/panels/coach/CoachPanel.module.css";
import { platform, warn } from "@/platform/native";
import { tauriSubscriptions } from "@/platform/tauri";
import { personalRunningTurnAtom } from "@/state/personalCoach";
import {
  applyVoiceInputEvent,
  cancelVoiceInput,
  claimVoiceQuestion,
  insertRecognized,
  startVoiceInput,
  stopVoiceInput,
  voiceInputAtom,
  voiceInputProblemAtom,
} from "./coachVoiceInput";
import { SpeechDownloads } from "./SpeechDownloads";

/** How often the recording's shown time is renewed. */
const CLOCK_INTERVAL_MS = 500;

/** What the composer shows and does for voice input; only the Coach passes it. */
export type VoiceInputControl = {
  /** The microphone button, beside the paperclip. */
  button: ReactNode;
  /** The recording's state or its problem, under the composer. */
  status: ReactNode;
  /** From opening the microphone until the text is there, Enter never sends. */
  active: boolean;
  /** Ends a recording; does nothing before and after it. */
  stop: () => void;
};

function elapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function errorText(t: TFunction, error: VoiceInputError): string {
  switch (error) {
    case "nothingHeard":
      return t("CoachVoice.Input.NothingHeard");
    case "noMicrophone":
      return t("CoachVoice.Input.NoMicrophone");
    case "permissionDenied":
      return platform() === "macos"
        ? t("CoachVoice.Input.PermissionDeniedMac")
        : platform() === "windows"
          ? t("CoachVoice.Input.PermissionDeniedWindows")
          : t("CoachVoice.Input.PermissionDenied");
    case "recognizerMissing":
      return t("CoachVoice.Input.RecognizerMissing");
    case "helperFailed":
      return t("CoachVoice.Input.HelperFailed");
  }
}

/**
 * Asking the Coach by voice (O9): the microphone starts a recording, the microphone or Enter
 * stops it, and what was said goes into the draft at the cursor (at its end while the field was
 * not focused yet), never sent. Closing the Coach,
 * changing the conversation and sending a question cancel a recording. A question whose draft got
 * recognized text counts as asked by voice, also after an edit, so its answer is read aloud under
 * "When I asked by voice".
 */
export function useCoachVoiceInput({
  draft,
  setDraft,
  inputRef,
  conversationId,
}: {
  draft: string;
  setDraft: (draft: string) => void;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  conversationId: string;
}): {
  control: VoiceInputControl;
  /** Whether the draft got text from the microphone since it was last empty. */
  askedByVoice: () => boolean;
  cancel: () => void;
} {
  const { t } = useTranslation();
  const store = useAtomStore();
  const status = useAtomValue(voiceInputAtom);
  const problem = useAtomValue(voiceInputProblemAtom);
  const running = useAtomValue(personalRunningTurnAtom);

  // The latest draft for an event that arrives later.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const setDraftRef = useRef(setDraft);
  setDraftRef.current = setDraft;
  /** The subscription to the events: a recording starts only once it stands. */
  const listening = useRef<Promise<unknown>>(Promise.resolve());
  const spokenDraft = useRef(false);
  /**
   * The field that had the focus last. A field that was just mounted reports its cursor at 0, which
   * nobody chose: its selection counts only once it had the focus.
   */
  const focusedInput = useRef<EventTarget | null>(null);
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      if (event.target === inputRef.current) focusedInput.current = event.target;
    };
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [inputRef]);
  useEffect(() => {
    if (draft.trim() === "") spokenDraft.current = false;
  }, [draft]);

  useEffect(() => {
    let unlisten: (() => void) | null = null;
    let disposed = false;
    const subscription = tauriSubscriptions.voiceInput((event) => {
      const text = applyVoiceInputEvent(store, event.payload);
      if (text === null) return;
      const input = inputRef.current;
      const next = insertRecognized(
        draftRef.current,
        text,
        input && input === focusedInput.current
          ? { start: input.selectionStart, end: input.selectionEnd }
          : null,
      );
      spokenDraft.current = true;
      setDraftRef.current(next.draft);
      // The cursor goes after the text, ready to go on by hand.
      requestAnimationFrame(() => {
        inputRef.current?.focus();
        inputRef.current?.setSelectionRange(next.cursor, next.cursor);
      });
    });
    listening.current = subscription;
    subscription
      .then((stop) => {
        if (disposed) stop();
        else unlisten = stop;
      })
      .catch((error: unknown) => {
        warn(`voice input events are not available: ${String(error)}`);
      });
    return () => {
      disposed = true;
      unlisten?.();
      cancelVoiceInput(store);
    };
  }, [store, inputRef]);

  // Another conversation: a recording belongs to the one left.
  useEffect(() => () => cancelVoiceInput(store), [conversationId, store]);

  // A turn started for a question asked by voice: remember its id for reading the answer.
  useEffect(() => {
    if (running) claimVoiceQuestion(store, running.question, running.questionId);
  }, [running, store]);

  // The recording's time, counted while it runs.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (status.kind !== "recording") return;
    const timer = window.setInterval(() => setNow(Date.now()), CLOCK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [status.kind]);

  const start = () => void startVoiceInput(store, listening.current);
  const stop = () => stopVoiceInput(store);
  const recording = status.kind === "recording";

  const button = (
    <IconAction
      label={recording ? t("CoachVoice.Input.Stop") : t("CoachVoice.Input.Start")}
      variant={recording ? "filled" : "subtle"}
      color={recording ? "danger" : "gray"}
      radius="xl"
      pending={status.kind === "starting" || status.kind === "recognizing"}
      disabled={status.kind === "starting" || status.kind === "recognizing"}
      onClick={recording ? stop : start}
      className={recording ? classes.voiceRecording : undefined}
      style={recording ? ({ "--voice-level": String(status.level) } as CSSProperties) : undefined}
      data-testid="coach-voice-input"
    >
      {recording ? (
        <Square size="0.75rem" fill="currentColor" aria-hidden />
      ) : (
        <Mic size="1rem" aria-hidden />
      )}
    </IconAction>
  );

  let line: ReactNode = null;
  if (status.kind === "recording") {
    line = (
      <Text size="xs" c="dimmed" role="status" data-testid="coach-voice-input-recording">
        {t("CoachVoice.Input.Recording", { time: elapsed(now - status.startedAt) })}
      </Text>
    );
  } else if (status.kind === "recognizing") {
    line = (
      <Text size="xs" c="dimmed" role="status" data-testid="coach-voice-input-recognizing">
        {t("CoachVoice.Input.Recognizing")}
      </Text>
    );
  } else if (problem?.kind === "failed") {
    line = (
      <Text size="xs" c="danger" role="alert" data-testid="coach-voice-input-failed">
        {errorText(t, problem.error)}
      </Text>
    );
  } else if (problem?.kind === "stopFailed") {
    line = (
      <Text size="xs" c="danger" role="alert" data-testid="coach-voice-input-failed">
        {t("CoachVoice.Input.StopFailed")}
      </Text>
    );
  } else if (problem?.kind === "unavailable") {
    line = (
      <Text size="xs" c="danger" role="alert" data-testid="coach-voice-input-failed">
        {t("CoachVoice.Input.Unavailable", { reason: problem.message })}
      </Text>
    );
  } else if (problem?.kind === "noHelper") {
    line = (
      <Text size="xs" c="dimmed" data-testid="coach-voice-input-no-helper">
        {t("CoachVoice.NoHelperForSystem")}
      </Text>
    );
  } else if (problem?.kind === "needsDownload") {
    line = (
      <SpeechDownloads
        label={t("CoachVoice.Input.NeedsDownload")}
        entries={problem.entries}
        // Everything there now: the problem goes; the next click records.
        onReady={() => store.set(voiceInputProblemAtom, null)}
        testId="coach-voice-input-downloads"
      />
    );
  }

  return {
    control: { button, status: line, active: status.kind !== "idle", stop },
    askedByVoice: () => spokenDraft.current,
    cancel: () => cancelVoiceInput(store),
  };
}
