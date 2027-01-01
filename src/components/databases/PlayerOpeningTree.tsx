import {
  Alert,
  Button,
  Group,
  Select,
  SegmentedControl,
  Skeleton,
  Stack,
  Text,
  Tooltip,
} from "@mantine/core";
import type { Color, Move } from "chessops";
import { makeSan } from "chessops/san";
import dayjs from "dayjs";
import { useMergedRef } from "@mantine/hooks";
import { ChevronLeft, RotateCcw } from "lucide-react";
import {
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Trans, useTranslation } from "react-i18next";
import type {
  DatabaseHandle,
  NormalizedGame,
  Player,
  PlayerGameInfo,
  PositionStats,
  SiteTimeControls,
} from "@/bindings";
import { useFormatSan } from "@/hooks/useFormatSan";
import { fitSelectProps } from "@/components/common/fitSelectProps";
import { IconAction } from "@/components/common/IconAction";
import { isBackgroundRowClick, rowWheelOpen } from "@/components/common/gameOpen";
import { useOpenDatabaseGame } from "@/components/common/useOpenDatabaseGame";
import PuzzleBoardSurface from "@/components/puzzles/PuzzleBoardSurface";
import type { OnlineStatistics } from "@/components/home/PersonalCard";
import {
  ALL_ACCOUNTS,
  ALL_WEBSITES,
  siteTimeControls,
} from "@/components/home/PersonalCardPanels/overviewStatistics";
import ResultsChart from "@/components/home/PersonalCardPanels/ResultsChart";
import type { OverviewFiltersProps } from "@/components/home/PersonalCardPanels/statisticsFilters";
import TimeControlFilter from "@/components/home/PersonalCardPanels/TimeControlFilter";
import { useTimeControlFilter } from "@/components/home/PersonalCardPanels/useTimeControlFilter";
import DatabaseLoader from "@/components/panels/database/DatabaseLoader";
import {
  type LocalExplorerResult,
  mergeLocalOpenings,
  useLocalExplorer,
} from "@/components/panels/database/useLocalExplorer";
import { positionFromFen, parseSanOrUci } from "@/utils/chessops";
import { databaseGameHeaders } from "@/utils/databaseGameTree";
import { MIN_OPENING_BOARD_SIZE_REM } from "@/state/openingBoardSize";
import { databaseHandleKey, type LocalOptions } from "@/utils/db";
import { formatNumberedMove, formatPercent, numberMoves } from "@/utils/format";
import { isHotkeySuppressed } from "@/utils/keyboardOwnership";
import { formatPgnYearMonth } from "@/utils/pgnDate";
import { isTextField } from "@/utils/textField";
import { type PlayerTimeControl, reviewTimeClassesOf } from "@/utils/timeControl";
import GamePreview from "./GamePreview";
import { sectionYearTotals, summarizeRecentGames, type RecentGamesSummary } from "./openingRecency";
import { type OnlineGames, useOnlineGames } from "./useOnlineGames";
import PlayerOpeningRecency from "./PlayerOpeningRecency";
import {
  EMPTY_OPENING_KEY_STATE,
  OPENING_NAVIGATION_KEYS,
  type OpeningCandidate,
  type OpeningKeyState,
  openingKeyAction,
  shownOpeningHighlight,
} from "./openingTreeKeyboard";
import { playerOpeningLine } from "./playerOpeningLine";
import { usePrepareOpponentOnBoard } from "./prepareOpponentOnBoard";
import { PrepareOnBoardButton } from "./PrepareOnBoardButton";
import { useOpeningBoardSize } from "./useOpeningBoardSize";
import classes from "./PlayerOpeningTree.module.css";

/** One player in one database; `label` names the database when several are merged. */
export type OpeningTreeSource = {
  key: string;
  label: string;
  file: DatabaseHandle;
  player: number;
  /** The time controls to keep, by site; absent applies no filter. */
  siteTimeControls?: SiteTimeControls;
};

type SourceQuery = { source: OpeningTreeSource; options: LocalOptions };
type SourceResult = { source: OpeningTreeSource; result: LocalExplorerResult };
type OpeningTreeVariant = "database" | "account";
type CombinedResults = ReturnType<typeof combineSourceResults>;

/** The online games' search, or why there is none. */
type OnlineSearch =
  | { kind: "found"; source: OpeningTreeSource }
  | { kind: "pending" }
  | { kind: "unavailable" };

type DatabasePlayerTreeProps = {
  player: Player;
  file: DatabaseHandle;
  /** The statistics of the player's games in `file`; the Time control filter reads them. */
  info: PlayerGameInfo;
  /** The statistics of the linked opponent's online games. */
  onlineInfo?: OnlineStatistics;
} & OverviewFiltersProps;

/** The opening tree of a database player; another player or database starts it anew. */
export default function PlayerOpeningTree(props: DatabasePlayerTreeProps) {
  const key = `${databaseHandleKey(props.file)}:${props.player.id}`;
  return <DatabasePlayerTree key={key} sourceKey={key} {...props} />;
}

