import { tauri } from "@/platform/tauri";
import { Box, Center, Flex, Stack, Text, TextInput } from "@mantine/core";
import { Search } from "lucide-react";
import { DataTable } from "mantine-datatable";
import { useContext, useEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { DatabaseHandle, Event, PlayerTournament, TournamentSort } from "@/bindings";
import { NAME_SEARCH_DEBOUNCE_MS, sameDatabaseHandle } from "@/utils/db";
import { summarizePlayerTournament } from "@/utils/fideRating";
import { capabilityKey } from "@/utils/pathCapabilities";
import { DatabaseListFooter } from "./DatabaseListFooter";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import {
  dateColumn,
  formatEventDateRange,
  numericColumn,
  truncatedTextColumn,
} from "./databaseColumns";
import GridLayout from "./GridLayout";
import layoutClasses from "./GridLayout.module.css";
import { useDatabaseListQuery } from "./useDatabaseListQuery";
import { useDatabaseListTable } from "./useDatabaseListTable";
import TournamentCard from "./TournamentCard";
import { formatRating, formatScore } from "./playerTournamentFormat";
import { usePlayerTournamentRows } from "./usePlayerTournamentRows";
import { useOwnTournamentSources } from "./useOwnTournamentSources";
import { inlineFailureMessage } from "@/components/files/notifyError";

const tournamentSortAccessors: Record<TournamentSort, string> = {
  date: "start_date",
  players: "player_count",
  games: "game_count",
  avgElo: "avg_elo",
  name: "name",
};
const tournamentSortByAccessor: Record<string, TournamentSort> = Object.fromEntries(
  Object.entries(tournamentSortAccessors).map(([sort, accessor]) => [accessor, sort]),
) as Record<string, TournamentSort>;

function TournamentTable() {
  const { t } = useTranslation();
  const store = useContext(DatabaseViewStateContext)!;

  const file = useStore(store, (s) => s.database?.file)!;
  const query = useStore(store, (s) => s.tournaments.query);
  const listMode = useStore(store, (s) => s.tournaments.listMode);
  const selected = useStore(store, (s) => s.tournaments.selectedTournament);
  const setQuery = useStore(store, (s) => s.setTournamentsQuery);
  const setRecordsPerPage = useStore(store, (s) => s.setTournamentsRecordsPerPage);
  const setSelected = useStore(store, (s) => s.setTournamentsSelectedTournament);
  const generation = useStore(store, (s) => s.database?.collection?.generation);
  const isActive = useStore(store, (s) => s.activeTab === "tournaments");

  const list = useDatabaseListQuery({
    kind: "tournaments",
    file,
    query,
    mode: listMode,
    generation,
    debounceMs: NAME_SEARCH_DEBOUNCE_MS,
    fetchPage: tauri.getTournaments,
  });
  // While the list re-reads after a write, the shown tournament's card stays mounted (it holds
  // the card's page, selection and a pending reselect after a delete).
  const found = list.records.find((row) => row.id === selected);
  const fileKey = capabilityKey(file);
  const lastShown = useRef<{ fileKey: string; tournament: Event } | null>(null);
  useEffect(() => {
    if (found) lastShown.current = { fileKey, tournament: found };
  }, [fileKey, found]);
  // A failed re-read is no reload: the card goes, the list shows its failure.
  const reloading =
    list.error === undefined && (!list.hasData || list.isLoading || list.isValidating);
  const tournament =
    found ??
    (reloading &&
    lastShown.current?.fileKey === fileKey &&
    lastShown.current.tournament.id === selected
      ? lastShown.current.tournament
      : undefined);
  const own = useOwnResults(file);

  const { tableProps, footerProps } = useDatabaseListTable({
    list,
    isActive,
    query,
    setQuery,
    setRecordsPerPage,
    selectedId: selected,
    setSelectedId: (id) =>
      setSelected(id, list.records.find((record) => record.id === id)?.name ?? undefined),
    sortAccessor: (sort) => tournamentSortAccessors[sort ?? "date"],
    sortOf: (accessor) => tournamentSortByAccessor[accessor] ?? "date",
    emptyText: t("Databases.Tournament.NoneFound"),
    activate: (record) => void setSelected(record.id, record.name ?? undefined),
  });

  return (
    <GridLayout
      search={
        <Stack gap={4}>
          {own.kind === "failed" && (
            <Text fz="sm" c="danger" data-own-results-failed>
              {t("Databases.PlayerTournaments.OwnResultsFailed", { message: own.message })}
            </Text>
          )}
          <Flex style={{ alignItems: "center", gap: 10 }}>
            <TextInput
              style={{ flexGrow: 1 }}
              placeholder={t("Common.Search")}
              aria-label={t("Common.Search")}
              leftSection={<Search size="1rem" />}
              value={query.name ?? ""}
              onChange={(v) =>
                setQuery({
                  ...query,
                  name: v.currentTarget.value,
                })
              }
            />
          </Flex>
        </Stack>
      }
      table={
        <>
          <Box className={layoutClasses.tableViewport}>
            <DataTable<Event>
              {...tableProps}
              columns={[
                { accessor: "name", title: t("Common.Name"), sortable: true },
                {
                  ...dateColumn,
                  accessor: "start_date",
                  title: t("Common.Date"),
                  sortable: true,
                  render: ({ start_date, end_date }) => formatEventDateRange(start_date, end_date),
                },
                {
                  ...truncatedTextColumn<Event>((event) => event.site),
                  accessor: "site",
                  title: t("Databases.Game.Site"),
                },
                {
                  ...numericColumn,
                  accessor: "player_count",
                  title: t("Databases.Card.Players"),
                  sortable: true,
                },
                {
                  ...numericColumn,
                  accessor: "game_count",
                  title: t("Common.Games"),
                  sortable: true,
                },
                {
                  ...numericColumn,
                  accessor: "avg_elo",
                  title: t("Databases.Tournament.AvgElo"),
                  sortable: true,
                },
                ...(own.kind === "failed" || own.kind === "none"
                  ? []
                  : [
                      {
                        ...numericColumn,
                        accessor: "own_points",
                        title: t("Databases.PlayerTournaments.You"),
                        render: (event: Event) => ownCell(own, event, "points"),
                      },
                      {
                        ...numericColumn,
                        accessor: "own_performance",
                        title: t("Databases.PlayerTournaments.Performance"),
                        render: (event: Event) => ownCell(own, event, "performance"),
                      },
                    ]),
              ]}
            />
          </Box>
          <DatabaseListFooter {...footerProps} />
        </>
      }
      preview={
        tournament != null ? (
          <TournamentCard tournament={tournament} file={file} key={tournament.id} />
        ) : (
          <Center h="100%">
            <Text>{t("Databases.Tournament.NoSelection")}</Text>
          </Center>
        )
      }
    />
  );
}

type OwnResults =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "failed"; message: string }
  | { kind: "ready"; byEvent: ReadonlyMap<number, PlayerTournament> };

