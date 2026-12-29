import { Text, UnstyledButton } from "@mantine/core";
import { DataTable, type DataTableColumn } from "mantine-datatable";
import { useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { CrossTableGame } from "@/bindings";
import { openControlProps } from "@/utils/openGesture";
import { formatNumber } from "@/utils/format";
import {
  buildCrossTable,
  type CrossTableLayout,
  type CrossTableResult,
  type CrossTableRow,
} from "./tournamentCrossTableData";
import { displayedRound, numericColumn, tableScrollAreaProps } from "./databaseColumns";
import { formatPoints, formatRating, formatScore } from "./playerTournamentFormat";
import classes from "./TournamentCrossTable.module.css";
import { useWindowedTableRows } from "./useWindowedTableRows";

function ResultButton({
  result,
  layout,
  opponentRank,
  onOpen,
  onOpenInBackground,
}: {
  result: CrossTableResult;
  layout: CrossTableLayout;
  opponentRank: number | undefined;
  onOpen: (game: CrossTableGame) => void;
  onOpenInBackground?: (game: CrossTableGame) => void;
}) {
  const { t } = useTranslation();
  const { game, white, score } = result;
  const round = displayedRound(game.round);
  const label = [
    `${game.white} – ${game.black}`,
    game.result,
    round && `${t("GameInfo.Round")} ${round}`,
    game.date,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <UnstyledButton
      className={classes.result}
      aria-label={label}
      data-tooltip={label}
      {...openControlProps(
        () => onOpen(game),
        onOpenInBackground && (() => onOpenInBackground(game)),
      )}
    >
      {layout === "rounds" && <span className={classes.opponent}>{opponentRank}</span>}
      {layout !== "grid" && (
        <span className={classes.side} data-side={white ? "white" : "black"} aria-hidden />
      )}
      <span>{score === null ? "*" : formatPoints(score)}</span>
    </UnstyledButton>
  );
}

/**
 * Who played whom in a tournament: a player-by-player grid for a round robin, one column per round
 * for an open or a knockout, one per game for a match. A result opens its game.
 */
export function TournamentCrossTable({
  games,
  fetching,
  failure,
  resetKey,
  onOpen,
  onOpenInBackground,
}: {
  games: readonly CrossTableGame[];
  fetching: boolean;
  /** Why the games could not be read; shown in place of the empty table's text. */
  failure?: string;
  /** Changes with the tournament, so its table starts at the top. */
  resetKey: string | number;
  onOpen: (game: CrossTableGame) => void;
  onOpenInBackground?: (game: CrossTableGame) => void;
}) {
  const { t, i18n } = useTranslation();
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const { layout, columns, rows } = useMemo(() => buildCrossTable(games), [games]);
  const byPlayer = useMemo(() => new Map(rows.map((row) => [row.playerId, row])), [rows]);
  const windowing = useWindowedTableRows({
    records: rows as CrossTableRow[],
    enabled: true,
    scrollViewportRef,
    resetKey,
  });

  const resultColumns = columns.map(({ key, label }): DataTableColumn<CrossTableRow> => {
    const opponent = layout === "grid" ? byPlayer.get(Number(key))?.name : undefined;
    return {
      accessor: `result-${key}`,
      title: opponent ? (
        <span data-tooltip={opponent} aria-label={`${label} ${opponent}`} role="img">
          {label}
        </span>
      ) : (
        label
      ),
      textAlign: "center",
      noWrap: true,
      titleClassName: classes.resultCell,
      cellsClassName: (row) =>
        layout === "grid" && String(row.playerId) === key
          ? `${classes.resultCell} ${classes.self}`
          : classes.resultCell,
      render: (row) => (
        <div className={classes.results}>
          {row.cells.get(key)?.map((result) => (
            <ResultButton
              key={result.game.id}
              result={result}
              layout={layout}
              opponentRank={byPlayer.get(result.opponentId)?.rank}
              onOpen={onOpen}
              onOpenInBackground={onOpenInBackground}
            />
          ))}
        </div>
      ),
    };
  });

  return (
    <DataTable<CrossTableRow>
      height="100%"
      fetching={fetching}
      withTableBorder
      highlightOnHover
      pinFirstColumn
      horizontalSpacing="xs"
      idAccessor="playerId"
      scrollViewportRef={scrollViewportRef}
      scrollAreaProps={tableScrollAreaProps}
      records={windowing.visibleRecords}
      rowFactory={windowing.rowFactory}
      columns={[
        {
          accessor: "name",
          title: t("Databases.Tournament.Player"),
          render: ({ rank, name, elo }) => (
            <div className={classes.player}>
              <Text size="sm" className={classes.rank}>
                {rank}
              </Text>
              <div style={{ minWidth: 0 }}>
                <Text size="sm" fw={500} truncate data-tooltip={name}>
                  {name}
                </Text>
                {elo !== null && (
                  <Text size="xs" c="dimmed">
                    {elo}
                  </Text>
                )}
              </div>
            </div>
          ),
        },
        {
          ...numericColumn,
          accessor: "points",
          title: t("Databases.Tournament.Points"),
          render: (row) => (
            <Text size="sm" fw={600}>
              {formatScore(row)}
            </Text>
          ),
        },
        ...resultColumns,
        ...(layout === "grid"
          ? [
              {
                ...numericColumn,
                accessor: "sonnebornBerger",
                title: (
                  <span
                    data-tooltip={t("Databases.Tournament.SonnebornBerger")}
                    aria-description={t("Databases.Tournament.SonnebornBerger")}
                  >
                    {t("Databases.Tournament.SonnebornBergerShort")}
                  </span>
                ),
                render: (row: CrossTableRow) => formatNumber(row.sonnebornBerger, i18n.language),
              },
            ]
          : []),
        {
          ...numericColumn,
          accessor: "performance",
          title: t("Databases.PlayerTournaments.Performance"),
          render: ({ performance }) => formatRating(performance),
        },
      ]}
      noRecordsText={failure ?? t("Databases.Player.NoPlayersFound")}
    />
  );
}