function DatabasePlayerTree({
  player,
  file,
  info,
  onlineInfo,
  filters: heldFilters,
  onFiltersChange,
  sourceKey,
}: DatabasePlayerTreeProps & { sourceKey: string }) {
  const { t } = useTranslation();
  const online = useOnlineGames(player, file);
  const onlineSites = onlineInfo?.kind === "ready" ? onlineInfo.info.site_stats_data : undefined;
  const bothInfos = useMemo(
    () => ({ site_stats_data: [...(info.site_stats_data ?? []), ...(onlineSites ?? [])] }),
    [info, onlineSites],
  );
  // Only the time controls are offered here, so a website chosen in Overview does not filter.
  const timeControlFilter = useTimeControlFilter(
    bothInfos,
    ALL_WEBSITES,
    ALL_ACCOUNTS,
    heldFilters.timeControls,
    (timeControls) => onFiltersChange({ timeControls }),
  );
  const filters = { website: ALL_WEBSITES, timeControls: timeControlFilter.selected };
  // The online games are searched for their own player, with the same filters and position.
  const onlineSearch = (): OnlineSearch | undefined => {
    if (!online) return undefined;
    if (online.lookup.kind !== "found") return online.lookup;
    const source: OpeningTreeSource = {
      key: `online:${databaseHandleKey(online.file)}:${online.lookup.player}`,
      label: "",
      file: online.file,
      player: online.lookup.player,
    };
    if (filters.timeControls.length === 0) return { kind: "found", source };
    // Which time controls to ask for is known only from the online games' statistics.
    if (onlineInfo?.kind !== "ready") return onlineInfo ?? { kind: "pending" };
    return {
      kind: "found",
      source: { ...source, siteTimeControls: siteTimeControls(onlineInfo.info, filters) },
    };
  };
  return (
    <OpeningTree
      variant="database"
      name={
        player.name?.split(",")[0].trim() ||
        t("Databases.OpeningTree.Player", { defaultValue: "Player" })
      }
      tabName={player.name ?? ""}
      sources={[
        {
          key: sourceKey,
          label: "",
          file,
          player: player.id,
          siteTimeControls: siteTimeControls(info, filters),
        },
      ]}
      online={online}
      onlineSearch={onlineSearch()}
      timeControls={timeControlFilter.selected}
      timeControlFilter={timeControlFilter}
    />
  );
}

/** The opening tree of an account player, merged over every source given. */
export function AccountOpeningTree({
  name,
  sources,
  timeControls,
}: {
  name: string;
  sources: OpeningTreeSource[];
  /** The ticked time controls, handed on to the board; each source carries its own filter. */
  timeControls: readonly PlayerTimeControl[];
}) {
  return (
    <OpeningTree
      variant="account"
      name={name}
      tabName={name}
      sources={sources}
      timeControls={timeControls}
    />
  );
}

/** Mounts one unchanged single-database explorer query per source and hands all results on. */
function ExplorerSources({
  queries,
  collected = [],
  children,
}: {
  queries: SourceQuery[];
  collected?: SourceResult[];
  children: (results: SourceResult[]) => ReactNode;
}) {
  if (queries.length === 0) return children(collected);
  const [head, ...rest] = queries;
  return (
    <ExplorerSource key={head.source.key} query={head} rest={rest} collected={collected}>
      {children}
    </ExplorerSource>
  );
}

function ExplorerSource({
  query,
  rest,
  collected,
  children,
}: {
  query: SourceQuery;
  rest: SourceQuery[];
  collected: SourceResult[];
  children: (results: SourceResult[]) => ReactNode;
}) {
  const result = useLocalExplorer(
    { ...query.options, include_unknown_results: true, sample_order: "date" },
    true,
  );
  return (
    <ExplorerSources queries={rest} collected={[...collected, { source: query.source, result }]}>
      {children}
    </ExplorerSources>
  );
}

/** Sources that answered are merged; the ones that could not be searched are named once each. */
function combineSourceResults(results: SourceResult[]) {
  const pending = results.find(({ result }) => result.loading);
  const settled = results.filter(({ result }) => !result.loading);
  const failures = new Map<string, { label: string; error: string }>();
  for (const { source, result } of settled) {
    if (result.error !== undefined) {
      failures.set(`${source.label}\n${result.error}`, {
        label: source.label,
        error: result.error,
      });
    }
  }
  const answered = settled.filter(({ result }) => result.error === undefined);
  return {
    loading: pending !== undefined,
    progressId: (pending ?? results[0])?.result.progressId ?? "",
    failures: [...failures.values()],
    // Without any source there is nothing to fail: the tree is empty, not broken.
    failed: answered.length === 0 && failures.size > 0,
    ...mergeLocalOpenings(
      answered.map(({ source, result }) => ({
        source,
        openings: result.openings,
        games: result.games,
      })),
    ),
  };
}

