import { Box, Center, Group, Loader, Stack, Table, Text, Tooltip } from "@mantine/core";
import { Eye } from "lucide-react";
import { DataTable, type DataTableSortStatus } from "mantine-datatable";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { NormalizedGame, PlayerTournament } from "@/bindings";
import { IconAction } from "@/components/common/IconAction";
import { openControlProps } from "@/utils/openGesture";
import { useOpenDatabaseGame } from "@/components/common/useOpenDatabaseGame";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { useSameSubjectSWR } from "@/hooks/useSameSubjectSWR";
import { failureUnlessCancelled } from "@/platform/errors";
import { useDatabaseContentRevision } from "@/state/linkedCollections";
import { databaseHandleKey, getPlayerTournamentGames } from "@/utils/db";
import { dateOrderKey } from "@/utils/pgnDate";
import { type PlayerTournamentSummary, summarizePlayerTournament } from "@/utils/fideRating";
import { formatDecimal, formatSignedTenths } from "@/utils/format";
import {
  dateColumn,
  displayedRound,
  formatEventDateRange,
  numericColumn,
  tableScrollAreaProps,
} from "./databaseColumns";
import { formatRating, formatScore } from "./playerTournamentFormat";
import {
  distinctIds,
  type PlayerTournamentRowsState,
  type PlayerTournamentSource,
  unavailableIndexMessage,
  usePlayerTournamentRows,
} from "./usePlayerTournamentRows";

type SourceState = PlayerTournamentRowsState;

/** The widest the tournament name and site may grow; each is cut to one line with an ellipsis. */
const TOURNAMENT_NAME_WIDTH = "8rem";

type TournamentRecord = {
  /** `(database, event id)`: event ids are per database. */
  key: string;
  source: PlayerTournamentSource;
  row: PlayerTournament;
  summary: PlayerTournamentSummary;
};

type SortKey = "date" | "name" | "points" | "elo" | "opponents" | "performance" | "difference";

function sourceKey(source: PlayerTournamentSource): string {
  return `${databaseHandleKey(source.file)}|${distinctIds(source.playerIds).join(",")}`;
}

function sortValue(record: TournamentRecord, key: SortKey): string | number | null {
  switch (key) {
    case "date":
      // An unknown date sorts last in either direction.
      return dateOrderKey(record.row.start_date) || null;
    case "name":
      return record.row.name.toLocaleLowerCase();
    case "points":
      return record.summary.points;
    case "elo":
      return record.row.player_elo;
    case "opponents":
      return record.summary.averageOpponent;
    case "performance":
      return record.summary.performance;
    case "difference":
      return record.summary.difference;
  }
}

/** Absent values last in either direction; ties by the record key. */
function compareRecords(
  a: TournamentRecord,
  b: TournamentRecord,
  key: SortKey,
  direction: "asc" | "desc",
): number {
  const left = sortValue(a, key);
  const right = sortValue(b, key);
  if (left === null || right === null) {
    if (left !== right) return left === null ? 1 : -1;
    return a.key.localeCompare(b.key);
  }
  const order = left < right ? -1 : left > right ? 1 : 0;
  return (direction === "asc" ? order : -order) || a.key.localeCompare(b.key);
}

const SORT_KEYS: Record<string, SortKey> = {
  date: "date",
  name: "name",
  points: "points",
  elo: "elo",
  opponents: "opponents",
  performance: "performance",
  difference: "difference",
};

/** Reports one source's state under the source's key. */
function SourceLoader({
  source,
  sourceId,
  onState,
}: {
  source: PlayerTournamentSource;
  sourceId: string;
  onState: (sourceId: string, state: SourceState) => void;
}) {
  const state = usePlayerTournamentRows(source);
  useEffect(() => onState(sourceId, state), [onState, sourceId, state]);
  return null;
}

