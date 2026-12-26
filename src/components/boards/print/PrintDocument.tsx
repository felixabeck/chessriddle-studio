import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import Comment, { MoveComments } from "@/components/common/Comment";
import { GameEndRow, ResultFallback } from "@/components/boards/GameResult";
import {
  buildNotationRows,
  type NotationMove,
  type NotationRow,
} from "@/components/common/notationRows";
import { useFormatSan } from "@/hooks/useFormatSan";
import { formatNagGlyphs, nagGlyphs } from "@/utils/annotation";
import { turnFromFen } from "@/utils/chessops";
import { inlineMoveNumber } from "@/utils/format";
import { shownNags } from "@/utils/gameReview";
import { titleValue } from "@/utils/lineTitle";
import { formatScore } from "@/utils/score";
import { getEffectiveTermination, type GameHeaders, type TreeNode } from "@/utils/treeReducer";
import type { PrintLayout } from "@/state/printLayout";
import { PrintDiagramBoard } from "./PrintDiagramBoard";
import styles from "./PrintDocument.module.css";
import {
  COLUMN_GAP_MM,
  PAGE_HEIGHT_MM,
  PAGE_MARGIN_MM,
  PAGE_WIDTH_MM,
  PX_PER_MM,
  paginate,
  type FlowMetrics,
  type PrintPage,
} from "./printPages";

/** What a print shows, taken when the user pressed Print; later edits never change it. */
export type PrintSnapshot = {
  root: TreeNode;
  headers: GameHeaders;
  orientation: "white" | "black";
  moveHighlight: boolean;
  includeEvaluations: boolean;
  /** The notation's "Show engine marks": off, only the player's own marks print. */
  showEngineMarks: boolean;
  /** The notation's "Show engine lines": off, only the player's own variations print. */
  showEngineLines: boolean;
  layout: PrintLayout;
};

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
  showEngineMarks,
  formatSan,
}: {
  move: NotationMove;
  includeEvaluations: boolean;
  showEngineMarks: boolean;
  formatSan: (san: string) => string;
}) {
  const { node } = move;
  if (!node.san) return null;
  const number = inlineMoveNumber(node.halfMoves, move.first);
  const glyphs = formatNagGlyphs(nagGlyphs(shownNags(node, showEngineMarks)));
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
              showEngineMarks={snapshot.showEngineMarks}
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
        <figure
          className={styles.diagram}
          style={depthStyle(row.depth)}
          data-print-diagram
          data-print-atomic
        >
          <div className={styles.board}>
            <PrintDiagramBoard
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
        <div data-print-atomic>
          <GameEndRow
            result={snapshot.headers.result}
            termination={getEffectiveTermination(snapshot)}
            hasAnalysis={row.hasAnalysis}
          />
        </div>
      );
    default:
      // Table, fold, focus and collapsed-variation rows never occur with the print options.
      return null;
  }
}

/** Text size and diagram edge per size option. */
const TEXT_SIZE = { small: "9pt", medium: "10pt", large: "11.5pt" } as const;
const BOARD_SIZE = { small: "38mm", medium: "48mm", large: "62mm" } as const;
/** The footer line under every page when page numbers print. */
const FOOTER_HEIGHT_MM = 8;
/** The space between the game header and the columns on the first page. */
const HEADER_GAP_MM = 4;

function columnWidthMm(columns: number): number {
  return (PAGE_WIDTH_MM - (columns - 1) * COLUMN_GAP_MM) / columns;
}

/** The page geometry and sizes the stylesheet lays out, from the same numbers pagination uses. */
function layoutStyle(layout: PrintLayout): React.CSSProperties {
  return {
    "--print-font-size": TEXT_SIZE[layout.textSize],
    "--print-board": BOARD_SIZE[layout.boardSize],
    "--print-column-width": `${columnWidthMm(layout.columns)}mm`,
    "--print-page-width": `${PAGE_WIDTH_MM}mm`,
    "--print-page-height": `${PAGE_HEIGHT_MM}mm`,
    "--print-page-margin": `${PAGE_MARGIN_MM}mm`,
    "--print-column-gap": `${COLUMN_GAP_MM}mm`,
    "--print-header-gap": `${HEADER_GAP_MM}mm`,
    "--print-footer-height": `${FOOTER_HEIGHT_MM}mm`,
  } as React.CSSProperties;
}

/** Every line of the game with its comments, the marked diagrams and the result: one column. */
function PrintFlow({ snapshot }: { snapshot: PrintSnapshot }) {
  const formatSan = useFormatSan();
  // Every comment prints, whatever the notation currently shows; variations and diagrams follow
  // the layout, a report's lines also the notation's switch.
  const { rows } = buildNotationRows(snapshot.root, {
    showVariations: snapshot.layout.variations,
    showEngineLines: snapshot.showEngineLines,
    showComments: true,
    showDiagrams: snapshot.layout.diagrams,
    tableView: false,
  });
  const hasGameEnd = rows.some((row) => row.type === "gameEnd");
  return (
    <div className={styles.flow} data-print-flow>
      {rows.map((row, index) => (
        <PrintRow key={index} row={row} snapshot={snapshot} formatSan={formatSan} />
      ))}
      {!hasGameEnd && (
        <div data-print-atomic>
          <ResultFallback result={snapshot.headers.result} />
        </div>
      )}
    </div>
  );
}

/**
 * Measures the laid-out flow: its height and every line box and atomic block, in unscaled CSS
 * pixels from its top (a running dialog transition scales the rectangles, `offsetHeight` not).
 */
