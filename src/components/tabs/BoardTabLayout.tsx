import { useAtom, useAtomValue, useSetAtom, useStore as useAtomStore } from "jotai";
import {
  createContext,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Mosaic, type MosaicNode } from "react-mosaic-component";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { hasScoresheetPhotoPanel } from "@/utils/scoresheet";
import { useRootFontPx } from "@/hooks/useRootFontPx";
import { useMeasuredElementSize } from "@/hooks/useMeasuredElementSize";
import {
  applyShownSplits,
  arrangementEngineAreas,
  arrangementLeaves,
  arrangementPanelAreas,
  engineAreaId,
  BASE_AREA_IDS,
  BOARD_AREA_IDS,
  type BoardAreaId,
  type BoardArrangement,
  canTakeOutEngine,
  canTakeOutPanel,
  type EngineAreaId,
  type HideableAreaId,
  hasStripPanel,
  hiddenEngineAreas,
  isEngineArea,
  isPanelArea,
  type PanelAreaId,
  placeArea,
  type PlacementSide,
  resolveArrangementEngines,
  returnEngineArea,
  returnPanelArea,
  shownArrangement,
} from "@/state/boardArrangement";
import { enginesAtom } from "@/state/atoms";
import { coachEnabledAtom } from "@/state/coach";
import type { BoardLayoutKind } from "@/state/layoutPresets";
import { boardLayoutFamily, type ViewId, windowsStateAtom } from "@/state/layoutStorage";
import {
  AREA_HEIGHT_FLOOR_REM,
  AREA_WIDTH_FLOOR_REM,
  arrangementFitsWidth,
  ENGINE_AREA_HEIGHT_FLOOR_REM,
  engineAreaWidthFloor,
  enforceLeafFloors,
  needsTwoPaneStack,
  resizeBesideDivider,
  tabsAreaFloor,
} from "@/state/paneLayout";
import {
  boardAbsentPanelsAtom,
  secondWindowAreasAtom,
  secondWindowStateAtom,
  switchEngineCards,
  secondWindowViewAtom,
  type WindowAreaId,
} from "@/state/secondWindow";
import { normalizeError, warnSafely } from "@/platform/errors";
import { loadSecondWindow } from "@/secondWindow/load";
import { createAreaTarget, TargetHost } from "./areaTargets";
import BoardArrangeOverlay from "./BoardArrangeOverlay";
import { BoardNotationVisibilityContext } from "./boardNotationVisibility";
import classes from "./BoardsPage.module.css";
import { type EngineCardReorderOptions, useBoardArranging } from "./useBoardArranging";

// Mosaic stops a divider at the ends of its own pair of panes. The drag has to push the panes past
// that pair too, so the pointer is reported from anywhere and `resizeBesideDivider` sets the limits.
const UNLIMITED_PERCENT = -1e6;
const resize = { minimumPaneSizePercentage: UNLIMITED_PERCENT };
const EMPTY_PANEL_SET: ReadonlySet<PanelAreaId> = new Set();
const EMPTY_ENGINE_SET: ReadonlySet<EngineAreaId> = new Set();
const EMPTY_WINDOW_SET: ReadonlySet<WindowAreaId> = new Set();

