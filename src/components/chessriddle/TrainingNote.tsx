import { Button, Group, Select, Stack, Text, Textarea } from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { MistakeCategory, PracticeAttemptNote } from "@/bindings";
import AppModal from "@/components/common/AppModal";
import { getDefaultMistakeCategoryNames } from "@/components/coach/mistakeCategoryNames";
import { coachErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { type CoachAttempt, chessRiddleTrainingSessions } from "@/state/chessRiddleTraining";

/** The longest note (`MAX_NOTE_CHARS` in `practice_sessions.rs`). */
const MAX_NOTE_CHARS = 500;

/**
 * "What happened?" after a wrong verdict: the player may say in their own words, or with a kind of
 * mistake from the notebook, why the puzzle went wrong. Only the Coach reads it, so it stands
 * beside "Feedback from the Coach", and it is never asked for.
 */
export default function TrainingNote({ id, attempt }: { id: string; attempt: CoachAttempt }) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState(false);
  return (
    <>
      <Button variant="light" size="xs" onClick={() => setOpened(true)} data-training-note>
        {attempt.note ? t("Training.Note.Edit") : t("Training.Note.Title")}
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
  useEffect(() => {
    let current = true;
    tauri.notebookListMistakeCategories(getDefaultMistakeCategoryNames(tRef.current)).then(
      (loaded) => current && setCategories(loaded),
      () => current && setCategories("failed"),
    );
    return () => {
      current = false;
    };
  }, []);
  const names = categories === "failed" ? [] : categories.map(({ name }) => name);
  // The note keeps the name it was written with, also after the notebook renamed the kind.
  if (category !== null && !names.includes(category)) names.unshift(category);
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
  return (
    <AppModal opened onClose={onClose} pending={pending} title={t("Training.Note.Title")}>
      <Stack data-training-note-dialog>
        <Text size="sm" c="dimmed">
          {t("Training.Note.Intro")}
        </Text>
        {categories === "failed" && (
          <Text size="sm" c="warning" role="status">
            {t("Training.Note.CategoriesFailed")}
          </Text>
        )}
        <Select
          label={t("Training.Note.Category")}
          placeholder={t("Coach.Notebook.GameNote.NoCategory")}
          data={names}
          value={category}
          onChange={setCategory}
          clearable
          disabled={pending}
        />
        <Textarea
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
            disabled={category === null && text.trim() === ""}
            onClick={() => void save({ category, text: text.trim() })}
          >
            {t("Common.Save")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
