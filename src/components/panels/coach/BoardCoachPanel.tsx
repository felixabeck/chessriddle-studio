import { useAtomValue, useStore as useAtomStore } from "jotai";
import { useContext, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { PersonalCoachPanelProps } from "@/components/assistant/PersonalCoachPanel";
import type { PersonalCoachBoardContext } from "@/components/assistant/usePersonalCoachSend";
import { RetryableLazyPanel } from "@/components/common/PanelErrorBoundary";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useTabCommands } from "@/components/tabs/TabCommands";
import { enginesAtom, fileWorkspaceAtom, referenceDbAtom } from "@/state/atoms";
import { coachEngineAtom, effectiveCoachEngine } from "@/state/coach";
import { currentCollectionDatabase, useCollectionCurrency } from "@/state/linkedCollections";
import { refreshRepertoireIndex } from "@/state/repertoireIndex";
import { requestSettingsNavigation } from "@/state/settingsNavigation";
import { useOwnerTabId } from "@/state/tabScope";

const loadPersonalCoachPanel = () => import("@/components/assistant/PersonalCoachPanel");

/**
 * The board layout's Coach panel, in the strip and as its own area alike (step 4, K1): the body of
 * the Coach with the window's one conversation, given what the board shows. The engine is the
 * Coach's engine choice, the reference database the one the explorer uses, and the repertoire
 * files are indexed while the panel is open. With no AI connection the body shows the way to one.
 */
export default function BoardCoachPanel() {
  const { t } = useTranslation();
  const atoms = useAtomStore();
  const { showPageTab } = useTabCommands();
  const tab = useOwnerTabId();
  const tree = useContext(TreeStateContext)!;
  const engines = useAtomValue(enginesAtom);
  const coachEngine = useAtomValue(coachEngineAtom);
  // `undefined` while the engine list loads: the body then waits instead of saying "no engine".
  const engine = engines === undefined ? undefined : effectiveCoachEngine(engines, coachEngine);
  const selectedReference = useAtomValue(referenceDbAtom);
  const referenceDb = currentCollectionDatabase(
    selectedReference,
    useCollectionCurrency(selectedReference),
  );
  const workspace = useAtomValue(fileWorkspaceAtom);
  useEffect(() => {
    void refreshRepertoireIndex(workspace);
  }, [workspace]);

  const board = useMemo<PersonalCoachBoardContext>(
    () => ({
      tab,
      tree,
      engine,
      referenceDb,
      onSent: () => void refreshRepertoireIndex(workspace),
    }),
    [engine, referenceDb, tab, tree, workspace],
  );
  const panelProps = useMemo<PersonalCoachPanelProps>(
    () => ({
      board,
      openSettings: () => {
        requestSettingsNavigation({ kind: "category", category: "coach" }, atoms);
        return showPageTab("settings");
      },
      openEngines: () => void showPageTab("engines"),
    }),
    [atoms, board, showPageTab],
  );

  return (
    <RetryableLazyPanel
      load={loadPersonalCoachPanel}
      panelProps={panelProps}
      operation="personal-coach-panel-load"
      logLabel="Personal Coach panel failed to load"
      loadFailedText={t("PersonalCoach.LoadFailed")}
      retryLabel={t("Common.Retry")}
    />
  );
}
