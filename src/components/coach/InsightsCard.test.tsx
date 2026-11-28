import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import {
  type CoachInsightsResult,
  DEFAULT_INSIGHTS_FILTERS,
  type InsightsWindowMetrics,
} from "@/utils/coach/insights";
import { InsightsCard } from "./InsightsCard";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

function makeMetrics(overrides: Partial<InsightsWindowMetrics> = {}): InsightsWindowMetrics {
  return {
    gameCount: 30,
    accuracy: 83.2,
    accuracyTrend: { points: [84, 78, 88, 81], averaged: true },
    phaseAccuracy: { opening: 92.9, middlegame: 82.1, endgame: 87.6 },
    mistakesPerGameByKind: {
      allowsMate: 0.13,
      missesMate: 0.2,
      losesMaterial: 0.67,
      missesMaterial: 0.4,
      missesWin: 0.2,
      decisive: 0.33,
      other: 3.33,
    },
    mistakesPerGameByPhase: { opening: 0.83, middlegame: 3.53, endgame: 1.33 },
    clockedGameCount: 8,
    clockedGamesShare: 8 / 30,
    timeTroubleGamesShare: 0.5,
    timeTroubleMistakesShare: 0.125,
    repertoireLeftFirstCount: 6,
    topRepertoireDepartures: [
      {
        fileName: "Caro-Kann.pgn",
        moveNumber: 4,
        played: "Bg6",
        expected: ["Bd7", "Nh6"],
        count: 6,
      },
    ],
    ...overrides,
  };
}

function makeInsights(
  current: InsightsWindowMetrics,
  previous: InsightsWindowMetrics | null = null,
  cut = false,
): CoachInsightsResult {
  return {
    filters: DEFAULT_INSIGHTS_FILTERS,
    hasEnoughGames: true,
    currentGameCount: current.gameCount,
    previousGameCount: previous?.gameCount ?? 0,
    cut,
    showComparison: previous !== null && !cut,
    current,
    previous,
  };
}

let host: HTMLDivElement;
let root: Root;

async function renderCard(insights: CoachInsightsResult) {
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <InsightsCard
          filters={DEFAULT_INSIGHTS_FILTERS}
          onChangeFilters={() => {}}
          insights={insights}
          loading={false}
          error={null}
          onRetry={() => {}}
        />
      </MantineProvider>,
    );
  });
}

function byTestId(testId: string): HTMLElement {
  const element = host.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!element) throw new Error(`missing ${testId}`);
  return element;
}

/** Direction, judgement and spoken text of the change mark inside `scope`, or nulls without one. */
function readChange(scope: Element) {
  const change = scope.querySelector<HTMLElement>("[data-valence]");
  return {
    valence: change?.dataset.valence ?? null,
    direction: change?.dataset.direction ?? null,
    // The hover text and the text read to assistive technology are the same string.
    spoken: change?.getAttribute("title") ?? null,
    spokenToAssistiveTechnology: change?.lastElementChild?.textContent ?? null,
  };
}

/** Row label, bar width, emphasis and change of every row of one section of a bar table. */
function readRows(element: HTMLElement, cellIndex = 0, section: "tbody" | "tfoot" = "tbody") {
  return [...element.querySelectorAll(`${section} tr`)].map((row) => {
    const cell = row.querySelectorAll("td")[cellIndex];
    const fill = cell.querySelector<HTMLElement>("[data-tone]");
    return {
      label: row.querySelector("th")?.textContent,
      strong: row.querySelector("th")?.hasAttribute("data-strong") ?? false,
      width: fill ? fill.style.width : null,
      soft: fill?.hasAttribute("data-soft") ?? false,
      ...readChange(cell),
    };
  });
}

