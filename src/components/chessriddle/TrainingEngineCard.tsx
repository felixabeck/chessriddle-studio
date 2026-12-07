import { Paper, Text } from "@mantine/core";
import { useAtomValue, useSetAtom } from "jotai";
import { useEffect } from "react";
import EvalListener from "@/components/boards/EvalListener";
import { useTranslation } from "react-i18next";
import IconAction from "@/components/common/IconAction";
import { AnalysisIcon, emojiOf } from "@/components/common/iconCatalog";
import { TreeStateProvider } from "@/components/common/TreeStateContext";
import AnalysisPanel from "@/components/panels/analysis/AnalysisPanel";
import { enableAllFamily, enginesAtom } from "@/state/atoms";
import type { TrainingSession } from "@/state/chessRiddleTraining";
import { chessRiddleTrainingSessions as sessions } from "@/state/chessRiddleTraining";
import TrainingCardHeader from "./TrainingCardHeader";
import classes from "./TrainingEngineCard.module.css";

/**
 * The engine column of the website's solved view: after a verdict the analysis board's Engines
 * panel runs on the Variation Tree. Before it, only a placeholder; leaving the verdict unmounts the
 * listener, which stops the search.
 */
export default function TrainingEngineCard({
  id,
  state,
  onOpenAnalysis,
}: {
  id: string;
  state: TrainingSession;
  onOpenAnalysis: (() => void) | null;
}) {
  const { t } = useTranslation();
  const enableAll = useSetAtom(enableAllFamily(id));
  const engines = useAtomValue(enginesAtom);
  const hasLoadedEngine = engines?.some((engine) => engine.loaded) ?? false;
  const verdict = state.phase === "verdict" && state.treeStore !== null;
  // At Start the board shows the position before the entrance move, which the tree does not hold.
  const analysing = verdict && !state.atStart;
  // One automatic start per tab, counted only once an engine was there to start; afterwards the
  // panel's own play/pause decides.
  useEffect(() => {
    if (!verdict || state.engineAutoStarted || !hasLoadedEngine) return;
    enableAll(true);
    sessions.markEngineAutoStarted(id);
  }, [verdict, state.engineAutoStarted, hasLoadedEngine, enableAll, id]);
  return (
    <Paper withBorder className={classes.card} data-training-engine>
      <TrainingCardHeader glyph={emojiOf("engine")} title={t("Common.Engine")}>
        {onOpenAnalysis && (
          <IconAction
            variant="subtle"
            label={t("Training.OpenInAnalysis")}
            onClick={onOpenAnalysis}
          >
            <AnalysisIcon size={18} />
          </IconAction>
        )}
      </TrainingCardHeader>
      {analysing && state.treeStore ? (
        <div className={classes.body}>
          <TreeStateProvider store={state.treeStore}>
            <EvalListener />
            <AnalysisPanel />
          </TreeStateProvider>
        </div>
      ) : (
        <Text size="sm" c="dimmed" className={classes.waiting} data-training-engine-waiting>
          {verdict ? t("Training.EngineAtStart") : t("Training.EngineWaiting")}
        </Text>
      )}
    </Paper>
  );
}
