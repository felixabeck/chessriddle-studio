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
import type { TreeStore } from "@/state/store/tree";
import TrainingCardHeader from "./TrainingCardHeader";
import classes from "./TrainingEngineCard.module.css";

/**
 * The engine column of the website's solved view, shared by ChessRiddle training and lesson
 * training: the analysis board's Engines panel runs on the training's tree. It is rendered only once
 * the answer is shown; until then the area under the training column is hidden or belongs to the
 * puzzle. Unmounting the card, or stepping to a position the tree does not hold, stops the search.
 */
export default function TrainingEngineCard({
  id,
  treeStore,
  analysing,
  autoStarted,
  onAutoStarted,
  onOpenAnalysis,
}: {
  id: string;
  treeStore: TreeStore;
  /** The board shows a position of `treeStore` (not one before it). */
  analysing: boolean;
  /** The engine already started by itself once in this tab. */
  autoStarted: boolean;
  onAutoStarted: () => void;
  onOpenAnalysis: (() => void) | null;
}) {
  const { t } = useTranslation();
  const enableAll = useSetAtom(enableAllFamily(id));
  const engines = useAtomValue(enginesAtom);
  const hasLoadedEngine = engines?.some((engine) => engine.loaded) ?? false;
  // One automatic start per tab, counted only once an engine was there to start; afterwards the
  // panel's own play/pause decides.
  useEffect(() => {
    if (autoStarted || !hasLoadedEngine) return;
    enableAll(true);
    onAutoStarted();
  }, [autoStarted, hasLoadedEngine, enableAll, onAutoStarted]);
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
      {analysing ? (
        <div className={classes.body}>
          <TreeStateProvider store={treeStore}>
            <EvalListener />
            <AnalysisPanel />
          </TreeStateProvider>
        </div>
      ) : (
        <Text size="sm" c="dimmed" className={classes.waiting} data-training-engine-waiting>
          {t("Training.EngineAtStart")}
        </Text>
      )}
    </Paper>
  );
}
