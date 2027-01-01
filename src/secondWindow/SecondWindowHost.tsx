import { Button, Center, Stack, Text } from "@mantine/core";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { MosaicWithoutDragDropContext } from "react-mosaic-component";
import { AiChatIcon } from "@/components/common/iconCatalog";
import PanelArea from "@/components/boards/PanelArea";
import { RetryableLazyPanel } from "@/components/common/PanelErrorBoundary";
import { TargetHost } from "@/components/tabs/areaTargets";
import { warnSafely } from "@/platform/errors";
import { tauriSubscriptions } from "@/platform/tauri";
import { useTauriListener } from "@/platform/useTauriListener";
import { enginesAtom } from "@/state/atoms";
import {
  applyShownSplits,
  arrangementLeaves,
  hiddenEngineAreas,
  shownArrangement,
} from "@/state/boardArrangement";
import {
  boardAbsentPanelsAtom,
  secondWindowStateAtom,
  type SecondWindowView,
  secondWindowViewAtom,
  type WindowAreaId,
  type WindowLayout,
  withoutDeletedEngines,
} from "@/state/secondWindow";
import { PRODUCT_NAME } from "@/utils/product.json";
import {
  replaceWindowLayout,
  restoreSecondWindow,
  returnFromSecondWindow,
  secondWindowClosedByUser,
} from "./lifecycle";
import SecondWindowScope from "./SecondWindowScope";
import classes from "./SecondWindowHost.module.css";

const MINIMUM_TILE_PERCENT = 15;
const NOTHING_HIDDEN: ReadonlySet<WindowAreaId> = new Set();
const loadPersonalCoachPanel = () => import("@/components/assistant/PersonalCoachPanel");

/**
 * The second window's content: a slot for each of its areas, which the board in the main window
 * fills. Without a board the Coach still works there, as it does in its dock. Mounted once by the app shell, so the window outlives the board tabs and pages.
 */
export default function SecondWindowHost({
  coachWithoutBoard,
  openSettings,
}: {
  /** Whether the Coach can be used and no analysis board is shown to draw it. */
  coachWithoutBoard: boolean;
  openSettings: () => Promise<void>;
}) {
  const store = useStore();
  const view = useAtomValue(secondWindowViewAtom);
  const { layout } = useAtomValue(secondWindowStateAtom);

  useTauriListener(
    tauriSubscriptions.secondWindowChanged,
    ({ payload: { change } }) => {
      if (change.kind === "closed") secondWindowClosedByUser(store);
      else store.set(secondWindowStateAtom, (state) => ({ ...state, screen: change.screen }));
    },
    { onError: (error) => warnSafely(`Second window listener failed: ${error.message}`) },
  );
  useEffect(() => {
    void restoreSecondWindow(store);
  }, [store]);

  const engines = useAtomValue(enginesAtom);
  useEffect(() => {
    if (layout === null || engines === undefined) return;
    const rest = withoutDeletedEngines(layout, engines);
    if (rest !== layout) replaceWindowLayout(store, rest);
  }, [store, layout, engines]);

  if (!view || layout === null) return null;
  return (
    <>
      {createPortal(<WindowTiles view={view} layout={layout} />, view.root)}
      {coachWithoutBoard &&
        arrangementLeaves(layout).includes("coach") &&
        createPortal(<CoachArea openSettings={openSettings} />, view.slot("coach"))}
    </>
  );
}

/** The dock's Coach, with its one conversation, as a panel of the second window. */
function CoachArea({ openSettings }: { openSettings: () => Promise<void> }) {
  const { t } = useTranslation();
  const store = useStore();
  return (
    <SecondWindowScope>
      <PanelArea
        panel="coach"
        title={t("Board.Tabs.Coach")}
        icon={<AiChatIcon size="1rem" />}
        inWindow
        onReturn={() => returnFromSecondWindow(store, "coach")}
      >
        <RetryableLazyPanel
          load={loadPersonalCoachPanel}
          panelProps={{ openSettings }}
          operation="personal-coach-panel-load"
          logLabel="Personal Coach panel failed to load"
          loadFailedText={t("PersonalCoach.LoadFailed")}
          retryLabel={t("Common.Retry")}
        />
      </PanelArea>
    </SecondWindowScope>
  );
}

function WindowTiles({ view, layout }: { view: SecondWindowView; layout: WindowLayout }) {
  const { t } = useTranslation();
  const setState = useSetAtom(secondWindowStateAtom);
  const store = useStore();
  const engines = useAtomValue(enginesAtom);
  const absentPanels = useAtomValue(boardAbsentPanelsAtom);
  const title = t("Board.SecondWindow.Title");
  useEffect(() => {
    view.window.document.title = `${title} – ${PRODUCT_NAME}`;
  }, [view, title]);

  // An engine that was switched off and a panel the open board does not have keep their stored
  // places but show no empty tile, unless the window would have no tile at all.
  const hidden = useMemo<ReadonlySet<WindowAreaId>>(() => {
    const gone = new Set<WindowAreaId>([...hiddenEngineAreas(layout, engines), ...absentPanels]);
    return arrangementLeaves(layout).every((area) => gone.has(area)) ? NOTHING_HIDDEN : gone;
  }, [layout, engines, absentPanels]);
  const shown = shownArrangement(layout, hidden);

  return (
    <div className={classes.window} data-second-window="">
      <MosaicWithoutDragDropContext<WindowAreaId>
        value={shown}
        resize={{ minimumPaneSizePercentage: MINIMUM_TILE_PERCENT }}
        onChange={(next) => {
          if (next === null) return;
          setState((state) => ({
            ...state,
            layout: state.layout && applyShownSplits(state.layout, next, hidden),
          }));
        }}
        renderTile={(area) => (
          <div className={classes.tile}>
            <Center className={classes.empty} p="md">
              <Stack align="center" gap="sm">
                <Text c="dimmed" fz="sm" ta="center">
                  {t("Board.SecondWindow.Empty")}
                </Text>
                <Button
                  variant="default"
                  size="xs"
                  onClick={() => returnFromSecondWindow(store, area)}
                >
                  {t("Board.SecondWindow.Return")}
                </Button>
              </Stack>
            </Center>
            <TargetHost key={area} target={view.slot(area)} direct />
          </div>
        )}
      />
    </div>
  );
}