const UP = (amount: string) => `Coach.Insights.ChangeUp:{"amount":"${amount}"}`;
const DOWN = (amount: string) => `Coach.Insights.ChangeDown:{"amount":"${amount}"}`;
const BETTER = "Coach.Insights.ChangeBetter";
const WORSE = "Coach.Insights.ChangeWorse";

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("InsightsCard", () => {
  test("draws each phase's accuracy on a 0–100 scale with the overall accuracy marked, and singles out the lowest phase", async () => {
    await renderCard(makeInsights(makeMetrics()));

    const rows = readRows(byTestId("coach-insights-phases"), 0);
    expect(rows.map((row) => row.label)).toEqual([
      "Coach.Insights.PhaseOpening",
      "Coach.Insights.PhaseMiddlegame",
      "Coach.Insights.PhaseEndgame",
    ]);
    expect(rows.map((row) => Number.parseFloat(row.width ?? ""))).toEqual([92.9, 82.1, 87.6]);
    // The middlegame is the lowest: its bar keeps the full colour, the other two step back.
    expect(rows.map((row) => row.soft)).toEqual([true, false, true]);
    expect(rows.map((row) => row.strong)).toEqual([false, true, false]);

    const references = [
      ...byTestId("coach-insights-phases").querySelectorAll<HTMLElement>("[data-reference]"),
    ];
    expect(references.map((mark) => Number.parseFloat(mark.style.left))).toEqual([
      83.2, 83.2, 83.2,
    ]);
    // Every number stays readable as text beside its bar.
    expect(host.textContent).toContain("92.9%");
    expect(host.textContent).toContain("82.1%");
    expect(host.textContent).toContain("87.6%");
    expect(host.textContent).toContain("83.2%");
  });

  test("draws each phase's mistakes on one shared scale and singles out the phase with the most", async () => {
    await renderCard(makeInsights(makeMetrics()));

    const rows = readRows(byTestId("coach-insights-phases"), 1);
    const widths = rows.map((row) => Number.parseFloat(row.width ?? ""));
    expect(widths[0]).toBeCloseTo((0.83 / 3.53) * 100, 5);
    expect(widths[1]).toBe(100);
    expect(widths[2]).toBeCloseTo((1.33 / 3.53) * 100, 5);
    expect(rows.map((row) => row.soft)).toEqual([true, false, true]);
    expect(host.textContent).toContain("3.53");
  });

  test("singles out no phase when two phases print the same number", async () => {
    await renderCard(
      makeInsights(
        makeMetrics({
          // 82.14 and 82.06 both print as 82.1%.
          phaseAccuracy: { opening: 82.14, middlegame: 82.06, endgame: 87.6 },
          mistakesPerGameByPhase: { opening: 2.004, middlegame: 2.001, endgame: 1 },
        }),
      ),
    );

    const accuracy = readRows(byTestId("coach-insights-phases"), 0);
    const mistakes = readRows(byTestId("coach-insights-phases"), 1);
    expect(accuracy.map((row) => row.soft)).toEqual([false, false, false]);
    expect(mistakes.map((row) => row.soft)).toEqual([false, false, false]);
    expect(accuracy.map((row) => row.strong)).toEqual([false, false, false]);
  });

  test("ranks the six named mistake kinds by frequency and keeps other mistakes apart without a bar", async () => {
    await renderCard(makeInsights(makeMetrics()));

    const kinds = byTestId("coach-insights-kinds");
    const rows = readRows(kinds);
    // Equal rates (misses mate and misses a win, both 0.20) keep their fixed order.
    expect(rows.map((row) => row.label)).toEqual([
      "Board.Analysis.Report.MistakeKind.LosesMaterial",
      "Board.Analysis.Report.MistakeKind.MissesMaterial",
      "Board.Analysis.Report.MistakeKind.Decisive",
      "Board.Analysis.Report.MistakeKind.MissesMate",
      "Board.Analysis.Report.MistakeKind.MissesWin",
      "Board.Analysis.Report.MistakeKind.AllowsMate",
    ]);
    // The scale ends at the most frequent named kind, not at the far larger "other" figure.
    expect(Number.parseFloat(rows[0].width ?? "")).toBe(100);
    expect(Number.parseFloat(rows[5].width ?? "")).toBeCloseTo((0.13 / 0.67) * 100, 5);

    const other = kinds.querySelector("tfoot tr");
    expect(other?.querySelector("th")?.textContent).toBe("Coach.Insights.MistakeKind.Other");
    expect(other?.textContent).toContain("3.33");
    expect(other?.querySelector("[data-tone]")).toBeNull();
  });

  test("a change says better or worse by what the measure means, and a change that prints as zero says neither", async () => {
    const current = makeMetrics();
    const previous = makeMetrics({
      gameCount: 12,
      accuracy: 81.1,
      phaseAccuracy: { opening: 94, middlegame: 82.1, endgame: 80 },
      mistakesPerGameByPhase: { opening: 0.5, middlegame: 4, endgame: 1.333 },
      mistakesPerGameByKind: {
        ...current.mistakesPerGameByKind,
        losesMaterial: 0.5,
        missesMaterial: 0.6,
        other: 3,
      },
      clockedGamesShare: 0.2,
      timeTroubleGamesShare: 0.6,
      timeTroubleMistakesShare: 0.1,
    });
    await renderCard(makeInsights(current, previous));

    expect(host.textContent).toContain('Coach.Insights.ComparedToPrevious:{"count":12}');
    // Overall accuracy 81.1 -> 83.2: up, and up is better.
    expect(host.textContent).toContain(`${UP("2.1%")}, ${BETTER}`);

    const spokenOf = (rows: ReturnType<typeof readRows>) =>
      rows.map((row) => [row.direction, row.valence, row.spoken]);

    expect(spokenOf(readRows(byTestId("coach-insights-phases"), 0))).toEqual([
      ["down", "worse", `${DOWN("1.1%")}, ${WORSE}`], // opening 94.0 -> 92.9
      ["none", "neutral", "Coach.Insights.ChangeNone"], // middlegame unchanged
      ["up", "better", `${UP("7.6%")}, ${BETTER}`], // endgame 80.0 -> 87.6
    ]);

    expect(spokenOf(readRows(byTestId("coach-insights-phases"), 1))).toEqual([
      ["up", "worse", `${UP("0.33")}, ${WORSE}`], // opening 0.50 -> 0.83: more mistakes
      ["down", "better", `${DOWN("0.47")}, ${BETTER}`], // middlegame 4.00 -> 3.53: fewer
      ["none", "neutral", "Coach.Insights.ChangeNone"], // endgame 1.333 -> 1.33 prints as 0.00
    ]);

    // Mistake kinds, in their ranked order: more of a kind is worse, fewer is better.
    const kinds = readRows(byTestId("coach-insights-kinds"));
    expect(spokenOf(kinds.slice(0, 3))).toEqual([
      ["up", "worse", `${UP("0.17")}, ${WORSE}`], // loses material 0.50 -> 0.67
      ["down", "better", `${DOWN("0.20")}, ${BETTER}`], // misses material 0.60 -> 0.40
      ["none", "neutral", "Coach.Insights.ChangeNone"], // decisive mistake unchanged
    ]);
    expect(spokenOf(readRows(byTestId("coach-insights-kinds"), 0, "tfoot"))).toEqual([
      ["up", "worse", `${UP("0.33")}, ${WORSE}`], // other mistakes 3.00 -> 3.33
    ]);

    const time = [...byTestId("coach-insights-time").querySelectorAll("li")].map(readChange);
    expect(time.map((mark) => [mark.direction, mark.valence, mark.spoken])).toEqual([
      ["down", "better", `${DOWN("10.0%")}, ${BETTER}`], // games reaching time trouble 60% -> 50%
      ["up", "worse", `${UP("2.5%")}, ${WORSE}`], // mistakes in time trouble 10.0% -> 12.5%
    ]);

    // Assistive technology hears the same words the hover text shows.
    for (const row of kinds) expect(row.spokenToAssistiveTechnology).toBe(row.spoken);

    // How many games carry clock times is a fact, not a quality: its change takes no judgement.
    const basis = host.textContent ?? "";
    expect(basis).toContain('Coach.Insights.ClockedGamesBasis:{"count":8,"share":"26.7%"}');
    expect(basis).toContain(UP("6.7%"));
    expect(basis).not.toContain(`${UP("6.7%")}, Coach.Insights.Change`);
  });

  test("says when the window reached the query limit and then compares nothing", async () => {
    await renderCard(makeInsights(makeMetrics(), makeMetrics({ gameCount: 12 }), true));

    expect(host.textContent).toContain("Coach.Insights.WindowCutNotice");
    expect(host.textContent).not.toContain("Coach.Insights.ComparedToPrevious");
    expect(host.querySelector("[data-valence]")).toBeNull();

    await renderCard(makeInsights(makeMetrics()));
    expect(host.textContent).not.toContain("Coach.Insights.WindowCutNotice");
  });

  test("shows no change marks and no legend without a comparison", async () => {
    await renderCard(makeInsights(makeMetrics()));

    expect(host.querySelector("[data-valence]")).toBeNull();
    expect(host.textContent).not.toContain("Coach.Insights.ComparedToPrevious");
    expect(host.textContent).not.toContain("Coach.Insights.ChangeBetter");
  });

  test("time management names its basis and draws both shares as meters of a full scale", async () => {
    await renderCard(makeInsights(makeMetrics()));

    const fills = [...byTestId("coach-insights-time").querySelectorAll<HTMLElement>("[data-tone]")];
    expect(fills.map((fill) => Number.parseFloat(fill.style.width))).toEqual([50, 12.5]);
    expect(host.textContent).toContain("50.0%");
    expect(host.textContent).toContain("12.5%");
    expect(host.querySelector('[data-testid="coach-insights-no-clock"]')).toBeNull();
  });

  test("a time-trouble share without a value prints a dash and leaves its meter empty", async () => {
    // Clocked games exist, but no mistake was made in them: the second share has no value.
    await renderCard(makeInsights(makeMetrics({ timeTroubleMistakesShare: null })));

    const items = [...byTestId("coach-insights-time").querySelectorAll("li")];
    expect(items.map((item) => item.querySelector("[data-tone]") !== null)).toEqual([true, false]);
    expect(items[1].textContent).toContain("—");
  });

  test("says that no game has clock times instead of drawing empty meters", async () => {
    await renderCard(
      makeInsights(
        makeMetrics({
          clockedGameCount: 0,
          clockedGamesShare: 0,
          timeTroubleGamesShare: null,
          timeTroubleMistakesShare: null,
        }),
      ),
    );

    expect(host.querySelector('[data-testid="coach-insights-no-clock"]')?.textContent).toContain(
      "Coach.Insights.NoClockData",
    );
    expect(host.querySelector('[data-testid="coach-insights-time"]')).toBeNull();
  });

  test("keeps the change in games with clock times when the current window has none", async () => {
    const noClock = makeMetrics({
      clockedGameCount: 0,
      clockedGamesShare: 0,
      timeTroubleGamesShare: null,
      timeTroubleMistakesShare: null,
    });
    await renderCard(
      makeInsights(noClock, makeMetrics({ gameCount: 12, clockedGamesShare: 0.25 })),
    );

    const change = readChange(byTestId("coach-insights-no-clock"));
    expect([change.direction, change.valence, change.spoken]).toEqual([
      "down",
      "neutral",
      DOWN("25.0%"),
    ]);
  });

  test("the accuracy trend draws higher accuracy higher, ends in a dot on the newest point, and carries its values as text", async () => {
    // Points 84, 78, 88, 81: the lowest sits at the bottom inset (y 90), the highest at the top (y 10).
    await renderCard(makeInsights(makeMetrics()));

    const trend = host.querySelector('[data-testid="coach-insights-trend"]');
    expect(trend?.querySelector("path")?.getAttribute("d")).toBe(
      "M0.00 42.00 L33.33 90.00 L66.67 10.00 L100.00 66.00",
    );
    expect(trend?.querySelector<HTMLElement>('[role="img"] > span')?.style.top).toBe("66%");
    expect(trend?.querySelector('[role="img"]')?.getAttribute("aria-label")).toBe(
      'Coach.Insights.TrendLabel:{"first":"84.0%","last":"81.0%","lowest":"78.0%","highest":"88.0%"}',
    );
    expect(trend?.textContent).toContain("Coach.Insights.TrendPerGroup");
  });

  test("the accuracy trend says when a point is one game, stays flat for equal points, and needs two points", async () => {
    await renderCard(
      makeInsights(makeMetrics({ accuracyTrend: { points: [80, 80, 80], averaged: false } })),
    );
    const flat = host.querySelector('[data-testid="coach-insights-trend"]');
    expect(flat?.textContent).toContain("Coach.Insights.TrendPerGame");
    expect(flat?.querySelector("path")?.getAttribute("d")).toBe(
      "M0.00 50.00 L50.00 50.00 L100.00 50.00",
    );
    expect(flat?.querySelector<HTMLElement>('[role="img"] > span')?.style.top).toBe("50%");

    // A single point is no trend.
    await renderCard(
      makeInsights(makeMetrics({ accuracyTrend: { points: [80], averaged: false } })),
    );
    expect(host.querySelector('[data-testid="coach-insights-trend"]')).toBeNull();
  });

  test("a phase without accuracy prints a dash and draws no bar, and a lone phase is not singled out", async () => {
    await renderCard(
      makeInsights(
        makeMetrics({
          accuracy: null,
          phaseAccuracy: { opening: 90, middlegame: null, endgame: null },
        }),
      ),
    );

    const rows = readRows(byTestId("coach-insights-phases"), 0);
    expect(rows.map((row) => row.width)).toEqual(["90%", null, null]);
    expect(rows.map((row) => row.soft)).toEqual([false, false, false]);
    expect(rows.map((row) => row.strong)).toEqual([false, true, false]); // most mistakes only
    const cells = [...byTestId("coach-insights-phases").querySelectorAll("tbody tr")].map(
      (row) => row.querySelectorAll("td")[0].textContent,
    );
    expect(cells).toEqual(["90.0%", "—", "—"]);
    // Without an overall accuracy there is no reference tick and no key explaining one.
    expect(byTestId("coach-insights-phases").querySelector("[data-reference]")).toBeNull();
    expect(host.querySelector('[data-testid="coach-insights-reference-key"]')).toBeNull();
  });

  test("explains the reference tick whenever it is drawn", async () => {
    await renderCard(makeInsights(makeMetrics()));

    expect(host.querySelector('[data-testid="coach-insights-reference-key"]')?.textContent).toBe(
      "Coach.Insights.AccuracyOverall",
    );
  });

  test("draws no bars and singles out nothing when no mistake was made", async () => {
    const noMistakes = {
      allowsMate: 0,
      missesMate: 0,
      losesMaterial: 0,
      missesMaterial: 0,
      missesWin: 0,
      decisive: 0,
      other: 0,
    };
    await renderCard(
      makeInsights(
        makeMetrics({
          mistakesPerGameByKind: noMistakes,
          mistakesPerGameByPhase: { opening: 0, middlegame: 0, endgame: 0 },
        }),
      ),
    );

    const phases = readRows(byTestId("coach-insights-phases"), 1);
    expect(phases.map((row) => row.width)).toEqual([null, null, null]);
    expect(phases.map((row) => row.soft)).toEqual([false, false, false]);
    const kinds = readRows(byTestId("coach-insights-kinds"));
    expect(kinds.map((row) => row.width)).toEqual([null, null, null, null, null, null]);
    // The fixed order stands when every rate is equal.
    expect(kinds[0].label).toBe("Board.Analysis.Report.MistakeKind.AllowsMate");
    expect(host.textContent).not.toContain("NaN");
  });

  test("lists each repertoire departure with move number, played move, repertoire moves, file and game count", async () => {
    await renderCard(makeInsights(makeMetrics()));

    const text = host.textContent ?? "";
    expect(text).toContain('Coach.Insights.RepertoireLeftFirstCount:{"count":6}');
    expect(text).toContain('Coach.Insights.RepertoireMove:{"moveNumber":4}');
    expect(text).toContain("Bg6");
    expect(text).toContain('Coach.Insights.RepertoireInsteadOf:{"expected":"Bd7, Nh6"}');
    expect(text).toContain("Caro-Kann.pgn");
    expect(text).toContain('Coach.Insights.RepertoireDepartureCount:{"count":6}');
  });
});
