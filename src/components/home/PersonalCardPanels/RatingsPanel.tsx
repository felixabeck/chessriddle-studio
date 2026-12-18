import { Button, Group, Stack, Text } from "@mantine/core";
import dayjs from "dayjs";
import { useMemo, useState } from "react";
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
import DateRangeTabs, { DateRange } from "./DateRangeTabs";
import { parseCompleteDailyDate, summarizeDailyStats } from "./dailyStatsSummary";
import type { AccountSite } from "@/utils/session";
import { filterPlayerStats, officialRatingWebsite } from "./overviewStatistics";
import {
  gradientStops,
  linearGradientProps,
  tooltipContentStyle,
  tooltipCursorStyle,
} from "./RatingsPanel.styles";
import ResultsChart from "./ResultsChart";
import filterClasses from "./StatisticsFilters.module.css";
import TimeControlSelector from "./TimeControlSelector";
import TimeRangeSlider from "./TimeRangeSlider";
import WebsiteAccountSelector from "./WebsiteAccountSelector";

/** The kind id of a database player's games played online; no rating system has it. */
const ONLINE_KIND = "online";

function calculateEarliestDate(dateRange: DateRange, ratingDates: number[]): number {
  const lastDate = ratingDates[ratingDates.length - 1];
  switch (dateRange) {
    case DateRange.SevenDays:
      return dayjs(lastDate).subtract(7, "day").valueOf();
    case DateRange.ThirtyDays:
      return dayjs(lastDate).subtract(30, "day").valueOf();
    case DateRange.NinetyDays:
      return dayjs(lastDate).subtract(90, "day").valueOf();
    case DateRange.OneYear:
      return dayjs(lastDate).subtract(365, "day").valueOf();
    default:
      return Math.min(...ratingDates);
  }
}

