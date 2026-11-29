import { Text, VisuallyHidden } from "@mantine/core";
import type { TFunction } from "i18next";
import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { type PointerEvent, type ReactNode, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  type AccuracyTrend,
  type AccuracyTrendPoint,
  computeAccuracyScale,
} from "@/utils/coach/insights";
import { type CoachMarkTone, ProportionBar } from "./CoachMarks";
import { formatCalendarDate, formatCalendarDateRange } from "./coachPageState";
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
  tone: CoachMarkTone;
  /** De-emphasised fill, used for every row except the one a block points at. */
  soft?: boolean;
  /** Draws the full scale behind the bar; for bounded measures such as percentages. */
  track?: boolean;
  /** Position (0..1) of a reference tick on the scale. */
  reference?: number | null;
  value: string;
  change?: ReactNode;
}) {
  return (
    <div className={classes.meter}>
      <ProportionBar
        fraction={fraction}
        tone={tone}
        soft={soft}
        track={track}
        reference={reference}
      />
      <span className={classes.value}>{value}</span>
      <span className={classes.changeSlot}>{change}</span>
    </div>
  );
}

function describePointDates(t: TFunction, point: AccuracyTrendPoint, language: string): string {
  const { firstDateKey, lastDateKey } = point;
  if (firstDateKey === null || lastDateKey === null) return t("Coach.Insights.TrendNoDate");
  return formatCalendarDateRange(firstDateKey, lastDateKey, language);
}

/**
 * Accuracy across the window's games as a line, oldest on the left. Two or three labelled value
 * lines give the scale, the dates of the oldest and newest game sit under the ends, and the newest
 * point carries a dot. Pointing at the plot, or focusing it and using the arrow keys, shows one
 * point's accuracy, game count and dates; a visually hidden list carries every point as text.
 */
export function AccuracyTrendPlot({
  trend,
  format,
}: {
  trend: AccuracyTrend;
  format: (accuracy: number) => string;
}) {
  if (trend.points.length < 2) return null;
  // Its own component, so pointer and focus state go away with the chart.
  return <TrendChart trend={trend} format={format} />;
}

