import { Box, Collapse, Flex, Group, Indicator, InputWrapper, Select, Stack } from "@mantine/core";
import { DateInput } from "@mantine/dates";
import { Bookmark, EllipsisVertical, ScanSearch } from "lucide-react";
import dayjs from "dayjs";
import { useAtomValue } from "jotai";
import { DataTable } from "mantine-datatable";
import { useCallback, useContext, useMemo, useState } from "react";
import { useHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { GameSort, NormalizedGame, Outcome } from "@/bindings";
import { EloRangeSlider } from "@/components/common/EloRangeSlider";
import { IconAction } from "@/components/common/IconAction";
import { useOpenDatabaseGame } from "@/components/common/useOpenDatabaseGame";
import { lastOpenedAtom } from "@/state/atoms";
import { hasCommandModifier, keyMapAtom } from "@/state/keybinds";
import { lastOpenedDatabaseGame } from "@/state/lastOpened";
import { hasMoreOptionsGamesFilter } from "@/state/store/database";
import { databaseGameListSnapshot } from "@/utils/databaseGame";
import { query_games, sameDatabaseHandle } from "@/utils/db";
import { isHotkeySuppressed } from "@/utils/keyboardOwnership";
import { capabilityKey } from "@/utils/pathCapabilities";
import { DatabaseListFooter } from "./DatabaseListFooter";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import { dateColumn, displayedRound, numericColumn, truncatedTextColumn } from "./databaseColumns";
import { EditGameDataModal, type EditGameDataTarget } from "./EditGameDataModal";
import GameCard from "./GameCard";
import GridLayout from "./GridLayout";
import layoutClasses from "./GridLayout.module.css";
import { PlayerSearchInput } from "./PlayerSearchInput";
import PlayerRatingCell from "./PlayerRatingCell";
import { SideInput } from "./SideInput";
import { TournamentSearchInput } from "./TournamentSearchInput";
import sideInputClasses from "./SideInput.module.css";
import classes from "./styles.module.css";
import { useDatabaseListQuery } from "./useDatabaseListQuery";
import { useDatabaseListTable } from "./useDatabaseListTable";
import { useGamesLanding } from "./useGamesLanding";
import { usePositionSearchBoard } from "./usePositionSearchBoard";

const gameSortByAccessor = {
  id: "id",
  white: "white",
  black: "black",
  date: "date",
  result: "result",
  ply_count: "plyCount",
  event: "event",
  round: "round",
  site: "site",
} as const satisfies Partial<Record<keyof NormalizedGame, GameSort>>;
type GameSortAccessor = keyof typeof gameSortByAccessor;
const gameSortAccessors = Object.fromEntries(
  Object.entries(gameSortByAccessor).map(([accessor, sort]) => [sort, accessor]),
) as Partial<Record<GameSort, GameSortAccessor>>;

function isGameSortAccessor(accessor: string): accessor is GameSortAccessor {
  return Object.hasOwn(gameSortByAccessor, accessor);
}

function GameTable() {
  const { t } = useTranslation();
  const store = useContext(DatabaseViewStateContext)!;

  const file = useStore(store, (s) => s.database?.file)!;
  const databaseTitle = useStore(store, (s) => s.database?.title);
  const positionSearch = usePositionSearchBoard();
  const query = useStore(store, (s) => s.games.query);
  const listMode = useStore(store, (s) => s.games.listMode);
  const setQuery = useStore(store, (s) => s.setGamesQuery);
  const setRecordsPerPage = useStore(store, (s) => s.setGamesRecordsPerPage);
  const openedSettings = useStore(store, (s) => s.games.isFilterExpanded);
  const toggleOpenedSettings = useStore(store, (s) => s.toggleGamesOpenedSettings);
  const hiddenFilterSet = !openedSettings && hasMoreOptionsGamesFilter(query);

  const selectedGameId = useStore(store, (s) => s.games.selectedGameId);
  const setSelectedGameId = useStore(store, (s) => s.setGamesSelectedGameId);
  const generation = useStore(store, (s) => s.database?.collection?.generation);
  const isActive = useStore(store, (s) => s.activeTab === "games");

  const list = useDatabaseListQuery({
    kind: "games",
    file,
    query,
    mode: listMode,
    generation,
    fetchPage: query_games,
  });

  const game = list.records.find((row) => row.id === selectedGameId);
  const [editTarget, setEditTarget] = useState<EditGameDataTarget | null>(null);
  const keyMap = useAtomValue(keyMapAtom);
  const openEditModal = useCallback(
    (targetGame: NormalizedGame | undefined) => {
      if (!targetGame || targetGame.linked) return;
      setEditTarget({ file, gameId: targetGame.id });
    },
    [file],
  );
  const editGameDataKeys = keyMap.EDIT_GAME_DATA.keys;
  const editKeysAreCommand = hasCommandModifier(editGameDataKeys);
  useHotkeys(
    editGameDataKeys,
    (event) => {
      if (event.repeat) return;
      openEditModal(game);
    },
    {
      enabled: isActive && Boolean(game) && !game?.linked && editTarget === null,
      enableOnFormTags: editKeysAreCommand,
      enableOnContentEditable: editKeysAreCommand,
      ignoreEventWhen: (event) => event.defaultPrevented || isHotkeySuppressed(event, null),
      preventDefault: true,
    },
    [editTarget, game, isActive, openEditModal],
  );
  const gameOpen = useOpenDatabaseGame(
    (record: NormalizedGame) => ({
      game: record,
      database: file,
      list: databaseGameListSnapshot({
        query,
        listMode: list.recordsMode,
        records: list.records,
        count: list.count,
        gameId: record.id,
      }),
    }),
    { fromPreview: true },
  );

  useGamesLanding(file, store);
  const lastOpened = useAtomValue(lastOpenedAtom);
  const fileKey = capabilityKey(file);
  const lastOpenedGameId = useMemo(
    () => lastOpenedDatabaseGame(lastOpened, fileKey),
    [lastOpened, fileKey],
  );

  const { tableProps, footerProps } = useDatabaseListTable({
    list,
    isActive,
    query,
    setQuery,
    setRecordsPerPage,
    selectedId: selectedGameId,
    setSelectedId: setSelectedGameId,
    sortAccessor: (sort) => gameSortAccessors[sort ?? "id"] ?? "id",
    sortOf: (accessor) => (isGameSortAccessor(accessor) ? gameSortByAccessor[accessor] : undefined),
    emptyText: t("Databases.Game.NoGamesFound"),
    activate: gameOpen.activate,
  });

  return (
    <GridLayout
      search={
        <Flex style={{ gap: 20 }} className={layoutClasses.searchRow}>
          <Box
            style={{ flexGrow: 1 }}
            className={`${layoutClasses.searchFields} ${sideInputClasses.fields}`}
          >
            <Group grow>
              <PlayerSearchInput
                value={query?.player1 ?? undefined}
                setValue={(value) => setQuery({ ...query, player1: value })}
                rightSection={
                  <SideInput
                    sides={query.sides!}
                    setSides={(value) => setQuery({ ...query, sides: value })}
                    role="player"
                  />
                }
                label={t("Board.Database.Local.Player")}
                file={file}
              />
              <PlayerSearchInput
                value={query?.player2 ?? undefined}
                setValue={(value) => setQuery({ ...query, player2: value })}
                rightSection={
                  <SideInput
                    sides={query.sides!}
                    setSides={(value) => setQuery({ ...query, sides: value })}
                    role="opponent"
                  />
                }
                label={t("Board.Database.Local.Opponent")}
                file={file}
              />
            </Group>
            <Collapse in={openedSettings} mx={10}>
              <Stack mt="md">
                <Group grow>
                  <InputWrapper label="ELO">
                    <EloRangeSlider
                      value={query.range1}
                      onCommit={(value) => setQuery({ ...query, range1: value })}
                    />
                  </InputWrapper>

                  <InputWrapper label="ELO">
                    <EloRangeSlider
                      value={query.range2}
                      onCommit={(value) => setQuery({ ...query, range2: value })}
                    />
                  </InputWrapper>
                </Group>
                <Select
                  label={t("Board.Database.Local.Result")}
                  value={query.outcome}
                  onChange={(value) =>
                    setQuery({
                      ...query,
                      outcome: (value as Outcome | null) ?? undefined,
                    })
                  }
                  clearable
                  placeholder={t("Common.PickValue")}
                  data={[
                    { label: t("Board.Analysis.Tablebase.WhiteWins"), value: "1-0" },
                    { label: t("Board.Analysis.Tablebase.BlackWins"), value: "0-1" },
                    { label: t("Board.Analysis.Tablebase.Draw"), value: "1/2-1/2" },
                  ]}
                />
                <TournamentSearchInput
                  value={query.tournamentId ?? undefined}
                  setValue={(value) => setQuery({ ...query, tournamentId: value })}
                  file={file}
                />
                <Group>
                  <DateInput
                    label={t("Common.From")}
                    placeholder={t("Common.StartDate")}
                    clearable
                    valueFormat="YYYY-MM-DD"
                    value={query.startDate ? dayjs(query.startDate, "YYYY.MM.DD").toDate() : null}
                    onChange={(value) =>
                      setQuery({
                        ...query,
                        startDate: value ? dayjs(value).format("YYYY.MM.DD") : undefined,
                      })
                    }
                  />
                  <DateInput
                    label={t("Common.To")}
                    placeholder={t("Common.EndDate")}
                    clearable
                    valueFormat="YYYY-MM-DD"
                    value={query.endDate ? dayjs(query.endDate, "YYYY.MM.DD").toDate() : null}
                    onChange={(value) =>
                      setQuery({
                        ...query,
                        endDate: value ? dayjs(value).format("YYYY.MM.DD") : undefined,
                      })
                    }
                  />
                </Group>
              </Stack>
            </Collapse>
          </Box>
          <Group gap={4} wrap="nowrap" align="flex-start" style={{ flexGrow: 0 }}>
            <IconAction
              label={t("Databases.Game.SearchByPosition")}
              pending={positionSearch.pending}
              onClick={() =>
                void positionSearch.open(
                  file,
                  databaseTitle || t("Databases.Game.SearchByPosition"),
                )
              }
            >
              <ScanSearch size="1rem" />
            </IconAction>
            <Indicator disabled={!hiddenFilterSet} size={8} offset={4}>
              <IconAction
                label={
                  hiddenFilterSet
                    ? t("Databases.Game.MoreOptionsFiltersSet")
                    : t("Common.MoreOptions")
                }
                pressed={openedSettings}
                onClick={() => toggleOpenedSettings()}
              >
                <EllipsisVertical size="1rem" />
              </IconAction>
            </Indicator>
          </Group>
        </Flex>
      }
      table={
        <>
          <Box className={layoutClasses.tableViewport}>
            <DataTable<NormalizedGame>
              {...tableProps}
              rowClassName={(record) =>
                [
                  tableProps.rowClassName(record),
                  record.id === lastOpenedGameId && classes.lastOpened,
                ]
                  .filter(Boolean)
                  .join(" ")
              }
              columns={[
                {
                  ...numericColumn,
                  accessor: "id",
                  title: t("Databases.Game.Number"),
                  sortable: true,
                  render: ({ id }) =>
                    id === lastOpenedGameId ? (
                      <span className={classes.lastOpenedNumber}>
                        <Bookmark
                          size="0.875rem"
                          className={classes.lastOpenedIcon}
                          aria-label={t("Databases.Game.LastOpened")}
                          role="img"
                        />
                        {id}
                      </span>
                    ) : (
                      id
                    ),
                },
                {
                  accessor: "white",
                  title: t("Fen.White"),
                  sortable: true,
                  render: ({ white, white_elo }) => (
                    <PlayerRatingCell name={white} elo={white_elo} />
                  ),
                },
                {
                  accessor: "black",
                  title: t("Fen.Black"),
                  sortable: true,
                  render: ({ black, black_elo }) => (
                    <PlayerRatingCell name={black} elo={black_elo} />
                  ),
                },
                { ...dateColumn, accessor: "date", title: t("Common.Date"), sortable: true },
                {
                  accessor: "result",
                  title: t("Board.Database.Local.Result"),
                  sortable: true,
                  render: ({ result }) => result?.replaceAll("1/2", "½"),
                },
                {
                  ...numericColumn,
                  accessor: "ply_count",
                  title: t("Databases.Game.Plies"),
                  sortable: true,
                },
                {
                  ...truncatedTextColumn<NormalizedGame>((game) => game.event),
                  accessor: "event",
                  title: t("Databases.Game.Event"),
                  sortable: true,
                },
                {
                  ...dateColumn,
                  accessor: "round",
                  title: t("GameInfo.Round"),
                  sortable: true,
                  render: ({ round }) => displayedRound(round),
                },
                {
                  ...truncatedTextColumn<NormalizedGame>((game) => game.site),
                  accessor: "site",
                  title: t("Databases.Game.Site"),
                  sortable: true,
                },
              ]}
            />
          </Box>
          <DatabaseListFooter {...footerProps} />
        </>
      }
      preview={
        <>
          <EditGameDataModal target={editTarget} onClose={() => setEditTarget(null)} />
          <GameCard
            game={game}
            file={file}
            onOpen={gameOpen.activate}
            onEdit={openEditModal}
            pending={gameOpen.pending}
            onDeleted={(deletedFile) => {
              if (sameDatabaseHandle(store.getState().database?.file, deletedFile)) {
                // A refused clear is harmless because the deleted ID matches no remaining row.
                setSelectedGameId(undefined);
              }
            }}
          />
        </>
      }
    />
  );
}

export default GameTable;
