import { type ReactNode, useCallback, useEffectEvent, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { registerChangedForm } from "@/state/openForms";
import { DiscardQuestion } from "./DiscardQuestion";

/**
 * Whether a form differs from what it was filled with. `draft` is the form's content as text. Call
 * `markFilled` in the same batch as the state updates that fill the form: the draft of the render
 * they lead to is the one later drafts are compared with, so a prefilled form starts unchanged.
 */
export function useFilledDraft(draft: string): { changed: boolean; markFilled: () => void } {
  const [fill, setFill] = useState(0);
  const [filled, setFilled] = useState({ fill, draft });
  // Set while rendering, so that no render compares a new filling with the one before it.
  if (filled.fill !== fill) setFilled({ fill, draft });
  const markFilled = useCallback(() => setFill((count) => count + 1), []);
  return {
    changed: filled.fill === fill && filled.draft !== draft,
    markFilled,
  };
}

/**
 * Whether the question before unsaved work is discarded is open, and what goes on after it. While
 * `unsaved`, a quit asks the same question through `ask`. Work that was saved meanwhile takes the
 * question with it. `beforeAsk` runs whenever the question is about to open.
 */
export function useDiscardState(
  unsaved: boolean,
  beforeAsk?: () => void,
): {
  asking: boolean;
  ask: (then?: () => void) => void;
  keep: () => void;
  /** Closes the question, gives the work up through `close`, and goes on with what `ask` got. */
  discard: (close: () => void) => void;
} {
  const [question, setQuestion] = useState<{ then?: () => void } | null>(null);
  if (!unsaved && question) setQuestion(null);

  const ask = (then?: () => void) => {
    beforeAsk?.();
    setQuestion({ then });
  };
  const askForQuit = useEffectEvent(ask);
  // A layout effect: `flushSync` in the quit has to find a form that its field just made changed.
  useLayoutEffect(() => {
    if (!unsaved) return;
    return registerChangedForm((then) => askForQuit(then));
  }, [unsaved]);

  return {
    asking: unsaved && question !== null,
    ask,
    keep: () => setQuestion(null),
    discard: (close) => {
      setQuestion(null);
      close();
      question?.then?.();
    },
  };
}

/**
 * The guarded close of an editor in an `AppModal`: with unsaved changes it asks first, otherwise it
 * closes. Give `requestClose` to the modal and to Cancel, and render `question` beside the modal,
 * not in it, so that keys pressed in the question do not reach the form. A successful save calls
 * `onClose` itself. Quitting the app over unsaved changes asks the same question.
 */
export function useDiscardGuard({
  opened,
  changed,
  onClose,
  testId,
}: {
  opened: boolean;
  changed: boolean;
  onClose: () => void;
  /** The question's test id (see `DiscardQuestion`). */
  testId: string;
}): {
  requestClose: () => void;
  /** Like `requestClose`, and goes on with `then` once the editor was closed. */
  requestLeave: (then: () => void) => void;
  question: ReactNode;
} {
  const { t } = useTranslation();
  // An editor its owner closed takes the question with it.
  const { asking, ask, keep, discard } = useDiscardState(opened && changed);

  const request = (then?: () => void) => {
    if (changed) {
      ask(then);
      return;
    }
    onClose();
    then?.();
  };

  return {
    requestClose: () => request(),
    requestLeave: request,
    question: (
      <DiscardQuestion
        opened={asking}
        title={t("Coach.Notebook.GameNote.DiscardConfirm")}
        keepLabel={t("Coach.Notebook.GameNote.KeepEditing")}
        confirmLabel={t("Coach.Notebook.GameNote.Discard")}
        testId={testId}
        onKeep={keep}
        onDiscard={() => discard(onClose)}
      />
    ),
  };
}
