import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import Comment, { MoveComments } from "@/components/common/Comment";
import { GameEndRow, ResultFallback } from "@/components/boards/GameResult";
import { NotationDiagramBoard } from "@/components/boards/NotationDiagramBoard";
import {
  buildNotationRows,
  type NotationMove,
  type NotationRow,
} from "@/components/common/notationRows";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatNagGlyphs, nagGlyphs } from "@/utils/annotation";
import { turnFromFen } from "@/utils/chessops";
import { inlineMoveNumber } from "@/utils/format";
import { titleValue } from "@/utils/lineTitle";
import { formatScore } from "@/utils/score";
import { getEffectiveTermination, type GameHeaders, type TreeNode } from "@/utils/treeReducer";
import styles from "./PrintDocument.module.css";

/** What a print shows, taken when the user pressed Print; later edits never change it. */
export type PrintSnapshot = {
  root: TreeNode;
  headers: GameHeaders;
  orientation: "white" | "black";
  moveHighlight: boolean;
  includeEvaluations: boolean;
};

/** Every variation, comment and diagram mark prints, whatever the notation currently shows. */
const PRINT_ROW_OPTIONS = {
  showVariations: true,
  showComments: true,
  showDiagrams: true,
  tableView: false,
} as const;

function playerTitle(name: string, rating: number | null | undefined, fallback: string): string {
  const shown = titleValue(name) ?? fallback;
  return rating ? `${shown} (${rating})` : shown;
}

function PrintHeader({ headers }: { headers: GameHeaders }) {
  const { t } = useTranslation();
  const round = titleValue(headers.round ?? undefined);
  const details = [
    titleValue(headers.event),
    titleValue(headers.site),
    round ? `${t("GameInfo.Round")} ${round}` : undefined,
    titleValue(headers.date ?? undefined),
  ].filter((value): value is string => value !== undefined);
  // "*" is PGN for "no result": an opening file or an unfinished game prints no stray character.
  const result = headers.result === "*" ? undefined : titleValue(headers.result);
  const outcome = [result, titleValue(headers.eco ?? undefined)].filter(
    (value): value is string => value !== undefined,
  );
  return (
    <header className={styles.header} data-print-header>
      <h1 className={styles.title}>
        {playerTitle(headers.white, headers.white_elo, t("Common.WHITE"))}
        {" – "}
        {playerTitle(headers.black, headers.black_elo, t("Common.BLACK"))}
      </h1>
      {details.length > 0 && <p className={styles.details}>{details.join(" · ")}</p>}
      {outcome.length > 0 && <p className={styles.details}>{outcome.join(" · ")}</p>}
    </header>
  );
}

function PrintMove({
  move,
  includeEvaluations,
  formatSan,
}: {
  move: NotationMove;
  includeEvaluations: boolean;
  formatSan: (san: string) => string;
}) {
  const { node } = move;
  if (!node.san) return null;
  const number = inlineMoveNumber(node.halfMoves, move.first);
  const glyphs = formatNagGlyphs(nagGlyphs(node.nags));
  const score = includeEvaluations && node.score ? formatScore(node.score.value, 1) : undefined;
  return (
    <>
      {move.startingComment && (
        // A comment before a move annotates the position the move is played from.
        <Comment comment={move.startingComment} />
      )}
      <span className={styles.move} data-print-move>
        {number && <span className={styles.moveNumber}>{number}</span>}
        <span className={styles.san}>
          {formatSan(node.san)}
          {glyphs}
        </span>
        {score !== undefined && (
          <span className={styles.score} data-print-score>
            {score}
          </span>
        )}
      </span>
      {/* A diagram row below the move shows the comment under its board. */}
      {!move.diagram && (
        <MoveComments
          comment={node.comment}
          coachComment={node.coachComment}
          annotatedNode={node}
        />
      )}
    </>
  );
}

/** The side to move under a printed diagram, read from its FEN; nothing when the FEN is unreadable. */
function SideToMove({ fen }: { fen: string }) {
  const { t } = useTranslation();
  const turn = turnFromFen(fen);
  if (turn === undefined) return null;
  return (
    <span className={styles.sideToMove} data-print-side-to-move>
      {t(turn === "white" ? "Fen.WhiteToMove" : "Fen.BlackToMove")}
    </span>
  );
}

function depthStyle(depth: number): React.CSSProperties {
  return { "--print-depth": depth } as React.CSSProperties;
}

function PrintRow({
  row,
  snapshot,
  formatSan,
}: {
  row: NotationRow;
  snapshot: PrintSnapshot;
  formatSan: (san: string) => string;
}): ReactNode {
  switch (row.type) {
    case "moves":
      return (
        <div
          className={row.depth > 0 ? `${styles.moves} ${styles.variation}` : styles.moves}
          style={depthStyle(row.depth)}
        >
          {row.moves.map((move) => (
            <PrintMove
              key={move.node.fen}
              move={move}
              includeEvaluations={snapshot.includeEvaluations}
              formatSan={formatSan}
            />
          ))}
        </div>
      );
    case "comment":
      return (
        <div className={styles.block} style={depthStyle(row.depth)}>
          <MoveComments
            comment={row.comment}
            coachComment={row.coachComment}
            annotatedNode={row.annotatedNode}
          />
        </div>
      );
    case "diagram":
      return (
        <figure className={styles.diagram} style={depthStyle(row.depth)} data-print-diagram>
          <div className={styles.board}>
            <NotationDiagramBoard
              node={row.node}
              orientation={snapshot.orientation}
              moveHighlight={snapshot.moveHighlight}
            />
          </div>
          <figcaption className={styles.caption}>
            <SideToMove fen={row.node.fen} />
            <MoveComments
              comment={row.comment}
              coachComment={row.coachComment}
              annotatedNode={row.node}
            />
          </figcaption>
        </figure>
      );
    case "gameEnd":
      return (
        <GameEndRow
          result={snapshot.headers.result}
          termination={getEffectiveTermination(snapshot)}
          hasAnalysis={row.hasAnalysis}
        />
      );
    default:
      // Table, fold, focus and collapsed-variation rows never occur with the print options.
      return null;
  }
}

/** The printed game: header, every line with its comments, marked diagrams and the result. */
export function PrintDocument({ snapshot }: { snapshot: PrintSnapshot }) {
  const formatSan = useFormatSan();
  const { rows } = buildNotationRows(snapshot.root, PRINT_ROW_OPTIONS);
  const hasGameEnd = rows.some((row) => row.type === "gameEnd");
  return (
    <article className={styles.document}>
      <PrintHeader headers={snapshot.headers} />
      {rows.map((row, index) => (
        <PrintRow key={index} row={row} snapshot={snapshot} formatSan={formatSan} />
      ))}
      {!hasGameEnd && <ResultFallback result={snapshot.headers.result} />}
    </article>
  );
}

/**
 * The body-level host the print stylesheet shows on paper and keeps out of view on screen. It is
 * laid out (never `display: none`) so the diagram boards measure their size.
 */
export function PrintDocumentHost({ snapshot }: { snapshot: PrintSnapshot }) {
  return createPortal(
    <div className={styles.host} data-print-document aria-hidden="true" inert>
      <PrintDocument snapshot={snapshot} />
    </div>,
    document.body,
  );
}
