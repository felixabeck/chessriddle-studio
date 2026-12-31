import {
  Alert,
  Button,
  Divider,
  Group,
  MultiSelect,
  Paper,
  Select,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { ChevronDown, ChevronUp, Info, Plus, Trash2, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingActivity, TrainingPlan } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { DialogSaveAlert } from "@/components/common/DialogSaveAlert";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import {
  isCoachProposalSuggestion,
  type PlanAreaDraftRow,
  type PlanAreaFieldError,
  type PlanEditorSuggestion,
  type PlanQuestionDraftRow,
  type PlanQuestionFieldError,
  storedAreasMissingFrom,
  TRAINING_MAX_AREA_NAME_CHARS,
  TRAINING_MAX_AREAS,
  TRAINING_MAX_REVIEW_QUESTION_CHARS,
  TRAINING_MAX_REVIEW_QUESTIONS,
  TRAINING_MAX_WEEKLY_TARGET_MINUTES,
  type TrainingPlanDraftErrors,
  validateTrainingPlanDraft,
  withStoredAreaIds,
} from "@/utils/coach/training";
import { activityLabel, TRAINING_ACTIVITIES } from "@/utils/coach/trainingActivity";
import { editBaseOf, isEditConflict } from "./editBase";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { weekdaySelectOptions } from "./trainingFormat";

const EMPTY_ERRORS: TrainingPlanDraftErrors = {
  areaByKey: {},
  weeklyQuestionByKey: {},
  monthlyQuestionByKey: {},
};

function formatAreaNameError(
  t: ReturnType<typeof useTranslation>["t"],
  code: PlanAreaFieldError["name"],
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "nameRequired":
      return t("Coach.Training.Validation.AreaNameRequired");
    case "nameTooLong":
      return t("Coach.Training.Validation.AreaNameTooLong", { max: TRAINING_MAX_AREA_NAME_CHARS });
    case "nameControlChars":
      return t("Coach.Notebook.Validation.SingleLineOnly");
    case "nameDuplicate":
      return t("Coach.Training.Validation.AreaNameDuplicate");
  }
}

function formatTargetError(
  t: ReturnType<typeof useTranslation>["t"],
  code: PlanAreaFieldError["weeklyTarget"],
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "targetInvalid":
      return t("Coach.Training.Validation.WholeNumber");
    case "targetOutOfRange":
      return t("Coach.Training.Validation.TargetOutOfRange", {
        max: TRAINING_MAX_WEEKLY_TARGET_MINUTES,
      });
  }
}

function formatQuestionError(
  t: ReturnType<typeof useTranslation>["t"],
  code: PlanQuestionFieldError | undefined,
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "questionRequired":
      return t("Coach.Training.Validation.QuestionRequired");
    case "questionTooLong":
      return t("Coach.Training.Validation.QuestionTooLong", {
        max: TRAINING_MAX_REVIEW_QUESTION_CHARS,
      });
    case "questionControlChars":
      return t("Coach.Notebook.Validation.SingleLineOnly");
  }
}

