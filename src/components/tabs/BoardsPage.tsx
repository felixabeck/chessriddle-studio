import { CatchBoundary, type ErrorComponentProps } from "@tanstack/react-router";
import { useAtomValue } from "jotai";
import { useContext, useLayoutEffect, type ReactNode } from "react";
import { useStore } from "zustand";
import { mistakePracticeFamily } from "@/state/atoms";
import { useTabAtom, WorkspaceTabScope } from "@/state/tabScope";
import { useAnalysisTabLayoutKind } from "@/state/boardLayoutKind";
import { holdTabPanel } from "@/state/shownTabPanels";
import BoardTabLayout from "./BoardTabLayout";
import { getTabTreeKey, isRepertoireTab, type Tab } from "@/utils/tabs";
import { isTreelessTrainer } from "@/state/workspaceTypes";
import CrashView from "../CrashView";
import { boardTabPlace, logCrash } from "../crashReport";
import BoardAnalysis from "../boards/BoardAnalysis";
import BoardGame from "../boards/BoardGame";
import { TreeStateContext, TreeStateProvider } from "../common/TreeStateContext";
import MistakePractice from "../panels/analysis/MistakePractice";
import Puzzles from "../puzzles/Puzzles";
import CoordinatesTraining from "../coordinates/CoordinatesTraining";
import EndgameTraining from "../endgames/EndgameTraining";
import TrainingRunTab from "../trainingRun/TrainingRunTab";
import NewTabHome from "./NewTabHome";
import FileFreshnessGate from "./FileFreshnessGate";
import TreeRecoveryGate from "./TreeRecoveryGate";
import { boardTabId, boardTabPanelId } from "./boardTabDom";
import { useTabCommands } from "./TabCommands";
import TimedRunOwner from "@/components/panels/practice/TimedRunOwner";

import "react-mosaic-component/react-mosaic-component.css";

import "@/styles/react-mosaic.css";
import classes from "./BoardsPage.module.css";

export default function BoardsPage() {
  const { tabs, activeTab, closeTab } = useTabCommands();
  const tab = tabs.find((candidate) => candidate.value === activeTab);

  return (
    <div className={classes.tabsContainer}>
      <TimedRunOwner />
      {tab && (
        <TabPanel key={tab.value} tabId={tab.value}>
          {/* A crash stays in its tab: the others stay usable, and their running work goes on. */}
          <CatchBoundary
            getResetKey={() => tab.type}
            errorComponent={CrashedTab}
            onCatch={(error) => logCrash(error, boardTabPlace(tab.type))}
          >
            <TabSwitch tab={tab} closeTab={(tabId) => void closeTab(tabId)} />
          </CatchBoundary>
        </TabPanel>
      )}
    </div>
  );
}

/** The shown tab's panel. A closed tab's state is given back only once its panel is gone. */
function TabPanel({ tabId, children }: { tabId: string; children: ReactNode }) {
  useLayoutEffect(() => holdTabPanel(tabId), [tabId]);
  return (
    <div
      role="tabpanel"
      id={boardTabPanelId(tabId)}
      aria-labelledby={boardTabId(tabId)}
      className={classes.panel}
    >
      {children}
    </div>
  );
}

/**
 * Stands in place of the active tab's content. Retry draws only this tab again. It is a component
 * of its own, and not a closure over the tab, so that a new render of the page keeps its state.
 */
function CrashedTab({ error, reset }: ErrorComponentProps) {
  const { tabs, activeTab } = useTabCommands();
  const tab = tabs.find((candidate) => candidate.value === activeTab);
  return tab && <CrashView error={error} place={boardTabPlace(tab.type)} onRetry={reset} />;
}

function TabSwitch({ tab, closeTab }: { tab: Tab; closeTab: (tabId: string) => void }) {
  if (tab.type === "new") {
    return (
      <WorkspaceTabScope tabId={tab.value}>
        <NewTabHome id={tab.value} />
      </WorkspaceTabScope>
    );
  }
  // These trainers keep no stored tree: no tree store, no recovery gate.
  if (isTreelessTrainer(tab)) {
    return (
      <WorkspaceTabScope tabId={tab.value}>
        <BoardTabLayout>
          {tab.type === "coordinates" ? (
            <CoordinatesTraining id={tab.value} />
          ) : tab.type === "training" ? (
            <TrainingRunTab id={tab.value} />
          ) : (
            <EndgameTraining id={tab.value} />
          )}
        </BoardTabLayout>
      </WorkspaceTabScope>
    );
  }
  return (
    <WorkspaceTabScope tabId={tab.value}>
      <TreeStateProvider id={tab.value} treeKey={getTabTreeKey(tab)}>
        <TreeRecoveryGate tabId={tab.value} treeKey={getTabTreeKey(tab)}>
          {tab.type === "analysis" ? (
            <AnalysisBoardTab tab={tab} closeTab={closeTab} />
          ) : (
            <BoardTabLayout>
              {tab.type === "play" ? <BoardGame tabId={tab.value} /> : <Puzzles id={tab.value} />}
            </BoardTabLayout>
          )}
        </TreeRecoveryGate>
      </TreeStateProvider>
    </WorkspaceTabScope>
  );
}

function AnalysisBoardTab({ tab, closeTab }: { tab: Tab; closeTab: (tabId: string) => void }) {
  const kind = useAnalysisTabLayoutKind(tab);
  const documentId = useStore(useContext(TreeStateContext)!, (s) => s.documentId);
  const mistakePractice = useAtomValue(useTabAtom(mistakePracticeFamily));
  // Practice stands in place of the board for the game it was started on.
  if (mistakePractice && mistakePractice.documentId === documentId) {
    return (
      <FileFreshnessGate tab={tab} closeTab={closeTab}>
        <BoardTabLayout key="mistake-practice">
          <MistakePractice session={mistakePractice} />
        </BoardTabLayout>
      </FileFreshnessGate>
    );
  }
  return (
    <FileFreshnessGate tab={tab} closeTab={closeTab}>
      <BoardTabLayout
        arrangeable
        kind={kind}
        repertoire={isRepertoireTab(tab)}
        book={tab.book !== undefined}
      >
        <BoardAnalysis />
      </BoardTabLayout>
    </FileFreshnessGate>
  );
}