function RatingsPanel({
  playerKey,
  info,
  isDatabase,
  onlineFilters,
  officialRatings,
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
  /**
   * A database player's online games: ratings of different sites and time controls are different
   * scales, so the curve shows one site's one category, starting with the one with the most
   * rated games.
   */
  onlineFilters?: {
    sites: AccountSite[];
    initial: { website: string; timeControl: string } | null;
  };
}) {
  const { t, i18n } = useTranslation();
  const [dateRange, setDateRange] = useState<string | null>(DateRange.AllTime);
  // The online line's category from the first render: the selector reports it only after mount.
  const [timeControl, setTimeControl] = useState<string | null>(
    onlineFilters?.initial?.timeControl ?? null,
  );
  const [website, setWebsite] = useState<string | null>(onlineFilters?.initial?.website ?? null);
  const [account, setAccount] = useState<string | null>("All accounts");
  // A manual slider range is only meaningful against the dates it was picked on.
  const [manualRange, setManualRange] = useState<{
    start: number;
    end: number;
    dates: number[];
  } | null>(null);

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
      website: website || "All websites",
      account,
      timeControl,
    }).flatMap((site) => site.daily);
    if (!overTheBoardSystem || !shownKind) return days;
    if (onlineShown) return days.filter((day) => day.online);
    return days.filter(
      (day) =>
        !day.online &&
        overTheBoardSystem.kindsForGame(day.time_control, day.event_classes).includes(shownKind.id),
    );
  }, [info, website, account, timeControl, overTheBoardSystem, shownKind, onlineShown]);

  const dates = useMemo(() => {
    // Match parseCompleteDailyDate's local-midnight convention.
    const today = dayjs().startOf("day").valueOf();
    return Array.from(
      new Set([
        today,
        ...dailyStats
          .map((day) => parseCompleteDailyDate(day.date))
          .filter((date): date is number => date !== null),
        ...officialPoints
          .map((point) => monthStart(point.month))
          .filter((date) => Number.isFinite(date)),
      ]),
    ).sort((a, b) => a - b);
  }, [dailyStats, officialPoints]);

  const timeRange = useMemo(() => {
    if (dateRange) {
      const earliestDate = calculateEarliestDate(dateRange as DateRange, dates);
      const earliestIndex = dates.findIndex((date) => date >= earliestDate);
      return { start: earliestIndex, end: dates.length - 1 };
    }
    if (manualRange?.dates === dates) {
      return { start: manualRange.start, end: manualRange.end };
    }
    return { start: 0, end: dates.length > 0 ? dates.length - 1 : 0 };
  }, [dateRange, dates, manualRange]);

  const [summary, ratingData] = useMemo(() => {
    const filteredDailyStats = dailyStats.filter((day) => {
      const gameDate = parseCompleteDailyDate(day.date);
      // Incomplete dates cannot be placed on the slider; count them only for
      // All time, or a manual slider covering the whole timeline.
      if (gameDate === null) {
        return (
          dateRange === DateRange.AllTime ||
          (dateRange === null && timeRange.start === 0 && timeRange.end === dates.length - 1)
        );
      }
      return gameDate >= (dates[timeRange.start] || 0) && gameDate <= (dates[timeRange.end] || 0);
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
  }, [dailyStats, timeRange, dates, dateRange]);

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

  return (
    <Stack>
      {(!isDatabase || onlineFilters) && (
        <div className={filterClasses.filters}>
          {(!onlineFilters || onlineFilters.sites.length > 1) && (
            <WebsiteAccountSelector
              playerKey={playerKey}
              onWebsiteChange={setWebsite}
              onAccountChange={setAccount}
              allowAll={false}
              sites={onlineFilters?.sites}
              initialWebsite={onlineFilters?.initial?.website}
              extraWebsites={officialWebsites}
            />
          )}
          {!officialOnly && (
            <TimeControlSelector
              onTimeControlChange={setTimeControl}
              website={website}
              allowAll={false}
              initialTimeControl={onlineFilters?.initial?.timeControl}
            />
          )}
        </div>
      )}
      <RatingKindSwitch
        kinds={kinds}
        shown={shownKind}
        onChange={chooseKind}
        // On a database card nothing stands between the switch and the card's tabs.
        mt={overTheBoardSystem && "sm"}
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
      <DateRangeTabs timeRange={dateRange} onTimeRangeChange={setDateRange} />

      {officialOnly ? (
        <Text pt="md" c="dimmed" ta="center" data-official-ratings-only>
          {t("Home.Personal.Ratings.OfficialOnly", { system: officialSystem?.label })}
        </Text>
      ) : (
        <Text pt="md" fw="bold" fz="lg" ta="center">
          {summary.games} {t("Common.Games")}
        </Text>
      )}
      {dates.length > 1 && (
        <>
          {summary.games > 0 && (
            <ResultsChart won={summary.won} draw={summary.draw} lost={summary.lost} size="2rem" />
          )}
          {onlineShown ? (
            <Text size="sm" c="dimmed" ta="center" data-online-ratings-note>
              {t("Home.Personal.Ratings.OnlineNote")}
            </Text>
          ) : officialPoints.length > 0 ? (
            <RatingHistoryChart
              points={officialPoints}
              name={t("Home.Personal.Ratings.Official", { system: officialSystem?.label })}
              range={{
                // A preset is a calendar period: the line starts at its first day with the
                // rating then in effect, not at the first game or list inside it.
                start:
                  dateRange && dateRange !== DateRange.AllTime
                    ? calculateEarliestDate(dateRange as DateRange, dates)
                    : dates[timeRange.start],
                end: dates[timeRange.end],
              }}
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
              height={300}
            />
          ) : (
            <ResponsiveContainer width="100%" height={300}>
              <AreaChart data={ratingData}>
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
                  domain={[dates[timeRange.start], dates[timeRange.end]]}
                  tickFormatter={formatDate}
                  type="number"
                />
                {playerEloDomain == null && <YAxis />}
                {playerEloDomain != null && <YAxis domain={playerEloDomain} />}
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
            ratingDates={dates}
            dateRange={timeRange}
            onDateRangeChange={(range) => {
              setDateRange(null);
              setManualRange({ ...range, dates });
            }}
          />
        </>
      )}
    </Stack>
  );
}

export default RatingsPanel;
