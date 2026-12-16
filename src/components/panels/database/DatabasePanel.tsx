import { useTabAtom, useOwnerTab } from "@/state/tabScope";
import { tauri } from "@/platform/tauri";
import { Alert, Box, Flex, Group, Menu, SegmentedControl, Select, Text } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { Link } from "@tanstack/react-router";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { ChevronDown, Diff, Plus, Settings, Trash2, X } from "lucide-react";
import {
  type CSSProperties,
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { useDragResize } from "@/hooks/useDragResize";
import { useMeasuredElementSize } from "@/hooks/useMeasuredElementSize";
import { useRootFontPx } from "@/hooks/useRootFontPx";
import { useStore } from "zustand";
import type {
  DatabaseHandle,
  ExplorerBook,
  NormalizedGame,
  OpeningBookHandle,
  Player,
} from "@/bindings";
import { runUnlessCancelled } from "@/components/files/notifyError";
import { PanelAreaChromeContext } from "@/components/boards/PanelArea";
import { IconAction } from "@/components/common/IconAction";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import {
  comparisonDbAtom,
  dbTypeFamily,
  DEFAULT_EXPLORER_STATS_HEIGHT_REM,
  EXPLORER_DIVIDER_HEIGHT_PX,
  explorerBooksAtom,
  explorerComparisonParAtom,
  explorerGamesCollapsedAtom,
  explorerGamesSourceFamily,
  explorerHeaderCollapsedAtom,
  explorerRevealAtom,
  explorerSortFamily,
  explorerStatsHeightAtom,
  explorerStatsSplitRange,
  type ExplorerColumnId,
  type ExplorerFurtherColumn,
  type ExplorerGamesSourceRole,
  type ExplorerOnlineSource,
  isDatabaseComparisonSource,
  isPlayersComparisonSource,
  localOptionsFamily,
  MIN_EXPLORER_GAMES_HEIGHT_REM,
  MIN_EXPLORER_STATS_HEIGHT_REM,
  pinnedExplorerComparisonFamily,
  pinnedExplorerDatabaseFamily,
  pinnedExplorerFurtherColumnsFamily,
  lichessOptionsAtom,
  masterOptionsAtom,
  referenceDbAtom,
  removeExplorerBookAtom,
  replaceExplorerDatabaseAtom,
  sessionsAtom,
} from "@/state/atoms";
import { explorerBookKey, MAX_EXPLORER_BOOKS, withExplorerBook } from "@/state/explorerBooks";
import { roundRem } from "@/state/remPreference";
import { databaseHandleFromKey, databaseHandleKey, type Opening } from "@/utils/db";
import { databaseDisplayName } from "@/components/databases/databaseLookup";
import { turnFromFen } from "@/utils/chessops";
import {
  type PlayerDatabaseStatus,
  type PlayerEntry,
  type PlayersComparison,
  playerResultFilter,
  withoutPlayer,
  withPlayerAdded,
  withPlayerSelected,
  withSelectedPlayerChanged,
} from "@/state/explorerPlayers";
import { MAX_SHOWN_PLAYERS, playerIdentity } from "@/utils/pathCapabilities";
import classes from "./DatabasePanel.module.css";
import {
  addFurtherColumn,
  comparisonState,
  furtherColumnChoices,
  pinnedReferenceState,
  playerDatabaseStatus,
  shownFirstSource,
  shownFurtherColumns,
} from "./explorerComparison";
import ExplorerSourceHeader, { ExplorerSourceCaption } from "./ExplorerSourceHeader";
import FindPlayerPopover from "./FindPlayerPopover";
import { PlayerTabButtons, PlayerTabStrip, playerResultLabel, playerTabLabel } from "./PlayerTabs";
import {
  lichessFiltersActive,
  localFilterButtonLabel,
  localFilterSummary,
  masterFiltersActive,
} from "./filterSummary";
import GamesTable from "./GamesTable";
import NoDatabaseWarning from "./NoDatabaseWarning";
import OpeningsTable from "./OpeningsTable";
import LichessOptionsPanel from "./options/LichessOptionsPanel";
import LocalFiltersForm from "./options/LocalFiltersForm";
import TimeClassToggles from "./options/TimeClassToggles";
import { type ExplorerFilters, isDefaultExplorerFilters } from "@/state/explorerFilters";
import { useCollectionCurrency } from "@/state/linkedCollections";
import { failureUnlessCancelled } from "@/platform/errors";
import MasterOptionsPanel from "./options/MastersOptionsPanel";
import {
  headerActionsPlacement,
  headerActionsReserveRem,
  sourcesStacked,
} from "./headerActionsFit";
import PositionSearchControl from "./PositionSearchControl";
import { useBookExplorer } from "./useBookExplorer";
import { useExplorerFilters } from "./useExplorerFilters";
import { usePlayerName } from "./usePlayerName";
import SearchIndexNotice from "./SearchIndexNotice";
import { useLocalExplorer } from "./useLocalExplorer";
import { type OnlineExplorerResult, useOnlineExplorer } from "./useOnlineExplorer";

export type { LocalOptions } from "@/utils/db";

type OpeningData = {
  openings: Opening[];
  /**
   * Every game that reached the position, when the source reports it apart from its move rows.
   * The online explorers list only their most common continuations and no row for games that
   * ended in the position, so their move rows undercount it.
   */
  total?: Opening;
  games: NormalizedGame[];
  gameFailures?: OnlineExplorerResult["gameFailures"];
};

type SelectItem = { value: string; label: string; disabled?: boolean };
type SelectGroup = { group: string; items: SelectItem[] };

const ONLINE_SOURCES: readonly ExplorerOnlineSource[] = ["lch_all", "lch_master"];

function isOnlineSource(value: string | null): value is ExplorerOnlineSource {
  return value === "lch_all" || value === "lch_master";
}

/** The source lists' values for the added books, and for the entry that adds one. */
const BOOK_VALUE_PREFIX = "book:";
const ADD_BOOK_VALUE = "add-book";
const bookValue = (book: ExplorerBook) => `${BOOK_VALUE_PREFIX}${explorerBookKey(book)}`;

/** The height of the sources' size "sm" select, so a titled source lines up with a selectable one. */
const SOURCE_SELECT_HEIGHT = 36;
/**
 * The cap on the open source list: room for a handful of databases plus the two Lichess sources
 * below them, which Mantine's 220 px default cut off; a longer list still scrolls.
 */
const SOURCE_LIST_MAX_HEIGHT = 420;
const KEY_STEP_REM = 1;

/** Follows a linked collection that publishes a new database in place of `selected`. */
function useCollectionDatabase(
  selected: DatabaseHandle | null,
  replaced: (from: DatabaseHandle, to: DatabaseHandle) => void,
) {
  const currency = useCollectionCurrency(selected);
  const current = currency.collection?.database;
  useEffect(() => {
    if (current && selected && databaseHandleKey(current) !== databaseHandleKey(selected)) {
      replaced(selected, current);
    }
  }, [current, selected, replaced]);
  return currency;
}

/** Follows the collection of one player tab's database; renders nothing. */
function FollowCollection({
  database,
  replaced,
}: {
  database: DatabaseHandle;
  replaced: (from: DatabaseHandle, to: DatabaseHandle) => void;
}) {
  useCollectionDatabase(database, replaced);
  return null;
}

function failedGameLabels(failures: OnlineExplorerResult["gameFailures"]): string {
  return (
    failures
      ?.map(({ item }) => {
        const names = [item.white.name.trim(), item.black.name.trim()].filter(Boolean);
        return names.join(" - ") || item.id;
      })
      .join(", ") ?? ""
  );
}

function DatabasePanel() {
  const { t } = useTranslation();

  const store = useContext(TreeStateContext)!;
  const fen = useStore(store, (s) => s.currentNode().fen);
  const [referenceDatabase, setReferenceDatabase] = useAtom(referenceDbAtom);
  const [pinnedDatabase, setPinnedDatabase] = useAtom(useTabAtom(pinnedExplorerDatabaseFamily));
  const selectedDatabase = pinnedDatabase ?? referenceDatabase;
  const replaceExplorerDatabase = useSetAtom(replaceExplorerDatabaseAtom);
  const pinned = pinnedDatabase !== null;
  const replaceStored = useCallback(
    (from: DatabaseHandle, to: DatabaseHandle) => replaceExplorerDatabase({ from, to }),
    [replaceExplorerDatabase],
  );
  // A pin is the tab's own choice; every other choice is stored and follows the replacement.
  const replacePrimary = useCallback(
    (from: DatabaseHandle, to: DatabaseHandle) =>
      pinned ? setPinnedDatabase(to) : replaceExplorerDatabase({ from, to }),
    [pinned, setPinnedDatabase, replaceExplorerDatabase],
  );
  useCollectionDatabase(selectedDatabase, replacePrimary);
  const [storedComparison, setStoredComparison] = useAtom(comparisonDbAtom);
  // A pinned tab's second column is the tab's own; the app-wide choice is not its concern.
  const [pinnedComparison, setPinnedComparison] = useAtom(
    useTabAtom(pinnedExplorerComparisonFamily),
  );
  const [furtherColumns, setFurtherColumns] = useAtom(
    useTabAtom(pinnedExplorerFurtherColumnsFamily),
  );
  const removeComparison = () => (pinned ? setPinnedComparison(null) : setStoredComparison(null));
  const sessions = useAtomValue(sessionsAtom);
  const [debouncedFen] = useDebouncedValue(fen, 50);
  const lichessOptions = useAtomValue(lichessOptionsAtom);
  const masterOptions = useAtomValue(masterOptionsAtom);
  const setLocalOptions = useSetAtom(useTabAtom(localOptionsFamily));
  const [storedFirstSource, setFirstSource] = useAtom(useTabAtom(dbTypeFamily));
  const [books, setBooks] = useAtom(explorerBooksAtom);
  const removeBook = useSetAtom(removeExplorerBookAtom);
  const first = shownFirstSource({ stored: storedFirstSource, books, pinned });
  const firstBook = first.kind === "book" ? first.book : null;
  const explorerHandle = sessions.find((session) => session.lichess?.handle)?.lichess?.handle;

  const { data: databases, error: databasesError } = useDatabaseList();

  const databasesFailure = failureUnlessCancelled(databasesError);
  const readableDatabases = databasesFailure
    ? []
    : (databases?.databases ?? []).filter((d) => d.type === "success");
  const listedDatabases = databasesFailure ? undefined : databases?.databases;
  const effectiveReferenceDatabase = databaseHandleFromKey(
    readableDatabases,
    selectedDatabase ? databaseHandleKey(selectedDatabase) : null,
  );
  const dbSelectData = readableDatabases.map((d) => ({
    value: databaseHandleKey(d.file),
    label: databaseDisplayName(d),
  }));
  const selectedReferenceDatabase = effectiveReferenceDatabase
    ? databaseHandleKey(effectiveReferenceDatabase)
    : null;

  const comparison = comparisonState({
    first,
    pinned,
    primary: effectiveReferenceDatabase,
    stored: storedComparison,
    pinnedComparison,
    databases: listedDatabases,
    books,
  });
  const comparisonBook = comparison.kind === "book" ? comparison.book : null;
  const playerTab = comparison.kind === "players" ? comparison.selected : null;
  const comparisonDatabase =
    comparison.kind === "database" ? comparison.database : (playerTab?.database ?? null);
  const comparisonShown =
    comparison.kind === "database" ||
    comparison.kind === "online" ||
    comparison.kind === "players" ||
    comparison.kind === "book";
  const availableReference = pinnedReferenceState({
    pinned,
    primary: effectiveReferenceDatabase,
    reference: referenceDatabase,
    databases: listedDatabases,
  });
  const furtherContext = {
    pinned,
    primary: effectiveReferenceDatabase,
    comparisonShown,
    reference: referenceDatabase,
    databases: listedDatabases,
  };
  const furtherShown = shownFurtherColumns({
    columns: furtherColumns,
    ...furtherContext,
  });
  const furtherChoices = furtherColumnChoices(furtherColumns, furtherContext);
  const referenceFurther = furtherShown.find((column) => column.id === "reference");
  const showingLocalSource =
    first.kind === "local" ||
    comparison.kind === "database" ||
    comparison.kind === "players" ||
    furtherShown.some((column) => column.id === "reference");

  useEffect(() => {
    if (showingLocalSource) {
      setLocalOptions((q) => (q.type === "exact" ? { ...q, fen: debouncedFen } : q));
    }
  }, [debouncedFen, setLocalOptions, showingLocalSource]);

  useEffect(() => {
    if (showingLocalSource) {
      setLocalOptions((q) => ({ ...q, path: effectiveReferenceDatabase }));
    }
  }, [effectiveReferenceDatabase, setLocalOptions, showingLocalSource]);

  const {
    filters: localFilters,
    setFilters: setLocalFilters,
    options: effectiveLocalOptions,
  } = useExplorerFilters(effectiveReferenceDatabase);

  // The players column searches its selected tab's player, colour and result; the other filters
  // are the tab's own on a pinned tab and the database's saved ones otherwise.
  const playerTabFilters = playerTab
    ? { player: playerTab.player, color: playerTab.color, result: playerResultFilter(playerTab) }
    : null;
  // The stored choice is followed, not the shown one: a database its collection already replaced
  // is no longer in the list, and only its collection still knows the successor.
  useCollectionDatabase(
    !pinned && isDatabaseComparisonSource(storedComparison) ? storedComparison : null,
    replaceStored,
  );
  useCollectionDatabase(pinned ? referenceDatabase : null, replaceStored);
  // Each app-wide player tab's database is followed too: a replacement drops its tabs, because
  // player ids are database-local (`replaceExplorerDatabaseAtom`). A pinned tab's player tabs keep
  // the pinned board's rule and wait for "Prepare on board" (d-20261122-23).
  const followedPlayerDatabases =
    !pinned && isPlayersComparisonSource(storedComparison)
      ? [
          ...new Map(
            storedComparison.entries.map((entry) => [
              databaseHandleKey(entry.database),
              entry.database,
            ]),
          ).values(),
        ]
      : [];
  const comparisonFilters = useExplorerFilters(comparisonDatabase, playerTabFilters);
  const pinnedReferenceDatabase = referenceFurther?.database ?? null;
  const pinnedReferenceFilters = useExplorerFilters(pinnedReferenceDatabase, null, { saved: true });
  // A player filter is named in each header, so a board says whose games it shows.
  const primaryPlayerName = usePlayerName(effectiveReferenceDatabase, localFilters.player);
  const comparisonPlayerName = usePlayerName(comparisonDatabase, comparisonFilters.filters.player);
  const playerTabTitle = playerTab ? playerTabLabel(t, comparisonPlayerName, playerTab.color) : "";
  const pinnedReferencePlayerName = usePlayerName(
    pinnedReferenceDatabase,
    pinnedReferenceFilters.filters.player,
  );
  const [tab] = useOwnerTab();
  // A partial position has no move statistics; its games open at the start.
  const statsUnavailable = showingLocalSource && effectiveLocalOptions.type === "partial";
  const gamesTargetFen = statsUnavailable ? undefined : debouncedFen;
  const localExplorer = useLocalExplorer(
    effectiveLocalOptions,
    first.kind === "local" && effectiveReferenceDatabase !== null,
    tab?.value || undefined,
  );
  // Its own progress id: a job on the primary's id would supersede the primary's progress.
  const comparisonExplorer = useLocalExplorer(
    comparisonFilters.options,
    comparison.kind === "database" || comparison.kind === "players",
    tab?.value ? `${tab.value}:comparison` : undefined,
  );
  const pinnedReferenceExplorer = useLocalExplorer(
    pinnedReferenceFilters.options,
    referenceFurther !== undefined,
    tab?.value ? `${tab.value}:reference` : undefined,
  );
  // Each local column's search runs on its own progress id; any of them may build the index.
  const localExplorers = [localExplorer, comparisonExplorer, pinnedReferenceExplorer];
  const [storedGamesSource, setGamesSource] = useAtom(useTabAtom(explorerGamesSourceFamily));
  const [sort, setSort] = useAtom(useTabAtom(explorerSortFamily));
  const askOnline = (source: ExplorerOnlineSource) => {
    if (statsUnavailable) return false;
    if (first.kind === "online" && first.source === source) return true;
    if (comparison.kind === "online" && comparison.source === source) return true;
    return furtherShown.some((column) => column.id === source);
  };
  const lichessAllExplorer = useOnlineExplorer(
    "lch_all",
    debouncedFen,
    lichessOptions,
    explorerHandle,
    askOnline("lch_all"),
  );
  const lichessMasterExplorer = useOnlineExplorer(
    "lch_master",
    debouncedFen,
    masterOptions,
    explorerHandle,
    askOnline("lch_master"),
  );

  // Like Lichess, a book is not asked while a partial position hides the statistics.
  const firstBookExplorer = useBookExplorer(firstBook, debouncedFen, !statsUnavailable);
  const comparisonBookExplorer = useBookExplorer(comparisonBook, debouncedFen, !statsUnavailable);

  const onlineName = (source: ExplorerOnlineSource) =>
    source === "lch_all" ? t("Board.Database.LichessAll") : t("Board.Database.LichessMaster");
  const onlineFilters = (source: ExplorerOnlineSource) =>
    source === "lch_all" ? <LichessOptionsPanel /> : <MasterOptionsPanel />;
  const onlineFiltered = (source: ExplorerOnlineSource) =>
    source === "lch_all"
      ? lichessFiltersActive(lichessOptions)
      : masterFiltersActive(masterOptions);
  const onlineExplorer = (source: ExplorerOnlineSource) =>
    source === "lch_all" ? lichessAllExplorer : lichessMasterExplorer;

  type StatsColumn = {
    column: ExplorerColumnId;
    name: string;
    kind: "local" | "online" | "book";
    explorer: OpeningData & { loading: boolean; error: string | undefined };
    database: DatabaseHandle | null;
  };
  const localColumn = (
    column: ExplorerColumnId,
    name: string,
    explorer: ReturnType<typeof useLocalExplorer>,
    database: DatabaseHandle,
  ): StatsColumn => ({
    column,
    name,
    kind: "local",
    explorer,
    database,
  });
  const onlineColumn = (column: ExplorerColumnId, source: ExplorerOnlineSource): StatsColumn => {
    return {
      column,
      name: onlineName(source),
      kind: "online",
      explorer: onlineExplorer(source),
      database: null,
    };
  };

  const bookColumn = (
    column: "primary" | "comparison",
    book: ExplorerBook,
    explorer: ReturnType<typeof useBookExplorer>,
  ): StatsColumn => ({ column, name: book.name, kind: "book", explorer, database: null });

  const primaryTitle =
    dbSelectData.find((choice) => choice.value === selectedReferenceDatabase)?.label ?? "";
  const primaryColumn: StatsColumn | null =
    first.kind === "local"
      ? effectiveReferenceDatabase
        ? localColumn("primary", primaryTitle, localExplorer, effectiveReferenceDatabase)
        : null
      : first.kind === "book"
        ? bookColumn("primary", first.book, firstBookExplorer)
        : onlineColumn("primary", first.source);
  const comparisonColumn: StatsColumn | null =
    comparison.kind === "database"
      ? localColumn("comparison", comparison.title, comparisonExplorer, comparison.database)
      : comparison.kind === "players"
        ? localColumn(
            "comparison",
            playerTabTitle,
            comparisonExplorer,
            comparison.selected.database,
          )
        : comparison.kind === "online"
          ? onlineColumn("comparison", comparison.source)
          : comparison.kind === "book"
            ? bookColumn("comparison", comparison.book, comparisonBookExplorer)
            : null;
  // A further Lichess column's identity is the source it shows, so it is passed as both.
  const furtherColumnsStats: StatsColumn[] = furtherShown.map((column) =>
    column.id === "reference"
      ? localColumn("reference", column.title, pinnedReferenceExplorer, column.database)
      : onlineColumn(column.id, column.id),
  );
  const shownColumns = [
    ...(primaryColumn ? [primaryColumn] : []),
    ...(comparisonColumn ? [comparisonColumn] : []),
    ...furtherColumnsStats,
  ];
  const columnUnavailable = (column: StatsColumn) =>
    column.explorer.error !== undefined || (column.kind === "online" && !explorerHandle);
  const statsSources = shownColumns.length > 1 ? shownColumns : null;
  const answeringColumns = shownColumns.filter((column) => !columnUnavailable(column));
  const failedColumns = shownColumns.filter((column) => column.explorer.error !== undefined);
  const missingOnlineAuth = shownColumns.some(
    (column) => column.kind === "online" && !explorerHandle,
  );

  const gamesColumns = [primaryColumn, comparisonColumn].filter((column): column is StatsColumn => {
    // A ChessBase book stores statistics, not games.
    if (!column || column.kind === "book") return false;
    return !(statsUnavailable && column.kind === "online");
  });
  const hasNoGames = primaryColumn !== null && gamesColumns.length === 0;
  const gamesSource: ExplorerGamesSourceRole = gamesColumns.some(
    (column) => column.column === storedGamesSource,
  )
    ? storedGamesSource
    : gamesColumns[0]?.column === "comparison"
      ? "comparison"
      : "primary";
  const gamesFrom = gamesColumns.find((column) => column.column === gamesSource);
  const oneGamesColumnAmongSeveralStats = gamesColumns.length === 1 && statsSources !== null;

  const openingData: OpeningData | undefined = primaryColumn?.explorer;
  // Only a local source has rating figures, so ± is offered and shown only beside one. While
  // sources are compared, the first local source's unfolded controls carry its switch.
  const [comparisonPar, setComparisonPar] = useAtom(explorerComparisonParAtom);
  const parToggleColumn = statsSources?.find((column) => column.kind === "local")?.column ?? null;
  const comparesLocalSource = parToggleColumn !== null;
  const parToggle = (column: string) =>
    column === parToggleColumn && (
      <IconAction
        label={
          comparisonPar
            ? t("Board.Database.StatsTable.HidePar")
            : t("Board.Database.StatsTable.ShowPar")
        }
        variant="subtle"
        size="sm"
        pressed={comparisonPar}
        onClick={() => setComparisonPar(!comparisonPar)}
      >
        <Diff size="0.875rem" />
      </IconAction>
    );
  // The side to move where the rows were searched: the local search's position, which trails the
  // board by the debounce, so a row never takes the next position's side.
  const statsTurn =
    turnFromFen(showingLocalSource ? effectiveLocalOptions.fen : debouncedFen) ?? "white";
  const isLoading = primaryColumn?.explorer.loading ?? false;
  const errorMessage: string | undefined = primaryColumn?.explorer.error;

  // Clearing the native search cache only frees memory; a choice never depends on it.
  const clearSearchCache = () => void Promise.resolve(tauri.clearGames()).catch(() => undefined);
  const listedBook = (value: string | null) =>
    books.find((book) => bookValue(book) === value) ?? null;
  // The picker's answer may come after another tab added a book, so the list is read again.
  const addBook = async (select: (book: OpeningBookHandle) => void) => {
    const added = await runUnlessCancelled(t("Common.Error"), () => tauri.addExplorerBook());
    if (!added) return;
    setBooks((current) => withExplorerBook(current, added));
    select(added.handle);
  };
  // Both columns offer the same books and Lichess sources; a local database is each one's own.
  const chooseSource = (
    value: string | null,
    select: (source: OpeningBookHandle | ExplorerOnlineSource) => void,
    selectDatabase: (database: DatabaseHandle | null) => void,
  ) => {
    if (value === ADD_BOOK_VALUE) {
      void addBook(select);
      return;
    }
    clearSearchCache();
    const book = listedBook(value);
    if (book) select(book.handle);
    else if (isOnlineSource(value)) select(value);
    else selectDatabase(databaseHandleFromKey(readableDatabases, value));
  };
  const chooseFirstSource = (value: string | null) =>
    chooseSource(value, setFirstSource, (database) => {
      setFirstSource("local");
      if (pinned) setPinnedDatabase(database);
      else setReferenceDatabase(database);
    });
  const chooseComparison = (value: string | null) =>
    chooseSource(value, setStoredComparison, setStoredComparison);
  const firstOnline = first.kind === "online" ? first.source : null;
  const firstLocalKey = first.kind === "local" ? selectedReferenceDatabase : null;
  const comparisonLocalChoices = dbSelectData.filter((choice) => choice.value !== firstLocalKey);
  const onlineSourceChoices = (except: ExplorerOnlineSource | null = null) =>
    ONLINE_SOURCES.filter((source) => source !== except).map((source) => ({
      value: source,
      label: onlineName(source),
    }));
  const comparisonOnlineChoices = onlineSourceChoices(firstOnline);
  const bookListFull = books.length >= MAX_EXPLORER_BOOKS;
  const bookChoices = (except: ExplorerBook | null = null): SelectItem[] => [
    ...books
      .filter((book) => !except || explorerBookKey(book) !== explorerBookKey(except))
      .map((book) => ({ value: bookValue(book), label: book.name })),
    {
      value: ADD_BOOK_VALUE,
      label: bookListFull
        ? t("Board.Database.BookListFull", { limit: MAX_EXPLORER_BOOKS })
        : t("Board.Database.AddBook"),
      disabled: bookListFull,
    },
  ];
  const groupedChoices = (
    local: SelectItem[],
    bookItems: SelectItem[],
    online: SelectItem[],
  ): SelectGroup[] => [
    ...(local.length > 0 ? [{ group: t("Board.Database.Databases"), items: local }] : []),
    ...(bookItems.length > 0
      ? [{ group: t("Board.Database.OpeningBooks"), items: bookItems }]
      : []),
    ...(online.length > 0 ? [{ group: t("Board.Database.Online"), items: online }] : []),
  ];
  const firstSelectData: SelectItem[] | SelectGroup[] = pinned
    ? dbSelectData
    : groupedChoices(dbSelectData, bookChoices(), onlineSourceChoices());
  const comparisonBookChoices = bookChoices(firstBook);
  const comparisonSelectData = groupedChoices(
    comparisonLocalChoices,
    comparisonBookChoices,
    comparisonOnlineChoices,
  );
  const firstSet = first.kind !== "local" || !!effectiveReferenceDatabase;
  const canCompare = !pinned && firstSet && comparison.kind === "none";

  // The player tabs are written where they live: a pinned tab's own, else the app-wide comparison,
  // whose database or Lichess choice they replace. Until the database list has answered, a tab's
  // database cannot be judged, so nothing is written.
  const playerStatus = listedDatabases ? playerDatabaseStatus(listedDatabases) : null;
  const updatePlayers = (
    update: (
      current: PlayersComparison | null,
      status: (entry: PlayerEntry) => PlayerDatabaseStatus,
    ) => PlayersComparison | null,
  ) => {
    if (!playerStatus) return;
    if (pinned) {
      setPinnedComparison((current) => update(current, playerStatus));
      return;
    }
    setStoredComparison((current) =>
      update(isPlayersComparisonSource(current) ? current : null, playerStatus),
    );
  };
  const [findPlayerOpen, setFindPlayerOpen] = useState(false);
  const canAddPlayer =
    (comparison.kind === "players" ? comparison.shown.length : 0) < MAX_SHOWN_PLAYERS;
  const addPlayer = (database: DatabaseHandle, player: Player, color: PlayerEntry["color"]) => {
    clearSearchCache();
    updatePlayers((current, status) =>
      withPlayerAdded(current, { database, player: player.id, color, result: "any" }, status),
    );
    setGamesSource("comparison");
  };
  const selectPlayer = (entry: PlayerEntry) => {
    updatePlayers(
      (current, status) => current && withPlayerSelected(current, playerIdentity(entry), status),
    );
    setGamesSource("comparison");
  };
  const closePlayer = (entry: PlayerEntry) =>
    updatePlayers(
      (current, status) => current && withoutPlayer(current, playerIdentity(entry), status),
    );
  const changeSelectedPlayer = (change: Partial<Pick<PlayerEntry, "color" | "result">>) => {
    if (comparison.kind !== "players") return;
    const from = playerIdentity(comparison.selected);
    updatePlayers(
      (current, status) => current && withSelectedPlayerChanged(current, from, change, status),
    );
  };
  const findPlayerPopover = (target: ReactElement, defaultDatabase: DatabaseHandle | null) => (
    <FindPlayerPopover
      target={target}
      opened={findPlayerOpen}
      onClose={() => setFindPlayerOpen(false)}
      databases={readableDatabases}
      defaultDatabase={defaultDatabase}
      canAdd={canAddPlayer}
      onPick={addPlayer}
    />
  );
  const canAddFurther = pinned && furtherChoices.length > 0;

  const titledSource = (title: string) => (
    <Flex align="center" flex={1} miw={0} h={SOURCE_SELECT_HEIGHT}>
      <Text fz="sm" fw={600} truncate data-tooltip={title}>
        {title}
      </Text>
    </Flex>
  );

  const sourceSelect = (source: {
    data: SelectItem[] | SelectGroup[];
    value: string | null;
    choose: (value: string | null) => void;
    placeholder?: string;
    name?: string;
  }) => (
    <Select
      data={source.data}
      value={source.value}
      onChange={source.choose}
      placeholder={source.placeholder}
      aria-label={source.name}
      size="sm"
      flex={1}
      miw={0}
      allowDeselect={false}
      maxDropdownHeight={SOURCE_LIST_MAX_HEIGHT}
    />
  );

  /** A local source's cell: each source differs only in its database, title, and filter binding. */
  const localSourceHeader = (source: {
    key: string;
    choices?: SelectItem[] | SelectGroup[];
    database: DatabaseHandle | null;
    choose?: (value: string | null) => void;
    name?: string;
    /** A source that cannot be exchanged shows this title instead of the select. */
    fixedTitle?: string;
    binding: Pick<ReturnType<typeof useExplorerFilters>, "filters" | "setFilters">;
    playerName: string | undefined;
    action?: ReactNode;
  }) => (
    <ExplorerSourceHeader
      key={source.key}
      select={
        source.fixedTitle !== undefined
          ? titledSource(source.fixedTitle)
          : sourceSelect({
              data: source.choices ?? [],
              value: source.database ? databaseHandleKey(source.database) : null,
              choose: source.choose ?? (() => undefined),
              placeholder: source.name ? undefined : t("Board.Database.SelectReference"),
              name: source.name,
            })
      }
      filterLabel={localFilterButtonLabel(source.binding.filters, t, source.playerName)}
      filterDisabled={!source.database}
      filters={
        <LocalFiltersForm
          database={source.database}
          filters={source.binding.filters}
          setFilters={source.binding.setFilters}
        />
      }
      action={source.action}
      quickFilters={
        // Without a database there is nothing to filter, so the buttons stay away.
        source.database && (
          <>
            <TimeClassToggles
              value={source.binding.filters.time_classes}
              onChange={(time_classes) =>
                source.binding.setFilters((current) => ({ ...current, time_classes }))
              }
            />
            {parToggle(source.key)}
          </>
        )
      }
    />
  );
  const onlineSourceHeader = (source: {
    key: string;
    online: ExplorerOnlineSource;
    select?: ReactNode;
    action?: ReactNode;
  }) => (
    <ExplorerSourceHeader
      key={source.key}
      select={source.select}
      filters={onlineFilters(source.online)}
      action={source.action}
    />
  );
  /** A book has no filters; its header offers to take it off the list instead. */
  const bookSourceHeader = (source: {
    key: string;
    book: ExplorerBook;
    select: ReactNode;
    action?: ReactNode;
  }) => (
    <ExplorerSourceHeader
      key={source.key}
      select={source.select}
      action={source.action}
      quickFilters={
        <IconAction
          label={t("Board.Database.RemoveBook")}
          variant="subtle"
          size="sm"
          onClick={() => removeBook(source.book.handle)}
        >
          <Trash2 size="0.875rem" />
        </IconAction>
      }
    />
  );
  const removeAction = (label: string, onClick: () => void) => (
    <IconAction label={label} variant="subtle" size="sm" onClick={onClick}>
      <X size="0.875rem" />
    </IconAction>
  );
  // The players column's filters without the tab's own player and result: the tab, its buttons
  // and the collapsed caption's lead name those, so the filter label and summary leave them out.
  const sharedComparisonFilters: ExplorerFilters = {
    ...comparisonFilters.filters,
    player: null,
    result: "any",
  };
  const playersHeader = (shown: PlayerEntry[], selected: PlayerEntry) => (
    <ExplorerSourceHeader
      key="comparison"
      tabs={
        <PlayerTabStrip
          shown={shown}
          selected={selected}
          onSelect={selectPlayer}
          // Each tab closes itself, and closing the last one removes the column.
          onClose={closePlayer}
          actions={findPlayerPopover(
            <IconAction
              label={t("Board.Database.Players.Add")}
              variant="subtle"
              size="sm"
              onClick={() => setFindPlayerOpen((open) => !open)}
            >
              <Plus size="0.875rem" />
            </IconAction>,
            selected.database,
          )}
        />
      }
      filterLabel={localFilterButtonLabel(sharedComparisonFilters, t)}
      filters={
        <LocalFiltersForm
          database={selected.database}
          filters={comparisonFilters.filters}
          setFilters={comparisonFilters.setFilters}
          isPlayerTab
        />
      }
      quickFilters={
        <>
          <PlayerTabButtons entry={selected} onChange={changeSelectedPlayer} />
          <TimeClassToggles
            value={comparisonFilters.filters.time_classes}
            onChange={(time_classes) =>
              comparisonFilters.setFilters((current) => ({ ...current, time_classes }))
            }
          />
          {parToggle("comparison")}
        </>
      }
    />
  );
  const firstHeader =
    first.kind === "local"
      ? localSourceHeader({
          key: "primary",
          choices: firstSelectData,
          database: effectiveReferenceDatabase,
          choose: chooseFirstSource,
          binding: { filters: localFilters, setFilters: setLocalFilters },
          playerName: primaryPlayerName,
        })
      : first.kind === "book"
        ? bookSourceHeader({
            key: "primary",
            book: first.book,
            select: sourceSelect({
              data: firstSelectData,
              value: bookValue(first.book),
              choose: chooseFirstSource,
            }),
          })
        : onlineSourceHeader({
            key: "primary",
            online: first.source,
            select: sourceSelect({
              data: firstSelectData,
              value: first.source,
              choose: chooseFirstSource,
            }),
          });
  const comparisonHeader =
    comparison.kind === "database"
      ? localSourceHeader({
          key: "comparison",
          choices: comparisonSelectData,
          database: comparison.database,
          choose: chooseComparison,
          name: t("Board.Database.CompareWith"),
          binding: comparisonFilters,
          playerName: comparisonPlayerName,
          action: removeAction(t("Board.Database.RemoveComparison"), removeComparison),
        })
      : comparison.kind === "players"
        ? playersHeader(comparison.shown, comparison.selected)
        : comparison.kind === "online"
          ? onlineSourceHeader({
              key: "comparison",
              online: comparison.source,
              select: sourceSelect({
                data: comparisonSelectData,
                value: comparison.source,
                choose: chooseComparison,
                name: t("Board.Database.CompareWith"),
              }),
              action: removeAction(t("Board.Database.RemoveComparison"), removeComparison),
            })
          : comparison.kind === "book"
            ? bookSourceHeader({
                key: "comparison",
                book: comparison.book,
                select: sourceSelect({
                  data: comparisonSelectData,
                  value: bookValue(comparison.book),
                  choose: chooseComparison,
                  name: t("Board.Database.CompareWith"),
                }),
                action: removeAction(t("Board.Database.RemoveComparison"), removeComparison),
              })
            : false;
  const furtherHeaders = furtherShown.map((column) =>
    column.id === "reference"
      ? localSourceHeader({
          key: "reference",
          choices: [],
          database: column.database,
          choose: () => undefined,
          fixedTitle: column.title,
          binding: pinnedReferenceFilters,
          playerName: pinnedReferencePlayerName,
          action: removeAction(t("Board.Database.RemoveReference"), () =>
            setFurtherColumns((columns) => columns.filter((entry) => entry !== "reference")),
          ),
        })
      : onlineSourceHeader({
          key: column.id,
          online: column.id,
          select: titledSource(onlineName(column.id)),
          action: removeAction(t("Board.Database.RemoveColumn"), () =>
            setFurtherColumns((columns) => columns.filter((entry) => entry !== column.id)),
          ),
        }),
  );

  const [storedCollapsed, setStoredCollapsed] = useAtom(explorerHeaderCollapsedAtom);
  // The panel asks for a database through its select, so the controls stay open until the list
  // has answered with one. The stored preference is left as it is.
  const needsDatabase =
    first.kind === "local" &&
    !effectiveReferenceDatabase &&
    (databases !== undefined || databasesFailure !== undefined);
  const [reveal, setReveal] = useAtom(explorerRevealAtom);
  const revealed = reveal !== null && tab !== undefined && reveal.tab === tab.value ? reveal : null;
  const collapsed = storedCollapsed && !needsDatabase && !revealed?.header;
  // Collapsed, each source still names whatever narrows its numbers.
  const partialPosition =
    effectiveLocalOptions.type === "partial"
      ? t("Board.Database.PositionMode", { mode: t("Board.Database.Local.Partial") })
      : null;
  const localCaption = (source: {
    key: string;
    name: string;
    filters: ExplorerFilters;
    playerName: string | undefined;
    /** What the source narrows before its filters, e.g. a player tab's result. */
    lead?: string | null;
  }) => (
    <ExplorerSourceCaption
      key={source.key}
      name={source.name}
      detail={[
        source.lead ?? null,
        isDefaultExplorerFilters(source.filters)
          ? null
          : localFilterSummary(source.filters, t, source.playerName),
        partialPosition,
      ]
        .filter((part) => part !== null)
        .join(" · ")}
    />
  );
  const onlineCaption = (key: string, source: ExplorerOnlineSource) => (
    <ExplorerSourceCaption
      key={key}
      name={onlineName(source)}
      detail={onlineFiltered(source) ? t("Board.Database.Filters") : undefined}
    />
  );
  const sourceCaptions = [
    first.kind === "local" ? (
      localCaption({
        key: "primary",
        name: primaryTitle,
        filters: localFilters,
        playerName: primaryPlayerName,
      })
    ) : first.kind === "book" ? (
      <ExplorerSourceCaption key="primary" name={first.book.name} />
    ) : (
      onlineCaption("primary", first.source)
    ),
    comparison.kind === "database" &&
      localCaption({
        key: "comparison",
        name: comparison.title,
        filters: comparisonFilters.filters,
        playerName: comparisonPlayerName,
      }),
    comparison.kind === "players" &&
      localCaption({
        key: "comparison",
        name: playerTabTitle,
        lead:
          comparison.selected.result === "any"
            ? null
            : playerResultLabel(t, comparison.selected.result),
        filters: sharedComparisonFilters,
        playerName: undefined,
      }),
    comparison.kind === "online" && onlineCaption("comparison", comparison.source),
    comparison.kind === "book" && (
      <ExplorerSourceCaption key="comparison" name={comparison.book.name} />
    ),
    ...furtherShown.map((column) =>
      column.id === "reference"
        ? localCaption({
            key: "reference",
            name: column.title,
            filters: pinnedReferenceFilters.filters,
            playerName: pinnedReferencePlayerName,
          })
        : onlineCaption(column.id, column.id),
    ),
  ];
  const sourceAlert = (source: StatsColumn) => (
    <Alert key={source.column} color="danger" style={{ flexShrink: 0 }}>
      {`${source.name}: ${source.explorer.error}`}
    </Alert>
  );
  const signInNotice = (
    <Alert color="warning" style={{ flexShrink: 0 }}>
      {t("Board.Database.ExplorerAuthRequired1")}{" "}
      <Link to="/accounts">{t("Home.Accounts.Users")}</Link>{" "}
      {t("Board.Database.ExplorerAuthRequired2")}
    </Alert>
  );

  const groupedMenu = (
    local: SelectItem[],
    bookItems: SelectItem[],
    online: SelectItem[],
    choose: (value: string) => void,
  ) => (
    <>
      {local.length > 0 && (
        <>
          <Menu.Label>{t("Board.Database.Databases")}</Menu.Label>
          {local.map((choice) => (
            <Menu.Item key={choice.value} onClick={() => choose(choice.value)}>
              {choice.label}
            </Menu.Item>
          ))}
        </>
      )}
      {bookItems.length > 0 && (
        <>
          <Menu.Label>{t("Board.Database.OpeningBooks")}</Menu.Label>
          {bookItems.map((choice) => (
            <Menu.Item
              key={choice.value}
              disabled={choice.disabled}
              onClick={() => choose(choice.value)}
            >
              {choice.label}
            </Menu.Item>
          ))}
        </>
      )}
      {online.length > 0 && (
        <>
          <Menu.Label>{t("Board.Database.Online")}</Menu.Label>
          {online.map((choice) => (
            <Menu.Item key={choice.value} onClick={() => choose(choice.value)}>
              {choice.label}
            </Menu.Item>
          ))}
        </>
      )}
    </>
  );
  const addSourceMenu = (
    label: string,
    local: SelectItem[],
    bookItems: SelectItem[],
    online: SelectItem[],
    choose: (value: string) => void,
    findPlayerItem?: ReactNode,
  ) => (
    <Menu position="bottom-end" withinPortal>
      <Menu.Target>
        <IconAction label={label} variant="subtle" size="sm">
          <Plus size="0.875rem" />
        </IconAction>
      </Menu.Target>
      <Menu.Dropdown>
        {groupedMenu(local, bookItems, online, choose)}
        {findPlayerItem}
      </Menu.Dropdown>
    </Menu>
  );

  const gamesView = (source: StatsColumn) => {
    if (source.kind === "online" && !explorerHandle) return signInNotice;
    if (source.explorer.error !== undefined) return sourceAlert(source);
    const failures = source.explorer.gameFailures;
    const hasGameFailures = (failures?.length ?? 0) > 0;
    const failedGames = failedGameLabels(failures);
    return (
      <>
        {hasGameFailures && (
          <Alert color="warning" style={{ flexShrink: 0 }}>
            {source.explorer.games.length
              ? t("Board.Database.GamesIncomplete", {
                  defaultValue: "Could not load these games: {{games}}",
                  games: failedGames,
                })
              : t("Board.Database.GamesFailed", {
                  defaultValue: "Could not load games: {{games}}",
                  games: failedGames,
                })}
          </Alert>
        )}
        {(!hasGameFailures || !!source.explorer.games.length) && (
          <GamesTable
            games={source.explorer.games}
            loading={source.explorer.loading}
            databasePath={source.database}
            targetFen={gamesTargetFen}
          />
        )}
      </>
    );
  };

  /** What a view shows instead of its table while the only source cannot answer. */
  const unavailable: ReactNode | null =
    first.kind === "local" && !effectiveReferenceDatabase ? (
      <NoDatabaseWarning />
    ) : errorMessage !== undefined ? (
      <Alert color="danger">{errorMessage}</Alert>
    ) : primaryColumn?.kind === "online" && !explorerHandle ? (
      signInNotice
    ) : null;

  const addFurther = (id: ExplorerFurtherColumn) =>
    setFurtherColumns((columns) => addFurtherColumn(columns, id, furtherContext));
  const furtherMenuItems = furtherChoices.flatMap((id): SelectItem[] => {
    if (id !== "reference") return [{ value: id, label: onlineName(id) }];
    if (availableReference.kind !== "database") return [];
    return [{ value: id, label: availableReference.title }];
  });
  const furtherLocalItems = furtherMenuItems.filter((item) => item.value === "reference");
  const furtherOnlineItems = furtherMenuItems.filter((item) => item.value !== "reference");

  const panelChrome = useContext(PanelAreaChromeContext);
  const inPanelTile = panelChrome !== null;
  const [gamesCollapsed, setGamesCollapsed] = useAtom(explorerGamesCollapsedAtom);

  const showSingleUnavailable = !statsSources && unavailable !== null;
  const showSplitStats = !showSingleUnavailable && !statsUnavailable;
  const gamesHidden = showSplitStats && (hasNoGames || (gamesCollapsed && !revealed?.games));
  const showsGamesToggle = showSplitStats && !hasNoGames;
  const gamesVisible = !gamesHidden;
  // Expanded, the position search and the one menu that adds a source join the gear and the
  // games toggle; `canCompare` (one unpinned source) and `canAddFurther` (pinned) never coincide.
  const showsPositionSearch = !collapsed && showingLocalSource;
  const showsAddSource = !collapsed && (canCompare || canAddFurther);
  const headerIconCount =
    Number(showsPositionSearch) + Number(showsAddSource) + 1 + Number(showsGamesToggle);
  const headerActions = (
    <>
      {showsPositionSearch && <PositionSearchControl boardFen={debouncedFen} />}
      {showsAddSource &&
        (canCompare
          ? findPlayerPopover(
              // The menu is no element to anchor to, so Find player opens below this wrapper.
              <Box component="span" display="inline-flex">
                {addSourceMenu(
                  t("Board.Database.CompareWith"),
                  comparisonLocalChoices,
                  comparisonBookChoices,
                  comparisonOnlineChoices,
                  chooseComparison,
                  readableDatabases.length > 0 && (
                    <>
                      <Menu.Label>{t("Board.Database.Players.Tabs")}</Menu.Label>
                      <Menu.Item onClick={() => setFindPlayerOpen(true)}>
                        {t("Board.Database.Players.FindMenu")}
                      </Menu.Item>
                    </>
                  ),
                )}
              </Box>,
              effectiveReferenceDatabase,
            )
          : addSourceMenu(
              t("Board.Database.AddColumn"),
              furtherLocalItems,
              [],
              furtherOnlineItems,
              (value) => addFurther(value as ExplorerFurtherColumn),
            ))}
      <IconAction
        label={collapsed ? t("Board.Database.ShowSettings") : t("Board.Database.HideSettings")}
        variant="subtle"
        size="sm"
        pressed={!collapsed}
        disabled={needsDatabase}
        onClick={() => {
          if (revealed?.header) setReveal({ ...revealed, header: false });
          setStoredCollapsed(!collapsed);
        }}
      >
        <Settings size="0.875rem" />
      </IconAction>
      {showsGamesToggle && (
        <IconAction
          label={gamesVisible ? t("Board.Database.HideGames") : t("Board.Database.ShowGames")}
          variant="subtle"
          size="sm"
          pressed={gamesVisible}
          style={{
            transition: "transform 200ms ease",
            transform: gamesVisible ? "rotate(180deg)" : "none",
          }}
          onClick={() => {
            if (revealed?.games) setReveal({ ...revealed, games: false });
            setGamesCollapsed(gamesVisible);
          }}
        >
          <ChevronDown size="0.875rem" />
        </IconAction>
      )}
    </>
  );
  const rootFont = useRootFontPx();
  const { ref: headerRef, width: headerWidthPx } = useMeasuredElementSize<HTMLDivElement>();
  const stacked = sourcesStacked({
    wrapperWidthPx: headerWidthPx,
    sourceCount: statsSources?.length ?? 1,
    rootFontPx: rootFont,
  });
  const actionsPlacement = headerActionsPlacement({
    collapsed,
    wrapperWidthPx: headerWidthPx,
    // Stacked, each source has the full width, as a single source has.
    sourceCount: stacked ? 1 : (statsSources?.length ?? 1),
    iconCount: headerIconCount,
    rootFontPx: rootFont,
  });
  const overlayActions = !inPanelTile && actionsPlacement === "overlay";
  const { ref: bodyRef, height: bodyHeightPx } = useMeasuredElementSize<HTMLDivElement>();
  const statsSectionRef = useRef<HTMLElement | null>(null);
  const [storedStatsHeightRem, setStoredStatsHeightRem] = useAtom(explorerStatsHeightAtom);
  const bodyHeightRem = rootFont > 0 ? bodyHeightPx / rootFont : 0;
  const handleHeightRem =
    rootFont > 0 ? EXPLORER_DIVIDER_HEIGHT_PX / rootFont : EXPLORER_DIVIDER_HEIGHT_PX / 16;
  const split = explorerStatsSplitRange(storedStatsHeightRem, bodyHeightRem, handleHeightRem);
  const normalizeStatsHeight = (sizeRem: number) =>
    roundRem(Math.min(split.maxRem, Math.max(split.minRem, sizeRem)));
  const writeStoredStatsHeight = (sizeRem: number) => {
    if (!split.canResize || !Number.isFinite(sizeRem) || sizeRem <= 0) return;
    setStoredStatsHeightRem(roundRem(sizeRem));
  };
  const resize = useDragResize({
    axis: "vertical",
    measuredSizePx: () => {
      const measured = statsSectionRef.current?.getBoundingClientRect().height ?? 0;
      return measured > 0 ? measured : split.statsHeightRem * rootFont;
    },
    rootFont,
    normalize: normalizeStatsHeight,
    growDirection: 1,
    keyStepRem: KEY_STEP_REM,
    setStoredRem: writeStoredStatsHeight,
    defaultRem: DEFAULT_EXPLORER_STATS_HEIGHT_REM,
    disabled: !split.canResize || !showSplitStats || gamesHidden,
  });
  const effectiveStatsHeightRem =
    resize.dragRem !== null ? normalizeStatsHeight(resize.dragRem) : split.statsHeightRem;
  // The painted size is clamped by CSS in the same layout pass (`.statsSection`); the measured
  // `split` trails a header height change by a frame and so only feeds the divider.
  const statsBasisRem =
    resize.dragRem !== null ? normalizeStatsHeight(resize.dragRem) : storedStatsHeightRem;

  const gamesContent =
    gamesColumns.length > 1 && gamesFrom ? (
      <>
        <SegmentedControl
          aria-label={t("Board.Database.GamesSource")}
          style={{ flexShrink: 0, alignSelf: "flex-start" }}
          size="xs"
          data={gamesColumns.map((column) => ({
            value: column.column,
            label: column.name,
          }))}
          value={gamesSource}
          onChange={(value) => {
            if (value === "primary" || value === "comparison") setGamesSource(value);
          }}
        />
        {gamesView(gamesFrom)}
      </>
    ) : oneGamesColumnAmongSeveralStats && gamesFrom ? (
      gamesView(gamesFrom)
    ) : primaryColumn ? (
      gamesView(primaryColumn)
    ) : null;

  return (
    <Box
      className={classes.panel}
      h="100%"
      px="sm"
      py="xs"
      display="flex"
      style={{ flexDirection: "column", overflow: "hidden" }}
    >
      {followedPlayerDatabases.map((database) => (
        <FollowCollection
          key={databaseHandleKey(database)}
          database={database}
          replaced={replaceStored}
        />
      ))}
      {panelChrome?.slot ? createPortal(headerActions, panelChrome.slot) : null}
      {!inPanelTile && actionsPlacement === "line" && (
        <Group gap={4} wrap="nowrap" justify="flex-end" className={classes.actionsLine}>
          {headerActions}
        </Group>
      )}
      <div
        ref={headerRef}
        className={classes.header}
        style={
          {
            "--explorer-actions-reserve": `${headerActionsReserveRem(headerIconCount)}rem`,
          } as CSSProperties
        }
      >
        <div
          className={classes.sources}
          data-sources={statsSources ? String(statsSources.length) : undefined}
          data-stacked={stacked ? "" : undefined}
          data-collapsed={collapsed ? "" : undefined}
          data-overlay-actions={overlayActions ? "true" : undefined}
        >
          {collapsed ? (
            sourceCaptions
          ) : (
            <>
              {firstHeader}
              {comparisonHeader}
              {furtherHeaders}
            </>
          )}
        </div>
        {overlayActions && (
          <Group
            gap={4}
            wrap="nowrap"
            className={classes.actions}
            data-collapsed={collapsed ? "" : undefined}
          >
            {headerActions}
          </Group>
        )}
      </div>
      {comparison.kind === "unreadable" && (
        <Alert
          color="warning"
          mt="xs"
          style={{ flexShrink: 0 }}
          withCloseButton
          closeButtonLabel={t("Board.Database.RemoveComparison")}
          onClose={removeComparison}
        >
          {t("Board.Database.ComparisonUnreadable", { database: comparison.name })}
        </Alert>
      )}

      <div ref={bodyRef} className={classes.body} style={splitLimitsStyle}>
        {showSingleUnavailable ? (
          unavailable
        ) : (
          <>
            {showSplitStats && (
              <>
                <section
                  ref={statsSectionRef}
                  aria-label={t("Board.Database.Stats")}
                  className={classes.statsSection}
                  data-expanded={gamesHidden ? "true" : undefined}
                  style={gamesHidden ? undefined : { flexBasis: `${statsBasisRem}rem` }}
                >
                  {localExplorers
                    .filter((explorer) => explorer.loading)
                    .map((explorer) => (
                      <SearchIndexNotice
                        key={explorer.progressId}
                        progressId={explorer.progressId}
                      />
                    ))}
                  {statsSources ? (
                    <>
                      {missingOnlineAuth && signInNotice}
                      {failedColumns.map(sourceAlert)}
                      {answeringColumns.length > 0 && (
                        <OpeningsTable
                          openings={primaryColumn?.explorer.openings ?? []}
                          loading={primaryColumn?.explorer.loading ?? false}
                          sources={statsSources.map((column) => ({
                            column: column.column,
                            openings: column.explorer.openings,
                            loading: column.explorer.loading,
                            total: column.explorer.total,
                            unavailable: columnUnavailable(column),
                          }))}
                          sort={sort}
                          onSortChange={setSort}
                          turn={statsTurn}
                          comparisonPar={comparisonPar && comparesLocalSource}
                        />
                      )}
                    </>
                  ) : (
                    <OpeningsTable
                      openings={openingData?.openings || []}
                      total={openingData?.total}
                      loading={isLoading}
                      turn={statsTurn}
                      local={primaryColumn?.kind === "local"}
                      book={primaryColumn?.kind === "book"}
                    />
                  )}
                </section>
                {!gamesHidden && (
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    aria-label={t("Board.Database.ResizeSplit")}
                    aria-valuemin={roundRem(
                      bodyHeightRem > 0 ? split.minRem : MIN_EXPLORER_STATS_HEIGHT_REM,
                    )}
                    aria-valuemax={bodyHeightRem > 0 ? roundRem(split.maxRem) : undefined}
                    aria-valuenow={roundRem(effectiveStatsHeightRem)}
                    tabIndex={0}
                    className={classes.divider}
                    data-dragging={resize.dragRem !== null ? "true" : undefined}
                    {...resize.handleProps}
                  />
                )}
              </>
            )}
            {!gamesHidden && (
              <section aria-label={t("Board.Database.Games")} className={classes.gamesSection}>
                {gamesContent}
              </section>
            )}
          </>
        )}
      </div>
    </Box>
  );
}

/** The split's minimums and divider height, read by `.statsSection` and `.gamesSection`. */
const splitLimitsStyle = {
  "--explorer-stats-min": String(MIN_EXPLORER_STATS_HEIGHT_REM),
  "--explorer-games-min": String(MIN_EXPLORER_GAMES_HEIGHT_REM),
  "--explorer-divider": `${EXPLORER_DIVIDER_HEIGHT_PX}px`,
} as CSSProperties;

export default memo(DatabasePanel);