function QuestionListEditor({
  heading,
  rows,
  errorsByKey,
  addTestId,
  inputTestId,
  inputLabel,
  submitting,
  onAdd,
  onChange,
  onMove,
  onRemove,
}: {
  heading: string;
  rows: PlanQuestionDraftRow[];
  errorsByKey: Record<string, PlanQuestionFieldError>;
  addTestId: string;
  inputTestId: string;
  inputLabel: (index: number) => string;
  submitting: boolean;
  onAdd: () => void;
  onChange: (key: string, value: string) => void;
  onMove: (index: number, delta: -1 | 1) => void;
  onRemove: (key: string) => void;
}) {
  const { t } = useTranslation();

  return (
    <Stack gap="xs">
      <Group justify="space-between" align="center" wrap="wrap">
        <Text size="sm" fw={600}>
          {heading}
        </Text>
        <Button
          size="xs"
          variant="default"
          leftSection={<Plus size="0.875rem" strokeWidth={2} aria-hidden />}
          disabled={submitting || rows.length >= TRAINING_MAX_REVIEW_QUESTIONS}
          onClick={onAdd}
          data-testid={addTestId}
        >
          {t("Coach.Training.PlanDialog.AddQuestion")}
        </Button>
      </Group>

      {rows.map((row, index) => (
        <Group key={row.key} align="flex-start" gap="xs" wrap="nowrap">
          <TextInput
            style={{ flex: 1 }}
            aria-label={inputLabel(index)}
            value={row.text}
            onChange={(event) => onChange(row.key, event.currentTarget.value)}
            error={formatQuestionError(t, errorsByKey[row.key])}
            disabled={submitting}
            data-testid={inputTestId}
          />
          <Group gap={4} mt={4}>
            <IconAction
              variant="subtle"
              size="sm"
              label={t("Coach.Training.Action.MoveUp")}
              disabled={submitting || index === 0}
              onClick={() => onMove(index, -1)}
            >
              <ChevronUp size="0.875rem" strokeWidth={2} aria-hidden />
            </IconAction>
            <IconAction
              variant="subtle"
              size="sm"
              label={t("Coach.Training.Action.MoveDown")}
              disabled={submitting || index === rows.length - 1}
              onClick={() => onMove(index, 1)}
            >
              <ChevronDown size="0.875rem" strokeWidth={2} aria-hidden />
            </IconAction>
            <IconAction
              variant="subtle"
              color="danger"
              size="sm"
              label={t("Coach.Training.Action.RemoveQuestion")}
              disabled={submitting}
              onClick={() => onRemove(row.key)}
            >
              <Trash2 size="0.875rem" strokeWidth={2} aria-hidden />
            </IconAction>
          </Group>
        </Group>
      ))}
    </Stack>
  );
}

function serializePlanDraft(fields: {
  goal: string;
  note: string;
  firstWeekday: number;
  areas: readonly PlanAreaDraftRow[];
  weeklyQuestions: readonly PlanQuestionDraftRow[];
  monthlyQuestions: readonly PlanQuestionDraftRow[];
}): string {
  return JSON.stringify({
    goal: fields.goal,
    note: fields.note,
    firstWeekday: fields.firstWeekday,
    areas: fields.areas.map((a) => [a.id, a.name, a.weeklyTargetText, a.activities]),
    weeklyQuestions: fields.weeklyQuestions.map((q) => q.text),
    monthlyQuestions: fields.monthlyQuestions.map((q) => q.text),
  });
}

