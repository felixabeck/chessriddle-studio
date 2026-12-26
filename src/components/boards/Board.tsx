import { useTabAtom, useOwnerTabId } from "@/state/tabScope";
import { useBoardOrientation, useToggleOrientation } from "./useToggleOrientation";
import type { DrawShape } from "@lichess-org/chessground/draw";
import { Box, Center, Group, Text } from "@mantine/core";
import { ChevronRight } from "lucide-react";
import {
  type Color,
  makeSquare,
  makeUci,
  type NormalMove,
  opposite,
  type Piece,
  parseSquare,
  parseUci,
  type SquareName,
} from "chessops";
import { chessgroundDests } from "chessops/compat";
import { makeFen } from "chessops/fen";
import { makeSan, parseSan } from "chessops/san";
import { freeEditingColor, withPlacedPiece } from "@/components/boards/freeBoardEdits";
import { atom, useAtom, useAtomValue } from "jotai";
import {
  memo,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useHotkeys } from "@/hooks/useHotkeys";
import { useTranslation } from "react-i18next";
import { match } from "ts-pattern";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { Chessground, type ChessgroundRef } from "@/chessground/Chessground";
import { useNodeDrawables } from "@/chessground/useNodeDrawables";
import {
  autoPromoteAtom,
  createBestMovesAtom,
  enginesAtom,
  tabEngineSettingsFamily,
  threatFamily,
  evalOpenFamily,
  showCommentsFamily,
  materialDisplayAtom,
  moveHighlightAtom,
  moveInputAtom,
  showArrowsAtom,
  showEngineLinesAtom,
  showEngineMarksAtom,
  showConsecutiveArrowsAtom,
  showCoordinatesAtom,
  showDestsAtom,
  showVariationArrowsAtom,
  snapArrowsAtom,
  invisibleFamily,
  matchesReviewFocus,
  reviewFocusFamily,
} from "@/state/atoms";
import { coordinatesOnBoard } from "@/state/boardSurround";
import { keyMapAtom } from "@/state/keybinds";
import classes from "@/styles/Chessboard.module.css";
import { nagGlyphs } from "@/utils/annotation";
import { shownNags } from "@/utils/gameReview";
import { shownLine } from "@/state/store/shownTree";
import { hasTreeClock } from "@/utils/clock";
import { analysisSearch } from "@/utils/analysisSearch";
import { displayedScore } from "@/utils/displayedScore";
import { isVisibleContinuation } from "@/utils/treeReducer";
import {
  lastMoveSquares,
  lastMoveTarget,
  type MoveSquares,
  moveSquares,
  normalizeEditedFen,
  positionFromFen,
  translateChessopsError,
} from "@/utils/chessops";
import { scheduleBoardFocusCheck } from "@/utils/boardFocus";
import { backgroundHotkeyOptions, boardFocusTarget } from "@/utils/keyboardOwnership";
import ShowMaterial from "../common/ShowMaterial";
import { TreeStateContext, useVariationChooser } from "@/components/common/TreeStateContext";
import BoardFrame from "@/components/boards/BoardFrame";
import BoardSurround from "@/components/boards/BoardSurround";
import {
  childMoveArrow,
  chooserArrows,
  continuationBrushes,
  reviewFocusArrows,
} from "@/components/boards/continuationArrows";
import { FidePlayerDialogs } from "../common/FidePlayerDialogs";
import { lineTitleOf } from "@/utils/lineTitle";
import { ENGINE_ARROW_BRUSHES, resolveEngineColors } from "@/utils/engineColors";
import AnnotationHint from "./AnnotationHint";
import IconAction from "../common/IconAction";
import { accessibleBoardGrid, accessibleSquareLabel, boardColorLabel } from "./boardAccessibility";
import { BoardBar } from "./BoardBar";
import Clock from "./Clock";
import EvalBar from "./EvalBar";
import { useEvalBarScore } from "./useEvalBarScore";
import MoveInput from "./MoveInput";
import PromotionModal from "./PromotionModal";
import { useMoveWheel } from "./useMoveWheel";

