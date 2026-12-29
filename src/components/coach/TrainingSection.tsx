import { Button, Group, Stack, Tabs, Text } from "@mantine/core";
import { useAtomValue, useSetAtom, useStore as useAtomStore } from "jotai";
import { Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingPlan, TrainingReview, TrainingSessionNote } from "@/bindings";
import { AppModal } from "@/components/common/AppModal";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import type { CoachTrainingView } from "@/routes/coach";
import { mapProposalToEditorSuggestion, type PlanEditorSuggestion } from "@/utils/coach/training";
import type { TrainingReviewOffer, TrainingReviewOffers } from "@/utils/coach/trainingReview";
import type { CalendarDate } from "@/utils/coach/week";
import classes from "./CoachPage.module.css";
import { CoachTabs } from "./CoachTabs";
import {
  coachNotebookRevisionAtom,
  coachTrainingSnapshotAtom,
  consumePlanProposalReviewRequest,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
  type PlanProposalReviewRequest,
  planProposalReviewRequestAtom,
  reanchorTrainingCalendar,
} from "./coachPageState";
import { NotebookStoreFatalCard } from "./NotebookStoreFatalCard";
import { TrainingMaterialsView } from "./TrainingMaterialsView";
import { TrainingPlanDialog } from "./TrainingPlanDialog";
import { TrainingPlanSetupCard } from "./TrainingPlanSetupCard";
import { TrainingPlanView } from "./TrainingPlanView";
import { IDLE_SKIPPING_OFFERS, type SkippingOfferState } from "./TrainingReviewOfferList";
import { TrainingReviewsView } from "./TrainingReviewsView";
import { TrainingCalendarView } from "./TrainingCalendarView";
import { TrainingSessionNoteDialog } from "./TrainingSessionNoteDialog";
import { useLocalToday } from "./useLocalToday";

const EMPTY_OFFERS: TrainingReviewOffers = { weekly: null, monthly: null };

