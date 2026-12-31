import { Box, Button, Group, Paper, Stack, Tabs, Text, useMantineTheme } from "@mantine/core";
import { Eye, ListFilter, Pencil, Trash2 } from "lucide-react";
import { DataTable, type DataTableSortStatus } from "mantine-datatable";
import { type KeyboardEvent, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { CrossTableGame, DatabaseHandle, Event, GameSort, NormalizedGame } from "@/bindings";
import ConfirmModal from "@/components/common/ConfirmModal";
import { openControlProps } from "@/utils/openGesture";
import {
  gameRowActivation,
  isBackgroundRowClick,
  rowWheelOpen,
} from "@/components/common/gameOpen";
import { IconAction } from "@/components/common/IconAction";
import { useOpenDatabaseGame } from "@/components/common/useOpenDatabaseGame";
import { inlineFailureMessage } from "@/components/files/notifyError";
import { tauri } from "@/platform/tauri";
import { useDatabaseContentRevision } from "@/state/linkedCollections";
import type {
  DatabaseViewStore,
  ListDisplayMode,
  RecordsPerPageChoice,
} from "@/state/store/database";
import { foundDatabaseGame } from "@/utils/db";
import { DatabaseListFooter, DEFAULT_PAGE_SIZE } from "./DatabaseListFooter";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import { dateColumn, displayedRound, numericColumn, tableScrollAreaProps } from "./databaseColumns";
import { EditGameDataModal } from "./EditGameDataModal";
import { getAdjacentRecordId } from "./pageSelection";
import PlayerRatingCell from "./PlayerRatingCell";
import classes from "./styles.module.css";
import { useDeleteDatabaseGame } from "./useDeleteDatabaseGame";
import { useEditGameData } from "./useEditGameData";
import { useCrossTableGames, useTournamentGameList } from "./useTournamentGames";
import { TournamentCrossTable } from "./TournamentCrossTable";
import { tournamentLabel } from "./tournamentLabel";
import { useWindowedTableRows } from "./useWindowedTableRows";

const gameSortByAccessor: Record<string, GameSort> = {
  date: "date",
  round: "round",
  ply_count: "plyCount",
};

function TournamentCard({ tournament, file }: { tournament: Event; file: DatabaseHandle }) {
  const { t } = useTranslation();
  const store = useContext(DatabaseViewStateContext)!;
  const databaseTitle = useStore(store, (s) => s.database?.title)!;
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
  const crossTableOpen = useOpenDatabaseGame(async ({ id }: CrossTableGame) => ({
    game: foundDatabaseGame(await tauri.getDbGame(file, id, null)),
    database: file,
  }));
  const [mode, setMode] = useState<ListDisplayMode>("paged");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [sort, setSort] = useState<DataTableSortStatus<NormalizedGame>>({
    columnAccessor: "date",
    direction: "asc",
  });
  const { revision, unavailable } = useDatabaseContentRevision(file);
  const content = revision && !unavailable ? `${revision[0] ?? ""}:${revision[1]}` : null;

  const { list, settled, records, total } = useTournamentGameList({
    file,
    tournamentId: tournament.id,
    mode,
    page,
    pageSize,
    sort: gameSortByAccessor[String(sort.columnAccessor)] ?? "date",
    direction: sort.direction,
    content,
    shown: tournamentsTabShown && tournamentsActiveTab === "games",
  });
  const crossTable = useCrossTableGames({
    file,
    tournamentId: tournament.id,
    content,
    shown: tournamentsTabShown && tournamentsActiveTab === "leaderboard",
  });
  const { scrollViewportRef } = list;

  useEffect(() => {
    if (total === undefined) return;
    const lastPage = Math.max(1, Math.ceil(total / pageSize));
    setPage((currentPage) => Math.min(currentPage, lastPage));
  }, [pageSize, total]);

  const windowing = useWindowedTableRows({
    records,
    enabled: mode === "all",
    scrollViewportRef,
    resetKey: `${mode}:${String(sort.columnAccessor)}:${sort.direction}`,
  });

  const selectedGame = records.find((game) => game.id === selectedGameId);
  const { editTarget, openEditModal, closeEditModal } = useEditGameData({
    file,
    databaseTitle,
    selectedGame,
    isActive: tournamentsTabShown && tournamentsActiveTab === "games",
  });

  // After a delete the game that was above the deleted one is selected (else the new first game),
  // once the card shows the games re-read after the delete. Positions, not ids, carry over: a
  // linked collection renumbers its games when it is rebuilt. The re-read can land before the
  // delete returns (the command records its write first), so the pending reselect is state.
  const [reselectAfterDelete, setReselectAfterDelete] = useState<{
    index: number;
    staleRecords: NormalizedGame[];
  } | null>(null);
  const firstIndex = mode === "paged" ? (page - 1) * pageSize : 0;
  const deletion = useDeleteDatabaseGame({
    onDeleted: (_file, gameId) => {
      const row = records.findIndex((game) => game.id === gameId);
      if (row >= 0) {
        setReselectAfterDelete({
          index: Math.max(firstIndex + row - 1, 0),
          staleRecords: records,
        });
      }
    },
  });
  useEffect(() => {
    if (!reselectAfterDelete) return;
    // A failed re-read ends the wait; the selection stays as it was.
    if (list.error !== undefined) {
      setReselectAfterDelete(null);
      return;
    }
    if (!settled || records === reselectAfterDelete.staleRecords) return;
    const index = Math.max(Math.min(reselectAfterDelete.index, (total ?? 0) - 1), 0);
    const targetPage = Math.floor(index / pageSize) + 1;
    if (mode === "paged" && targetPage !== page) {
      // The game is on another page; its read brings this effect back.
      setPage(targetPage);
      return;
    }
    setReselectAfterDelete(null);
    setSelectedGameId(records[index - firstIndex]?.id);
  }, [firstIndex, list.error, mode, page, pageSize, records, reselectAfterDelete, settled, total]);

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
    const id = getAdjacentRecordId(records, game.id, event.key === "ArrowUp" ? -1 : 1);
    if (id === undefined) return;
    setSelectedGameId(id);
    focusRowId.current = id;
    const index = records.findIndex((candidate) => candidate.id === id);
    if (index >= 0) windowing.scrollToIndex(index);
  };

  const handleRecordsPerPageChange = (choice: RecordsPerPageChoice) => {
    setPage(1);
    if (choice === "all") {
      setMode("all");
      return;
    }
    setMode("paged");
    setPageSize(choice);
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
              <Tabs.Tab value="leaderboard">{t("Databases.Tournament.CrossTable")}</Tabs.Tab>
            </Tabs.List>
            <Tabs.Panel
              value="games"
              flex={1}
              style={{ overflow: "hidden", display: "flex", flexDirection: "column", minHeight: 0 }}
            >
              <Box style={{ flex: 1, minHeight: 0 }}>
                <DataTable<NormalizedGame>
                  height={mode === "all" ? "100%" : undefined}
                  fetching={list.isLoading || revision === null}
                  withTableBorder
                  highlightOnHover
                  scrollViewportRef={scrollViewportRef}
                  scrollAreaProps={tableScrollAreaProps}
                  records={windowing.visibleRecords}
                  rowFactory={windowing.rowFactory}
                  sortStatus={sort}
                  onSortStatusChange={setSort}
                  onScrollToBottom={mode === "all" ? list.loadMore : undefined}
                  onRowClick={({ record, event }) => {
                    if (isBackgroundRowClick(event)) void gameOpen.openInBackground(record);
                    else setSelectedGameId(record.id);
                  }}
                  customRowAttributes={(game) => {
                    const activation = gameRowActivation(game, gameOpen.activate);
                    return {
                      ...activation,
                      ...rowWheelOpen(() => void gameOpen.openInBackground(game)),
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
                            {...openControlProps(
                              () => void gameOpen.activate(game),
                              () => void gameOpen.openInBackground(game),
                            )}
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
                            onClick={() =>
                              deletion.requestDelete(game, { file, title: databaseTitle })
                            }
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
                  noRecordsText={
                    inlineFailureMessage(list.error, "database", t("Databases.LoadError.Title")) ??
                    t("Databases.Game.NoGamesFound")
                  }
                />
              </Box>
              <DatabaseListFooter
                mode={mode}
                page={page}
                recordsPerPage={pageSize}
                shownCount={records.length}
                totalRecords={total}
                isLoading={list.isLoading || revision === null}
                isLoadingMore={list.isLoadingMore}
                error={list.error}
                boundReachedWithMore={list.boundReachedWithMore}
                onPageChange={setPage}
                onRecordsPerPageChange={handleRecordsPerPageChange}
                onRetry={list.retry}
              />
            </Tabs.Panel>
            <Tabs.Panel
              value="leaderboard"
              flex={1}
              style={{ overflow: "hidden", display: "flex", flexDirection: "column", minHeight: 0 }}
            >
              <Box style={{ flex: 1, minHeight: 0 }}>
                <TournamentCrossTable
                  games={crossTable.games}
                  fetching={crossTable.isLoading || revision === null}
                  failure={inlineFailureMessage(
                    crossTable.error,
                    "database",
                    t("Databases.LoadError.Title"),
                  )}
                  resetKey={tournament.id}
                  onOpen={(game) => void crossTableOpen.activate(game)}
                  onOpenInBackground={(game) => void crossTableOpen.openInBackground(game)}
                />
              </Box>
            </Tabs.Panel>
          </Tabs>
        )}
      </Stack>
    </Paper>
  );
}

export default TournamentCard;
