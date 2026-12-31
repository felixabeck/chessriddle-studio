import {
  Button,
  Group,
  Pill,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import type {
  CalendarEvent,
  CalendarEventInput,
  CalendarEventKind,
  NotebookError,
} from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { DialogSaveAlert } from "@/components/common/DialogSaveAlert";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { REACHABLE_PILL_REMOVE } from "@/components/common/reachablePillRemove";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  CALENDAR_EVENT_KINDS,
  CALENDAR_MAX_EVENT_SPAN_DAYS,
  CALENDAR_MAX_LOCATION_CHARS,
  CALENDAR_MAX_TITLE_CHARS,
  type EventDraftErrors,
  keptSkippedDays,
  validateEventDraft,
} from "@/utils/coach/calendar";
import { type CalendarDate, isValidCalendarDate } from "@/utils/coach/week";
import {
  formatCalendarDate,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
} from "./coachPageState";
import { StrictCalendarDateInput } from "./StrictCalendarDateInput";
import { useEventKindLabel } from "./TrainingEventLine";
import { editBaseOf, isEditConflict } from "./editBase";
import { formatTrainingErrorMessage } from "./trainingErrors";

/** What the dialog opens with: a new date on a day, or a date to edit, opened on one of its days. */
export type EventDialogTarget =
  | { mode: "create"; day: CalendarDate }
  | { mode: "edit"; event: CalendarEvent; day: CalendarDate };

function emptyInput(day: CalendarDate): CalendarEventInput {
  return {
    kind: "tournament",
    title: "",
    startDate: day,
    endDate: day,
    startTime: null,
    endTime: null,
    location: "",
    note: "",
    repeatWeekly: false,
    repeatUntil: null,
    skippedDays: [],
  };
}

function inputOf(event: CalendarEvent): CalendarEventInput {
  return {
    kind: event.kind,
    title: event.title,
    startDate: event.startDate,
    endDate: event.endDate,
    startTime: event.startTime ?? null,
    endTime: event.endTime ?? null,
    location: event.location,
    note: event.note,
    repeatWeekly: event.repeatWeekly,
    repeatUntil: event.repeatUntil ?? null,
    skippedDays: event.skippedDays,
  };
}

/**
 * Times and the weekly repeat belong to a one-day date; a longer date drops them on save, and so
 * does a weekly date with the left-out days it no longer falls on.
 */
function normalized(input: CalendarEventInput): CalendarEventInput {
  const oneDay = input.startDate === input.endDate;
  const repeatWeekly = oneDay && input.repeatWeekly;
  const repeatUntil = repeatWeekly && input.repeatUntil ? input.repeatUntil : null;
  return {
    ...input,
    title: input.title.trim(),
    location: input.location.trim(),
    startTime: oneDay && input.startTime ? input.startTime : null,
    endTime: oneDay && input.startTime && input.endTime ? input.endTime : null,
    repeatWeekly,
    repeatUntil,
    skippedDays: keptSkippedDays({ ...input, repeatWeekly, repeatUntil }),
  };
}

/** A date field's check result as text, like the other Training dialogs' field formatters. */
function formatEventFieldError(
  t: TFunction,
  errors: EventDraftErrors,
  field: keyof EventDraftErrors,
): string | undefined {
  switch (errors[field]) {
    case undefined:
      return undefined;
    case "required":
      return t("Coach.Notebook.Validation.TitleRequired");
    case "tooLong":
      if (field === "title") {
        return t("Coach.Notebook.Validation.TitleTooLong", { max: CALENDAR_MAX_TITLE_CHARS });
      }
      if (field === "location") {
        return t("Coach.Training.Validation.LocationTooLong", {
          max: CALENDAR_MAX_LOCATION_CHARS,
        });
      }
      if (field === "endDate") {
        return t("Coach.Training.Event.Validation.TooLong", {
          days: CALENDAR_MAX_EVENT_SPAN_DAYS + 1,
        });
      }
      return t("Coach.Training.Validation.NoteTooLarge");
    case "beforeStart":
      return field === "endTime"
        ? t("Coach.Training.Event.Validation.EndTimeBeforeStart")
        : t("Coach.Training.Event.Validation.EndBeforeStart");
    case "invalid":
      return field === "startTime" || field === "endTime"
        ? t("Coach.Training.Event.Validation.TimeInvalid")
        : t("Coach.Training.Validation.DateInvalid");
    case "noWeekLeft":
      return t("Coach.Training.Event.Validation.NoWeekLeft");
  }
}

