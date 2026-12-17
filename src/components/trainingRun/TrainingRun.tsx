import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import ChessRiddleTraining from "@/components/chessriddle/ChessRiddleTraining";
import ConfirmModal from "@/components/common/ConfirmModal";
import CoordinatesTraining from "@/components/coordinates/CoordinatesTraining";
import {
  initialTrainingRunTab,
  runSubject,
  trainingRuns as runs,
  type TrainingRunTab,
} from "@/state/trainingRun";
import { currentSection } from "@/utils/trainingRun";
import RunBar from "./RunBar";
import RunSetup from "./RunSetup";
import RunSummary from "./RunSummary";

const NO_RUN = initialTrainingRunTab();

/** A pure read: a render of a tab that is closing never recreates its state. */
function useTrainingRunTab(id: string) {
  const subscribe = useCallback((listener: () => void) => runs.subscribe(id, listener), [id]);
  const snapshot = useCallback(() => runs.get(id) ?? NO_RUN, [id]);
  return useSyncExternalStore(subscribe, snapshot);
}

/** The website's training session: its setup, one exercise after the other, and its summary. */
export default function TrainingRun({ id }: { id: string }) {
  const { t } = useTranslation();
  const state = useTrainingRunTab(id);
  return (
    <>
      <RunView id={id} state={state} />
      <ConfirmModal
        opened={state.replacing !== null}
        onClose={() => void runs.settleReplacement(id, false)}
        onConfirm={() => void runs.settleReplacement(id, true)}
        title={t("TrainingRun.Replace.Title")}
        description={t("TrainingRun.Replace.Message")}
        confirmLabel={t("TrainingRun.Replace.Confirm")}
        irreversible={false}
      />
    </>
  );
}

function RunView({ id, state }: { id: string; state: TrainingRunTab }) {
  const { view, run, pointer, finished, saving, ending } = state;
  // Also after the account changed, which empties the setup.
  const unread = state.active.status === "idle" || state.plans.status === "idle";
  useEffect(() => {
    if (view === "setup" && unread) runs.open(id);
  }, [id, view, unread]);

  if (view === "setup" || !run) return <RunSetup id={id} state={state} />;
  if (view === "summary") return <RunSummary id={id} state={state} run={run} />;
  const content = currentSection(run, pointer)?.content;
  const lead = <RunBar id={id} state={state} run={run} />;
  const nextDisabled = !finished || saving || ending;
  const onNext = () => void runs.next(id);
  if (content?.kind !== "coordinates")
    return (
      <ChessRiddleTraining
        id={id}
        lead={lead}
        run={{
          nextDisabled,
          // Without a verdict a finished exercise is a skipped one.
          skipped: finished,
          onNext,
          onSkip: () => void runs.skip(id),
        }}
      />
    );
  const { mode, seconds, showCoordinates, showPieces } = content;
  return (
    <CoordinatesTraining
      // Every round is an exercise of its own.
      key={pointer.results}
      id={id}
      run={{
        config: { mode, seconds, showCoordinates, showPieces },
        subject: runSubject(run),
        lead,
        nextDisabled,
        onNext,
      }}
    />
  );
}
