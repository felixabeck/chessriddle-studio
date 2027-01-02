import { AreaChart, type ChartReferenceLineProps } from "@mantine/charts";
import { Box, LoadingOverlay, Paper, Stack, Text } from "@mantine/core";
import equal from "fast-deep-equal";
import { useCallback, useContext, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { CategoricalChartFunc } from "recharts/types/chart/types";
import { useStore } from "zustand";
import { useFormatSan } from "@/hooks/useFormatSan";
import { useUnhurriedValue } from "@/hooks/useUnhurriedValue";
import { isTreeViewDeferred, useTreeView } from "@/state/deferredTreeView";
import {
  ANNOTATION_INFO,
  annotationTextColor,
  formatNagGlyphs,
  isBasicAnnotation,
  type MomentAnnotation,
  momentAnnotationColor,
  nagGlyphs,
} from "@/utils/annotation";
import type { AnnotationHue } from "@/styles/theme";
import { positionFromFen } from "@/utils/chessops";
import { skipWhile, takeWhile } from "@/utils/misc";
import { getGamePhases } from "@/utils/phase";
import type { Score } from "@/bindings";
import { displayedScore } from "@/utils/displayedScore";
import { formatScore, whiteWinChance } from "@/utils/score";
import { type ListNode, type TreeNode, treeIteratorPlayedLine } from "@/utils/treeReducer";
import classes from "./EvalChart.module.css";
import { TreeStateContext } from "./TreeStateContext";

interface EvalChartProps {
  isAnalysing: boolean;
  highlightedMovePath?: number[] | null;
  onHoverMove?: (movePath: number[] | null) => void;
  /**
   * Optional map from 1-based mainline index to the key moment's display mark (F5).
   * When provided, drives dots, tooltip titles and colours instead of `node.nags`.
   */
  momentMarks?: ReadonlyMap<number, MomentAnnotation>;
}

type DataPoint = {
  name: string;
  cpText: string;
  /**
   * Each side's winning chances for the tooltip: the engine's win/draw/loss numbers when this
   * move still carries them, otherwise White and Black derived from the evaluation.
   */
  winChanceLines: string[];
  yValue: number | "none";
  movePath: number[];
  color: AnnotationHue | "gray";
  hasDot: boolean;
};

/** Engine WDL values are per mille. */
const WDL_SCALE = 1000;
/** Derived win chances are percentages. */
const WIN_CHANCE_SCALE = 100;
const WDL_FRACTION_DIGITS = 1;

/**
 * How often the chart follows a running engine at most. Every change draws the whole chart, and the
 * newest score already stands on the evaluation bar.
 */
const LIVE_SCORE_INTERVAL_MS = 1_000;

function getYValue(node: TreeNode, score: Score | null): number | undefined {
  if (score) {
    let cp: number = score.value.value;
    if (score.value.type === "mate" || (score.value.type === "dtz" && score.value.value !== 0)) {
      cp = score.value.value > 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
    }
    return 2 / (1 + Math.exp(-0.004 * cp)) - 1;
  }
  if (node.children.length === 0) {
    const [pos] = positionFromFen(node.fen);
    if (pos) {
      if (pos.isCheckmate()) {
        return pos.turn === "white" ? -1 : 1;
      }
      if (pos.isStalemate()) {
        return 0;
      }
    }
  }
  return undefined;
}

/** The dashed line where a phase begins; none when the game never reaches it. */
function phaseLine(
  data: DataPoint[],
  ply: number | null,
  label: string,
  edge: "Top" | "Bottom",
): ChartReferenceLineProps[] {
  const point = ply === null ? undefined : data[ply];
  if (ply === null || !point) return [];
  // In the right half the label stands before its line, where the chart's edge cannot cut it off:
  // "Right" is the end of the text that touches the line.
  const anchor = ply > (data.length - 1) / 2 ? "Right" : "Left";
  return [
    {
      x: point.name,
      color: "var(--cf-border-strong)",
      strokeDasharray: "5 5",
      label,
      labelPosition: `inside${edge}${anchor}`,
    },
  ];
}

function EvalChart({
  isAnalysing,
  highlightedMovePath = null,
  onHoverMove,
  momentMarks,
}: EvalChartProps) {
  const { t, i18n } = useTranslation();
  const formatSan = useFormatSan();

  const store = useContext(TreeStateContext)!;
  const root = useTreeView(store, (s) => s.root);
  const engineScores = useUnhurriedValue(
    useTreeView(store, (s) => s.engineScores),
    root,
    LIVE_SCORE_INTERVAL_MS,
  );
  const position = useStore(store, (s) => s.position);
  const goToMove = useStore(store, (s) => s.goToMove);

  const lastHoveredPathRef = useRef<number[] | null>(null);

  function gradientOffset(data: DataPoint[]) {
    const dataMax = Math.max(...data.map((i) => (i.yValue !== "none" ? i.yValue : 0)));
    const dataMin = Math.min(...data.map((i) => (i.yValue !== "none" ? i.yValue : 0)));

    if (dataMax <= 0) return 0;
    if (dataMin >= 0) return 1;

    return dataMax / (dataMax - dataMin);
  }

  const nodes = useMemo(() => {
    if (isTreeViewDeferred(store)) return [];
    const allNodes = treeIteratorPlayedLine(root);
    const withoutRoot = skipWhile(allNodes, (node: ListNode) => node.position.length === 0);
    return [...takeWhile(withoutRoot, (node: ListNode) => node.node.move !== undefined)];
  }, [root, store]);

  const data = useMemo<DataPoint[]>(() => {
    // Percent shaping is locale-dependent (fr-FR writes "45 %", de-DE "45,3 %").
    const percent = new Intl.NumberFormat(i18n.language, {
      style: "percent",
      maximumFractionDigits: WDL_FRACTION_DIGITS,
    });
    const formatPercent = (value: number, scale: number) => percent.format(value / scale);
    return nodes.map((currentNode) => {
      const node = currentNode.node;
      const [pos] = positionFromFen(node.fen);
      const score = displayedScore(root, engineScores, node);
      const terminalText = () => {
        if (node.children.length === 0 && pos) {
          if (pos.isCheckmate()) return t("Common.Checkmate");
          if (pos.isStalemate()) return t("Common.Stalemate");
        }
        return t("Board.Analysis.NotAnalysed");
      };
      const winChanceLines = () => {
        if (!score) return [];
        const wdl = score.wdl;
        if (wdl) {
          return [
            t("Board.Analysis.WDL.White", { percent: formatPercent(wdl[0], WDL_SCALE) }),
            t("Board.Analysis.WDL.Draw", { percent: formatPercent(wdl[1], WDL_SCALE) }),
            t("Board.Analysis.WDL.Black", { percent: formatPercent(wdl[2], WDL_SCALE) }),
          ];
        }
        const white = whiteWinChance(score, node.fen);
        if (white === null) return [];
        return [
          t("Board.Analysis.WDL.White", { percent: formatPercent(white, WIN_CHANCE_SCALE) }),
          t("Board.Analysis.WDL.Black", {
            percent: formatPercent(WIN_CHANCE_SCALE - white, WIN_CHANCE_SCALE),
          }),
        ];
      };
      const moveLabel = `${Math.ceil(node.halfMoves / 2)}.${pos?.turn === "black" ? "" : ".."} ${formatSan(node.san ?? "")}`;
      let name: string;
      let color: AnnotationHue | "gray";
      let hasDot: boolean;
      if (momentMarks !== undefined) {
        const mark = momentMarks.get(currentNode.position.length);
        name = mark ? `${moveLabel}${mark}` : moveLabel;
        color = mark ? momentAnnotationColor(mark) : "gray";
        hasDot = mark !== undefined;
      } else {
        const annotations = nagGlyphs(node.nags);
        name = `${moveLabel}${formatNagGlyphs(annotations)}`;
        color = ANNOTATION_INFO[annotations[0]]?.color || "gray";
        hasDot = Boolean(annotations[0] && isBasicAnnotation(annotations[0]));
      }
      return {
        name,
        cpText: score
          ? `${t("Board.Analysis.Advantage")}: ${formatScore(score.value)}`
          : terminalText(),
        yValue: getYValue(node, score) ?? "none",
        movePath: currentNode.position,
        color,
        hasDot,
        winChanceLines: winChanceLines(),
      };
    });
  }, [nodes, root, engineScores, momentMarks, t, i18n.language, formatSan]);

  const reportHoveredMove = useCallback(
    (nextPath: number[] | null) => {
      if (!onHoverMove) return;
      if (equal(lastHoveredPathRef.current, nextPath)) return;
      lastHoveredPathRef.current = nextPath;
      onHoverMove(nextPath);
    },
    [onHoverMove],
  );

  const onChartClick = useCallback<CategoricalChartFunc>(
    (e) => {
      if (store.getState().root !== root) return;
      const match = data.find((point) => point.name === e.activeLabel);
      if (match) {
        goToMove(match.movePath);
      }
    },
    [data, goToMove, root, store],
  );

  const onChartMouseMove = useCallback<CategoricalChartFunc>(
    (e) => {
      if (!onHoverMove) return;
      const match = e?.activeLabel ? data.find((point) => point.name === e.activeLabel) : undefined;
      reportHoveredMove(match ? match.movePath : null);
    },
    [data, onHoverMove, reportHoveredMove],
  );

  const onChartMouseLeave = useCallback(() => {
    reportHoveredMove(null);
  }, [reportHoveredMove]);

  const phases = useMemo(() => {
    const validBoards = nodes.map((n) => positionFromFen(n.node.fen)[0]).filter((b) => b !== null);
    return getGamePhases(validBoards);
  }, [nodes]);

  const currentPositionName = data.find((point) => equal(point.movePath, position))?.name;
  const highlightedPositionName = highlightedMovePath
    ? data.find((point) => equal(point.movePath, highlightedMovePath))?.name
    : undefined;

  // A game that starts in an endgame enters both phases on the same move: only the endgame counts.
  const middlegamePly = phases.middlegamePly === phases.endgamePly ? null : phases.middlegamePly;

  const referenceLines: ChartReferenceLineProps[] = [
    {
      y: 0,
      color: "var(--cf-border-strong)",
    },
    {
      x: currentPositionName,
      color: "var(--cf-primary)",
    },
    ...(highlightedPositionName
      ? [
          {
            x: highlightedPositionName,
            color: "var(--cf-primary)",
            strokeDasharray: "2 2",
          },
        ]
      : []),
    // The labels stand at opposite edges, so phases a few moves apart never print over each other.
    ...phaseLine(data, middlegamePly, t("Board.Analysis.Middlegame"), "Top"),
    ...phaseLine(data, phases.endgamePly, t("Board.Analysis.Endgame"), "Bottom"),
  ];

  const colouroffset = gradientOffset(data);

  const areaProps = useMemo(
    () => ({
      isAnimationActive: false,
      dot: <CustomDot highlightedName={highlightedPositionName} />,
    }),
    [highlightedPositionName],
  );

  return (
    <Stack>
      <Box pos="relative">
        <LoadingOverlay visible={isAnalysing === true} />
        <AreaChart
          className={classes.chart}
          h={150}
          curveType="monotone"
          data={data}
          dataKey={"name"}
          series={[{ name: "yValue", color: "var(--cf-border-strong)" }]}
          connectNulls={false}
          withXAxis={false}
          withYAxis={false}
          yAxisProps={{ domain: [-1, 1] }}
          type="split"
          fillOpacity={0.8}
          splitColors={["var(--cf-eval-bar-light)", "var(--cf-eval-bar-dark)"]}
          splitOffset={colouroffset}
          activeDotProps={{ r: 3, strokeWidth: 1 }}
          dotProps={{ r: 0 }}
          referenceLines={referenceLines}
          areaChartProps={{
            onClick: onChartClick,
            onMouseMove: onChartMouseMove,
            onMouseLeave: onChartMouseLeave,
            style: { cursor: "pointer" },
          }}
          areaProps={areaProps}
          gridAxis="none"
          tooltipProps={{
            content: ({ payload, active }) => <CustomTooltip active={active} payload={payload} />,
          }}
        />
      </Box>
    </Stack>
  );
}

function CustomTooltip({
  active,
  payload,
}: {
  active?: boolean;
  payload: readonly { payload: DataPoint }[];
}) {
  if (active && payload && payload.length && payload[0].payload) {
    const dataPoint = payload[0].payload;
    return (
      <Paper px="md" py="sm" withBorder radius="md" className={classes.chartTooltip}>
        <Text className={classes.tooltipTitle} c={annotationTextColor(dataPoint.color)}>
          {dataPoint.name}
        </Text>
        <Text>{dataPoint.cpText}</Text>
        {dataPoint.winChanceLines.map((line) => (
          <Text key={line} c="dimmed" fz="sm">
            {line}
          </Text>
        ))}
      </Paper>
    );
  }
  return null;
}

function CustomDot(props: {
  cx?: number;
  cy?: number;
  payload?: DataPoint;
  highlightedName?: string;
}) {
  const { cx, cy, payload, highlightedName } = props;
  if (!payload) return null;
  // Recharts hands a gap point an undefined coordinate; a circle there would sit at the edge.
  if (!Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  const isHighlighted = highlightedName !== undefined && payload.name === highlightedName;
  if (!payload.hasDot && !isHighlighted) return null;
  const fill = payload.hasDot ? `var(--mantine-color-${payload.color}-7)` : "var(--cf-primary)";
  return (
    <circle
      cx={cx}
      cy={cy}
      r={isHighlighted ? 6 : 4}
      fill={fill}
      stroke={isHighlighted ? "var(--cf-primary)" : "var(--mantine-color-body)"}
      strokeWidth={isHighlighted ? 2 : 1}
      data-highlighted={isHighlighted || undefined}
      style={{ pointerEvents: "none" }}
    />
  );
}

export default EvalChart;
