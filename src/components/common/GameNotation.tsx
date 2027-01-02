import { useOwnerTab, useTabAtom } from "@/state/tabScope";
import type { RepertoireColor } from "@/components/files/repertoireColor";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabStoredFile, isTreeTab, type TreeTab } from "@/utils/tabFiles";
import { useFileFreshness } from "@/state/fileFreshness";
import { lineGameComments, type LineComment } from "@/state/repertoireDocument";
import { useTabRepertoireDocument } from "@/components/panels/practice/useRepertoireDocument";
import { Box, Overlay, Paper, ScrollArea, Stack, Button } from "@mantine/core";
import { useAtom, useAtomValue } from "jotai";
import { memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { ResultFallback } from "@/components/boards/GameResult";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { TreeStore } from "@/state/store/tree";
import { isTreeViewDeferred, useTreeView, useTreeViewDeferred } from "@/state/deferredTreeView";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { useOpenVariationCheck } from "@/hooks/openVariationHooks";
import {
  invisibleFamily,
  opponentPreparationAtom,
  showCommentsFamily,
  showDiagramsFamily,
  showVariationsFamily,
  tabPreparationViewFamily,
  tableViewAtom,
  showEngineLinesAtom,
  readCurrentCommentOnlyAtom,
} from "@/state/atoms";
import { keyMapAtom } from "@/state/keybinds";
import { sideTiming } from "@/utils/clock";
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
import {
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
  movePathKey,
  notationRowFor,
  pathForNotationNode,
  variationCollapseKey,
  widenFocusToCursor,
  type FoldStates,
  type NotationFolds,
  type NotationRow,
  type NotationRows,
  type SideLineHead,
} from "./notationRows";
import styles from "./GameNotation.module.css";
import { useFormatSan } from "@/hooks/useFormatSan";
import { inlineMoveNumber } from "@/utils/format";
import { GameReferenceProvider } from "./GameReference";
import { usePositionNameDialog } from "@/components/boards/PositionNameModal";
import { useTrainFromHere } from "@/components/panels/practice/useTrainFromHere";
import {
  hasNamedPosition,
  namedPositionsAlong,
  type NamedPathPart,
  RepertoireNotationContext,
  type RepertoireNotationActions,
  useNotationFocus,
  usePublishFocusShownInRead,
} from "@/components/boards/useNotationFocus";
import { classifyTreeNodes, preparationViewForSource } from "@/utils/preparationNotation";
import {
  type FoldAllAction,
  type FocusHeaderState,
  type NotationArrangeProps,
  NotationHeader,
  type NotationWay,
  type PreparationHeaderState,
} from "./NotationHeader";
import { NotationVirtualRow } from "./NotationVirtualRow";
import { type ToggleAnchor, useNotationScroll } from "./useNotationScroll";

// Room for three inline move rows, including their padding and line boxes.
const NOTATION_MIN_HEIGHT_REM = "9rem";

// Softens the hidden-notation placeholder into the familiar blurred look. The placeholder carries no
// game data, so the blur is only styling (row 26 of the feedback sheet: a blurred "!!" colour
// showed where a puzzle's key move was).
const HIDDEN_NOTATION_FILTER = "blur(8px)";
// Fixed so the placeholder reveals nothing about a game's length.
const HIDDEN_NOTATION_PLACEHOLDER_ROWS = 6;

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
  const root = useTreeView(store, (s) => s.root);
  const headers = useTreeView(store, (s) => s.headers);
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
  const viewDeferred = useTreeViewDeferred(store);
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
  usePublishFocusShownInRead(readMode && repertoireView === true && preparationInChapter);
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
  // The View menu's switches as they take effect here, for the rows and for the scrolling alike: a
  // changed object rebuilds the rows and centres the current move. A switch without effect (either
  // one in a fixed view or on a Read line, engine lines while variations are hidden) leaves the
  // object as it is.
  const variationsShown = !showReadLine && (fixedView === true || showVariations);
  const engineLinesShown = variationsShown && (fixedView === true || showEngineLines);
  const viewSettings = useMemo(
    () => ({
      showVariations: variationsShown,
      showEngineLines: engineLinesShown,
      showComments,
      showDiagrams,
      tableView: tableLayout,
    }),
    [variationsShown, engineLinesShown, showComments, showDiagrams, tableLayout],
  );
  // What the player set in the preparation that decides which side lines are hidden, by content; null
  // where it hides none. These change under one preparation id. The preparation's views are no
  // trigger: reference counts that load in the background replace them too.
  const preparationFilter =
    preparationInChapter && activePreparation && !preparationView?.showAllLines
      ? JSON.stringify([
          activePreparation.id,
          activePreparation.source,
          // As in the classification above: the other scopes hide the same lines.
          activePreparation.scope === "all",
          activePreparation.minGames,
          activePreparation.choices,
        ])
      : null;
  // Read shows only the current move's comment unless the View menu shows them all (row 74).
  const currentCommentOnly = showReadLine && showComments && readCurrentCommentOnly;
  const commentsAt = currentCommentOnly ? currentNode : undefined;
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
      ...viewSettings,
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
    viewSettings,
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

  const {
    viewport,
    virtualItems,
    totalSize,
    measureElement,
    anchorToggledRow,
    requestCollapseAll,
    onClickCapture,
  } = useNotationScroll({
    store,
    model,
    currentNode,
    positionKey,
    invisible,
    viewDeferred,
    view: [
      documentId,
      viewSettings,
      currentCommentOnly,
      lineFolds,
      revealedVariations,
      preparationInChapter,
      preparationFilter,
      markOpenVariations,
      focusKey,
      foldStates,
      foldByDefault,
      // Read and Edit show other rows for the same cursor (a line, a tree): a view change.
      showReadLine,
      // A step along a trial line moves the shown move without moving the cursor (row 75).
      trialMoves?.length,
    ],
  });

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

  const runFoldAll = useCallback(() => {
    if (foldAllAction === "expandLines") {
      setAllLineFolds(false);
      return;
    }
    if (foldAllAction === "collapseHeadings") setAllFolds(true);
    else setAllLineFolds(true);
    requestCollapseAll();
  }, [foldAllAction, requestCollapseAll, setAllFolds, setAllLineFolds]);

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
            showReadLine={showReadLine}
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
          viewportProps={{ onClickCapture }}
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
                    height: totalSize,
                    width: "100%",
                    position: "relative",
                  }}
                >
                  {virtualItems.map((virtualRow) => (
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
                      measureRef={measureElement}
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