/** That player's games in one tournament, loaded when the row is expanded. */
function TournamentGames({ record }: { record: TournamentRecord }) {
  const { t } = useTranslation();
  const { source, row } = record;
  const { revision, unavailable } = useDatabaseContentRevision(source.file);
  const ids = useMemo(() => distinctIds(source.playerIds), [source.playerIds]);
  const requestKey =
    revision && !unavailable
      ? (["player-tournament-games", source.file, row.id, ids, ...revision] as const)
      : null;
  const owner = useNativeRequestOwner(requestKey);
  const { data, error } = useSameSubjectSWR(
    requestKey,
    `${databaseHandleKey(source.file)}:${row.id}:${ids.join()}`,
    ([, file, eventId, playerIds]) =>
      owner!.run((signal) => getPlayerTournamentGames(file, eventId, playerIds, signal)),
  );
  const gameOpen = useOpenDatabaseGame((game: NormalizedGame) => ({
    game,
    database: source.file,
  }));
  const failure = unavailable
    ? unavailableIndexMessage(t)
    : inlineFailureMessage(
        failureUnlessCancelled(error),
        "database",
        t("Databases.LoadError.Title"),
      );

  if (failure !== undefined) {
    return (
      <Text fz="sm" c="danger" p="xs" data-player-tournament-games-error>
        {failure}
      </Text>
    );
  }
  if (!data) {
    return (
      <Center p="xs">
        <Loader size="sm" />
      </Center>
    );
  }
  const own = new Set(ids);
  return (
    <Table fz="sm" data-player-tournament-games>
      <Table.Tbody>
        {data.map((game) => {
          const white = own.has(game.white_id);
          const opponent = white ? game.black : game.white;
          const opponentElo = white ? game.black_elo : game.white_elo;
          return (
            <Table.Tr key={game.id}>
              <Table.Td w="3rem">{displayedRound(game.round)}</Table.Td>
              <Table.Td w="2rem" aria-label={white ? t("Fen.White") : t("Fen.Black")}>
                {white ? "○" : "●"}
              </Table.Td>
              <Table.Td>
                {opponent}
                {opponentElo ? ` (${opponentElo})` : ""}
              </Table.Td>
              <Table.Td w="3rem" style={{ fontVariantNumeric: "tabular-nums" }}>
                {playerResult(game.result, white)}
              </Table.Td>
              <Table.Td w="2.5rem">
                <IconAction
                  label={t("Common.Open")}
                  {...openControlProps(
                    () => void gameOpen.activate(game),
                    () => void gameOpen.openInBackground(game),
                  )}
                >
                  <Eye size="1rem" strokeWidth={2} />
                </IconAction>
              </Table.Td>
            </Table.Tr>
          );
        })}
      </Table.Tbody>
    </Table>
  );
}

function playerResult(result: NormalizedGame["result"], white: boolean): string {
  if (result === "1/2-1/2") return "½";
  if (result === "1-0") return white ? "1" : "0";
  if (result === "0-1") return white ? "0" : "1";
  return "*";
}

/**
 * A player's tournaments from that player's side: points, own rating, opponents' average,
 * performance and the result against the expected score. A row expands to the player's games.
 * `notices` are failures found before loading, such as a database whose own player could not be
 * looked up; they show like a failed source.
 */