function TrendChart({
  trend,
  format,
}: {
  trend: AccuracyTrend;
  format: (accuracy: number) => string;
}) {
  const { t, i18n } = useTranslation();
  const [active, setActiveState] = useState<number | null>(null);
  // Mirrors `active` for handlers that run before a re-render, such as the focus that follows
  // the pointer press which picked a point.
  const activeRef = useRef<number | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const focused = useRef(false);
  const plotRef = useRef<HTMLDivElement>(null);
  const { points, averaged } = trend;
  const setActive = (index: number | null) => {
    activeRef.current = index;
    setActiveState(index);
  };

  const accuracies = points.map((point) => point.accuracy);
  const scale = computeAccuracyScale(accuracies);
  const lastIndex = points.length - 1;
  const xOf = (index: number) => (index / lastIndex) * 100;
  const yOf = (value: number) => ((scale.high - value) / (scale.high - scale.low)) * 100;
  const path = accuracies
    .map(
      (value, index) =>
        `${index === 0 ? "M" : "L"}${xOf(index).toFixed(2)} ${yOf(value).toFixed(2)}`,
    )
    .join(" ");

  const describe = (point: AccuracyTrendPoint) =>
    t("Coach.Insights.TrendPoint", {
      dates: describePointDates(t, point, i18n.language),
      accuracy: format(point.accuracy),
      games: t("Coach.Insights.TrendPointGames", { count: point.gameCount }),
    });

  const first = points[0];
  const last = points[lastIndex];
  const startDate = first.firstDateKey && formatCalendarDate(first.firstDateKey, i18n.language);
  const endDate = last.lastDateKey && formatCalendarDate(last.lastDateKey, i18n.language);

  const moveTo = (index: number) => {
    const clamped = Math.max(0, Math.min(lastIndex, index));
    setActive(clamped);
    setAnnouncement(describe(points[clamped]));
  };

  // The crosshair snaps to the point nearest the pointer along the time axis.
  const pointAt = (event: PointerEvent<HTMLElement>) => {
    const rect = plotRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const fraction = (event.clientX - rect.left) / rect.width;
    setActive(Math.max(0, Math.min(lastIndex, Math.round(fraction * lastIndex))));
  };

  // A trend that lost points while one was shown keeps showing its newest point.
  const shown = active === null ? null : Math.min(active, lastIndex);
  const activePoint = shown === null ? null : points[shown];
  const activeX = shown === null ? 0 : xOf(shown);

  return (
    <div className={classes.trend} data-testid="coach-insights-trend">
      <div
        className={classes.trendChart}
        role="group"
        tabIndex={0}
        aria-label={t("Coach.Insights.TrendLabel", {
          first: format(first.accuracy),
          last: format(last.accuracy),
          lowest: format(Math.min(...accuracies)),
          highest: format(Math.max(...accuracies)),
        })}
        onFocus={() => {
          focused.current = true;
          moveTo(activeRef.current ?? lastIndex);
        }}
        onBlur={() => {
          focused.current = false;
          setActive(null);
        }}
        onKeyDown={(event) => {
          const current = Math.min(activeRef.current ?? lastIndex, lastIndex);
          const next =
            event.key === "ArrowLeft"
              ? current - 1
              : event.key === "ArrowRight"
                ? current + 1
                : event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? lastIndex
                    : null;
          if (next === null) return;
          event.preventDefault();
          moveTo(next);
        }}
        onPointerMove={pointAt}
        onPointerDown={pointAt}
        onPointerLeave={() => {
          if (!focused.current) setActive(null);
        }}
      >
        <div className={classes.trendScale} aria-hidden="true">
          {scale.lines.map((line) => (
            <span key={line} className={classes.trendScaleLabel} style={{ top: `${yOf(line)}%` }}>
              {`${line}%`}
            </span>
          ))}
        </div>
        <div ref={plotRef} className={classes.trendPlot} data-testid="coach-insights-trend-plot">
          {scale.lines.map((line) => (
            <span
              key={line}
              className={classes.trendGridLine}
              style={{ top: `${yOf(line)}%` }}
              aria-hidden="true"
            />
          ))}
          <svg
            className={classes.trendSvg}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path className={classes.trendLine} d={path} />
          </svg>
          {activePoint && (
            <span
              className={classes.trendCrosshair}
              style={{ left: `${activeX}%` }}
              aria-hidden="true"
            />
          )}
          <span
            className={classes.trendDot}
            style={{ left: "100%", top: `${yOf(last.accuracy)}%` }}
            aria-hidden="true"
          />
          {activePoint && (
            <>
              <span
                className={classes.trendDot}
                data-active=""
                style={{ left: `${activeX}%`, top: `${yOf(activePoint.accuracy)}%` }}
                aria-hidden="true"
              />
              <div
                className={classes.trendTip}
                data-testid="coach-insights-trend-tip"
                data-side={activeX > 50 ? "left" : "right"}
                style={{ left: `${activeX}%` }}
                aria-hidden="true"
              >
                <span className={classes.trendTipValue}>{format(activePoint.accuracy)}</span>
                <span>{t("Coach.Insights.TrendPointGames", { count: activePoint.gameCount })}</span>
                <span>{describePointDates(t, activePoint, i18n.language)}</span>
              </div>
            </>
          )}
        </div>
        <div className={classes.trendAxis} aria-hidden="true">
          <span>{startDate}</span>
          <span>{endDate}</span>
        </div>
      </div>
      <VisuallyHidden component="ol" aria-label={t("Coach.Insights.TrendPointsLabel")}>
        {points.map((point, index) => (
          // Points are positional: the list is rebuilt whole whenever the trend changes.
          <li key={index}>{describe(point)}</li>
        ))}
      </VisuallyHidden>
      <VisuallyHidden aria-live="polite">{announcement}</VisuallyHidden>
      <Text size="xs" c="dimmed">
        {averaged ? t("Coach.Insights.TrendPerGroup") : t("Coach.Insights.TrendPerGame")}
      </Text>
    </div>
  );
}