export function TrainingSection({
  activeView,
  onViewChange,
  today: todayProp,
  offers = EMPTY_OFFERS,
  skippingByKind = IDLE_SKIPPING_OFFERS,
  skipError = null,
  reviewsReloadNonce = 0,
  onStartReview,
  onSkipOffer,
  onEditReview,
  onOfferInputsChanged,
}: {
  activeView: CoachTrainingView;
  onViewChange: (next: CoachTrainingView) => void;
  today?: CalendarDate;
  offers?: TrainingReviewOffers;
  skippingByKind?: SkippingOfferState;
  skipError?: NotebookError | null;
  reviewsReloadNonce?: number;
  onStartReview?: (offer: TrainingReviewOffer) => void;
  onSkipOffer?: (offer: TrainingReviewOffer) => void;
  onEditReview?: (review: TrainingReview) => void;
  onOfferInputsChanged?: () => void;
}) {
  const { t } = useTranslation();
  const atoms = useAtomStore();
  const today = useLocalToday(todayProp);

  const [storeFatal, setStoreFatal] = useState<NotebookStoreFatalState | null>(null);
  const [plan, setPlan] = useState<TrainingPlan | null>(null);
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [planLoading, setPlanLoading] = useState(true);
  // Whether a read has answered. The setup card waits for the first answer only: a repeated read
  // must not unmount it, or the hours the player types are lost (f-20261229-15).
  const [planAnswered, setPlanAnswered] = useState(false);
  const [planError, setPlanError] = useState<NotebookError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // A date change under an open page keeps the calendar on the period it showed. Waits for the
  // plan, whose first weekday decides where a week starts.
  const firstWeekday = plan?.firstWeekday ?? 1;
  useEffect(() => {
    if (planLoading) return;
    reanchorTrainingCalendar(atoms, today, firstWeekday);
  }, [atoms, today, planLoading, firstWeekday]);
  const [sessionsReloadNonce, setSessionsReloadNonce] = useState(0);
  // Tasks added from a Coach answer while the calendar shows (step 20, D).
  const notebookRevision = useAtomValue(coachNotebookRevisionAtom);

  const [reopenedSetup, setReopenedSetup] = useState(false);
  const [dismissingSetup, setDismissingSetup] = useState(false);
  const [dismissError, setDismissError] = useState<NotebookError | null>(null);

  const [planDialog, setPlanDialog] = useState<{
    opened: boolean;
    suggestion: PlanEditorSuggestion | null;
    /**
     * The stored plan as it was when the dialog opened. Never the section's live `plan`: that is a
     * new object after every read, and the dialog would fill its form again over the player's draft
     * and take the newer version as its base, so a save would meet no conflict (f-20261229-15).
     */
    initialPlan: TrainingPlan | null;
  }>({ opened: false, suggestion: null, initialPlan: null });
  const openPlanDialog = (suggestion: PlanEditorSuggestion | null) =>
    setPlanDialog({ opened: true, suggestion, initialPlan: plan });
  // Keeps the title and the banner while the dialog fades out.
  const closePlanDialog = () => setPlanDialog((prev) => ({ ...prev, opened: false }));

  const planDialogDirtyRef = useRef(false);
  const handlePlanDialogDirtyChange = useCallback((dirty: boolean) => {
    planDialogDirtyRef.current = dirty;
  }, []);
  const [pendingProposalReplace, setPendingProposalReplace] =
    useState<PlanProposalReviewRequest | null>(null);
  const incomingProposalRequest = useAtomValue(planProposalReviewRequestAtom);

  const openProposalInDialog = useCallback((request: PlanProposalReviewRequest) => {
    const mapped = mapProposalToEditorSuggestion(request.proposal, request.loadedPlan);
    setPlanDialog({
      opened: true,
      suggestion: mapped,
      initialPlan: request.loadedPlan,
    });
  }, []);

  useEffect(() => {
    if (!incomingProposalRequest) return;
    const consumed = consumePlanProposalReviewRequest(atoms);
    if (!consumed) return;
    if (planDialog.opened && planDialogDirtyRef.current) {
      setPendingProposalReplace(consumed);
      return;
    }
    openProposalInDialog(consumed);
  }, [atoms, incomingProposalRequest, openProposalInDialog, planDialog.opened]);

  const [sessionDialog, setSessionDialog] = useState<
    | { opened: false }
    | { opened: true; mode: "create" }
    | { opened: true; mode: "edit"; note: TrainingSessionNote }
  >({ opened: false });

  const planTokenRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      planTokenRef.current += 1;
    };
  }, []);

  const loadPlan = useCallback(async () => {
    const token = ++planTokenRef.current;
    setPlanLoading(true);
    setPlanError(null);
    try {
      const state = await tauri.notebookGetTrainingPlan();
      if (!mountedRef.current || planTokenRef.current !== token) return;
      setPlan(state.plan ?? null);
      setSetupDismissed(state.setupDismissed);
      setPlanAnswered(true);
      setPlanError(null);
    } catch (error) {
      if (!mountedRef.current || planTokenRef.current !== token) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        setStoreFatal(code);
        setPlanError(null);
      } else {
        setPlanError(code);
      }
    } finally {
      if (mountedRef.current && planTokenRef.current === token) {
        setPlanLoading(false);
      }
    }
  }, []);

  // Practice sessions no pass has logged yet (one still open in a trainer's tab, one the practice
  // store's open sweep closed, or one whose end hook failed) become log entries when the page opens
  // (#21). The pass runs beside the first reads, and the page reads again when it wrote or changed
  // an entry. A practice store that cannot be read logs nothing and the page reads on; an unusable
  // notebook shows the same card as every other read. The ChessRiddle puzzles solved on the website
  // or in the app come over the network, so they have a pass of their own and hold nothing up.
  useEffect(() => {
    // Recovering a broken store (`reloadNonce`) runs the pass again.
    // An answer is kept while the page is mounted, even after a newer pass started (a plan
    // Retry): what an earlier pass wrote is read again either way.
    void reloadNonce;
    for (const pass of [
      tauri.notebookLogPendingSessions(),
      tauri.notebookLogAccountTraining(),
      // The player's online games: the renderer knows their databases, so it hands them over.
      import("@/state/playedGamesLog").then(({ logPlayedGames }) => logPlayedGames(atoms)),
    ]) {
      pass
        .then((written) => {
          if (mountedRef.current && written > 0) setSessionsReloadNonce((n) => n + 1);
        })
        .catch((error: unknown) => {
          if (!mountedRef.current) return;
          const code = notebookErrorCode(error);
          if (isNotebookStoreFatalError(code)) setStoreFatal(code);
        });
    }
  }, [reloadNonce, atoms]);

  // A Coach turn that wrote the plan bumps the notebook revision (area 3).
  useEffect(() => {
    void loadPlan();
  }, [loadPlan, reloadNonce, notebookRevision]);

  const handleDismissSetup = async () => {
    setDismissingSetup(true);
    setDismissError(null);
    try {
      await tauri.notebookDismissTrainingSetup();
      if (!mountedRef.current) return;
      setSetupDismissed(true);
      setReopenedSetup(false);
      // A read that began before the answer was stored would bring the card back.
      void loadPlan();
    } catch (error) {
      if (!mountedRef.current) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        setStoreFatal(code);
        return;
      }
      setDismissError(code);
    } finally {
      if (mountedRef.current) {
        setDismissingSetup(false);
      }
    }
  };

  const showInitialSetup = planAnswered && !planError && plan === null && !setupDismissed;
  const setTrainingSnapshot = useSetAtom(coachTrainingSnapshotAtom);

  useEffect(() => {
    if (storeFatal !== null) {
      setTrainingSnapshot({
        period: null,
        loading: false,
        error: null,
        storeFatal,
      });
      return;
    }
    // The Plan view writes its own page context; the week, materials and reviews views write
    // theirs while mounted, with or without a plan (step 8b).
    if (activeView === "plan") {
      setTrainingSnapshot({
        period: null,
        loading: planLoading,
        error: planError,
        storeFatal: null,
      });
    }
  }, [activeView, planError, planLoading, setTrainingSnapshot, storeFatal]);

  if (storeFatal) {
    return (
      <NotebookStoreFatalCard
        storeFatal={storeFatal}
        onStoreFatalChange={setStoreFatal}
        onRecovered={() => {
          setStoreFatal(null);
          setPlanAnswered(false);
          setReloadNonce((n) => n + 1);
          onOfferInputsChanged?.();
        }}
      />
    );
  }

  const showReopenedSetup =
    activeView === "plan" && planAnswered && !planError && plan === null && reopenedSetup;

  // While there is no plan and the setup was never answered, the setup card stands where the plan
  // would stand: above the week view and in place of the plan view; the other views work as they
  // do after "Not now" (step 8b, D6).
  const initialSetupCard = (
    <TrainingPlanSetupCard
      dismissing={dismissingSetup}
      dismissError={dismissError}
      onOwnPlan={() => openPlanDialog(null)}
      onSuggestionReady={openPlanDialog}
      onNotNow={() => void handleDismissSetup()}
    />
  );

  return (
    <Stack gap="md" className={classes.notebookSection} data-testid="coach-training-section">
      <CoachTabs
        value={activeView}
        onChange={onViewChange}
        tabs={[
          {
            value: "week",
            label: t("Coach.Training.Tab.Calendar"),
            testId: "training-tab-week",
          },
          { value: "plan", label: t("Coach.Training.Tab.Plan"), testId: "training-tab-plan" },
          {
            value: "materials",
            label: t("Coach.Training.Tab.Materials"),
            testId: "training-tab-materials",
          },
          {
            value: "reviews",
            label: t("Coach.Training.Tab.Reviews"),
            testId: "training-tab-reviews",
          },
        ]}
        actions={
          <Button
            size="sm"
            leftSection={<Plus size="1rem" strokeWidth={2} aria-hidden />}
            onClick={() => setSessionDialog({ opened: true, mode: "create" })}
            data-testid="training-log-session-button"
          >
            {t("Coach.Training.Action.LogSession")}
          </Button>
        }
      >
        <Tabs.Panel value="week" pt="md">
          {activeView === "week" && (
            <Stack gap="md">
              {showInitialSetup && initialSetupCard}
              <TrainingCalendarView
                plan={plan}
                planLoading={planLoading}
                planError={planError}
                onRetryPlan={() => setReloadNonce((n) => n + 1)}
                today={today}
                reloadKey={reloadNonce + sessionsReloadNonce + notebookRevision}
                onChanged={() => {
                  setSessionsReloadNonce((n) => n + 1);
                  onOfferInputsChanged?.();
                }}
                onStoreFatal={setStoreFatal}
                onEditSession={(note) => setSessionDialog({ opened: true, mode: "edit", note })}
                onSessionDeleted={() => {
                  // The day card above shows the minutes a task's sessions add up to (#21).
                  setSessionsReloadNonce((n) => n + 1);
                  onOfferInputsChanged?.();
                }}
              />
            </Stack>
          )}
        </Tabs.Panel>

        <Tabs.Panel value="plan" pt="md">
          {activeView !== "plan" ? null : showInitialSetup ? (
            initialSetupCard
          ) : showReopenedSetup ? (
            <TrainingPlanSetupCard
              dismissing={dismissingSetup}
              dismissError={dismissError}
              onOwnPlan={() => openPlanDialog(null)}
              onSuggestionReady={openPlanDialog}
              onCancel={() => setReopenedSetup(false)}
            />
          ) : (
            <TrainingPlanView
              plan={plan}
              loading={planLoading}
              loadError={planError}
              onRetry={() => setReloadNonce((n) => n + 1)}
              onStartPlan={() => {
                setDismissError(null);
                setReopenedSetup(true);
              }}
              onEditPlan={() => openPlanDialog(null)}
            />
          )}
        </Tabs.Panel>

        <Tabs.Panel value="materials" pt="md">
          {activeView === "materials" && (
            <TrainingMaterialsView
              reloadKey={reloadNonce + notebookRevision}
              onStoreFatal={setStoreFatal}
            />
          )}
        </Tabs.Panel>

        <Tabs.Panel value="reviews" pt="md">
          {activeView === "reviews" && (
            <TrainingReviewsView
              offers={offers}
              skippingByKind={skippingByKind}
              skipError={skipError}
              onStartReview={(offer) => onStartReview?.(offer)}
              onSkipOffer={(offer) => onSkipOffer?.(offer)}
              onEditReview={(review) => onEditReview?.(review)}
              onReviewDeleted={() => onOfferInputsChanged?.()}
              reloadKey={reloadNonce + reviewsReloadNonce + notebookRevision}
              onStoreFatal={setStoreFatal}
            />
          )}
        </Tabs.Panel>
      </CoachTabs>

      <TrainingPlanDialog
        opened={planDialog.opened}
        initialPlan={planDialog.initialPlan}
        suggestion={planDialog.suggestion}
        onDirtyChange={handlePlanDialogDirtyChange}
        onClose={closePlanDialog}
        onSaved={(saved) => {
          const wasInitial = showInitialSetup;
          // A read that began before the save would put the older plan back.
          planTokenRef.current += 1;
          setPlanLoading(false);
          setPlanAnswered(true);
          setPlanError(null);
          setPlan(saved);
          setReopenedSetup(false);
          closePlanDialog();
          if (wasInitial && activeView !== "plan") {
            onViewChange("plan");
          }
          onOfferInputsChanged?.();
        }}
      />

      <AppModal
        opened={pendingProposalReplace !== null}
        onClose={() => setPendingProposalReplace(null)}
        title={t("PersonalCoach.Proposal.ReplaceUnsavedTitle")}
        size="sm"
        centered
      >
        <Stack gap="md" data-testid="training-plan-replace-confirm">
          <Text size="sm">{t("PersonalCoach.Proposal.ReplaceUnsavedBody")}</Text>
          <Group justify="flex-end" gap="sm">
            <Button
              variant="default"
              onClick={() => setPendingProposalReplace(null)}
              data-testid="training-plan-replace-cancel"
            >
              {t("PersonalCoach.Proposal.KeepUnsaved")}
            </Button>
            <Button
              variant="filled"
              onClick={() => {
                if (pendingProposalReplace) {
                  openProposalInDialog(pendingProposalReplace);
                }
                setPendingProposalReplace(null);
              }}
              data-testid="training-plan-replace-confirm-button"
            >
              {t("PersonalCoach.Proposal.ReplaceWithSuggestion")}
            </Button>
          </Group>
        </Stack>
      </AppModal>

      <TrainingSessionNoteDialog
        opened={sessionDialog.opened}
        mode={sessionDialog.opened ? sessionDialog.mode : "create"}
        note={sessionDialog.opened && sessionDialog.mode === "edit" ? sessionDialog.note : null}
        today={today}
        onClose={() => setSessionDialog({ opened: false })}
        onSaved={() => {
          setSessionDialog({ opened: false });
          setSessionsReloadNonce((n) => n + 1);
          onOfferInputsChanged?.();
        }}
      />
    </Stack>
  );
}
