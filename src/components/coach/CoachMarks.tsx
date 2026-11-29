import type { ReactNode } from "react";
import classes from "./CoachMarks.module.css";

export type CoachMarkTone = "accuracy" | "mistakes" | "neutral";

/**
 * Shared proportional bar mark used by InsightsCard, MistakeTallyCard, Principles tab counts,
 * and Training progress rows.
 * A zero, negative, null or non-finite fraction draws no fill element at all (never a
 * minimum-width sliver); a null or non-finite reference draws no tick.
 * The bar repeats the value shown in text, so it is hidden from assistive technology.
 */
export function ProportionBar({
  fraction,
  tone,
  soft = false,
  track = false,
  reference = null,
  className,
}: {
  /** Bar length as a share (0..1) of the available width; `null` or `<= 0` draws no fill. */
  fraction: number | null;
  tone: CoachMarkTone;
  /** De-emphasised fill for secondary rows. */
  soft?: boolean;
  /** Draws the full scale behind the bar; for bounded measures such as percentages or N of M. */
  track?: boolean;
  /** Position (0..1) of a reference tick on the scale. */
  reference?: number | null;
  className?: string;
}) {
  const width =
    fraction === null || !Number.isFinite(fraction) || fraction <= 0
      ? 0
      : Math.min(1, Math.max(0, fraction));
  const refPos =
    reference !== null && Number.isFinite(reference) ? Math.min(1, Math.max(0, reference)) : null;
  return (
    <div
      className={className ? `${classes.bar} ${className}` : classes.bar}
      data-track={track || undefined}
      aria-hidden="true"
    >
      {width > 0 && (
        <div
          className={classes.fill}
          data-bar-fill=""
          data-tone={tone}
          data-soft={soft || undefined}
          style={{ width: `${width * 100}%` }}
        />
      )}
      {refPos !== null && (
        <div className={classes.reference} data-reference="" style={{ left: `${refPos * 100}%` }} />
      )}
    </div>
  );
}

/**
 * Shared meter used by InsightsCard, MistakeTallyCard, and Training views: a proportional bar
 * beside its printed text value (and an optional change column in Insights).
 */
export function CoachMeter({
  fraction,
  tone,
  soft = false,
  track = false,
  reference = null,
  value,
  muted = false,
  compact = false,
  change,
  valueClassName,
  "data-testid": testId,
}: {
  /** Bar length as a share (0..1) of the available width; `null` or `<= 0` draws no fill. */
  fraction: number | null;
  tone: CoachMarkTone;
  /** De-emphasised fill for secondary rows. */
  soft?: boolean;
  /** Draws the full scale behind the bar; for bounded measures such as percentages or targets. */
  track?: boolean;
  /** Position (0..1) of a reference tick on the scale. */
  reference?: number | null;
  value: string;
  /** De-emphasises the printed value (e.g. zero cells in the tally). */
  muted?: boolean;
  /** Compact inline layout (smaller value text, auto value column) for dense table cells. */
  compact?: boolean;
  /** Optional change mark column (Insights comparison). */
  change?: ReactNode;
  valueClassName?: string;
  "data-testid"?: string;
}) {
  const withChange = change !== undefined;
  return (
    <div
      className={classes.meter}
      data-compact={compact || undefined}
      data-with-change={withChange || undefined}
      data-testid={testId}
    >
      <ProportionBar
        fraction={fraction}
        tone={tone}
        soft={soft}
        track={track}
        reference={reference}
      />
      <span
        className={valueClassName ? `${classes.meterValue} ${valueClassName}` : classes.meterValue}
        data-muted={muted || undefined}
      >
        {value}
      </span>
      {withChange && <span className={classes.meterChange}>{change}</span>}
    </div>
  );
}

/** Vertical room, in viewBox units, kept free above and below the line for its stroke and end dot. */
const TREND_PLOT_INSET = 10;

/**
 * Small trend line mark for the earlier values of a monthly review's rating line (Training).
 * Draws a line from oldest (left) to newest (right), scaled to its own min/max, with a dot on
 * the newest point. Returns `null` for fewer than two finite points. The Insights accuracy trend
 * is a separate interactive chart (`AccuracyTrendPlot`).
 */
export function CoachTrendPlot({
  points,
  tone = "accuracy",
  compact = false,
  ariaLabel,
  className,
  "data-testid": testId,
}: {
  points: readonly number[];
  tone?: CoachMarkTone;
  compact?: boolean;
  ariaLabel: string;
  className?: string;
  "data-testid"?: string;
}) {
  const finitePoints = points.filter((value) => Number.isFinite(value));
  if (finitePoints.length < 2) return null;

  const lowest = Math.min(...finitePoints);
  const highest = Math.max(...finitePoints);
  const last = finitePoints[finitePoints.length - 1];
  const span = highest - lowest;
  const yOf = (value: number) =>
    span === 0
      ? 50
      : 100 - TREND_PLOT_INSET - ((value - lowest) / span) * (100 - 2 * TREND_PLOT_INSET);
  const path = finitePoints
    .map((value, index) => {
      const x = (index / (finitePoints.length - 1)) * 100;
      return `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${yOf(value).toFixed(2)}`;
    })
    .join(" ");

  return (
    <div
      className={className ? `${classes.trendPlot} ${className}` : classes.trendPlot}
      data-compact={compact || undefined}
      data-testid={testId}
      role="img"
      aria-label={ariaLabel}
    >
      <svg
        className={classes.trendSvg}
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <path className={classes.trendLine} data-tone={tone} d={path} />
      </svg>
      <span
        className={classes.trendDot}
        data-tone={tone}
        style={{ top: `${yOf(last)}%` }}
        aria-hidden="true"
      />
    </div>
  );
}
