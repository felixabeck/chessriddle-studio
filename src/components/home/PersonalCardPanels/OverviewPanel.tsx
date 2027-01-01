import { Group, Stack, Text } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  type TooltipContentProps,
  XAxis,
  YAxis,
} from "recharts";
import type { NameType, ValueType } from "recharts/types/component/DefaultTooltipContent";
import type { DatabaseHandle, Player, PlayerGameInfo } from "@/bindings";
import type { AccountSite } from "@/utils/session";
import { fideRatingSystem } from "@/components/home/ratingSystems/fide";
import LastGamesList from "./LastGamesList";
import ResultsChart from "./ResultsChart";
import filterClasses from "./StatisticsFilters.module.css";
import TimeControlFilter from "./TimeControlFilter";
import type { OverviewFiltersProps } from "./statisticsFilters";
import WebsiteAccountSelector from "./WebsiteAccountSelector";
import {
  type ColorOverview,
  type MonthResults,
  deriveOverviewStatistics,
  filterPlayerStats,
  formatResultCounts,
  formatScorePercent,
  hasOverTheBoardGames,
  siteTimeControls,
  websiteOf,
} from "./overviewStatistics";
import { officialRatingScales, websiteRatingScales } from "./ratingScales";
import { useTimeControlFilter } from "./useTimeControlFilter";
import { useWebsiteAccountFilter } from "./useWebsiteAccountFilter";

/** Beyond this many months the chart shows years. */
const MAX_MONTH_BARS = 36;

const FIDE_SCALES = officialRatingScales(fideRatingSystem);

function statesMonth({ name }: MonthResults): boolean {
  return /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(name);
}

/** The year of a `YYYY`, `YYYY-MM` or `YYYY-??` name; 0000 and ???? state none. */
function statedYear(name: string): number | null {
  return Number(/^\d{4}(?=-|$)/.exec(name)?.[0]) || null;
}

export function fillMissingMonths(data: MonthResults[]): MonthResults[] {
  const validData = data.filter(statesMonth);
  if (validData.length === 0) return [];

  validData.sort((a, b) => a.name.localeCompare(b.name));

  const monthStrings: string[] = [];
  const [startYear, startMonth] = validData[0].name.split("-").map(Number);
  const [endYear, endMonth] = validData[validData.length - 1].name.split("-").map(Number);
  const lastMonth = endYear * 12 + endMonth - 1;

  for (let month = startYear * 12 + startMonth - 1; month <= lastMonth; month++) {
    const year = Math.floor(month / 12);
    const monthOfYear = (month % 12) + 1;
    monthStrings.push(
      `${year.toString().padStart(4, "0")}-${monthOfYear.toString().padStart(2, "0")}`,
    );
  }

  const dataMap = new Map(validData.map((item) => [item.name, item]));
  return monthStrings.map(
    (month) => dataMap.get(month) ?? { name: month, count: 0, won: 0, drawn: 0, lost: 0 },
  );
}

/** Every game that states a year, with or without a month, and the empty years in between. */
export function resultsPerYear(data: MonthResults[]): MonthResults[] {
  const years = new Map<number, MonthResults>();

  for (const item of data) {
    const year = statedYear(item.name);
    if (year === null) continue;
    const previous = years.get(year) ?? emptyYear(year);
    years.set(year, {
      name: previous.name,
      count: previous.count + item.count,
      won: previous.won + item.won,
      drawn: previous.drawn + item.drawn,
      lost: previous.lost + item.lost,
    });
  }
  if (years.size === 0) return [];

  const first = Math.min(...years.keys());
  const last = Math.max(...years.keys());
  return Array.from(
    { length: last - first + 1 },
    (_, index) => years.get(first + index) ?? emptyYear(first + index),
  );
}

function emptyYear(year: number): MonthResults {
  return { name: year.toString().padStart(4, "0"), count: 0, won: 0, drawn: 0, lost: 0 };
}

