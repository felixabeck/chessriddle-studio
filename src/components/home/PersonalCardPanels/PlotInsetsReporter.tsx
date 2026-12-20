import { type RefObject, useLayoutEffect, useRef } from "react";
import { useChartWidth, usePlotArea } from "recharts";

/** The room beside a chart's plot area, for controls below the chart that line up with it. */
export const PLOT_INSET_LEFT = "--plot-inset-left";
export const PLOT_INSET_RIGHT = "--plot-inset-right";

/**
 * Inside a chart: writes where its plot area lies within `target` into `target`'s style. Not into
 * React state: a render of the chart's parent makes the chart measure its axis again, which would
 * never settle.
 */
export default function PlotInsetsReporter({ target }: { target: RefObject<HTMLElement | null> }) {
  const markRef = useRef<SVGGElement>(null);
  const plot = usePlotArea();
  const chartWidth = useChartWidth();
  const left = plot?.x;
  const plotWidth = plot?.width;
  useLayoutEffect(() => {
    const chart = markRef.current?.ownerSVGElement?.getBoundingClientRect();
    const host = target.current;
    if (!chart || !host || left === undefined || plotWidth === undefined) return;
    // The chart need not fill the target: the database card pads its charts.
    const bounds = host.getBoundingClientRect();
    const plotLeft = chart.left + left;
    host.style.setProperty(PLOT_INSET_LEFT, `${plotLeft - bounds.left}px`);
    host.style.setProperty(PLOT_INSET_RIGHT, `${bounds.right - plotLeft - plotWidth}px`);
    // The chart's width is listed so that a resize measures again.
  }, [left, plotWidth, chartWidth, target]);
  return <g ref={markRef} />;
}