const LARGE_BRUSH = 11;
const MEDIUM_BRUSH = 7.5;
const SMALL_BRUSH = 4;
const BAR_HEIGHT = "1.9rem";
// The space between a bar and the board.
const BAR_GUTTER = "0.5rem";
const EVAL_WIDTH = "var(--board-eval-width, 25px)";
// The global focus ring's reach (`src/styles/global.css`). The board no longer draws one, but the
// layout keeps this room beside it so the board's size and position stay unchanged.
const FOCUS_RING_EXTENT = "calc(var(--cf-focus-ring-width) + var(--cf-focus-ring-offset))";
// The collapsed bar's reopen button. Its column is never narrower, since the board clips what
// passes the column's edge: an 8px stacked column cut the chevron's left side.
const SHOW_EVAL_BUTTON_SIZE = "1rem";
const VISUALLY_HIDDEN_STYLE = {
  position: "absolute",
  width: 1,
  height: 1,
  padding: 0,
  margin: -1,
  overflow: "hidden",
  clip: "rect(0, 0, 0, 0)",
  whiteSpace: "nowrap",
  border: 0,
} as const;

/** A move sent to the native game and not yet in the tree; `baseFen` is the position it was made in. */
type SubmittedMove = {
  baseFen: string;
  fen: string;
  lastMove: MoveSquares;
};
const NO_DESTS = new Map<SquareName, SquareName[]>();

interface ChessboardProps {
  editingMode: boolean;
  repertoire?: boolean;
  /** Opens the line naming dialog when a repertoire line's title is clicked. */
  onRenameLine?: () => void;
  viewOnly?: boolean;
  disableVariations?: boolean;
  movable?: "both" | "white" | "black" | "turn" | "none";
  boardRef: React.MutableRefObject<HTMLDivElement | null>;
  whiteTime?: number;
  blackTime?: number;
  practiceMove?: {
    canMove: boolean;
    hintSan?: string;
    submitMove: (san: string) => void;
  };
  selectedPiece?: Piece | null;
  onMove?: (uci: string) => Promise<boolean>;
  cgRef?: React.Ref<ChessgroundRef>;
  enablePremoves?: boolean;
  /** Action controls in the top board bar, left of the clock (at the right end without one). */
  actions?: ReactNode;
  /** A double-click on a side's clock; never offered while a live clock runs. */
  onClockDoubleClick?: (color: "white" | "black") => void;
}

