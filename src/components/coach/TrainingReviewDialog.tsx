import { useAtomValue, useStore } from "jotai";
import { noteTimeClassesAtom } from "@/state/atoms";
import {
  Alert,
  Button,
  Group,
  Loader,
  Paper,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { AlertCircle, Plus, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  NotebookError,
  TrainingPlan,
  TrainingReview,
  TrainingReviewPeriodKind,
} from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { DialogSaveAlert } from "@/components/common/DialogSaveAlert";
import { useDiscardGuard, useFilledDraft } from "@/components/common/useDiscardGuard";
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { updateTrainingLog } from "@/state/trainingLogPasses";
import {
  buildRatingHistoryByLabel,
  parseTrainingReviewFacts,
  type ReviewAnswerDraftRow,
  type ReviewAnswerFieldError,
  type ReviewFactsGameNotesBlock,
  type ReviewFactsOwnGamesBlock,
  type ReviewFactsTrainingBlock,
  type ReviewRatingDraftRow,
  type ReviewRatingFieldError,
  serializeTrainingReviewFacts,
  TRAINING_MAX_REVIEW_RATING_LABEL_CHARS,
  TRAINING_MAX_REVIEW_RATING_LINES,
  TRAINING_MAX_REVIEW_RATING_VALUE,
  type TrainingReviewDraftErrors,
  type TrainingReviewFactsDocument,
  type TrainingReviewOffer,
  validateTrainingReviewDraft,
} from "@/utils/coach/trainingReview";
import {
  fillReviewFacts,
  loadTrainingReviewFactBlocks,
  type TrainingReviewFactBlocks,
} from "@/utils/coach/trainingReviewFacts";
import { CoachTrendPlot } from "./CoachMarks";
import classes from "./CoachPage.module.css";
import { formatCalendarDateRange } from "./coachPageState";
import { editBaseOf, isEditConflict } from "./editBase";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { type FactBlockState, TrainingReviewFactsView } from "./TrainingReviewFactsView";

export type TrainingReviewDialogTarget =
  | { mode: "create"; offer: TrainingReviewOffer }
  | { mode: "edit"; reviewId: string };

function formatAnswerFieldError(
  t: ReturnType<typeof useTranslation>["t"],
  code: ReviewAnswerFieldError | undefined,
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "answerTooLarge":
      return t("Coach.Training.Validation.TextTooLong");
    case "answerInvalid":
      return t("Coach.Notebook.Validation.BodyInvalid");
  }
}

function formatRatingLabelError(
  t: ReturnType<typeof useTranslation>["t"],
  code: ReviewRatingFieldError["label"],
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "labelRequired":
      return t("Coach.Training.Validation.RatingLabelRequired");
    case "labelTooLong":
      return t("Coach.Training.Validation.KindTooLong", {
        max: TRAINING_MAX_REVIEW_RATING_LABEL_CHARS,
      });
    case "labelControlChars":
      return t("Coach.Notebook.Validation.SingleLineOnly");
  }
}

function formatRatingValueError(
  t: ReturnType<typeof useTranslation>["t"],
  code: ReviewRatingFieldError["value"],
): string | undefined {
  if (!code) return undefined;
  switch (code) {
    case "valueInvalid":
      return t("Coach.Training.Validation.WholeNumber");
    case "valueOutOfRange":
      return t("Coach.Training.Validation.RatingOutOfRange", {
        max: TRAINING_MAX_REVIEW_RATING_VALUE,
      });
  }
}

