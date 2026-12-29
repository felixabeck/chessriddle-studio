import { Button, Group, Select, Stack, Text, Textarea } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useTranslation } from "react-i18next";
import type { MistakeCategory, NotebookError, PracticeAttemptNote } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { getDefaultMistakeCategoryNames } from "@/components/coach/mistakeCategoryNames";
import { editBaseOf, isEditConflict } from "@/components/coach/editBase";
import { formatNotebookErrorMessage } from "@/components/coach/notebookErrorText";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { type CoachAttempt, chessRiddleTrainingSessions } from "@/state/chessRiddleTraining";
import { trainingHotkeyOptions } from "./trainingHotkeys";

/** The longest note (`MAX_NOTE_CHARS` in `practice_sessions.rs`). */
const MAX_NOTE_CHARS = 500;

/** Opens the note of the shown verdict. */
export const TRAINING_NOTE_KEY = "n";
/** Saves the open note, so that a note needs no mouse: Ctrl, or Cmd on a Mac, with Enter. */
export const TRAINING_NOTE_SAVE_KEYS = "meta+Enter";

/**
 * The player's note about the judged puzzle. "What happened?" after a wrong one: in their own
 * words, or with a kind of mistake from the notebook, why it went wrong. A solved one takes words
 * alone, such as that it was a guess. Saving sends nothing: the Coach reads the note when the
 * player asks it about the training. So it stands beside "Feedback from the Coach", and it is
 * asked for only where the player wants that (`askPuzzleNoteAtom`).
 */
export default function TrainingNote({ id, attempt }: { id: string; attempt: CoachAttempt }) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  useHotkeys(TRAINING_NOTE_KEY, () => setOpened(true), trainingHotkeyOptions());
  return (
    <>
      <Button
        variant="light"
        size="xs"
        onClick={() => setOpened(true)}
        aria-keyshortcuts={TRAINING_NOTE_KEY}
        data-training-note
      >
        {attempt.note
          ? t("Training.Note.Edit")
          : attempt.solved
            ? t("Training.Note.Add")
            : t("Training.Note.Title")}
      </Button>
      {opened && <TrainingNoteDialog id={id} attempt={attempt} onClose={() => setOpened(false)} />}
    </>
  );
}

