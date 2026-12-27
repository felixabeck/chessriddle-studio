import type { Color } from "chessops";
import { useOwnerTab, useTabAtom } from "@/state/tabScope";
import { Box, Menu, Text } from "@mantine/core";
import {
  CirclePause,
  CirclePlay,
  Merge,
  MessageSquareText,
  Pencil,
  ArrowUpRight,
  Copy,
  FileText,
  Flag,
  Grid2x2,
  Crosshair,
  Dumbbell,
  Eraser,
  Tag,
  TagPlus,
  Target,
  Trash2,
} from "lucide-react";
import equal from "fast-deep-equal";
import { useAtomValue, useSetAtom } from "jotai";
import { useStore } from "zustand";
import { createContext, memo, useContext, useMemo, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";
import { useFollowTransposition } from "@/components/boards/gameSwitchContext";
import { usePlayFromHere } from "@/components/boards/usePlayFromHere";
import Comment, { MoveComments } from "@/components/common/Comment";
import IconAction from "@/components/common/IconAction";
import { AiChatIcon, EngineIcon } from "@/components/common/iconCatalog";
import { formatClock } from "@/components/boards/Clock";
import {
  canAddTakeawayForMove,
  gameNoteRequestFamily,
  showClockTimesAtom,
  showEngineMarksAtom,
} from "@/state/atoms";
import { getTranspositionChoices, type TranspositionChoices } from "@/state/transpositionChoices";
import {
  getTranspositionTarget,
  transpositionInputs,
  type TranspositionTarget,
} from "@/state/transpositionTarget";

import { type Annotation, nagGlyphs } from "@/utils/annotation";
import { moverOf, readClock, type SideTiming } from "@/utils/clock";
import { shownNags } from "@/utils/gameReview";
import { inlineMoveNumber } from "@/utils/format";
import { type SolutionMarks, solutionMarkKey } from "@/utils/solutionMarks";
import { isRepertoireTab, isTreeTab } from "@/utils/tabs";
import {
  getBoardState,
  getEffectiveGameEnd,
  getNodeAtPath,
  isPausedLine,
  type TreeNode,
} from "@/utils/treeReducer";
import { variationStartPath } from "@/state/store/tree";
import type { NotationNodeIndex } from "./notationRows";
import { pathForNotationNode } from "./notationRows";
import { useFileOccurrences } from "@/hooks/openVariationHooks";
import MoveCell, { releasePointerFocus } from "./MoveCell";
import { TreeStateContext } from "./TreeStateContext";
import { MoveDeletionContext } from "./MoveDeletionContext";
import { TranspositionMenu } from "./TranspositionMenu";
import { RepertoireNotationContext } from "@/components/boards/useNotationFocus";
import classes from "./GameNotation.module.css";

export type NotationMoveActions =
  | false
  | {
      promote: (path: number[]) => void;
      delete: (path: number[]) => void;
      /** A bin button beside the last move of the current line deletes that move. */
      lineEndBin?: boolean;
    };
export const NotationMoveActionsContext = createContext<NotationMoveActions | undefined>(undefined);
/** The move that carries the bin button (`NotationMoveActions.lineEndBin`), or none. */
export const NotationBinMoveContext = createContext<TreeNode | null>(null);
/** A notation with a fixed view (GameNotation's `fixedView`): its glyphs show even with comments off. */
export const NotationFixedViewContext = createContext(false);
/** What each side's recorded clocks mean (`sideTiming`); without it they are the time left. */
export const NotationClockTimingContext = createContext<Record<Color, SideTiming> | undefined>(
  undefined,
);
/** Solution marks of a finished puzzle's notation; absent everywhere else. */
export const NotationSolutionMarksContext = createContext<SolutionMarks | undefined>(undefined);

type CompleteMoveCellProps = {
  halfMoves: number;
  comment: string;
  /** The Coach's comment, shown after the player's; absent where a diagram row carries it. */
  coachComment?: string;
  startingComment?: string;
  annotations: Annotation[];
  showComments: boolean;
  move?: string | null;
  fen: string;
  first?: boolean;
  node: TreeNode;
  nodeIndex: NotationNodeIndex;
  tableLayout?: boolean;
  scoreText?: string;
  analysis?: boolean;
  /** Frame the move as an open variation: a side line one move long, in a notation that marks them. */
  openVariation?: boolean;
  /** The first move of a side line: it stands out, so the lines at a branch can be told apart. */
  lineStart?: boolean;
  /** Flagged as unsure during an active scoresheet photo review. */
  unsure?: boolean;
  /** The position name shown beside the move. */
  positionName?: string;
  /** The prose of the move's comments when the notation hides them: shown as a marker. */
  hiddenComment?: string;
  isStart?: boolean;
  isCurrentVariation?: boolean;
  root: TreeNode;
};

// The move menu holds up to sixteen items; in a short window it would run past the edge, so it
// keeps to the space beside the move and scrolls instead.
const MOVE_MENU_PROPS = {
  width: 200,
  middlewares: { flip: true, shift: true, size: { padding: 8 } },
  styles: { dropdown: { overflowY: "auto" as const } },
};

function CompleteMoveCell({
  halfMoves,
  comment,
  coachComment,
  startingComment,
  annotations: allAnnotations,
  showComments,
  move,
  fen,
  first,
  node,
  nodeIndex,
  tableLayout,
  scoreText,
  analysis,
  openVariation,
  lineStart,
  unsure,
  positionName,
  hiddenComment,
  isStart: providedIsStart,
  isCurrentVariation: providedIsCurrentVariation,
  root,
}: CompleteMoveCellProps) {
  const store = useContext(TreeStateContext)!;
  const moveActions = useContext(NotationMoveActionsContext);
  const binMove = useContext(NotationBinMoveContext);
  const fixedView = useContext(NotationFixedViewContext);
  const clockTiming = useContext(NotationClockTimingContext);
  const solutionMarks = useContext(NotationSolutionMarksContext);
  const followTransposition = useFollowTransposition();
  const fileOccurrences = useFileOccurrences();
  const state = store.getState();
  const path = useMemo(() => pathForNotationNode(nodeIndex, node) ?? [], [node, nodeIndex]);
  const isCurrentVariation = providedIsCurrentVariation ?? node === state.currentNode();
  const solutionMark = solutionMarks?.get(solutionMarkKey(path));
  const isStart = providedIsStart ?? equal(path, state.headers.start || []);
  const boardState = useMemo(() => getBoardState(fen), [fen]);
  const transposition = useMemo(() => {
    if (path.length === 0) return undefined;
    const {
      move,
      openOccurrences,
      fileOccurrences: otherChapters,
    } = transpositionInputs(root, path, fen, fileOccurrences);
    const target = getTranspositionTarget(move, openOccurrences, otherChapters);
    return (
      target && {
        target,
        choices: getTranspositionChoices(move, openOccurrences, otherChapters),
      }
    );
  }, [fen, fileOccurrences, path, root]);
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  // Shown where the menu can lift it: in the notation of a stored repertoire (`trainFrom`).
  const repertoireView = useContext(RepertoireNotationContext);
  const paused = useMemo(
    () => repertoireView?.trainFrom !== undefined && isPausedLine(root, path),
    [path, repertoireView, root],
  );
  const showClockTimes = useAtomValue(showClockTimesAtom);
  const showEngineMarks = useAtomValue(showEngineMarksAtom);
  const annotations = showEngineMarks ? allAnnotations : nagGlyphs(shownNags(node, false));
  const reportLineHint = node.shownLine
    ? t("Notation.ReportLineShownHint")
    : t("Notation.ReportLineHint");

  const moveNumber = tableLayout ? undefined : inlineMoveNumber(halfMoves, first);
  const hasNumber = moveNumber !== undefined;

  const onContextMenu = (event: MouseEvent) => {
    event.preventDefault();
    if (moveActions === false) return;
    if (store.getState().root !== root) return;
    setOpen(true);
  };

  const rightAccessory =
    tableLayout && scoreText ? (
      <Text component="span" size="xs" c="dimmed">
        {scoreText}
      </Text>
    ) : undefined;

  const clockTime = move && showClockTimes ? recordedClockText(node, clockTiming) : undefined;
  // Outside the move button: neither its accessible name nor its click target.
  const clockElement =
    clockTime !== undefined ? (
      <span
        className={classes.clockTime}
        data-tooltip={t("Notation.ClockTime")}
        aria-label={`${t("Notation.ClockTime")}: ${clockTime}`}
        data-notation-clock
      >
        {clockTime}
      </span>
    ) : null;
  const moveCell = move ? (
    <MoveCell
      move={move}
      annotations={annotations}
      forceAnnotations={fixedView}
      isStart={isStart}
      isCurrentVariation={isCurrentVariation}
      onClick={() => {
        if (store.getState().root === root) store.getState().goToMoveWithSound(path);
      }}
      onContextMenu={onContextMenu}
      fullWidth={tableLayout}
      rightAccessory={rightAccessory}
      analysis={analysis}
      openVariation={openVariation}
      unsure={unsure}
      solutionMark={solutionMark}
      paused={paused}
    />
  ) : null;
  // Outside the move button, like the clock: not part of the move's accessible name.
  const positionNameElement = positionName ? (
    <span className={classes.positionName} data-notation-position-name>
      {positionName}
    </span>
  ) : null;

  return (
    <>
      {showComments && !tableLayout && startingComment && (
        // A comment before a move annotates the position the move is played from.
        <Comment
          comment={startingComment}
          annotatedNode={nodeIndex.links.get(node)?.parent ?? undefined}
        />
      )}
      <Box
        component="span"
        className={
          [tableLayout ? classes.tableMove : classes.inlineMove, lineStart && classes.lineStartMove]
            .filter(Boolean)
            .join(" ") || undefined
        }
        data-notation-current={isCurrentVariation ? "true" : undefined}
        style={{ fontSize: "80%" }}
      >
        {node.coachLine && (
          // A variation the Coach wrote: a small Coach icon before its first move.
          <span
            className={classes.coachLine}
            data-notation-coach-line
            role="img"
            data-tooltip={t("Notation.CoachLineHint")}
            aria-label={t("Notation.CoachLineHint")}
          >
            <AiChatIcon aria-hidden />
          </span>
        )}
        {lineStart && node.reportLine && (
          // A better line of the game report: a small engine icon before its first move.
          <span
            className={classes.reportLine}
            data-notation-report-line={node.shownLine ? "shown" : "saved"}
            role="img"
            data-tooltip={reportLineHint}
            aria-label={reportLineHint}
          >
            <EngineIcon aria-hidden />
          </span>
        )}
        {paused && node.trainingPaused && (
          // Training is paused from this move on: a small pause sign before it.
          <span
            className={classes.trainingPaused}
            data-notation-training-paused
            role="img"
            data-tooltip={t("Notation.TrainingPausedHint")}
            aria-label={t("Notation.TrainingPausedHint")}
          >
            <CirclePause aria-hidden />
          </span>
        )}
        {hasNumber && <span className={classes.moveNumber}>{moveNumber}</span>}
        {open && move && moveActions && store.getState().root === root ? (
          <Menu opened onClose={() => setOpen(false)} {...MOVE_MENU_PROPS}>
            <Menu.Target>{moveCell}</Menu.Target>
            <Menu.Dropdown>
              <MoveActionItems
                actions={{
                  promote: () => moveActions.promote(path),
                  delete: () => moveActions.delete(path),
                }}
                onAction={(action) => {
                  if (store.getState().root === root) action();
                  setOpen(false);
                }}
              />
            </Menu.Dropdown>
          </Menu>
        ) : open && move && moveActions === undefined && store.getState().root === root ? (
          <OpenMoveMenu
            store={store}
            root={root}
            path={path}
            hasDiagram={node.diagram === true}
            move={move}
            annotations={annotations}
            isStart={isStart}
            isCurrentVariation={isCurrentVariation}
            fullWidth={tableLayout}
            rightAccessory={rightAccessory}
            analysis={analysis}
            openVariation={openVariation}
            unsure={unsure}
            paused={paused}
            onClose={() => setOpen(false)}
          />
        ) : (
          moveCell
        )}
        {move && moveActions && node === binMove && (
          <IconAction
            label={t("Menu.DeleteMove")}
            className={classes.binAction}
            size="sm"
            variant="subtle"
            color="gray"
            data-notation-bin
            onClick={() => {
              if (store.getState().root === root) moveActions.delete(path);
            }}
          >
            <Trash2 size="0.8rem" />
          </IconAction>
        )}
        {clockElement}
        {positionNameElement}
        {hiddenComment !== undefined && (
          <HiddenCommentAction
            comment={hiddenComment}
            onClick={() => {
              if (store.getState().root === root) store.getState().goToMove(path);
            }}
          />
        )}
        {transposition && (
          <TranspositionAction
            target={transposition.target}
            choices={transposition.choices}
            onOpenPath={(openPath) => {
              if (store.getState().root === root) store.getState().goToMove(openPath);
            }}
            onGame={(game) => {
              if (store.getState().root !== root) return;
              void followTransposition?.(game.chapter, { path: game.path, boardState });
            }}
          />
        )}
      </Box>
      {showComments && !tableLayout && (
        <MoveComments comment={comment} coachComment={coachComment} annotatedNode={node} />
      )}
    </>
  );
}

/** The clock after a move as the board shows it, or nothing for a missing or corrupt value. */
function recordedClockText(
  node: TreeNode,
  timing: Record<Color, SideTiming> | undefined,
): string | undefined {
  const { clock } = node;
  if (clock === undefined || !Number.isFinite(clock) || clock < 0) return undefined;
  return formatClock(timing ? readClock(clock, timing[moverOf(node)]).left : clock);
}

/** The marker of a transposed position: goes to its one other place, or lists them all. */
function TranspositionAction({
  target,
  choices,
  onOpenPath,
  onGame,
}: {
  target: TranspositionTarget;
  choices?: TranspositionChoices;
  onOpenPath: (path: number[]) => void;
  onGame: (game: { chapter: number; path: number[] }) => void;
}) {
  const { t } = useTranslation();
  const [currentTab] = useOwnerTab();
  if (choices) {
    const repertoire = isRepertoireTab(currentTab);
    return (
      <TranspositionMenu
        choices={choices}
        repertoire={repertoire}
        onOpenPath={onOpenPath}
        onGame={onGame}
      >
        <IconAction
          label={t("Notation.PositionGames", { context: repertoire ? "chapter" : undefined })}
          size="xs"
        >
          <Merge size="0.875rem" />
        </IconAction>
      </TranspositionMenu>
    );
  }
  const label =
    target.scope === "file"
      ? t("Notation.TranspositionInChapter", { chapter: target.chapterName })
      : t("Notation.Transposition", { defaultValue: "Transposition" });
  return (
    <IconAction
      label={label}
      size="xs"
      onClick={(event) => {
        releasePointerFocus(event);
        if (target.scope === "chapter") onOpenPath(target.path);
        else onGame(target);
      }}
    >
      <Merge size="0.875rem" />
    </IconAction>
  );
}

/**
 * The marker of a move whose comments the notation hides (Read shows only the current move's): its
 * tooltip carries their prose, and a click goes to the move, where they show.
 */
function HiddenCommentAction({ comment, onClick }: { comment: string; onClick: () => void }) {
  const { t } = useTranslation();
  return (
    <IconAction
      label={t("Notation.HiddenComment", { comment })}
      size="xs"
      variant="subtle"
      color="gray"
      data-notation-hidden-comment
      onClick={(event) => {
        releasePointerFocus(event);
        onClick();
      }}
    >
      <MessageSquareText size="0.75rem" />
    </IconAction>
  );
}

type MoveMenuActions = {
  showLinesFromHere?: () => void;
  /** A repertoire in Read: switches to Edit and shows the lines from this move. */
  editLinesFromHere?: () => void;
  trainFromHere?: () => void;
  pauseTraining?: () => void;
  resumeTraining?: () => void;
  namePosition?: () => void;
  renamePosition?: () => void;
  removeName?: () => void;
  playFromHere?: () => void;
  addTakeaway?: () => void;
  toggleDiagram?: () => void;
  markGameEnd?: () => void;
  markStart?: () => void;
  promoteToMainline?: () => void;
  promote: () => void;
  copy?: () => void;
  delete?: () => void;
  deleteVariation?: () => void;
  deleteMovesAfter?: () => void;
};

function MoveActionItems({
  actions,
  isGameEnd,
  hasDiagram,
  reading,
  onAction,
}: {
  actions: MoveMenuActions;
  isGameEnd?: boolean;
  hasDiagram?: boolean;
  /** A repertoire in Read: the items that edit the tree are disabled, with the reason. */
  reading?: boolean;
  onAction: (action: () => void) => void;
}) {
  const { t } = useTranslation();
  const readReason = reading ? t("Repertoire.Mode.SwitchToEdit") : undefined;
  return (
    <>
      {actions.showLinesFromHere && (
        <Menu.Item
          leftSection={<Crosshair size="0.875rem" />}
          onClick={() => onAction(actions.showLinesFromHere!)}
        >
          {t("Notation.Focus.ShowLinesFromHere")}
        </Menu.Item>
      )}
      {actions.editLinesFromHere && (
        <Menu.Item
          leftSection={<Pencil size="0.875rem" />}
          onClick={() => onAction(actions.editLinesFromHere!)}
        >
          {t("Repertoire.Mode.EditLinesFromHere")}
        </Menu.Item>
      )}
      {actions.trainFromHere && (
        <Menu.Item
          leftSection={<Dumbbell size="0.875rem" />}
          onClick={() => onAction(actions.trainFromHere!)}
        >
          {t("Notation.TrainFromHere")}
        </Menu.Item>
      )}
      {actions.pauseTraining && (
        <Menu.Item
          leftSection={<CirclePause size="0.875rem" />}
          onClick={() => onAction(actions.pauseTraining!)}
        >
          {t("Notation.PauseFromHere")}
        </Menu.Item>
      )}
      {actions.resumeTraining && (
        <Menu.Item
          leftSection={<CirclePlay size="0.875rem" />}
          onClick={() => onAction(actions.resumeTraining!)}
        >
          {t("Files.TrainingPause.Resume")}
        </Menu.Item>
      )}
      {actions.namePosition && (
        <Menu.Item
          leftSection={<TagPlus size="0.875rem" />}
          onClick={() => onAction(actions.namePosition!)}
        >
          {t("Notation.Name.NamePosition")}
        </Menu.Item>
      )}
      {actions.renamePosition && (
        <Menu.Item
          leftSection={<Tag size="0.875rem" />}
          onClick={() => onAction(actions.renamePosition!)}
        >
          {t("Notation.Name.Rename")}
        </Menu.Item>
      )}
      {actions.removeName && (
        <Menu.Item
          leftSection={<Eraser size="0.875rem" />}
          onClick={() => onAction(actions.removeName!)}
        >
          {t("Notation.Name.Remove")}
        </Menu.Item>
      )}
      {actions.playFromHere && (
        <Menu.Item
          leftSection={<Target size="0.875rem" />}
          onClick={() => onAction(actions.playFromHere!)}
        >
          {t("Board.Action.PlayFromHere")}
        </Menu.Item>
      )}
      {actions.addTakeaway && (
        <Menu.Item
          leftSection={<FileText size="0.875rem" />}
          onClick={() => onAction(actions.addTakeaway!)}
        >
          {t("Coach.Notebook.GameNote.AddTakeaway")}
        </Menu.Item>
      )}
      {actions.toggleDiagram && (
        <Menu.Item
          leftSection={<Grid2x2 size="0.875rem" />}
          disabled={reading}
          data-tooltip={readReason}
          aria-description={readReason}
          onClick={() => onAction(actions.toggleDiagram!)}
        >
          {hasDiagram ? t("Notation.RemoveDiagram") : t("Notation.AddDiagram")}
        </Menu.Item>
      )}
      {actions.markGameEnd && (
        <Menu.Item
          leftSection={<Flag size="0.875rem" />}
          disabled={reading}
          data-tooltip={readReason}
          aria-description={readReason}
          onClick={() => onAction(actions.markGameEnd!)}
        >
          {isGameEnd ? t("Notation.ClearGameEnd") : t("Notation.MarkGameEndHere")}
        </Menu.Item>
      )}
      {actions.markStart && (
        <Menu.Item
          leftSection={<Flag size="0.875rem" />}
          disabled={reading}
          data-tooltip={readReason}
          aria-description={readReason}
          onClick={() => onAction(actions.markStart!)}
        >
          {t("Menu.MarkAsStart")}
        </Menu.Item>
      )}
      {actions.promoteToMainline && (
        <Menu.Item
          leftSection={<ArrowUpRight size="0.875rem" />}
          disabled={reading}
          data-tooltip={readReason}
          aria-description={readReason}
          onClick={() => onAction(actions.promoteToMainline!)}
        >
          {t("Menu.PromoteToMainLine")}
        </Menu.Item>
      )}
      <Menu.Item
        leftSection={<ArrowUpRight size="0.875rem" />}
        disabled={reading}
        data-tooltip={readReason}
        aria-description={readReason}
        onClick={() => onAction(actions.promote)}
      >
        {t("Menu.PromoteVariation")}
      </Menu.Item>
      {readReason && <Menu.Label data-read-reason>{readReason}</Menu.Label>}
      {actions.copy && (
        <Menu.Item leftSection={<Copy size="0.875rem" />} onClick={() => onAction(actions.copy!)}>
          {t("Menu.CopyVariationPGN")}
        </Menu.Item>
      )}
      {actions.delete && (
        <Menu.Item
          color="danger"
          leftSection={<Trash2 size="0.875rem" />}
          onClick={() => onAction(actions.delete!)}
        >
          {t("Menu.DeleteMove")}
        </Menu.Item>
      )}
      {actions.deleteVariation && (
        <Menu.Item
          color="danger"
          leftSection={<Trash2 size="0.875rem" />}
          onClick={() => onAction(actions.deleteVariation!)}
        >
          {t("Menu.DeleteVariation")}
        </Menu.Item>
      )}
      {actions.deleteMovesAfter && (
        <Menu.Item
          color="danger"
          leftSection={<Trash2 size="0.875rem" />}
          onClick={() => onAction(actions.deleteMovesAfter!)}
        >
          {t("Menu.DeleteMovesAfter")}
        </Menu.Item>
      )}
    </>
  );
}

function OpenMoveMenu({
  store,
  root,
  path,
  hasDiagram,
  move,
  annotations,
  isStart,
  isCurrentVariation,
  fullWidth,
  rightAccessory,
  analysis,
  openVariation,
  unsure,
  paused,
  onClose,
}: {
  store: NonNullable<React.ContextType<typeof TreeStateContext>>;
  root: TreeNode;
  path: number[];
  hasDiagram: boolean;
  move: string;
  annotations: Annotation[];
  isStart: boolean;
  isCurrentVariation: boolean;
  fullWidth?: boolean;
  rightAccessory?: React.ReactNode;
  analysis?: boolean;
  openVariation?: boolean;
  unsure?: boolean;
  /** The move is on a line whose training is paused (`isPausedLine`). */
  paused: boolean;
  onClose: () => void;
}) {
  const [currentTab] = useOwnerTab();
  const repertoireView = useContext(RepertoireNotationContext);
  const menuNode = getNodeAtPath(root, path);
  const positionName = menuNode.positionName;
  const setGameNoteRequest = useSetAtom(useTabAtom(gameNoteRequestFamily));
  const deletion = useContext(MoveDeletionContext);
  const playFromHere = usePlayFromHere();
  const actions = store.getState();
  const reading = useStore(store, (s) => s.editMode === "read");
  const mainline = path.length > 0 && path.every((index) => index === 0);
  const isGameEnd = equal(getEffectiveGameEnd(root)?.position, path);

  return (
    <Menu opened onClose={onClose} {...MOVE_MENU_PROPS}>
      <Menu.Target>
        <MoveCell
          move={move}
          annotations={annotations}
          isStart={isStart}
          isCurrentVariation={isCurrentVariation}
          onClick={() => {
            if (store.getState().root === root) actions.goToMoveWithSound(path);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            onClose();
          }}
          fullWidth={fullWidth}
          rightAccessory={rightAccessory}
          analysis={analysis}
          openVariation={openVariation}
          unsure={unsure}
          paused={paused}
        />
      </Menu.Target>
      <Menu.Dropdown>
        <MoveActionItems
          actions={{
            showLinesFromHere:
              repertoireView && !reading ? () => repertoireView.focusAt(path) : undefined,
            editLinesFromHere:
              repertoireView && reading
                ? () => {
                    if (store.getState().setEditMode("edit")) repertoireView.focusAt(path);
                  }
                : undefined,
            trainFromHere:
              repertoireView?.trainFrom && !paused && menuNode.children.length > 0
                ? () => repertoireView.trainFrom!(path)
                : undefined,
            pauseTraining:
              repertoireView?.trainFrom && !paused
                ? () => actions.setTrainingPaused(path, true)
                : undefined,
            // On every move of a paused line, so the whole line comes back from wherever it is.
            resumeTraining:
              repertoireView?.trainFrom && paused
                ? () => actions.setTrainingPaused(path, false)
                : undefined,
            namePosition:
              repertoireView && positionName === undefined
                ? () => repertoireView.editName(path)
                : undefined,
            renamePosition:
              repertoireView && positionName !== undefined
                ? () => repertoireView.editName(path)
                : undefined,
            removeName:
              repertoireView && positionName !== undefined
                ? () => actions.setPositionName(path, "")
                : undefined,
            playFromHere:
              currentTab?.type === "analysis"
                ? () => playFromHere(root, store.getState().headers.orientation, path)
                : undefined,
            addTakeaway: canAddTakeawayForMove(currentTab?.type, path)
              ? () => {
                  const beforeNode = getNodeAtPath(root, path.slice(0, -1));
                  setGameNoteRequest({
                    id: crypto.randomUUID(),
                    takeaway: {
                      path: [...path],
                      moveSan: move,
                      beforeFen: beforeNode.fen,
                    },
                  });
                }
              : undefined,
            toggleDiagram: () => actions.toggleDiagram(path),
            // A game end belongs to one game; saving a tree tab writes none.
            markGameEnd:
              currentTab && !isTreeTab(currentTab) && mainline
                ? () => {
                    if (isGameEnd) actions.clearGameEnd();
                    else actions.setGameEnd(path);
                  }
                : undefined,
            // A tree tab has no Start mark of its own; each game keeps its own (f-20261212-08).
            markStart:
              isRepertoireTab(currentTab) && !isTreeTab(currentTab)
                ? () => actions.setStart(path)
                : undefined,
            promoteToMainline: () => actions.promoteToMainline(path),
            promote: () => actions.promoteVariation(path),
            copy: () => actions.copyVariationPgn(path),
            delete: !deletion
              ? () => actions.deleteMove(path)
              : deletion.canDelete(path)
                ? () => deletion.delete(path)
                : undefined,
            // A live game's tree mirrors the native game, which only takes back the last move.
            deleteVariation:
              !deletion && variationStartPath(path)
                ? () => actions.deleteVariation(path)
                : undefined,
            deleteMovesAfter:
              !deletion && getNodeAtPath(root, path).children.length > 0
                ? () => actions.deleteMovesAfter(path)
                : undefined,
          }}
          isGameEnd={isGameEnd}
          hasDiagram={hasDiagram}
          reading={reading}
          onAction={(action) => {
            if (store.getState().root !== root) return;
            action();
            onClose();
          }}
        />
      </Menu.Dropdown>
    </Menu>
  );
}

export default memo(CompleteMoveCell, (prev, next) => {
  return (
    prev.node === next.node &&
    prev.move === next.move &&
    prev.fen === next.fen &&
    prev.comment === next.comment &&
    prev.coachComment === next.coachComment &&
    prev.startingComment === next.startingComment &&
    equal(prev.annotations, next.annotations) &&
    prev.showComments === next.showComments &&
    prev.first === next.first &&
    prev.root === next.root &&
    prev.nodeIndex === next.nodeIndex &&
    prev.halfMoves === next.halfMoves &&
    prev.tableLayout === next.tableLayout &&
    prev.scoreText === next.scoreText &&
    prev.analysis === next.analysis &&
    prev.openVariation === next.openVariation &&
    prev.lineStart === next.lineStart &&
    prev.unsure === next.unsure &&
    prev.positionName === next.positionName &&
    prev.hiddenComment === next.hiddenComment &&
    prev.isStart === next.isStart &&
    prev.isCurrentVariation === next.isCurrentVariation
  );
});
