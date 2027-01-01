import { Button, Group, Stack, Text } from "@mantine/core";
import dayjs from "dayjs";
import { useAtomValue } from "jotai";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { PlayerGameInfo } from "@/bindings";
import type { RatingKind, RatingSystem } from "@/components/home/ratingSystems";
import RatingHistoryChart from "@/components/home/ratingSystems/RatingHistoryChart";
import {
  RatingKindSwitch,
  usePublishedKinds,
  useShownRatingKind,
} from "@/components/home/ratingSystems/RatingKindSwitch";
import { monthStart } from "@/components/home/ratingSystems/ratingsTimeline";
import { useLinkedRatingId, useRatingHistory } from "@/components/home/ratingSystems/useRatings";
import DateRangeTabs, {
  DateRange,
  OFFICIAL_DATE_RANGES,
  ONLINE_DATE_RANGES,
} from "./DateRangeTabs";
import { parseCompleteDailyDate, summarizeDailyStats } from "./dailyStatsSummary";
import type { AccountSite } from "@/utils/session";
import {
  ALL_ACCOUNTS,
  ALL_WEBSITES,
  busiestRatingLine,
  filterPlayerStats,
  hasUnstatedTimeControl,
  officialRatingWebsite,
} from "./overviewStatistics";
import PlotInsetsReporter from "./PlotInsetsReporter";
import {
  gradientStops,
  linearGradientProps,
  tooltipContentStyle,
  ratingTimeAxisProps,
  tooltipCursorStyle,
} from "./RatingsPanel.styles";
import { fontSizeAtom } from "@/state/atoms";
import ResultsChart from "./ResultsChart";
import type { RatingsFilters, RatingsFiltersProps } from "./statisticsFilters";
import filterClasses from "./StatisticsFilters.module.css";
import { timeControlOptions } from "./timeControlOptions";
import TimeControlSelector from "./TimeControlSelector";
import TimeRangeSlider, { type Period } from "./TimeRangeSlider";
import { useWebsiteAccountFilter } from "./useWebsiteAccountFilter";
import WebsiteAccountSelector from "./WebsiteAccountSelector";

/** The kind id of a database player's games played online; no rating system has it. */
const ONLINE_KIND = "online";

/** Shown without rated games, and for a website that does not offer the chosen time control. */
const DEFAULT_TIME_CONTROL = "rapid";

/** Low enough for the range buttons, the chart and the slider to fit a laptop window together. */
const CHART_HEIGHT = 280;

/** The first day of a range that ends on the timeline's last day, within the timeline. */
function rangeStart(range: DateRange, timeline: Period): number {
  const end = dayjs(timeline.end);
  const starts: Record<DateRange, number> = {
    [DateRange.SevenDays]: end.subtract(7, "day").valueOf(),
    [DateRange.ThirtyDays]: end.subtract(30, "day").valueOf(),
    [DateRange.NinetyDays]: end.subtract(90, "day").valueOf(),
    [DateRange.OneYear]: end.subtract(365, "day").valueOf(),
    [DateRange.FiveYears]: end.subtract(5, "year").valueOf(),
    [DateRange.TenYears]: end.subtract(10, "year").valueOf(),
    [DateRange.AllTime]: timeline.start,
  };
  return Math.max(starts[range], timeline.start);
}

