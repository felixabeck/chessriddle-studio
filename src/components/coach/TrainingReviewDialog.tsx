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
import { IconAction } from "@/components/common/IconAction";
import { notebookErrorCode, reviewCacheErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
  buildGameNotesFactsBlock,
  buildRatingHistoryByLabel,
  buildTrainingFactsBlock,
  parseTrainingReviewFacts,
  type ReviewAnswerDraftRow,
  type ReviewAnswerFieldError,
  type ReviewFactsGameNotesBlock,
  type ReviewFactsOwnGamesBlock,
  type ReviewFactsTrainingBlock,
  type ReviewRatingDraftRow,
  type ReviewRatingFieldError,
  serializeTrainingReviewFacts,
  sumOwnGamesForReview,
  TRAINING_MAX_REVIEW_RATING_LABEL_CHARS,
  TRAINING_MAX_REVIEW_RATING_LINES,
  TRAINING_MAX_REVIEW_RATING_VALUE,
  type TrainingReviewDraftErrors,
  type TrainingReviewFactsDocument,
  type TrainingReviewOffer,
  validateTrainingReviewDraft,
} from "@/utils/coach/trainingReview";
import { dateKeyOfCalendarDate } from "@/utils/coach/week";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import { CoachTrendPlot } from "./CoachMarks";
import classes from "./CoachPage.module.css";
import { formatCalendarDateRange } from "./coachPageState";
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
  const opened = target !== null;

  const [headerLoading, setHeaderLoading] = useState(false);
  const [headerLoaded, setHeaderLoaded] = useState(false);
  const [headerError, setHeaderError] = useState<NotebookError | null>(null);

  const [periodKind, setPeriodKind] = useState<TrainingReviewPeriodKind>("week");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [editReviewId, setEditReviewId] = useState<string | null>(null);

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

  const loadForTarget = useCallback(
    async (current: TrainingReviewDialogTarget) => {
      const token = ++openTokenRef.current;
      setHeaderLoading(true);
      setHeaderLoaded(false);
      setHeaderError(null);
      setFieldErrors({ answerByKey: {}, ratingByKey: {} });
      setSubmitError(null);
      setSubmitting(false);
      setStoredFactsReadable(true);
      setTrainingBlock({ status: "loading" });
      setOwnGamesBlock({ status: "loading" });
      setGameNotesBlock({ status: "loading" });

      const isStale = () => !openedRef.current || openTokenRef.current !== token;

      if (current.mode === "edit") {
        setEditReviewId(null);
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
          } else {
            setStoredFactsReadable(false);
          }

          setAnswers(
            review.answers.length > 0
              ? review.answers.map((item) => ({
                  key: mintKey("ans"),
                  question: item.question,
                  answer: item.answer,
                }))
              : [{ key: mintKey("ans"), question: "", answer: "" }],
          );
          setRatings(
            review.ratings.map((line) => ({
              key: mintKey("rat"),
              label: line.label,
              valueText: String(line.value),
            })),
          );
          setRatingHistory(buildRatingHistoryByLabel(earlier));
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
      const startDateKey = dateKeyOfCalendarDate(offer.startDate);
      const endDateKey = dateKeyOfCalendarDate(offer.endDate);
      const planAreas = loadedPlan?.areas ?? [];
      const firstWeekday = loadedPlan?.firstWeekday ?? 1;

      void tauri
        .notebookTrainingMinutesSummary({
          startDate: offer.startDate,
          endDate: offer.endDate,
        })
        .then((summary) => {
          if (isStale()) return;
          setTrainingBlock({
            status: "ready",
            block: buildTrainingFactsBlock({
              summary,
              areas: planAreas,
              periodKind: offer.periodKind,
              startDate: offer.startDate,
              firstWeekday,
            }),
          });
        })
        .catch((error: unknown) => {
          if (isStale()) return;
          warnSafely(`coach: review training facts failed (${notebookErrorCode(error)})`);
          setTrainingBlock({ status: "ready", block: { status: "unavailable" } });
        });

      void tauri
        .reviewCacheQueryReviewedWindow({
          rulesVersion: REVIEW_RULES_VERSION,
          mode: {
            kind: "dateRange",
            startDateKey,
            endDateKey,
          },
          timeClasses: [],
          userSide: null,
        })
        .then((result) => {
          if (isStale()) return;
          const summed = sumOwnGamesForReview(result.rows, result.cut, REVIEW_RULES_VERSION);
          setOwnGamesBlock({
            status: "ready",
            block: {
              status: "ok",
              gameCount: summed.gameCount,
              mistakesByKind: summed.mistakesByKind,
              cut: summed.cut,
            },
          });
        })
        .catch((error: unknown) => {
          if (isStale()) return;
          warnSafely(`coach: review own-games facts failed (${reviewCacheErrorCode(error)})`);
          setOwnGamesBlock({ status: "ready", block: { status: "unavailable" } });
        });

      void tauri
        .notebookGameNoteFactsSummary({
          startDateKey,
          endDateKey,
        })
        .then((summary) => {
          if (isStale()) return;
          setGameNotesBlock({
            status: "ready",
            block: buildGameNotesFactsBlock(summary),
          });
        })
        .catch((error: unknown) => {
          if (isStale()) return;
          warnSafely(`coach: review game-notes facts failed (${notebookErrorCode(error)})`);
          setGameNotesBlock({ status: "ready", block: { status: "unavailable" } });
        });
    },
    [mintKey],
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
        const saved = await tauri.notebookUpdateTrainingReview({
          id: editReviewId,
          answers: prepared.answers,
          ratings: prepared.ratings,
        });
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

      const saved = await tauri.notebookCreateTrainingReview({
        periodKind,
        startDate,
        endDate,
        answers: prepared.answers,
        ratings: prepared.ratings,
        factsJson,
      });
      if (!openedRef.current) return;
      onSaved(saved);
    } catch (error) {
      if (!openedRef.current) return;
      const code = notebookErrorCode(error);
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
    <AppModal
      opened={opened}
      onClose={onClose}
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
            {submitError && (
              <Alert
                color="danger"
                variant="light"
                icon={<AlertCircle size="1rem" />}
                data-testid="training-review-dialog-error"
              >
                <Text size="sm">{formatTrainingErrorMessage(t, submitError, "reviews")}</Text>
              </Alert>
            )}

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

        <Group justify="flex-end" gap="sm" mt="xs">
          <Button variant="default" onClick={onClose} disabled={submitting}>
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
  );
}