function OverviewPanel({
  playerKey,
  info,
  isDatabase,
  databasePlayer,
  onlineSites,
  filters,
  onFiltersChange,
}: {
  playerKey: string;
  info: PlayerGameInfo;
  isDatabase?: boolean;
  databasePlayer?: { player: Pick<Player, "id">; file: DatabaseHandle };
  /** The sites of a database player's online games; more than one offers the Website filter. */
  onlineSites?: AccountSite[];
} & OverviewFiltersProps) {
  const { t, i18n } = useTranslation();
  const websiteAccountFilter = useWebsiteAccountFilter({
    playerKey,
    allowAll: true,
    sites: onlineSites,
    held: filters,
    onChange: onFiltersChange,
  });
  // Online games from one site offer no Website filter; the time controls are still that site's.
  const website =
    onlineSites?.length === 1 ? websiteOf(onlineSites[0]) : websiteAccountFilter.website;
  const account = websiteAccountFilter.account;
  const timeControlFilter = useTimeControlFilter(
    info,
    website,
    account,
    filters.timeControls,
    (timeControls) => onFiltersChange({ timeControls }),
  );
  const timeControls = timeControlFilter.selected;

  // As in the Ratings tab, a tournament database's games are rated on the official scales, unless
  // the player has online games alone there. Decided from all games, so that a filter does not
  // switch it.
  const overTheBoard =
    isDatabase === true && onlineSites === undefined && hasOverTheBoardGames(info);
  const stats = deriveOverviewStatistics(
    filterPlayerStats(info, { website, account, timeControls }),
    overTheBoard ? FIDE_SCALES : websiteRatingScales,
  );

  return (
    <Stack>
      <div className={filterClasses.filters}>
        {(!isDatabase || (onlineSites && onlineSites.length > 1)) && (
          <WebsiteAccountSelector {...websiteAccountFilter} />
        )}
        <TimeControlFilter {...timeControlFilter} />
      </div>

      <Stack gap="xs" data-testid="overview-headline" pt="md">
        <Text fw="bold" fz="lg" ta="center">
          {stats.total.games} {t("Common.Games")}
        </Text>
        {stats.total.games > 0 && (
          <>
            <Group justify="center" gap="md" wrap="wrap">
              <Text fw={500}>
                {formatScorePercent(
                  stats.total.won,
                  stats.total.drawn,
                  stats.total.lost,
                  i18n.language,
                )}
              </Text>
              <Text>
                {formatResultCounts(stats.total.won, stats.total.drawn, stats.total.lost)}
              </Text>
            </Group>
            <ResultsChart
              won={stats.total.won}
              draw={stats.total.drawn}
              lost={stats.total.lost}
              size="2rem"
            />
          </>
        )}
      </Stack>

      <ColorRow
        testId="overview-white"
        label={t("Home.Personal.Overview.AsWhite")}
        empty={t("Home.Personal.Overview.NoGamesAsWhite")}
        color={stats.white}
        gamesLabel={t("Common.Games")}
      />
      <ColorRow
        testId="overview-black"
        label={t("Home.Personal.Overview.AsBlack")}
        empty={t("Home.Personal.Overview.NoGamesAsBlack")}
        color={stats.black}
        gamesLabel={t("Common.Games")}
      />

      {stats.ratings.length > 0 && (
        <Stack gap={4} data-testid="overview-ratings">
          {stats.ratings.map(({ scale, peak, latest }) => (
            <Group key={scale.id} justify="center" gap="lg" wrap="wrap" style={{ rowGap: 0 }}>
              {stats.severalScales && (
                <Text size="sm" fw={500} className="wrap-anywhere">
                  {scale.label(t)}
                </Text>
              )}
              {peak !== null && (
                <Text size="sm">
                  {t("Home.Personal.Overview.PeakRating")}: {peak}
                </Text>
              )}
              {latest !== null && (
                <Text size="sm">
                  {t("Home.Personal.Overview.LatestRating")}: {latest}
                </Text>
              )}
            </Group>
          ))}
        </Stack>
      )}

      {stats.total.averageOpponent !== null && (
        <Stack gap={4} data-testid="overview-opponents">
          <OpponentLine color={stats.total} />
          {stats.white.ratedGames > 0 && (
            <OpponentLine color={stats.white} prefix={t("Home.Personal.Overview.AsWhite")} />
          )}
          {stats.black.ratedGames > 0 && (
            <OpponentLine color={stats.black} prefix={t("Home.Personal.Overview.AsBlack")} />
          )}
        </Stack>
      )}

      {stats.total.games > 0 && <DateChart dataPerMonth={stats.months} />}

      {(stats.whiteOpenings.length > 0 || stats.blackOpenings.length > 0) && (
        <Stack gap="xs">
          <Text fw={500} ta="center">
            {t("Home.Personal.Overview.TopOpenings")}
          </Text>
          <Group grow align="flex-start" wrap="wrap">
            <OpeningColumn
              testId="overview-openings-white"
              title={t("Fen.White")}
              openings={stats.whiteOpenings}
            />
            <OpeningColumn
              testId="overview-openings-black"
              title={t("Fen.Black")}
              openings={stats.blackOpenings}
            />
          </Group>
        </Stack>
      )}

      {databasePlayer && (
        <LastGamesList
          {...databasePlayer}
          timeControls={siteTimeControls(info, { website, timeControls })}
        />
      )}
    </Stack>
  );
}

