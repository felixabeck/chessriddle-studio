import { Box, Table, Text, UnstyledButton } from "@mantine/core";
import { Plus, ChevronDown, ChevronRight } from "lucide-react";
import { useAtomValue } from "jotai";
import { useContext } from "react";
import { NotationDiagramBoard } from "@/components/boards/NotationDiagramBoard";
import { GameEndRow } from "@/components/boards/GameResult";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { MoveComments } from "@/components/common/Comment";
import IconAction from "@/components/common/IconAction";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { moveHighlightAtom, showEvaluationsAtom } from "@/state/atoms";
import { nagGlyphs } from "@/utils/annotation";
import type { Score } from "@/bindings";
import { displayedScore } from "@/utils/displayedScore";
import { formatScore } from "@/utils/score";
import type { TreeNode } from "@/utils/treeReducer";
import CompleteMoveCell from "./CompleteMoveCell";
import {
  pathForNotationNode,
  type BlockPlacement,
  type NotationMove,
  type NotationNodeIndex,
  type NotationRow,
  type SideLineHead,
} from "./notationRows";
import styles from "./GameNotation.module.css";
import MoveCell from "./MoveCell";
import { inlineMoveNumber } from "@/utils/format";

export function NotationVirtualRow({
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
