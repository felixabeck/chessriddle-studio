import { useTabAtom } from "@/state/tabScope";
import { Alert, SegmentedControl, Text } from "@mantine/core";
import { Link } from "@tanstack/react-router";
import { useAtom, useAtomValue } from "jotai";
import { type CSSProperties, type ReactNode, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useDragResize } from "@/hooks/useDragResize";
import { useMeasuredElementSize } from "@/hooks/useMeasuredElementSize";
import { useRootFontPx } from "@/hooks/useRootFontPx";
import {
  DEFAULT_EXPLORER_STATS_HEIGHT_REM,
  EXPLORER_DIVIDER_HEIGHT_PX,
  type ExplorerGamesSourceRole,
  explorerComparisonParAtom,
  explorerGamesSourceFamily,
  explorerSortFamily,
  explorerStatsHeightAtom,
  explorerStatsSplitRange,
  MIN_EXPLORER_GAMES_HEIGHT_REM,
  MIN_EXPLORER_STATS_HEIGHT_REM,
} from "@/state/atoms";
import { roundRem } from "@/state/remPreference";
import classes from "./DatabasePanel.module.css";
import GamesTable from "./GamesTable";
import NoDatabaseWarning from "./NoDatabaseWarning";
import OpeningsTable from "./OpeningsTable";
import SearchIndexNotice from "./SearchIndexNotice";
import type { ExplorerColumns, GamesColumn, OpeningData, StatsColumn } from "./useExplorerColumns";
import { type OnlineExplorerResult, useExplorerGames } from "./useOnlineExplorer";

const KEY_STEP_REM = 1;

function failedGameLabels(failures: ReturnType<typeof useExplorerGames>["failures"]): string {
  return failures
    .map(({ item }) => {
      const names = [item.white.name.trim(), item.black.name.trim()].filter(Boolean);
      return names.join(" - ") || item.id;
    })
    .join(", ");
}

function SourceAlert({ name, error }: { name: string; error: string }) {
  return (
    <Alert color="danger" style={{ flexShrink: 0 }}>
      {`${name}: ${error}`}
    </Alert>
  );
}