function ColorRow({
  testId,
  label,
  empty,
  color,
  gamesLabel,
}: {
  testId: string;
  label: string;
  empty: string;
  color: ColorOverview;
  gamesLabel: string;
}) {
  const { i18n } = useTranslation();
  return (
    <Stack gap={4} data-testid={testId}>
      <Group justify="space-between" wrap="wrap" gap="xs">
        <Text fw={500}>{label}</Text>
        {color.games === 0 ? (
          <Text size="sm" c="dimmed">
            {empty}
          </Text>
        ) : (
          <Text size="sm">
            {color.games} {gamesLabel}{" "}
            {formatScorePercent(color.won, color.drawn, color.lost, i18n.language)}{" "}
            {formatResultCounts(color.won, color.drawn, color.lost)}
          </Text>
        )}
      </Group>
      {color.games > 0 && (
        <ResultsChart won={color.won} draw={color.drawn} lost={color.lost} size="1.25rem" />
      )}
    </Stack>
  );
}

function OpponentLine({ color, prefix }: { color: ColorOverview; prefix?: string }) {
  const { t } = useTranslation();
  if (color.averageOpponent === null || color.performance === null) return null;
  const body = `${t("Home.Personal.Overview.AverageOpponent")} ${Math.round(color.averageOpponent)} · ${t("Home.Personal.Overview.Performance")} ${Math.round(color.performance)} · ${t("Home.Personal.Overview.RatedGames", { rated: color.ratedGames })}`;
  return (
    <Text size="sm" ta="center">
      {prefix ? `${prefix}: ${body}` : body}
    </Text>
  );
}

function OpeningColumn({
  testId,
  title,
  openings,
}: {
  testId: string;
  title: string;
  openings: { name: string; games: number; won: number; draw: number; lost: number }[];
}) {
  const { i18n } = useTranslation();
  return (
    <Stack gap={4} data-testid={testId} style={{ minWidth: 0 }}>
      <Text ta="center" fw={500}>
        {title}
      </Text>
      {openings.map((opening) => (
        <Group key={opening.name} justify="space-between" wrap="nowrap" gap="xs">
          <Text size="sm" lineClamp={2} style={{ minWidth: 0 }}>
            {opening.name}
          </Text>
          <Text size="sm" style={{ flexShrink: 0 }}>
            {opening.games}{" "}
            {formatScorePercent(opening.won, opening.draw, opening.lost, i18n.language)}
          </Text>
        </Group>
      ))}
    </Stack>
  );
}