export function TrainingNoteDialog({
  id,
  attempt,
  onClose,
  onGoOn,
}: {
  id: string;
  attempt: CoachAttempt;
  onClose: () => void;
  /**
   * Set when Next opened the dialog: saving and Skip both go on. Removing the note or closing the
   * dialog any other way stays at the puzzle.
   */
  onGoOn?: () => void;
}) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const [categories, setCategories] = useState<MistakeCategory[] | "failed">([]);
  const [category, setCategory] = useState(attempt.note?.category ?? null);
  const [text, setText] = useState(attempt.note?.text ?? "");
  // The stored note's `updatedAt`, null without one, and undefined until it was read.
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<number | null>();
  const [replaceChange, setReplaceChange] = useState(false);
  // The stored note a save was refused for.
  const [newer, setNewer] = useState<PracticeAttemptNote | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<NotebookError | null>(null);
  const { changed, markFilled } = useFilledDraft(JSON.stringify([category, text]));
  const { requestClose, question } = useDiscardGuard({
    opened: true,
    changed,
    onClose,
    testId: "training-note-discard",
  });
  const { solved, session, number } = attempt;
  // A save that ends after the dialog is gone, such as after a tab switch, must not go on.
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The Coach may have written the note since this tab showed it, so the dialog opens the stored
  // one and saves nothing before it has.
  useEffect(() => {
    let current = true;
    tauri.coachPracticeAttemptNoteRead(session, number).then(
      (stored) => {
        if (!current) return;
        setCategory(stored?.note.category ?? null);
        setText(stored?.note.text ?? "");
        setLoadedUpdatedAt(stored?.updatedAt ?? null);
        markFilled();
        chessRiddleTrainingSessions.noted(id, { session, number }, stored?.note ?? null);
      },
      (cause) => current && setError(notebookErrorCode(cause)),
    );
    return () => {
      current = false;
    };
  }, [id, session, number, markFilled]);
  useEffect(() => {
    if (solved) return;
    let current = true;
    tauri.notebookListMistakeCategories(getDefaultMistakeCategoryNames(tRef.current)).then(
      (listed) => current && setCategories(listed),
      () => current && setCategories("failed"),
    );
    return () => {
      current = false;
    };
  }, [solved]);
  const pending = saving || loadedUpdatedAt === undefined;
  const names = categories === "failed" ? [] : categories.map(({ name }) => name);
  // The note keeps the name it was written with, also after the notebook renamed the kind.
  if (category !== null && !names.includes(category)) names.unshift(category);
  const empty = category === null && text.trim() === "";
  const save = async (note: PracticeAttemptNote | null) => {
    if (loadedUpdatedAt === undefined) return;
    setSaving(true);
    setError(null);
    try {
      const base = editBaseOf(loadedUpdatedAt, replaceChange);
      await tauri.coachPracticeAttemptNote(session, number, note, base);
      chessRiddleTrainingSessions.noted(id, attempt, note);
      if (!mounted.current) return;
      onClose();
      if (note) onGoOn?.();
    } catch (cause) {
      const code = notebookErrorCode(cause);
      if (isEditConflict(code)) {
        // Shown beside the player's words, so that the next save replaces it knowingly. While it
        // cannot be read, the next save is refused again.
        try {
          const stored = await tauri.coachPracticeAttemptNoteRead(session, number);
          setNewer(stored?.note ?? null);
          setReplaceChange(true);
        } catch (unread) {
          setError(notebookErrorCode(unread));
          setSaving(false);
          return;
        }
      }
      setError(code);
      setSaving(false);
    }
  };
  // A pasted tab or another control character is a space; the store takes line breaks only.
  const saveShown = () => void save({ category, text: text.replace(/[^\P{Cc}\n]/gu, " ").trim() });
  return (
    <>
      <AppModal
        opened
        onClose={requestClose}
        pending={saving}
        title={solved ? t("Training.Note.Add") : t("Training.Note.Title")}
      >
        <Stack
          data-training-note-dialog
          onKeyDown={(event) => {
            if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey) || event.repeat) return;
            event.preventDefault();
            if (!empty && !pending) saveShown();
          }}
        >
          <Text size="sm" c="dimmed">
            {t("Training.Note.Intro")}
          </Text>
          {categories === "failed" && (
            <Text size="sm" c="warning" role="status">
              {t("Training.Note.CategoriesFailed")}
            </Text>
          )}
          {!solved && (
            <Select
              label={t("Training.Note.Category")}
              placeholder={t("Coach.Notebook.GameNote.NoCategory")}
              data={names}
              value={category}
              onChange={setCategory}
              clearable
              disabled={pending}
            />
          )}
          <Textarea
            data-autofocus
            label={t("Training.Note.Text")}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
            maxLength={MAX_NOTE_CHARS}
            autosize
            minRows={3}
            maxRows={8}
            disabled={saving}
            // Not disabled while the note loads, which would take the focus from the field.
            readOnly={pending}
          />
          {error && (
            <Text size="sm" c="danger" role="alert">
              {error === "notFound"
                ? t("Training.Note.Gone")
                : formatNotebookErrorMessage(t, error)}
            </Text>
          )}
          {error && isEditConflict(error) && newer && (
            <Text size="sm" data-training-note-newer>
              {[newer.category, newer.text].filter(Boolean).join(": ")}
            </Text>
          )}
          <Group justify="flex-end">
            {attempt.note && (
              <Button
                variant="subtle"
                color="danger"
                disabled={pending}
                onClick={() => void save(null)}
              >
                {t("Training.Note.Remove")}
              </Button>
            )}
            <Button
              variant="default"
              disabled={saving}
              onClick={() => {
                // Skip says itself that nothing is written.
                if (!onGoOn) return requestClose();
                onClose();
                onGoOn();
              }}
            >
              {onGoOn ? t("TrainingRun.Skip") : t("Common.Cancel")}
            </Button>
            <Button
              loading={saving}
              disabled={empty || pending}
              aria-keyshortcuts="Control+Enter Meta+Enter"
              onClick={saveShown}
            >
              {t("Common.Save")}
            </Button>
          </Group>
        </Stack>
      </AppModal>
      {question}
    </>
  );
}