export interface BoardArrangementContextValue {
  /** Panel areas currently shown as their own tiles on the board. */
  shownPanelAreas: ReadonlySet<PanelAreaId>;
  /** Engine areas currently shown as their own tiles on the board. */
  shownEngineAreas: ReadonlySet<EngineAreaId>;
  /** Areas shown in the second window instead of on the board or in the tab strip. */
  windowAreas: ReadonlySet<WindowAreaId>;
  /** Brings `area` back from the second window to its place here. */
  returnFromWindow: (area: WindowAreaId) => Promise<void>;
  /** Keeps the notation's place on the board, for what else is drawn there. */
  keepNotationHere: (kept: boolean) => void;
  /** Portal destination element for `area`: the second window's, or the one this mount owns. */
  getAreaTarget: (area: BoardAreaId) => HTMLElement | undefined;
  /** Whether the analysis board's own arrangement is currently displayed and arrangeable. */
  arrangingAvailable: boolean;
  /** Whether `panel` is in the strip and can be taken out without breaking the strip rule. */
  canTakeOut: (panel: PanelAreaId) => boolean;
  /** Whether `area` is in the Engines list and the cards on the board and in the second window leave room. */
  canTakeOutEngine: (area: EngineAreaId) => boolean;
  /** Returns a panel area back to the tab strip. */
  returnPanel: (panel: PanelAreaId) => void;
  /** Returns a pulled-out engine area back to the Engines panel. */
  returnEngine: (area: EngineAreaId) => void;
  /** Puts engine `to` where the pulled-out engine `from` is; two shown engines trade places. */
  switchEngine: (from: EngineAreaId, to: EngineAreaId, toIsShown: boolean) => void;
  /** Registers a listener invoked whenever a panel area returns to the tab strip. */
  registerReturnListener: (listener: ((panel: PanelAreaId) => void) | null) => void;
  /** Starts a pointer-capture drag for `area` (with optional reorder slots for engine cards). */
  beginDrag: (
    area: BoardAreaId,
    event: ReactPointerEvent<HTMLElement>,
    reorder?: EngineCardReorderOptions,
  ) => void;
  /** Suppresses the trailing click after a drag gesture finishes. */
  consumeSuppressedClick: (event: ReactMouseEvent) => void;
  /** Starts keyboard/click placing for `area`, returning focus on cancel to `originArea`. */
  startPlacing: (area: BoardAreaId, originArea?: BoardAreaId) => void;
  /** Whether the tab strip is hidden from the displayed arrangement. */
  tabsHidden: boolean;
  /** Hides or shows the tab strip; it keeps its place and size in the arrangement. */
  setTabsHidden: (hidden: boolean) => void;
}

const NOTATION_HIDDEN: ReadonlySet<BoardAreaId> = new Set<BoardAreaId>(["bottomRight"]);

export const BoardArrangementContext = createContext<BoardArrangementContextValue>({
  shownPanelAreas: EMPTY_PANEL_SET,
  shownEngineAreas: EMPTY_ENGINE_SET,
  windowAreas: EMPTY_WINDOW_SET,
  returnFromWindow: () => Promise.resolve(),
  keepNotationHere: () => undefined,
  getAreaTarget: () => undefined,
  arrangingAvailable: false,
  canTakeOut: () => false,
  canTakeOutEngine: () => false,
  returnPanel: () => undefined,
  returnEngine: () => undefined,
  switchEngine: () => undefined,
  registerReturnListener: () => undefined,
  beginDrag: () => undefined,
  consumeSuppressedClick: () => undefined,
  startPlacing: () => undefined,
  tabsHidden: false,
  setTabsHidden: () => undefined,
});

type BoardTabLayoutProps =
  | {
      children: ReactNode;
      /** Whether this tab uses the analysis board's stored arrangement. */
      arrangeable: true;
      /** Which analysis tab kind's live layout this board shows and edits. */
      kind: BoardLayoutKind;
      /**
       * Whether the board is a repertoire board (`isRepertoireTab`), which alone has the Repertoire
       * panel. A stored layout's Repertoire area is hidden on every other board.
       */
      repertoire: boolean;
      /** Whether the tab has a chess book beside its board, which alone has the Book panel. */
      book?: boolean;
    }
  | {
      children: ReactNode;
      arrangeable?: false;
      kind?: undefined;
      book?: undefined;
      repertoire?: undefined;
    };

