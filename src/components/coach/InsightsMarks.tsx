import { Text, VisuallyHidden } from "@mantine/core";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { AccuracyTrend } from "@/utils/coach/insights";
import classes from "./InsightsCard.module.css";

/** Which direction of a change counts as better; `none` is a plain fact without a judgement. */
type ChangeGoal = "higher" | "lower" | "none";

type ChangeValence = "better" | "worse" | "neutral";

/**
 * Change against the previous window: an arrow for the direction, the amount in text, and green
 * or red on the arrow for better or worse. A change that rounds to zero at the shown precision is
 * neutral and takes a dash. The spoken and hover text names direction and judgement in words.
 *
 * The dash is drawn in CSS. lucide's `Minus` is otherwise used only by the board route; importing
 * it here moves it into a chunk both routes load, which put the board route 51 bytes over its
 * transfer budget (measured 2026-11-28: 620,051 of 620,000 gzip bytes).
 */
export function ChangeMark({
  delta,
  format,
  goal,
}: {
  delta: number | null;
  /** Formats the absolute amount with the unit and precision of the value it belongs to. */
  format: (amount: number) => string;
  goal: ChangeGoal;
}) {
  const { t } = useTranslation();
  if (delta === null) return null;

  const amount = format(Math.abs(delta));
  const direction = Number.parseFloat(amount) === 0 ? "none" : delta > 0 ? "up" : "down";
  const valence: ChangeValence =
    direction === "none" || goal === "none"
      ? "neutral"
      : (direction === "up") === (goal === "higher")
        ? "better"
        : "worse";

  const Arrow = direction === "up" ? ArrowUpRight : direction === "down" ? ArrowDownRight : null;
  const directionText =
    direction === "up"
      ? t("Coach.Insights.ChangeUp", { amount })
      : direction === "down"
        ? t("Coach.Insights.ChangeDown", { amount })
        : t("Coach.Insights.ChangeNone");
  const spoken =
    valence === "better"
      ? `${directionText}, ${t("Coach.Insights.ChangeBetter")}`
      : valence === "worse"
        ? `${directionText}, ${t("Coach.Insights.ChangeWorse")}`
        : directionText;

  return (
    <span
      className={classes.change}
      data-valence={valence}
      data-direction={direction}
      title={spoken}
    >
      <span className={classes.changeIcon} aria-hidden="true">
        {Arrow ? <Arrow size="0.8rem" /> : <span className={classes.changeDash} />}
      </span>
      <span aria-hidden="true">{amount}</span>
      <VisuallyHidden>{spoken}</VisuallyHidden>
    </span>
  );
}

/**
 * One measure as a bar with its value and change beside it. The bar repeats the value shown in
 * text, so it is hidden from assistive technology.
 */
export function Meter({
  fraction,
  tone,
  soft = false,
  track = false,
  reference = null,
  value,
  change,
}: {
  /** Bar length as a share (0..1) of the available width; `null` draws no bar. */
  fraction: number | null;
  tone: "accuracy" | "mistakes";
  /** De-emphasised fill, used for every row except the one a block points at. */
  soft?: boolean;
  /** Draws the full scale behind the bar; for bounded measures such as percentages. */
  track?: boolean;
  /** Position (0..1) of a reference tick on the scale. */
  reference?: number | null;
  value: string;
  change?: ReactNode;
}) {
  const width = fraction === null ? 0 : Math.min(1, Math.max(0, fraction));
  return (
    <div className={classes.meter}>
      <div className={classes.bar} data-track={track || undefined} aria-hidden="true">
        {width > 0 && (
          <div
            className={classes.fill}
            data-tone={tone}
            data-soft={soft || undefined}
            style={{ width: `${width * 100}%` }}
          />
        )}
        {reference !== null && (
          <div
            className={classes.reference}
            data-reference=""
            style={{ left: `${Math.min(1, Math.max(0, reference)) * 100}%` }}
          />
        )}
      </div>
      <span className={classes.value}>{value}</span>
      <span className={classes.changeSlot}>{change}</span>
    </div>
  );
}

/** Vertical room, in viewBox units, kept free above and below the line for its stroke and end dot. */
const TREND_PLOT_INSET = 10;

/**
 * Accuracy across the window's games as a small line, oldest on the left, scaled to its own
 * lowest and highest point. The newest point carries a dot. Its values are named in the
 * accessible label; the caption says what one point stands for.
 */
export function AccuracyTrendPlot({
  trend,
  format,
}: {
  trend: AccuracyTrend;
  format: (accuracy: number) => string;
}) {
  const { t } = useTranslation();
  const { points, averaged } = trend;
  if (points.length < 2) return null;

  const lowest = Math.min(...points);
  const highest = Math.max(...points);
  const first = points[0];
  const last = points[points.length - 1];
  const span = highest - lowest;
  const yOf = (value: number) =>
    span === 0
      ? 50
      : 100 - TREND_PLOT_INSET - ((value - lowest) / span) * (100 - 2 * TREND_PLOT_INSET);
  const path = points
    .map((value, index) => {
      const x = (index / (points.length - 1)) * 100;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${yOf(value).toFixed(2)}`;
    })
    .join(" ");

  return (
    <div className={classes.trend} data-testid="coach-insights-trend">
      <div
        className={classes.trendPlot}
        role="img"
        aria-label={t("Coach.Insights.TrendLabel", {
          first: format(first),
          last: format(last),
          lowest: format(lowest),
          highest: format(highest),
        })}
      >
        <svg
          className={classes.trendSvg}
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path className={classes.trendLine} d={path} />
        </svg>
        <span className={classes.trendDot} style={{ top: `${yOf(last)}%` }} aria-hidden="true" />
      </div>
      <Text size="xs" c="dimmed">
        {averaged ? t("Coach.Insights.TrendPerGroup") : t("Coach.Insights.TrendPerGame")}
      </Text>
    </div>
  );
}