/** 0 is the database's unrated value ("-" or "0" in the PGN), shown like a missing rating. */
export function formatOpponentRating(elo: number | null | undefined) {
  return elo != null && elo > 0 ? elo : "–";
}

function failureText({ label, error }: { label: string; error: string }) {
  return label ? `${label}: ${error}` : error;
}

function OpeningTree({
  variant,
  name,
  tabName,
  sources,
  online,
  onlineSearch,
  timeControls,
  timeControlFilter,
}: {
  variant: OpeningTreeVariant;
  name: string;
  tabName: string;
  sources: OpeningTreeSource[];
  /** Shown as a second section here and as a second column on the board that "Prepare on board" opens. */
  online?: OnlineGames;
  /** The search behind that section; given with `online`. */
  onlineSearch?: OnlineSearch;
  /** The ticked time controls, handed on to the board. */
  timeControls: readonly PlayerTimeControl[];
  /** Absent offers no Time control filter. */
  timeControlFilter?: ReturnType<typeof useTimeControlFilter>;
}) {
  const { t } = useTranslation();
  const [color, setColor] = useState<Color>("white");
  const [since, setSince] = useState({ preset: "all", startDate: undefined as string | undefined });
  const [moves, setMoves] = useState<string[]>([]);
  const [keyState, setKeyState] = useState<OpeningKeyState>(EMPTY_OPENING_KEY_STATE);
  // The candidate rows of the last committed tables, tagged with the position they belong to.
  const candidatesRef = useRef<CandidateState>({ fen: "", candidates: null });
  const rootRef = useRef<HTMLDivElement>(null);
  const line = useMemo(() => playerOpeningLine(moves, color), [moves, color]);
  const formatSan = useFormatSan();
  const lineText = useMemo(
    () =>
      numberMoves(line.sans, 0)
        .map((move) => formatNumberedMove(move, formatSan))
        .join(" "),
    [line.sans, formatSan],
  );
  const [position] = useMemo(() => positionFromFen(line.fen), [line.fen]);
  const board = useOpeningBoardSize();
  const colorLabel = t("Databases.OpeningTree.PlayerPlays", {
    defaultValue: "{{name}} plays:",
    name,
  });
  const sinceOptions = [
    {
      value: "all",
      label: t("Databases.OpeningTree.AllGames", { defaultValue: "All games" }),
    },
    {
      value: "5",
      label: t("Databases.OpeningTree.FiveYears", { defaultValue: "5 years" }),
    },
    { value: "2", label: t("Databases.OpeningTree.TwoYears", { defaultValue: "2 years" }) },
    { value: "1", label: t("Databases.OpeningTree.OneYear", { defaultValue: "1 year" }) },
  ];
  const slowPair = timeControlFilter?.options
    .filter(({ value }) => value === "rapid" || value === "classical")
    .map(({ label }) => label)
    .join(", ");
  const queryFor = (source: OpeningTreeSource): SourceQuery => ({
    source,
    options: {
      path: source.file,
      player: source.player,
      player_database: databaseHandleKey(source.file),
      color,
      fen: line.fen,
      type: "exact",
      result: "any",
      ...(since.startDate ? { start_date: since.startDate } : {}),
      ...(source.siteTimeControls ? { site_time_controls: source.siteTimeControls } : {}),
    },
  });
  const queries = sources.map(queryFor);
  const onlineSource = onlineSearch?.kind === "found" ? onlineSearch.source : undefined;
  const searched = onlineSource ? [...queries, queryFor(onlineSource)] : queries;
  // A selection belongs to the sources and filters it was made under.
  const scope = JSON.stringify(
    searched.map(({ source: { key, siteTimeControls } }) => [key, siteTimeControls]),
  );
  const [selected, setSelected] = useState<{
    source: OpeningTreeSource;
    game: NormalizedGame;
  } | null>(null);
  const [selectionScope, setSelectionScope] = useState(scope);
  if (selectionScope !== scope) {
    setSelectionScope(scope);
    setSelected(null);
  }
  const { preparing, prepare: prepareOnBoard } = usePrepareOpponentOnBoard();
  const gameOpen = useOpenDatabaseGame(
    ({ source, game }: { source: OpeningTreeSource; game: NormalizedGame }) => ({
      game,
      database: source.file,
      targetFens: [line.fen],
    }),
    { fromPreview: true },
  );
  const rootRefs = useMergedRef(board.rootRef, rootRef);
  // A move, back or reset re-renders the rows and buttons; focus on the card root survives that.
  const focusRoot = () => rootRef.current?.focus({ preventScroll: true });
  const changeMoves = (next: string[], nextKeyState = EMPTY_OPENING_KEY_STATE) => {
    focusRoot();
    setSelected(null);
    setMoves(next);
    setKeyState(nextKeyState);
  };
  const playOnBoard = (move: Move) => {
    if (position) advance(makeSan(position, move));
  };
  const advance = (san: string) => {
    if (position && parseSanOrUci(position, san)) changeMoves([...moves, san]);
  };
  const goBack = () => {
    if (moves.length > 0)
      changeMoves(moves.slice(0, -1), { highlight: null, returnMove: moves[moves.length - 1] });
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!OPENING_NAVIGATION_KEYS.has(event.key)) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    if (event.nativeEvent.isComposing || event.defaultPrevented) return;
    if (isHotkeySuppressed(event.nativeEvent, event.currentTarget)) return;
    const target = event.target;
    if (!(target instanceof Element) || target.closest(OUTSIDE_KEY_REGION_SELECTOR)) return;
    if (isTextField(target) || target.closest("input, select")) return;
    // Buttons and other controls keep their own Enter; a move row's Enter is the card's.
    if (
      event.key === "Enter" &&
      target !== event.currentTarget &&
      !target.closest(MOVE_ROW_SELECTOR)
    )
      return;
    const reported = candidatesRef.current;
    const candidates = reported.fen === line.fen ? reported.candidates : null;
    let action = openingKeyAction(event.key, keyState, line.fen, candidates, !moves.length);
    // Enter on a focused move row plays that row unless a highlight is shown: one Enter path.
    const rowMove = target.closest(MOVE_ROW_SELECTOR)?.getAttribute("data-opening-move-row");
    if (action.kind === "ignore" && event.key === "Enter" && rowMove) {
      action = { kind: "play", san: rowMove };
    }
    if (action.kind === "ignore") return;
    event.preventDefault();
    event.stopPropagation();
    switch (action.kind) {
      case "back":
        goBack();
        break;
      case "play":
        advance(action.san);
        break;
      case "highlight":
        focusRoot();
        setKeyState({ ...keyState, highlight: action.highlight });
        break;
      case "clear":
        setKeyState({ ...keyState, highlight: null });
        break;
      case "none":
        break;
    }
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest(OUTSIDE_KEY_REGION_SELECTOR)) return;
    if (target.closest(POINTER_FOCUS_SELECTOR)) focusRoot();
  };
  const prepare = () => {
    // The board's explorer reads one database, so only a single source can be pinned there.
    const pinned = queries.length === 1 ? queries[0] : undefined;
    return prepareOnBoard({
      ...(pinned
        ? {
            pin: {
              file: pinned.source.file,
              player: pinned.source.player,
              color,
              startDate: since.startDate,
              timeClasses: reviewTimeClassesOf(timeControls),
            },
          }
        : { color }),
      online,
      includeReference: variant === "database",
      tabName,
      initialTree: line.tree,
    });
  };

  return (
    // Focused only programmatically (a press on the board or the moves, a move), never a Tab stop,
    // and without a ring: the board and the highlighted row show where the keys go.
    <Stack
      className={`${classes.root} mantine-focus-never`}
      gap="sm"
      ref={rootRefs}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onPointerDown={onPointerDown}
      data-player-opening-tree
    >
      <div className={classes.toolbar} data-opening-toolbar>
        <Text size="sm" className="wrap-anywhere">
          {colorLabel}
        </Text>
        <SegmentedControl
          aria-label={colorLabel}
          value={color}
          onChange={(value) => {
            setColor(value as Color);
            setSelected(null);
            setKeyState(EMPTY_OPENING_KEY_STATE);
          }}
          data={[
            { value: "white", label: t("Fen.White") },
            { value: "black", label: t("Fen.Black") },
          ]}
        />
        <Select
          className={classes.since}
          size="xs"
          allowDeselect={false}
          label={t("Databases.OpeningTree.Since", { defaultValue: "Since" })}
          value={since.preset}
          onChange={(preset) => {
            if (preset == null) return;
            setSince({
              preset,
              startDate:
                preset === "all"
                  ? undefined
                  : dayjs().subtract(Number(preset), "year").format("YYYY.MM.DD"),
            });
            setSelected(null);
            setKeyState(EMPTY_OPENING_KEY_STATE);
          }}
          data={sinceOptions}
          {...fitSelectProps(sinceOptions)}
        />
        {timeControlFilter && (
          <TimeControlFilter
            options={timeControlFilter.options}
            selected={timeControlFilter.selected}
            setSelected={(next) => {
              timeControlFilter.setSelected(next);
              setKeyState(EMPTY_OPENING_KEY_STATE);
            }}
            className={classes.since}
            pt={0}
            size="xs"
            // Wide enough to name the pair without fast games, "Rapid, Classical".
            {...fitSelectProps([...timeControlFilter.options, slowPair ?? ""])}
          />
        )}
        <Text
          size="sm"
          className={classes.notation}
          data-opening-sequence
          data-opening-sequence-moves={lineText ? true : undefined}
        >
          {lineText || t("Databases.OpeningTree.Start", { defaultValue: "Start position" })}
        </Text>
        <div className={classes.actions}>
          <IconAction
            label={t("Common.MoveControls.Previous")}
            disabled={!moves.length}
            onClick={goBack}
          >
            <ChevronLeft size={16} />
          </IconAction>
          <IconAction
            label={t("Databases.OpeningTree.Reset", { defaultValue: "Reset to start" })}
            disabled={!moves.length}
            onClick={() => changeMoves([])}
          >
            <RotateCcw size={16} />
          </IconAction>
          <PrepareOnBoardButton
            loading={preparing}
            onClick={() => void prepare()}
            label={
              variant === "account"
                ? t("Databases.OpeningTree.Analyse", { defaultValue: "Analyze on board" })
                : undefined
            }
          />
        </div>
      </div>
      <Text size="sm" c="dimmed" className="wrap-anywhere">
        {variant === "account"
          ? color === "white"
            ? t("Databases.OpeningTree.AccountWhiteHint", {
                defaultValue: "Showing games where {{name}} has White.",
                name,
              })
            : t("Databases.OpeningTree.AccountBlackHint", {
                defaultValue: "Showing games where {{name}} has Black.",
                name,
              })
          : color === "white"
            ? t("Databases.OpeningTree.WhiteHint", {
                defaultValue: "Showing games where {{name}} has White. You prepare with Black.",
                name,
              })
            : t("Databases.OpeningTree.BlackHint", {
                defaultValue: "Showing games where {{name}} has Black. You prepare with White.",
                name,
              })}
      </Text>
      <ExplorerSources queries={searched}>
        {(results) => {
          const primary = combineSourceResults(
            results.filter(({ source }) => source.key !== onlineSource?.key),
          );
          const sections: OpeningSection[] = [
            {
              key: "primary",
              title: online
                ? t("Databases.OpeningTree.OverTheBoard", { defaultValue: "Over the board" })
                : undefined,
              combined: primary,
            },
          ];
          if (online) {
            sections.push({
              key: "online",
              title: t("Databases.OpeningTree.Online", { defaultValue: "Online" }),
              combined: onlineSource
                ? combineSourceResults(
                    results.filter(({ source }) => source.key === onlineSource.key),
                  )
                : onlineSearch?.kind === "pending"
                  ? { ...EMPTY_RESULTS, loading: true }
                  : {
                      ...EMPTY_RESULTS,
                      failed: true,
                      failures: [
                        {
                          label: "",
                          error: t("Databases.OpeningTree.OnlineUnavailable", {
                            defaultValue: "The online games could not be read.",
                          }),
                        },
                      ],
                    },
            });
          }
          // A table still loading has no rows of the shown position yet; a failed one has none.
          const candidates: OpeningCandidate[] | null = sections.some(
            ({ combined }) => combined.loading,
          )
            ? null
            : sections.flatMap(({ key, combined }) =>
                combined.failed
                  ? []
                  : combined.openings
                      .filter((row) => row.move !== "*")
                      .map((row) => ({ section: key, san: row.move })),
              );
          const highlight = shownOpeningHighlight(keyState, line.fen, candidates);
          const isSelected = (source: OpeningTreeSource, game: NormalizedGame) =>
            selected?.source.key === source.key && selected.game.id === game.id;
          const sectionRecentGames = sections.map((section) => ({
            section,
            recent: summarizeRecentGames(section.combined.openings),
          }));
          const summaryParts = sectionRecentGames
            .map(({ section, recent }) => renderRecentGamesSummaryPart(section, recent, formatSan))
            .filter((part): part is ReactNode => part !== null);
          return (
            <>
              <CandidatesReport fen={line.fen} candidates={candidates} into={candidatesRef} />
              {!primary.loading && !primary.failed && primary.failures.length > 0 && (
                <Alert
                  color="warning"
                  title={t("Databases.OpeningTree.PartialSources", {
                    defaultValue: "Some games are missing. These databases could not be searched:",
                  })}
                  data-opening-partial
                >
                  {primary.failures.map((failure) => (
                    <Text key={failureText(failure)} size="sm" className="wrap-anywhere">
                      {failureText(failure)}
                    </Text>
                  ))}
                </Alert>
              )}
              <div className={classes.body} style={board.bodyStyle} data-opening-body>
                <div
                  className={classes.board}
                  ref={board.boardRef}
                  data-opening-board
                  data-fen={line.fen}
                >
                  <PuzzleBoardSurface
                    position={position}
                    orientation={color}
                    lastMove={line.lastMove}
                    canPlay={position !== null && !position.isEnd()}
                    onMove={playOnBoard}
                    drawable={{ enabled: false }}
                  />
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={t("Databases.OpeningTree.ResizeBoard", {
                      defaultValue: "Resize board",
                    })}
                    aria-valuemin={MIN_OPENING_BOARD_SIZE_REM}
                    aria-valuemax={board.maxRem}
                    aria-valuenow={board.sizeRem}
                    tabIndex={0}
                    className={classes.boardHandle}
                    data-dragging={board.dragging ? "true" : undefined}
                    data-opening-board-resize
                    {...board.handleProps}
                  />
                </div>
                <Stack gap="sm" miw={0}>
                  {summaryParts.length > 0 && (
                    <Text size="sm" className={classes.recentSummary} data-opening-recent-summary>
                      <Trans
                        i18nKey="Databases.OpeningTree.Recent.Summary"
                        components={{ parts: <SummaryParts parts={summaryParts} /> }}
                      />
                    </Text>
                  )}
                  {sectionRecentGames.map(({ section, recent }) => (
                    <MovesPanel
                      key={section.key}
                      section={section}
                      recent={recent}
                      name={name}
                      color={color}
                      highlighted={highlight?.section === section.key ? highlight.san : null}
                      onMove={advance}
                    />
                  ))}
                </Stack>
              </div>
              {sections.map((section) => (
                <GamesPanel
                  key={section.key}
                  section={section}
                  color={color}
                  isSelected={isSelected}
                  onSelect={(source, game) => setSelected({ source, game })}
                  onOpen={(source, game) => void gameOpen.activate({ source, game })}
                  onOpenInBackground={(source, game) =>
                    void gameOpen.openInBackground({ source, game })
                  }
                />
              ))}
              {selected && (
                <div data-opening-preview>
                  <Group justify="end">
                    <Button
                      size="xs"
                      variant="default"
                      loading={gameOpen.pending}
                      aria-busy={gameOpen.pending}
                      onClick={() => void gameOpen.activate(selected)}
                      data-opening-open
                    >
                      {t("Databases.OpeningTree.Open", { defaultValue: "Open on board" })}
                    </Button>
                  </Group>
                  <div className={classes.preview}>
                    <GamePreview
                      pgn={selected.game.moves}
                      headers={databaseGameHeaders(selected.game)}
                      fitHeight
                    />
                  </div>
                </div>
              )}
            </>
          );
        }}
      </ExplorerSources>
    </Stack>
  );
}