export function TrainingEventDialog({
  target,
  onClose,
  onSaved,
  onDelete,
  onStoreFatal,
}: {
  target: EventDialogTarget | null;
  onClose: () => void;
  onSaved: (event: CalendarEvent) => void;
  onDelete: (event: CalendarEvent, day: CalendarDate) => void;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { t, i18n } = useTranslation();
  const kindLabel = useEventKindLabel();
  const opened = target !== null;
  const [input, setInput] = useState<CalendarEventInput>(emptyInput("2026-01-01"));
  const [errors, setErrors] = useState<EventDraftErrors>({});
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  // Whether the next save replaces a change made since the form was filled (see `editBaseOf`).
  const [replaceChange, setReplaceChange] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** The last real date in "From", so a date typed one character at a time still moves "To". */
  const validStartRef = useRef("");

  const { changed, markFilled } = useFilledDraft(JSON.stringify(input));
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed,
    onClose,
    testId: "training-event-discard",
  });

  const openedRef = useRef(opened);
  openedRef.current = opened;
  useEffect(() => {
    return () => {
      openedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!target) return;
    const initial = target.mode === "edit" ? inputOf(target.event) : emptyInput(target.day);
    validStartRef.current = initial.startDate;
    setInput(initial);
    setErrors({});
    setSubmitError(null);
    setReplaceChange(false);
    setSubmitting(false);
    markFilled();
  }, [target, markFilled]);

  const set = <K extends keyof CalendarEventInput>(key: K, value: CalendarEventInput[K]) => {
    setInput((prev) => ({ ...prev, [key]: value }));
  };
  const oneDay = input.startDate === input.endDate;

  const handleSubmit = async () => {
    if (!target) return;
    const payload = normalized(input);
    const checked = validateEventDraft(payload);
    setErrors(checked.errors);
    setSubmitError(null);
    if (checked.hasErrors) return;
    setSubmitting(true);
    try {
      const saved =
        target.mode === "edit"
          ? await tauri.notebookUpdateEvent(
              target.event.id,
              payload,
              // The form was filled from `target.event` when the target was set.
              editBaseOf(target.event.updatedAt, replaceChange),
            )
          : await tauri.notebookCreateEvent(payload);
      if (!openedRef.current) return;
      onSaved(saved);
    } catch (cause) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(cause);
      if (code === "cancelled") return;
      if (isEditConflict(code)) setReplaceChange(true);
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal(code);
        onClose();
        return;
      }
      setSubmitError(code);
    } finally {
      if (openedRef.current) setSubmitting(false);
    }
  };

  const fieldMessage = (field: keyof EventDraftErrors) => formatEventFieldError(t, errors, field);

  const edited = target?.mode === "edit" ? target : null;
  const skippedDays = normalized(input).skippedDays;

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        pending={submitting}
        title={edited ? t("Coach.Training.Event.EditTitle") : t("Coach.Training.Action.AddEvent")}
        size="md"
        centered
      >
        <Stack gap="sm" data-testid="training-event-dialog">
          <SegmentedControl
            value={input.kind}
            onChange={(value) => set("kind", value as CalendarEventKind)}
            data={CALENDAR_EVENT_KINDS.map((kind) => ({ value: kind, label: kindLabel(kind) }))}
            disabled={submitting}
            data-testid="training-event-kind"
          />
          <TextInput
            label={t("Coach.Training.Event.TitleLabel")}
            value={input.title}
            onChange={(event) => set("title", event.currentTarget.value)}
            error={fieldMessage("title")}
            required
            data-autofocus
            disabled={submitting}
            data-testid="training-event-title-input"
          />
          <Group grow align="flex-start">
            <StrictCalendarDateInput
              label={t("Coach.Training.Event.From")}
              value={input.startDate}
              onChange={(next) => {
                // Once "From" is a real date again, a one-day date's end follows it, and so does an
                // end that would lie before it.
                const lastStart = validStartRef.current;
                const valid = isValidCalendarDate(next);
                if (valid) validStartRef.current = next;
                setInput((prev) => ({
                  ...prev,
                  startDate: next,
                  endDate:
                    valid && (prev.endDate === lastStart || prev.endDate < next)
                      ? next
                      : prev.endDate,
                }));
              }}
              error={fieldMessage("startDate")}
              required
              disabled={submitting}
              testId="training-event-start-input"
            />
            <StrictCalendarDateInput
              label={t("Coach.Training.Event.To")}
              value={input.endDate}
              onChange={(next) => set("endDate", next)}
              error={fieldMessage("endDate")}
              required
              disabled={submitting}
              testId="training-event-end-input"
            />
          </Group>
          {oneDay && (
            <Group grow align="flex-start">
              <TextInput
                label={t("Coach.Training.Event.StartTime")}
                placeholder="19:00"
                value={input.startTime ?? ""}
                onChange={(event) => set("startTime", event.currentTarget.value.trim() || null)}
                error={fieldMessage("startTime")}
                disabled={submitting}
                data-testid="training-event-start-time"
              />
              <TextInput
                label={t("Coach.Training.Event.EndTime")}
                placeholder="22:00"
                value={input.endTime ?? ""}
                onChange={(event) => set("endTime", event.currentTarget.value.trim() || null)}
                error={fieldMessage("endTime")}
                disabled={submitting || !input.startTime}
                data-testid="training-event-end-time"
              />
            </Group>
          )}
          <TextInput
            label={t("Coach.Training.Event.Location")}
            placeholder={t("Coach.Training.Optional")}
            value={input.location}
            onChange={(event) => set("location", event.currentTarget.value)}
            error={fieldMessage("location")}
            disabled={submitting}
            data-testid="training-event-location-input"
          />
          <Textarea
            label={t("Coach.Training.MaterialDialog.NoteLabel")}
            placeholder={t("Coach.Training.Optional")}
            value={input.note}
            onChange={(event) => set("note", event.currentTarget.value)}
            error={fieldMessage("note")}
            autosize
            minRows={2}
            maxRows={5}
            disabled={submitting}
            data-testid="training-event-note-input"
          />
          {oneDay && (
            <Group gap="sm" align="flex-end">
              <Switch
                label={t("Coach.Training.Event.RepeatsWeekly")}
                checked={input.repeatWeekly}
                onChange={(event) => set("repeatWeekly", event.currentTarget.checked)}
                disabled={submitting}
                data-testid="training-event-repeat-switch"
              />
              {input.repeatWeekly && (
                <StrictCalendarDateInput
                  label={t("Coach.Training.Task.Until")}
                  value={input.repeatUntil ?? ""}
                  onChange={(next) => set("repeatUntil", next || null)}
                  error={fieldMessage("repeatUntil")}
                  clearable
                  disabled={submitting}
                  testId="training-event-until-input"
                />
              )}
            </Group>
          )}
          {skippedDays.length > 0 && (
            <Stack gap={4} data-testid="training-event-skipped-weeks">
              <Text size="sm" fw={500}>
                {t("Coach.Training.Event.SkippedWeeks")}
              </Text>
              <Pill.Group aria-label={t("Coach.Training.Event.SkippedWeeks")}>
                {skippedDays.map((day) => {
                  const label = formatCalendarDate(day, i18n?.language);
                  return (
                    <Pill
                      key={day}
                      withRemoveButton
                      disabled={submitting}
                      onRemove={() =>
                        set(
                          "skippedDays",
                          input.skippedDays.filter((skipped) => skipped !== day),
                        )
                      }
                      removeButtonProps={{
                        ...REACHABLE_PILL_REMOVE,
                        "aria-label": t("Coach.Training.Event.RestoreWeek", { day: label }),
                      }}
                    >
                      {label}
                    </Pill>
                  );
                })}
              </Pill.Group>
            </Stack>
          )}
          <Text size="xs" c="dimmed" data-testid="training-event-google-note">
            {t("Coach.Training.Event.GoogleNote")}
            {skippedDays.length > 0 && ` ${t("Coach.Training.Event.GoogleEveryWeek")}`}
          </Text>
          {submitError && (
            <DialogSaveAlert testId="training-event-dialog-error">
              {formatTrainingErrorMessage(t, submitError, "events")}
            </DialogSaveAlert>
          )}
          <Group justify="space-between" gap="sm" mt="xs">
            {edited ? (
              <Button
                variant="subtle"
                color="danger"
                onClick={() => onDelete(edited.event, edited.day)}
                disabled={submitting}
                data-testid="training-event-delete"
              >
                {t("Common.Delete")}
              </Button>
            ) : (
              <span />
            )}
            <Group gap="sm">
              <Button variant="default" onClick={requestClose} disabled={submitting}>
                {t("Common.Cancel")}
              </Button>
              <Button
                variant="filled"
                loading={submitting}
                onClick={() => void handleSubmit()}
                data-testid="training-event-save-button"
              >
                {t("Common.Save")}
              </Button>
            </Group>
          </Group>
        </Stack>
      </AppModal>
      {question}
    </>
  );
}
