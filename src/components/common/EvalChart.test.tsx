import { MantineProvider } from "@mantine/core";
import { act, cloneElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Score } from "@/bindings";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { catalogueI18n } from "@/tests/catalogues";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { MomentAnnotation } from "@/utils/annotation";
import { formatScore, getWinChance } from "@/utils/score";
import type { TreeNode } from "@/utils/treeReducer";
import EvalChart from "./EvalChart";
import { TreeStateContext } from "./TreeStateContext";

const i18nMock = vi.hoisted(() => ({
  language: "en-US",
  t: (key: string, _options?: Record<string, unknown>) => key,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: i18nMock.t, i18n: { language: i18nMock.language } }),
}));
vi.mock("@/platform/native", () => ({ platform: () => "linux", warn: vi.fn(), error: vi.fn() }));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

// Mantine AreaChart spreads resolved areaProps into both the filled Area and the dots Area
// for each series. The dots layer is rendered because withDots defaults to true.
// The tooltip is rendered as recharts would while the point at `chartMock.tooltipIndex` is
// hovered. A point whose series value is "none" gets no coordinate, as recharts gives a gap.
const chartMock = vi.hoisted(() => ({ tooltipIndex: 0 }));
vi.mock("@mantine/charts", () => ({
  AreaChart: ({
    data,
    series,
    referenceLines,
    areaProps,
    areaChartProps,
    type,
    tooltipProps,
  }: any) => (
    <div
      data-chart-type={type}
      onMouseMove={(e) =>
        areaChartProps?.onMouseMove?.({
          activeLabel: (e.target as HTMLElement).getAttribute("data-hover-label") ?? data[0]?.name,
        })
      }
      onMouseLeave={() => areaChartProps?.onMouseLeave?.()}
    >
      <div data-tooltip>
        {tooltipProps.content({
          active: true,
          payload: series.map((entry: any) => ({
            payload: data[chartMock.tooltipIndex],
            value: data[chartMock.tooltipIndex]?.[entry.name],
          })),
        })}
      </div>
      {referenceLines.map((line: any, index: number) => (
        <div
          key={index}
          data-reference-line
          data-x={line.x}
          data-y={line.y}
          data-label={line.label}
          data-color={line.color}
          data-label-position={line.labelPosition}
        />
      ))}
      {series.map((series: any) => (
        <div key={series.name} data-series={series.name}>
          {["area", "dots"].map((layer) => {
            const resolved = typeof areaProps === "function" ? areaProps(series) : areaProps;
            return (
              <div
                key={layer}
                data-layer={layer}
                data-animation-active={String(resolved?.isAnimationActive)}
              >
                {data.map((point: any, index: number) => {
                  const value = point[series.name];
                  const isGap = value === "none";
                  return (
                    <svg key={point.name} data-point={point.name} data-y-value={point.yValue}>
                      {resolved?.dot &&
                        cloneElement(resolved.dot, {
                          payload: point,
                          cx: index * 10,
                          cy: isGap ? undefined : 10,
                        })}
                    </svg>
                  );
                })}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  ),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let host: HTMLDivElement;
let root: Root;
let store: TreeStore;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createTreeStore();
  store.getState().makeMove({ payload: "e4" });
  store.getState().makeMove({ payload: "e5" });
  const score: Score = { value: { type: "cp", value: 30 }, wdl: [500, 300, 200] };
  store.setState((state) => {
    const first = state.root.children[0];
    const second = first.children[0];
    return {
      root: {
        ...state.root,
        score,
        children: [
          {
            ...first,
            score,
            nags: [1],
            // Material snapshots cross the real phase thresholds: eight pieces, then four.
            fen: "r1b1kb1r/pppppppp/8/8/4P3/8/PPPP1PPP/R1B1KB1R b KQkq - 0 1",
            children: [
              {
                ...second,
                score,
                fen: "r3k2r/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/R3K2R w KQkq - 0 2",
              },
            ],
          },
        ],
      },
    };
  });
});

afterEach(async () => {
  chartMock.tooltipIndex = 0;
  i18nMock.language = "en-US";
  i18nMock.t = (key: string) => key;
  await act(async () => root.unmount());
  host.remove();
});

async function renderChart(props?: {
  highlightedMovePath?: number[] | null;
  onHoverMove?: (movePath: number[] | null) => void;
  momentMarks?: ReadonlyMap<number, MomentAnnotation>;
}) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <TreeStateContext.Provider value={store}>
          <EvalChart isAnalysing={false} {...props} />
        </TreeStateContext.Provider>
      </MantineProvider>,
    ),
  );
}

function referenceLines() {
  return [...host.querySelectorAll("[data-reference-line]")].map((line) => ({
    x: line.getAttribute("data-x"),
    y: line.getAttribute("data-y"),
    label: line.getAttribute("data-label"),
    labelPosition: line.getAttribute("data-label-position"),
  }));
}

const expectedReferenceLines = [
  { x: null, y: "0", label: null, labelPosition: null },
  { x: "1... e5", y: null, label: null, labelPosition: null },
  { x: "1. e4!", y: null, label: "Board.Analysis.Middlegame", labelPosition: "insideTopLeft" },
  { x: "1... e5", y: null, label: "Board.Analysis.Endgame", labelPosition: "insideBottomRight" },
];

test("CP renders zero line, both phase labels inside the chart and one annotation dot per layer", async () => {
  await renderChart();
  expect(host.querySelector("[data-chart-type]")?.getAttribute("data-chart-type")).toBe("split");
  expect(referenceLines()).toEqual(expectedReferenceLines);
  expect(host.querySelectorAll("svg circle")).toHaveLength(2);
  const layers = [...host.querySelectorAll('[data-series="yValue"] [data-layer]')];
  expect(layers.map((layer) => layer.getAttribute("data-layer"))).toEqual(["area", "dots"]);
  for (const layer of layers) {
    expect(layer.querySelectorAll("circle")).toHaveLength(1);
    expect(layer.querySelectorAll('[data-point="1. e4!"] circle')).toHaveLength(1);
  }
});

test("the phase lines keep the border colour", async () => {
  await renderChart();
  const phaseLines = [...host.querySelectorAll("[data-reference-line][data-label]")];
  expect(phaseLines.map((line) => line.getAttribute("data-color"))).toEqual([
    "var(--cf-border-strong)",
    "var(--cf-border-strong)",
  ]);
});

test.each([
  { ply: 1, labelPosition: "insideBottomLeft" },
  { ply: 2, labelPosition: "insideBottomLeft" },
  { ply: 3, labelPosition: "insideBottomRight" },
])(
  "the label of a phase that starts at 0-based ply $ply of five moves stands $labelPosition",
  async ({ ply, labelPosition }) => {
    store = createTreeStore();
    for (const san of ["e4", "e5", "Nf3", "Nc6", "Bc4"])
      store.getState().makeMove({ payload: san });
    const withEndgameFrom = (node: TreeNode, index: number): TreeNode => ({
      ...node,
      fen: index >= ply ? "r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1" : node.fen,
      children: node.children.map((child) => withEndgameFrom(child, index + 1)),
    });
    store.setState((state) => ({ root: withEndgameFrom(state.root, -1) }));
    await renderChart();
    expect(
      referenceLines()
        .filter((line) => line.label !== null)
        .map((line) => [line.label, line.labelPosition]),
    ).toEqual([["Board.Analysis.Endgame", labelPosition]]);
  },
);

test("a game that starts in an endgame has one phase line, the endgame's", async () => {
  store.setState((state) => {
    const first = state.root.children[0];
    return {
      root: {
        ...state.root,
        children: [{ ...first, fen: "r3k2r/pppppppp/8/8/4P3/8/PPPP1PPP/R3K2R b KQkq - 0 1" }],
      },
    };
  });
  await renderChart();
  expect(referenceLines().filter((line) => line.label !== null)).toEqual([
    { x: "1. e4!", y: null, label: "Board.Analysis.Endgame", labelPosition: "insideBottomLeft" },
  ]);
});

test("moves added after the end of the game are not on the chart", async () => {
  store.getState().setGameEnd([0]);
  await renderChart();
  const points = [...host.querySelectorAll('[data-layer="area"] [data-point]')];
  expect(points.map((point) => point.getAttribute("data-point"))).toEqual(["1. e4!"]);
});

test("the chart has no chart-type switch: Evaluation is the only view", async () => {
  await renderChart();
  expect(host.querySelectorAll("[data-chart-type]")).toHaveLength(1);
  expect(host.querySelector('input[type="radio"]')).toBeNull();
  expect(host.textContent).not.toContain("WinChance");
});

test("a live engine score is plotted ahead of the saved score", async () => {
  store.getState().goToMove([0]);
  store.getState().setEngineScore({ value: { type: "mate", value: -2 }, wdl: null });
  await renderChart();
  expect(host.querySelector('[data-point="1. e4!"]')?.getAttribute("data-y-value")).toBe("-1");
});

test("a running engine moves the chart at most once a second, a new tree at once", async () => {
  vi.useFakeTimers();
  try {
    store.getState().goToMove([0]);
    await renderChart();
    const plotted = () =>
      host.querySelector('[data-point="1. e4!"]')?.getAttribute("data-y-value") ?? null;
    const mate = (value: number) =>
      act(async () =>
        store.getState().setEngineScore({ value: { type: "mate", value }, wdl: null }),
      );
    const pass = (ms: number) => act(async () => vi.advanceTimersByTime(ms));
    const saved = plotted();
    await mate(-2);
    await pass(1_050);
    expect(plotted()).toBe("-1");
    await mate(2);
    await pass(800);
    expect(plotted()).toBe("-1");
    await pass(300);
    expect(plotted()).toBe("1");

    // A new tree without live scores: the old tree's are not shown for it.
    await mate(-2);
    await act(async () =>
      store.setState((state) => ({ root: { ...state.root }, engineScores: undefined })),
    );
    expect(plotted()).toBe(saved);
    await pass(2_000);
    expect(plotted()).toBe(saved);
  } finally {
    vi.useRealTimers();
  }
});

test("dtz tablebase scores plot as decisive wins and losses", async () => {
  store.getState().makeMove({ payload: "d4" });
  store.setState((state) => {
    const first = state.root.children[0];
    const second = first.children[0];
    const third = second.children[0];
    return {
      root: {
        ...state.root,
        children: [
          {
            ...first,
            score: { value: { type: "dtz", value: 12 }, wdl: null },
            children: [
              {
                ...second,
                score: { value: { type: "dtz", value: -5 }, wdl: null },
                children: [
                  {
                    ...third,
                    score: { value: { type: "dtz", value: 0 }, wdl: null },
                  },
                ],
              },
            ],
          },
        ],
      },
    };
  });
  await renderChart();
  expect(host.querySelector('[data-point="1. e4!"]')?.getAttribute("data-y-value")).toBe("1");
  expect(host.querySelector('[data-point="1... e5"]')?.getAttribute("data-y-value")).toBe("-1");
  expect(host.querySelector('[data-point="2. d4"]')?.getAttribute("data-y-value")).toBe("0");
});

function tooltipLines() {
  return [...host.querySelectorAll("[data-tooltip] p")].map((line) => line.textContent);
}

test("highlightedMovePath highlights an unannotated move and onHoverMove deduplicates and clears", async () => {
  const onHoverMove = vi.fn();
  // [0, 0] is "1... e5", which has no NAG annotations.
  await renderChart({ highlightedMovePath: [0, 0], onHoverMove });

  expect(referenceLines().some((line) => line.x === "1... e5")).toBe(true);
  expect(
    host.querySelectorAll('[data-point="1... e5"] circle[data-highlighted="true"]'),
  ).toHaveLength(2);

  // Hover on a non-first point ("1... e5"), repeat same point (deduped), then non-matching label -> null.
  const e5Point = host.querySelector<HTMLElement>('[data-series="yValue"] [data-point="1... e5"]')!;
  e5Point.setAttribute("data-hover-label", "1... e5");
  await act(async () => {
    e5Point.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  });
  expect(onHoverMove).toHaveBeenCalledTimes(1);
  expect(onHoverMove).toHaveBeenCalledWith([0, 0]);

  await act(async () => {
    e5Point.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  });
  expect(onHoverMove).toHaveBeenCalledTimes(1);

  e5Point.setAttribute("data-hover-label", "nonexistent move");
  await act(async () => {
    e5Point.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  });
  expect(onHoverMove).toHaveBeenCalledTimes(2);
  expect(onHoverMove).toHaveBeenLastCalledWith(null);

  // Moving back to a point then leaving the chart also clears hovered move.
  e5Point.setAttribute("data-hover-label", "1. e4!");
  await act(async () => {
    e5Point.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  });
  expect(onHoverMove).toHaveBeenCalledTimes(3);
  expect(onHoverMove).toHaveBeenLastCalledWith([0]);

  const chart = host.querySelector("[data-chart-type]")!;
  await act(async () => {
    chart.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    chart.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
  });
  expect(onHoverMove).toHaveBeenCalledTimes(4);
  expect(onHoverMove).toHaveBeenLastCalledWith(null);
});

const cpScore = (value: number): Score => ({ value: { type: "cp", value }, wdl: null });

/** Replaces the scores of the root and the first two moves (1. e4, 1... e5). */
function setScores(
  rootScore: Score | null,
  e4: { score: Score | null },
  e5: { score: Score | null },
) {
  store.setState((state) => {
    const first = state.root.children[0];
    const second = first.children[0];
    return {
      root: {
        ...state.root,
        score: rootScore,
        children: [{ ...first, ...e4, children: [{ ...second, ...e5 }] }],
      },
    };
  });
}

async function useGermanCatalogue() {
  const translator = await catalogueI18n("de-DE");
  i18nMock.language = "de-DE";
  i18nMock.t = (key, options) => translator.t(key, options);
  const percent = (value: number) =>
    new Intl.NumberFormat("de-DE", { style: "percent", maximumFractionDigits: 1 }).format(value);
  return { t: (key: string) => translator.t(key), percent };
}

test("the tooltip shows the evaluation and the engine's win, draw and loss chances when the move carries them", async () => {
  const { t, percent } = await useGermanCatalogue();
  const score: Score = { value: { type: "cp", value: 30 }, wdl: [453, 300, 247] };
  setScores(score, { score }, { score: cpScore(40) });
  await renderChart();
  expect(tooltipLines()).toEqual([
    "1. e4!",
    `${t("Board.Analysis.Advantage")}: ${formatScore(score.value)}`,
    `Weiß: ${percent(0.453)}`,
    `Remis: ${percent(0.3)}`,
    `Schwarz: ${percent(0.247)}`,
  ]);
});

test("without engine numbers the tooltip derives White's and Black's chances from the evaluation", async () => {
  const { t, percent } = await useGermanCatalogue();
  const wdlScore: Score = { value: { type: "cp", value: 30 }, wdl: [500, 300, 200] };
  setScores(wdlScore, { score: wdlScore }, { score: cpScore(-500) });
  store.getState().goToMove([0]);
  store.getState().setEngineScore(cpScore(100));
  await renderChart();
  // A live engine score without numbers shadows the saved score that has them.
  const white = getWinChance(100);
  expect(tooltipLines()).toEqual([
    "1. e4!",
    `${t("Board.Analysis.Advantage")}: ${formatScore(cpScore(100).value)}`,
    `Weiß: ${percent(white / 100)}`,
    `Schwarz: ${percent((100 - white) / 100)}`,
  ]);
  chartMock.tooltipIndex = 1;
  // A new prop makes the chart render again with the moved tooltip.
  await renderChart({ highlightedMovePath: [0, 0] });
  const whiteAfterE5 = getWinChance(-500);
  expect(tooltipLines().slice(2)).toEqual([
    `Weiß: ${percent(whiteAfterE5 / 100)}`,
    `Schwarz: ${percent((100 - whiteAfterE5) / 100)}`,
  ]);
});

test("a mate score is a decided game and an unanalysed move shows no chances", async () => {
  setScores(null, { score: { value: { type: "mate", value: 3 }, wdl: null } }, { score: null });
  await renderChart();
  expect(tooltipLines()).toEqual([
    "1. e4!",
    `Board.Analysis.Advantage: ${formatScore({ type: "mate", value: 3 })}`,
    "Board.Analysis.WDL.White",
    "Board.Analysis.WDL.Black",
  ]);
  chartMock.tooltipIndex = 1;
  await renderChart({ highlightedMovePath: [0, 0] });
  expect(tooltipLines()).toEqual(["1... e5", "Board.Analysis.NotAnalysed"]);
});

test("an unscored checkmate says so and shows no chances", async () => {
  store.getState().makeMove({ payload: "f3" });
  // Replace the last move with a real checkmate (fool's mate, White to move) and no score.
  store.setState((state) => {
    const first = state.root.children[0];
    const second = first.children[0];
    const third = second.children[0];
    return {
      root: {
        ...state.root,
        children: [
          {
            ...first,
            children: [
              {
                ...second,
                children: [
                  {
                    ...third,
                    score: null,
                    fen: "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3",
                  },
                ],
              },
            ],
          },
        ],
      },
    };
  });
  chartMock.tooltipIndex = 2;
  await renderChart();
  // The label follows the substituted FEN's side to move, hence "2...".
  expect(tooltipLines()).toEqual(["2... f3", "Common.Checkmate"]);
});

test("momentMarks drives dots and tooltip marks even with empty nags, colours □ as !, and omits dots for marked moves outside the map", async () => {
  // 1. e4 carries NAG [1] (!) in the tree; 1... e5 carries empty nags []; 2. d4 carries empty nags [].
  store.getState().makeMove({ payload: "d4" });
  const score = cpScore(30);
  store.setState((state) => {
    const first = state.root.children[0];
    const second = first.children[0];
    const third = second.children[0];
    return {
      root: {
        ...state.root,
        score,
        children: [
          {
            ...first,
            score,
            nags: [1], // Marked in notation, but NOT in momentMarks -> no dot!
            children: [
              {
                ...second,
                score,
                nags: [], // Empty nags, in momentMarks as "??" -> red dot!
                children: [
                  {
                    ...third,
                    score,
                    nags: [], // Empty nags, in momentMarks as "□" -> teal dot (same as !)!
                  },
                ],
              },
            ],
          },
        ],
      },
    };
  });

  const momentMarks = new Map<number, MomentAnnotation>([
    [2, "??"],
    [3, "□"],
  ]);

  chartMock.tooltipIndex = 0;
  await renderChart({ momentMarks });

  // Move 1 (1. e4) is outside momentMarks: no dot and no mark in tooltip title despite nags: [1].
  expect(host.querySelectorAll('[data-point="1. e4"] circle')).toHaveLength(0);
  expect(tooltipLines()[0]).toBe("1. e4");

  // Move 2 (1... e5) is in momentMarks as "??": red dot (2 layers) and red tooltip title.
  const e5Circles = [...host.querySelectorAll('[data-point="1... e5??"] circle')];
  expect(e5Circles).toHaveLength(2);
  expect(e5Circles[0].getAttribute("fill")).toBe("var(--mantine-color-red-7)");
  chartMock.tooltipIndex = 1;
  await renderChart({ momentMarks: new Map(momentMarks) });
  expect(tooltipLines()[0]).toBe("1... e5??");

  // Move 3 (2. d4) is in momentMarks as "□": teal dot (!'s colour) and tooltip title "2. d4□".
  const d4Circles = [...host.querySelectorAll('[data-point="2. d4□"] circle')];
  expect(d4Circles).toHaveLength(2);
  expect(d4Circles[0].getAttribute("fill")).toBe("var(--mantine-color-teal-7)");
  chartMock.tooltipIndex = 2;
  await renderChart({ momentMarks: new Map(momentMarks) });
  expect(tooltipLines()[0]).toBe("2. d4□");
});