type CandidateState = { fen: string; candidates: OpeningCandidate[] | null };

/** Keys and presses inside these belong to them, not to the card's navigation. */
const OUTSIDE_KEY_REGION_SELECTOR =
  "[data-opening-games-section], [data-opening-preview], [data-opening-board-resize]";
/** A press here makes the card take the arrow keys; toolbar controls keep their own focus. */
const POINTER_FOCUS_SELECTOR =
  "[data-opening-board], [data-opening-moves], [data-opening-sequence]";
const MOVE_ROW_SELECTOR = "[data-opening-move-row]";

/**
 * Hands the rendered tables' candidate rows to the card's key handler, which sits outside the
 * explorer results. Layout effect, so the next key press already sees the rows of the shown position.
 */
function CandidatesReport({
  fen,
  candidates,
  into,
}: {
  fen: string;
  candidates: OpeningCandidate[] | null;
  into: RefObject<CandidateState>;
}) {
  // After every commit, so a discarded render never publishes rows that were not shown.
  useLayoutEffect(() => {
    into.current = { fen, candidates };
  });
  return null;
}

/** Scrolls a row into view when the keyboard highlight lands on it. */
function scrollRowIntoView(row: HTMLTableRowElement | null) {
  row?.scrollIntoView({ block: "nearest" });
}

