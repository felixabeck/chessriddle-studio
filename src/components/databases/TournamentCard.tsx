import { Box, Button, Group, Paper, Stack, Tabs, Text, useMantineTheme } from "@mantine/core";
import { Eye, ListFilter, Pencil, Trash2 } from "lucide-react";
import { DataTable, type DataTableSortStatus } from "mantine-datatable";
import { type KeyboardEvent, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import useSWRImmutable from "swr/immutable";
import { match } from "ts-pattern";
import { useStore } from "zustand";
import type { DatabaseHandle, Event, NormalizedGame } from "@/bindings";
import ConfirmModal from "@/components/common/ConfirmModal";
import { gameRowActivation } from "@/components/common/gameOpen";
import { IconAction } from "@/components/common/IconAction";
import { useOpenDatabaseGame } from "@/components/common/useOpenDatabaseGame";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { useNativeRequestOwner } from "@/hooks/useNativeRequestOwner";
import { useDatabaseContentRevision } from "@/state/linkedCollections";
import type {
  DatabaseViewStore,
  ListDisplayMode,
  RecordsPerPageChoice,
} from "@/state/store/database";
import { getTournamentGames } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import { DatabaseListFooter, DEFAULT_PAGE_SIZE } from "./DatabaseListFooter";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import { dateColumn, displayedRound, numericColumn, tableScrollAreaProps } from "./databaseColumns";
import { EditGameDataModal } from "./EditGameDataModal";
import { getAdjacentRecordId } from "./pageSelection";
import PlayerRatingCell from "./PlayerRatingCell";
import classes from "./styles.module.css";
import { ALL_RECORDS_MAX_ROWS } from "./useDatabaseListQuery";
import { useDeleteDatabaseGame } from "./useDeleteDatabaseGame";
import { useEditGameData } from "./useEditGameData";
import { tournamentLabel } from "./tournamentLabel";
import { useWindowedTableRows } from "./useWindowedTableRows";

type TournamentGameSortKey = "date" | "ply_count" | "round";

function tournamentSortKey(accessor: string): TournamentGameSortKey {
  if (accessor === "ply_count" || accessor === "round") return accessor;
  return "date";
}

function compareTournamentGames(
  a: NormalizedGame,
  b: NormalizedGame,
  key: TournamentGameSortKey,
  direction: "asc" | "desc",
): number {
  const left = key === "round" ? displayedRound(a.round) || null : (a[key] ?? null);
  const right = key === "round" ? displayedRound(b.round) || null : (b[key] ?? null);
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;

  const order =
    typeof left === "number" && typeof right === "number" ? left - right : left < right ? -1 : 1;
  return direction === "asc" ? order : -order;
}

const gamePoints = (game: NormalizedGame, player: string) => {
  if (game.white === player) {
    return match(game.result)
      .with("1-0", () => 1)
      .with("0-1", () => 0)
      .with("1/2-1/2", () => 0.5)
      .otherwise(() => 0);
  }
  return match(game.result)
    .with("1-0", () => 0)
    .with("0-1", () => 1)
    .with("1/2-1/2", () => 0.5)
    .otherwise(() => 0);
};

function TournamentCard({ tournament, file }: { tournament: Event; file: DatabaseHandle }) {
  const { t } = useTranslation();
  const store = useContext(DatabaseViewStateContext)!;
  const tournamentsActiveTab = useStore(store, (s) => s.tournaments.activeTab);
  const setTournamentsActiveTab = useStore(store, (s) => s.setTournamentsActiveTab);
  const showTournamentGames = useStore(store, (s) => s.showTournamentGames);
  const tournamentsTabShown = useStore(store, (s) => s.activeTab === "tournaments");
  const [selectedGameId, setSelectedGameId] = useState<number | undefined>();
  // The row a keyboard step selected, focused once the table has rendered it.
  const focusRowId = useRef<number | null>(null);

  const theme = useMantineTheme();
  const gameOpen = useOpenDatabaseGame((record: NormalizedGame) => ({
    game: record,
    database: file,
  }));
  const [mode, setMode] = useState<ListDisplayMode>("paged");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const scrollViewportRef = useRef<HTMLDivElement | null>(null);
  const { revision, unavailable } = useDatabaseContentRevision(file);
  const requestKey =
    revision && !unavailable
      ? (["tournament-games", file, tournament.id, ...revision] as const)
      : null;
  const requestOwner = useNativeRequestOwner(requestKey);

  const {
    data: loadedGames,
    error,
    isLoading,
  } = useSWRImmutable(requestKey, ([_key, file, id]) =>
    requestOwner!.run(async (signal) => (await getTournamentGames(file, id, signal)).data),
  );
  // While a write's re-read runs, the card keeps showing this tournament's last loaded games, so
  // its page and scroll position survive an edit or a delete.
  const fileKey = capabilityKey(file);
  const lastLoaded = useRef<{ fileKey: string; games: NormalizedGame[] } | null>(null);
  useEffect(() => {
    if (loadedGames) lastLoaded.current = { fileKey, games: loadedGames };
  }, [fileKey, loadedGames]);
  const games =
    loadedGames ??
    (!error && lastLoaded.current?.fileKey === fileKey ? lastLoaded.current.games : undefined);

  useEffect(() => {
    if (error) notifyUnlessCancelled(t("Common.Error"), error);
  }, [error, t]);

  const [sort, setSort] = useState<DataTableSortStatus<NormalizedGame>>({
    columnAccessor: "date",
    direction: "asc",
  });

  const key = tournamentSortKey(String(sort.columnAccessor));
  const sortedGames = useMemo(
    () =>
      games ? [...games].sort((a, b) => compareTournamentGames(a, b, key, sort.direction)) : [],
    [games, key, sort.direction],
  );

  const players =
    games?.reduce(
      (acc, game) => {
        const whitePlayer = acc.find((p) => p.name === game.white);
        if (!whitePlayer) {
          acc.push({
            name: game.white,
            points: gamePoints(game, game.white),
          });
        } else {
          whitePlayer.points += gamePoints(game, game.white);
        }

        if (game.white === game.black) return acc;

        const blackPlayer = acc.find((p) => p.name === game.black);
        if (!blackPlayer) {
          acc.push({
            name: game.black,
            points: gamePoints(game, game.black),
          });
        } else {
          blackPlayer.points += gamePoints(game, game.black);
        }

        return acc;
      },
      [] as { name: string; points: number }[],
    ) || [];

  players.sort(
    (a, b) => b.points - a.points || a.name.localeCompare(b.name, "en", { sensitivity: "base" }),
  );

  const lastPage = Math.max(1, Math.ceil(sortedGames.length / pageSize));
  useEffect(() => {
    setPage((currentPage) => Math.min(currentPage, lastPage));
  }, [lastPage]);

  const displayedGames =
    mode === "all"
      ? sortedGames.slice(0, ALL_RECORDS_MAX_ROWS)
      : sortedGames.slice((page - 1) * pageSize, page * pageSize);
  const boundReachedWithMore = mode === "all" && sortedGames.length > ALL_RECORDS_MAX_ROWS;
  const windowing = useWindowedTableRows({
    records: displayedGames,
    enabled: mode === "all",
    scrollViewportRef,
    resetKey: `${mode}:${String(sort.columnAccessor)}:${sort.direction}`,
  });

  const selectedGame = displayedGames.find((game) => game.id === selectedGameId);
  const { editTarget, openEditModal, closeEditModal } = useEditGameData({
    file,
    selectedGame,
    isActive: tournamentsTabShown && tournamentsActiveTab === "games",
  });

  // After a delete the game that was above the deleted one is selected (else the new first game),
  // once the card shows the games re-read after the delete. Positions, not ids, carry over: a
  // linked collection renumbers its games when it is rebuilt. The re-read can land before the
  // delete returns (the command records its write first), so the pending reselect is state.
  const [reselectAfterDelete, setReselectAfterDelete] = useState<{
    index: number;
    staleGames: NormalizedGame[];
  } | null>(null);
  const deletion = useDeleteDatabaseGame({
    onDeleted: (_file, gameId) => {
      const index = sortedGames.findIndex((game) => game.id === gameId);
      if (games && index >= 0) {
        setReselectAfterDelete({ index: Math.max(index - 1, 0), staleGames: games });
      }
    },
  });
  useEffect(() => {
    if (!reselectAfterDelete) return;
    // A failed re-read ends the wait; the selection stays as it was.
    if (error) {
      setReselectAfterDelete(null);
      return;
    }
    if (!games || games === reselectAfterDelete.staleGames) return;
    setReselectAfterDelete(null);
    const index = Math.min(reselectAfterDelete.index, sortedGames.length - 1);
    const target = sortedGames[index];
    setSelectedGameId(target?.id);
    if (target && mode === "paged") setPage(Math.floor(index / pageSize) + 1);
  }, [error, games, mode, pageSize, reselectAfterDelete, sortedGames]);

  useEffect(() => {
    const id = focusRowId.current;
    if (id === null) return;
    const row = scrollViewportRef.current?.querySelector<HTMLElement>(
      `[data-tournament-game-id="${id}"]`,
    );
    if (row) {
      focusRowId.current = null;
      row.focus();
    }
  });

  // Arrow keys step through this card's games while focus is on one of its rows. Preventing
  // the default tells the tournament list on the left that the key is already handled.
  const handleRowKeyDown = (game: NormalizedGame, event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const id = getAdjacentRecordId(displayedGames, game.id, event.key === "ArrowUp" ? -1 : 1);
    if (id === undefined) return;
    setSelectedGameId(id);
    focusRowId.current = id;
    const index = displayedGames.findIndex((candidate) => candidate.id === id);
    if (index >= 0) windowing.scrollToIndex(index);
  };

  const handleSortStatusChange = (nextSort: DataTableSortStatus<NormalizedGame>) => {
    setSort(nextSort);
    if (mode !== "all") {
      scrollViewportRef.current?.scrollTo?.({ top: 0 });
    }
  };

  const handleRecordsPerPageChange = (choice: RecordsPerPageChoice) => {
    if (choice === "all") {
      setMode("all");
      setPage(1);
      return;
    }
    scrollViewportRef.current?.scrollTo?.({ top: 0 });
    setMode("paged");
    setPageSize(choice);
    setPage(1);
  };

  return (
    <Paper shadow="sm" p="sm" withBorder h="100%">
      <EditGameDataModal target={editTarget} onClose={closeEditModal} />
      <ConfirmModal {...deletion.confirmProps} />
      <Stack h="100%" style={{ minHeight: 0 }}>
        <Group justify="space-between" wrap="nowrap" gap="xs">
          <Text fz="lg" fw={500} truncate>
            {tournamentLabel(tournament)}
          </Text>
          <Button
            size="xs"
            variant="default"
            leftSection={<ListFilter size="1rem" />}
            style={{ flexShrink: 0 }}
            onClick={() => showTournamentGames(tournament.id)}
          >
            {t("Databases.Tournament.ShowInGameList")}
          </Button>
        </Group>
        {unavailable && (
          <Text>
            {t("Collections.Unavailable", {
              defaultValue:
                "The search index is unavailable. Retry, or select the collection's source file again.",
            })}
          </Text>
        )}
        {!unavailable && (
          <Tabs
            value={tournamentsActiveTab}
            onChange={(tab) =>
              setTournamentsActiveTab(tab as DatabaseViewStore["tournaments"]["activeTab"])
            }
            style={{ flexDirection: "column", overflow: "hidden", flex: 1, minHeight: 0 }}
            display="flex"
            h="100%"
          >
            <Tabs.List>
              <Tabs.Tab value="games">{t("Common.Games")}</Tabs.Tab>
              <Tabs.Tab value="leaderboard">{t("Databases.Tournament.Leaderboard")}</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel
              value="games"
              flex={1}
              style={{ overflow: "hidden", display: "flex", flexDirection: "column", minHeight: 0 }}
            >
              <Box style={{ flex: 1, minHeight: 0 }}>
                <DataTable<NormalizedGame>
                  height={mode === "all" ? "100%" : undefined}
                  fetching={isLoading || revision === null}
                  withTableBorder
                  highlightOnHover
                  scrollViewportRef={scrollViewportRef}
                  scrollAreaProps={tableScrollAreaProps}
                  records={windowing.visibleRecords}
                  rowFactory={windowing.rowFactory}
                  sortStatus={sort}
                  onSortStatusChange={handleSortStatusChange}
                  onRowClick={({ record }) => setSelectedGameId(record.id)}
                  customRowAttributes={(game) => {
                    const activation = gameRowActivation(game, gameOpen.activate);
                    return {
                      ...activation,
                      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
                        activation.onKeyDown(event);
                        handleRowKeyDown(game, event);
                      },
                      "aria-selected": game.id === selectedGameId,
                      "data-tournament-game-id": game.id,
                    };
                  }}
                  rowClassName={(game) => (game.id === selectedGameId ? classes.selected : "")}
                  columns={[
                    {
                      accessor: "actions",
                      title: "",
                      render: (game) => (
                        <Group gap={4} wrap="nowrap">
                          <IconAction
                            label={t("Common.Open")}
                            variant="filled"
                            color={theme.primaryColor}
                            onClick={() => void gameOpen.activate(game)}
                          >
                            <Eye size="1rem" strokeWidth={2} />
                          </IconAction>
                          <IconAction
                            label={
                              game.linked
                                ? t("Databases.Game.EditLinkedDisabled")
                                : t("Databases.Game.EditData")
                            }
                            variant="subtle"
                            disabled={Boolean(game.linked)}
                            onClick={() => openEditModal(game)}
                          >
                            <Pencil size="1rem" strokeWidth={2} />
                          </IconAction>
                          <IconAction
                            label={t("Databases.Game.Delete")}
                            variant="subtle"
                            color="danger"
                            pending={deletion.deleting}
                            onClick={() => deletion.requestDelete(game, file)}
                          >
                            <Trash2 size="1rem" strokeWidth={2} />
                          </IconAction>
                        </Group>
                      ),
                    },
                    {
                      accessor: "white",
                      title: t("Fen.White"),
                      render: ({ white, white_elo }) => (
                        <PlayerRatingCell name={white} elo={white_elo} />
                      ),
                    },
                    {
                      accessor: "black",
                      title: t("Fen.Black"),
                      render: ({ black, black_elo }) => (
                        <PlayerRatingCell name={black} elo={black_elo} />
                      ),
                    },
                    { ...dateColumn, accessor: "date", title: t("Common.Date"), sortable: true },
                    { accessor: "result", title: t("Board.Database.Local.Result") },
                    {
                      ...dateColumn,
                      accessor: "round",
                      title: t("GameInfo.Round"),
                      sortable: true,
                      render: ({ round }) => displayedRound(round),
                    },
                    {
                      ...numericColumn,
                      accessor: "ply_count",
                      title: t("Databases.Game.Plies"),
                      sortable: true,
                    },
                  ]}
                  noRecordsText={t("Databases.Game.NoGamesFound")}
                />
              </Box>
              <DatabaseListFooter
                mode={mode}
                page={page}
                recordsPerPage={pageSize}
                shownCount={displayedGames.length}
                totalRecords={games !== undefined && !error ? sortedGames.length : undefined}
                isLoading={isLoading || revision === null}
                boundReachedWithMore={boundReachedWithMore}
                onPageChange={setPage}
                onRecordsPerPageChange={handleRecordsPerPageChange}
              />
            </Tabs.Panel>
            <Tabs.Panel value="leaderboard" flex={1} style={{ overflow: "hidden" }}>
              <DataTable
                fetching={isLoading || revision === null}
                withTableBorder
                highlightOnHover
                scrollAreaProps={tableScrollAreaProps}
                records={players}
                columns={[
                  {
                    ...numericColumn,
                    accessor: "rank",
                    title: t("Databases.Tournament.Rank"),
                    render: (_player, index) => (
                      <Text size="sm" fw={500}>
                        {index + 1}
                      </Text>
                    ),
                  },
                  {
                    accessor: "name",
                    title: t("Databases.Tournament.Player"),
                    render: (player) => (
                      <Text size="sm" fw={500}>
                        {player.name}
                      </Text>
                    ),
                  },
                  {
                    ...numericColumn,
                    accessor: "points",
                    title: t("Databases.Tournament.Points"),
                    render: (player) => (
                      <Text size="sm" fw={500}>
                        {player.points}
                      </Text>
                    ),
                  },
                ]}
                noRecordsText={t("Databases.Player.NoPlayersFound")}
              />
            </Tabs.Panel>
          </Tabs>
        )}
      </Stack>
    </Paper>
  );
}

export default TournamentCard;
