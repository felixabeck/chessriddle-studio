import { useAtomValue } from "jotai";
import { type RefObject, useId } from "react";
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  gradientStops,
  linearGradientProps,
  tooltipContentStyle,
  ratingTimeAxisProps,
  tooltipCursorStyle,
} from "@/components/home/PersonalCardPanels/RatingsPanel.styles";
import { fontSizeAtom } from "@/state/atoms";
import PlotInsetsReporter from "@/components/home/PersonalCardPanels/PlotInsetsReporter";
import type { MonthlyRating } from "./index";
import { mergeRatingSeries, monthStart, officialRatingSeries } from "./ratingsTimeline";

const HISTORY_CHART_HEIGHT = 200;
/** Rating axis ends are rounded to this step, with at least `RATING_PADDING` beyond the data. */
const RATING_STEP = 50;
const RATING_PADDING = 10;
const GAME_DOT_RADIUS = 4;
/** The games' dots: blue, apart from the gold rating line in every colour scheme. */
const GAME_COLOR = "var(--cf-chart-6)";

/** The first month of every year in the history, so the time axis names each year once. */
export function yearTicks(points: readonly MonthlyRating[]): string[] {
  return points
    .filter(
      (point, index) =>
        index === 0 || point.month.slice(0, 4) !== points[index - 1].month.slice(0, 4),
    )
    .map((point) => point.month);
}

/** The rating axis, from a round value below the lowest rating to one above the highest. */
export function ratingDomain<T extends { rating: number }>(points: readonly T[]): [number, number] {
  const ratings = points.map((point) => point.rating);
  const low = Math.min(...ratings) - RATING_PADDING;
  const high = Math.max(...ratings) + RATING_PADDING;
  return [Math.floor(low / RATING_STEP) * RATING_STEP, Math.ceil(high / RATING_STEP) * RATING_STEP];
}

/** Round rating ticks across the domain: steps of `RATING_STEP` or a multiple, at most five. */
export function ratingTicks([low, high]: [number, number]): number[] {
  const step = RATING_STEP * Math.max(1, Math.ceil((high - low) / RATING_STEP / 4));
  const ticks: number[] = [];
  for (let tick = low; tick <= high; tick += step) ticks.push(tick);
  return ticks;
}

/** The first day of the month after a `YYYY-MM` month, so that month's step has its full width. */
function monthAfter(month: string): number {
  const start = new Date(monthStart(month));
  return new Date(start.getFullYear(), start.getMonth() + 1, 1).getTime();
}

/** A date's month as `YYYY-MM`, the form the published lists are named in. */
function monthLabel(date: number): string {
  const day = new Date(date);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * One rating kind's published ratings by month as a filled step curve: the rating holds until
 * the next published month. The official-ratings dialog shows the whole history, named by year.
 * The Ratings tab passes its date range and date format, and next to over-the-board games the
 * player's game ratings, drawn as dots over the curve.
 */
export default function RatingHistoryChart({
  points,
  name,
  range,
  games,
  formatDate,
  height = HISTORY_CHART_HEIGHT,
  plotInsetsTarget,
}: {
  points: MonthlyRating[];
  /** The curve's name in the tooltip and the legend. */
  name: string;
  /** The dates shown; when absent, the first published month through the end of the last. */
  range?: { start: number; end: number };
  /** Ratings from games, one dot each, with their name in the legend. */
  games?: { name: string; ratings: readonly { date: number; rating: number }[] };
  /** Formats a date on the time axis and in the tooltip; years and months when absent. */
  formatDate?: (date: number) => string;
  height?: number;
  /** Told where the curve is drawn, for a control lined up with it. */
  plotInsetsTarget?: RefObject<HTMLElement | null>;
}) {
  // A React id holds characters a `url(#…)` reference cannot carry unescaped.
  const gradientId = `rating-history-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;
  const start = range?.start ?? monthStart(points[0]?.month ?? "");
  const end = range?.end ?? monthAfter(points[points.length - 1]?.month ?? "");
  const series = officialRatingSeries(points, start, end);
  const gameRatings = games?.ratings ?? [];
  const rows = mergeRatingSeries(series, gameRatings);
  const fontSize = useAtomValue(fontSizeAtom);
  const { tickMargin, height: xAxisHeight, extraChartHeight } = ratingTimeAxisProps(fontSize);
  const domain = rows.length > 0 ? ratingDomain([...series, ...gameRatings]) : undefined;
  return (
    <ResponsiveContainer width="100%" height={height + extraChartHeight}>
      <ComposedChart data={rows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        {plotInsetsTarget && <PlotInsetsReporter target={plotInsetsTarget} />}
        <defs>
          {/* Its own id: the dialog's chart can be open over the Ratings tab's. */}
          <linearGradient {...linearGradientProps} id={gradientId}>
            {gradientStops.map((stopProps, index) => (
              <stop key={index} {...stopProps} />
            ))}
          </linearGradient>
        </defs>
        <CartesianGrid strokeDasharray="3 3" vertical={false} />
        <XAxis
          dataKey="date"
          type="number"
          domain={[start, end]}
          ticks={formatDate ? undefined : yearTicks(points).map(monthStart)}
          tickFormatter={(date: number) =>
            formatDate ? formatDate(date) : String(new Date(date).getFullYear())
          }
          interval="preserveStartEnd"
          minTickGap={16}
          tickMargin={tickMargin}
          height={xAxisHeight}
        />
        <YAxis
          domain={domain}
          ticks={domain && ratingTicks(domain)}
          // Sized to its labels, which grow with the text-size setting.
          width="auto"
          allowDecimals={false}
          interval="preserveStartEnd"
        />
        <Tooltip
          contentStyle={tooltipContentStyle}
          cursor={tooltipCursorStyle}
          labelFormatter={(date) => (formatDate ?? monthLabel)(Number(date))}
        />
        {games && (
          // The series colours mark the entries; their names keep the text colour, so they read
          // at full contrast.
          <Legend
            formatter={(value: string) => (
              <span style={{ color: "var(--mantine-color-text)" }}>{value}</span>
            )}
          />
        )}
        <Area
          name={name}
          dataKey="official"
          type="stepAfter"
          connectNulls
          stroke="var(--cf-primary)"
          strokeWidth={2}
          fill={`url(#${gradientId})`}
          fillOpacity={0.25}
          isAnimationActive={false}
        />
        {games && (
          <Line
            name={games.name}
            dataKey="game"
            stroke={GAME_COLOR}
            strokeWidth={0}
            legendType="circle"
            dot={{ r: GAME_DOT_RADIUS, fill: GAME_COLOR, strokeWidth: 0 }}
            activeDot={{ r: GAME_DOT_RADIUS + 1, fill: GAME_COLOR, strokeWidth: 0 }}
            isAnimationActive={false}
          />
        )}
      </ComposedChart>
    </ResponsiveContainer>
  );
}
