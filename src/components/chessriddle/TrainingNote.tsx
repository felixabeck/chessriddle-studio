import { Button, Group, Select, Stack, Text, Textarea } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import type { MistakeCategory, PracticeAttemptNote } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import { getDefaultMistakeCategoryNames } from "@/components/coach/mistakeCategoryNames";
import { coachErrorCode } from "@/platform/coach";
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
 * never asked for.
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

function TrainingNoteDialog({
  id,
  attempt,
  onClose,
}: {
  id: string;
  attempt: CoachAttempt;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const tRef = useRef(t);
  tRef.current = t;
  const [categories, setCategories] = useState<MistakeCategory[] | "failed">([]);
  const [category, setCategory] = useState(attempt.note?.category ?? null);
  const [text, setText] = useState(attempt.note?.text ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"gone" | "failed" | null>(null);
  const { solved } = attempt;
  useEffect(() => {
    if (solved) return;
    let current = true;
    tauri.notebookListMistakeCategories(getDefaultMistakeCategoryNames(tRef.current)).then(
      (loaded) => current && setCategories(loaded),
      () => current && setCategories("failed"),
    );
    return () => {
      current = false;
    };
  }, [solved]);
  const names = categories === "failed" ? [] : categories.map(({ name }) => name);
  // The note keeps the name it was written with, also after the notebook renamed the kind.
  if (category !== null && !names.includes(category)) names.unshift(category);
  const empty = category === null && text.trim() === "";
  const save = async (note: PracticeAttemptNote | null) => {
    setPending(true);
    setError(null);
    try {
      await tauri.coachPracticeAttemptNote(attempt.session, attempt.number, note);
      chessRiddleTrainingSessions.noted(id, attempt, note);
      onClose();
    } catch (cause) {
      setError(coachErrorCode(cause) === "notFound" ? "gone" : "failed");
      setPending(false);
    }
  };
  const saveShown = () => void save({ category, text: text.trim() });
  return (
    <AppModal
      opened
      onClose={onClose}
      pending={pending}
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
          disabled={pending}
        />
        {error && (
          <Text size="sm" c="danger" role="alert">
            {error === "gone" ? t("Training.Note.Gone") : t("Training.Note.SaveFailed")}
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
          <Button variant="default" disabled={pending} onClick={onClose}>
            {t("Common.Cancel")}
          </Button>
          <Button
            loading={pending}
            disabled={empty}
            aria-keyshortcuts="Control+Enter Meta+Enter"
            onClick={saveShown}
          >
            {t("Common.Save")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
