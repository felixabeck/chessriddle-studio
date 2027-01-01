import { latestGameYear } from "@/utils/gameYears";
import { Group, Text, Tooltip } from "@mantine/core";
import cx from "clsx";
import { ChevronUp, ChevronsUpDown } from "lucide-react";
import { DataTable, type DataTableColumn } from "mantine-datatable";
import { memo, useContext } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { gameRowActivation } from "@/components/common/gameOpen";
import { ResultBar } from "@/components/common/ResultBar";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { tableScrollAreaProps } from "@/components/databases/databaseColumns";
import { useFormatSan } from "@/hooks/useFormatSan";
import type { ExplorerColumnId } from "@/state/atoms";
import type { Opening } from "@/utils/db";
import { formatDecimal, formatNumber, formatSignedTenths } from "@/utils/format";
import { moveTrend, sectionYearTotals } from "@/components/databases/openingRecency";
import BookMoveMarks, { hasBookMarks } from "./BookMoveMarks";
import MoveTrend from "./MoveTrend";
import {
  combineOpenings,
  effectiveOpeningsSort,
  MIN_PAR_GAMES,
  type OpeningRow,
  type OpeningsSort,
  openingGames,
  openingPar,
  type ParBand,
  openingScore,
  openingTotals,
} from "./openingRows";
import classes from "./OpeningsTable.module.css";

export type OpeningsTableSource = {
  column: ExplorerColumnId;
  openings: Opening[];
  loading: boolean;
  /** The source's position total when it reports one apart from its move rows. */
  total?: Opening;
  /** The source cannot answer: its cells stay empty, with no dash. */
  unavailable?: boolean;
};

type StatsRow = OpeningRow & { isTotal?: true };

const NO_GAMES = "–";
const SOURCE_LOADING = "…";
const DEFAULT_SORT: OpeningsSort = { source: "primary", direction: "desc" };
const totalAccessor = (column: ExplorerColumnId) => `${column}Total`;
const scoreAccessor = (column: ExplorerColumnId) => `${column}Score`;
const resultsAccessor = (column: ExplorerColumnId) => `${column}Results`;
const parAccessor = (column: ExplorerColumnId) => `${column}Par`;
const columnFromAccessor = (
  accessor: string,
  shown: readonly ExplorerColumnId[],
): ExplorerColumnId => {
  for (const id of shown) {
    if (accessor === totalAccessor(id)) return id;
  }
  return "primary";
};

/** Move column width for one or two sources; lines up with `.sources[data-sources="2"]` in `DatabasePanel.module.css`. */
export const MOVE_COLUMN_WIDTH = 100;
/** Compact Move column width for three sources; lines up with `.sources[data-sources="3"]` in `DatabasePanel.module.css`. */
export const COMPACT_MOVE_COLUMN_WIDTH = 72;
/** Total column widths for one and two sources; they fit a share beside a seven-digit count. */
const TOTAL_COLUMN_WIDTH = 140;
const MULTI_TOTAL_COLUMN_WIDTH = 130;
/** White-score column widths for one, two and three sources. */
const SCORE_COLUMN_WIDTH = 76;
const MULTI_SCORE_COLUMN_WIDTH = 64;
const COMPACT_SCORE_COLUMN_WIDTH = 56;
/** Average-rating column width; only a book alone shows it. */
const RATING_COLUMN_WIDTH = 70;
/** ± column widths for one, two and three sources; they fit "−12.6". */
const PAR_COLUMN_WIDTH = 60;
const MULTI_PAR_COLUMN_WIDTH = 56;
const COMPACT_PAR_COLUMN_WIDTH = 48;

/** The ± column's header: a symbol, the same in every language. */
const PAR_SYMBOL = "±";

/**
 * The explorer's move statistics. One source renders Move, Total, Score and Results, plus ± and a
 * popularity line per move when it is a local database (`local`), or the average rating and the
 * book's marks when it is a ChessBase book (`book`); with `sources` (two or three)
 * the rows are the union of all sources' moves and each source has its own Total, Score and
 * Results columns, plus ± with `comparisonPar`. A compared book's marks stand in its own Total.
 */