function Board({
  editingMode,
  repertoire,
  onRenameLine,
  viewOnly,
  disableVariations,
  movable = "turn",
  boardRef,
  whiteTime,
  blackTime,
  practiceMove,
  selectedPiece,
  onMove,
  cgRef,
  enablePremoves = false,
  actions,
  onClockDoubleClick,
}: ChessboardProps) {
  const { t } = useTranslation();

  const store = useContext(TreeStateContext)!;

  const root = useStore(store, (s) => s.root);
  const rootFen = useStore(store, (s) => s.root.fen);
  const engineScores = useStore(store, (s) => s.engineScores);
  const moves = useStore(
    store,
    useShallow((s) => shownLine(s)),
  );
  const headers = useStore(store, (s) => s.headers);
  const currentNode = useStore(store, (s) => s.currentNode());
  const position = useStore(
    store,
    useShallow((s) => s.position),
  );
  const positionPath = position.join(",");
  const documentId = useStore(store, (s) => s.documentId);
  const summaryCreatedAt = useStore(store, (s) => s.report.summary?.createdAt ?? null);
  const [reviewFocus, setReviewFocus] = useAtom(useTabAtom(reviewFocusFamily));
  const reviewFocusMatches = matchesReviewFocus(reviewFocus, {
    documentId,
    path: position,
    fen: currentNode.fen,
    summaryCreatedAt,
  });

  // A board that mounts after a tab switch or route change takes keyboard focus from the clicked tab.
  useEffect(() => scheduleBoardFocusCheck(), []);

  useEffect(() => {
    if (reviewFocus !== null && !reviewFocusMatches) {
      setReviewFocus(null);
    }
  }, [reviewFocus, reviewFocusMatches, setReviewFocus]);

  const tabId = useOwnerTabId();
  const evalBarScore = useEvalBarScore({
    score: displayedScore(root, engineScores, currentNode),
    tab: tabId,
    documentId,
    rootFen,
    moves,
  });
  const arrows = useAtomValue(
    useMemo(() => createBestMovesAtom(tabId, rootFen, moves), [tabId, rootFen, moves]),
  );
  const threat = useAtomValue(useTabAtom(threatFamily));
  // The arrow brushes of each loaded engine, in the order of `arrows`; null while it is paused.
  const engineBrushes = useAtomValue(
    useMemo(
      () =>
        atom((get) => {
          const engines = get(enginesAtom) ?? [];
          const colors = resolveEngineColors(engines);
          return engines
            .filter((engine) => engine.loaded)
            .map(({ id }) =>
              get(tabEngineSettingsFamily({ tab: tabId, engineId: id })).enabled
                ? ENGINE_ARROW_BRUSHES[colors.get(id)!]
                : null,
            );
        }),
      [tabId],
    ),
  );

  const goToNext = useStore(store, (s) => s.goToNext);
  const goToPrevious = useStore(store, (s) => s.goToPrevious);
  const storeMakeMove = useStore(store, (s) => s.makeMove);
  // A repertoire in Read is looked at, not edited: nothing is drawn, and a move it does not hold
  // is refused by the store (the notation shows the notice).
  const reading = useStore(store, (s) => s.editMode === "read");
  const clearShapes = useStore(store, (s) => s.clearShapes);
  const nodeDrawables = useNodeDrawables(store);
  const setFen = useStore(store, (s) => s.setFen);

  const [pos, error] = positionFromFen(currentNode.fen);
  const [fideColor, setFideColor] = useState<Color | null>(null);

  const moveInput = useAtomValue(moveInputAtom);
  const showDests = useAtomValue(showDestsAtom);
  const moveHighlight = useAtomValue(moveHighlightAtom);
  const showArrows = useAtomValue(showArrowsAtom);
  const showVariationArrows = useAtomValue(showVariationArrowsAtom);
  const showEngineMarks = useAtomValue(showEngineMarksAtom);
  const showEngineLines = useAtomValue(showEngineLinesAtom);
  const notationHidden = useAtomValue(useTabAtom(invisibleFamily));
  const showConsecutiveArrows = useAtomValue(showConsecutiveArrowsAtom);
  const autoPromote = useAtomValue(autoPromoteAtom);
  const showCoordinates = useAtomValue(showCoordinatesAtom);
  const materialDisplay = useAtomValue(materialDisplayAtom);

  const dests = useMemo(() => {
    return pos ? chessgroundDests(pos) : new Map<SquareName, SquareName[]>();
  }, [pos]);

  const boardDests =
    editingMode || viewOnly || (disableVariations && currentNode.children.length > 0)
      ? undefined
      : dests;
  const premovesEnabled = enablePremoves && !editingMode && !viewOnly;

  const [pendingMove, setPendingMove] = useState<NormalMove | null>(null);
  // A move handed to `onMove` waits for the native game's answer. Until the tree holds it, the
  // board shows it where it was dropped, so no re-render can snap the piece back and replay it;
  // a refused move returns the board to the tree. Only the position it was made in shows it.
  const [submittedMove, setSubmittedMove] = useState<SubmittedMove | null>(null);
  const shownMove = submittedMove?.baseFen === currentNode.fen ? submittedMove : null;
  const shownPos = shownMove ? positionFromFen(shownMove.fen)[0] : pos;
  const boardFen = shownMove?.fen ?? currentNode.fen;
  const [, restoreLiveBoard] = useState(0);
  // A pending promotion belongs to the position it was started in. Navigating away (wheel,
  // notation, engine line) drops it, so a later choice can never play the move in a position the
  // user did not make it in.
  const moveOrigin = `${positionPath}|${currentNode.fen}`;
  const [pendingMoveOrigin, setPendingMoveOrigin] = useState(moveOrigin);
  if (pendingMoveOrigin !== moveOrigin) {
    setPendingMoveOrigin(moveOrigin);
    setPendingMove(null);
  }

  const turn = shownPos?.turn || "white";
  const orientation = useBoardOrientation(headers.orientation || "white");
  const toggleOrientation = useToggleOrientation();

  const keyMap = useAtomValue(keyMapAtom);
  useHotkeys(keyMap.SWAP_ORIENTATION.keys, () => toggleOrientation(), backgroundHotkeyOptions);
  useHotkeys(keyMap.CLEAR_SHAPES.keys, () => clearShapes(), {
    ...backgroundHotkeyOptions,
    preventDefault: true,
  });
  const [evalOpen, setEvalOpen] = useAtom(useTabAtom(evalOpenFamily));
  const evalColumnWidth = evalOpen ? EVAL_WIDTH : `max(${EVAL_WIDTH}, ${SHOW_EVAL_BUTTON_SIZE})`;

  async function makeMove(move: NormalMove) {
    if (!pos) return;
    const san = makeSan(pos, move);
    if (practiceMove) {
      if (!practiceMove.canMove) return;
      practiceMove.submitMove(san);
      // Chessground already moved the piece. Reapply the live position and destinations
      // even when the controller rejects the move without changing the tree or phase.
      restoreLiveBoard((revision) => revision + 1);
      setPendingMove(null);
    } else {
      // A game move becomes part of the tree only after the native authority
      // accepts it. This prevents rejected moves from corrupting the visible line.
      if (onMove) {
        const played = pos.clone();
        played.play(move);
        const submitted: SubmittedMove = {
          baseFen: currentNode.fen,
          fen: makeFen(played.toSetup()),
          lastMove: moveSquares(pos, move),
        };
        setSubmittedMove(submitted);
        try {
          await onMove(makeUci(move));
        } finally {
          setSubmittedMove((current) => (current === submitted ? null : current));
          setPendingMove(null);
        }
        return;
      }
      const shown = store.getState().currentNode();
      storeMakeMove({
        payload: move,
        clock: pos.turn === "white" ? whiteTime : blackTime,
      });
      // Chessground already moved the piece. A move the store did not take leaves the shown node
      // as it was, so put the live position back as for a rejected practice move.
      if (store.getState().currentNode() === shown) restoreLiveBoard((revision) => revision + 1);
      setPendingMove(null);
    }
  }

  const { choice } = useVariationChooser();
  const isPractice = practiceMove !== undefined;
  const hintSan = practiceMove?.hintSan;
  const shapes = useMemo(() => {
    const [pos] = positionFromFen(currentNode.fen);
    const shapes: DrawShape[] = isPractice ? [] : chooserArrows(choice);
    if (hintSan && pos) {
      const hint = parseSan(pos, hintSan);
      if (hint) {
        const [orig, dest] = moveSquares(pos, hint);
        shapes.push({ orig, dest, brush: "green" });
      }
    }
    if (reviewFocusMatches && !isPractice && !notationHidden && pos && reviewFocus) {
      for (const arrow of reviewFocusArrows(pos, reviewFocus.playedSan, reviewFocus.betterSan)) {
        if (!shapes.find((s) => s.orig === arrow.orig && s.dest === arrow.dest)) {
          shapes.push(arrow);
        }
      }
    }
    // A threat is searched with the other side to move, so its line is read from that position.
    const searched = analysisSearch(currentNode.fen, [], threat).searchedBoardFen;
    const [searchedPos] = searched ? positionFromFen(searched) : [null];
    if (showArrows && evalOpen && arrows.size > 0 && searchedPos) {
      const entries = Array.from(arrows.entries()).sort((a, b) => a[0] - b[0]);
      for (const [i, moves] of entries) {
        const brushes = engineBrushes[i];
        if (brushes) {
          const bestWinChance = moves[0].winChance;
          for (const [j, { pv, winChance }] of moves.entries()) {
            const posClone = searchedPos.clone();
            let prevSquare: SquareName | null = null;
            for (const [ii, uci] of pv.entries()) {
              const m = parseUci(uci)! as NormalMove;

              const [from, to] = moveSquares(posClone, m);
              posClone.play(m);
              if (prevSquare === null) {
                prevSquare = from;
              }
              const brushSize = match(bestWinChance - winChance)
                .when(
                  (d) => d < 2.5,
                  () => LARGE_BRUSH,
                )
                .when(
                  (d) => d < 5,
                  () => MEDIUM_BRUSH,
                )
                .otherwise(() => SMALL_BRUSH);

              if (ii === 0 || (showConsecutiveArrows && j === 0 && ii % 2 === 0)) {
                if (
                  ii < 5 && // max 3 arrows
                  !shapes.find((s) => s.orig === from && s.dest === to) &&
                  prevSquare === from
                ) {
                  shapes.push({
                    orig: from,
                    dest: to,
                    brush: j === 0 ? brushes.strong : brushes.pale,
                    modifiers: {
                      lineWidth: brushSize,
                    },
                  });
                  prevSquare = to;
                } else {
                  break;
                }
              }
            }
          }
        }
      }
    }

    // Variation arrows: show all children moves when there are alternatives
    if (!isPractice && !choice && showVariationArrows && !notationHidden) {
      const shown = currentNode.children.filter((child, index) =>
        isVisibleContinuation(child, index, showEngineLines),
      );
      for (const child of shown.length > 1 ? shown : []) {
        const arrow = childMoveArrow(child, "variation", MEDIUM_BRUSH);
        if (arrow && !shapes.find((s) => s.orig === arrow.orig && s.dest === arrow.dest)) {
          shapes.push(arrow);
        }
      }
    }
    return shapes;
  }, [
    currentNode.fen,
    choice,
    isPractice,
    hintSan,
    showArrows,
    evalOpen,
    arrows,
    threat,
    engineBrushes,
    showConsecutiveArrows,
    showVariationArrows,
    showEngineLines,
    currentNode.children,
    notationHidden,
    reviewFocusMatches,
    reviewFocus,
  ]);

  const treeHasClock = useMemo(() => hasTreeClock(root), [root]);
  const hasClock =
    !!whiteTime ||
    !!blackTime ||
    !!headers.time_control ||
    !!headers.white_time_control ||
    !!headers.black_time_control ||
    treeHasClock;
  // A running game's clocks are not entered by hand.
  const clockDoubleClick = (color: "white" | "black") =>
    onClockDoubleClick && whiteTime === undefined && blackTime === undefined
      ? () => onClockDoubleClick(color)
      : undefined;

  const practiceLock = practiceMove !== undefined && !practiceMove.canMove;

  const movableColor: "white" | "black" | "both" | undefined = useMemo(() => {
    return practiceLock
      ? undefined
      : editingMode
        ? freeEditingColor(selectedPiece)
        : match(movable)
            .with("white", () => "white" as const)
            .with("black", () => "black" as const)
            .with("turn", () => turn)
            .with("both", () => "both" as const)
            .with("none", () => undefined)
            .exhaustive();
  }, [practiceLock, editingMode, selectedPiece, movable, turn]);

  function boardAllows(from: SquareName, to: SquareName): boolean {
    const sourceColor = pos?.board.get(parseSquare(from)!)?.color;
    return (
      // A move still waiting for the native game's answer takes no further move, typed or played.
      !shownMove &&
      boardDests?.get(from)?.includes(to) === true &&
      sourceColor !== undefined &&
      (movableColor === "both" || movableColor === sourceColor)
    );
  }

  const annotations = nagGlyphs(shownNags(currentNode, showEngineMarks));

  const onWheel = useMoveWheel({ goToNext, goToPrevious });
  const [snapArrows] = useAtom(snapArrowsAtom);
  const showComments = useAtomValue(useTabAtom(showCommentsFamily));

  const setBoardFen = useCallback(
    (fen: string) => {
      if (!fen || !editingMode) {
        return;
      }
      const boardFen = `${fen} ${currentNode.fen.split(" ").slice(1).join(" ")}`;
      const newFen = normalizeEditedFen(boardFen);
      if (!newFen) return;

      if (newFen !== currentNode.fen) {
        setFen(newFen);
      }
    },
    [editingMode, currentNode, setFen],
  );

  useHotkeys(keyMap.TOGGLE_EVAL_BAR.keys, () => setEvalOpen((e) => !e), backgroundHotkeyOptions);

  const square = lastMoveTarget(currentNode);
  const lastMove = lastMoveSquares(currentNode);

  // The side the board is oriented for plays from the bottom bar.
  const bottomColor = orientation;
  const topColor = opposite(orientation);
  const playerBar = (color: Color) => ({
    name: headers[color],
    rating: color === "white" ? headers.white_elo : headers.black_elo,
    onNameClick: () => setFideColor(color),
  });
  const topPlayer = playerBar(topColor);
  const lineTitle = repertoire ? lineTitleOf(headers) : undefined;
  // A repertoire line's name and idea form one title above the board; an idea-only line shows
  // its idea as the title.
  const repertoireTitle = lineTitle?.name ?? lineTitle?.idea ?? "";
  const repertoireDetail = lineTitle?.name ? lineTitle.idea : undefined;
  // An opening line has no players, so it shows one bar above the board and none below.
  const barsHeight = repertoire
    ? `(${BAR_HEIGHT} + ${BAR_GUTTER})`
    : `2 * (${BAR_HEIGHT} + ${BAR_GUTTER})`;
  const errorText = error && (
    <Text ta="center" c="danger">
      {translateChessopsError(t, error)}
    </Text>
  );
  const moveInputField = moveInput && (
    <MoveInput
      currentNode={currentNode}
      onMove={(move) => {
        if (!boardAllows(makeSquare(move.from), makeSquare(move.to))) return false;
        void makeMove(move);
        return true;
      }}
    />
  );

  return (
    <>
      <Box w="100%" h="100%">
        <Box
          style={{
            display: "flex",
            flexDirection: "column",
            width: "100%",
            height: "100%",
            minWidth: 0,
            flexWrap: "nowrap",
            overflow: "hidden",
            "--board-bar-inset": `calc(${evalColumnWidth} + var(--board-gap, var(--mantine-spacing-sm)))`,
            maxWidth:
              // The board is square, so its width is capped by the height left for it. Terms in order:
              // the board area's height (defaulting to the viewport minus navigation row 2.625rem and
              // the panel's bottom padding sm); the player bars and their gutters; the eval bar beside
              // the board (1.563rem, i.e. its 25px); md spacing and a 0.2rem fudge, both empirical
              // upstream constants (`git log -S` finds their origin); the focus-ring extent.
              `var(--board-max-width, calc(var(--board-area-height, calc(100vh - 2.625rem - var(--mantine-spacing-sm))) - ${barsHeight} + 1.563rem + var(--mantine-spacing-md) - 0.2rem + ${FOCUS_RING_EXTENT}))`,
          }}
        >
          <BoardBar
            name={repertoire ? repertoireTitle : topPlayer.name}
            detail={repertoire ? repertoireDetail : undefined}
            rating={repertoire ? undefined : topPlayer.rating}
            placeholder={repertoire ? t("GameInfo.UntitledLine") : undefined}
            onNameClick={
              repertoire ? (viewOnly || reading ? undefined : onRenameLine) : topPlayer.onNameClick
            }
            height={BAR_HEIGHT}
            placement="above"
            actions={actions}
            material={
              <ShowMaterial
                fen={boardFen}
                color={repertoire ? undefined : topColor}
                mode={materialDisplay}
              />
            }
            clock={
              hasClock && (
                <Clock
                  color={topColor}
                  turn={turn}
                  whiteTime={whiteTime}
                  blackTime={blackTime}
                  onDoubleClick={clockDoubleClick(topColor)}
                />
              )
            }
          >
            {repertoire && errorText}
            {repertoire && moveInputField}
          </BoardBar>
          {/* Gutters can shrink when the square board leaves less than the bars' minimum height. */}
          <Box h={BAR_GUTTER} />
          <Group
            data-board-surface
            w="100%"
            style={{
              position: "relative",
              minWidth: 0,
              flexWrap: "nowrap",
              columnGap: "var(--board-gap, var(--mantine-spacing-sm))",
              // The board's layout reserve for a focus ring (see FOCUS_RING_EXTENT): the eval column
              // keeps it on the left, this padding on the right.
              paddingRight: FOCUS_RING_EXTENT,
            }}
            gap="sm"
          >
            <Box
              h="100%"
              style={{
                width: evalColumnWidth,
              }}
            >
              {!evalOpen && (
                <Center h="100%" w="100%">
                  <IconAction
                    label={t("Board.Action.ShowEvaluation", { defaultValue: "Show evaluation" })}
                    size={SHOW_EVAL_BUTTON_SIZE}
                    onClick={() => setEvalOpen(true)}
                    onContextMenu={(e: MouseEvent<HTMLButtonElement>) => {
                      setEvalOpen(true);
                      e.preventDefault();
                    }}
                  >
                    <ChevronRight size="0.875rem" />
                  </IconAction>
                </Center>
              )}
              {evalOpen && (
                <EvalBar
                  score={evalBarScore?.score ?? null}
                  engineName={evalBarScore?.engineName ?? null}
                  orientation={orientation}
                />
              )}
            </Box>
            <BoardFrame>
              <Box
                // It holds focus only so the move keys reach their shortcuts and is never a Tab
                // stop, so Mantine's focus-never class keeps every focus ring off it.
                className={`${classes.chessboard} mantine-focus-never`}
                ref={boardRef}
                // Focusable from code only: keys pressed here reach the document's move hotkeys.
                role="group"
                tabIndex={-1}
                {...boardFocusTarget}
                aria-label={t("Board.AccessibleName", {
                  defaultValue: "Chessboard, {{orientation}} orientation",
                  orientation: boardColorLabel(t, orientation),
                })}
                onClick={() => {
                  if (nodeDrawables.eraseOnMovablePieceClick) clearShapes();
                }}
                onWheel={onWheel}
              >
                <PromotionModal
                  pendingMove={pendingMove}
                  cancelMove={() => setPendingMove(null)}
                  confirmMove={(p) => {
                    if (pendingMove) {
                      makeMove({
                        from: pendingMove.from,
                        to: pendingMove.to,
                        promotion: p,
                      });
                    }
                  }}
                  turn={turn}
                  orientation={orientation}
                />
                {/* A read-only description of the position for screen readers. */}
                <div role="table" style={VISUALLY_HIDDEN_STYLE}>
                  {accessibleBoardGrid(orientation).map((row) => (
                    <div
                      key={row[0]}
                      role="row"
                      aria-label={t("Board.Aria.Rank", { rank: row[0][1] })}
                    >
                      {row.map((square) => (
                        <div
                          key={square}
                          role="cell"
                          aria-label={accessibleSquareLabel(
                            t,
                            square,
                            pos?.board.get(parseSquare(square)!),
                          )}
                        />
                      ))}
                    </div>
                  ))}
                </div>

                <BoardSurround orientation={orientation} />
                <Chessground
                  ref={cgRef}
                  overlay={
                    showComments &&
                    annotations.length > 0 &&
                    currentNode.move &&
                    square !== undefined && (
                      <AnnotationHint
                        orientation={orientation}
                        square={square}
                        annotation={annotations[0]}
                      />
                    )
                  }
                  setBoardFen={setBoardFen}
                  orientation={orientation}
                  fen={boardFen}
                  animation={{ enabled: !editingMode }}
                  {...coordinatesOnBoard(showCoordinates)}
                  movable={{
                    free: editingMode,
                    color: movableColor,
                    // Nothing more is played on a move that is still waiting; premoves still are.
                    dests: shownMove ? NO_DESTS : boardDests,
                    showDests,
                    events: {
                      after(orig, dest, metadata) {
                        if (!editingMode) {
                          const from = parseSquare(orig)!;
                          const to = parseSquare(dest)!;

                          if (pos) {
                            if (
                              pos.board.get(from)?.role === "pawn" &&
                              ((dest[1] === "8" && turn === "white") ||
                                (dest[1] === "1" && turn === "black"))
                            ) {
                              if (autoPromote && !metadata.ctrlKey) {
                                makeMove({
                                  from,
                                  to,
                                  promotion: "queen",
                                });
                              } else {
                                setPendingMove({
                                  from,
                                  to,
                                });
                              }
                            } else {
                              makeMove({
                                from,
                                to,
                              });
                            }
                          }
                        }
                      },
                    },
                  }}
                  events={{
                    select: (key) => {
                      if (editingMode && selectedPiece) {
                        const square = parseSquare(key);
                        if (square !== undefined) {
                          const edited = withPlacedPiece(currentNode.fen, square, selectedPiece);
                          if (edited) setFen(edited);
                        }
                      }
                    },
                  }}
                  turnColor={turn}
                  check={moveHighlight && shownPos?.isCheck()}
                  lastMove={
                    moveHighlight && !editingMode ? (shownMove?.lastMove ?? lastMove) : undefined
                  }
                  premovable={{
                    enabled: premovesEnabled,
                  }}
                  draggable={{
                    enabled: true,
                    deleteOnDropOff: editingMode,
                  }}
                  drawable={{
                    enabled: !reading,
                    visible: true,
                    defaultSnapToValidMove: snapArrows,
                    ...nodeDrawables,
                    autoShapes: shapes,
                    brushes: continuationBrushes,
                  }}
                />
              </Box>
            </BoardFrame>
          </Group>
          {!repertoire && (
            <>
              <Box h={BAR_GUTTER} />
              <BoardBar
                {...playerBar(bottomColor)}
                height={BAR_HEIGHT}
                placement="below"
                material={
                  <ShowMaterial fen={boardFen} color={bottomColor} mode={materialDisplay} />
                }
                clock={
                  hasClock && (
                    <Clock
                      color={bottomColor}
                      turn={turn}
                      whiteTime={whiteTime}
                      blackTime={blackTime}
                      onDoubleClick={clockDoubleClick(bottomColor)}
                    />
                  )
                }
              >
                {errorText}
                {moveInputField}
              </BoardBar>
            </>
          )}
        </Box>
      </Box>
      {!repertoire && (
        <FidePlayerDialogs
          openColor={fideColor}
          setOpenColor={setFideColor}
          names={{ white: headers.white, black: headers.black }}
        />
      )}
    </>
  );
}

export default memo(Board);
