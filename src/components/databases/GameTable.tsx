import {
  Box,
  Button,
  Collapse,
  Flex,
  Group,
  Indicator,
  InputWrapper,
  Progress,
  Select,
  Stack,
  Text,
  TextInput,
} from "@mantine/core";
import { Bookmark, EllipsisVertical, ScanSearch } from "lucide-react";
import { useSetAtom } from "jotai";
import { DataTable } from "mantine-datatable";
import { useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import { useStore } from "zustand";
import type { DatabaseHandle, GameSort, NormalizedGame, Outcome } from "@/bindings";
import { EloRangeSlider } from "@/components/common/EloRangeSlider";
import { IconAction } from "@/components/common/IconAction";
import { PgnDateFilterInput } from "@/components/common/PgnDateFilterInput";
import { attachPointerDrag } from "@/components/common/pointerDrag";
import { useOpenDatabaseGame } from "@/components/common/useOpenDatabaseGame";
import { databaseDropAt, setDropHighlight } from "@/components/library/dropTargets";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import { tauri } from "@/platform/tauri";
import { databaseConversionRefreshFailedAtom, databaseConversionStateAtom } from "@/state/atoms";
import {
  hasMoreOptionsGamesFilter,
  recordGameOpenedFrom,
  requestGamesReveal,
} from "@/state/store/database";
import { databaseGameListSnapshot } from "@/utils/databaseGame";
import { databaseHandleKey, query_games, sameDatabaseHandle } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import { timeControlLabel } from "@/utils/timeControl";
import { DatabaseListFooter } from "./DatabaseListFooter";
import { CopyGamesModal, GamesDropPanel } from "./CopyGamesModal";
import { runPgnExport } from "./databaseMutation";
import { copyGamesToDatabase } from "./gameSelectionActions";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import {
  dateColumn,
  displayedResult,
  displayedRound,
  numericColumn,
  timeControlCell,
  truncatedTextColumn,
} from "./databaseColumns";
import { EditGameDataModal } from "./EditGameDataModal";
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
import { useEditGameData } from "./useEditGameData";
import { useGameSelection } from "./useGameSelection";
import { useGamesReveal, useLastOpenedMark } from "./useGamesReveal";
import { GameSelectionBar } from "./GameSelectionBar";
import selectionClasses from "./GameSelection.module.css";
import { usePositionSearchBoard } from "./usePositionSearchBoard";
import { GamePatternChips, GamePatternMenu } from "./GamePatternMenu";
import { GamePatternEditor } from "./GamePatternEditor";
import { useGamePatternIndex } from "./useGamePatternIndex";
import { TextFilterInput } from "./TextFilterInput";
import { ecoBounds } from "@/state/gamePatterns";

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
  time_control: "timeControl",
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

  const tabId = useStore(store, (s) => s.id);
  const file = useStore(store, (s) => s.database?.file)!;
  const databaseTitle = useStore(store, (s) => s.database?.title)!;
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
  // Over-the-board databases rarely state time controls and keep the width; a list sorted by the
  // column keeps it, even on a page of games without one.
  const listStatesTimeControl = list.records.some(
    (row) => timeControlLabel(row.time_control, t) !== null,
  );
  // Without an answer (a page loading, a refresh after a write) the list has no rows to go by: the
  // column waits for them instead of blinking.
  const [timeControlListed, setTimeControlListed] = useState(listStatesTimeControl);
  if (list.hasData && timeControlListed !== listStatesTimeControl) {
    setTimeControlListed(listStatesTimeControl);
  }
  const showTimeControl = query.options?.sort === "timeControl" || timeControlListed;
  const { editTarget, openEditModal, closeEditModal } = useEditGameData({
    file,
    databaseTitle,
    selectedGame: game,
    isActive,
  });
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
    // Closing that board returns to this tab, marking the game it shows then.
    { fromPreview: true, onOpened: (board) => recordGameOpenedFrom(tabId, board) },
  );

  const lastOpenedGameId = useLastOpenedMark(tabId, file);

  const activePresets = query.patterns ?? [];
  const [patternEditorOpen, setPatternEditorOpen] = useState(false);
  const patternIndex = useGamePatternIndex({
    file,
    presetsActive: activePresets.length > 0,
    // A first filtered read of a large database computes every game's value and can take minutes;
    // once the values are stored, the same read answers at once.
    onStored: () => {
      if (list.isLoading || list.isValidating) list.reload();
    },
  });
  // ECO bounds are typed as drafts and enter the query only as complete codes.
  const [ecoFromDraft, setEcoFromDraft] = useState(query.ecoFrom ?? "");
  const [ecoToDraft, setEcoToDraft] = useState(query.ecoTo ?? "");
  useEffect(() => {
    setEcoFromDraft(query.ecoFrom ?? "");
    setEcoToDraft(query.ecoTo ?? "");
  }, [query.ecoFrom, query.ecoTo]);
  const commitEco = () => {
    const bounds = ecoBounds(ecoFromDraft, ecoToDraft);
    setEcoFromDraft(bounds.ecoFrom ?? "");
    setEcoToDraft(bounds.ecoTo ?? "");
    if (bounds.ecoFrom !== query.ecoFrom || bounds.ecoTo !== query.ecoTo) {
      setQuery({ ...query, ecoFrom: bounds.ecoFrom, ecoTo: bounds.ecoTo });
    }
  };

  const selection = useGameSelection({
    tabId,
    file,
    query,
    listMode,
    records: list.records,
    count: list.count,
    selectedGameId,
    setSelectedGameId,
    isActive,
  });
  const { cache, mutate } = useSWRConfig();
  const setConversionState = useSetAtom(databaseConversionStateAtom);
  const setRefreshFailed = useSetAtom(databaseConversionRefreshFailedAtom);
  const [copyOpen, setCopyOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  /** The count a running drag carries (null: every result, count unknown); undefined: no drag. */
  const [dragging, setDragging] = useState<number | null | undefined>(undefined);
  const copyTo = (
    selected: ReturnType<typeof selection.native>,
    target: Parameters<typeof copyGamesToDatabase>[0]["target"],
    source: DatabaseHandle = file,
  ) => {
    if (!selected) return;
    void copyGamesToDatabase({
      source,
      selection: selected,
      target,
      refresh: () => publishDatabaseList(mutate),
      cache,
      mutate,
      setConversionState,
      setRefreshFailed,
      t,
    });
  };
  const exportSelection = () => {
    const selected = selection.native();
    if (!selected) return;
    void runPgnExport({
      issueDestination: () => tauri.issuePgnExportDestination(null),
      write: (destination) => tauri.exportToPgn(file, destination, selected),
      notifyTitle: t("Databases.Selection.ExportFailed"),
      setLoading: setExporting,
    });
  };

  // Dragging rows: the selection when the row is selected, else that one game. The databases it
  // can be dropped on are shown at the right edge for as long as the drag lasts.
  const viewport = useRef<HTMLDivElement>(null);
  // What the drag reads at its start and its release; refreshed on every render, so a drag
  // started after a switch to another database copies from that one.
  const dragState = useRef({ selection, file, copyTo, t });
  dragState.current = { selection, file, copyTo, t };
  useEffect(() => {
    const root = viewport.current;
    if (!root) return;
    return attachPointerDrag(root, (_event, target) => {
      const row = target.closest<HTMLElement>("tr[data-record-id]");
      if (!row || !root.contains(row)) return null;
      const { selection: current, file: source, t: translate } = dragState.current;
      const carried = current.dragged(Number(row.dataset.recordId));
      const payload = { kind: "databaseGames" as const, sourceKey: databaseHandleKey(source) };
      const preview = document.createElement("div");
      preview.className = selectionClasses.dragPreview;
      preview.textContent =
        carried.count === null
          ? translate("Databases.Selection.AllSelected")
          : translate("Databases.Selection.Count", { count: carried.count });
      return {
        preview,
        activate: () => setDragging(carried.count),
        move: (x, y) =>
          setDropHighlight(databaseDropAt(payload, x, y, root.ownerDocument)?.element ?? null),
        drop: (x, y) => {
          const hit = databaseDropAt(payload, x, y, root.ownerDocument);
          if (hit)
            dragState.current.copyTo(
              carried.selection,
              { file: hit.target.database, title: hit.target.title },
              source,
            );
        },
        end: () => {
          setDropHighlight(null);
          setDragging(undefined);
        },
      };
    });
  }, []);

  const { tableProps, footerProps, revealRow } = useDatabaseListTable({
    list,
    isActive,
    query,
    setQuery,
    setRecordsPerPage,
    selectedId: selectedGameId,
    setSelectedId: setSelectedGameId,
    sortAccessor: (sort) => gameSortAccessors[sort ?? "id"] ?? "id",
    sortOf: (accessor) => (isGameSortAccessor(accessor) ? gameSortByAccessor[accessor] : undefined),
    emptyText: query.annotator
      ? t("Databases.Game.NoAnnotatorGames")
      : t("Databases.Game.NoGamesFound"),
    activate: gameOpen.activate,
    openInBackground: gameOpen.openInBackground,
    multiSelect: selection,
  });
  useGamesReveal({ file, store, list, isActive, revealRow });

  // A delete brings the game that was above the deleted one into view and selects it, by place
  // (a linked collection renumbers its games on rebuild), once the list re-read after it.
  const deletedPlace = useRef<number | null>(null);
  const placeInList = (gameId: number) => {
    const row = list.records.findIndex((record) => record.id === gameId);
    if (row < 0) return null;
    if (list.recordsMode === "all") return row;
    const options = query.options;
    return ((options?.page ?? 1) - 1) * (options?.pageSize ?? 0) + row;
  };

  return (
    <GridLayout
      search={
        <>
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
                  isField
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
                  isField
                />
              </Group>
            </Box>
            <Group
              gap={4}
              wrap="nowrap"
              align="center"
              style={{ flexGrow: 0, alignSelf: "flex-end", height: "2.25rem" }}
            >
              <GamePatternMenu
                active={activePresets}
                customActive={query.customPattern != null}
                onToggle={(preset) =>
                  setQuery({
                    ...query,
                    patterns: activePresets.includes(preset)
                      ? activePresets.filter((entry) => entry !== preset)
                      : [...activePresets, preset],
                  })
                }
                onCustom={() => setPatternEditorOpen(true)}
              />
              <GamePatternEditor
                opened={patternEditorOpen}
                value={query.customPattern}
                onApply={(pattern) => setQuery({ ...query, customPattern: pattern })}
                onClear={() => setQuery({ ...query, customPattern: undefined })}
                onClose={() => setPatternEditorOpen(false)}
              />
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
          <GamePatternChips
            active={activePresets}
            customActive={query.customPattern != null}
            onRemove={(preset) =>
              setQuery({
                ...query,
                patterns: activePresets.filter((entry) => entry !== preset),
              })
            }
            onRemoveCustom={() => setQuery({ ...query, customPattern: undefined })}
          />
          {patternIndex.state.kind === "running" && (
            <Group gap="xs" mt="xs" wrap="nowrap" aria-live="polite">
              <Text size="xs" c="dimmed" style={{ flexShrink: 0 }}>
                {t("Databases.Patterns.Indexing")}
              </Text>
              <Progress
                size="sm"
                style={{ flex: 1 }}
                // Full and animated until the run reports its first figure.
                value={patternIndex.state.progress || 100}
                animated={!patternIndex.state.progress}
                aria-label={t("Databases.Patterns.Indexing")}
              />
              <Button
                size="compact-xs"
                variant="subtle"
                loading={patternIndex.state.cancelPending}
                onClick={patternIndex.cancel}
              >
                {t("Common.Cancel")}
              </Button>
            </Group>
          )}
          {patternIndex.state.kind === "failed" && (
            <Text size="xs" c="danger" mt="xs">
              {t("Databases.Patterns.IndexFailed")}
            </Text>
          )}
          <Collapse in={openedSettings} mx={10}>
            <Stack mt="md">
              {/* Both headings read ELO; range1 follows the player and range2 the opponent. */}
              <Group grow>
                <InputWrapper
                  label="ELO"
                  labelElement="div"
                  role="group"
                  aria-label={t("Board.Database.Local.Player")}
                >
                  <EloRangeSlider
                    thumbFromLabel={t("Board.Database.Local.Elo.Min")}
                    thumbToLabel={t("Board.Database.Local.Elo.Max")}
                    value={query.range1}
                    onCommit={(value) => setQuery({ ...query, range1: value })}
                  />
                </InputWrapper>

                <InputWrapper
                  label="ELO"
                  labelElement="div"
                  role="group"
                  aria-label={t("Board.Database.Local.Opponent")}
                >
                  <EloRangeSlider
                    thumbFromLabel={t("Board.Database.Local.Elo.Min")}
                    thumbToLabel={t("Board.Database.Local.Elo.Max")}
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
              <Group grow>
                <TextFilterInput
                  label={t("Databases.Game.CommentContains")}
                  value={query.comment}
                  onCommit={(comment) => setQuery({ ...query, comment })}
                />
                <TextFilterInput
                  label={t("Databases.Game.Annotator")}
                  value={query.annotator}
                  onCommit={(annotator) => setQuery({ ...query, annotator })}
                  // The native filter splits the name at spaces and commas.
                  isFilter={(text) => /[^\s,]/.test(text)}
                />
              </Group>
              <Group>
                <TextInput
                  label={t("Databases.Patterns.EcoFrom")}
                  maxLength={3}
                  w="7rem"
                  value={ecoFromDraft}
                  onChange={(event) => setEcoFromDraft(event.currentTarget.value)}
                  onBlur={commitEco}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commitEco();
                  }}
                />
                <TextInput
                  label={t("Databases.Patterns.EcoTo")}
                  maxLength={3}
                  w="7rem"
                  value={ecoToDraft}
                  onChange={(event) => setEcoToDraft(event.currentTarget.value)}
                  onBlur={commitEco}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") commitEco();
                  }}
                />
              </Group>
              <Group>
                <PgnDateFilterInput
                  label={t("Common.From")}
                  placeholder={t("Common.StartDate")}
                  value={query.startDate}
                  onChange={(startDate) => setQuery({ ...query, startDate })}
                />
                <PgnDateFilterInput
                  label={t("Common.To")}
                  placeholder={t("Common.EndDate")}
                  value={query.endDate}
                  onChange={(endDate) => setQuery({ ...query, endDate })}
                />
              </Group>
            </Stack>
          </Collapse>
        </>
      }
      table={
        <>
          {selection.multiple && (
            <GameSelectionBar
              count={selection.selectedCount}
              exporting={exporting}
              onExport={exportSelection}
              onCopy={() => setCopyOpen(true)}
              onClear={selection.clear}
            />
          )}
          <CopyGamesModal
            opened={copyOpen}
            source={file}
            count={selection.selectedCount}
            onClose={() => setCopyOpen(false)}
            onPick={(target) => {
              setCopyOpen(false);
              copyTo(selection.native(), target);
            }}
          />
          {dragging !== undefined && <GamesDropPanel source={file} count={dragging} />}
          <Box ref={viewport} className={layoutClasses.tableViewport}>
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
                  render: ({ result }) => displayedResult(result),
                },
                {
                  accessor: "time_control",
                  title: t("Databases.Game.Time"),
                  sortable: true,
                  hidden: !showTimeControl,
                  render: ({ time_control }) => timeControlCell(timeControlLabel(time_control, t)),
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
          <EditGameDataModal
            target={editTarget}
            onClose={closeEditModal}
            onSavedRefreshed={(saved) => {
              if (!sameDatabaseHandle(store.getState().database?.file, saved.file)) return;
              requestGamesReveal({
                tabId,
                database: capabilityKey(saved.file),
                target: { kind: "game", id: saved.gameId },
                select: true,
              });
            }}
          />
          <GameCard
            game={game}
            file={file}
            databaseTitle={databaseTitle}
            onOpen={gameOpen.activate}
            onOpenInBackground={gameOpen.openInBackground}
            onEdit={openEditModal}
            pending={gameOpen.pending}
            onDeleted={(deletedFile, gameId) => {
              if (sameDatabaseHandle(store.getState().database?.file, deletedFile)) {
                deletedPlace.current = placeInList(gameId);
                // Without a multi-selection, a Ctrl- or Shift-click starts from the selected row:
                // the game above, once the reveal after the refresh selects it.
                selection.clear();
                setSelectedGameId(undefined, "failOpen");
              }
            }}
            onDeleteRefreshed={(deletedFile) => {
              const place = deletedPlace.current;
              deletedPlace.current = null;
              if (
                place === null ||
                !sameDatabaseHandle(store.getState().database?.file, deletedFile)
              )
                return;
              requestGamesReveal({
                tabId,
                database: capabilityKey(deletedFile),
                target: { kind: "index", index: Math.max(place - 1, 0) },
                select: true,
              });
            }}
          />
        </>
      }
    />
  );
}

export default GameTable;