/** Nothing found and nothing pending: the base of a section that has no search of its own. */
const EMPTY_RESULTS: CombinedResults = {
  loading: false,
  progressId: "",
  failures: [],
  failed: false,
  openings: [],
  games: [],
};

/** How many games reached the position: every continuation, including games that ended there. */
function positionTotal(openings: readonly PositionStats[]) {
  return openings.reduce((sum, row) => sum + row.white + row.draw + row.black + row.unknown, 0);
}

/** One group of the player's games: over the board, or online. `title` is set when both show. */
type OpeningSection = { key: string; title?: string; combined: CombinedResults };

function SectionTitle({ title }: { title?: string }) {
  return title ? (
    <Text size="sm" fw={600} mb="xs" data-opening-section-title>
      {title}
    </Text>
  ) : null;
}

function SummaryParts({ parts }: { parts: ReactNode[] }) {
  return (
    <>
      {parts.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? " · " : null}
          {part}
        </Fragment>
      ))}
    </>
  );
}

function renderRecentGamesSummaryPart(
  section: OpeningSection,
  recent: RecentGamesSummary,
  formatSan: (san: string) => string,
): ReactNode | null {
  if (section.combined.loading || section.combined.failed || recent.windowSize === 0) {
    return null;
  }
  const move = recent.leaders.map(formatSan).join(" / ");
  const played = recent.leaderCount;
  const total = recent.windowSize;
  const tie = recent.leaders.length > 1;
  const key = section.title
    ? tie
      ? "Databases.OpeningTree.Recent.SummarySourceTie"
      : "Databases.OpeningTree.Recent.SummarySourceMove"
    : tie
      ? "Databases.OpeningTree.Recent.SummaryTie"
      : "Databases.OpeningTree.Recent.SummaryMove";
  return (
    <Trans
      i18nKey={key}
      values={{ ...(section.title ? { source: section.title } : {}), move, played, total }}
      components={{ move: <span className={classes.summaryMove} /> }}
    />
  );
}