/** The games a Lichess answer lists. Mounted only while they are on screen, which loads them. */
function ExplorerGames({
  name,
  explorer,
  targetFen,
}: {
  name: string;
  explorer: OnlineExplorerResult;
  targetFen: string | undefined;
}) {
  const { t } = useTranslation();
  const { games, failures, loading, error } = useExplorerGames(explorer);
  if (error !== undefined) return <SourceAlert name={name} error={error} />;
  const failedGames = failedGameLabels(failures);
  return (
    <>
      {failures.length > 0 && (
        <Alert color="warning" style={{ flexShrink: 0 }}>
          {games.length > 0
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
      {(failures.length === 0 || games.length > 0) && (
        <GamesTable
          games={games}
          loading={explorer.loading || loading}
          databasePath={null}
          targetFen={targetFen}
        />
      )}
    </>
  );
}

/** Why the only source cannot answer, so a view shows this instead of its table, or `null`. */
export function explorerUnavailable(
  columns: Pick<
    ExplorerColumns,
    "first" | "effectiveReferenceDatabase" | "primaryColumn" | "explorerHandle"
  >,
): "no-database" | "error" | "sign-in" | null {
  const { first, effectiveReferenceDatabase, primaryColumn, explorerHandle } = columns;
  if (first.kind === "local" && !effectiveReferenceDatabase) return "no-database";
  if (primaryColumn?.explorer.error !== undefined) return "error";
  if (primaryColumn?.kind === "online" && !explorerHandle) return "sign-in";
  return null;
}

/** The explorer's statistics and games sections, the divider between them, and their alerts. */
export default function ExplorerBody({
  columns,
  showSingleUnavailable,
  showSplitStats,
  gamesHidden,
}: {
  columns: ExplorerColumns;
  showSingleUnavailable: boolean;
  showSplitStats: boolean;
  gamesHidden: boolean;
}) {
  const { t } = useTranslation();
  const {
    explorerHandle,
    primaryColumn,
    shownColumns,
    statsSources,
    gamesColumns,
    localExplorers,
    gamesTargetFen,
    statsTurn,
    parToggleColumn,
  } = columns;
  const [storedGamesSource, setGamesSource] = useAtom(useTabAtom(explorerGamesSourceFamily));
  const [sort, setSort] = useAtom(useTabAtom(explorerSortFamily));
  const comparisonPar = useAtomValue(explorerComparisonParAtom);
  const comparesLocalSource = parToggleColumn !== null;

  const columnUnavailable = (column: StatsColumn) =>
    column.explorer.error !== undefined || (column.kind === "online" && !explorerHandle);
  const answeringColumns = shownColumns.filter((column) => !columnUnavailable(column));
  const failedColumns = shownColumns.filter((column) => column.explorer.error !== undefined);
  const missingOnlineAuth = shownColumns.some(
    (column) => column.kind === "online" && !explorerHandle,
  );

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
  const isLoading = primaryColumn?.explorer.loading ?? false;

  const signInNotice = (
    <Alert color="warning" style={{ flexShrink: 0 }}>
      {t("Board.Database.ExplorerAuthRequired1")}{" "}
      <Link to="/accounts">{t("Home.Accounts.Users")}</Link>{" "}
      {t("Board.Database.ExplorerAuthRequired2")}
    </Alert>
  );

  const gamesView = (source: GamesColumn) => {
    if (source.kind === "online" && !explorerHandle) return signInNotice;
    if (source.explorer.error !== undefined) {
      return <SourceAlert name={source.name} error={source.explorer.error} />;
    }
    if (source.kind === "online") {
      return (
        <ExplorerGames name={source.name} explorer={source.explorer} targetFen={gamesTargetFen} />
      );
    }
    return (
      <GamesTable
        games={source.explorer.games}
        loading={source.explorer.loading}
        databasePath={source.database}
        targetFen={gamesTargetFen}
      />
    );
  };

  const unavailableReason = explorerUnavailable(columns);
  /** What a view shows instead of its table while the only source cannot answer. */
  const unavailable: ReactNode | null =
    unavailableReason === "no-database" ? (
      <NoDatabaseWarning />
    ) : unavailableReason === "error" ? (
      <Alert color="danger">{primaryColumn?.explorer.error}</Alert>
    ) : unavailableReason === "sign-in" ? (
      signInNotice
    ) : null;

  const rootFont = useRootFontPx();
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
    ) : primaryColumn && primaryColumn.kind !== "book" ? (
      gamesView(primaryColumn)
    ) : null;

  return (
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
                    <SearchIndexNotice key={explorer.progressId} progressId={explorer.progressId} />
                  ))}
                {shownColumns.map(
                  ({ column, name, kind, explorer }) =>
                    kind === "online" &&
                    explorer.refreshError !== undefined && (
                      <SourceAlert key={column} name={name} error={explorer.refreshError} />
                    ),
                )}
                {shownColumns.some(
                  (column) => column.kind === "online" && column.explorer.unfinished,
                ) && (
                  <Text
                    role="status"
                    aria-live="polite"
                    size="sm"
                    c="dimmed"
                    className="wrap-anywhere"
                  >
                    {t("Board.Database.PlayerGamesUnfinished", {
                      defaultValue: "Lichess is still collecting this player's games.",
                    })}
                  </Text>
                )}
                {statsSources ? (
                  <>
                    {missingOnlineAuth && signInNotice}
                    {failedColumns.map(({ column, name, explorer }) => (
                      <SourceAlert key={column} name={name} error={explorer.error!} />
                    ))}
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
  );
}

/** The split's minimums and divider height, read by `.statsSection` and `.gamesSection`. */
const splitLimitsStyle = {
  "--explorer-stats-min": String(MIN_EXPLORER_STATS_HEIGHT_REM),
  "--explorer-games-min": String(MIN_EXPLORER_GAMES_HEIGHT_REM),
  "--explorer-divider": `${EXPLORER_DIVIDER_HEIGHT_PX}px`,
} as CSSProperties;