export function PlayerTournamentsTable({
  sources,
  notices = [],
}: {
  sources: readonly PlayerTournamentSource[];
  notices?: readonly string[];
}) {
  const { t } = useTranslation();
  const keyed = useMemo(
    () => sources.map((source) => ({ source, id: sourceKey(source) })),
    [sources],
  );
  const [states, setStates] = useState<Record<string, SourceState>>({});
  const onState = useCallback((id: string, state: SourceState) => {
    setStates((current) => (current[id] === state ? current : { ...current, [id]: state }));
  }, []);
  const [sort, setSort] = useState<DataTableSortStatus<TournamentRecord>>({
    columnAccessor: "date",
    direction: "desc",
  });
  const [expanded, setExpanded] = useState<string[]>([]);
  const several = keyed.length > 1;

  // Only the current sources count; a state left by an earlier source list is ignored by key.
  const current = keyed.map(({ source, id }) => ({
    source,
    state: states[id] ?? ({ kind: "loading" } as const),
  }));
  const loading = current.some(({ state }) => state.kind === "loading");
  const failed = current.flatMap(({ source, state }) =>
    state.kind === "failed" ? [{ source, message: state.message }] : [],
  );
  const sortKey = SORT_KEYS[String(sort.columnAccessor)] ?? "date";
  const records: TournamentRecord[] = current
    .flatMap(({ source, state }) =>
      state.kind === "ready"
        ? state.rows.map((row) => ({
            key: `${databaseHandleKey(source.file)}:${row.id}`,
            source,
            row,
            summary: summarizePlayerTournament(row),
          }))
        : [],
    )
    .sort((a, b) => compareRecords(a, b, sortKey, sort.direction));

  return (
    <Stack gap="xs" mt="sm" data-player-tournaments>
      {keyed.map(({ source, id }) => (
        <SourceLoader key={id} source={source} sourceId={id} onState={onState} />
      ))}
      {notices.map((notice) => (
        <Text key={notice} fz="sm" c="danger" data-player-tournaments-failed>
          {notice}
        </Text>
      ))}
      {failed.map(({ source, message }) => (
        <Text key={sourceKey(source)} fz="sm" c="danger" data-player-tournaments-failed>
          {several && source.databaseTitle ? `${source.databaseTitle}: ${message}` : message}
        </Text>
      ))}
      {(failed.length + notices.length === 0 || records.length > 0 || loading) && (
        <Box>
          <DataTable<TournamentRecord>
            withTableBorder
            highlightOnHover
            minHeight={records.length === 0 ? 150 : undefined}
            scrollAreaProps={tableScrollAreaProps}
            fetching={loading && records.length === 0}
            records={records}
            idAccessor="key"
            noRecordsText={t("Databases.PlayerTournaments.None")}
            sortStatus={sort}
            onSortStatusChange={setSort}
            rowExpansion={{
              allowMultiple: false,
              expanded: { recordIds: expanded, onRecordIdsChange: setExpanded },
              content: ({ record }) => <TournamentGames record={record} />,
            }}
            columns={[
              {
                accessor: "name",
                title: t("Databases.PlayerTournaments.Tournament"),
                sortable: true,
                render: ({ row, source }) => {
                  const detail = [row.site, several ? source.databaseTitle : undefined]
                    .filter(Boolean)
                    .join(" · ");
                  // One line each, so the figures stay in view in a narrow card; the full text
                  // is the tooltip.
                  return (
                    <Stack gap={0} maw={TOURNAMENT_NAME_WIDTH}>
                      <Text fz="sm" truncate="end" data-tooltip={row.name}>
                        {row.name}
                      </Text>
                      {detail && (
                        <Text fz="xs" c="dimmed" truncate="end" data-tooltip={detail}>
                          {detail}
                        </Text>
                      )}
                    </Stack>
                  );
                },
              },
              {
                ...dateColumn,
                accessor: "date",
                title: t("Common.Date"),
                sortable: true,
                // The start date; the whole span is the tooltip.
                render: ({ row }) => (
                  <span
                    data-tooltip={formatEventDateRange(row.start_date, row.end_date)}
                    aria-description={formatEventDateRange(row.start_date, row.end_date)}
                  >
                    {formatEventDateRange(row.start_date, null)}
                  </span>
                ),
              },
              {
                ...numericColumn,
                accessor: "points",
                title: t("Databases.PlayerTournaments.Points"),
                sortable: true,
                render: ({ summary }) => formatScore(summary),
              },
              {
                ...numericColumn,
                accessor: "elo",
                title: t("Databases.PlayerTournaments.Elo"),
                sortable: true,
                render: ({ row }) => row.player_elo ?? "–",
              },
              {
                ...numericColumn,
                accessor: "opponents",
                title: t("Databases.PlayerTournaments.AverageOpponent"),
                sortable: true,
                render: ({ summary }) => formatRating(summary.averageOpponent),
              },
              {
                ...numericColumn,
                accessor: "performance",
                title: t("Databases.PlayerTournaments.Performance"),
                sortable: true,
                render: ({ summary }) => formatRating(summary.performance),
              },
              {
                ...numericColumn,
                accessor: "difference",
                title: t("Databases.PlayerTournaments.VersusExpected"),
                sortable: true,
                render: ({ summary }) => <DifferenceCell summary={summary} />,
              },
            ]}
          />
        </Box>
      )}
    </Stack>
  );
}

function DifferenceCell({ summary }: { summary: PlayerTournamentSummary }) {
  const { t, i18n } = useTranslation();
  if (summary.difference === null || summary.expected === null) return <>–</>;
  const lines = [
    t("Databases.PlayerTournaments.ExpectedScore", {
      expected: formatDecimal(summary.expected, i18n.language),
      games: summary.ratedGames,
    }),
  ];
  if (summary.ratedGames < summary.scoredGames) {
    lines.push(
      t("Databases.PlayerTournaments.RatedGames", {
        rated: summary.ratedGames,
        games: summary.scoredGames,
      }),
    );
  }
  const color =
    Math.round(summary.difference * 10) === 0 ? undefined : summary.difference > 0 ? "teal" : "red";
  const label = lines.join(" · ");
  return (
    <Tooltip label={label} withinPortal>
      <Group gap={0} justify="flex-end" wrap="nowrap" aria-label={label}>
        <Text fz="sm" c={color} style={{ fontVariantNumeric: "tabular-nums" }}>
          {formatSignedTenths(summary.difference, i18n.language)}
        </Text>
      </Group>
    </Tooltip>
  );
}
