import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { MonthlyRating } from "./index";

const HISTORY_CHART_HEIGHT = 200;
/** Rating axis ends are rounded to this step, with at least `RATING_PADDING` beyond the data. */
const RATING_STEP = 50;
const RATING_PADDING = 10;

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
export function ratingDomain(points: readonly MonthlyRating[]): [number, number] {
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

/**
 * One rating kind's published ratings by month. Loaded on demand by the official-ratings dialog,
 * so the chart library stays out of the board route's chunk.
 */
export default function RatingHistoryChart({ points }: { points: MonthlyRating[] }) {
  const domain = ratingDomain(points);
  return (
    <ResponsiveContainer width="100%" height={HISTORY_CHART_HEIGHT}>
      <LineChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid strokeDasharray="3 3" />
        <XAxis
          dataKey="month"
          ticks={yearTicks(points)}
          interval="preserveStartEnd"
          tickFormatter={(month: string) => month.slice(0, 4)}
          minTickGap={16}
        />
        <YAxis domain={domain} ticks={ratingTicks(domain)} width={48} allowDecimals={false} />
        <Tooltip />
        <Line
          type="monotone"
          dataKey="rating"
          stroke="var(--cf-primary)"
          strokeWidth={2}
          dot={false}
          isAnimationActive={false}
        />
      </LineChart>
    </ResponsiveContainer>
  );
}
