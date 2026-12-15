import { Tooltip } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TrendPoint } from "@/components/databases/openingRecency";
import classes from "./OpeningsTable.module.css";

const WIDTH = 18;
const HEIGHT = 12;
/** A trend's vertical scale spans at least this share, so small wobbles stay flat. */
const MIN_SHARE_RANGE = 0.1;

/** The line's points in the 18 × 12 box: years left to right, a larger share higher. */
export function polylinePoints(points: readonly TrendPoint[]): string {
  const shares = points.map((point) => point.share);
  const low = Math.min(...shares);
  const high = Math.max(...shares);
  const range = Math.max(high - low, MIN_SHARE_RANGE);
  const floor = Math.max(0, Math.min(low - (range - (high - low)) / 2, 1 - range));
  const firstYear = points[0].year;
  const yearSpan = Math.max(points[points.length - 1].year - firstYear, 1);
  return points
    .map((point) => {
      const x = ((point.year - firstYear) / yearSpan) * (WIDTH - 2) + 1;
      const y = HEIGHT - 1 - ((point.share - floor) / range) * (HEIGHT - 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");
}

/**
 * A move's share of the position's games over the last years as a small line, or an empty slot of
 * the same width so the moves stay aligned.
 */
export default function MoveTrend({ points }: { points: readonly TrendPoint[] | null }) {
  const { t } = useTranslation();
  if (!points) return <span className={classes.trend} aria-hidden />;
  const first = points[0];
  const last = points[points.length - 1];
  const label = t("Board.Database.StatsTable.Trend", {
    firstYear: first.year,
    firstShare: Math.round(first.share * 100),
    lastYear: last.year,
    lastShare: Math.round(last.share * 100),
  });
  return (
    <Tooltip label={label}>
      <svg
        className={classes.trend}
        role="img"
        aria-label={label}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        width={WIDTH}
        height={HEIGHT}
        data-move-trend
      >
        <polyline
          points={polylinePoints(points)}
          fill="none"
          stroke="currentColor"
          strokeWidth={1.25}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      </svg>
    </Tooltip>
  );
}