function RatingsPanel({
  playerKey,
  info,
  isDatabase,
  onlineSites,
  officialRatings,
  chosen,
  onChoose,
}: {
  playerKey: string;
  info: PlayerGameInfo;
  isDatabase?: boolean;
  /**
   * The official rating system `playerName` may be linked to.
   * - `overTheBoard`: a switch between the system's rating kinds, and only the games of the chosen
   *   kind count. With a link, or the ID the games name (`gamesId`), the published history is the
   *   curve and the games are dots; without either, the curve is the games' ratings and a button
   *   offers to choose the player. Games played online are a kind of their own with results only:
   *   their headers hold ratings of different scales. A player with online games alone keeps them
   *   all on one curve.
   * - `websiteFilter`: online games are another scale, so the system is one more choice in the Website
   *   filter, showing its history alone.
   */
  officialRatings?: {
    system: RatingSystem;
    playerName: string;
    placement: "overTheBoard" | "websiteFilter";
    gamesId?: string;
    /** Opens the choice of the official player. */
    onChoosePlayer?: () => void;
  };
  /** The sites of a database player's online games, which are filtered like an account's. */
  onlineSites?: AccountSite[];
} & RatingsFiltersProps) {
  const { t, i18n } = useTranslation();
  const [dateRange, setDateRange] = useState(DateRange.AllTime);
  const showsFilters = !isDatabase || onlineSites !== undefined;
  // Ratings of different sites and time controls are different scales, so the curve shows one
  // site's one category, starting with the one with the most rated games. Read once: a caller that
  // shows another player gives the panel a new key. It applies until the user has chosen.
  const [startLine] = useState(() => (showsFilters ? busiestRatingLine(info) : null));
  const current: RatingsFilters = chosen ?? {
    website: startLine?.website ?? null,
    account: ALL_ACCOUNTS,
    timeControl: startLine?.timeControl ?? DEFAULT_TIME_CONTROL,
  };
  // A period chosen on the slider is only meaningful on the timeline it was chosen on.
  const [manual, setManual] = useState<{ period: Period; timeline: Period } | null>(null);
  // Carries the chart's plot insets to the slider.
  const panelRef = useRef<HTMLDivElement>(null);
  const fontSize = useAtomValue(fontSizeAtom);
  const { tickMargin, height: xAxisHeight, extraChartHeight } = ratingTimeAxisProps(fontSize);

  const linkedId = useLinkedRatingId(officialRatings?.system, officialRatings?.playerName ?? "");
  const overTheBoardSystem =
    officialRatings?.placement === "overTheBoard" ? officialRatings.system : undefined;
  const officialId = linkedId ?? (overTheBoardSystem && officialRatings?.gamesId);
  // The Website filter's value for the official rating, offered only once the player is linked.
  const officialWebsite =
    officialRatings?.placement === "websiteFilter" && officialId !== undefined
      ? officialRatingWebsite(officialRatings.system.id)
      : undefined;
  const officialWebsites = useMemo(
    () =>
      officialWebsite && officialRatings
        ? [{ value: officialWebsite, label: officialRatings.system.label }]
        : undefined,
    [officialWebsite, officialRatings],
  );
  const websiteAccountFilter = useWebsiteAccountFilter({
    playerKey,
    allowAll: false,
    sites: onlineSites,
    extraWebsites: officialWebsites,
    held: current,
    onChange: (change) => onChoose({ ...current, ...change }),
  });
  const { website, account } = websiteAccountFilter;
  const timeControls = timeControlOptions(
    website,
    hasUnstatedTimeControl(info, website || ALL_WEBSITES, account),
    t,
  );
  const offeredTimeControl = timeControls.some(({ value }) => value === current.timeControl)
    ? current.timeControl
    : DEFAULT_TIME_CONTROL;
  const timeControl = showsFilters ? offeredTimeControl : null;
  const officialOnly = officialWebsite !== undefined && website === officialWebsite;
  // The history is requested only where it is shown.
  const officialSystem = overTheBoardSystem ?? (officialOnly ? officialRatings?.system : undefined);
  const officialLookup = useRatingHistory(officialSystem, officialId);
  const officialHistory = officialLookup.data;
  const publishedKinds = usePublishedKinds(officialSystem, officialHistory);
  // The kinds of a database player's games, and whether some were played online.
  const { playedKinds, playedOnline } = useMemo(() => {
    const playedKinds = new Set<string>();
    let playedOnline = false;
    if (overTheBoardSystem) {
      for (const day of info.site_stats_data.flatMap((site) => site.daily)) {
        if (day.online) {
          playedOnline = true;
          continue;
        }
        for (const kind of overTheBoardSystem.kindsForGame(day.time_control, day.event_classes)) {
          playedKinds.add(kind);
        }
      }
    }
    return { playedKinds, playedOnline };
  }, [info, overTheBoardSystem]);
  const kinds = useMemo<readonly RatingKind[]>(() => {
    if (!overTheBoardSystem) return publishedKinds;
    const offered = overTheBoardSystem.kinds.filter(
      (kind) => playedKinds.has(kind.id) || publishedKinds.includes(kind),
    );
    return playedOnline && offered.length > 0
      ? [...offered, { id: ONLINE_KIND, label: (t) => t("Databases.OpeningTree.Online") }]
      : offered;
  }, [overTheBoardSystem, publishedKinds, playedKinds, playedOnline]);
  const { shown: shownKind, choose: chooseKind } = useShownRatingKind(kinds);
  const onlineShown = shownKind?.id === ONLINE_KIND;
  const officialPoints = useMemo(
    () => (shownKind && officialHistory?.[shownKind.id]) || [],
    [shownKind, officialHistory],
  );

  const dailyStats = useMemo(() => {
    const days = filterPlayerStats(info, {
      website: website || ALL_WEBSITES,
      account,
      timeControls: timeControl ? [timeControl] : [],
    }).flatMap((site) => site.daily);
    if (!overTheBoardSystem || !shownKind) return days;
    if (onlineShown) return days.filter((day) => day.online);
    return days.filter(
      (day) =>
        !day.online &&
        overTheBoardSystem.kindsForGame(day.time_control, day.event_classes).includes(shownKind.id),
    );
  }, [info, website, account, timeControl, overTheBoardSystem, shownKind, onlineShown]);

  const timeline = useMemo<Period>(() => {
    // Match parseCompleteDailyDate's local-midnight convention.
    const today = dayjs().startOf("day").valueOf();
    const dates = [
      ...dailyStats
        .map((day) => parseCompleteDailyDate(day.date))
        .filter((date): date is number => date !== null),
      ...officialPoints
        .map((point) => monthStart(point.month))
        .filter((date) => Number.isFinite(date)),
    ];
    return dates.reduce(
      ({ start, end }, date) => ({ start: Math.min(start, date), end: Math.max(end, date) }),
      { start: today, end: today },
    );
  }, [dailyStats, officialPoints]);

  const ranges = officialOnly || shownKind ? OFFICIAL_DATE_RANGES : ONLINE_DATE_RANGES;
  const manualPeriod = manual?.timeline === timeline ? manual.period : null;
  // The range the buttons show: none while the slider's period is in effect, and All time when the
  // range chosen before is not offered for what is shown now.
  const shownRange = manualPeriod
    ? null
    : ranges.includes(dateRange)
      ? dateRange
      : DateRange.AllTime;
  const period = useMemo<Period>(
    () =>
      manualPeriod ?? {
        start: rangeStart(shownRange ?? DateRange.AllTime, timeline),
        end: timeline.end,
      },
    [manualPeriod, shownRange, timeline],
  );

  const [summary, ratingData] = useMemo(() => {
    const filteredDailyStats = dailyStats.filter((day) => {
      const gameDate = parseCompleteDailyDate(day.date);
      // Incomplete dates cannot be placed in a period; count them only for All time.
      if (gameDate === null) return shownRange === DateRange.AllTime;
      return gameDate >= period.start && gameDate <= period.end;
    });

    const summary = summarizeDailyStats(filteredDailyStats);

    const ratingData = (() => {
      const map = new Map<number, { date: number; player_elo: number }>();
      for (const day of filteredDailyStats) {
        const date = parseCompleteDailyDate(day.date);
        const playerElo = day.max_player_elo;
        // A day with only unrated games has no rating point.
        if (date === null || playerElo === null) continue;
        if (!map.has(date) || map.get(date)!.player_elo < playerElo) {
          map.set(date, { date, player_elo: playerElo });
        }
      }
      return Array.from(map.values()).sort((a, b) => a.date - b.date);
    })();

    return [
      { games: summary.total, won: summary.won, draw: summary.draw, lost: summary.lost },
      ratingData,
    ];
  }, [dailyStats, period, shownRange]);

  const playerEloDomain =
    ratingData.length === 0
      ? null
      : ratingData.reduce(
          ([min, max], { player_elo }) => [
            Math.floor(Math.min(min, player_elo) / 50) * 50,
            Math.ceil(Math.max(max, player_elo) / 50) * 50,
          ],
          [Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY],
        );
  const formatDate = (date: number) => new Date(date).toLocaleDateString(i18n.language);

  const hasTimeline = timeline.start < timeline.end;

  return (
    // Without the filters, whichever row comes first keeps its distance from the card's tabs.
    <Stack ref={panelRef} pt={showsFilters ? undefined : "sm"}>
      {showsFilters && (
        <div className={filterClasses.filters}>
          {(!onlineSites || onlineSites.length > 1) && (
            <WebsiteAccountSelector {...websiteAccountFilter} />
          )}
          {!officialOnly && (
            <TimeControlSelector
              options={timeControls}
              timeControl={timeControl}
              onTimeControlChange={(next) => onChoose({ ...current, timeControl: next })}
            />
          )}
        </div>
      )}
      <RatingKindSwitch
        kinds={kinds}
        shown={shownKind}
        onChange={chooseKind}
        ariaLabel={t("Home.Personal.Ratings.OfficialKind", { system: officialSystem?.label })}
      />
      {overTheBoardSystem &&
        officialId === undefined &&
        playedKinds.size > 0 &&
        officialRatings?.onChoosePlayer && (
          <Group justify="center">
            <Button
              size="xs"
              variant="light"
              onClick={officialRatings.onChoosePlayer}
              data-choose-official-player
            >
              {t("Home.Personal.Ratings.ShowOfficial", { system: overTheBoardSystem.label })}
            </Button>
          </Group>
        )}
      {officialLookup.isLoading && (
        <Text size="sm" c="dimmed" ta="center" data-official-ratings-loading>
          {t("Home.Personal.Ratings.OfficialLoading", { system: officialSystem?.label })}
        </Text>
      )}
      {officialLookup.error && !officialLookup.isLoading && (
        <Group gap="xs" justify="center" data-official-ratings-error>
          <Text size="sm" c="dimmed">
            {t("Databases.FIDE.HistoryError")}
          </Text>
          <Button size="compact-sm" variant="subtle" onClick={() => void officialLookup.mutate()}>
            {t("Common.Retry")}
          </Button>
        </Group>
      )}
      {officialOnly ? (
        <Text c="dimmed" ta="center" data-official-ratings-only>
          {t("Home.Personal.Ratings.OfficialOnly", { system: officialSystem?.label })}
        </Text>
      ) : (
        <Text fw="bold" fz="lg" ta="center">
          <span>
            {summary.games} {t("Common.Games")}
          </span>
          {hasTimeline && ` · ${formatDate(period.start)} – ${formatDate(period.end)}`}
        </Text>
      )}
      {hasTimeline && (
        <>
          {summary.games > 0 && (
            <ResultsChart won={summary.won} draw={summary.draw} lost={summary.lost} size="2rem" />
          )}
          <DateRangeTabs
            ranges={ranges}
            timeRange={shownRange}
            onTimeRangeChange={(range) => {
              setDateRange(range);
              setManual(null);
            }}
          />
          {onlineShown ? (
            <Text size="sm" c="dimmed" ta="center" data-online-ratings-note>
              {t("Home.Personal.Ratings.OnlineNote")}
            </Text>
          ) : officialPoints.length > 0 ? (
            <RatingHistoryChart
              points={officialPoints}
              name={t("Home.Personal.Ratings.Official", { system: officialSystem?.label })}
              range={period}
              games={
                officialOnly
                  ? undefined
                  : {
                      name: t("Home.Personal.Ratings.InGames"),
                      ratings: ratingData.map(({ date, player_elo }) => ({
                        date,
                        rating: player_elo,
                      })),
                    }
              }
              formatDate={formatDate}
              height={CHART_HEIGHT}
              plotInsetsTarget={panelRef}
            />
          ) : (
            <ResponsiveContainer width="100%" height={CHART_HEIGHT + extraChartHeight}>
              <AreaChart data={ratingData}>
                <PlotInsetsReporter target={panelRef} />
                <defs>
                  <linearGradient {...linearGradientProps}>
                    {gradientStops.map((stopProps, index) => (
                      <stop key={index} {...stopProps} />
                    ))}
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3" vertical={false} />
                <XAxis
                  dataKey="date"
                  domain={[period.start, period.end]}
                  tickFormatter={formatDate}
                  type="number"
                  interval="preserveStartEnd"
                  minTickGap={16}
                  tickMargin={tickMargin}
                  height={xAxisHeight}
                />
                {/* Sized to its labels, which grow with the text-size setting. */}
                <YAxis width="auto" domain={playerEloDomain ?? undefined} />
                <Tooltip
                  contentStyle={tooltipContentStyle}
                  cursor={tooltipCursorStyle}
                  labelFormatter={(label) => formatDate(Number(label))}
                />
                <Area
                  name={t("Home.Personal.Ratings.Rating")}
                  dataKey="player_elo"
                  type="monotone"
                  stroke="var(--cf-primary)"
                  strokeWidth={2}
                  strokeOpacity={1}
                  fillOpacity={0.25}
                  fill={`url(#${linearGradientProps.id})`}
                />
              </AreaChart>
            </ResponsiveContainer>
          )}
          <TimeRangeSlider
            timeline={timeline}
            period={period}
            onPeriodChange={(chosen) => {
              // The slider's whole width is All time again, and so is a new timeline later.
              setDateRange(DateRange.AllTime);
              setManual(
                chosen.start === timeline.start && chosen.end === timeline.end
                  ? null
                  : { period: chosen, timeline },
              );
            }}
            formatDate={formatDate}
          />
        </>
      )}
    </Stack>
  );
}

export default RatingsPanel;