/**
 * The user's results in this database's tournaments, when it is one of the user's own databases
 * (Coach → Your games) with an own player. A failed lookup or read is reported, never shown as
 * "did not play"; a cancelled one stays loading.
 */
function useOwnResults(file: DatabaseHandle): OwnResults {
  const { t } = useTranslation();
  const own = useOwnTournamentSources();
  const source = own.data?.sources.find((candidate) => sameDatabaseHandle(candidate.file, file));
  // A failed lookup of this database, or of the whole own-games listing, is reported.
  const lookupFailure =
    own.data?.failed.find((failure) => sameDatabaseHandle(failure.file, file))?.error ?? own.error;
  const rows = usePlayerTournamentRows(source ?? null);
  const fallback = t("Databases.LoadError.Title");
  return useMemo<OwnResults>(() => {
    if (lookupFailure !== undefined) {
      const message = inlineFailureMessage(lookupFailure, "database", fallback) ?? fallback;
      return { kind: "failed", message };
    }
    // Until the lookup names this database, the table stays as it is: no columns flash in and out.
    if (rows.kind === "idle") return { kind: "none" };
    if (rows.kind === "failed") return { kind: "failed", message: rows.message };
    if (rows.kind === "loading") return { kind: "loading" };
    return { kind: "ready", byEvent: new Map(rows.rows.map((row) => [row.id, row])) };
  }, [fallback, lookupFailure, rows]);
}

/** One own-result cell; the columns exist only while the results load or are ready. */
function ownCell(
  own: Extract<OwnResults, { kind: "loading" | "ready" }>,
  event: Event,
  value: "points" | "performance",
): string {
  if (own.kind === "loading") return "…";
  const row = own.byEvent.get(event.id);
  if (!row) return "–";
  const summary = summarizePlayerTournament(row);
  return value === "points" ? formatScore(summary) : formatRating(summary.performance);
}

export default TournamentTable;