function OpeningsTable({
  openings,
  total,
  loading,
  sources,
  sort = DEFAULT_SORT,
  onSortChange,
  turn,
  local = false,
  book = false,
  comparisonPar = false,
}: {
  openings: Opening[];
  /** The primary source's position total when its move rows do not add up to it. */
  total?: Opening;
  loading: boolean;
  sources?: readonly OpeningsTableSource[];
  sort?: OpeningsSort;
  onSortChange?: (sort: OpeningsSort) => void;
  /** The side to move in the position the rows were searched for; ± is that side's. */
  turn: "white" | "black";
  /** One source: it is a local database, so ± and the popularity lines are shown. */
  local?: boolean;
  /** One source: it is a ChessBase opening book. */
  book?: boolean;
  /** Several sources: each one shows a ± column. */
  comparisonPar?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const makeMove = useStore(store, (s) => s.makeMove);
  const formatSan = useFormatSan();
  const playMove = (move: string) => makeMove({ payload: move });

  const multiSource = !!sources && sources.length > 1;
  const threeSources = multiSource && sources.length >= 3;
  const activeSources: readonly OpeningsTableSource[] = multiSource
    ? sources
    : [{ column: "primary", openings, loading, total }];
  const sourceByColumn = Object.fromEntries(
    activeSources.map((source) => [source.column, source]),
  ) as Partial<Record<ExplorerColumnId, OpeningsTableSource>>;
  const answering = activeSources.filter((source) => !source.unavailable);
  const totals = Object.fromEntries(
    answering.map((source) => [source.column, source.total ?? openingTotals(source.openings)]),
  ) as Partial<Record<ExplorerColumnId, Opening>>;
  const activeSort = multiSource
    ? effectiveOpeningsSort(
        sort,
        activeSources.map((source) => source.column),
      )
    : sort;
  const moves: OpeningRow[] = multiSource
    ? combineOpenings(answering, activeSort)
    : openings.map((opening) => ({ move: opening.move, primary: opening }));
  // A position whose games all ended there has no move row but still has games to total.
  const hasAnyTotal = answering.some((source) => openingGames(totals[source.column]) > 0);
  const rows: StatsRow[] =
    moves.length > 0 || hasAnyTotal
      ? [
          ...moves,
          {
            move: "",
            ...totals,
            isTotal: true,
          },
        ]
      : [];
  // The whole table waits only while none of the columns that can answer has answered.
  const everyLoading = answering.length > 0 && answering.every((source) => source.loading);
  const pending = (column: ExplorerColumnId) => !everyLoading && !!sourceByColumn[column]?.loading;
  const unavailable = (column: ExplorerColumnId) => !!sourceByColumn[column]?.unavailable;
  const cellFontSize = threeSources ? "xs" : "sm";
  const showPar = multiSource ? comparisonPar : local;
  // Popularity lines: one local source only, its rows all share the position's years.
  const trendYear = !multiSource && local ? latestGameYear(openings) : null;
  const trendTotals = trendYear === null ? null : sectionYearTotals(openings, trendYear);
  const yearsByMove = new Map(openings.map((opening) => [opening.move, opening.year_counts ?? []]));

  const totalColumn = (
    column: ExplorerColumnId,
    accessor: string,
    separator: boolean,
  ): DataTableColumn<StatsRow> => {
    const className =
      cx(separator && classes.sourceStart, threeSources && classes.compactCell) || undefined;
    return {
      accessor,
      title: t("Board.Database.StatsTable.Total"),
      width: threeSources ? undefined : multiSource ? MULTI_TOTAL_COLUMN_WIDTH : TOTAL_COLUMN_WIDTH,
      sortable: multiSource,
      cellsClassName: className,
      titleClassName: className,
      render: (row) => {
        if (unavailable(column)) return null;
        if (pending(column)) {
          return (
            <Text fz={cellFontSize} c="dimmed" ta="right">
              {SOURCE_LOADING}
            </Text>
          );
        }
        const opening = row[column];
        if (!opening) {
          return (
            <Text fz={cellFontSize} c="dimmed" ta="right" data-no-games>
              {NO_GAMES}
            </Text>
          );
        }
        const games = openingGames(opening);
        const sourceTotal = openingGames(totals[column]);
        // Games with an unknown result count for neither side: a source can total none.
        const percentage = sourceTotal > 0 ? (games / sourceTotal) * 100 : 0;
        return (
          <Group wrap="nowrap" gap={threeSources ? 4 : undefined}>
            {!row.isTotal && <Text fz={cellFontSize}>{percentage.toFixed(0)}%</Text>}
            {multiSource && hasBookMarks(opening) && <BookMoveMarks opening={opening} />}
            <Text fz={cellFontSize} flex={1} ta="right">
              {formatNumber(games, i18n.language)}
            </Text>
          </Group>
        );
      },
    };
  };
  const scoreColumn = (column: ExplorerColumnId, accessor: string): DataTableColumn<StatsRow> => {
    const className = cx(threeSources && classes.compactCell) || undefined;
    return {
      accessor,
      title: (
        <Tooltip label={t("Board.Database.StatsTable.ScoreHint")}>
          <span>{t("Board.Database.StatsTable.Score")}</span>
        </Tooltip>
      ),
      width: threeSources
        ? COMPACT_SCORE_COLUMN_WIDTH
        : multiSource
          ? MULTI_SCORE_COLUMN_WIDTH
          : SCORE_COLUMN_WIDTH,
      textAlign: "right",
      cellsClassName: className,
      titleClassName: className,
      render: (row) => {
        if (unavailable(column) || pending(column)) return null;
        const score = openingScore(row[column]);
        if (score === null) return null;
        return (
          <Text fz={cellFontSize} ta="right">
            {score.toFixed(0)}%
          </Text>
        );
      },
    };
  };
  const bandLabel = ({ minElo, maxElo }: ParBand) =>
    maxElo === null
      ? t("Board.Database.StatsTable.ParBandTop", { min: minElo })
      : minElo === 0
        ? t("Board.Database.StatsTable.ParBandBottom", { max: maxElo + 1 })
        : `${minElo}\u2013${maxElo}`;
  const parColumn = (column: ExplorerColumnId, accessor: string): DataTableColumn<StatsRow> => {
    const className = cx(threeSources && classes.compactCell) || undefined;
    return {
      accessor,
      title: (
        <Tooltip label={t("Board.Database.StatsTable.ParHint")} multiline maw="20rem">
          <span>{PAR_SYMBOL}</span>
        </Tooltip>
      ),
      width: threeSources
        ? COMPACT_PAR_COLUMN_WIDTH
        : multiSource
          ? MULTI_PAR_COLUMN_WIDTH
          : PAR_COLUMN_WIDTH,
      textAlign: "right",
      cellsClassName: className,
      titleClassName: className,
      render: (row) => {
        // A game that ended here chose no move, so it has no ± of its own.
        if (row.isTotal || row.move === "*" || unavailable(column) || pending(column)) return null;
        const par = openingPar(row[column], turn);
        if (!par) return null;
        const reliable = par.games >= MIN_PAR_GAMES;
        const color = !reliable
          ? "dimmed"
          : Math.round(par.delta * 10) > 0
            ? "success"
            : Math.round(par.delta * 10) < 0
              ? "danger"
              : undefined;
        const lines = [
          t(
            turn === "white"
              ? "Board.Database.StatsTable.ParSummaryWhite"
              : "Board.Database.StatsTable.ParSummaryBlack",
            {
              score: formatDecimal(par.score, i18n.language),
              expected: formatDecimal(par.expected, i18n.language),
              games: formatNumber(par.games, i18n.language),
            },
          ),
          ...(reliable ? [] : [t("Board.Database.StatsTable.ParFewGames")]),
          t("Board.Database.StatsTable.ParBands"),
          ...par.bands.map((band) =>
            t(
              band.games >= MIN_PAR_GAMES
                ? "Board.Database.StatsTable.ParBandLine"
                : "Board.Database.StatsTable.ParBandLineFew",
              {
                band: bandLabel(band),
                delta: formatSignedTenths(band.delta, i18n.language),
                games: formatNumber(band.games, i18n.language),
              },
            ),
          ),
        ];
        return (
          <Tooltip
            label={
              <div>
                {lines.map((line) => (
                  <div key={line}>{line}</div>
                ))}
              </div>
            }
          >
            <Text fz={cellFontSize} ta="right" c={color}>
              {formatSignedTenths(par.delta, i18n.language)}
            </Text>
          </Tooltip>
        );
      },
    };
  };
  const resultsColumn = (column: ExplorerColumnId, accessor: string): DataTableColumn<StatsRow> => {
    const className = cx(threeSources && classes.compactCell) || undefined;
    return {
      accessor,
      title: t("Board.Database.StatsTable.Results"),
      cellsClassName: className,
      titleClassName: className,
      render: (row) => {
        const opening = row[column];
        if (unavailable(column) || !opening || pending(column)) return null;
        const games = openingGames(opening);
        if (games === 0) return null;
        const whitePercent = (opening.white / games) * 100;
        const drawPercent = (opening.draw / games) * 100;
        const blackPercent = (opening.black / games) * 100;
        // Multiple sources narrow each bar below a readable label; their Score column carries
        // the number instead.
        const label = (percent: number) =>
          !multiSource && percent > 10 ? `${percent.toFixed(0)}%` : "";
        return (
          <ResultBar
            size="xl"
            className={classes.result}
            segments={[
              {
                value: whitePercent,
                className: cx(classes.resultSection, classes.whiteResultsSection),
                label: label(whitePercent),
                labelColor: "var(--cf-eval-bar-dark)",
                ariaLabel: t("Board.Analysis.Tablebase.WhiteWins"),
              },
              {
                value: drawPercent,
                className: classes.resultSection,
                color: "var(--cf-chart-4)",
                label: label(drawPercent),
                labelColor: "var(--mantine-color-black)",
                ariaLabel: t("Board.Analysis.Tablebase.Draw"),
              },
              {
                value: blackPercent,
                className: classes.resultSection,
                color: "var(--cf-eval-bar-dark)",
                label: label(blackPercent),
                ariaLabel: t("Board.Analysis.Tablebase.BlackWins"),
              },
            ]}
          />
        );
      },
    };
  };

  const ratingColumn: DataTableColumn<StatsRow> = {
    accessor: "rating",
    title: (
      <Tooltip label={t("Board.Database.StatsTable.RatingHint")}>
        <span>{t("Board.Database.StatsTable.Rating")}</span>
      </Tooltip>
    ),
    width: RATING_COLUMN_WIDTH,
    textAlign: "right",
    render: (row) =>
      row.primary?.average_rating ? (
        <Text fz={cellFontSize} ta="right">
          {row.primary.average_rating}
        </Text>
      ) : null,
  };

  const moveClassName = cx(threeSources && classes.compactCell) || undefined;
  const moveColumn: DataTableColumn<StatsRow> = {
    accessor: "move",
    title: t("Board.Database.StatsTable.Move"),
    width: threeSources ? COMPACT_MOVE_COLUMN_WIDTH : MOVE_COLUMN_WIDTH,
    cellsClassName: moveClassName,
    titleClassName: moveClassName,
    render: ({ move, isTotal, primary }) => {
      if (isTotal) return <Text fz={cellFontSize}>{t("Board.Database.StatsTable.Total")}</Text>;
      if (move === "*")
        return (
          <Text fz={cellFontSize} fs="italic" truncate={threeSources}>
            {t("Board.Analysis.GameOver")}
          </Text>
        );
      const san = (
        <Text fz={cellFontSize} truncate={threeSources}>
          {formatSan(move)}
        </Text>
      );
      if (!multiSource && primary && hasBookMarks(primary)) {
        return (
          <Group gap={4} wrap="nowrap">
            {san}
            <BookMoveMarks opening={primary} />
          </Group>
        );
      }
      if (trendYear === null || !trendTotals) return san;
      return (
        <Group gap={6} wrap="nowrap">
          <MoveTrend points={moveTrend(yearsByMove.get(move) ?? [], trendTotals, trendYear)} />
          {san}
        </Group>
      );
    },
  };

  return (
    <DataTable
      withTableBorder
      highlightOnHover
      scrollAreaProps={tableScrollAreaProps}
      records={rows}
      fetching={everyLoading || openings === null}
      // Equal source groups: the sources bar above lines up with them.
      styles={multiSource ? { table: { tableLayout: "fixed" } } : undefined}
      rowStyle={(_row, i) => {
        if (i === rows.length - 1)
          return {
            fontWeight: 700,
            position: "sticky",
            bottom: 0,
            zIndex: 10,
          };
        return {};
      }}
      columns={
        multiSource
          ? [
              moveColumn,
              ...activeSources.flatMap((source, index) => [
                totalColumn(source.column, totalAccessor(source.column), index > 0),
                scoreColumn(source.column, scoreAccessor(source.column)),
                ...(showPar ? [parColumn(source.column, parAccessor(source.column))] : []),
                resultsColumn(source.column, resultsAccessor(source.column)),
              ]),
            ]
          : [
              moveColumn,
              totalColumn("primary", "total", false),
              scoreColumn("primary", "score"),
              ...(showPar ? [parColumn("primary", "par")] : []),
              ...(book ? [ratingColumn] : []),
              resultsColumn("primary", "results"),
            ]
      }
      // Only the multi-source columns are sortable, so one source shows no sort control.
      sortStatus={{
        columnAccessor: totalAccessor(activeSort.source),
        direction: activeSort.direction,
      }}
      onSortStatusChange={({ columnAccessor, direction }) =>
        onSortChange?.({
          source: columnFromAccessor(
            columnAccessor,
            activeSources.map((source) => source.column),
          ),
          direction,
        })
      }
      sortIcons={{
        // The table turns this icon around for a descending sort.
        sorted: <ChevronUp size="0.875rem" />,
        unsorted: <ChevronsUpDown size="0.875rem" />,
      }}
      idAccessor={(row) => (row.isTotal ? "\u0000total" : row.move)}
      noRecordsText={everyLoading ? "" : t("Databases.Game.NoGamesFound")}
      customRowAttributes={(row) => {
        if (row.isTotal || row.move === "*") return {};
        // Single click already plays through onRowClick, so the row takes only focus and Enter.
        const { tabIndex, onKeyDown } = gameRowActivation(row.move, playMove);
        return { tabIndex, onKeyDown };
      }}
      onRowClick={({ record }) => {
        if (!record.isTotal && record.move !== "*") playMove(record.move);
      }}
    />
  );
}

export default memo(OpeningsTable);