export default function BoardTabLayout({
  children,
  arrangeable = false,
  kind,
  repertoire = false,
  book = false,
}: BoardTabLayoutProps) {
  const [windowsState, setWindowsState] = useAtom(windowsStateAtom);
  const [kindLayout, setKindLayout] = useAtom(boardLayoutFamily(kind ?? "game"));
  const storedArrangement = kindLayout.arrangement;
  const tabsHiddenStored = kindLayout.tabsHidden;
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const treeStore = useContext(TreeStateContext);
  const hasScoresheetPhoto = useSyncExternalStore(
    useCallback((listener) => (treeStore ? treeStore.subscribe(listener) : () => {}), [treeStore]),
    () => (treeStore ? hasScoresheetPhotoPanel(treeStore.getState()) : false),
  );
  const engines = useAtomValue(enginesAtom);
  const atoms = useAtomStore();
  const windowView = useAtomValue(secondWindowViewAtom);
  const openWindowAreas = useAtomValue(secondWindowAreasAtom);
  const [notationKept, setNotationKept] = useState(false);
  // For the rules of taking out: an engine that is switched off keeps its place, so it counts.
  const takenToWindow = arrangeable ? openWindowAreas : EMPTY_WINDOW_SET;
  const windowAreas = useMemo<ReadonlySet<WindowAreaId>>(() => {
    if (!arrangeable) return EMPTY_WINDOW_SET;
    // An engine that is not loaded has no card, and the notation's place here may be needed.
    return new Set(
      [...openWindowAreas].filter((area) => {
        if (area === "bottomRight") return !notationKept;
        if (!isEngineArea(area)) return true;
        return engines?.some((engine) => engine.loaded && engineAreaId(engine.id) === area);
      }),
    );
  }, [arrangeable, openWindowAreas, engines, notationKept]);
  const { ref, width, height } = useMeasuredElementSize();
  const rootFont = useRootFontPx();
  const returnListenerRef = useRef<((panel: PanelAreaId) => void) | null>(null);

  const setStoredArrangement = useCallback(
    (update: BoardArrangement | ((prev: BoardArrangement) => BoardArrangement)) => {
      setKindLayout((prev) => {
        const next = typeof update === "function" ? update(prev.arrangement) : update;
        return next === prev.arrangement ? prev : { ...prev, arrangement: next };
      });
    },
    [setKindLayout],
  );

  const setTabsHidden = useCallback(
    (hidden: boolean) => {
      setKindLayout((prev) =>
        prev.tabsHidden === hidden ? prev : { ...prev, tabsHidden: hidden },
      );
    },
    [setKindLayout],
  );

  // Resolve engine placeholders and prune deleted real engine leaves once the engine list loads.
  useEffect(() => {
    if (!arrangeable || engines === undefined) return;
    const resolved = resolveArrangementEngines(storedArrangement, engines);
    if (resolved !== storedArrangement) {
      setStoredArrangement(resolved);
    }
  }, [arrangeable, engines, storedArrangement, setStoredArrangement]);

  // The tab strip is hidden only from the analysis board's arrangement; other boards and the
  // stacked and too-narrow layouts below always show it.
  const tabsHiddenHere = arrangeable && tabsHiddenStored;
  const absentPanels = useMemo<ReadonlySet<PanelAreaId>>(() => {
    const next = new Set<PanelAreaId>();
    if (!coachEnabled) next.add("coach");
    if (!hasScoresheetPhoto) next.add("photo");
    if (!book) next.add("book");
    if (!repertoire) next.add("repertoire");
    return next;
  }, [coachEnabled, hasScoresheetPhoto, book, repertoire]);
  // The second window leaves the same panels out. Before the paint, so no empty tile shows first.
  const setBoardAbsentPanels = useSetAtom(boardAbsentPanelsAtom);
  useLayoutEffect(() => {
    if (!arrangeable) return;
    setBoardAbsentPanels(absentPanels);
    return () => setBoardAbsentPanels(EMPTY_PANEL_SET);
  }, [arrangeable, absentPanels, setBoardAbsentPanels]);
  const hiddenAreas = useMemo<ReadonlySet<HideableAreaId>>(() => {
    const next = new Set<HideableAreaId>(absentPanels);
    if (tabsHiddenHere) next.add("topRight");
    for (const area of hiddenEngineAreas(storedArrangement, engines)) {
      next.add(area);
    }
    for (const area of windowAreas) next.add(area);
    // A layout can tile every panel the second window leaves over; a strip without one is empty.
    if (!hasStripPanel(storedArrangement, windowAreas)) next.add("topRight");
    return next;
  }, [absentPanels, tabsHiddenHere, storedArrangement, engines, windowAreas]);
  const displayedArrangement = useMemo(
    () => shownArrangement(storedArrangement, hiddenAreas),
    [storedArrangement, hiddenAreas],
  );

  const [notationHiddenHere, setNotationHidden] = useState(false);
  const notationHidden = notationHiddenHere || windowAreas.has("bottomRight");
  const displayedWindowsNode = useMemo(
    () =>
      notationHidden && windowsState.currentNode
        ? shownArrangement(windowsState.currentNode, NOTATION_HIDDEN)
        : windowsState.currentNode,
    [notationHidden, windowsState.currentNode],
  );
  const stackedAreaIds = notationHidden
    ? BASE_AREA_IDS.filter((id) => id !== "bottomRight")
    : BASE_AREA_IDS;

  const stacked = needsTwoPaneStack(width, rootFont);
  // Three cases for an analysis tab: stacked below two pane floors, the shown arrangement when it
  // fits, or the shared three-area layout from `windowsState` while the window is too narrow.
  const useArrangement =
    arrangeable && !stacked && arrangementFitsWidth(displayedArrangement, width, rootFont);
  const tabsHidden = useArrangement && tabsHiddenHere;
  // No area gets smaller than its title bar, the tabs than their line, or a pulled-out engine card
  // narrower than its compact header, whether a divider is dragged, the window shrinks, or a
  // smaller split was stored before.
  const leafFloor = useCallback(
    (leaf: BoardAreaId, axis: "row" | "column") => {
      if (axis === "row") {
        return isEngineArea(leaf)
          ? engineAreaWidthFloor(rootFont)
          : AREA_WIDTH_FLOOR_REM * rootFont;
      }
      if (leaf === "topRight") return tabsAreaFloor(rootFont);
      return (isEngineArea(leaf) ? ENGINE_AREA_HEIGHT_FLOOR_REM : AREA_HEIGHT_FLOOR_REM) * rootFont;
    },
    [rootFont],
  );
  const mosaicArrangement = useMemo(
    () => enforceLeafFloors(displayedArrangement, { width, height }, leafFloor),
    [displayedArrangement, width, height, leafFloor],
  );
  const mosaicWindowsNode = useMemo(
    () =>
      displayedWindowsNode && enforceLeafFloors(displayedWindowsNode, { width, height }, leafFloor),
    [displayedWindowsNode, width, height, leafFloor],
  );
  // The arrangement when the current divider drag began. Every press forgets the previous drag's.
  const dragStart = useRef<MosaicNode<BoardAreaId> | null>(null);
  const resizeDragged = <Leaf extends BoardAreaId>(
    shownNode: MosaicNode<Leaf>,
    next: MosaicNode<Leaf>,
  ): MosaicNode<Leaf> => {
    dragStart.current ??= shownNode;
    // A start left by the other layout has another shape, which `resizeBesideDivider` ignores.
    const start = dragStart.current as MosaicNode<Leaf>;
    return resizeBesideDivider(start, shownNode, next, { width, height }, leafFloor);
  };
  const mode: "stacked" | "mosaic" = stacked ? "stacked" : "mosaic";

  // React owns the hosts, while this mount owns the portal destinations.
  // Moving destinations preserves Mantine's one-time target lookup and child state.
  const [targets] = useState<Map<BoardAreaId, HTMLDivElement>>(
    () => new Map(BOARD_AREA_IDS.map((id) => [id, createAreaTarget(id)])),
  );
  const storedEngineAreas = useMemo(
    () => arrangementEngineAreas(storedArrangement),
    [storedArrangement],
  );
  const activeAreaIds = useMemo<ReadonlySet<BoardAreaId>>(
    () => new Set<BoardAreaId>([...BOARD_AREA_IDS, ...storedEngineAreas]),
    [storedEngineAreas],
  );
  for (const engineArea of storedEngineAreas) {
    if (!targets.has(engineArea)) {
      targets.set(engineArea, createAreaTarget(engineArea));
    }
  }
  useEffect(() => {
    for (const id of [...targets.keys()]) {
      if (!activeAreaIds.has(id)) targets.delete(id);
    }
  }, [targets, activeAreaIds]);

  const getAreaTarget = useCallback(
    (area: BoardAreaId): HTMLElement | undefined => {
      if (windowView && (windowAreas as ReadonlySet<BoardAreaId>).has(area)) {
        return windowView.slot(area as WindowAreaId);
      }
      return activeAreaIds.has(area) ? targets.get(area) : undefined;
    },
    [targets, activeAreaIds, windowView, windowAreas],
  );

  const registerReturnListener = useCallback((listener: ((panel: PanelAreaId) => void) | null) => {
    returnListenerRef.current = listener;
  }, []);

  const returnPanel = useCallback(
    (panel: PanelAreaId) => {
      returnListenerRef.current?.(panel);
      setStoredArrangement((stored) => returnPanelArea(stored, panel));
    },
    [setStoredArrangement],
  );

  const returnFromWindow = useCallback(
    async (area: WindowAreaId) => {
      const { returnFromSecondWindow } = await loadSecondWindow();
      // A panel without a tile of its own comes back to the strip, which then shows it.
      if (isPanelArea(area) && !arrangementPanelAreas(storedArrangement).includes(area)) {
        returnListenerRef.current?.(area);
      }
      returnFromSecondWindow(atoms, area);
    },
    [atoms, storedArrangement],
  );

  const returnEngineLeaf = useCallback(
    (area: EngineAreaId) => {
      setStoredArrangement((stored) => returnEngineArea(stored, area));
    },
    [setStoredArrangement],
  );

  const handlePlace = useCallback(
    (area: BoardAreaId, target: BoardAreaId, side: PlacementSide) => {
      setStoredArrangement((stored) => placeArea(stored, area, target, side, takenToWindow));
    },
    [setStoredArrangement, takenToWindow],
  );

  const canTakeOut = useCallback(
    (panel: PanelAreaId) => canTakeOutPanel(storedArrangement, panel, takenToWindow),
    [storedArrangement, takenToWindow],
  );

  const canTakeOutEngineHere = useCallback(
    (area: EngineAreaId) => canTakeOutEngine(storedArrangement, area, takenToWindow),
    [storedArrangement, takenToWindow],
  );

  const arranging = useBoardArranging({
    enabled: useArrangement,
    layoutRef: ref,
    targets,
    storedArrangement,
    displayedArrangement,
    hiddenAreas,
    windowAreas: takenToWindow,
    width,
    rootFont,
    onPlace: handlePlace,
    onReturn: returnPanel,
    onReturnEngine: returnEngineLeaf,
  });

  const { scheduleEngineReturnFocus, scheduleEngineSwitchFocus } = arranging;
  const returnEngine = useCallback(
    (area: EngineAreaId) => {
      scheduleEngineReturnFocus(area);
      returnEngineLeaf(area);
    },
    [scheduleEngineReturnFocus, returnEngineLeaf],
  );

  const switchEngine = useCallback(
    (from: EngineAreaId, to: EngineAreaId, toIsShown: boolean) => {
      const { layout } = atoms.get(secondWindowStateAtom);
      const next = switchEngineCards(storedArrangement, layout, from, to, toIsShown);
      if (next.board !== storedArrangement) {
        scheduleEngineSwitchFocus(to);
        setStoredArrangement(next.board);
      }
      if (next.layout === layout) return;
      atoms.set(secondWindowStateAtom, (state) => ({ ...state, layout: next.layout }));
      if (next.layout !== null) return;
      // Its only area was the hidden place of the engine that now has a card here.
      loadSecondWindow().then(
        ({ replaceWindowLayout }) => replaceWindowLayout(atoms, null),
        (error: unknown) => warnSafely(`Second window: ${normalizeError(error).message}`),
      );
    },
    [atoms, storedArrangement, scheduleEngineSwitchFocus, setStoredArrangement],
  );

  const resolveEngineName = useCallback(
    (engineId: string) => engines?.find((engine) => engine.id === engineId)?.name,
    [engines],
  );

  const shownPanelAreas = useMemo<ReadonlySet<PanelAreaId>>(
    () => (useArrangement ? new Set(arrangementPanelAreas(displayedArrangement)) : EMPTY_PANEL_SET),
    [useArrangement, displayedArrangement],
  );

  const shownEngineAreas = useMemo<ReadonlySet<EngineAreaId>>(
    () =>
      useArrangement ? new Set(arrangementEngineAreas(displayedArrangement)) : EMPTY_ENGINE_SET,
    [useArrangement, displayedArrangement],
  );

  const arrangementContext = useMemo<BoardArrangementContextValue>(
    () => ({
      shownPanelAreas,
      shownEngineAreas,
      windowAreas,
      returnFromWindow,
      keepNotationHere: setNotationKept,
      getAreaTarget,
      arrangingAvailable: useArrangement,
      canTakeOut,
      canTakeOutEngine: canTakeOutEngineHere,
      returnPanel,
      returnEngine,
      switchEngine,
      registerReturnListener,
      beginDrag: arranging.beginDrag,
      consumeSuppressedClick: arranging.consumeSuppressedClick,
      startPlacing: arranging.startPlacing,
      tabsHidden,
      setTabsHidden,
    }),
    [
      shownPanelAreas,
      shownEngineAreas,
      windowAreas,
      returnFromWindow,
      getAreaTarget,
      useArrangement,
      canTakeOut,
      canTakeOutEngineHere,
      returnPanel,
      returnEngine,
      switchEngine,
      registerReturnListener,
      arranging.beginDrag,
      arranging.consumeSuppressedClick,
      arranging.startPlacing,
      tabsHidden,
      setTabsHidden,
    ],
  );

  const shown: readonly BoardAreaId[] = stacked
    ? stackedAreaIds
    : useArrangement
      ? arrangementLeaves(displayedArrangement)
      : displayedWindowsNode
        ? arrangementLeaves(displayedWindowsNode)
        : [];

  return (
    <>
      <div
        ref={ref}
        className={classes.boardLayout}
        data-board-layout={mode}
        onPointerDownCapture={(event) => {
          // A second finger during a drag is not a new drag.
          if (event.isPrimary) dragStart.current = null;
        }}
      >
        {stacked ? (
          <div className={classes.boardStack}>
            {stackedAreaIds.map((id) => (
              <TargetHost key={id} target={targets.get(id)!} />
            ))}
          </div>
        ) : useArrangement ? (
          <Mosaic<BoardAreaId>
            key="arrangement"
            renderTile={(id) => {
              const target = targets.get(id);
              return target ? <TargetHost target={target} direct /> : <></>;
            }}
            value={mosaicArrangement}
            onChange={(next) => {
              if (next === null) return;
              const resized = resizeDragged(mosaicArrangement, next);
              setStoredArrangement((stored) => applyShownSplits(stored, resized, hiddenAreas));
            }}
            resize={resize}
          />
        ) : (
          <Mosaic<ViewId>
            key="mosaic"
            renderTile={(id) => <TargetHost target={targets.get(id)!} direct />}
            value={mosaicWindowsNode}
            onChange={(next) => {
              const currentNode =
                next && mosaicWindowsNode ? resizeDragged(mosaicWindowsNode, next) : next;
              setWindowsState((prev) => ({
                currentNode:
                  notationHidden && currentNode && prev.currentNode
                    ? applyShownSplits(prev.currentNode, currentNode, NOTATION_HIDDEN)
                    : currentNode,
              }));
            }}
            resize={resize}
          />
        )}
        <div hidden>
          {[...targets.entries()]
            .filter(([id]) => activeAreaIds.has(id) && !shown.includes(id))
            .map(([id, target]) => (
              <TargetHost key={id} target={target} />
            ))}
        </div>
        {(useArrangement || arranging.dragPreview !== null) && (
          <BoardArrangeOverlay
            dragPreview={arranging.dragPreview}
            placing={useArrangement ? arranging.placing : null}
            onSelectTarget={arranging.applyPlacingTarget}
            onCancelPlacing={arranging.cancelPlacing}
            resolveEngineName={resolveEngineName}
          />
        )}
      </div>
      <BoardArrangementContext.Provider value={arrangementContext}>
        <BoardNotationVisibilityContext.Provider value={setNotationHidden}>
          {children}
        </BoardNotationVisibilityContext.Provider>
      </BoardArrangementContext.Provider>
    </>
  );
}