export function measureFlow(flow: HTMLElement): FlowMetrics {
  const box = flow.getBoundingClientRect();
  const height = flow.offsetHeight;
  const scale = height > 0 && box.height > 0 ? box.height / height : 1;
  const spans: FlowMetrics["spans"] = [];
  const add = (rect: DOMRect) => {
    if (rect.height <= 0) return;
    spans.push({ top: (rect.top - box.top) / scale, bottom: (rect.bottom - box.top) / scale });
  };
  const walker = document.createTreeWalker(flow, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest("[data-print-atomic]")) continue;
    range.selectNodeContents(node);
    for (const rect of range.getClientRects()) add(rect);
  }
  for (const atomic of flow.querySelectorAll("[data-print-atomic]")) {
    add(atomic.getBoundingClientRect());
  }
  return { height, spans };
}

type Pagination = { snapshot: PrintSnapshot; pages: PrintPage[] };

function fontsSettled(): boolean {
  const fonts = document.fonts as FontFaceSet | undefined;
  return !fonts || fonts.status === "loaded";
}

function playerLine(headers: GameHeaders, t: (key: string) => string): string {
  return `${titleValue(headers.white) ?? t("Common.WHITE")} – ${titleValue(headers.black) ?? t("Common.BLACK")}`;
}

/**
 * The printed game cut into fixed-size pages of one or two columns, with the game header on the
 * first page and, when page numbers print, a footer with "n / N" on every page and the players
 * from page 2.
 * The flow is laid out once out of view, measured, and each column shows its slice of a copy.
 * `sheets` draws each page on a sheet of paper with its margin, for the preview.
 */
export function PagedPrintDocument({
  snapshot,
  sheets = false,
  onPaginated,
}: {
  snapshot: PrintSnapshot;
  sheets?: boolean;
  /** Called once the pages for this snapshot are laid out, with their count. */
  onPaginated?: (pageCount: number) => void;
}) {
  const { t } = useTranslation();
  const { layout } = snapshot;
  const flowRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const [pagination, setPagination] = useState<Pagination | null>(null);
  // Bumped when the fonts have settled; a font load that fails still settles them.
  const [fontsSettledCount, setFontsSettledCount] = useState(0);
  const onPaginatedRef = useRef(onPaginated);
  onPaginatedRef.current = onPaginated;

  // Line boxes change when a web font arrives: measure again once every font has loaded.
  useEffect(() => {
    if (fontsSettled()) return;
    let cancelled = false;
    const settle = () => {
      if (!cancelled) setFontsSettledCount((count) => count + 1);
    };
    document.fonts.ready.then(settle, settle);
    return () => {
      cancelled = true;
    };
  }, [snapshot]);

  useLayoutEffect(() => {
    const flow = flowRef.current;
    const header = headerRef.current;
    if (!flow || !header) return;
    const columnHeight = (PAGE_HEIGHT_MM - (layout.pageNumbers ? FOOTER_HEIGHT_MM : 0)) * PX_PER_MM;
    const firstColumnHeight = columnHeight - header.offsetHeight - HEADER_GAP_MM * PX_PER_MM;
    setPagination({
      snapshot,
      pages: paginate(measureFlow(flow), {
        columns: layout.columns,
        columnHeight,
        firstColumnHeight,
      }),
    });
  }, [snapshot, layout, fontsSettledCount]);

  // Only pages measured for this snapshot show; a stale pagination waits for its replacement.
  const pages = pagination?.snapshot === snapshot ? pagination.pages : null;
  // Pages measured before the fonts arrived are provisional: the measurement after them reports.
  useEffect(() => {
    if (pages && (fontsSettledCount > 0 || fontsSettled())) onPaginatedRef.current?.(pages.length);
  }, [pages, fontsSettledCount]);

  const players = playerLine(snapshot.headers, t);
  return (
    <div className={styles.document} style={layoutStyle(layout)}>
      <div className={styles.measure} aria-hidden="true">
        <div className={styles.measureColumn} ref={flowRef} data-print-measure>
          <PrintFlow snapshot={snapshot} />
        </div>
        <div className={styles.measurePage} ref={headerRef}>
          <PrintHeader headers={snapshot.headers} />
        </div>
      </div>
      {pages?.map((page, pageIndex) => (
        <div
          key={pageIndex}
          className={sheets ? `${styles.pageSlot} ${styles.sheet}` : styles.pageSlot}
        >
          <section className={styles.page} data-print-page={pageIndex + 1}>
            {pageIndex === 0 && (
              <div className={styles.pageHeader}>
                <PrintHeader headers={snapshot.headers} />
              </div>
            )}
            <div className={styles.columns}>
              {page.columns.map((slice, columnIndex) => (
                <div
                  key={columnIndex}
                  className={styles.column}
                  style={{ height: slice.end - slice.start }}
                  data-print-column
                >
                  <div style={{ marginTop: -slice.start }}>
                    <PrintFlow snapshot={snapshot} />
                  </div>
                </div>
              ))}
            </div>
            {layout.pageNumbers && (
              <footer className={styles.footer} data-print-footer>
                <span>{pageIndex > 0 ? players : ""}</span>
                <span>
                  {pageIndex + 1} / {pages.length}
                </span>
              </footer>
            )}
          </section>
        </div>
      ))}
    </div>
  );
}

/**
 * The body-level host the print stylesheet shows on paper and keeps out of view on screen. It is
 * laid out (never `display: none`) so the flow can be measured and cut into pages.
 */
export function PrintDocumentHost({
  snapshot,
  onPaginated,
}: {
  snapshot: PrintSnapshot;
  onPaginated?: (pageCount: number) => void;
}) {
  return createPortal(
    <div className={styles.host} data-print-document aria-hidden="true" inert>
      <PagedPrintDocument snapshot={snapshot} onPaginated={onPaginated} />
    </div>,
    document.body,
  );
}
