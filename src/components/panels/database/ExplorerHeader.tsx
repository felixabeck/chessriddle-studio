import { useTabAtom } from "@/state/tabScope";
import { tauri } from "@/platform/tauri";
import { Alert, Box, Group, Menu } from "@mantine/core";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { ChevronDown, Diff, Plus, Settings, Trash2 } from "lucide-react";
import { type CSSProperties, type ReactElement, type ReactNode, useContext, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { useMeasuredElementSize } from "@/hooks/useMeasuredElementSize";
import { useRootFontPx } from "@/hooks/useRootFontPx";
import type { DatabaseHandle, ExplorerBook, OpeningBookHandle, Player } from "@/bindings";
import { PanelAreaChromeContext } from "@/components/boards/PanelArea";
import { IconAction } from "@/components/common/IconAction";
import { runUnlessCancelled } from "@/components/files/notifyError";
import {
  type ExplorerFurtherColumn,
  type ExplorerOnlineSource,
  explorerBooksAtom,
  explorerComparisonParAtom,
  explorerGamesSourceFamily,
  type ExplorerReveal,
  explorerHeaderCollapsedAtom,
  isPlayersComparisonSource,
  lichessOptionsAtom,
  masterOptionsAtom,
  removeExplorerBookAtom,
} from "@/state/atoms";
import { explorerBookKey, MAX_EXPLORER_BOOKS, withExplorerBook } from "@/state/explorerBooks";
import { type ExplorerFilters, isDefaultExplorerFilters } from "@/state/explorerFilters";
import {
  type PlayerDatabaseStatus,
  type PlayerEntry,
  type PlayersComparison,
  withoutPlayer,
  withPlayerAdded,
  withPlayerSelected,
  withSelectedPlayerChanged,
} from "@/state/explorerPlayers";
import { databaseHandleFromKey, databaseHandleKey } from "@/utils/db";
import { MAX_SHOWN_PLAYERS, playerIdentity } from "@/utils/pathCapabilities";
import classes from "./DatabasePanel.module.css";
import { addFurtherColumn, playerDatabaseStatus } from "./explorerComparison";
import ExplorerSourceHeader, { ExplorerSourceCaption } from "./ExplorerSourceHeader";
import {
  AddSourceMenu,
  groupedChoices,
  RemoveAction,
  type SelectGroup,
  type SelectItem,
  SourceSelect,
  TitledSource,
} from "./ExplorerSourceControls";
import FindPlayerPopover from "./FindPlayerPopover";
import {
  lichessFiltersActive,
  localFilterButtonLabel,
  localFilterSummary,
  masterFiltersActive,
} from "./filterSummary";
import {
  headerActionsPlacement,
  headerActionsReserveRem,
  sourcesStacked,
} from "./headerActionsFit";
import LichessOptionsPanel from "./options/LichessOptionsPanel";
import LocalFiltersForm from "./options/LocalFiltersForm";
import MasterOptionsPanel from "./options/MastersOptionsPanel";
import TimeClassToggles from "./options/TimeClassToggles";
import { PlayerTabButtons, PlayerTabStrip, playerResultLabel } from "./PlayerTabs";
import PositionSearchControl from "./PositionSearchControl";
import type { ExplorerColumns } from "./useExplorerColumns";
import type { useExplorerFilters } from "./useExplorerFilters";

const ONLINE_SOURCES: readonly ExplorerOnlineSource[] = ["lch_all", "lch_master"];

function isOnlineSource(value: string | null): value is ExplorerOnlineSource {
  return value === "lch_all" || value === "lch_master";
}

/** The source lists' values for the added books, and for the entry that adds one. */
const BOOK_VALUE_PREFIX = "book:";
const ADD_BOOK_VALUE = "add-book";
const bookValue = (book: ExplorerBook) => `${BOOK_VALUE_PREFIX}${explorerBookKey(book)}`;

/** Every source's caption while the controls are folded: each names whatever narrows its numbers. */
function CollapsedCaptions({
  columns,
  sharedComparisonFilters,
}: {
  columns: ExplorerColumns;
  sharedComparisonFilters: ExplorerFilters;
}) {
  const { t } = useTranslation();
  const lichessOptions = useAtomValue(lichessOptionsAtom);
  const masterOptions = useAtomValue(masterOptionsAtom);
  const { first, comparison, furtherShown, onlineName, effectiveLocalOptions } = columns;
  const onlineFiltered = (source: ExplorerOnlineSource) =>
    source === "lch_all"
      ? lichessFiltersActive(lichessOptions)
      : masterFiltersActive(masterOptions);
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
  return [
    first.kind === "local" ? (
      localCaption({
        key: "primary",
        name: columns.primaryTitle,
        filters: columns.primaryFilters.filters,
        playerName: columns.primaryPlayerName,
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
        filters: columns.comparisonFilters.filters,
        playerName: columns.comparisonPlayerName,
      }),
    comparison.kind === "players" &&
      localCaption({
        key: "comparison",
        name: columns.playerTabTitle,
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
            filters: columns.pinnedReferenceFilters.filters,
            playerName: columns.pinnedReferencePlayerName,
          })
        : onlineCaption(column.id, column.id),
    ),
  ];
}

/**
 * The explorer's header: each source's select and filters (or, folded, its caption), the player
 * tabs, the icons that add a source, search a position and fold the controls or the games, and the
 * notice for an unreadable comparison database.
 */
export default function ExplorerHeader({
  columns,
  revealed,
  setReveal,
  gamesToggle,
}: {
  columns: ExplorerColumns;
  /** This tab's one-off reveal of the folded controls or games, or `null`. */
  revealed: ExplorerReveal | null;
  setReveal: (reveal: ExplorerReveal | null) => void;
  /** The games fold icon's state, or `null` while there is no games section to fold. */
  gamesToggle: { visible: boolean; toggle: () => void } | null;
}) {
  const { t } = useTranslation();
  const {
    pinned,
    books,
    first,
    firstBook,
    comparison,
    furtherShown,
    furtherChoices,
    furtherContext,
    availableReference,
    readableDatabases,
    listedDatabases,
    dbSelectData,
    effectiveReferenceDatabase,
    selectedReferenceDatabase,
    comparisonFilters,
    pinnedReferenceFilters,
    onlineName,
    parToggleColumn,
    statsSources,
    showingLocalSource,
    debouncedFen,
    setFirstSource,
    setPinnedDatabase,
    setReferenceDatabase,
    setStoredComparison,
    setPinnedComparison,
    setFurtherColumns,
    removeComparison,
  } = columns;
  const setBooks = useSetAtom(explorerBooksAtom);
  const removeBook = useSetAtom(removeExplorerBookAtom);
  const setGamesSource = useSetAtom(useTabAtom(explorerGamesSourceFamily));
  const [comparisonPar, setComparisonPar] = useAtom(explorerComparisonParAtom);

  const onlineFilters = (source: ExplorerOnlineSource) =>
    source === "lch_all" ? <LichessOptionsPanel /> : <MasterOptionsPanel />;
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
  const firstSelectData: SelectItem[] | SelectGroup[] = pinned
    ? dbSelectData
    : groupedChoices(t, dbSelectData, bookChoices(), onlineSourceChoices());
  const comparisonBookChoices = bookChoices(firstBook);
  const comparisonSelectData = groupedChoices(
    t,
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
        source.fixedTitle !== undefined ? (
          <TitledSource title={source.fixedTitle} />
        ) : (
          <SourceSelect
            data={source.choices ?? []}
            value={source.database ? databaseHandleKey(source.database) : null}
            choose={source.choose ?? (() => undefined)}
            placeholder={source.name ? undefined : t("Board.Database.SelectReference")}
            name={source.name}
          />
        )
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
  const removeComparisonAction = (
    <RemoveAction label={t("Board.Database.RemoveComparison")} onClick={removeComparison} />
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
          binding: columns.primaryFilters,
          playerName: columns.primaryPlayerName,
        })
      : first.kind === "book"
        ? bookSourceHeader({
            key: "primary",
            book: first.book,
            select: (
              <SourceSelect
                data={firstSelectData}
                value={bookValue(first.book)}
                choose={chooseFirstSource}
              />
            ),
          })
        : onlineSourceHeader({
            key: "primary",
            online: first.source,
            select: (
              <SourceSelect
                data={firstSelectData}
                value={first.source}
                choose={chooseFirstSource}
              />
            ),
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
          playerName: columns.comparisonPlayerName,
          action: removeComparisonAction,
        })
      : comparison.kind === "players"
        ? playersHeader(comparison.shown, comparison.selected)
        : comparison.kind === "online"
          ? onlineSourceHeader({
              key: "comparison",
              online: comparison.source,
              select: (
                <SourceSelect
                  data={comparisonSelectData}
                  value={comparison.source}
                  choose={chooseComparison}
                  name={t("Board.Database.CompareWith")}
                />
              ),
              action: removeComparisonAction,
            })
          : comparison.kind === "book"
            ? bookSourceHeader({
                key: "comparison",
                book: comparison.book,
                select: (
                  <SourceSelect
                    data={comparisonSelectData}
                    value={bookValue(comparison.book)}
                    choose={chooseComparison}
                    name={t("Board.Database.CompareWith")}
                  />
                ),
                action: removeComparisonAction,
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
          playerName: columns.pinnedReferencePlayerName,
          action: (
            <RemoveAction
              label={t("Board.Database.RemoveReference")}
              onClick={() =>
                setFurtherColumns((entries) => entries.filter((entry) => entry !== "reference"))
              }
            />
          ),
        })
      : onlineSourceHeader({
          key: column.id,
          online: column.id,
          select: <TitledSource title={onlineName(column.id)} />,
          action: (
            <RemoveAction
              label={t("Board.Database.RemoveColumn")}
              onClick={() =>
                setFurtherColumns((entries) => entries.filter((entry) => entry !== column.id))
              }
            />
          ),
        }),
  );

  const [storedCollapsed, setStoredCollapsed] = useAtom(explorerHeaderCollapsedAtom);
  // The panel asks for a database through its select, so the controls stay open until the list
  // has answered with one. The stored preference is left as it is.
  const needsDatabase =
    first.kind === "local" &&
    !effectiveReferenceDatabase &&
    (columns.databases !== undefined || columns.databasesFailure !== undefined);
  const collapsed = storedCollapsed && !needsDatabase && !revealed?.header;

  const addFurther = (id: ExplorerFurtherColumn) =>
    setFurtherColumns((entries) => addFurtherColumn(entries, id, furtherContext));
  const furtherMenuItems = furtherChoices.flatMap((id): SelectItem[] => {
    if (id !== "reference") return [{ value: id, label: onlineName(id) }];
    if (availableReference.kind !== "database") return [];
    return [{ value: id, label: availableReference.title }];
  });
  const furtherLocalItems = furtherMenuItems.filter((item) => item.value === "reference");
  const furtherOnlineItems = furtherMenuItems.filter((item) => item.value !== "reference");

  const panelChrome = useContext(PanelAreaChromeContext);
  const inPanelTile = panelChrome !== null;

  // Expanded, the position search and the one menu that adds a source join the gear and the
  // games toggle; `canCompare` (one unpinned source) and `canAddFurther` (pinned) never coincide.
  const showsPositionSearch = !collapsed && showingLocalSource;
  const showsAddSource = !collapsed && (canCompare || canAddFurther);
  const headerIconCount =
    Number(showsPositionSearch) + Number(showsAddSource) + 1 + Number(gamesToggle !== null);
  const headerActions = (
    <>
      {showsPositionSearch && <PositionSearchControl boardFen={debouncedFen} />}
      {showsAddSource &&
        (canCompare ? (
          findPlayerPopover(
            // The menu is no element to anchor to, so Find player opens below this wrapper.
            <Box component="span" display="inline-flex">
              <AddSourceMenu
                label={t("Board.Database.CompareWith")}
                groups={comparisonSelectData}
                choose={chooseComparison}
                findPlayerItem={
                  readableDatabases.length > 0 && (
                    <>
                      <Menu.Label>{t("Board.Database.Players.Tabs")}</Menu.Label>
                      <Menu.Item onClick={() => setFindPlayerOpen(true)}>
                        {t("Board.Database.Players.FindMenu")}
                      </Menu.Item>
                    </>
                  )
                }
              />
            </Box>,
            effectiveReferenceDatabase,
          )
        ) : (
          <AddSourceMenu
            label={t("Board.Database.AddColumn")}
            groups={groupedChoices(t, furtherLocalItems, [], furtherOnlineItems)}
            choose={(value) => addFurther(value as ExplorerFurtherColumn)}
          />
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
      {gamesToggle && (
        <IconAction
          label={
            gamesToggle.visible ? t("Board.Database.HideGames") : t("Board.Database.ShowGames")
          }
          variant="subtle"
          size="sm"
          pressed={gamesToggle.visible}
          style={{
            transition: "transform 200ms ease",
            transform: gamesToggle.visible ? "rotate(180deg)" : "none",
          }}
          onClick={gamesToggle.toggle}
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

  return (
    <>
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
            <CollapsedCaptions
              columns={columns}
              sharedComparisonFilters={sharedComparisonFilters}
            />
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
    </>
  );
}
