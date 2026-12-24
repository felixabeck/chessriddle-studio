import { useOwnerTab, useTabAtom } from "@/state/tabScope";
import type { RepertoireColor } from "@/components/files/repertoireColor";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabStoredFile, isTreeTab, type TreeTab } from "@/utils/tabFiles";
import { useFileFreshness } from "@/state/fileFreshness";
import { lineGameComments, type LineComment } from "@/state/repertoireDocument";
import { useTabRepertoireDocument } from "@/components/panels/practice/useRepertoireDocument";
import {
  Box,
  Group,
  Menu,
  Overlay,
  Paper,
  ScrollArea,
  SegmentedControl,
  Stack,
  Table,
  Text,
  UnstyledButton,
  Button,
} from "@mantine/core";
import {
  BadgeAlert,
  Check,
  Split,
  MessageSquare,
  MessageSquareText,
  Eye,
  EyeOff,
  Grid2x2,
  SlidersHorizontal,
  TableProperties,
  Timer,
  Gauge,
  Plus,
  ChevronDown,
  ChevronRight,
  Crosshair,
  ChevronsDownUp,
  ChevronsUpDown,
} from "lucide-react";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { useAtom, useAtomValue } from "jotai";
import {
  memo,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { NotationDiagramBoard } from "@/components/boards/NotationDiagramBoard";
import { GameEndRow, ResultFallback } from "@/components/boards/GameResult";
import { useHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { TreeStore } from "@/state/store/tree";
import { isTreeViewDeferred, useTreeView, useTreeViewDeferred } from "@/state/deferredTreeView";
import { MoveComments } from "@/components/common/Comment";
import IconAction from "@/components/common/IconAction";
import { EngineIcon, NotationIcon } from "@/components/common/iconCatalog";
import PanelHeader from "@/components/boards/PanelHeader";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useOpenVariationCheck } from "@/hooks/openVariationHooks";
import {
  invisibleFamily,
  moveHighlightAtom,
  opponentPreparationAtom,
  showCommentsFamily,
  showDiagramsFamily,
  showVariationsFamily,
  tabPreparationViewFamily,
  tableViewAtom,
  showClockTimesAtom,
  showEngineLinesAtom,
  showEngineMarksAtom,
  showEvaluationsAtom,
  readCurrentCommentOnlyAtom,
} from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { nagGlyphs } from "@/utils/annotation";
import { sideTiming } from "@/utils/clock";
import type { Score } from "@/bindings";
import { displayedScore } from "@/utils/displayedScore";
import { formatScore } from "@/utils/score";
import { subtreeCountsFor } from "@/utils/repertoireCounts";
import { backgroundHotkeyOptions } from "@/utils/keyboardOwnership";
import {
  getEffectiveGameEnd,
  getBoardState,
  getEffectiveTermination,
  getMainlineEndNode,
  getNodeAtPath,
  type TreeNode,
} from "@/utils/treeReducer";
import CompleteMoveCell, {
  NotationBinMoveContext,
  NotationClockTimingContext,
  NotationFixedViewContext,
  NotationMoveActionsContext,
  type NotationMoveActions,
} from "./CompleteMoveCell";
import {
  buildNotationRows,
  collapseMoveToken,
  foldKeysOnPath,
  hasFoldPoint,
  hiddenParentKeysOnPath,
  lineKeysOnPath,
  linePath,
  pathForNotationNode,
  variationCollapseKey,
  widenFocusToCursor,
  type BlockPlacement,
  type FoldStates,
  type NotationFolds,
  type NotationMove,
  type NotationNodeIndex,
  type NotationRow,
  type NotationRows,
  type SideLineHead,
} from "./notationRows";
import { MenuCheckboxItem } from "./MenuCheckboxItem";
import styles from "./GameNotation.module.css";
import MoveCell from "./MoveCell";
import { useFormatSan } from "@/hooks/useFormatSan";
import { inlineMoveNumber } from "@/utils/format";
import OpeningName from "./OpeningName";
import { GameReferenceProvider } from "./GameReference";
import { usePositionNameDialog } from "@/components/boards/PositionNameModal";
import { useTrainFromHere } from "@/components/panels/practice/useTrainFromHere";
import {
  hasNamedPosition,
  namedPositionsAlong,
  type NamedPathPart,
  RepertoireNotationContext,
  type RepertoireNotationActions,
  useFocusLabel,
  useNotationFocus,
} from "@/components/boards/useNotationFocus";
import { classifyTreeNodes, preparationViewForSource } from "@/utils/preparationNotation";

// Room for three inline move rows, including their padding and line boxes.
const NOTATION_MIN_HEIGHT_REM = "9rem";

// Softens the hidden-notation placeholder into the familiar blurred look. The placeholder carries no
// game data, so the blur is only styling (row 26 of the feedback sheet: a blurred "!!" colour
// showed where a puzzle's key move was).
const HIDDEN_NOTATION_FILTER = "blur(8px)";
// Fixed so the placeholder reveals nothing about a game's length.
const HIDDEN_NOTATION_PLACEHOLDER_ROWS = 6;

// Bound the frames spent waiting for React to mount a row after its offset scroll.
const NOTATION_REVEAL_MAX_ATTEMPTS = 10;
const NOTATION_INDEX_SCROLL_MAX_ATTEMPTS = 10;
// Consecutive checks with an unchanged list height before a matching target counts as settled.
const NOTATION_INDEX_SCROLL_STABLE_CHECKS = 3;
// Sub-pixel differences come from fractional layout and need no further scroll.
const NOTATION_INDEX_SCROLL_TOLERANCE_PX = 1;
// Input in the list that ends any of its scroll loops (see endOnUserInput): the user is taking the
// list over. Keys are not among them: a key that moves the cursor runs the scroll effect again,
// and one that moves nothing must not leave a page turn or a centring part-way (sheet row 68).
const NOTATION_USER_INPUT_EVENTS = ["wheel", "pointerdown", "touchstart"] as const;
// The virtualizer's row estimate; the follow margin is expressed in these rows.
const NOTATION_ROW_ESTIMATE_PX = 32;
// Stepping through moves keeps the list still until the current move is about three rows from an
// edge, then turns the page so it sits that far from the other edge.
const NOTATION_FOLLOW_MARGIN_PX = 3 * NOTATION_ROW_ESTIMATE_PX;
// Each margin takes at most a quarter of a short panel, so at least half of it stays a still band.
const NOTATION_FOLLOW_MARGIN_PANEL_DIVISOR = 4;
const NOTATION_PAGE_TURN_MS = 150;
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

type NotationStep = "forward" | "backward" | "jump";

/**
 * A move path's indices as one comparable value: the cursor and the focus compared across tree
 * writes that replace the node objects but move neither (an annotation, a report).
 */
function movePathKey(path: readonly number[]): string {
  return path.join(",");
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === "function" && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

/** Whether bounds in scroll-content coordinates lie wholly inside a viewport at `top` and `height`. */
function wholeInView(
  bounds: { top: number; bottom: number },
  top: number,
  height: number,
): boolean {
  return bounds.top >= top && bounds.bottom <= top + height;
}

/** The current cell's bounds in scroll-content coordinates, or null when it is not rendered. */
function currentCellBounds(viewport: HTMLDivElement): { top: number; bottom: number } | null {
  const cell = viewport.querySelector<HTMLElement>('[data-notation-current="true"]');
  if (!cell) return null;
  const top = viewportTop(viewport);
  const bounds = cell.getBoundingClientRect();
  return {
    top: bounds.top - top + viewport.scrollTop,
    bottom: bounds.bottom - top + viewport.scrollTop,
  };
}

/**
 * Keeps the current move visible on a cursor move inside an unchanged list: a one-ply step turns
 * the page only when the move reaches the margin in its direction of travel, a jump to a visible
 * move or a click on one does not scroll. Returns undefined when the caller's centre/reveal path
 * should decide instead (row not mounted or taller than the viewport, current cell not rendered,
 * or a jump to a move outside the viewport); otherwise the effect cleanup.
 */
function followNotationMove({
  virtualizer,
  viewport,
  rowIndex,
  step,
  clicked,
  interruptedTarget,
  onInterrupt,
}: {
  virtualizer: Virtualizer<HTMLDivElement, Element>;
  viewport: HTMLDivElement;
  rowIndex: number;
  step: NotationStep;
  clicked: boolean;
  interruptedTarget: number | null;
  onInterrupt: (target: number) => void;
}): (() => void) | undefined {
  const height = viewport.clientHeight;
  const row = viewport.querySelector<HTMLElement>(`[data-index="${rowIndex}"]`);
  if (!row || row.getBoundingClientRect().height > height) return undefined;
  if (!viewport.querySelector('[data-notation-current="true"]')) return undefined;

  // Key repeat: finish the interrupted page turn first, so the board never runs ahead of the list.
  if (step !== "jump" && !clicked && interruptedTarget !== null) {
    virtualizer.scrollToOffset(interruptedTarget);
  }

  const top = viewport.scrollTop;
  const cell = currentCellBounds(viewport)!;
  const fullyVisible = wholeInView(cell, top, height);
  const noCleanup = () => {};

  if (clicked && fullyVisible) return noCleanup;
  if (step === "jump") return fullyVisible ? noCleanup : undefined;

  // A cell taller than the band shrinks the margin so the whole cell still fits.
  const marginFor = (viewportHeight: number, bounds: { top: number; bottom: number }) =>
    Math.max(
      0,
      Math.min(
        NOTATION_FOLLOW_MARGIN_PX,
        Math.floor(viewportHeight / NOTATION_FOLLOW_MARGIN_PANEL_DIVISOR),
        Math.floor((viewportHeight - (bounds.bottom - bounds.top)) / 2),
      ),
    );
  const margin = marginFor(height, cell);
  const turnsForward =
    step === "forward" && (cell.bottom > top + height - margin || cell.top < top);
  const turnsBackward =
    step === "backward" && (cell.top < top + margin || cell.bottom > top + height);
  if (!turnsForward && !turnsBackward) return noCleanup;

  // Rounding toward the cell keeps it inside the new band despite fractional text bounds. The
  // target is re-read from the cell on every frame: rows mounted by the turn are measured on the
  // way and move the cell, which a precomputed offset would overwrite. The height and its margin
  // are read again too: the header above the list can change the height during the turn.
  const targetFor = (bounds: { top: number; bottom: number }) => {
    const liveHeight = viewport.clientHeight;
    const liveMargin = marginFor(liveHeight, bounds);
    const target = turnsForward
      ? Math.floor(bounds.top - liveMargin)
      : Math.ceil(bounds.bottom - liveHeight + liveMargin);
    return Math.max(0, Math.min(target, viewport.scrollHeight - liveHeight));
  };
  let target = targetFor(cell);
  const distance = target - top;
  if (Math.abs(distance) < NOTATION_INDEX_SCROLL_TOLERANCE_PX) return noCleanup;
  const retarget = () => {
    const bounds = currentCellBounds(viewport);
    if (bounds) target = targetFor(bounds);
  };

  let cancelled = false;
  let finished = false;
  let frame: number;
  let settleChecks = 0;
  let stableChecks = 0;
  // The user's own input takes the list over: nothing continues, and no interrupted target is left
  // for the next step, which starts from where the user left the list.
  const stop = endOnUserInput(viewport, () => {
    cancelled = true;
    finished = true;
    cancelAnimationFrame(frame);
  });
  // After the turn, follow late measurements until the target has held still for a few frames.
  const settle = () => {
    if (cancelled) return;
    retarget();
    if (Math.abs(target - viewport.scrollTop) >= NOTATION_INDEX_SCROLL_TOLERANCE_PX) {
      virtualizer.scrollToOffset(target);
      stableChecks = 0;
    } else {
      stableChecks++;
    }
    if (
      ++settleChecks < NOTATION_INDEX_SCROLL_MAX_ATTEMPTS &&
      stableChecks < NOTATION_INDEX_SCROLL_STABLE_CHECKS
    ) {
      frame = requestAnimationFrame(settle);
    } else {
      stop();
    }
  };
  const finish = () => {
    finished = true;
    virtualizer.scrollToOffset(target);
    frame = requestAnimationFrame(settle);
  };

  if (prefersReducedMotion()) {
    finish();
  } else {
    let startTime: number | undefined;
    frame = requestAnimationFrame(function turnPage() {
      if (cancelled) return;
      const now = performance.now();
      startTime ??= now;
      const progress = Math.min(1, (now - startTime) / NOTATION_PAGE_TURN_MS);
      retarget();
      if (progress >= 1) {
        finish();
        return;
      }
      const eased = 1 - (1 - progress) ** 3;
      virtualizer.scrollToOffset(target - distance * (1 - eased));
      frame = requestAnimationFrame(turnPage);
    });
  }
  return () => {
    const interrupted = !finished;
    stop();
    if (interrupted) onInterrupt(target);
  };
}

type ToggleAnchor = {
  type: "fold" | "line";
  /** The fold row's node, or the side line's first move. */
  node: TreeNode;
  /** The model the toggle was clicked in. */
  model: NotationRows;
  /** The row's top relative to the viewport's top edge. */
  top: number;
};

function toggleRowNode(row: NotationRow, type: ToggleAnchor["type"]): TreeNode | undefined {
  if (type === "fold") return row.type === "fold" ? row.node : undefined;
  return row.type === "moves" ? row.lineHead?.node : undefined;
}

function viewportTop(viewport: HTMLDivElement): number {
  return viewport.getBoundingClientRect().top + viewport.clientTop;
}

/**
 * Scrolls the list by the least amount that shows the whole cell, rounding the browser's fractional
 * text bounds toward visibility.
 */
function revealCell(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  viewport: HTMLDivElement,
  cell: Element,
): void {
  const bounds = cell.getBoundingClientRect();
  const top = viewportTop(viewport);
  const bottom = top + viewport.clientHeight;
  const delta =
    bounds.top < top ? bounds.top - top : bounds.bottom > bottom ? bounds.bottom - bottom : 0;
  if (!delta) return;
  const offset = viewport.scrollTop + delta;
  virtualizer.scrollToOffset(delta > 0 ? Math.ceil(offset) : Math.floor(offset));
}

/**
 * The row that shows `current`, or the row of its nearest ancestor the model lists (a folded
 * heading or a collapsed side line hides the move itself).
 */
function notationRowFor(
  model: NotationRows,
  current: TreeNode,
): { node: TreeNode; rowIndex: number } | null {
  let node: TreeNode | null = current;
  while (node) {
    const rowIndex = model.rowForNode.get(node);
    if (rowIndex !== undefined) return { node, rowIndex };
    node = model.index.links.get(node)?.parent ?? null;
  }
  return null;
}

/**
 * The list's scroll loops (a page turn and its settling, a toggled row's hold, a centring and its
 * verification, a tall row's reveal) move it for a few frames; the user's own scroll, click or
 * touch in the list ends such a loop, so it never pulls the list back from under the pointer. The listeners
 * sit on the scroll area that holds the viewport, so its scrollbars count too, and in the capture
 * phase, so a descendant that stops propagation still counts. Returns the function that ends it
 * and removes the listeners.
 */
function endOnUserInput(viewport: Element | null, end: () => void): () => void {
  // Mantine's ScrollArea root: the viewport and its scrollbars are its children.
  const area = viewport?.parentElement ?? viewport;
  const stop = () => {
    for (const type of NOTATION_USER_INPUT_EVENTS)
      area?.removeEventListener(type, stop, { capture: true });
    end();
  };
  for (const type of NOTATION_USER_INPUT_EVENTS)
    area?.addEventListener(type, stop, { capture: true, passive: true });
  return stop;
}

/**
 * Keeps the toggled row's top at `top` inside the viewport while the rows around it are measured:
 * rows above it did not change, so normally nothing scrolls; a row above that is measured anew
 * moves it, and the scroll offset takes the difference.
 */
export function holdToggledRow(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  viewport: HTMLDivElement,
  rowIndex: number,
  top: number,
): () => void {
  let cancelled = false;
  let frame = 0;
  let checks = 0;
  let stableChecks = 0;
  const stop = endOnUserInput(viewport, () => {
    cancelled = true;
    cancelAnimationFrame(frame);
  });
  const hold = () => {
    if (cancelled) return;
    const element = viewport.querySelector<HTMLElement>(`[data-index="${rowIndex}"]`);
    const current = element
      ? element.getBoundingClientRect().top - viewportTop(viewport)
      : (virtualizer.getOffsetForIndex(rowIndex, "start")?.[0] ?? viewport.scrollTop + top) -
        viewport.scrollTop;
    const delta = current - top;
    if (Math.abs(delta) >= NOTATION_INDEX_SCROLL_TOLERANCE_PX) {
      virtualizer.scrollToOffset(Math.max(0, viewport.scrollTop + delta));
      stableChecks = 0;
    } else {
      stableChecks += 1;
    }
    if (
      ++checks < NOTATION_INDEX_SCROLL_MAX_ATTEMPTS &&
      stableChecks < NOTATION_INDEX_SCROLL_STABLE_CHECKS
    ) {
      frame = requestAnimationFrame(hold);
    } else {
      stop();
    }
  };
  hold();
  return stop;
}

export function scrollNotationToIndex(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  index: number,
  align: "center" | "start",
): () => void {
  const offsetInfo = virtualizer.getOffsetForIndex(index, align);
  if (!offsetInfo) return () => {};
  const [offset, resolvedAlign] = offsetInfo;
  let cancelled = false;
  let frame: number;
  let attempts = 1;
  let measuredSize = virtualizer.getTotalSize();
  let stableChecks = 0;
  const stop = endOnUserInput(virtualizer.scrollElement, () => {
    cancelled = true;
    cancelAnimationFrame(frame);
  });

  const verify = () => {
    if (cancelled) return;
    if (attempts >= NOTATION_INDEX_SCROLL_MAX_ATTEMPTS) {
      stop();
      return;
    }
    // getTotalSize refreshes the virtualizer's measurements, which getOffsetForIndex reads as is.
    const totalSize = virtualizer.getTotalSize();
    const target = virtualizer.getOffsetForIndex(index, resolvedAlign);
    stableChecks = totalSize === measuredSize ? stableChecks + 1 : 0;
    measuredSize = totalSize;
    if (
      target &&
      Math.abs(target[0] - (virtualizer.scrollOffset ?? 0)) >= NOTATION_INDEX_SCROLL_TOLERANCE_PX
    ) {
      attempts++;
      virtualizer.scrollToOffset(target[0]);
      scheduleVerification();
    } else if (stableChecks < NOTATION_INDEX_SCROLL_STABLE_CHECKS) {
      // Rows can still be measured after the first check (a view switch makes them taller over
      // several frames on a slow machine), which moves a target that matches now. Keep checking
      // until the list's height has held still for a few checks.
      attempts++;
      scheduleVerification();
    } else {
      stop();
    }
  };
  const scheduleVerification = () => {
    frame = requestAnimationFrame(() => {
      if (cancelled) return;
      frame = requestAnimationFrame(verify);
    });
  };

  virtualizer.scrollToOffset(offset);
  scheduleVerification();
  return stop;
}

type PreparationHeaderState = {
  opponentName: string;
  showAllLines: boolean;
  onShowAllLinesChange: (showAllLines: boolean) => void;
};

type FocusHeaderState = {
  root: TreeNode;
  path: number[];
  onShowWhole: () => void;
};

type NotationArrangeProps = {
  onDragStart: (event: ReactPointerEvent<HTMLElement>) => void;
  onSuppressClick: (event: ReactMouseEvent) => void;
  onStartPlacing: () => void;
};

function GameNotation({
  topBar,
  arrange,
  headerActions,
  notice,
  moveActions,
  fixedView,
  alwaysTable,
  frameless,
  markOpenVariations,
  repertoireView,
  hidden,
  onReveal,
}: {
  topBar?: boolean;
  /** Arranging callbacks for the notation header's grip and drag handle; omit when arranging is unavailable. */
  arrange?: NotationArrangeProps;
  /** Optional controls rendered at the right end of the notation header after the View menu. */
  headerActions?: React.ReactNode;
  /** A notice row shown below the header, above the moves (a Read repertoire's refused move). */
  notice?: React.ReactNode;
  /** Replaces the right-click edit actions; `false` offers none (a line its owner keeps). */
  moveActions?: NotationMoveActions;
  /**
   * Shows every variation whatever the view settings, in the inline list unless `alwaysTable`
   * asks for the table: a puzzle's variation tree, whose side lines are the attempts to compare.
   */
  fixedView?: boolean;
  /** Two moves a row whatever the View setting: a line short enough to give each move room. */
  alwaysTable?: boolean;
  /** No border of its own: the notation sits inside a card that already has one. */
  frameless?: boolean;
  /**
   * Frame side lines that are one move long. Set for a repertoire on the analysis board; a game's
   * or a puzzle's one-move side line is a finished remark (`useMarksOpenVariations`).
   */
  markOpenVariations?: boolean;
  /**
   * The notation of a repertoire tab's board: it can be focused on a part of the tree (the tab's
   * notation focus) and folds named positions. Never set for previews in the same tab.
   */
  repertoireView?: boolean;
  /** Hide the moves regardless of the tab's hide-moves state (used by previews, which have no top bar). */
  hidden?: boolean;
  /** Called by the overlay's Show moves button to reveal this notation instance. */
  onReveal?: () => void;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const { root, headers } = useTreeView(store);
  // Without the tree: a cell shows the time left, which a base in minutes does not change.
  const clockTiming = useMemo(
    () => ({ white: sideTiming(headers, "white"), black: sideTiming(headers, "black") }),
    [headers],
  );
  const gameEnd = useMemo(
    () => (isTreeViewDeferred(store) ? undefined : getEffectiveGameEnd(root)),
    [root, store],
  );
  const termination = useMemo(
    () => (isTreeViewDeferred(store) ? undefined : getEffectiveTermination({ root, headers })),
    [root, headers, store],
  );
  const currentNode = useStore(store, (s) => s.currentNode());
  const position = useStore(store, (s) => s.position);
  const hasScoresheetReview = useStore(store, (s) => s.scoresheetReview !== undefined);
  const practicing = useStore(store, (s) => s.practicePath !== null);
  const showComments = useAtomValue(useTabAtom(showCommentsFamily));
  const readCurrentCommentOnly = useAtomValue(readCurrentCommentOnlyAtom);
  const showVariations = useAtomValue(useTabAtom(showVariationsFamily));
  const showEngineLines = useAtomValue(showEngineLinesAtom);
  const showDiagrams = useAtomValue(useTabAtom(showDiagramsFamily));
  const [tableView] = useAtom(tableViewAtom);
  /** The table where it is asked for; otherwise the View setting, which a fixed view ignores. */
  const tableLayout = alwaysTable || (!fixedView && tableView);
  const [revealedVariations, setRevealedVariations] = useState<Set<string>>(() => new Set());
  const storedPreparation = useAtomValue(opponentPreparationAtom);
  const [preparationView, setPreparationView] = useAtom(useTabAtom(tabPreparationViewFamily));
  const viewport = useRef<HTMLDivElement>(null);
  // Follow-scroll bookkeeping: the scroll effect reads and resets it on every run, and a model
  // rebuilt in between (a tree write that moved neither the cursor nor the view) refreshes it.
  const previousModel = useRef<NotationRows | null>(null);
  const previousNode = useRef<TreeNode | null>(null);
  // The cursor path when a click inside the notation began (set in the viewport's capture phase,
  // before the move cell navigates). The scroll effect consumes it for the navigation that click
  // caused. A click that navigated nowhere (the current move, a comment, a game reference that
  // stops propagation, empty space) is dropped by a task queued behind the click's dispatch: the
  // store updates synchronously inside the click, so an unchanged cursor path then proves the click
  // did not navigate, and the next key, button or wheel step never inherits it. The path, not the
  // node: an annotation written in between replaces the node without moving the cursor.
  const notationClickFrom = useRef<string | null>(null);
  const notationClickCheck = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const interruptedTarget = useRef<number | null>(null);
  // A heading or side-line toggle keeps its row where it was on screen: the toggled row and its
  // top inside the viewport, recorded before the toggle, consumed by the model change it causes.
  const toggleAnchor = useRef<ToggleAnchor | null>(null);
  // Each "Collapse all" click: the scroll effect puts the list at its top for it instead of
  // centring the current move's nearest visible row, and owns that scroll's cleanup.
  const [collapseAllRequest, setCollapseAllRequest] = useState(0);
  const handledCollapseAll = useRef(0);
  useEffect(() => () => clearTimeout(notationClickCheck.current), []);
  const [invisibleValue, setInvisible] = useAtom(useTabAtom(invisibleFamily));
  const invisible = hidden === true || (!!topBar && invisibleValue);
  const keyMap = useAtomValue(keyMapAtom);

  const activePreparation =
    storedPreparation !== null &&
    preparationView !== null &&
    preparationView.preparationId === storedPreparation.id
      ? storedPreparation
      : null;

  useEffect(() => {
    setRevealedVariations((previous) => (previous.size > 0 ? new Set() : previous));
  }, [activePreparation?.id]);

  const activePreparationView = activePreparation
    ? preparationViewForSource(activePreparation.views, activePreparation.source)
    : null;

  // A chapter without its own colour has its repertoire's (O2): read only while a preparation
  // classifies this tab's moves and the colour is missing.
  const [ownerTab] = useOwnerTab();
  const preparationFile =
    activePreparation && !headers.orientation ? getTabStoredFile(ownerTab) : undefined;
  const preparationFileRef = useRef(preparationFile);
  preparationFileRef.current = preparationFile;
  const preparationFileKey = preparationFile ? fileWorkspaceKey(preparationFile.handle) : null;
  const [preparationFileColor, setPreparationFileColor] = useState<RepertoireColor | null>(null);
  useEffect(() => {
    const file = preparationFileRef.current;
    // A colour read for another file, or for none, is never used.
    setPreparationFileColor(null);
    if (preparationFileKey === null || !file) return;
    let live = true;
    void import("@/components/files/repertoireColor")
      .then(({ repertoireFileColor }) => repertoireFileColor(file))
      .then(
        (color) => live && setPreparationFileColor(color),
        () => live && setPreparationFileColor(null),
      );
    return () => {
      live = false;
    };
  }, [preparationFileKey]);

  const treeClassification = useMemo(() => {
    if (!activePreparation || !activePreparationView || isTreeViewDeferred(store)) {
      return null;
    }
    return classifyTreeNodes(
      root,
      headers.orientation,
      activePreparation.opponentColor,
      activePreparationView.playedPositions,
      preparationFileColor ?? undefined,
      {
        removedMoves: activePreparationView.graph.removedMoves,
        followBelow: activePreparation.scope === "all",
      },
    );
  }, [
    activePreparation,
    activePreparationView,
    headers.orientation,
    root,
    store,
    preparationFileColor,
  ]);

  const preparationInChapter = treeClassification?.inPreparation === true;

  // A repertoire in Read shows only the line to the current move: no focus, no folds (row 36).
  // While an opponent preparation decides what is shown (its own filter of the opponent's
  // lines), the tree tab shows that view in Read too; edits stay refused there.
  const readMode = useStore(store, (s) => s.editMode === "read");
  const showReadLine = readMode && repertoireView === true && !preparationInChapter;
  const focusControl = useNotationFocus();
  const focusPath = repertoireView && !showReadLine ? focusControl.path : EMPTY_PATH;
  const focusNode = useMemo(
    () => (focusPath.length > 0 ? getNodeAtPath(root, focusPath) : undefined),
    [focusPath, root],
  );
  const { setFocusPath, focusAt } = focusControl;

  // Named positions fold in a repertoire view, except while an opponent preparation decides what
  // is hidden. A toggled fold point keeps its state while this notation stays mounted and shows
  // the same document: another chapter or a reload from disk starts from the default again.
  const documentId = useStore(store, (s) => s.documentId);
  const {
    states: foldStates,
    foldByDefault,
    update: updateFoldStates,
    setAll: setAllFolds,
  } = useFoldMemory(documentId);
  // Side lines fold in every notation, by the same rules.
  const {
    states: lineFoldStates,
    foldByDefault: linesFoldByDefault,
    update: updateLineFoldStates,
    setAll: setAllLineFolds,
  } = useFoldMemory(documentId);
  const lineFolds = useMemo(
    () => ({ states: lineFoldStates, foldByDefault: linesFoldByDefault }),
    [lineFoldStates, linesFoldByDefault],
  );
  const subtreeCounts = useMemo(
    () =>
      repertoireView && !showReadLine && !activePreparation && !isTreeViewDeferred(store)
        ? subtreeCountsFor(root)
        : null,
    [activePreparation, showReadLine, repertoireView, root, store],
  );
  const folds = useMemo<NotationFolds | undefined>(
    () =>
      subtreeCounts ? { counts: subtreeCounts, states: foldStates, foldByDefault } : undefined,
    [foldByDefault, foldStates, subtreeCounts],
  );

  // A cursor that leaves the lead-in and the part below the focus widens the focus to the deepest
  // common ancestor of both.
  useEffect(() => {
    if (focusPath.length === 0) return;
    const widened = widenFocusToCursor(focusPath, position);
    if (widened.length !== focusPath.length) setFocusPath(widened);
  }, [focusPath, position, setFocusPath]);

  const hiddenVariations = useMemo(() => {
    if (!preparationInChapter || !treeClassification || preparationView?.showAllLines) {
      return undefined;
    }
    const hidden = new Set<TreeNode>();
    const stack: { node: TreeNode; key: string }[] = [{ node: root, key: "" }];
    while (stack.length > 0) {
      const { node, key } = stack.pop()!;
      const parentRevealed = node.children.length > 1 && revealedVariations.has(key);
      for (let i = 0; i < node.children.length; i += 1) {
        const child = node.children[i];
        if (i >= 1 && !parentRevealed && !treeClassification.nodes.get(child)?.relevant) {
          hidden.add(child);
        }
        const token = collapseMoveToken(child);
        const childKey = key ? `${key} ${token}` : token;
        stack.push({ node: child, key: childKey });
      }
    }
    return hidden.size > 0 ? hidden : undefined;
  }, [
    preparationInChapter,
    treeClassification,
    preparationView?.showAllLines,
    root,
    revealedVariations,
  ]);

  const openVariations = useOpenVariationCheck(root, store);
  // Read rebuilds the rows on every step, since they end at the current move; Edit does not.
  // On a move played beside the repertoire (row 75) the line ends at its anchor, the cursor's node
  // of the tree, and the shown trial moves follow it.
  const readLine = useStore(store, (s) => s.readLine);
  const lineNode = useMemo(
    () => (showReadLine ? getNodeAtPath(root, position) : undefined),
    [showReadLine, root, position],
  );
  const trialMoves = useMemo(
    () =>
      showReadLine && readLine !== null && readLine.ply > 0 && readLine.documentId === documentId
        ? readLine.nodes.slice(0, readLine.ply)
        : undefined,
    [showReadLine, readLine, documentId],
  );
  // Read shows only the current move's comment unless the View menu shows them all (row 74).
  const commentsAt = showReadLine && readCurrentCommentOnly ? currentNode : undefined;
  const lineComments = useLineGameComments(
    showReadLine && isTreeTab(ownerTab) ? ownerTab : undefined,
    store,
    root,
    position,
  );
  const model = useMemo<NotationRows>(() => {
    // A remount while deferred has no previous rows. Skipping avoids walking either tree.
    // An already mounted notation keeps its cached rows because this root has not changed.
    if (isTreeViewDeferred(store)) {
      return { rows: [], index: { root, links: new WeakMap() }, rowForNode: new Map() };
    }
    return buildNotationRows(root, {
      showVariations: fixedView ? true : showVariations,
      showEngineLines: fixedView || showEngineLines,
      showComments,
      showDiagrams,
      tableView: tableLayout,
      lineFolds,
      hiddenVariations,
      openVariations: markOpenVariations ? openVariations : undefined,
      focus: focusNode,
      folds,
      line: lineNode,
      lineComments,
      commentsAt,
      trial: trialMoves,
    });
  }, [
    root,
    showVariations,
    showEngineLines,
    showComments,
    showDiagrams,
    tableLayout,
    lineFolds,
    hiddenVariations,
    markOpenVariations,
    openVariations,
    focusNode,
    folds,
    lineNode,
    lineComments,
    commentsAt,
    trialMoves,
    store,
    fixedView,
  ]);
  // Scroll-effect triggers that a tree write keeps equal: the cursor and focus paths by their
  // indices, not the arrays (the focus path is resolved anew from every root).
  const positionKey = movePathKey(position);
  const focusKey = movePathKey(focusPath);
  const startNode = useMemo(() => getNodeAtPath(root, headers.start || []), [root, headers.start]);
  // The last move of the line through the cursor: it carries the bin button when one is offered.
  const lineEndBin = moveActions !== undefined && moveActions !== false && moveActions.lineEndBin;
  const binMove = useMemo(() => {
    if (!lineEndBin) return null;
    const end = getMainlineEndNode(currentNode);
    return end === root ? null : end;
  }, [lineEndBin, currentNode, root]);

  // A cursor that lands inside a folded or preparation-hidden side line opens it, so the
  // current move is never hidden. Keyed on the path, not the node: editing the current move
  // replaces its node, and that must not reopen a side line the user has just folded around it.
  const revealedPosition = useRef<string | null>(null);
  useEffect(() => {
    if (revealedPosition.current !== positionKey) {
      revealedPosition.current = positionKey;
      updateLineFoldStates((previous, byDefault) => {
        const folded = lineKeysOnPath(root, position).filter(
          (key) => previous.get(key) ?? byDefault ?? false,
        );
        if (folded.length === 0) return previous;
        const next = new Map(previous);
        for (const key of folded) next.set(key, false);
        return next;
      });
    }
    const hiddenHiding = hiddenVariations
      ? hiddenParentKeysOnPath(root, position, hiddenVariations)
      : [];
    if (hiddenHiding.length > 0) {
      setRevealedVariations((previous) => {
        if (hiddenHiding.every((key) => previous.has(key))) return previous;
        const next = new Set(previous);
        for (const key of hiddenHiding) next.add(key);
        return next;
      });
    }
  }, [position, positionKey, root, hiddenVariations, updateLineFoldStates]);

  // The same for fold points: when the cursor lands below folded points (a new cursor position, a
  // focus that widened or was cleared, folding that became active, another document), every fold
  // point above it and below the focus unfolds. A fold toggled afterwards around the cursor stays.
  const foldsActive = folds !== undefined;
  const revealedFold = useRef<string | null>(null);
  useEffect(() => {
    const revealKey = `${documentId}|${focusPath.length}|${foldsActive}|${positionKey}`;
    if (revealedFold.current === revealKey) return;
    revealedFold.current = revealKey;
    if (!foldsActive) return;
    const folding = foldKeysOnPath(root, position, focusPath.length);
    if (folding.length === 0) return;
    updateFoldStates((previous) => {
      if (folding.every((key) => previous.get(key) === false)) return previous;
      const next = new Map(previous);
      for (const key of folding) next.set(key, false);
      return next;
    });
  }, [documentId, focusPath.length, foldsActive, position, positionKey, root, updateFoldStates]);

  const anchorToggledRow = useCallback(
    (type: ToggleAnchor["type"], node: TreeNode) => {
      const rowIndex = model.rows.findIndex((row) => toggleRowNode(row, type) === node);
      const scrollViewport = viewport.current;
      const element =
        rowIndex >= 0
          ? scrollViewport?.querySelector<HTMLElement>(`[data-index="${rowIndex}"]`)
          : null;
      if (!scrollViewport || !element) {
        toggleAnchor.current = null;
        return;
      }
      toggleAnchor.current = {
        type,
        node,
        model,
        top: element.getBoundingClientRect().top - viewportTop(scrollViewport),
      };
    },
    [model],
  );

  const toggleFoldPoint = useCallback(
    (
      type: ToggleAnchor["type"],
      node: TreeNode,
      folded: boolean,
      update: FoldMemoryControl["update"],
    ) => {
      const path = pathForNotationNode(model.index, node);
      if (path === undefined) return;
      const key = variationCollapseKey(root, path);
      anchorToggledRow(type, node);
      update((previous) => new Map(previous).set(key, !folded));
    },
    [anchorToggledRow, model.index, root],
  );
  const toggleFold = useCallback(
    (node: TreeNode, folded: boolean) => toggleFoldPoint("fold", node, folded, updateFoldStates),
    [toggleFoldPoint, updateFoldStates],
  );
  const toggleLine = useCallback(
    (head: SideLineHead) =>
      toggleFoldPoint("line", head.node, head.folded === true, updateLineFoldStates),
    [toggleFoldPoint, updateLineFoldStates],
  );

  // The header's one fold button. Where named positions fold, it folds those alone: many of them
  // sit inside side lines, and the headings are the list to come back to. Elsewhere it is for the
  // side lines: it collapses while any listed one is open, and expands once all are folded. Never
  // while the moves are hidden, a drill runs (it hides them too) or a file install defers the view.
  const foldPart = focusNode ?? root;
  const viewDeferred = useTreeViewDeferred(store);
  const foldAllAction = useMemo<FoldAllAction | null>(() => {
    if (viewDeferred || invisible || practicing) return null;
    if (folds !== undefined && hasFoldPoint(foldPart)) return "collapseHeadings";
    return sideLinesActionFor(model.rows);
  }, [foldPart, folds, invisible, model.rows, practicing, viewDeferred]);

  // A repertoire view whose moves are shown: no drill, not hidden, no deferred file install.
  const repertoireMovesShown =
    repertoireView === true && !invisible && !practicing && !viewDeferred;
  // The user's own names on the way to the current move.
  const namePath = useMemo(
    () => (repertoireMovesShown ? namedPositionsAlong(root, position) : EMPTY_NAME_PATH),
    [position, repertoireMovesShown, root],
  );
  // In every other notation, the side lines on the way to it. Read shows one line, so there is no
  // way back; a repertoire with named positions keeps the row to those names.
  const formatSan = useFormatSan();
  const keepsToNames = useMemo(
    () => repertoireView === true && hasNamedPosition(root),
    [repertoireView, root],
  );
  const showsLinePath =
    !keepsToNames && !showReadLine && !invisible && !practicing && !viewDeferred;
  // With side lines the row also stands on the main line: if it came and went with each step into
  // one, the list would jump under the pointer that clicked there.
  const hasSideLines = useMemo(
    () => model.rows.some((row) => row.type === "moves" && row.lineHead !== undefined),
    [model.rows],
  );
  const lineParts = useMemo<readonly NamedPathPart[]>(() => {
    if (!showsLinePath) return EMPTY_NAME_PATH;
    const parts = linePath(root, position);
    if (parts.length === 0)
      return hasSideLines ? [{ name: t("Notation.MainLine"), path: position }] : EMPTY_NAME_PATH;
    return parts.map(({ node, path }) => ({
      name: node
        ? `${inlineMoveNumber(node.halfMoves, true) ?? ""} ${formatSan(node.san ?? "")}`.trim()
        : t("Notation.MainLine"),
      path,
    }));
  }, [formatSan, hasSideLines, position, root, showsLinePath, t]);
  // The side lines and headings the current move lies in: their guide lines are drawn in gold.
  const currentBlocks = useMemo(() => {
    const listed = notationRowFor(model, currentNode);
    const row = listed ? model.rows[listed.rowIndex] : undefined;
    return new Set(row && "blocks" in row ? row.blocks : []);
  }, [currentNode, model]);
  // A part of the path goes to that named position and opens its heading, so the part and its
  // block show also after Collapse all; the cursor move opens the headings above it.
  const goToNamedPosition = useCallback(
    (path: number[]) => {
      const key = variationCollapseKey(store.getState().root, path);
      updateFoldStates((previous) =>
        previous.get(key) === false ? previous : new Map(previous).set(key, false),
      );
      store.getState().goToMove(path);
    },
    [store, updateFoldStates],
  );

  const goToLine = useCallback((path: number[]) => store.getState().goToMove(path), [store]);
  const way: NotationWay | null =
    namePath.length > 0
      ? { label: t("Notation.NamePath"), parts: namePath, onGoTo: goToNamedPosition }
      : lineParts.length > 0
        ? { label: t("Notation.LinePath"), parts: lineParts, onGoTo: goToLine }
        : null;

  const rowVirtualizer = useVirtualizer({
    count: model.rows.length,
    estimateSize: () => NOTATION_ROW_ESTIMATE_PX,
    overscan: 8,
    getScrollElement: () => viewport.current,
  });

  const runFoldAll = useCallback(() => {
    if (foldAllAction === "expandLines") {
      setAllLineFolds(false);
      return;
    }
    if (foldAllAction === "collapseHeadings") setAllFolds(true);
    else setAllLineFolds(true);
    setCollapseAllRequest((request) => request + 1);
  }, [foldAllAction, setAllFolds, setAllLineFolds]);

  useEffect(() => {
    if (invisible || viewDeferred) {
      // No rows of this tree are mounted: the moves are hidden, or a file install shows the
      // previous tree's rows until it releases the view. Forget the last measured list so
      // revealing or the release centres the current move through the new-model path instead of
      // following from a position the list never showed.
      previousModel.current = null;
      previousNode.current = null;
      return undefined;
    }
    const lastModel = previousModel.current;
    const lastNode = previousNode.current;
    previousModel.current = model;
    previousNode.current = currentNode;
    const clicked = notationClickFrom.current !== null;
    notationClickFrom.current = null;
    const interrupted = interruptedTarget.current;
    interruptedTarget.current = null;
    const anchor = toggleAnchor.current;
    toggleAnchor.current = null;
    const collapsedAll = handledCollapseAll.current !== collapseAllRequest;
    handledCollapseAll.current = collapseAllRequest;

    // After "Collapse all" (a new model, or none when everything was folded already) the list
    // starts at its top; the cursor stays where it is.
    if (collapsedAll) return scrollNotationToIndex(rowVirtualizer, 0, "start");

    // The model a toggle built: the toggled row stays where it was, nothing centres or follows.
    if (anchor !== null && anchor.model === lastModel && lastModel !== model && viewport.current) {
      const rowIndex = model.rows.findIndex(
        (row) => toggleRowNode(row, anchor.type) === anchor.node,
      );
      if (rowIndex >= 0)
        return holdToggledRow(rowVirtualizer, viewport.current, rowIndex, anchor.top);
    }

    const listed = notationRowFor(model, currentNode);
    if (listed) {
      // `node` is the current move, or its nearest listed ancestor when a folded heading or a
      // folded side line hides the move itself (then `node !== currentNode` below).
      const { node, rowIndex } = listed;
      const scrollViewport = viewport.current;
      // Only a cursor move inside the list that was already measured follows; opening, restoring
      // and every view or filter change (a new model) centre below with settle verification.
      if (
        lastNode !== null &&
        lastModel === model &&
        node === currentNode &&
        scrollViewport &&
        scrollViewport.clientHeight > 0
      ) {
        const links = model.index.links;
        const step: NotationStep =
          links.get(currentNode)?.parent === lastNode
            ? "forward"
            : links.get(lastNode)?.parent === currentNode
              ? "backward"
              : "jump";
        const cleanup = followNotationMove({
          virtualizer: rowVirtualizer,
          viewport: scrollViewport,
          rowIndex,
          step,
          clicked,
          interruptedTarget: interrupted,
          onInterrupt: (target) => {
            interruptedTarget.current = target;
          },
        });
        if (cleanup) return cleanup;
      }
      if (node !== currentNode || !scrollViewport || scrollViewport.clientHeight === 0) {
        return scrollNotationToIndex(rowVirtualizer, rowIndex, "center");
      }

      const rowSelector = `[data-index="${rowIndex}"]`;
      const mountedRow = scrollViewport.querySelector<HTMLElement>(rowSelector);
      if (mountedRow && mountedRow.getBoundingClientRect().height <= scrollViewport.clientHeight) {
        return scrollNotationToIndex(rowVirtualizer, rowIndex, "center");
      }

      // The previous effect cleanup cancels the earlier selection's verification.
      // Mount the row without an index-scroll retry that could later recenter a tall row.
      if (!mountedRow) {
        const offset = rowVirtualizer.getOffsetForIndex(rowIndex, "start");
        if (!offset) return;
        rowVirtualizer.scrollToOffset(offset[0]);
      }

      let frame: number;
      let attempts = 0;
      let cancelled = false;
      let cancelIndexScroll: (() => void) | undefined;
      const stopReveal = endOnUserInput(scrollViewport, () => {
        cancelled = true;
        cancelAnimationFrame(frame);
      });
      const revealMove = () => {
        if (cancelled) return;
        const row = scrollViewport.querySelector<HTMLElement>(rowSelector);
        if (!row) {
          if (++attempts < NOTATION_REVEAL_MAX_ATTEMPTS) frame = requestAnimationFrame(revealMove);
          else stopReveal();
          return;
        }
        stopReveal();
        if (row.getBoundingClientRect().height <= scrollViewport.clientHeight) {
          cancelIndexScroll = scrollNotationToIndex(rowVirtualizer, rowIndex, "center");
          return;
        }
        const cell = row.querySelector<HTMLElement>('[data-notation-current="true"]');
        if (cell) revealCell(rowVirtualizer, scrollViewport, cell);
      };
      // Give the mounted row and ResizeObserver a frame to settle before reading geometry.
      frame = requestAnimationFrame(() => {
        if (cancelled) return;
        frame = requestAnimationFrame(revealMove);
      });
      return () => {
        stopReveal();
        cancelIndexScroll?.();
      };
    } else if (model.rows.length > 0) {
      return scrollNotationToIndex(rowVirtualizer, 0, "start");
    }
    return undefined;
    // Only a cursor move, a view change, hiding or revealing, "Collapse all", or a file install's
    // deferral and release run this effect. Any other tree write (a report's annotations, an
    // edit elsewhere) rebuilds the model with new node objects, but it
    // moves no list: a centring would pull the reader back from where they scrolled, and the
    // effect's cleanup would cut a page turn or centring short (row 71 of the feedback sheet).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- deliberate, see above
  }, [
    positionKey,
    documentId,
    viewDeferred,
    showVariations,
    showComments,
    showDiagrams,
    tableLayout,
    lineFolds,
    revealedVariations,
    preparationInChapter,
    activePreparation?.id,
    preparationView?.showAllLines,
    markOpenVariations,
    fixedView,
    focusKey,
    foldStates,
    foldByDefault,
    rowVirtualizer,
    invisible,
    collapseAllRequest,
    // Read and Edit show other rows for the same cursor (a line, a tree): a view change.
    showReadLine,
    // A step along a trial line moves the shown move without moving the cursor (row 75).
    trialMoves?.length,
  ]);

  // The viewport's height changes after the scroll effect ran when the header above the list changes
  // (an opening name that loads, a name that wraps) or the panel is shown again. A current move that
  // was fully in view stays in view; one the player scrolled away from stays where they left it
  // (row 71). A viewport shown from a height of zero mounted at most a few rows around its offset,
  // usually not the current move's, so that move is centred by index, as the scroll effect does
  // for a zero height (sheet row 68).
  useEffect(() => {
    const element = viewport.current;
    if (!element || invisible || viewDeferred || typeof ResizeObserver === "undefined") {
      return undefined;
    }
    // Seeded now, so the observer's first record, at this height, changes nothing.
    let height = element.clientHeight;
    let cancelCentring: (() => void) | undefined;
    const observer = new ResizeObserver(() => {
      const previous = height;
      height = element.clientHeight;
      if (height === previous || height === 0) return;
      cancelCentring?.();
      cancelCentring = undefined;
      if (previous === 0) {
        const model = previousModel.current;
        const node = previousNode.current;
        const listed = model && node ? notationRowFor(model, node) : null;
        if (listed) {
          cancelCentring = scrollNotationToIndex(rowVirtualizer, listed.rowIndex, "center");
        }
        return;
      }
      const bounds = currentCellBounds(element);
      if (!bounds) return;
      const top = element.scrollTop;
      if (!wholeInView(bounds, top, previous) || wholeInView(bounds, top, height)) return;
      const cell = element.querySelector('[data-notation-current="true"]');
      if (cell) revealCell(rowVirtualizer, element, cell);
    });
    observer.observe(element);
    return () => {
      observer.disconnect();
      cancelCentring?.();
    };
  }, [invisible, viewDeferred, rowVirtualizer]);

  // A model rebuilt without a run of the scroll effect above replaces the node objects, so the
  // next cursor move compares against the current model and node, not stale ones. Hidden moves
  // and a deferred view keep the cleared bookkeeping, so revealing or the release still centres.
  useEffect(() => {
    if (invisible || viewDeferred || previousModel.current === null) return;
    previousModel.current = model;
    previousNode.current = currentNode;
  }, [model, currentNode, invisible, viewDeferred]);

  useHotkeys(keyMap.TOGGLE_BLUR.keys, () => setInvisible((value) => !value), {
    ...backgroundHotkeyOptions,
    preventDefault: true,
  });

  const preparationHeader: PreparationHeaderState | null =
    preparationInChapter && activePreparation && preparationView
      ? {
          opponentName: activePreparation.opponentName,
          showAllLines: preparationView.showAllLines,
          onShowAllLinesChange: (showAllLines) =>
            setPreparationView((current) => (current ? { ...current, showAllLines } : current)),
        }
      : null;

  // The move menu's "Name this position…" and "Rename…" ask here.
  const naming = usePositionNameDialog();
  const editName = naming.open;
  const trainFrom = useTrainFromHere(store);
  const repertoireActions = useMemo<RepertoireNotationActions | null>(
    () => (repertoireView ? { focusAt, editName, trainFrom } : null),
    [editName, focusAt, repertoireView, trainFrom],
  );

  const focusHeader: FocusHeaderState | null = focusNode
    ? { root, path: focusPath, onShowWhole: focusControl.clearFocus }
    : null;

  const content = (
    <Paper
      withBorder
      flex={1}
      style={{
        // Inline, as the theme gives every Paper its border (styles/Paper.module.css).
        border: frameless ? "none" : undefined,
        position: "relative",
        overflow: "hidden",
        minHeight: topBar ? "min-content" : undefined,
        flexShrink: topBar ? 0 : undefined,
      }}
    >
      <Stack h="100%" gap={0} style={{ flex: 1, minWidth: 0 }}>
        {topBar && (
          <NotationHeader
            preparation={preparationHeader}
            focus={focusHeader}
            foldAll={foldAllAction && { action: foldAllAction, run: runFoldAll }}
            way={way}
            currentPathKey={positionKey}
            readLine={showReadLine}
            arrange={arrange}
            headerActions={headerActions}
          />
        )}
        {notice}
        <ScrollArea
          flex={topBar ? "1 1 0px" : 1}
          mih={topBar ? NOTATION_MIN_HEIGHT_REM : undefined}
          offsetScrollbars
          scrollbars="y"
          viewportRef={viewport}
          viewportProps={{
            onClickCapture: () => {
              const from = movePathKey(store.getState().position);
              notationClickFrom.current = from;
              clearTimeout(notationClickCheck.current);
              notationClickCheck.current = setTimeout(() => {
                if (
                  notationClickFrom.current === from &&
                  movePathKey(store.getState().position) === from
                ) {
                  notationClickFrom.current = null;
                }
              });
            },
          }}
        >
          <Stack gap="xs">
            <Box>
              {invisible && (
                <Overlay
                  backgroundOpacity={0.6}
                  color="var(--cf-inset)"
                  zIndex={2}
                  center={onReveal != null}
                >
                  {onReveal ? (
                    <Button onClick={onReveal}>{t("Notation.ShowMoves")}</Button>
                  ) : undefined}
                </Overlay>
              )}
              {/* Hidden moves are not rendered at all, so nothing reaches the pointer, the tab
                    order or the accessibility tree (f-20261119-15), and no blur has to hold
                    (f-20261125-10): the placeholder is the same for every game. */}
              {invisible ? (
                <NotationPlaceholder />
              ) : (
                <Box
                  data-notation-rows={fixedView ? "puzzle" : "game"}
                  data-notation-table={tableLayout ? "" : undefined}
                  style={{
                    height: rowVirtualizer.getTotalSize(),
                    width: "100%",
                    position: "relative",
                  }}
                >
                  {rowVirtualizer.getVirtualItems().map((virtualRow) => (
                    <NotationVirtualRow
                      key={virtualRow.index}
                      row={model.rows[virtualRow.index]}
                      result={headers.result}
                      termination={termination}
                      index={model.index}
                      root={root}
                      currentNode={currentNode}
                      startNode={startNode}
                      showComments={showComments}
                      hasScoresheetReview={hasScoresheetReview}
                      orientation={headers.orientation ?? "white"}
                      currentBlocks={currentBlocks}
                      onToggleLine={toggleLine}
                      onToggleFold={toggleFold}
                      onRevealVariation={(parent) => {
                        const path = pathForNotationNode(model.index, parent);
                        if (path === undefined) return;
                        const key = variationCollapseKey(root, path);
                        setRevealedVariations((previous) => {
                          if (previous.has(key)) return previous;
                          const next = new Set(previous);
                          next.add(key);
                          return next;
                        });
                      }}
                      measureRef={rowVirtualizer.measureElement}
                      style={{
                        position: "absolute",
                        top: 0,
                        left: 0,
                        width: "100%",
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                      dataIndex={virtualRow.index}
                    />
                  ))}
                </Box>
              )}
            </Box>
            <Box pb="md">
              {!invisible && !gameEnd && <ResultFallback result={headers.result} />}
            </Box>
          </Stack>
        </ScrollArea>
      </Stack>
    </Paper>
  );
  return (
    <NotationMoveActionsContext.Provider value={moveActions}>
      <NotationBinMoveContext.Provider value={binMove}>
        <NotationFixedViewContext.Provider value={fixedView === true}>
          <NotationClockTimingContext.Provider value={clockTiming}>
            <RepertoireNotationContext.Provider value={repertoireActions}>
              <GameReferenceProvider>{content}</GameReferenceProvider>
              {naming.dialog}
            </RepertoireNotationContext.Provider>
          </NotationClockTimingContext.Provider>
        </NotationFixedViewContext.Provider>
      </NotationBinMoveContext.Provider>
    </NotationMoveActionsContext.Provider>
  );
}

const EMPTY_PATH: number[] = [];
const EMPTY_FOLD_STATES: ReadonlyMap<string, boolean> = new Map();
const EMPTY_NAME_PATH: readonly NamedPathPart[] = [];

/** The fold states of one document, and the state given to all the others. */
type FoldMemory = {
  documentId: number;
  states: ReadonlyMap<string, boolean>;
  foldByDefault?: boolean;
};

type FoldMemoryControl = FoldStates & {
  update: (
    change: (
      states: ReadonlyMap<string, boolean>,
      foldByDefault: boolean | undefined,
    ) => ReadonlyMap<string, boolean>,
  ) => void;
  setAll: (folded: boolean) => void;
};

/**
 * What the user folded and opened in the shown document. A toggled point keeps its state while the
 * notation stays mounted and shows the same document: another chapter or a reload from disk starts
 * from the default again. `setAll` sets the state of every point without an
 * entry, so it costs nothing per point; a single toggle adds an entry and keeps that.
 */
function useFoldMemory(documentId: number) {
  const [memory, setMemory] = useState<FoldMemory>(() => ({
    documentId,
    states: EMPTY_FOLD_STATES,
  }));
  const same = memory.documentId === documentId;
  const update = useCallback(
    (
      change: (
        states: ReadonlyMap<string, boolean>,
        foldByDefault: boolean | undefined,
      ) => ReadonlyMap<string, boolean>,
    ) =>
      setMemory((previous) => {
        const kept = previous.documentId === documentId;
        const states = kept ? previous.states : EMPTY_FOLD_STATES;
        const foldByDefault = kept ? previous.foldByDefault : undefined;
        const next = change(states, foldByDefault);
        return next === states && kept ? previous : { documentId, states: next, foldByDefault };
      }),
    [documentId],
  );
  const setAll = useCallback(
    (folded: boolean) => setMemory({ documentId, states: new Map(), foldByDefault: folded }),
    [documentId],
  );
  const control: FoldMemoryControl = {
    states: same ? memory.states : EMPTY_FOLD_STATES,
    foldByDefault: same ? memory.foldByDefault : undefined,
    update,
    setAll,
  };
  return control;
}

/** The way to the current move: the user's own names, or the side lines entered. */
type NotationWay = {
  /** What the parts are, for assistive technology. */
  label: string;
  /** Outermost first; a part with the current move's path is the current move. */
  parts: readonly NamedPathPart[];
  onGoTo: (path: number[]) => void;
};

/** What the header's fold button does. */
type FoldAllAction = "collapseHeadings" | "collapseLines" | "expandLines";

/** The fold button's action for the side lines among the rows shown; null when none of them folds. */
function sideLinesActionFor(rows: readonly NotationRow[]): FoldAllAction | null {
  let folded = false;
  for (const row of rows) {
    const state = row.type === "moves" ? row.lineHead?.folded : undefined;
    if (state === false) return "collapseLines";
    if (state === true) folded = true;
  }
  return folded ? "expandLines" : null;
}

/** Stand-in for hidden moves. It takes nothing from the game, so it looks the same for every game. */
function NotationPlaceholder() {
  return (
    <div
      data-notation-placeholder
      aria-hidden
      className={styles.hiddenPlaceholder}
      style={{ filter: HIDDEN_NOTATION_FILTER }}
    >
      {Array.from({ length: HIDDEN_NOTATION_PLACEHOLDER_ROWS }, (_, row) => (
        <div key={row} className={styles.hiddenPlaceholderRow}>
          <span className={styles.hiddenPlaceholderNumber} />
          <span className={styles.hiddenPlaceholderMove} />
          <span className={styles.hiddenPlaceholderMove} />
        </div>
      ))}
    </div>
  );
}

function NotationHeader({
  preparation,
  focus,
  foldAll,
  way,
  currentPathKey,
  readLine,
  arrange,
  headerActions,
}: {
  preparation: PreparationHeaderState | null;
  focus: FocusHeaderState | null;
  /** Folds every heading, or folds or opens every side line; null where there is nothing to fold. */
  foldAll: { action: FoldAllAction; run: () => void } | null;
  /** The way to the current move, shown in the opening row; null where there is none to show. */
  way: NotationWay | null;
  /** The key of the current move's path (`movePathKey`): the part with it is the current move. */
  currentPathKey: string;
  /** A repertoire in Read shows its line: the View menu offers "Only the current move's comment". */
  readLine: boolean;
  arrange?: NotationArrangeProps;
  headerActions?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [invisible, setInvisible] = useAtom(useTabAtom(invisibleFamily));
  const [showComments, setShowComments] = useAtom(useTabAtom(showCommentsFamily));
  const [readCurrentCommentOnly, setReadCurrentCommentOnly] = useAtom(readCurrentCommentOnlyAtom);
  const [showVariations, setShowVariations] = useAtom(useTabAtom(showVariationsFamily));
  const [showDiagrams, setShowDiagrams] = useAtom(useTabAtom(showDiagramsFamily));
  const [tableView, setTableView] = useAtom(tableViewAtom);
  const [showClockTimes, setShowClockTimes] = useAtom(showClockTimesAtom);
  const [showEvaluations, setShowEvaluations] = useAtom(showEvaluationsAtom);
  const [showEngineMarks, setShowEngineMarks] = useAtom(showEngineMarksAtom);
  const [showEngineLines, setShowEngineLines] = useAtom(showEngineLinesAtom);

  return (
    <Stack gap={0}>
      <PanelHeader
        area="bottomRight"
        title={t("Board.Area.Notation")}
        icon={<NotationIcon size="1rem" />}
        arrangeable={Boolean(arrange)}
        onDragStart={arrange?.onDragStart}
        onSuppressClick={arrange?.onSuppressClick}
        onStartPlacing={arrange?.onStartPlacing}
        actions={
          <>
            {foldAll && (
              <IconAction
                label={
                  foldAll.action === "collapseHeadings"
                    ? t("Notation.CollapseAll")
                    : foldAll.action === "collapseLines"
                      ? t("Notation.CollapseLines")
                      : t("Notation.ExpandLines")
                }
                size="sm"
                variant="subtle"
                data-no-drag="true"
                data-notation-fold-all={foldAll.action}
                onClick={foldAll.run}
              >
                {foldAll.action === "expandLines" ? (
                  <ChevronsUpDown size="0.875rem" />
                ) : (
                  <ChevronsDownUp size="0.875rem" />
                )}
              </IconAction>
            )}
            <IconAction
              label={invisible ? t("Notation.ShowMoves") : t("Notation.HideMoves")}
              size="sm"
              variant="subtle"
              data-no-drag="true"
              onClick={() => setInvisible((value) => !value)}
              pressed={!invisible}
            >
              {invisible ? <EyeOff size="0.875rem" /> : <Eye size="0.875rem" />}
            </IconAction>
            <Menu position="bottom-end" shadow="md" closeOnItemClick={false} withinPortal>
              <Menu.Target>
                <IconAction
                  label={t("Notation.ViewOptions")}
                  size="sm"
                  variant="subtle"
                  data-no-drag="true"
                >
                  <SlidersHorizontal size="0.875rem" />
                </IconAction>
              </Menu.Target>
              <Menu.Dropdown>
                <MenuCheckboxItem
                  checked={tableView}
                  leftSection={<TableProperties size="0.875rem" />}
                  rightSection={tableView ? <Check size="0.875rem" /> : null}
                  onClick={() => setTableView((value) => !value)}
                >
                  {t("Notation.TableView")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showComments}
                  leftSection={<MessageSquare size="0.875rem" />}
                  rightSection={showComments ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowComments((value) => !value)}
                >
                  {t("Notation.ShowComments")}
                </MenuCheckboxItem>
                {readLine && (
                  <MenuCheckboxItem
                    checked={readCurrentCommentOnly}
                    disabled={!showComments}
                    data-notation-current-comment-only
                    leftSection={<MessageSquareText size="0.875rem" />}
                    rightSection={readCurrentCommentOnly ? <Check size="0.875rem" /> : null}
                    onClick={() => setReadCurrentCommentOnly((value) => !value)}
                  >
                    {t("Notation.CurrentCommentOnly")}
                  </MenuCheckboxItem>
                )}
                <MenuCheckboxItem
                  checked={showClockTimes}
                  leftSection={<Timer size="0.875rem" />}
                  rightSection={showClockTimes ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowClockTimes((value) => !value)}
                >
                  {t("Notation.ShowClockTimes")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showEvaluations}
                  leftSection={<Gauge size="0.875rem" />}
                  rightSection={showEvaluations ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowEvaluations((value) => !value)}
                >
                  {t("Notation.ShowEvaluations")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showDiagrams}
                  leftSection={<Grid2x2 size="0.875rem" />}
                  rightSection={showDiagrams ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowDiagrams((value) => !value)}
                >
                  {t("Notation.ShowDiagrams")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showVariations}
                  leftSection={<Split size="0.875rem" />}
                  rightSection={showVariations ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowVariations((value) => !value)}
                >
                  {t("Notation.ShowVariations")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showEngineLines}
                  disabled={!showVariations}
                  leftSection={<EngineIcon size="0.875rem" />}
                  rightSection={showEngineLines ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowEngineLines((value) => !value)}
                >
                  {t("Notation.ShowEngineLines")}
                </MenuCheckboxItem>
                <MenuCheckboxItem
                  checked={showEngineMarks}
                  leftSection={<BadgeAlert size="0.875rem" />}
                  rightSection={showEngineMarks ? <Check size="0.875rem" /> : null}
                  onClick={() => setShowEngineMarks((value) => !value)}
                >
                  {t("Notation.ShowEngineMarks")}
                </MenuCheckboxItem>
              </Menu.Dropdown>
            </Menu>
            {headerActions}
          </>
        }
      />
      {way ? (
        <PathRow way={way} currentPathKey={currentPathKey} />
      ) : (
        <div className={styles.openingRow} data-notation-opening-row>
          <OpeningName />
        </div>
      )}
      {focus && <FocusHeader focus={focus} />}
      {preparation && (
        <Group
          justify="space-between"
          align="center"
          gap="xs"
          px="sm"
          py="xs"
          wrap="wrap"
          className={styles.preparationRow}
          data-notation-preparation-header
        >
          <Text size="xs" c="dimmed" className="wrap-anywhere">
            {t("Notation.PreparationFor", {
              defaultValue: "Preparing for {{name}}",
              name: preparation.opponentName,
            })}
          </Text>
          <SegmentedControl
            size="xs"
            aria-label={t("Notation.PreparationLinesFilter", {
              defaultValue: "Preparation lines",
            })}
            value={preparation.showAllLines ? "all" : "relevant"}
            onChange={(value) => preparation.onShowAllLinesChange(value === "all")}
            data={[
              {
                value: "relevant",
                label: t("Notation.PreparationOpponentLines", {
                  defaultValue: "Opponent's lines",
                }),
              },
              {
                value: "all",
                label: t("Notation.PreparationAllLines", {
                  defaultValue: "All lines",
                }),
              },
            ]}
          />
        </Group>
      )}
    </Stack>
  );
}

/**
 * The opening row with the way to the current move, outermost first (the user's own names, or the
 * side lines entered), and
 * the book opening name after them. One line: the book name gives way first, then the outer names;
 * the innermost name gives way last. Every part goes to its position, except the current move's.
 */
function PathRow({ way, currentPathKey }: { way: NotationWay; currentPathKey: string }) {
  const { label, parts, onGoTo } = way;
  return (
    <div
      className={`${styles.openingRow} ${styles.pathRow}`}
      data-notation-opening-row
      data-notation-name-path
      data-tooltip={parts.map((part) => part.name).join(" › ")}
    >
      <nav className={styles.pathParts} aria-label={label}>
        {parts.map((part, index) => (
          <span key={part.path.join(".")} className={styles.pathItem}>
            {index > 0 && (
              <span className={styles.pathSeparator} aria-hidden>
                ›
              </span>
            )}
            {movePathKey(part.path) === currentPathKey ? (
              <span className={styles.pathCurrent} aria-current="location">
                {part.name}
              </span>
            ) : (
              <UnstyledButton
                type="button"
                className={styles.pathLink}
                onClick={() => onGoTo(part.path)}
              >
                {part.name}
              </UnstyledButton>
            )}
          </span>
        ))}
      </nav>
      <span className={styles.pathBookName}>
        <OpeningName reserveLine />
      </span>
    </div>
  );
}

/** The focused part: its name or move line, and the way back to the whole repertoire. */
function FocusHeader({ focus }: { focus: FocusHeaderState }) {
  const { t } = useTranslation();
  const label = useFocusLabel(focus.root, focus.path);
  return (
    <Group
      justify="space-between"
      align="center"
      gap="xs"
      px="sm"
      py="xs"
      wrap="nowrap"
      className={styles.focusRow}
      data-notation-focus-header
    >
      <Group gap={6} wrap="nowrap" miw={0}>
        <Crosshair size="0.875rem" aria-hidden style={{ flexShrink: 0 }} />
        <Text size="xs" className="wrap-anywhere" data-tooltip={label}>
          {t("Notation.Focus.Showing", { position: label })}
        </Text>
      </Group>
      <Button size="compact-xs" variant="subtle" onClick={focus.onShowWhole}>
        {t("Notation.Focus.ShowWhole")}
      </Button>
    </Group>
  );
}

function NotationVirtualRow({
  row,
  result,
  termination,
  index,
  root,
  currentNode,
  startNode,
  showComments,
  hasScoresheetReview,
  orientation,
  currentBlocks,
  onToggleLine,
  onToggleFold,
  onRevealVariation,
  measureRef,
  style,
  dataIndex,
}: {
  row: NotationRow;
  result: string;
  termination?: string;
  index: NotationNodeIndex;
  root: TreeNode;
  currentNode: TreeNode;
  startNode: TreeNode;
  showComments: boolean;
  hasScoresheetReview: boolean;
  orientation: "white" | "black";
  /** The blocks the current move lies in. */
  currentBlocks: ReadonlySet<number>;
  onToggleLine: (head: SideLineHead) => void;
  onToggleFold: (node: TreeNode, folded: boolean) => void;
  onRevealVariation: (parent: TreeNode) => void;
  measureRef: (element: Element | null) => void;
  style: React.CSSProperties;
  dataIndex: number;
}) {
  return (
    <Box ref={measureRef} data-index={dataIndex} style={style}>
      {"guides" in row && <NotationGuides row={row} currentBlocks={currentBlocks} />}
      {row.type === "gameEnd" && (
        <Box {...placementProps(row)}>
          <GameEndRow result={result} termination={termination} hasAnalysis={row.hasAnalysis} />
        </Box>
      )}
      {row.type === "comment" && <CommentRow row={row} />}
      {row.type === "diagram" && (
        <DiagramRow row={row} index={index} root={root} orientation={orientation} />
      )}
      {row.type === "hiddenVariations" && (
        <HiddenVariationsRow row={row} onReveal={() => onRevealVariation(row.parent)} />
      )}
      {row.type === "focusBoundary" && <FocusBoundaryRow />}
      {row.type === "fold" && (
        <FoldRow row={row} onToggle={() => onToggleFold(row.node, row.folded)} />
      )}
      {row.type === "moves" && (
        <InlineRow
          row={row}
          index={index}
          root={root}
          currentNode={currentNode}
          startNode={startNode}
          showComments={showComments}
          hasScoresheetReview={hasScoresheetReview}
          onToggleLine={onToggleLine}
        />
      )}
      {row.type === "table" && (
        <TableRow
          row={row}
          index={index}
          root={root}
          currentNode={currentNode}
          startNode={startNode}
          showComments={showComments}
          hasScoresheetReview={hasScoresheetReview}
        />
      )}
    </Box>
  );
}

function notationScoreText(score: Score | null): string | undefined {
  return score ? formatScore(score.value, 1) : undefined;
}

function moveProps(
  move: NotationMove,
  index: NotationNodeIndex,
  root: TreeNode,
  currentNode: TreeNode,
  startNode: TreeNode,
  showComments: boolean,
  unsure: boolean,
  tableLayout?: boolean,
  scoreText?: string,
) {
  return {
    node: move.node,
    nodeIndex: index,
    root,
    halfMoves: move.node.halfMoves,
    move: move.node.san,
    fen: move.node.fen,
    // A diagram row below the move shows the comment under its board; a hidden comment shows
    // only as its marker.
    comment: move.diagram || move.commentsHidden ? "" : (move.comment ?? move.node.comment),
    coachComment: move.diagram || move.commentsHidden ? undefined : move.node.coachComment,
    hiddenComment: move.hiddenComment,
    startingComment: move.startingComment,
    annotations: nagGlyphs(move.node.nags),
    showComments,
    first: move.first,
    isStart: move.node === startNode,
    isCurrentVariation: move.node === currentNode,
    tableLayout,
    scoreText,
    analysis: move.analysis,
    openVariation: move.openVariation,
    unsure,
    positionName: move.positionName,
  };
}

/**
 * The class and indentation of a placed row: set in by its depth, with the side-line look when it lies
 * inside a side line. `extra` adds the row kind's own class.
 */
function placementProps(
  row: BlockPlacement,
  extra?: string,
): { className?: string; style?: React.CSSProperties } {
  const classes = [
    extra,
    row.depth >= 1 ? styles.indented : undefined,
    row.sideLine ? styles.sideLine : undefined,
  ].filter(Boolean);
  return {
    className: classes.length > 0 ? classes.join(" ") : undefined,
    style: { "--notation-columns": indentColumns(row.depth) } as React.CSSProperties,
  };
}

/** Levels indented by a full column; deeper ones take half a column, so their text keeps its room. */
const FULL_INDENT_LEVELS = 4;

/** The columns (GameNotation.module.css `.indented`) to the left of a row `level` blocks deep. */
function indentColumns(level: number): number {
  return level <= FULL_INDENT_LEVELS ? level : (level + FULL_INDENT_LEVELS) / 2;
}

/** Places a guide line, or the toggle on top of it, in the column of its level. */
function guideColumnStyle(level: number): React.CSSProperties {
  return { "--notation-guide-column": indentColumns(level) } as React.CSSProperties;
}

/**
 * One line per enclosing block, each in its level's column, inset where its block starts or ends.
 * The lines of the blocks the current move lies in are gold. A side line's toggle stands on top of
 * its line, which then starts below it.
 */
function NotationGuides({
  row,
  currentBlocks,
}: {
  row: BlockPlacement & { lineHead?: SideLineHead };
  currentBlocks: ReadonlySet<number>;
}) {
  if (row.guides.length === 0) return null;
  const toggleLevel = row.lineHead?.folded === undefined ? -1 : row.guides.length - 1;
  return (
    <>
      {row.guides.map((guide, level) => (
        <span
          // Levels never reorder within a row.
          key={level}
          aria-hidden
          className={styles.guide}
          data-notation-guide={level}
          data-guide-start={guide.start ? "true" : undefined}
          data-guide-end={guide.end ? "true" : undefined}
          data-guide-current={currentBlocks.has(row.blocks[level]) ? "true" : undefined}
          data-guide-toggle={level === toggleLevel ? "true" : undefined}
          style={guideColumnStyle(level)}
        />
      ))}
    </>
  );
}

/**
 * A move played in Read beside the repertoire (row 75): not a node of the tree, so it has no menu,
 * no comments and no path. A click shows it on the board.
 */
function TrialMoveCell({
  node,
  ply,
  first,
  tableLayout,
  isCurrent,
}: {
  node: TreeNode;
  /** Its place in the trial line, counted from 1. */
  ply: number;
  first: boolean;
  tableLayout: boolean;
  isCurrent: boolean;
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const moveNumber = tableLayout ? undefined : inlineMoveNumber(node.halfMoves, first);
  return (
    <Box
      component="span"
      className={tableLayout ? styles.trialMove : `${styles.trialMove} ${styles.inlineMove}`}
      data-trial-move={ply}
      data-notation-current={isCurrent ? "true" : undefined}
      style={{
        display: tableLayout ? "flex" : undefined,
        fontSize: "80%",
        width: tableLayout ? "100%" : undefined,
      }}
    >
      {moveNumber !== undefined && <span className={styles.moveNumber}>{moveNumber}</span>}
      <MoveCell
        move={node.san ?? ""}
        annotations={[]}
        isStart={false}
        isCurrentVariation={isCurrent}
        hint={t("Repertoire.Mode.NotInRepertoire")}
        onClick={() => store.getState().goToReadLinePly(ply)}
        onContextMenu={(event) => event.preventDefault()}
        fullWidth={tableLayout}
      />
    </Box>
  );
}

function InlineRow({
  row,
  index,
  root,
  currentNode,
  startNode,
  showComments,
  hasScoresheetReview,
  onToggleLine,
}: {
  row: Extract<NotationRow, { type: "moves" }>;
  index: NotationNodeIndex;
  root: TreeNode;
  currentNode: TreeNode;
  startNode: TreeNode;
  showComments: boolean;
  hasScoresheetReview: boolean;
  onToggleLine: (head: SideLineHead) => void;
}) {
  const { t } = useTranslation();
  const head = row.lineHead;
  const count = head?.count;
  const hidesMoves = count !== undefined && count.nodes > row.moves.length;
  const foldedSize =
    count &&
    [
      t("Board.Repertoire.Lines.MoveCount", { count: count.nodes }),
      ...(count.lines > 1 ? [t("Notation.Focus.Lines", { count: count.lines })] : []),
    ].join(", ");
  return (
    <Box
      {...placementProps(row, head ? `${styles.movesRow} ${styles.lineStart}` : styles.movesRow)}
      data-notation-text
      data-notation-line={head?.folded === undefined ? undefined : head.folded ? "folded" : "open"}
    >
      {head?.folded !== undefined && (
        <IconAction
          label={t("Notation.ToggleVariation")}
          size="xs"
          variant="subtle"
          className={styles.lineToggle}
          style={guideColumnStyle(row.depth - 1)}
          aria-expanded={!head.folded}
          onClick={() => onToggleLine(head)}
        >
          {head.folded ? <ChevronRight size="0.75rem" /> : <ChevronDown size="0.75rem" />}
        </IconAction>
      )}
      {row.moves.map((move) =>
        move.trialPly !== undefined ? (
          <TrialMoveCell
            key={`trial-${move.trialPly}`}
            node={move.node}
            ply={move.trialPly}
            first={move.first}
            tableLayout={false}
            isCurrent={move.node === currentNode}
          />
        ) : (
          <CompleteMoveCell
            key={move.node.fen}
            {...moveProps(
              move,
              index,
              root,
              currentNode,
              startNode,
              showComments,
              hasScoresheetReview && !row.sideLine && move.node.unsure === true,
            )}
            lineStart={move.node === head?.node}
          />
        ),
      )}
      {head && count && (
        // The row's toggle is the control for the keyboard; this is the larger target beside it.
        <UnstyledButton
          type="button"
          tabIndex={-1}
          className={styles.lineSummary}
          data-notation-line-summary
          aria-label={hidesMoves ? undefined : t("Notation.ToggleVariation")}
          onClick={() => onToggleLine(head)}
        >
          {/* Only notes hidden: the moves are all there, and their number would read as more. */}
          {hidesMoves ? `… (${foldedSize})` : "…"}
        </UnstyledButton>
      )}
    </Box>
  );
}

function CommentRow({ row }: { row: Extract<NotationRow, { type: "comment" }> }) {
  return (
    <Box className={styles.commentRow} data-notation-comment-row>
      <MoveComments
        comment={row.comment}
        coachComment={row.coachComment}
        annotatedNode={row.annotatedNode}
      />
    </Box>
  );
}

function DiagramRow({
  row,
  index,
  root,
  orientation,
}: {
  row: Extract<NotationRow, { type: "diagram" }>;
  index: NotationNodeIndex;
  root: TreeNode;
  orientation: "white" | "black";
}) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const moveHighlight = useAtomValue(moveHighlightAtom);
  const { node } = row;
  return (
    <Box data-notation-diagram {...placementProps(row, styles.diagram)}>
      <UnstyledButton
        className={styles.diagramBoard}
        aria-label={t("Notation.DiagramGoTo")}
        onClick={() => {
          const path = pathForNotationNode(index, node);
          if (path && store.getState().root === root) store.getState().goToMove(path);
        }}
      >
        <NotationDiagramBoard node={node} orientation={orientation} moveHighlight={moveHighlight} />
      </UnstyledButton>
      {(row.comment || row.coachComment) && (
        <Box pt="xs">
          <MoveComments
            comment={row.comment}
            coachComment={row.coachComment}
            annotatedNode={node}
          />
        </Box>
      )}
    </Box>
  );
}

/** How many side lines a filter hides here, and the way to show them. */
function HiddenVariationsRow({
  row,
  onReveal,
}: {
  row: Extract<NotationRow, { type: "hiddenVariations" }>;
  onReveal: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Box {...placementProps(row, styles.hiddenVariations)}>
      <UnstyledButton
        type="button"
        className={styles.revealVariations}
        data-notation-reveal-variations={row.count}
        onClick={onReveal}
      >
        <Plus size="0.65rem" aria-hidden />
        <span>
          {t("Notation.HiddenVariations", {
            count: row.count,
            defaultValue: "{{count}} hidden lines",
          })}
        </span>
      </UnstyledButton>
    </Box>
  );
}

/** Where the moves leading to the focus end and the part below it begins. */
function FocusBoundaryRow() {
  const { t } = useTranslation();
  return (
    <Box className={styles.focusBoundary} data-notation-focus-boundary>
      <Text size="xs" c="dimmed">
        {t("Notation.Focus.Boundary")}
      </Text>
    </Box>
  );
}

/** A named position with a continuation: its name, the lines below it and the fold toggle. */
function FoldRow({
  row,
  onToggle,
}: {
  row: Extract<NotationRow, { type: "fold" }>;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Box
      {...placementProps(row, styles.foldRow)}
      data-notation-fold={row.folded ? "folded" : "open"}
    >
      <UnstyledButton
        type="button"
        className={styles.foldToggle}
        aria-expanded={!row.folded}
        onClick={onToggle}
      >
        {row.folded ? (
          <ChevronRight size="0.75rem" aria-hidden />
        ) : (
          <ChevronDown size="0.75rem" aria-hidden />
        )}
        <span className={styles.foldName}>{row.name}</span>
        <span className={styles.foldLines}>{t("Notation.Focus.Lines", { count: row.lines })}</span>
      </UnstyledButton>
    </Box>
  );
}

function TableRow({
  row,
  index,
  root,
  currentNode,
  startNode,
  showComments,
  hasScoresheetReview,
}: {
  row: Extract<NotationRow, { type: "table" }>;
  index: NotationNodeIndex;
  root: TreeNode;
  currentNode: TreeNode;
  startNode: TreeNode;
  showComments: boolean;
  hasScoresheetReview: boolean;
}) {
  // Show evaluations alone decides the numbers after the moves; Show comments does not.
  const showEvaluations = useAtomValue(showEvaluationsAtom);
  const store = useContext(TreeStateContext)!;
  const engineScores = useStore(store, (s) => (showEvaluations ? s.engineScores : undefined));
  const scoreText = (node: TreeNode) =>
    showEvaluations ? notationScoreText(displayedScore(root, engineScores, node)) : undefined;
  return (
    <Table layout="fixed">
      <Table.Tbody>
        <Table.Tr>
          <Table.Td className={styles.moveTableMoveNumber}>{row.moveNumber}</Table.Td>
          <Table.Td className={styles.moveTableCell}>
            {row.white?.trialPly !== undefined ? (
              <TrialMoveCell
                node={row.white.node}
                ply={row.white.trialPly}
                first
                tableLayout
                isCurrent={row.white.node === currentNode}
              />
            ) : row.white ? (
              <CompleteMoveCell
                {...moveProps(
                  row.white,
                  index,
                  root,
                  currentNode,
                  startNode,
                  showComments,
                  hasScoresheetReview && row.white.node.unsure === true,
                  true,
                  scoreText(row.white.node),
                )}
              />
            ) : (
              <Text className={styles.moveTableDots}>...</Text>
            )}
          </Table.Td>
          <Table.Td className={styles.moveTableCell}>
            {row.black?.trialPly !== undefined ? (
              <TrialMoveCell
                node={row.black.node}
                ply={row.black.trialPly}
                first
                tableLayout
                isCurrent={row.black.node === currentNode}
              />
            ) : row.black ? (
              <CompleteMoveCell
                {...moveProps(
                  row.black,
                  index,
                  root,
                  currentNode,
                  startNode,
                  showComments,
                  hasScoresheetReview && row.black.node.unsure === true,
                  true,
                  scoreText(row.black.node),
                )}
              />
            ) : row.splitRow ? (
              <Text className={styles.moveTableDots}>...</Text>
            ) : null}
          </Table.Td>
        </Table.Tr>
      </Table.Tbody>
    </Table>
  );
}

export default memo(GameNotation);

/**
 * The comments a Read tree tab shows along its line: those of the line's game (f-20261212-07,
 * G4), while the tab's tree is the file's merged tree (Read, not dirty, verified at the document's
 * revision). Otherwise none, and the notation shows the merged comments.
 */
function useLineGameComments(
  treeTab: TreeTab | undefined,
  store: TreeStore,
  root: TreeNode,
  position: readonly number[],
): ReadonlyMap<TreeNode, LineComment> | undefined {
  const document = useTabRepertoireDocument(treeTab?.gameOrigin.file.handle, store, root);
  const freshness = useFileFreshness(treeTab?.value ?? "");
  const dirty = useStore(store, (state) => state.dirty);
  return useMemo(() => {
    if (
      !treeTab ||
      dirty ||
      document?.status !== "ready" ||
      freshness.state !== "verified" ||
      freshness.verifiedRevision !== document.revision ||
      document.games.filter((game) => game.inTree).length < 2
    ) {
      return undefined;
    }
    const nodes: TreeNode[] = [];
    let node = root;
    for (const index of position) {
      const child = node.children[index];
      if (!child) return undefined;
      nodes.push(child);
      node = child;
    }
    const comments = lineGameComments(
      document,
      nodes.map((line) => getBoardState(line.fen)),
    );
    if (!comments) return undefined;
    return new Map(comments.map((comment, index) => [nodes[index], comment]));
  }, [treeTab, dirty, document, freshness, root, position]);
}