export function TrainingPlanDialog({
  opened,
  initialPlan,
  suggestion,
  onDirtyChange,
  onClose,
  onSaved,
}: {
  opened: boolean;
  initialPlan: TrainingPlan | null;
  suggestion: PlanEditorSuggestion | null;
  onDirtyChange?: (dirty: boolean) => void;
  onClose: () => void;
  onSaved: (saved: TrainingPlan) => void;
}) {
  const { t } = useTranslation();
  const nextRowKeyRef = useRef(1);
  const makeKey = (prefix: string) => `${prefix}-${nextRowKeyRef.current++}`;

  const [goal, setGoal] = useState("");
  const [note, setNote] = useState("");
  const [firstWeekday, setFirstWeekday] = useState<number>(1);
  const [areas, setAreas] = useState<PlanAreaDraftRow[]>([]);
  const [weeklyQuestions, setWeeklyQuestions] = useState<PlanQuestionDraftRow[]>([]);
  const [monthlyQuestions, setMonthlyQuestions] = useState<PlanQuestionDraftRow[]>([]);
  const [fieldErrors, setFieldErrors] = useState<TrainingPlanDraftErrors>(EMPTY_ERRORS);
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  // The `updatedAt` of the stored plan when the form was filled (`null`: there was none), and
  // whether the next save replaces a change made since then (see `editBaseOf`).
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<number | null>(null);
  const [replaceChange, setReplaceChange] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const openedRef = useRef(opened);
  openedRef.current = opened;
  const { changed, markFilled } = useFilledDraft(
    serializePlanDraft({ goal, note, firstWeekday, areas, weeklyQuestions, monthlyQuestions }),
  );
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed,
    onClose,
    testId: "training-plan-discard",
  });

  useEffect(() => {
    if (!opened) {
      // What was given up is no change of the next opening, not even until its fill.
      markFilled();
      return;
    }
    const source = isCoachProposalSuggestion(suggestion)
      ? {
          goal: suggestion.goal,
          note: suggestion.note,
          firstWeekday: suggestion.firstWeekday,
          areas: suggestion.areas,
          weeklyQuestions: suggestion.weeklyQuestions,
          monthlyQuestions: suggestion.monthlyQuestions,
        }
      : suggestion
        ? {
            goal: "",
            note: suggestion.note,
            firstWeekday: 1,
            areas: suggestion.areas.map((a) => ({
              id: null,
              name: a.name,
              weeklyTargetMinutes: a.weeklyTargetMinutes,
              activities: a.activities,
            })),
            weeklyQuestions: suggestion.weeklyQuestions,
            monthlyQuestions: suggestion.monthlyQuestions,
          }
        : initialPlan
          ? {
              goal: initialPlan.goal,
              note: initialPlan.note,
              firstWeekday: initialPlan.firstWeekday,
              areas: initialPlan.areas,
              weeklyQuestions: initialPlan.weeklyQuestions.map((q) => q.text),
              monthlyQuestions: initialPlan.monthlyQuestions.map((q) => q.text),
            }
          : {
              goal: "",
              note: "",
              firstWeekday: 1,
              areas: [] as Array<{
                id: string | null;
                name: string;
                weeklyTargetMinutes: number | null;
                activities: TrainingActivity[];
              }>,
              weeklyQuestions: [] as string[],
              monthlyQuestions: [] as string[],
            };

    const nextAreas: PlanAreaDraftRow[] = source.areas.map((a) => ({
      key: makeKey("area"),
      id: a.id,
      name: a.name,
      weeklyTargetText: a.weeklyTargetMinutes === null ? "" : String(a.weeklyTargetMinutes),
      activities: a.activities,
    }));
    const nextWeeklyQuestions: PlanQuestionDraftRow[] = source.weeklyQuestions.map((text) => ({
      key: makeKey("wq"),
      text,
    }));
    const nextMonthlyQuestions: PlanQuestionDraftRow[] = source.monthlyQuestions.map((text) => ({
      key: makeKey("mq"),
      text,
    }));

    setGoal(source.goal);
    setNote(source.note);
    setFirstWeekday(source.firstWeekday);
    setAreas(nextAreas);
    setWeeklyQuestions(nextWeeklyQuestions);
    setMonthlyQuestions(nextMonthlyQuestions);
    setFieldErrors(EMPTY_ERRORS);
    setSubmitError(null);
    setLoadedUpdatedAt(initialPlan?.updatedAt ?? null);
    setReplaceChange(false);
    setSubmitting(false);
    markFilled();
  }, [opened, initialPlan, suggestion, markFilled]);

  useEffect(() => {
    onDirtyChange?.(opened && changed);
  }, [opened, changed, onDirtyChange]);

  const moveRow = <T,>(list: T[], index: number, delta: -1 | 1): T[] => {
    const target = index + delta;
    if (target < 0 || target >= list.length) return list;
    const copy = [...list];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    return copy;
  };

  const handleSave = async () => {
    const prepared = validateTrainingPlanDraft({
      goal,
      note,
      firstWeekday,
      areas,
      weeklyQuestions,
      monthlyQuestions,
    });
    setFieldErrors(prepared.errors);
    setSubmitError(null);
    if (prepared.hasErrors) {
      return;
    }

    setSubmitting(true);
    try {
      const saved = await tauri.notebookSaveTrainingPlan(
        {
          goal,
          note,
          firstWeekday,
          areas: withStoredAreaIds(areas, initialPlan).map((row) => ({
            id: row.id,
            name: row.name.trim(),
            weeklyTargetMinutes: prepared.parsedTargetsByKey[row.key] ?? null,
            activities: row.activities,
          })),
          weeklyQuestions: weeklyQuestions.map((row) => row.text.trim()),
          monthlyQuestions: monthlyQuestions.map((row) => row.text.trim()),
        },
        editBaseOf(loadedUpdatedAt, replaceChange),
      );
      if (!openedRef.current) return;
      onSaved(saved);
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
      if (isEditConflict(code)) setReplaceChange(true);
      if (code !== "cancelled") {
        setSubmitError(code);
      }
    } finally {
      if (openedRef.current) {
        setSubmitting(false);
      }
    }
  };

  // What saving would remove. The Coach proposal's banner names the areas the proposal left out; the
  // notice under the list names the ones the player removed.
  const missingAreas = storedAreasMissingFrom(areas, initialPlan);
  const leftOutNames = isCoachProposalSuggestion(suggestion) ? suggestion.leftOutAreaNames : [];
  const leftOutAreas = missingAreas.filter((area) => leftOutNames.includes(area.name));
  // An unchanged form removed nothing: before the first fill its list is still empty.
  const removedAreas = changed
    ? missingAreas.filter((area) => !leftOutNames.includes(area.name))
    : [];

  const goalError =
    fieldErrors.goal === "goalTooLarge"
      ? t("Coach.Training.Validation.GoalTooLarge")
      : fieldErrors.goal === "goalInvalid"
        ? t("Coach.Notebook.Validation.BodyInvalid")
        : undefined;

  const noteError =
    fieldErrors.note === "noteTooLarge"
      ? t("Coach.Training.Validation.NoteTooLarge")
      : fieldErrors.note === "noteInvalid"
        ? t("Coach.Notebook.Validation.BodyInvalid")
        : undefined;

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        pending={submitting}
        title={
          initialPlan
            ? t("Coach.Training.PlanDialog.EditTitle")
            : t("Coach.Training.PlanDialog.CreateTitle")
        }
        size="lg"
        centered
      >
        <Stack gap="md" data-testid="training-plan-dialog">
          {suggestion && (
            <Alert
              color="info"
              variant="light"
              icon={<Info size="1rem" />}
              data-testid="training-plan-suggestion-banner"
            >
              <Text size="sm">
                {isCoachProposalSuggestion(suggestion)
                  ? t("PersonalCoach.Proposal.EditorBanner")
                  : t("Coach.Training.Template.Banner", { hours: suggestion.hoursPerWeek })}
              </Text>
            </Alert>
          )}

          {leftOutAreas.length > 0 && (
            <Alert
              color="warning"
              variant="light"
              icon={<TriangleAlert size="1rem" />}
              data-testid="training-plan-left-out-areas"
            >
              <Text size="sm">
                {t("PersonalCoach.Proposal.LeftOutAreas", {
                  areas: leftOutAreas.map((area) => area.name).join(", "),
                })}
              </Text>
            </Alert>
          )}

          <Textarea
            label={t("Coach.Training.PlanDialog.GoalLabel")}
            placeholder={t("Coach.Training.PlanDialog.GoalPlaceholder")}
            value={goal}
            onChange={(event) => {
              setGoal(event.currentTarget.value);
              if (fieldErrors.goal) {
                setFieldErrors((prev) => ({ ...prev, goal: undefined }));
              }
            }}
            error={goalError}
            autosize
            minRows={2}
            maxRows={4}
            disabled={submitting}
            data-testid="training-plan-goal-input"
          />

          <Textarea
            label={t("Coach.Training.PlanDialog.NoteLabel")}
            description={t("Coach.Training.PlanDialog.NoteHint")}
            value={note}
            onChange={(event) => {
              setNote(event.currentTarget.value);
              if (fieldErrors.note) {
                setFieldErrors((prev) => ({ ...prev, note: undefined }));
              }
            }}
            error={noteError}
            autosize
            minRows={2}
            maxRows={6}
            disabled={submitting}
            data-testid="training-plan-note-input"
          />

          <Select
            label={t("Coach.Training.PlanDialog.FirstWeekdayLabel")}
            value={String(firstWeekday)}
            onChange={(val) => {
              if (val) setFirstWeekday(Number(val));
            }}
            data={weekdaySelectOptions(t)}
            allowDeselect={false}
            disabled={submitting}
            data-testid="training-plan-weekday-select"
          />

          <Divider />

          <Stack gap="xs">
            <Group justify="space-between" align="center" wrap="wrap">
              <Text size="sm" fw={600}>
                {t("Coach.Training.PlanDialog.AreasHeading")}
              </Text>
              <Button
                size="xs"
                variant="default"
                leftSection={<Plus size="0.875rem" strokeWidth={2} aria-hidden />}
                disabled={submitting || areas.length >= TRAINING_MAX_AREAS}
                onClick={() =>
                  setAreas((prev) => [
                    ...prev,
                    {
                      key: makeKey("area"),
                      id: null,
                      name: "",
                      weeklyTargetText: "",
                      activities: [],
                    },
                  ])
                }
                data-testid="training-plan-add-area"
              >
                {t("Coach.Training.PlanDialog.AddArea")}
              </Button>
            </Group>

            {fieldErrors.areasCount && (
              <Text size="xs" c="danger">
                {t("Coach.Training.Validation.TooManyAreas", { max: TRAINING_MAX_AREAS })}
              </Text>
            )}

            {areas.length === 0 ? (
              <Text size="xs" c="dimmed">
                {t("Coach.Training.PlanDialog.NoAreasHint")}
              </Text>
            ) : (
              <Stack gap="xs">
                {areas.map((row, index) => {
                  const rowErr = fieldErrors.areaByKey[row.key];
                  return (
                    <Paper
                      key={row.key}
                      variant="inset"
                      withBorder
                      p="xs"
                      radius="md"
                      data-testid="training-plan-area-row"
                    >
                      <Group align="flex-start" gap="xs" wrap="wrap">
                        <TextInput
                          style={{ flex: "1 1 11rem" }}
                          label={t("Coach.Training.PlanDialog.AreaNameLabel")}
                          value={row.name}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            setAreas((prev) =>
                              prev.map((item) =>
                                item.key === row.key ? { ...item, name: value } : item,
                              ),
                            );
                            if (fieldErrors.areaByKey[row.key]?.name) {
                              setFieldErrors((prev) => ({
                                ...prev,
                                areaByKey: {
                                  ...prev.areaByKey,
                                  [row.key]: { ...prev.areaByKey[row.key], name: undefined },
                                },
                              }));
                            }
                          }}
                          error={formatAreaNameError(t, rowErr?.name)}
                          disabled={submitting}
                          data-testid="training-plan-area-name"
                        />
                        <TextInput
                          style={{ width: "8rem" }}
                          label={t("Coach.Training.PlanDialog.AreaTargetLabel")}
                          placeholder={t("Coach.Training.Optional")}
                          inputMode="numeric"
                          value={row.weeklyTargetText}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            setAreas((prev) =>
                              prev.map((item) =>
                                item.key === row.key ? { ...item, weeklyTargetText: value } : item,
                              ),
                            );
                            if (fieldErrors.areaByKey[row.key]?.weeklyTarget) {
                              setFieldErrors((prev) => ({
                                ...prev,
                                areaByKey: {
                                  ...prev.areaByKey,
                                  [row.key]: {
                                    ...prev.areaByKey[row.key],
                                    weeklyTarget: undefined,
                                  },
                                },
                              }));
                            }
                          }}
                          error={formatTargetError(t, rowErr?.weeklyTarget)}
                          disabled={submitting}
                          data-testid="training-plan-area-target"
                        />
                        <Group gap={4} mt="1.5rem">
                          <IconAction
                            variant="subtle"
                            size="sm"
                            label={t("Coach.Training.Action.MoveUp")}
                            disabled={submitting || index === 0}
                            onClick={() => setAreas((prev) => moveRow(prev, index, -1))}
                          >
                            <ChevronUp size="0.875rem" strokeWidth={2} aria-hidden />
                          </IconAction>
                          <IconAction
                            variant="subtle"
                            size="sm"
                            label={t("Coach.Training.Action.MoveDown")}
                            disabled={submitting || index === areas.length - 1}
                            onClick={() => setAreas((prev) => moveRow(prev, index, 1))}
                          >
                            <ChevronDown size="0.875rem" strokeWidth={2} aria-hidden />
                          </IconAction>
                          <IconAction
                            variant="subtle"
                            color="danger"
                            size="sm"
                            label={t("Coach.Training.Action.RemoveArea")}
                            disabled={submitting}
                            onClick={() =>
                              setAreas((prev) => prev.filter((item) => item.key !== row.key))
                            }
                          >
                            <Trash2 size="0.875rem" strokeWidth={2} aria-hidden />
                          </IconAction>
                        </Group>
                      </Group>
                      <MultiSelect
                        mt="xs"
                        size="xs"
                        label={t("Coach.Training.PlanDialog.ActivitiesLabel")}
                        description={
                          index === 0 ? t("Coach.Training.PlanDialog.ActivitiesHint") : undefined
                        }
                        data={TRAINING_ACTIVITIES.map((activity) => ({
                          value: activity,
                          label: activityLabel(t, activity),
                        }))}
                        value={row.activities}
                        onChange={(chosen) => {
                          const activities = TRAINING_ACTIVITIES.filter((one) =>
                            chosen.includes(one),
                          );
                          // An activity belongs to one area: chosen here, it leaves the other.
                          setAreas((prev) =>
                            prev.map((item) => ({
                              ...item,
                              activities:
                                item.key === row.key
                                  ? activities
                                  : item.activities.filter((one) => !activities.includes(one)),
                            })),
                          );
                        }}
                        disabled={submitting}
                        data-testid="training-plan-area-activities"
                      />
                    </Paper>
                  );
                })}
              </Stack>
            )}

            {removedAreas.length > 0 && (
              <Alert
                color="warning"
                variant="light"
                icon={<TriangleAlert size="1rem" />}
                data-testid="training-plan-removed-areas"
              >
                <Text size="sm">
                  {t("Coach.Training.PlanDialog.RemovedAreas", {
                    areas: removedAreas.map((area) => area.name).join(", "),
                  })}
                </Text>
              </Alert>
            )}
          </Stack>

          <Divider />

          <QuestionListEditor
            heading={t("Coach.Training.PlanDialog.WeeklyQuestionsHeading")}
            rows={weeklyQuestions}
            errorsByKey={fieldErrors.weeklyQuestionByKey}
            addTestId="training-plan-add-weekly-question"
            inputTestId="training-plan-weekly-question-input"
            inputLabel={(index) =>
              t("Coach.Training.PlanDialog.WeeklyQuestionInputLabel", { index: index + 1 })
            }
            submitting={submitting}
            onAdd={() => setWeeklyQuestions((prev) => [...prev, { key: makeKey("wq"), text: "" }])}
            onChange={(key, value) => {
              setWeeklyQuestions((prev) =>
                prev.map((item) => (item.key === key ? { ...item, text: value } : item)),
              );
              if (fieldErrors.weeklyQuestionByKey[key]) {
                setFieldErrors((prev) => {
                  const copy = { ...prev.weeklyQuestionByKey };
                  delete copy[key];
                  return { ...prev, weeklyQuestionByKey: copy };
                });
              }
            }}
            onMove={(index, delta) => setWeeklyQuestions((prev) => moveRow(prev, index, delta))}
            onRemove={(key) =>
              setWeeklyQuestions((prev) => prev.filter((item) => item.key !== key))
            }
          />

          <Divider />

          <QuestionListEditor
            heading={t("Coach.Training.PlanDialog.MonthlyQuestionsHeading")}
            rows={monthlyQuestions}
            errorsByKey={fieldErrors.monthlyQuestionByKey}
            addTestId="training-plan-add-monthly-question"
            inputTestId="training-plan-monthly-question-input"
            inputLabel={(index) =>
              t("Coach.Training.PlanDialog.MonthlyQuestionInputLabel", { index: index + 1 })
            }
            submitting={submitting}
            onAdd={() => setMonthlyQuestions((prev) => [...prev, { key: makeKey("mq"), text: "" }])}
            onChange={(key, value) => {
              setMonthlyQuestions((prev) =>
                prev.map((item) => (item.key === key ? { ...item, text: value } : item)),
              );
              if (fieldErrors.monthlyQuestionByKey[key]) {
                setFieldErrors((prev) => {
                  const copy = { ...prev.monthlyQuestionByKey };
                  delete copy[key];
                  return { ...prev, monthlyQuestionByKey: copy };
                });
              }
            }}
            onMove={(index, delta) => setMonthlyQuestions((prev) => moveRow(prev, index, delta))}
            onRemove={(key) =>
              setMonthlyQuestions((prev) => prev.filter((item) => item.key !== key))
            }
          />

          {submitError && (
            <DialogSaveAlert testId="training-plan-dialog-error">
              {formatTrainingErrorMessage(t, submitError, "plan")}
            </DialogSaveAlert>
          )}
          <Group justify="flex-end" gap="sm" mt="xs">
            <Button variant="default" onClick={requestClose} disabled={submitting}>
              {t("Common.Cancel")}
            </Button>
            <Button
              variant="filled"
              loading={submitting}
              onClick={() => void handleSave()}
              data-testid="training-plan-save-button"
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
