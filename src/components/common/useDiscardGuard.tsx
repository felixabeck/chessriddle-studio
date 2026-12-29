import { type ReactNode, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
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
 * The guarded close of an editor in an `AppModal`: with unsaved changes it asks first, otherwise it
 * closes. Give `requestClose` to the modal and to Cancel, and render `question` beside the modal,
 * not in it, so that keys pressed in the question do not reach the form. A successful save calls
 * `onClose` itself.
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
  const [asking, setAsking] = useState<{ then: (() => void) | null } | null>(null);
  // An editor its owner closed takes the question with it.
  if (!opened && asking) setAsking(null);

  const request = (then: (() => void) | null) => {
    if (changed) {
      setAsking({ then });
      return;
    }
    onClose();
    then?.();
  };

  return {
    requestClose: () => request(null),
    requestLeave: request,
    question: (
      <DiscardQuestion
        opened={opened && asking !== null}
        title={t("Coach.Notebook.GameNote.DiscardConfirm")}
        keepLabel={t("Coach.Notebook.GameNote.KeepEditing")}
        confirmLabel={t("Coach.Notebook.GameNote.Discard")}
        testId={testId}
        onKeep={() => setAsking(null)}
        onDiscard={() => {
          setAsking(null);
          onClose();
          asking?.then?.();
        }}
      />
    ),
  };
}