/** The moves a section's games continue with from the shown position. */
function MovesPanel({
  section: { key, title, combined },
  recent,
  name,
  color,
  highlighted,
  onMove,
}: {
  section: OpeningSection;
  recent: RecentGamesSummary;
  name: string;
  color: Color;
  /** The SAN of this table's keyboard-highlighted row. */
  highlighted: string | null;
  onMove: (san: string) => void;
}) {
  // The compiler otherwise caches Date construction for the lifetime of this mount.
  "use no memo";

  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();
  const { openings, loading, progressId, failures, failed } = combined;
  const total = positionTotal(openings);
  const currentYear = new Date().getFullYear();
  const sectionTotals = sectionYearTotals(openings, currentYear);
  const recentCountLabel =
    recent.windowSize > 0
      ? t("Databases.OpeningTree.Recent.HeaderCount", {
          defaultValue: "Last {{count}} games",
          count: recent.windowSize,
        })
      : t("Databases.OpeningTree.Recent.HeaderEmpty", {
          defaultValue: "Recently",
        });
  const recentSinceLabel =
    recent.windowSize > 0
      ? t("Databases.OpeningTree.Recent.HeaderSince", {
          defaultValue: "since {{date}}",
          date: formatPgnYearMonth(recent.oldestDate),
        })
      : null;
  const compactRecentLabel = recentSinceLabel
    ? `${recentCountLabel} ${recentSinceLabel}`
    : recentCountLabel;
  return (
    <div className={classes.inset} data-opening-section={key}>
      <SectionTitle title={title} />
      {loading && (
        <>
          <DatabaseLoader
            progressId={progressId}
            label={t("Databases.OpeningTree.Searching", {
              defaultValue: "Searching {{name}}'s games…",
              name,
            })}
          />
          <Stack gap="xs" mt="sm" aria-hidden="true" data-opening-skeleton>
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} height="1.5rem" />
            ))}
          </Stack>
        </>
      )}
      {!loading && failed ? (
        <div role="alert">
          {failures.map((failure) => (
            <Text key={failureText(failure)} c="danger" className="wrap-anywhere">
              {failureText(failure)}
            </Text>
          ))}
        </div>
      ) : (
        !loading && (
          <>
            <Text size="sm" mb="xs">
              {t("Databases.OpeningTree.Total", {
                defaultValue: "{{count}} games in this position",
                count: total,
              })}
            </Text>
            {total === 0 ? (
              <Text c="dimmed" size="sm">
                {t("Databases.OpeningTree.Empty", {
                  defaultValue: "No games in this position",
                })}
              </Text>
            ) : (
              <table className={`${classes.table} ${classes.movesTable}`} data-opening-moves>
                <thead>
                  <tr>
                    <th>{t("Databases.OpeningTree.Move", { defaultValue: "Move" })}</th>
                    <th className={classes.number}>{t("Common.Games")}</th>
                    <th className={classes.number}>
                      {recentSinceLabel ? (
                        <span className={classes.recentHeader}>
                          <span>{recentCountLabel} </span>
                          <span className={classes.recentHeaderSince}>{recentSinceLabel}</span>
                        </span>
                      ) : (
                        recentCountLabel
                      )}
                    </th>
                    <th className={classes.number}>
                      {t("Databases.OpeningTree.Score", { defaultValue: "Score" })}
                    </th>
                    <th>{t("Databases.OpeningTree.WDL", { defaultValue: "W/D/L" })}</th>
                    <th className={classes.recencyColumn}>
                      {t("Databases.OpeningTree.LastPlayed", {
                        defaultValue: "Last played",
                      })}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {openings.map((row) => {
                    const won = color === "white" ? row.white : row.black;
                    const lost = color === "white" ? row.black : row.white;
                    const scored = won + row.draw + lost;
                    const terminal = row.move === "*";
                    const recentCount = recent.counts.get(row.move) ?? 0;
                    const isRecentLeader = !terminal && recent.uniqueLeader === row.move;
                    const isHighlighted = !terminal && highlighted === row.move;
                    return (
                      <tr
                        key={row.move}
                        ref={isHighlighted ? scrollRowIntoView : undefined}
                        className={terminal ? classes.terminal : classes.row}
                        tabIndex={terminal ? undefined : 0}
                        aria-selected={isHighlighted ? true : undefined}
                        data-opening-move-row={terminal ? undefined : row.move}
                        data-opening-highlighted={isHighlighted ? true : undefined}
                        // Enter on this row is handled by the card (plays it, or the highlight).
                        onClick={terminal ? undefined : () => onMove(row.move)}
                      >
                        <td
                          style={{
                            fontFamily: terminal
                              ? undefined
                              : "var(--mantine-font-family-monospace)",
                          }}
                        >
                          <span className={classes.compactColumnLabel} data-opening-column-label>
                            {t("Databases.OpeningTree.Move", { defaultValue: "Move" })}
                          </span>
                          {terminal
                            ? t("Databases.OpeningTree.Ended", {
                                defaultValue: "Game ended here",
                              })
                            : formatSan(row.move)}
                        </td>
                        <td className={classes.number}>
                          <span className={classes.compactColumnLabel} data-opening-column-label>
                            {t("Common.Games")}
                          </span>
                          {scored + row.unknown}
                        </td>
                        <td
                          className={`${classes.number} ${isRecentLeader ? classes.recentLeader : ""}`}
                          data-recent-leader={isRecentLeader ? "true" : undefined}
                        >
                          {!terminal && (
                            <>
                              <span
                                className={classes.compactColumnLabel}
                                data-opening-column-label
                              >
                                {compactRecentLabel}
                              </span>
                              {recent.windowSize === 0 ? (
                                "–"
                              ) : (
                                <Tooltip
                                  label={t("Databases.OpeningTree.Recent.Tooltip", {
                                    defaultValue: "{{percent}}% of the last {{count}} games here",
                                    percent: Math.round((recentCount / recent.windowSize) * 100),
                                    count: recent.windowSize,
                                  })}
                                >
                                  <span data-opening-recent-count>
                                    {t("Databases.OpeningTree.Recent.Cell", {
                                      defaultValue: "{{played}} of {{total}}",
                                      played: recentCount,
                                      total: recent.windowSize,
                                    })}
                                  </span>
                                </Tooltip>
                              )}
                            </>
                          )}
                        </td>
                        <td className={classes.number}>
                          <span className={classes.compactColumnLabel} data-opening-column-label>
                            {t("Databases.OpeningTree.Score", {
                              defaultValue: "Score",
                            })}
                          </span>
                          {scored
                            ? formatPercent((won + row.draw / 2) / scored, i18n.language)
                            : "–"}
                        </td>
                        <td className={classes.results}>
                          <span className={classes.compactColumnLabel} data-opening-column-label>
                            {t("Databases.OpeningTree.WDL", { defaultValue: "W/D/L" })}
                          </span>
                          <ResultsChart
                            won={won}
                            draw={row.draw}
                            lost={lost}
                            size="1.125rem"
                            labelThreshold={0.2}
                          />
                        </td>
                        <td className={classes.recencyColumn}>
                          <PlayerOpeningRecency
                            row={row}
                            currentYear={currentYear}
                            sectionTotals={sectionTotals}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </>
        )
      )}
    </div>
  );
}

/** A section's most recent games in the shown position; a click previews, a double click opens. */
function GamesPanel({
  section: { key, title, combined },
  color,
  isSelected,
  onSelect,
  onOpen,
  onOpenInBackground,
}: {
  section: OpeningSection;
  color: Color;
  isSelected: (source: OpeningTreeSource, game: NormalizedGame) => boolean;
  onSelect: (source: OpeningTreeSource, game: NormalizedGame) => void;
  onOpen: (source: OpeningTreeSource, game: NormalizedGame) => void;
  onOpenInBackground: (source: OpeningTreeSource, game: NormalizedGame) => void;
}) {
  const { t } = useTranslation();
  const { openings, games, loading, failed } = combined;
  if (loading || failed || games.length === 0) return null;
  const total = positionTotal(openings);
  return (
    <Stack gap="sm" data-opening-games-section={key}>
      <SectionTitle title={title} />
      {total > games.length && (
        <Text size="xs" c="dimmed">
          {t("Databases.OpeningTree.Truncated", {
            defaultValue: "Showing the most recent {{shown}} of {{total}}",
            shown: games.length,
            total,
          })}
        </Text>
      )}
      <div className={`${classes.inset} ${classes.games}`}>
        <table className={classes.table} data-opening-games>
          <thead>
            <tr>
              <th>{t("Common.Date")}</th>
              <th>{t("Databases.OpeningTree.Opponent", { defaultValue: "Opponent" })}</th>
              <th>{t("Board.Database.Local.Result")}</th>
              <th>{t("Databases.Game.Event")}</th>
            </tr>
          </thead>
          <tbody>
            {games.map(({ source, game }) => (
              <tr
                key={`${source.key}:${game.id}`}
                className={classes.row}
                tabIndex={0}
                aria-selected={isSelected(source, game)}
                onClick={(event) =>
                  isBackgroundRowClick(event)
                    ? onOpenInBackground(source, game)
                    : onSelect(source, game)
                }
                {...rowWheelOpen(() => onOpenInBackground(source, game))}
                onDoubleClick={() => onOpen(source, game)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") onSelect(source, game);
                }}
              >
                <td>{game.date || "–"}</td>
                <td>
                  {color === "white" ? game.black : game.white}
                  <Text size="xs" c="dimmed">
                    {formatOpponentRating(color === "white" ? game.black_elo : game.white_elo)}
                  </Text>
                </td>
                <td>{game.result}</td>
                <td>{game.event}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Stack>
  );
}
