import { MantineProvider } from "@mantine/core";
import { Provider, createStore as createAtomStore } from "jotai";
import { act, cloneElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Score } from "@/bindings";
import { reportTypeAtom } from "@/state/atoms";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { catalogueI18n } from "@/tests/catalogues";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { getWinChance } from "@/utils/score";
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
// hovered, including recharts' default of dropping null entries unless `filterNull` is false.
// A point whose series value is null gets no coordinate, as recharts gives a gap.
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
      <div data-tooltip data-filter-null={String(tooltipProps.filterNull)}>
        {tooltipProps.content({
          active: true,
          payload: series
            .map((entry: any) => ({
              payload: data[chartMock.tooltipIndex],
              value: data[chartMock.tooltipIndex]?.[entry.name],
            }))
            .filter(
              (entry: any) =>
                tooltipProps.filterNull === false ||
                (entry.value !== null && entry.value !== "none"),
            ),
        })}
      </div>
      {referenceLines.map((line: any, index: number) => (
        <div
          key={index}
          data-reference-line
          data-x={line.x}
          data-y={line.y}
          data-label={line.label}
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
                  const isGap = value === null || value === "none";
                  return (
                    <svg
                      key={point.name}
                      data-point={point.name}
                      data-y-value={point.yValue}
                      data-value={value === null ? "null" : String(value)}
                    >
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
let atoms: ReturnType<typeof createAtomStore>;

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
  atoms = createAtomStore();
  atoms.set(reportTypeAtom, "CP");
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
}) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={atoms}>
          <TreeStateContext.Provider value={store}>
            <EvalChart isAnalysing={false} {...props} />
          </TreeStateContext.Provider>
        </Provider>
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

const expectedSharedReferenceLines = [
  { x: "1... e5", y: null, label: null, labelPosition: null },
  { x: "1. e4!", y: null, label: "Board.Analysis.Middlegame", labelPosition: "insideTopLeft" },
  { x: "1... e5", y: null, label: "Board.Analysis.Endgame", labelPosition: "insideTopLeft" },
];

const expectedCpReferenceLines = [
  { x: null, y: "0", label: null, labelPosition: null },
  ...expectedSharedReferenceLines,
];

test("CP renders zero line, both phase labels inside the chart and one annotation dot per layer", async () => {
  await renderChart();
  expect(host.querySelector("[data-chart-type]")?.getAttribute("data-chart-type")).toBe("split");
  expect(referenceLines()).toEqual(expectedCpReferenceLines);
  expect(host.querySelectorAll("svg circle")).toHaveLength(2);
  const layers = [...host.querySelectorAll('[data-series="yValue"] [data-layer]')];
  expect(layers.map((layer) => layer.getAttribute("data-layer"))).toEqual(["area", "dots"]);
  for (const layer of layers) {
    expect(layer.querySelectorAll("circle")).toHaveLength(1);
    expect(layer.querySelectorAll('[data-point="1. e4!"] circle')).toHaveLength(1);
  }
});

test("switching to WDL omits the zero line and preserves the current, middlegame and endgame reference lines", async () => {
  await renderChart();
  expect(referenceLines()).toEqual(expectedCpReferenceLines);
  await act(async () => atoms.set(reportTypeAtom, "WDL"));
  expect(host.querySelector("[data-chart-type]")?.getAttribute("data-chart-type")).toBe("percent");
  expect(referenceLines()).toEqual(expectedSharedReferenceLines);
});

test("a live engine score is plotted ahead of the saved score", async () => {
  store.setState((state) => {
    const first = state.root.children[0];
    return {
      root: {
        ...state.root,
        children: [{ ...first, engineScore: { value: { type: "mate", value: -2 }, wdl: null } }],
      },
    };
  });
  await renderChart();
  expect(host.querySelector('[data-point="1. e4!"]')?.getAttribute("data-y-value")).toBe("-1");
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

test("WDL disables animation on every layer and renders annotation dots on White only", async () => {
  await renderChart();
  await act(async () => atoms.set(reportTypeAtom, "WDL"));
  const series = [...host.querySelectorAll("[data-series]")];
  expect(series.map((area) => area.getAttribute("data-series"))).toEqual([
    "White",
    "Draw",
    "Black",
  ]);
  for (const area of series) {
    const layers = [...area.querySelectorAll("[data-layer]")];
    expect(layers.map((layer) => layer.getAttribute("data-layer"))).toEqual(["area", "dots"]);
    for (const layer of layers) {
      expect(layer.getAttribute("data-animation-active")).toBe("false");
      const dotCount = area.getAttribute("data-series") === "White" ? 1 : 0;
      expect(layer.querySelectorAll("circle")).toHaveLength(dotCount);
      expect(layer.querySelectorAll('[data-point="1. e4!"] circle')).toHaveLength(dotCount);
    }
  }
  expect(host.querySelectorAll("svg circle")).toHaveLength(2);
  expect(
    host.querySelectorAll('[data-series="Draw"] circle, [data-series="Black"] circle'),
  ).toHaveLength(0);
});

function tooltipLines() {
  return [...host.querySelectorAll("[data-tooltip] p")].map((line) => line.textContent);
}

test("the WDL tooltip shows one translated, locale-formatted line per outcome", async () => {
  const translator = await catalogueI18n("de-DE");
  i18nMock.language = "de-DE";
  i18nMock.t = (key, options) => translator.t(key, options);
  const score: Score = { value: { type: "cp", value: 30 }, wdl: [453, 300, 247] };
  store.setState((state) => ({
    root: { ...state.root, children: [{ ...state.root.children[0], score }] },
  }));
  await renderChart();
  await act(async () => atoms.set(reportTypeAtom, "WDL"));
  const percent = (value: number) =>
    new Intl.NumberFormat("de-DE", { style: "percent", maximumFractionDigits: 1 }).format(value);
  expect(tooltipLines()).toEqual([
    "1. e4!",
    `Weiß: ${percent(0.453)}`,
    `Remis: ${percent(0.3)}`,
    `Schwarz: ${percent(0.247)}`,
  ]);
});

test("the Evaluation / Win chance control keeps CP/WDL stored values and shows O8 explanations on hover and focus", async () => {
  await renderChart();
  const control = host.querySelector('[aria-label="Board.Analysis.Report.ChartType"]');
  expect(control).not.toBeNull();
  expect(control!.textContent).toContain("Board.Analysis.Report.Evaluation");
  expect(control!.textContent).toContain("Board.Analysis.Report.WinChance");

  const radios = [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
  expect(radios.map((radio) => radio.value)).toEqual(["CP", "WDL"]);

  await act(async () => radios[1].click());
  expect(atoms.get(reportTypeAtom)).toBe("WDL");
  await act(async () => radios[0].click());
  expect(atoms.get(reportTypeAtom)).toBe("CP");

  const tooltips = () =>
    [...document.querySelectorAll('[role="tooltip"]')].map((node) => node.textContent);

  // Hover on Evaluation label, then verify mouseleave closes it.
  const cpLabel = host.querySelector<HTMLElement>('[data-chart-toggle="CP"]')!;
  await act(async () => {
    cpLabel.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    cpLabel.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  await vi.waitFor(() => expect(tooltips()).toContain("Board.Analysis.Report.EvaluationDesc"));
  await act(async () => {
    cpLabel.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    cpLabel.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
  });
  await vi.waitFor(() => expect(tooltips()).not.toContain("Board.Analysis.Report.EvaluationDesc"));

  // Focus on Win chance radio, dismiss with Escape on the radio (bubbles to SegmentedControl onKeyDownCapture),
  // then blur + re-focus to verify it re-opens.
  await act(async () => radios[1].focus());
  await vi.waitFor(() => expect(tooltips()).toContain("Board.Analysis.Report.WinChanceDesc"));
  await act(async () => {
    radios[1].dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() => expect(tooltips()).not.toContain("Board.Analysis.Report.WinChanceDesc"));
  await act(async () => radios[1].blur());
  await act(async () => radios[1].focus());
  await vi.waitFor(() => expect(tooltips()).toContain("Board.Analysis.Report.WinChanceDesc"));

  // Focusing the Evaluation (CP) radio while Win chance is focus-open switches to EvaluationDesc and closes WinChanceDesc.
  await act(async () => radios[0].focus());
  await vi.waitFor(() => {
    expect(tooltips()).toContain("Board.Analysis.Report.EvaluationDesc");
    expect(tooltips()).not.toContain("Board.Analysis.Report.WinChanceDesc");
  });
  await act(async () => radios[0].blur());
  await vi.waitFor(() => expect(tooltips()).not.toContain("Board.Analysis.Report.EvaluationDesc"));

  // Hover-open Evaluation, Escape on window closes it, then mouseleave + new mouseenter re-opens it.
  await act(async () => {
    cpLabel.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    cpLabel.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  await vi.waitFor(() => expect(tooltips()).toContain("Board.Analysis.Report.EvaluationDesc"));
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  await vi.waitFor(() => expect(tooltips()).not.toContain("Board.Analysis.Report.EvaluationDesc"));
  await act(async () => {
    cpLabel.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    cpLabel.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
  });
  await act(async () => {
    cpLabel.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    cpLabel.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  await vi.waitFor(() => expect(tooltips()).toContain("Board.Analysis.Report.EvaluationDesc"));
  await act(async () => {
    cpLabel.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    cpLabel.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
  });
});

test("highlightedMovePath highlights an unannotated move in CP and WDL modes and onHoverMove deduplicates and clears", async () => {
  const onHoverMove = vi.fn();
  // [0, 0] is "1... e5", which has no NAG annotations.
  await renderChart({ highlightedMovePath: [0, 0], onHoverMove });

  expect(referenceLines().some((line) => line.x === "1... e5")).toBe(true);
  expect(
    host.querySelectorAll('[data-point="1... e5"] circle[data-highlighted="true"]'),
  ).toHaveLength(2);

  // Same highlight works in WDL mode.
  await act(async () => atoms.set(reportTypeAtom, "WDL"));
  expect(referenceLines().some((line) => line.x === "1... e5")).toBe(true);
  expect(
    host.querySelectorAll(
      '[data-series="White"] [data-point="1... e5"] circle[data-highlighted="true"]',
    ),
  ).toHaveLength(2);

  // Hover on a non-first point ("1... e5"), repeat same point (deduped), then non-matching label -> null.
  const e5Point = host.querySelector<HTMLElement>('[data-series="White"] [data-point="1... e5"]')!;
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
  e4: Partial<{ score: Score | null; engineScore: Score }>,
  e5: Partial<{ score: Score | null; engineScore: Score }>,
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

function seriesNames() {
  return [...host.querySelectorAll("[data-series]")].map((area) =>
    area.getAttribute("data-series"),
  );
}

function seriesValues(name: string) {
  return [...host.querySelectorAll(`[data-series="${name}"] [data-layer="area"] [data-point]`)].map(
    (point) => point.getAttribute("data-value"),
  );
}

test("a game without engine WDL shows derived winning chances without a draw band or warning", async () => {
  setScores(cpScore(15), { score: cpScore(100) }, { score: cpScore(-500) });
  await renderChart();
  await act(async () => atoms.set(reportTypeAtom, "WDL"));
  expect(host.querySelector("[data-chart-type]")?.getAttribute("data-chart-type")).toBe("percent");
  expect(seriesNames()).toEqual(["White", "Black"]);
  const white = seriesValues("White").map(Number);
  const black = seriesValues("Black").map(Number);
  expect(white[0]).toBeCloseTo(59.1, 1);
  expect(white[1]).toBeCloseTo(13.69, 1);
  expect(black[0]).toBeCloseTo(100 - white[0], 10);
  expect(black[1]).toBeCloseTo(100 - white[1], 10);
  expect(host.textContent).not.toContain("EnableWDL");
  expect(host.querySelector("[data-tooltip]")?.getAttribute("data-filter-null")).toBe("false");
});

test("full engine WDL keeps three bands even when an unscored move has no numbers", async () => {
  const wdlScore: Score = { value: { type: "cp", value: 30 }, wdl: [500, 300, 200] };
  setScores(wdlScore, { score: wdlScore }, { score: null });
  await renderChart();
  await act(async () => atoms.set(reportTypeAtom, "WDL"));
  expect(seriesNames()).toEqual(["White", "Draw", "Black"]);
  expect(seriesValues("Draw")).toEqual(["300", "0"]);
});

test("partial engine WDL and a live score without WDL both switch the whole chart to derived", async () => {
  const wdlScore: Score = { value: { type: "cp", value: 30 }, wdl: [500, 300, 200] };
  setScores(wdlScore, { score: wdlScore }, { score: cpScore(40) });
  await renderChart();
  await act(async () => atoms.set(reportTypeAtom, "WDL"));
  expect(seriesNames()).toEqual(["White", "Black"]);
  // The move that carries WDL is converted from its evaluation too, not from its WDL numbers.
  expect(Number(seriesValues("White")[0])).toBeCloseTo(getWinChance(30), 10);

  // A live engine score without WDL shadows a saved score that has it.
  setScores(wdlScore, { score: wdlScore, engineScore: cpScore(0) }, { score: wdlScore });
  await renderChart();
  expect(seriesNames()).toEqual(["White", "Black"]);
  expect(seriesValues("White")[0]).toBe("50");
  expect(Number(seriesValues("White")[1])).toBeCloseTo(getWinChance(30), 10);
});

test("an unanalysed game is derived: open positions are gaps, a checkmate is decided", async () => {
  store.getState().makeMove({ payload: "f3" });
  setScores(null, { score: null, engineScore: undefined }, { score: null, engineScore: undefined });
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
  await renderChart();
  await act(async () => atoms.set(reportTypeAtom, "WDL"));
  expect(seriesNames()).toEqual(["White", "Black"]);
  expect(seriesValues("White")).toEqual(["null", "null", "0"]);
  expect(seriesValues("Black")).toEqual(["null", "null", "100"]);
  // The annotated gap move draws no dot.
  expect(host.querySelectorAll('[data-point="1. e4!"] circle')).toHaveLength(0);

  // A gap's tooltip still renders and says the move is not analysed.
  expect(tooltipLines()).toEqual(["1. e4!", "Board.Analysis.NotAnalysed"]);
  chartMock.tooltipIndex = 2;
  // A new prop makes the chart render again with the moved tooltip.
  await renderChart({ highlightedMovePath: [0, 0] });
  // The label follows the substituted FEN's side to move, hence "2...".
  expect(tooltipLines()).toEqual([
    "2... f3",
    "Board.Analysis.WDL.White",
    "Board.Analysis.WDL.Black",
  ]);
});

test("the derived tooltip shows White's and Black's locale-formatted winning chances", async () => {
  const translator = await catalogueI18n("de-DE");
  i18nMock.language = "de-DE";
  i18nMock.t = (key, options) => translator.t(key, options);
  setScores(cpScore(15), { score: cpScore(100) }, { score: cpScore(-500) });
  await renderChart();
  await act(async () => atoms.set(reportTypeAtom, "WDL"));
  const percent = (value: number) =>
    new Intl.NumberFormat("de-DE", { style: "percent", maximumFractionDigits: 1 }).format(value);
  const white = getWinChance(100);
  expect(tooltipLines()).toEqual([
    "1. e4!",
    `Weiß: ${percent(white / 100)}`,
    `Schwarz: ${percent((100 - white) / 100)}`,
  ]);
});
