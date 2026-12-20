import { Center, Text } from "@mantine/core";
import { useAtomValue, useSetAtom, useStore } from "jotai";
import { useEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { MosaicWithoutDragDropContext } from "react-mosaic-component";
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
  secondWindowStateAtom,
  type SecondWindowView,
  secondWindowViewAtom,
  type WindowAreaId,
  type WindowLayout,
} from "@/state/secondWindow";
import { PRODUCT_NAME } from "@/utils/product.json";
import { restoreSecondWindow, secondWindowClosedByUser } from "./lifecycle";
import classes from "./SecondWindowHost.module.css";

const MINIMUM_TILE_PERCENT = 15;

/**
 * The second window's content: a slot for each of its areas, which the board in the main window
 * fills. Mounted once by the app shell, so the window outlives the board tabs and pages.
 */
export default function SecondWindowHost() {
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

  if (!view || layout === null) return null;
  return createPortal(<WindowTiles view={view} layout={layout} />, view.root);
}

function WindowTiles({ view, layout }: { view: SecondWindowView; layout: WindowLayout }) {
  const { t } = useTranslation();
  const setState = useSetAtom(secondWindowStateAtom);
  const engines = useAtomValue(enginesAtom);
  const title = t("Board.SecondWindow.Title");
  useEffect(() => {
    view.window.document.title = `${title} – ${PRODUCT_NAME}`;
  }, [view, title]);

  // An engine that was removed or switched off keeps its stored place but shows no empty tile.
  const goneEngines = useMemo<ReadonlySet<WindowAreaId>>(
    () => new Set(hiddenEngineAreas(layout, engines)),
    [layout, engines],
  );
  const everythingGone = goneEngines.size === arrangementLeaves(layout).length;
  const shown = everythingGone ? layout : shownArrangement(layout, goneEngines);

  return (
    <div className={classes.window} data-second-window="">
      <MosaicWithoutDragDropContext<WindowAreaId>
        value={shown}
        resize={{ minimumPaneSizePercentage: MINIMUM_TILE_PERCENT }}
        onChange={(next) => {
          if (next === null) return;
          setState((state) => ({
            ...state,
            layout: state.layout && applyShownSplits(state.layout, next, goneEngines),
          }));
        }}
        renderTile={(area) => (
          <div className={classes.tile}>
            <Center className={classes.empty} p="md">
              <Text c="dimmed" fz="sm" ta="center">
                {t("Board.SecondWindow.Empty")}
              </Text>
            </Center>
            <TargetHost key={area} target={view.slot(area)} direct />
          </div>
        )}
      />
    </div>
  );
}
