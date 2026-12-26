import { useOwnerTab, useTabAtom } from "@/state/tabScope";
import { useDebouncedValue } from "@mantine/hooks";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useCallback, useContext, useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { DatabaseHandle, ExplorerBook, NormalizedGame } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { databaseDisplayName } from "@/components/databases/databaseLookup";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { failureUnlessCancelled } from "@/platform/errors";
import {
    comparisonDbAtom,
    dbTypeFamily,
    type ExplorerColumnId,
    type ExplorerOnlineSource,
    explorerBooksAtom,
    isDatabaseComparisonSource,
    isPlayersComparisonSource,
    lichessOptionsAtom,
    localOptionsFamily,
    masterOptionsAtom,
    pinnedExplorerComparisonFamily,
    pinnedExplorerDatabaseFamily,
    pinnedExplorerFurtherColumnsFamily,
    referenceDbAtom,
    replaceExplorerDatabaseAtom,
    sessionsAtom,
} from "@/state/atoms";
import { playerResultFilter } from "@/state/explorerPlayers";
import { useCollectionCurrency } from "@/state/linkedCollections";
import { turnFromFen } from "@/utils/chessops";
import { databaseHandleFromKey, databaseHandleKey, type Opening } from "@/utils/db";
import {
    comparisonState,
    furtherColumnChoices,
    pinnedReferenceState,
    shownFirstSource,
    shownFurtherColumns,
} from "./explorerComparison";
import { playerTabLabel } from "./PlayerTabs";
import { useBookExplorer } from "./useBookExplorer";
import { useExplorerFilters } from "./useExplorerFilters";
import { useLocalExplorer } from "./useLocalExplorer";
import { type OnlineExplorerResult, useOnlineExplorer } from "./useOnlineExplorer";
import { usePlayerName } from "./usePlayerName";

export type OpeningData = {
    openings: Opening[];
    /**
     * Every game that reached the position, when the source reports it apart from its move rows.
     * The online explorers list only their most common continuations and no row for games that
     * ended in the position, so their move rows undercount it.
     */
    total?: Opening;
    loading: boolean;
    error: string | undefined;
};

/** One shown statistics column: its identity, title, kind, answer and database. */
export type StatsColumn = {
    column: ExplorerColumnId;
    name: string;
} & (
    | {
          kind: "local";
          explorer: OpeningData & { games: NormalizedGame[] };
          database: DatabaseHandle;
      }
    | { kind: "online"; explorer: OnlineExplorerResult; database: null }
    | { kind: "book"; explorer: OpeningData; database: null }
);

/** A column whose source has games to list; a ChessBase book stores statistics only. */
export type GamesColumn = Exclude<StatsColumn, { kind: "book" }>;

/** Follows a linked collection that publishes a new database in place of `selected`. */
export function useCollectionDatabase(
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

/**
 * The explorer's sources and their answers: which database, book or Lichess source each column
 * shows, the collections they follow, their filters, their searches, and the statistics and games
 * columns built from them. The header and the body render from this one result.
 */
export function useExplorerColumns() {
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
    const books = useAtomValue(explorerBooksAtom);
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

    const primaryFilters = useExplorerFilters(effectiveReferenceDatabase);
    const effectiveLocalOptions = primaryFilters.options;

    // The players column searches its selected tab's player, colour and result; the other filters
    // are the tab's own on a pinned tab and the database's saved ones otherwise.
    const playerTabFilters = playerTab
        ? {
              player: playerTab.player,
              color: playerTab.color,
              result: playerResultFilter(playerTab),
          }
        : null;
    // The stored choice is followed, not the shown one: a database its collection already replaced
    // is no longer in the list, and only its collection still knows the successor.
    useCollectionDatabase(
        !pinned && isDatabaseComparisonSource(storedComparison) ? storedComparison : null,
        replaceStored,
    );
    useCollectionDatabase(pinned ? referenceDatabase : null, replaceStored);
    // Each app-wide player tab's database is followed too: a replacement drops its tabs, because
    // player ids are database-local (`replaceExplorerDatabaseAtom`). A pinned tab's player tabs do
    // not follow a collection; an opponent's update moves them itself (`moveOpponentBoards`).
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
    const pinnedReferenceFilters = useExplorerFilters(pinnedReferenceDatabase, null, {
        saved: true,
    });
    // A player filter is named in each header, so a board says whose games it shows.
    const primaryPlayerName = usePlayerName(
        effectiveReferenceDatabase,
        primaryFilters.filters.player,
    );
    const comparisonPlayerName = usePlayerName(
        comparisonDatabase,
        comparisonFilters.filters.player,
    );
    const playerTabTitle = playerTab
        ? playerTabLabel(t, comparisonPlayerName, playerTab.color)
        : "";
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
    const onlineExplorer = (source: ExplorerOnlineSource) =>
        source === "lch_all" ? lichessAllExplorer : lichessMasterExplorer;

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
    const statsSources = shownColumns.length > 1 ? shownColumns : null;

    const gamesColumns = [primaryColumn, comparisonColumn].filter(
        (column): column is GamesColumn => {
            if (!column || column.kind === "book") return false;
            return !(statsUnavailable && column.kind === "online");
        },
    );
    const hasNoGames = primaryColumn !== null && gamesColumns.length === 0;

    // Only a local source has rating figures, so ± is offered and shown only beside one. While
    // sources are compared, the first local source's unfolded controls carry its switch.
    const parToggleColumn = statsSources?.find((column) => column.kind === "local")?.column ?? null;
    // The side to move where the rows were searched: the local search's position, which trails the
    // board by the debounce, so a row never takes the next position's side.
    const statsTurn =
        turnFromFen(showingLocalSource ? effectiveLocalOptions.fen : debouncedFen) ?? "white";

    return {
        tab,
        debouncedFen,
        explorerHandle,
        pinned,
        books,
        databases,
        databasesFailure,
        readableDatabases,
        listedDatabases,
        dbSelectData,
        referenceDatabase,
        setReferenceDatabase,
        setPinnedDatabase,
        setStoredComparison,
        setPinnedComparison,
        setFurtherColumns,
        setFirstSource,
        removeComparison,
        replaceStored,
        followedPlayerDatabases,
        first,
        firstBook,
        effectiveReferenceDatabase,
        selectedReferenceDatabase,
        primaryTitle,
        comparison,
        playerTabTitle,
        furtherShown,
        furtherChoices,
        furtherContext,
        availableReference,
        showingLocalSource,
        primaryFilters,
        comparisonFilters,
        pinnedReferenceFilters,
        primaryPlayerName,
        comparisonPlayerName,
        pinnedReferencePlayerName,
        effectiveLocalOptions,
        statsUnavailable,
        gamesTargetFen,
        localExplorers,
        onlineName,
        primaryColumn,
        shownColumns,
        statsSources,
        gamesColumns,
        hasNoGames,
        parToggleColumn,
        statsTurn,
    };
}

export type ExplorerColumns = ReturnType<typeof useExplorerColumns>;