const DateChartTooltip = ({
  active,
  payload,
  label,
  hint,
}: TooltipContentProps<ValueType, NameType> & { hint: string | null }) => {
  if (active && payload && payload.length) {
    return (
      <div
        style={{
          backgroundColor: "var(--mantine-color-body)",
          boxShadow: "var(--mantine-shadow-md)",
          borderRadius: "var(--mantine-radius-default)",
          border: "calc(0.0625rem* var(--mantine-scale)) solid var(--mantine-color-default-border)",
          padding: "10px",
        }}
      >
        <p style={{ margin: "0" }}>{`${label}`}</p>
        {payload.map((entry) => (
          <p
            key={String(entry.dataKey)}
            style={{
              color: typeof entry.color === "string" ? entry.color : "var(--cf-primary)",
              marginTop: "8px",
              marginBottom: "0",
            }}
          >{`${entry.name} : ${entry.value}`}</p>
        ))}
        {hint && (
          <p style={{ fontSize: "0.75rem", margin: "0", color: "var(--mantine-color-dimmed)" }}>
            {hint}
          </p>
        )}
      </div>
    );
  }

  return null;
};

function DateChart({ dataPerMonth }: { dataPerMonth: MonthResults[] }) {
  const { t } = useTranslation();
  const [selectedYear, setSelectedYear] = useState<number | null>(null);

  const months = fillMissingMonths(dataPerMonth);
  const yearsWithMonths = new Set(
    dataPerMonth.filter(statesMonth).map(({ name }) => statedYear(name)),
  );
  // The filters or the player can change under a chosen year. Without a month to show for it,
  // the chart falls back to the normal view instead of turning empty.
  const shownYear =
    selectedYear !== null && yearsWithMonths.has(selectedYear) ? selectedYear : null;
  const hasYearOnlyGames = dataPerMonth.some(
    (item) => !statesMonth(item) && statedYear(item.name) !== null,
  );
  const startsWithYears = hasYearOnlyGames || months.length > MAX_MONTH_BARS;
  // The months of a single year are the whole chart: a click could neither open nor leave a year.
  const canChooseYear = startsWithYears || yearsWithMonths.size > 1;

  let data = months;
  if (shownYear !== null) {
    data = months.filter((item) => statedYear(item.name) === shownYear);
  } else if (startsWithYears) {
    data = resultsPerYear(dataPerMonth);
  }

  const clickHint = (label: unknown) => {
    if (!canChooseYear) return null;
    if (shownYear !== null) return t("Home.Personal.Chart.OpenYears");
    return yearsWithMonths.has(statedYear(String(label)))
      ? t("Home.Personal.Chart.OpenMonths")
      : null;
  };

  return (
    <ResponsiveContainer width="100%" height={300}>
      <BarChart
        data={data}
        onClick={(e) => {
          if (!canChooseYear) return;
          const year = statedYear(String(e.activeLabel));
          if (shownYear !== null) {
            if (year !== null) setSelectedYear(null);
          } else if (year !== null && yearsWithMonths.has(year)) {
            setSelectedYear(year);
          }
        }}
      >
        <CartesianGrid strokeDasharray="3" vertical={false} />
        <XAxis dataKey="name" />
        {/* Sized to its labels, which grow with the text-size setting. */}
        <YAxis width="auto" allowDecimals={false} />
        <Tooltip
          content={(props) => <DateChartTooltip {...props} hint={clickHint(props.label)} />}
          cursor={{
            fill: "var(--mantine-color-default-border)",
          }}
        />
        <Bar
          dataKey="won"
          stackId="result"
          fill="var(--mantine-color-success-filled)"
          name={t("Databases.OpeningTree.Wins")}
        />
        <Bar
          dataKey="drawn"
          stackId="result"
          fill="var(--mantine-color-gray-filled)"
          name={t("Board.Analysis.Tablebase.Draw")}
        />
        <Bar
          dataKey="lost"
          stackId="result"
          fill="var(--mantine-color-danger-filled)"
          name={t("Databases.OpeningTree.Losses")}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}

export default OverviewPanel;
