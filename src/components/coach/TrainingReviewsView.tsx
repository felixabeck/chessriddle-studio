import { noteTimeClassesAtom } from "@/state/atoms";
import { Alert, Badge, Button, Card, Group, Loader, Paper, Stack, Text } from "@mantine/core";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { AlertCircle, Pencil, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingArea, TrainingReview } from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { AiChatIcon } from "@/components/common/iconCatalog";
import { assistantAvailableAtom } from "@/state/coachAvailability";
import { startPersonalCoachWork } from "@/state/dockMode";
import { updateTrainingLog } from "@/state/trainingLogPasses";
import { notebookErrorCode } from "@/platform/coach";
import { warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { TRAINING_LIST_PAGE_SIZE } from "@/utils/coach/training";
import {
  fillReviewFacts,
  loadTrainingReviewFactBlocks,
  type TrainingReviewFacts,
} from "@/utils/coach/trainingReviewFacts";
import {
  parseTrainingReviewFacts,
  type TrainingReviewOffer,
  type TrainingReviewOffers,
} from "@/utils/coach/trainingReview";
import classes from "./CoachPage.module.css";
import {
  coachTrainingSnapshotAtom,
  formatCalendarDateRange,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
} from "./coachPageState";
import { TrainingDeleteConfirmModal } from "./TrainingDeleteConfirmModal";
import { formatTrainingErrorMessage } from "./trainingErrors";
import { CoachWrittenMark } from "./CoachWrittenMark";
import { type FactBlockState, TrainingReviewFactsView } from "./TrainingReviewFactsView";
import { type SkippingOfferState, TrainingReviewOfferList } from "./TrainingReviewOfferList";

export function TrainingReviewsView({
  offers,
  skippingByKind,
  skipError,
  onStartReview,
  onSkipOffer,
  onEditReview,
  onReviewDeleted,
  reloadKey,
  onStoreFatal,
}: {
  offers: TrainingReviewOffers;
  skippingByKind: SkippingOfferState;
  skipError: NotebookError | null;
  onStartReview: (offer: TrainingReviewOffer) => void;
  onSkipOffer: (offer: TrainingReviewOffer) => void;
  onEditReview: (review: TrainingReview) => void;
  onReviewDeleted: () => void;
  reloadKey: number;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
}) {
  const { t, i18n } = useTranslation();
  const noteTimeClasses = useAtomValue(noteTimeClassesAtom);
  const [reviews, setReviews] = useState<TrainingReview[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadError, setLoadError] = useState<NotebookError | null>(null);
  const [failedAppend, setFailedAppend] = useState(false);
  const [localReload, setLocalReload] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<TrainingReview | null>(null);
  // The facts loaded for a review the Coach saved without them, shown until stored ones are read.
  const [loadedFacts, setLoadedFacts] = useState<ReadonlyMap<string, TrainingReviewFacts>>(
    () => new Map(),
  );

  const requestTokenRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestTokenRef.current += 1;
    };
  }, []);

  const fetchReviews = useCallback(
    async (offset: number, append: boolean) => {
      const token = ++requestTokenRef.current;
      setLoadError(null);
      setFailedAppend(false);
      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }
      try {
        const result = await tauri.notebookListTrainingReviews({
          limit: TRAINING_LIST_PAGE_SIZE,
          offset,
        });
        if (!mountedRef.current || requestTokenRef.current !== token) return;
        setReviews((prev) => (append ? [...prev, ...result.reviews] : result.reviews));
        setTotal(result.total);
        setLoadError(null);
        setFailedAppend(false);
      } catch (error) {
        if (!mountedRef.current || requestTokenRef.current !== token) return;
        const code = notebookErrorCode(error);
        if (code === "cancelled") return;
        if (isNotebookStoreFatalError(code)) {
          onStoreFatal(code);
          setLoadError(null);
          setFailedAppend(false);
        } else {
          setLoadError(code);
          setFailedAppend(append);
        }
      } finally {
        if (mountedRef.current && requestTokenRef.current === token) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [onStoreFatal],
  );

  useEffect(() => {
    void fetchReviews(0, false);
  }, [fetchReviews, reloadKey, localReload]);

  // A review the Coach saved has no facts yet (area 3): they are loaded as for a new review and
  // shown; complete facts are also stored once, and the card keeps them without reading the list
  // again. Each review is tried once per view; facts that were not stored are tried on the next,
  // and those of an incomplete training log when the list is read again.
  const atoms = useStore();
  const factsTriesRef = useRef(new Map<string, { again: boolean }>());
  useEffect(() => {
    const pending = reviews.filter(
      (review) =>
        review.factsJson === null && (factsTriesRef.current.get(review.id)?.again ?? true),
    );
    if (pending.length === 0) return;
    const attempt = { again: false };
    for (const review of pending) factsTriesRef.current.set(review.id, attempt);
    // One update of the training log for all of them.
    const logComplete = updateTrainingLog(atoms);
    // A late pass that writes entries reloads the list, and the figures are then read again.
    void logComplete.then((complete) => {
      attempt.again = !complete;
    });
    void (async () => {
      // Without a readable plan the training block is unavailable, never counted without areas.
      let areas: readonly TrainingArea[] | null = null;
      let firstWeekday = 1;
      try {
        const planState = await tauri.notebookGetTrainingPlan();
        areas = planState.plan?.areas ?? [];
        firstWeekday = planState.plan?.firstWeekday ?? 1;
      } catch (error) {
        warnSafely(`coach: reading the plan for review facts failed (${notebookErrorCode(error)})`);
      }
      await Promise.all(
        pending.map(async (review) => {
          const { facts, storedJson } = await fillReviewFacts(
            review.id,
            loadTrainingReviewFactBlocks(
              {
                periodKind: review.periodKind,
                startDate: review.startDate,
                endDate: review.endDate,
                areas,
                firstWeekday,
                noteTimeClasses,
              },
              logComplete,
            ),
          );
          if (!mountedRef.current || factsTriesRef.current.get(review.id) !== attempt) return;
          setLoadedFacts((prev) => new Map(prev).set(review.id, facts));
          if (storedJson !== null) {
            setReviews((prev) =>
              prev.map((item) =>
                item.id === review.id && item.factsJson === null
                  ? { ...item, factsJson: storedJson }
                  : item,
              ),
            );
          }
        }),
      );
    })();
  }, [atoms, reviews, noteTimeClasses]);

  const hasOffers = offers.weekly !== null || offers.monthly !== null;

  // "Discuss with the Coach" on the newest written review of each kind only (step 4, K5): the
  // list is ordered newest first, as the Coach's `reviews` tool reads the newest of a kind.
  const coachUsable = useAtomValue(assistantAvailableAtom);
  const newestIds = new Set(
    (["week", "month"] as const)
      .map((kind) => reviews.find((review) => review.periodKind === kind)?.id)
      .filter((id): id is string => id !== undefined),
  );
  const discuss = (review: TrainingReview) => {
    const period = formatCalendarDateRange(review.startDate, review.endDate, i18n?.language);
    startPersonalCoachWork(atoms, {
      kind: "reviewTalk",
      question:
        review.periodKind === "month"
          ? t("PersonalCoach.ReviewTalk.FirstMessage.Month", { period })
          : t("PersonalCoach.ReviewTalk.FirstMessage.Week", { period }),
    });
  };
  const setTrainingSnapshot = useSetAtom(coachTrainingSnapshotAtom);
  useEffect(() => {
    setTrainingSnapshot({
      period: null,
      loading: loading && reviews.length === 0,
      error: loadError,
      storeFatal: null,
    });
  }, [loadError, loading, reviews.length, setTrainingSnapshot]);

  return (
    <Stack gap="md" data-testid="training-reviews-view">
      {hasOffers && (
        <Card
          withBorder
          radius="lg"
          padding="md"
          className={classes.card}
          data-testid="training-reviews-offers"
        >
          <Stack gap="sm">
            {skipError && (
              <Alert
                color="danger"
                variant="light"
                icon={<AlertCircle size="1rem" />}
                data-testid="training-reviews-skip-error"
              >
                <Text size="sm">{formatTrainingErrorMessage(t, skipError, "reviews")}</Text>
              </Alert>
            )}
            <TrainingReviewOfferList
              offers={offers}
              skippingByKind={skippingByKind}
              onStartReview={onStartReview}
              onSkipOffer={onSkipOffer}
              startButtonVariant="filled"
              skipButtonVariant="default"
              testIdPrefix="training-reviews-offer"
            />
          </Stack>
        </Card>
      )}

      {loadError && (
        <Alert
          color="danger"
          variant="light"
          icon={<AlertCircle size="1rem" />}
          data-testid="training-reviews-error"
        >
          <Group justify="space-between" align="center" gap="sm" wrap="wrap">
            <Text size="sm">{formatTrainingErrorMessage(t, loadError, "reviews")}</Text>
            <Button
              size="xs"
              variant="default"
              onClick={() => {
                if (failedAppend) {
                  void fetchReviews(reviews.length, true);
                } else {
                  setLocalReload((n) => n + 1);
                }
              }}
              data-testid="training-reviews-retry"
            >
              {t("Common.Retry")}
            </Button>
          </Group>
        </Alert>
      )}

      {loading && !loadError && reviews.length === 0 && (
        <Group justify="center" py="lg" data-testid="training-reviews-loading">
          <Loader size="sm" />
        </Group>
      )}

      {!loading && !loadError && reviews.length === 0 && (
        <Card
          withBorder
          radius="lg"
          padding="md"
          className={classes.card}
          data-testid="training-reviews-empty"
        >
          <Text size="sm" c="dimmed">
            {t("Coach.Training.Review.EmptyList")}
          </Text>
        </Card>
      )}

      {reviews.length > 0 && (
        <Stack gap="md" data-testid="training-reviews-list">
          {reviews.map((review) => {
            const parsedFacts = parseTrainingReviewFacts(review.factsJson);
            return (
              <Card
                key={review.id}
                withBorder
                radius="lg"
                padding="md"
                className={classes.card}
                data-testid="training-review-card"
              >
                <Stack gap="sm">
                  <div className={classes.notebookCardHeader}>
                    <div className={classes.notebookCardTitleBlock}>
                      <Group gap="xs" wrap="wrap">
                        <Badge size="sm" variant="light" color="gray">
                          {review.periodKind === "month"
                            ? t("Coach.Training.Review.Kind.Month")
                            : t("Coach.Training.Review.Kind.Week")}
                        </Badge>
                        <Text size="sm" fw={600} className={classes.tabular}>
                          {formatCalendarDateRange(
                            review.startDate,
                            review.endDate,
                            i18n?.language,
                          )}
                        </Text>
                      </Group>
                    </div>

                    <div className={classes.notebookCardActions}>
                      {coachUsable && newestIds.has(review.id) && (
                        <Button
                          size="xs"
                          variant="default"
                          leftSection={<AiChatIcon size="0.875rem" aria-hidden />}
                          onClick={() => discuss(review)}
                          data-testid="training-review-discuss"
                        >
                          {t("Coach.Training.Review.Discuss")}
                        </Button>
                      )}
                      <IconAction
                        variant="subtle"
                        size="sm"
                        label={t("Coach.Notebook.Action.Edit")}
                        onClick={() => onEditReview(review)}
                        data-testid="training-review-edit"
                      >
                        <Pencil size="0.875rem" strokeWidth={2} aria-hidden />
                      </IconAction>
                      <IconAction
                        variant="subtle"
                        color="danger"
                        size="sm"
                        label={t("Common.Delete")}
                        onClick={() => setDeleteTarget(review)}
                        data-testid="training-review-delete"
                      >
                        <Trash2 size="0.875rem" strokeWidth={2} aria-hidden />
                      </IconAction>
                    </div>
                  </div>

                  {review.factsJson === null ? (
                    <TrainingReviewFactsView
                      training={factState(loadedFacts.get(review.id)?.training)}
                      ownGames={factState(loadedFacts.get(review.id)?.ownGames)}
                      gameNotes={factState(loadedFacts.get(review.id)?.gameNotes)}
                      testIdPrefix={`training-review-card-facts-${review.id}`}
                    />
                  ) : parsedFacts ? (
                    <TrainingReviewFactsView
                      training={{ status: "ready", block: parsedFacts.training }}
                      ownGames={{ status: "ready", block: parsedFacts.ownGames }}
                      gameNotes={{ status: "ready", block: parsedFacts.gameNotes }}
                      testIdPrefix={`training-review-card-facts-${review.id}`}
                    />
                  ) : (
                    <Paper
                      withBorder
                      variant="inset"
                      radius="md"
                      p="sm"
                      data-testid="training-review-card-facts-unreadable"
                    >
                      <Text size="sm" c="dimmed">
                        {t("Coach.Training.Review.Facts.StoredUnreadable")}
                      </Text>
                    </Paper>
                  )}

                  {review.ratings.length > 0 && (
                    <Group gap="xs" wrap="wrap" data-testid="training-review-card-ratings">
                      {review.ratings.map((line, index) => (
                        <Badge
                          key={`${index}-${line.label}`}
                          size="sm"
                          variant="light"
                          color="gray"
                          className={
                            line.writer === "coach"
                              ? `${classes.tabular} ${classes.coachWrittenText}`
                              : classes.tabular
                          }
                          leftSection={
                            line.writer === "coach" ? (
                              <CoachWrittenMark testId="training-review-rating-coach" />
                            ) : undefined
                          }
                        >
                          {`${line.label}: ${line.value}`}
                        </Badge>
                      ))}
                    </Group>
                  )}

                  {review.answers.length > 0 && (
                    <Stack gap="xs" data-testid="training-review-card-answers">
                      {review.answers.map((item, index) => (
                        <div key={`${index}-${item.question}`}>
                          <Text size="xs" fw={600} c="dimmed">
                            {item.question || t("Coach.Training.PlanDialog.NoteLabel")}
                          </Text>
                          {item.answer.trim().length > 0 && (
                            <Text
                              size="sm"
                              className={
                                item.writer === "coach" ? classes.coachWrittenText : undefined
                              }
                              style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}
                              data-testid={
                                item.writer === "coach"
                                  ? "training-review-answer-coach"
                                  : "training-review-answer"
                              }
                            >
                              {item.writer === "coach" && <CoachWrittenMark />}
                              {item.answer}
                            </Text>
                          )}
                        </div>
                      ))}
                    </Stack>
                  )}
                </Stack>
              </Card>
            );
          })}

          {reviews.length < total && (
            <Group justify="center">
              <Button
                variant="default"
                size="sm"
                loading={loadingMore}
                disabled={loading || loadingMore || loadError !== null}
                onClick={() => void fetchReviews(reviews.length, true)}
                data-testid="training-reviews-load-more"
              >
                {t("Coach.Notebook.Action.LoadMore")}
              </Button>
            </Group>
          )}
        </Stack>
      )}

      <TrainingDeleteConfirmModal
        target={deleteTarget}
        onClearTarget={() => setDeleteTarget(null)}
        title={t("Coach.Training.Review.DeleteTitle")}
        confirmMessage={t("Coach.Training.Review.DeleteConfirm")}
        dialogTestId="training-review-delete-dialog"
        confirmTestId="training-review-confirm-delete"
        onDelete={(review) => tauri.notebookDeleteTrainingReview(review.id)}
        onDeleted={() => {
          setLocalReload((n) => n + 1);
          onReviewDeleted();
        }}
        onStoreFatal={onStoreFatal}
      />
    </Stack>
  );
}

/** A fact block loaded for a review without stored facts, or still loading. */
function factState<T>(block: T | undefined): FactBlockState<T> {
  return block === undefined ? { status: "loading" } : { status: "ready", block };
}