export function TrainingReviewDialog({
  target,
  onClose,
  onSaved,
}: {
  target: TrainingReviewDialogTarget | null;
  onClose: () => void;
  onSaved: (saved: TrainingReview) => void;
}) {
  const { t, i18n } = useTranslation();
  const noteTimeClasses = useAtomValue(noteTimeClassesAtom);
  const atoms = useStore();
  const opened = target !== null;

  const [headerLoading, setHeaderLoading] = useState(false);
  const [headerLoaded, setHeaderLoaded] = useState(false);
  const [headerError, setHeaderError] = useState<NotebookError | null>(null);

  const [periodKind, setPeriodKind] = useState<TrainingReviewPeriodKind>("week");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [editReviewId, setEditReviewId] = useState<string | null>(null);
  // The `updatedAt` of the review being edited as loaded, and whether the next save replaces a
  // change made since then, for a new review one stored for its period (see `editBaseOf`).
  const [loadedUpdatedAt, setLoadedUpdatedAt] = useState<number | null>(null);
  const [replaceChange, setReplaceChange] = useState(false);

  const [trainingBlock, setTrainingBlock] = useState<FactBlockState<ReviewFactsTrainingBlock>>({
    status: "loading",
  });
  const [ownGamesBlock, setOwnGamesBlock] = useState<FactBlockState<ReviewFactsOwnGamesBlock>>({
    status: "loading",
  });
  const [gameNotesBlock, setGameNotesBlock] = useState<FactBlockState<ReviewFactsGameNotesBlock>>({
    status: "loading",
  });
  const [storedFactsReadable, setStoredFactsReadable] = useState(true);

  const [answers, setAnswers] = useState<ReviewAnswerDraftRow[]>([]);
  const [ratings, setRatings] = useState<ReviewRatingDraftRow[]>([]);
  const [ratingHistory, setRatingHistory] = useState<Map<string, number[]>>(() => new Map());

  const [fieldErrors, setFieldErrors] = useState<TrainingReviewDraftErrors>({
    answerByKey: {},
    ratingByKey: {},
  });
  const [submitError, setSubmitError] = useState<NotebookError | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // The questions and the names of the ratings are filled in; the fact blocks are not edited.
  const { changed, markFilled } = useFilledDraft(
    JSON.stringify([
      answers.map((row) => row.answer),
      ratings.map((row) => [row.label, row.valueText]),
    ]),
  );
  // Until its load has ended the form still holds what the dialog showed before.
  const { requestClose, question } = useDiscardGuard({
    opened,
    changed: changed && headerLoaded,
    onClose,
    testId: "training-review-discard",
  });

  const nextKeyRef = useRef(0);
  const mintKey = useCallback((prefix: string) => {
    nextKeyRef.current += 1;
    return `${prefix}-${nextKeyRef.current}`;
  }, []);

  const openTokenRef = useRef(0);
  const openedRef = useRef(opened);
  openedRef.current = opened;

  useEffect(() => {
    openedRef.current = opened;
    return () => {
      openedRef.current = false;
      openTokenRef.current += 1;
    };
  }, [opened]);

  /** Shows each fact block as it arrives, unless the dialog moved on meanwhile. */
  const showFactBlocks = useCallback((blocks: TrainingReviewFactBlocks, isStale: () => boolean) => {
    void blocks.training.then((block) => {
      if (!isStale()) setTrainingBlock({ status: "ready", block });
    });
    void blocks.ownGames.then((block) => {
      if (!isStale()) setOwnGamesBlock({ status: "ready", block });
    });
    void blocks.gameNotes.then((block) => {
      if (!isStale()) setGameNotesBlock({ status: "ready", block });
    });
  }, []);

  const loadForTarget = useCallback(
    async (current: TrainingReviewDialogTarget) => {
      const token = ++openTokenRef.current;
      setHeaderLoading(true);
      setHeaderLoaded(false);
      setHeaderError(null);
      setFieldErrors({ answerByKey: {}, ratingByKey: {} });
      setSubmitError(null);
      setReplaceChange(false);
      setSubmitting(false);
      setStoredFactsReadable(true);
      setTrainingBlock({ status: "loading" });
      setOwnGamesBlock({ status: "loading" });
      setGameNotesBlock({ status: "loading" });

      const isStale = () => !openedRef.current || openTokenRef.current !== token;

      if (current.mode === "edit") {
        setEditReviewId(null);
        setLoadedUpdatedAt(null);
        setPeriodKind("week");
        setStartDate("");
        setEndDate("");
        try {
          const review = await tauri.notebookGetTrainingReview(current.reviewId);
          if (isStale()) return;

          const earlier =
            review.periodKind === "month"
              ? await tauri.notebookEarlierMonthlyRatings(review.startDate)
              : [];
          if (isStale()) return;

          setEditReviewId(review.id);
          setLoadedUpdatedAt(review.updatedAt);
          setPeriodKind(review.periodKind);
          setStartDate(review.startDate);
          setEndDate(review.endDate);

          const parsedFacts: TrainingReviewFactsDocument | null = parseTrainingReviewFacts(
            review.factsJson,
          );
          if (parsedFacts) {
            setStoredFactsReadable(true);
            setTrainingBlock({ status: "ready", block: parsedFacts.training });
            setOwnGamesBlock({ status: "ready", block: parsedFacts.ownGames });
            setGameNotesBlock({ status: "ready", block: parsedFacts.gameNotes });
          } else if (review.factsJson === null) {
            // A review the Coach saved has no facts yet (area 3): they are loaded as for a new
            // review, shown while they arrive, and stored once complete.
            setStoredFactsReadable(true);
            const planState = await tauri.notebookGetTrainingPlan();
            if (isStale()) return;
            const blocks = loadTrainingReviewFactBlocks(
              {
                periodKind: review.periodKind,
                startDate: review.startDate,
                endDate: review.endDate,
                areas: planState.plan?.areas ?? [],
                firstWeekday: planState.plan?.firstWeekday ?? 1,
                noteTimeClasses,
              },
              updateTrainingLog(atoms),
            );
            showFactBlocks(blocks, isStale);
            void fillReviewFacts(review.id, blocks);
          } else {
            setStoredFactsReadable(false);
          }

          setAnswers(
            review.answers.length > 0
              ? review.answers.map((item) => ({
                  key: mintKey("ans"),
                  question: item.question,
                  answer: item.answer,
                  ...(item.writer === "coach" ? { coachAnswer: item.answer } : {}),
                }))
              : [{ key: mintKey("ans"), question: "", answer: "" }],
          );
          setRatings(
            review.ratings.map((line) => ({
              key: mintKey("rat"),
              label: line.label,
              valueText: String(line.value),
              ...(line.writer === "coach"
                ? { coach: { label: line.label, valueText: String(line.value) } }
                : {}),
            })),
          );
          setRatingHistory(buildRatingHistoryByLabel(earlier));
          markFilled();
          setHeaderLoaded(true);
          setHeaderError(null);
        } catch (error) {
          if (isStale()) return;
          const code = notebookErrorCode(error);
          setHeaderError(code);
          setHeaderLoaded(false);
        } finally {
          if (!isStale()) {
            setHeaderLoading(false);
          }
        }
        return;
      }

      // Create mode: load plan (and earlier monthly ratings for a month) as required header loads.
      const { offer } = current;
      setEditReviewId(null);
      setPeriodKind(offer.periodKind);
      setStartDate(offer.startDate);
      setEndDate(offer.endDate);

      let loadedPlan: TrainingPlan | null = null;
      try {
        const [planState, earlier] = await Promise.all([
          tauri.notebookGetTrainingPlan(),
          offer.periodKind === "month"
            ? tauri.notebookEarlierMonthlyRatings(offer.startDate)
            : Promise.resolve([]),
        ]);
        if (isStale()) return;

        loadedPlan = planState.plan ?? null;
        const questions =
          offer.periodKind === "month"
            ? (loadedPlan?.monthlyQuestions ?? [])
            : (loadedPlan?.weeklyQuestions ?? []);

        setAnswers(
          questions.length > 0
            ? questions.map((q) => ({ key: mintKey("ans"), question: q.text, answer: "" }))
            : [{ key: mintKey("ans"), question: "", answer: "" }],
        );

        if (offer.periodKind === "month") {
          const newestEarlier = earlier[0]?.ratings ?? [];
          setRatings(
            newestEarlier.map((line) => ({
              key: mintKey("rat"),
              label: line.label,
              valueText: "",
            })),
          );
          setRatingHistory(buildRatingHistoryByLabel(earlier));
        } else {
          setRatings([]);
          setRatingHistory(new Map());
        }

        markFilled();
        setHeaderLoaded(true);
        setHeaderError(null);
        setHeaderLoading(false);
      } catch (error) {
        if (isStale()) return;
        const code = notebookErrorCode(error);
        setHeaderError(code);
        setHeaderLoaded(false);
        setHeaderLoading(false);
        return;
      }

      // Load the three fact blocks independently; each ends as ok or unavailable.
      showFactBlocks(
        loadTrainingReviewFactBlocks(
          {
            periodKind: offer.periodKind,
            startDate: offer.startDate,
            endDate: offer.endDate,
            areas: loadedPlan?.areas ?? [],
            firstWeekday: loadedPlan?.firstWeekday ?? 1,
            noteTimeClasses,
          },
          updateTrainingLog(atoms),
        ),
        isStale,
      );
    },
    [atoms, mintKey, showFactBlocks, noteTimeClasses, markFilled],
  );

  useEffect(() => {
    if (!target) {
      openTokenRef.current += 1;
      return;
    }
    void loadForTarget(target);
  }, [target, loadForTarget]);

  const isMonthly = periodKind === "month";
  const allFactsEnded =
    target?.mode === "edit" ||
    (trainingBlock.status === "ready" &&
      ownGamesBlock.status === "ready" &&
      gameNotesBlock.status === "ready");

  const canSave = headerLoaded && !headerLoading && headerError === null && allFactsEnded;

  const modalTitle = useMemo(() => {
    if (target?.mode === "edit") {
      return isMonthly
        ? t("Coach.Training.Review.EditMonthlyTitle")
        : t("Coach.Training.Review.EditWeeklyTitle");
    }
    return isMonthly
      ? t("Coach.Training.Review.MonthlyTitle")
      : t("Coach.Training.Review.WeeklyTitle");
  }, [isMonthly, t, target?.mode]);

  const handleSubmit = async () => {
    if (!canSave || !target) return;
    const prepared = validateTrainingReviewDraft({ answers, ratings, isMonthly });
    setFieldErrors(prepared.errors);
    setSubmitError(null);
    if (prepared.hasErrors) return;

    setSubmitting(true);
    try {
      if (target.mode === "edit" && editReviewId) {
        const saved = await tauri.notebookUpdateTrainingReview(
          {
            id: editReviewId,
            answers: prepared.answers,
            ratings: prepared.ratings,
          },
          editBaseOf(loadedUpdatedAt, replaceChange),
        );
        if (!openedRef.current) return;
        onSaved(saved);
        return;
      }

      if (
        trainingBlock.status !== "ready" ||
        ownGamesBlock.status !== "ready" ||
        gameNotesBlock.status !== "ready"
      ) {
        return;
      }

      const factsJson = serializeTrainingReviewFacts({
        training: trainingBlock.block,
        ownGames: ownGamesBlock.block,
        gameNotes: gameNotesBlock.block,
      });
      if (factsJson === null) {
        setSubmitError("invalidInput");
        return;
      }

      const saved = await tauri.notebookCreateTrainingReview(
        {
          periodKind,
          startDate,
          endDate,
          answers: prepared.answers,
          ratings: prepared.ratings,
          factsJson,
        },
        editBaseOf(null, replaceChange),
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

  return (
    <>
      <AppModal
        opened={opened}
        onClose={requestClose}
        pending={submitting}
        title={modalTitle}
        size="lg"
        centered
      >
        <Stack gap="md" data-testid="training-review-dialog">
          {startDate && endDate && (
            <Text
              size="sm"
              c="dimmed"
              className={classes.tabular}
              data-testid="training-review-period"
            >
              {formatCalendarDateRange(startDate, endDate, i18n?.language)}
            </Text>
          )}

          {headerError && (
            <Alert
              color="danger"
              variant="light"
              icon={<AlertCircle size="1rem" />}
              data-testid="training-review-dialog-load-error"
            >
              <Group justify="space-between" align="center" gap="sm" wrap="wrap">
                <Text size="sm">{formatTrainingErrorMessage(t, headerError, "reviews")}</Text>
                <Button
                  size="xs"
                  variant="default"
                  onClick={() => {
                    if (target) void loadForTarget(target);
                  }}
                  data-testid="training-review-dialog-retry"
                >
                  {t("Common.Retry")}
                </Button>
              </Group>
            </Alert>
          )}

          {headerLoading && !headerError && (
            <Group justify="center" py="md" data-testid="training-review-dialog-loading">
              <Loader size="sm" />
            </Group>
          )}

          {headerLoaded && !headerError && (
            <>
              {target?.mode === "edit" && !storedFactsReadable ? (
                <Paper
                  withBorder
                  variant="inset"
                  radius="md"
                  p="sm"
                  data-testid="training-review-facts-unreadable"
                >
                  <Text size="sm" c="dimmed">
                    {t("Coach.Training.Review.Facts.StoredUnreadable")}
                  </Text>
                </Paper>
              ) : (
                <TrainingReviewFactsView
                  training={trainingBlock}
                  ownGames={ownGamesBlock}
                  gameNotes={gameNotesBlock}
                />
              )}

              {isMonthly && (
                <Stack gap="xs" data-testid="training-review-ratings-section">
                  <div className={classes.sectionHeading}>
                    <Text size="sm" fw={600}>
                      {t("Coach.Training.Review.RatingsTitle")}
                    </Text>
                    <Button
                      size="xs"
                      variant="default"
                      leftSection={<Plus size="0.875rem" strokeWidth={2} aria-hidden />}
                      disabled={submitting || ratings.length >= TRAINING_MAX_REVIEW_RATING_LINES}
                      onClick={() =>
                        setRatings((prev) => [
                          ...prev,
                          { key: mintKey("rat"), label: "", valueText: "" },
                        ])
                      }
                      data-testid="training-review-add-rating"
                    >
                      {t("Coach.Training.Review.AddRating")}
                    </Button>
                  </div>

                  {fieldErrors.ratingsCount && (
                    <Text size="xs" c="danger">
                      {t("Coach.Training.Validation.MaxRatings", {
                        max: TRAINING_MAX_REVIEW_RATING_LINES,
                      })}
                    </Text>
                  )}

                  {ratings.map((row, index) => {
                    const rowError = fieldErrors.ratingByKey[row.key];
                    const earlierValues = ratingHistory.get(row.label.trim()) ?? [];
                    return (
                      <Stack
                        key={row.key}
                        gap={4}
                        className={classes.ratingRow}
                        data-testid={`training-review-rating-row-${index}`}
                      >
                        <Group gap="xs" align="flex-start" wrap="nowrap">
                          <TextInput
                            style={{ flex: 2 }}
                            label={index === 0 ? t("Coach.Training.Review.RatingLabel") : undefined}
                            aria-label={t("Coach.Training.Review.RatingLabel")}
                            placeholder={t("Coach.Training.Review.RatingLabelPlaceholder")}
                            value={row.label}
                            onChange={(event) => {
                              const nextLabel = event.currentTarget.value;
                              setRatings((prev) =>
                                prev.map((item) =>
                                  item.key === row.key ? { ...item, label: nextLabel } : item,
                                ),
                              );
                              if (rowError?.label) {
                                setFieldErrors((prev) => ({
                                  ...prev,
                                  ratingByKey: {
                                    ...prev.ratingByKey,
                                    [row.key]: { ...prev.ratingByKey[row.key], label: undefined },
                                  },
                                }));
                              }
                            }}
                            error={formatRatingLabelError(t, rowError?.label)}
                            disabled={submitting}
                            data-testid={`training-review-rating-label-${index}`}
                          />
                          <TextInput
                            style={{ flex: 1 }}
                            label={index === 0 ? t("Coach.Training.Review.RatingValue") : undefined}
                            aria-label={t("Coach.Training.Review.RatingValue")}
                            inputMode="numeric"
                            value={row.valueText}
                            onChange={(event) => {
                              const nextValue = event.currentTarget.value;
                              setRatings((prev) =>
                                prev.map((item) =>
                                  item.key === row.key ? { ...item, valueText: nextValue } : item,
                                ),
                              );
                              if (rowError?.value) {
                                setFieldErrors((prev) => ({
                                  ...prev,
                                  ratingByKey: {
                                    ...prev.ratingByKey,
                                    [row.key]: { ...prev.ratingByKey[row.key], value: undefined },
                                  },
                                }));
                              }
                            }}
                            error={formatRatingValueError(t, rowError?.value)}
                            disabled={submitting}
                            data-testid={`training-review-rating-value-${index}`}
                          />
                          <IconAction
                            variant="subtle"
                            color="danger"
                            size="sm"
                            label={t("Common.Delete")}
                            onClick={() =>
                              setRatings((prev) => prev.filter((item) => item.key !== row.key))
                            }
                            disabled={submitting}
                            style={index === 0 ? { marginTop: "1.625rem" } : undefined}
                            data-testid={`training-review-rating-remove-${index}`}
                          >
                            <Trash2 size="0.875rem" strokeWidth={2} aria-hidden />
                          </IconAction>
                        </Group>

                        {earlierValues.length > 0 && (
                          <div
                            className={classes.ratingHistoryRow}
                            data-testid={`training-review-rating-history-${index}`}
                          >
                            <CoachTrendPlot
                              points={earlierValues}
                              ariaLabel={t("Coach.Training.Review.RatingHistoryLabel", {
                                label: row.label.trim(),
                                values: earlierValues.join(", "),
                              })}
                              data-testid={`training-review-rating-trend-${index}`}
                            />
                            <Text size="xs" c="dimmed" className={classes.tabular}>
                              {t("Coach.Training.Review.EarlierRatings", {
                                values: earlierValues.join(" · "),
                              })}
                            </Text>
                          </div>
                        )}
                      </Stack>
                    );
                  })}
                </Stack>
              )}

              <Stack gap="sm" data-testid="training-review-answers-section">
                {answers.map((row, index) => (
                  <Textarea
                    key={row.key}
                    label={row.question || t("Coach.Training.PlanDialog.NoteLabel")}
                    value={row.answer}
                    onChange={(event) => {
                      const nextAnswer = event.currentTarget.value;
                      setAnswers((prev) =>
                        prev.map((item) =>
                          item.key === row.key ? { ...item, answer: nextAnswer } : item,
                        ),
                      );
                      if (fieldErrors.answerByKey[row.key]) {
                        setFieldErrors((prev) => {
                          const next = { ...prev.answerByKey };
                          delete next[row.key];
                          return { ...prev, answerByKey: next };
                        });
                      }
                    }}
                    error={formatAnswerFieldError(t, fieldErrors.answerByKey[row.key])}
                    autosize
                    minRows={2}
                    maxRows={6}
                    disabled={submitting}
                    data-testid={`training-review-answer-${index}`}
                  />
                ))}
              </Stack>
            </>
          )}

          {submitError && (
            <DialogSaveAlert testId="training-review-dialog-error">
              {formatTrainingErrorMessage(t, submitError, "reviews")}
            </DialogSaveAlert>
          )}
          <Group justify="flex-end" gap="sm" mt="xs">
            <Button variant="default" onClick={requestClose} disabled={submitting}>
              {t("Common.Cancel")}
            </Button>
            {headerLoaded && !headerError && (
              <Button
                variant="filled"
                loading={submitting}
                disabled={!canSave}
                onClick={() => void handleSubmit()}
                data-testid="training-review-save-button"
              >
                {t("Common.Save")}
              </Button>
            )}
          </Group>
        </Stack>
      </AppModal>
      {question}
    </>
  );
}
