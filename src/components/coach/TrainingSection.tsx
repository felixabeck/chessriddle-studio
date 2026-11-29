import { Stack, Tabs } from "@mantine/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotebookError, TrainingPlan } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import type { CoachTrainingView } from "@/routes/coach";
import type { StartingPlanSuggestion } from "@/utils/coach/training";
import classes from "./CoachPage.module.css";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { NotebookStoreFatalCard } from "./NotebookStoreFatalCard";
import { TrainingMaterialsView } from "./TrainingMaterialsView";
import { TrainingPlanDialog } from "./TrainingPlanDialog";
import { TrainingPlanSetupCard } from "./TrainingPlanSetupCard";
import { TrainingPlanView } from "./TrainingPlanView";

export function TrainingSection({
  activeView,
  onViewChange,
}: {
  activeView: CoachTrainingView;
  onViewChange: (next: CoachTrainingView) => void;
}) {
  const { t } = useTranslation();

  const [storeFatal, setStoreFatal] = useState<NotebookStoreFatalState | null>(null);
  const [plan, setPlan] = useState<TrainingPlan | null>(null);
  const [setupDismissed, setSetupDismissed] = useState(false);
  const [planLoading, setPlanLoading] = useState(true);
  const [planError, setPlanError] = useState<NotebookError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [reopenedSetup, setReopenedSetup] = useState(false);
  const [dismissingSetup, setDismissingSetup] = useState(false);
  const [dismissError, setDismissError] = useState<NotebookError | null>(null);

  const [planDialog, setPlanDialog] = useState<{
    opened: boolean;
    suggestion: StartingPlanSuggestion | null;
  }>({ opened: false, suggestion: null });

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

  useEffect(() => {
    void loadPlan();
  }, [loadPlan, reloadNonce]);

  const handleDismissSetup = async () => {
    setDismissingSetup(true);
    setDismissError(null);
    try {
      await tauri.notebookDismissTrainingSetup();
      if (!mountedRef.current) return;
      setSetupDismissed(true);
      setReopenedSetup(false);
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

  if (storeFatal) {
    return (
      <NotebookStoreFatalCard
        storeFatal={storeFatal}
        onStoreFatalChange={setStoreFatal}
        onRecovered={() => {
          setStoreFatal(null);
          setReloadNonce((n) => n + 1);
        }}
      />
    );
  }

  const showInitialSetup =
    activeView === "plan" && !planLoading && !planError && plan === null && !setupDismissed;
  const showReopenedSetup =
    activeView === "plan" && !planLoading && !planError && plan === null && reopenedSetup;

  return (
    <Stack gap="md" className={classes.notebookSection} data-testid="coach-training-section">
      {showInitialSetup ? (
        <TrainingPlanSetupCard
          dismissing={dismissingSetup}
          dismissError={dismissError}
          onOwnPlan={() => setPlanDialog({ opened: true, suggestion: null })}
          onSuggestionReady={(suggestion) => setPlanDialog({ opened: true, suggestion })}
          onNotNow={() => void handleDismissSetup()}
        />
      ) : (
        <Tabs
          value={activeView}
          onChange={(value) => {
            if (value === "plan" || value === "materials") {
              onViewChange(value);
            }
          }}
          variant="pills"
          classNames={{
            root: classes.notebookTabs,
            list: classes.notebookTabsList,
            tab: classes.notebookTab,
          }}
        >
          <Tabs.List>
            <Tabs.Tab value="plan" data-testid="training-tab-plan">
              {t("Coach.Training.Tab.Plan")}
            </Tabs.Tab>
            <Tabs.Tab value="materials" data-testid="training-tab-materials">
              {t("Coach.Training.Tab.Materials")}
            </Tabs.Tab>
          </Tabs.List>

          <Tabs.Panel value="plan" pt="md">
            {showReopenedSetup ? (
              <TrainingPlanSetupCard
                dismissing={dismissingSetup}
                dismissError={dismissError}
                onOwnPlan={() => setPlanDialog({ opened: true, suggestion: null })}
                onSuggestionReady={(suggestion) => setPlanDialog({ opened: true, suggestion })}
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
                onEditPlan={() => setPlanDialog({ opened: true, suggestion: null })}
              />
            )}
          </Tabs.Panel>

          <Tabs.Panel value="materials" pt="md">
            {activeView === "materials" && (
              <TrainingMaterialsView reloadKey={reloadNonce} onStoreFatal={setStoreFatal} />
            )}
          </Tabs.Panel>
        </Tabs>
      )}

      <TrainingPlanDialog
        opened={planDialog.opened}
        initialPlan={plan}
        suggestion={planDialog.suggestion}
        onClose={() => setPlanDialog({ opened: false, suggestion: null })}
        onSaved={(saved) => {
          setPlan(saved);
          setReopenedSetup(false);
          setPlanDialog({ opened: false, suggestion: null });
        }}
      />
    </Stack>
  );
}
