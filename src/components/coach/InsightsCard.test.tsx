import { ctrlClick, wheelClick } from "@/tests/pointer";
import { MantineProvider } from "@mantine/core";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import {
  type AccuracyTrendPoint,
  type CoachInsightsResult,
  DEFAULT_INSIGHTS_FILTERS,
  type InsightsFilters,
  type InsightsWindowMetrics,
} from "@/utils/coach/insights";
import { formatCalendarDateRange } from "./coachPageState";
import { InsightsCard } from "./InsightsCard";
import { getDefaultStore } from "jotai";
import { moveNotationTypeAtom } from "@/state/atoms";

const coachOn = vi.hoisted(() => ({ atom: null as unknown }));
const locale = vi.hoisted(() => ({ language: "en-US" }));
vi.mock("@/state/coachAvailability", async (importOriginal) => {
  const { atom } = await import("jotai");
  coachOn.atom = atom(false);
  return { ...(await importOriginal<object>()), coachUsableAtom: coachOn.atom };
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
    i18n: { language: locale.language },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

/** Trend points of three games each, on consecutive days from 2026-11-01. */
function makePoints(accuracies: number[], gameCount = 3): AccuracyTrendPoint[] {
  return accuracies.map((accuracy, index) => ({
    accuracy,
    gameCount,
    firstDateKey: `202611${String(index * 3 + 1).padStart(2, "0")}`,
    lastDateKey: `202611${String(index * 3 + 3).padStart(2, "0")}`,
  }));
}

function makeMetrics(overrides: Partial<InsightsWindowMetrics> = {}): InsightsWindowMetrics {
  return {
    gameCount: 30,
    accuracy: 83.2,
    accuracyTrend: { points: makePoints([84, 78, 88, 81]), averaged: true },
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
    repertoireComparedCount: 10,
    repertoireLeftFirstCount: 6,
    topRepertoireDepartures: [
      {
        fileName: "Caro-Kann.pgn",
        moveNumber: 4,
        played: "Bg6",
        expected: ["Bd7", "Nh6"],
        count: 6,
        games: [],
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
const onOpenDepartureGame = vi.fn();
const onOpenDepartureInRepertoire = vi.fn();
let openingKey: string | null = null;

async function renderCard(
  insights: CoachInsightsResult,
  filters: InsightsFilters = DEFAULT_INSIGHTS_FILTERS,
  onChangeFilters: (next: InsightsFilters) => void = () => {},
) {
  await act(async () => {
    root.render(
      <MantineProvider env="test">
        <InsightsCard
          filters={filters}
          onChangeFilters={onChangeFilters}
          insights={insights}
          loading={false}
          error={null}
          onRetry={() => {}}
          openingKey={openingKey}
          onOpenDepartureGame={onOpenDepartureGame}
          onOpenDepartureInRepertoire={onOpenDepartureInRepertoire}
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

async function press(target: HTMLElement, key: string) {
  await act(async () => {
    // Mantine's combobox reads `code`, the chart reads `key`; a real key press carries both.
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, code: key, bubbles: true, cancelable: true }),
    );
  });
}

function readAxis(trend: HTMLElement): string[] {
  const axis = trend.querySelector('[role="group"]')?.lastElementChild;
  return [...(axis?.children ?? [])].map((label) => label.textContent ?? "");
}

function readPointList(trend: HTMLElement): string[] {
  return [...trend.querySelectorAll("ol > li")].map((item) => item.textContent ?? "");
}

function readTip(trend: HTMLElement): string[] | null {
  const tip = trend.querySelector('[data-testid="coach-insights-trend-tip"]');
  return tip ? [...tip.children].map((line) => line.textContent ?? "") : null;
}

function readTipLeft(trend: HTMLElement): string | undefined {
  return trend.querySelector<HTMLElement>('[data-testid="coach-insights-trend-tip"]')?.style.left;
}

/** The range as the chart prints it, from the dates the fixture's points carry. */
function range(start: string, end: string): string {
  const key = (date: string) => {
    const parsed = new Date(`${date} UTC`);
    return `${parsed.getUTCFullYear()}${String(parsed.getUTCMonth() + 1).padStart(2, "0")}${String(parsed.getUTCDate()).padStart(2, "0")}`;
  };
  return formatCalendarDateRange(key(start), key(end), "en-US");
}

function pointText(dates: string, accuracy: string, count: number): string {
  const games = `Coach.Insights.TrendPointGames:${JSON.stringify({ count })}`;
  return `Coach.Insights.TrendPoint:${JSON.stringify({ dates, accuracy, games })}`;
}

function point(start: string, end: string, accuracy: string, count: number): string {
  return pointText(range(start, end), accuracy, count);
}

function single(date: string, accuracy: string, count: number): string {
  return pointText(date, accuracy, count);
}

/** Direction, judgement and spoken text of the change mark inside `scope`, or nulls without one. */
function readChange(scope: Element) {
  const change = scope.querySelector<HTMLElement>("[data-valence]");
  return {
    valence: change?.dataset.valence ?? null,
    direction: change?.dataset.direction ?? null,
    // The hover text and the text read to assistive technology are the same string.
    spoken: change?.getAttribute("data-tooltip") ?? null,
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
  onOpenDepartureGame.mockClear();
  onOpenDepartureInRepertoire.mockClear();
  openingKey = null;
  locale.language = "en-US";
  // These tests read moves in English SAN; the notation setting has its own tests.
  getDefaultStore().set(moveNotationTypeAtom, "english");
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

  test("a language with a decimal comma keeps the marks of values below one", async () => {
    locale.language = "de-DE";
    const current = makeMetrics({
      mistakesPerGameByPhase: { opening: 0.25, middlegame: 0.75, endgame: 0.5 },
    });
    const previous = makeMetrics({
      accuracy: 82.7,
      mistakesPerGameByPhase: { opening: 0.25, middlegame: 0.5, endgame: 0.6 },
    });
    await renderCard(makeInsights(current, previous));

    const shown = (host.textContent ?? "").replace(/\u00a0/g, " ");
    expect(shown).toContain("83,2 %");
    expect(shown).toContain(`${UP("0,5 %")}, ${BETTER}`);

    const mistakes = readRows(byTestId("coach-insights-phases"), 1);
    expect(mistakes.map((row) => row.strong || !row.soft)).toEqual([false, true, false]);
    expect(mistakes.map((row) => [row.direction, row.spoken])).toEqual([
      ["none", "Coach.Insights.ChangeNone"],
      ["up", `${UP("0,25")}, ${WORSE}`],
      ["down", `${DOWN("0,10")}, ${BETTER}`],
    ]);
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

  test("the accuracy trend draws higher accuracy higher on a labelled scale, ends in a dot on the newest point, and carries its values as text", async () => {
    // Points 84, 78, 88, 81 lie between 70% and 90%: three value lines 10 points apart.
    await renderCard(makeInsights(makeMetrics()));

    const trend = byTestId("coach-insights-trend");
    expect(trend.querySelector("path")?.getAttribute("d")).toBe(
      "M0.00 30.00 L33.33 60.00 L66.67 10.00 L100.00 45.00",
    );
    // The dot sits on the newest point, at the right end of the plot.
    const endDot = byTestId("coach-insights-trend-plot").querySelector<HTMLElement>(
      ':scope > span[aria-hidden="true"][style*="left: 100%"]',
    );
    expect([endDot?.style.left, endDot?.style.top]).toEqual(["100%", "45%"]);
    const scale = [...trend.querySelectorAll<HTMLElement>('[aria-hidden="true"] > span')].filter(
      (label) => label.textContent?.endsWith("%"),
    );
    expect(scale.map((label) => [label.textContent, label.style.top])).toEqual([
      ["70%", "100%"],
      ["80%", "50%"],
      ["90%", "0%"],
    ]);
    // The time axis names the oldest game's date at the left end and the newest at the right.
    expect(readAxis(trend)).toEqual(["Nov 1, 2026", "Nov 12, 2026"]);
    const group = trend.querySelector('[role="group"]');
    expect(group?.getAttribute("aria-label")).toBe(
      'Coach.Insights.TrendLabel:{"first":"84.0%","last":"81.0%","lowest":"78.0%","highest":"88.0%"}',
    );
    expect(group?.getAttribute("tabindex")).toBe("0");
    // Every point is in a list read by assistive technology, oldest first.
    expect(readPointList(trend)).toEqual([
      point("Nov 1, 2026", "Nov 3, 2026", "84.0%", 3),
      point("Nov 4, 2026", "Nov 6, 2026", "78.0%", 3),
      point("Nov 7, 2026", "Nov 9, 2026", "88.0%", 3),
      point("Nov 10, 2026", "Nov 12, 2026", "81.0%", 3),
    ]);
    expect(trend.textContent).toContain("Coach.Insights.TrendPerGroup");
    // Nothing is pointed at yet.
    expect(trend.querySelector('[data-testid="coach-insights-trend-tip"]')).toBeNull();
  });

  test("focusing the trend shows the newest point, and the arrow keys walk the points", async () => {
    await renderCard(makeInsights(makeMetrics()));
    const trend = byTestId("coach-insights-trend");
    const group = trend.querySelector<HTMLElement>('[role="group"]')!;

    await act(async () => group.focus());
    // On the right half the tip opens to the left of the crosshair, so it stays inside the card.
    expect(
      trend.querySelector<HTMLElement>('[data-testid="coach-insights-trend-tip"]')?.dataset.side,
    ).toBe("left");
    expect(readTip(trend)).toEqual([
      "81.0%",
      'Coach.Insights.TrendPointGames:{"count":3}',
      range("Nov 10, 2026", "Nov 12, 2026"),
    ]);
    expect(readTipLeft(trend)).toBe("100%");

    await press(group, "ArrowLeft");
    expect(readTip(trend)?.[0]).toBe("88.0%");
    // The point reached by keyboard is also announced to assistive technology.
    expect(trend.querySelector('[aria-live="polite"]')?.textContent).toBe(
      point("Nov 7, 2026", "Nov 9, 2026", "88.0%", 3),
    );
    await press(group, "Home");
    expect(readTip(trend)?.[0]).toBe("84.0%");
    await press(group, "ArrowLeft"); // stays on the oldest point
    expect(readTip(trend)?.[0]).toBe("84.0%");
    await press(group, "ArrowRight");
    expect(readTip(trend)?.[0]).toBe("78.0%");
    expect(readTipLeft(trend)).toBe("33.33333333333333%");
    await press(group, "End");
    expect(readTip(trend)?.[0]).toBe("81.0%");

    await act(async () => group.blur());
    expect(trend.querySelector('[data-testid="coach-insights-trend-tip"]')).toBeNull();
  });

  test("pointing at the trend shows the point nearest the pointer along the time axis", async () => {
    await renderCard(makeInsights(makeMetrics()));
    const trend = byTestId("coach-insights-trend");
    const plot = byTestId("coach-insights-trend-plot");
    plot.getBoundingClientRect = () => ({ left: 100, width: 300 }) as DOMRect;
    const group = trend.querySelector<HTMLElement>('[role="group"]')!;

    // Points sit at 100, 200, 300 and 400 px; 240 px is nearest the second.
    await act(async () => {
      group.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 240 }));
    });
    expect(readTip(trend)?.[0]).toBe("78.0%");
    expect(readTipLeft(trend)).toBe("33.33333333333333%");
    expect(
      trend.querySelector<HTMLElement>('[data-testid="coach-insights-trend-tip"]')?.dataset.side,
    ).toBe("right");
    await act(async () => {
      group.dispatchEvent(
        new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(trend.querySelector('[data-testid="coach-insights-trend-tip"]')).toBeNull();
  });

  test("pressing a point of an unfocused trend keeps that point when the focus follows", async () => {
    await renderCard(makeInsights(makeMetrics()));
    const trend = byTestId("coach-insights-trend");
    byTestId("coach-insights-trend-plot").getBoundingClientRect = () =>
      ({ left: 100, width: 300 }) as DOMRect;
    const group = trend.querySelector<HTMLElement>('[role="group"]')!;

    // The browser focuses the pressed element right after pointerdown, before React re-renders.
    await act(async () => {
      group.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: 105 }));
      group.focus();
    });
    expect(readTip(trend)?.[0]).toBe("84.0%");

    // The pointer leaving a focused chart keeps the point shown until the focus leaves too.
    await act(async () => {
      group.dispatchEvent(
        new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body }),
      );
    });
    expect(readTip(trend)?.[0]).toBe("84.0%");
    await act(async () => group.blur());
    expect(readTip(trend)).toBeNull();
  });

  test("a trend that loses points while one is shown keeps showing its newest point", async () => {
    await renderCard(makeInsights(makeMetrics()));
    const group = byTestId("coach-insights-trend").querySelector<HTMLElement>('[role="group"]')!;
    await act(async () => group.focus()); // the fourth, newest point
    expect(readTip(byTestId("coach-insights-trend"))?.[0]).toBe("81.0%");

    await renderCard(
      makeInsights(
        makeMetrics({ accuracyTrend: { points: makePoints([70, 75]), averaged: true } }),
      ),
    );
    const trend = byTestId("coach-insights-trend");
    expect(readTip(trend)?.[0]).toBe("75.0%");
    await press(trend.querySelector<HTMLElement>('[role="group"]')!, "ArrowLeft");
    expect(readTip(trend)?.[0]).toBe("70.0%");
  });

  test("the accuracy trend says when a point is one game, keeps its axes with few points, and needs two points", async () => {
    await renderCard(
      makeInsights(
        makeMetrics({
          accuracyTrend: {
            points: [
              { accuracy: 80, gameCount: 1, firstDateKey: null, lastDateKey: null },
              { accuracy: 80, gameCount: 1, firstDateKey: "20261120", lastDateKey: "20261120" },
              { accuracy: 80, gameCount: 1, firstDateKey: "20261128", lastDateKey: "20261128" },
            ],
            averaged: false,
          },
        }),
      ),
    );
    const flat = byTestId("coach-insights-trend");
    expect(flat.textContent).toContain("Coach.Insights.TrendPerGame");
    // A flat line at 80% sits on the lower of two lines 5 points apart.
    expect(flat.querySelector("path")?.getAttribute("d")).toBe(
      "M0.00 100.00 L50.00 100.00 L100.00 100.00",
    );
    // An undated oldest game leaves the left end of the time axis empty and says so per point.
    expect(readAxis(flat)).toEqual(["", "Nov 28, 2026"]);
    expect(readPointList(flat)).toEqual([
      pointText("Coach.Insights.TrendNoDate", "80.0%", 1),
      single("Nov 20, 2026", "80.0%", 1),
      single("Nov 28, 2026", "80.0%", 1),
    ]);

    // A single point is no trend.
    await renderCard(
      makeInsights(makeMetrics({ accuracyTrend: { points: makePoints([80]), averaged: false } })),
    );
    expect(host.querySelector('[data-testid="coach-insights-trend"]')).toBeNull();
  });

  test("the time control filter ticks any combination and names it, with All clearing it", async () => {
    const onChange = vi.fn();
    await renderCard(
      makeInsights(makeMetrics()),
      { ...DEFAULT_INSIGHTS_FILTERS, timeClasses: ["rapid", "classical"] },
      onChange,
    );
    const trigger = host.querySelector<HTMLInputElement>(
      'input[aria-label="Coach.Filters.TimeClassLabel"]',
    )!;
    // Display order, not tick order.
    expect(trigger.value).toBe("Coach.Filters.TimeClass.Classical, Coach.Filters.TimeClass.Rapid");
    expect(trigger.getAttribute("data-tooltip")).toBe(trigger.value);

    await act(async () => trigger.click());
    // Dropdowns of earlier tests can linger in the document; read this filter's list only.
    const listbox = document.querySelector<HTMLElement>(
      '[role="listbox"][aria-label="Coach.Filters.TimeClassLabel"]',
    )!;
    expect(listbox.getAttribute("aria-multiselectable")).toBe("true");
    const options = [...listbox.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(
      options.map((option) => [option.textContent, option.getAttribute("aria-checked")]),
    ).toEqual([
      ["Coach.Filters.TimeClass.All", "false"],
      ["Coach.Filters.TimeClass.Classical", "true"],
      ["Coach.Filters.TimeClass.Rapid", "true"],
      ["Coach.Filters.TimeClass.Blitz", "false"],
      ["Coach.Filters.TimeClass.Bullet", "false"],
    ]);

    await act(async () => options[3].click()); // tick Blitz
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ timeClasses: ["classical", "rapid", "blitz"] }),
    );
    await act(async () => options[1].click()); // untick Classical
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ timeClasses: ["rapid"] }));
    await act(async () => options[0].click()); // All
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ timeClasses: [] }));
    // The list stays open while ticking.
    expect(listbox.isConnected).toBe(true);
  });

  test("the time control filter opens and ticks by keyboard and closes when the focus leaves", async () => {
    // Mantine scrolls the highlighted option into view; jsdom has no layout to scroll.
    Element.prototype.scrollIntoView = () => {};
    const onChange = vi.fn();
    await renderCard(makeInsights(makeMetrics()), DEFAULT_INSIGHTS_FILTERS, onChange);
    const trigger = host.querySelector<HTMLInputElement>(
      'input[aria-label="Coach.Filters.TimeClassLabel"]',
    )!;
    expect(trigger.value).toBe("Coach.Filters.TimeClass.All");
    const openList = () =>
      document.querySelector('[role="listbox"][aria-label="Coach.Filters.TimeClassLabel"]');

    await act(async () => trigger.focus());
    await press(trigger, "Space"); // opens, like the Select beside it
    expect(openList()?.parentElement?.style.display).not.toBe("none");
    // Nothing ticked: "All" is the checked entry.
    expect(
      [...openList()!.querySelectorAll('[role="option"]')].map((option) =>
        option.getAttribute("aria-checked"),
      ),
    ).toEqual(["true", "false", "false", "false", "false"]);
    await press(trigger, "ArrowDown"); // from All to Classical
    await press(trigger, "Enter");
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ timeClasses: ["classical"] }),
    );

    expect(document.activeElement).toBe(trigger);
    expect(openList()?.parentElement?.style.display).not.toBe("none");
    await act(async () => trigger.blur());
    // Mantine keeps a closed dropdown mounted and hides it.
    expect(openList()?.parentElement?.style.display).toBe("none");
    delete (Element.prototype as Partial<Element>).scrollIntoView;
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

    // Played and repertoire moves follow the notation setting.
    await act(async () => getDefaultStore().set(moveNotationTypeAtom, "symbols"));
    const symbols = host.textContent ?? "";
    expect(symbols).toContain("♗g6");
    expect(symbols).toContain('Coach.Insights.RepertoireInsteadOf:{"expected":"♗d7, ♘h6"}');
  });

  test("says nothing about the repertoire when no game was compared with one", async () => {
    const noDepartures = { repertoireLeftFirstCount: 0, topRepertoireDepartures: [] };
    await renderCard(makeInsights(makeMetrics({ ...noDepartures, repertoireComparedCount: 0 })));
    expect(host.textContent).not.toContain("Coach.Insights.Repertoire");

    // One compared game that followed the repertoire is enough to say 0.
    await renderCard(makeInsights(makeMetrics({ ...noDepartures, repertoireComparedCount: 1 })));
    expect(host.textContent).toContain("Coach.Insights.RepertoireHeading");
    expect(host.textContent).toContain('Coach.Insights.RepertoireLeftFirstCount:{"count":0}');
  });

  test("a departure with a move the repertoire only marks as a mistake names no other move", async () => {
    const [departure] = makeMetrics().topRepertoireDepartures;
    await renderCard(
      makeInsights(makeMetrics({ topRepertoireDepartures: [{ ...departure, expected: [] }] })),
    );
    expect(host.textContent).toContain("Bg6");
    expect(host.textContent).not.toContain("Coach.Insights.RepertoireInsteadOf");
  });

  test("a departure without its games is plain text, not a button", async () => {
    await renderCard(makeInsights(makeMetrics()));
    expect(host.querySelector('[data-testid="coach-repertoire-departure"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="coach-repertoire-departure-button"]')).toBeNull();
  });

  describe("a departure with its games opens a menu (sheet row 58)", () => {
    const newer = {
      sourceId: "db:1",
      contentId: "c-newer",
      rowNumberHint: 12,
      ply: 7,
      white: "Me",
      black: "Rival",
      date: "2026.11.30",
      dateKey: "20261130",
      analysisKey: "a".repeat(64),
    };
    const older = {
      ...newer,
      contentId: "c-older",
      rowNumberHint: 3,
      white: "Other",
      date: null,
      dateKey: null,
    };
    const departure = {
      fileName: "Caro-Kann.pgn",
      moveNumber: 4,
      played: "Bg6",
      expected: ["Bd7"],
      count: 2,
      games: [newer, older],
    };

    async function openMenu() {
      await renderCard(makeInsights(makeMetrics({ topRepertoireDepartures: [departure] })));
      await act(async () => byTestId("coach-repertoire-departure-button").click());
      const menu = document.body.querySelector<HTMLElement>(
        '[data-testid="coach-repertoire-departure-menu"]',
      );
      if (!menu) throw new Error("menu did not open");
      return menu;
    }

    test("lists the games newest first, with their dates", async () => {
      const menu = await openMenu();
      const games = [
        ...menu.querySelectorAll<HTMLElement>('[data-testid="coach-repertoire-departure-game"]'),
      ];
      expect(games.map((game) => game.textContent)).toEqual([
        "Me – Rival2026.11.30",
        "Other – Rival—",
      ]);
    });

    test("a game opens that game", async () => {
      const menu = await openMenu();
      const games = menu.querySelectorAll<HTMLElement>(
        '[data-testid="coach-repertoire-departure-game"]',
      );
      await act(async () => games[1].click());
      expect(onOpenDepartureGame).toHaveBeenCalledWith(older, false);
      expect(onOpenDepartureInRepertoire).not.toHaveBeenCalled();
    });

    test("Show in repertoire reads the position from the newest game", async () => {
      const menu = await openMenu();
      await act(async () =>
        menu
          .querySelector<HTMLElement>('[data-testid="coach-repertoire-departure-repertoire"]')!
          .click(),
      );
      expect(onOpenDepartureInRepertoire).toHaveBeenCalledWith(departure, newer, false);
      expect(onOpenDepartureGame).not.toHaveBeenCalled();
    });

    test("a wheel click and Ctrl+click open either entry in the background", async () => {
      const menu = await openMenu();
      const entry = (id: string) => menu.querySelectorAll(`[data-testid="${id}"]`);
      await wheelClick(entry("coach-repertoire-departure-game")[1]);
      expect(onOpenDepartureGame).toHaveBeenLastCalledWith(older, true);
      await ctrlClick(entry("coach-repertoire-departure-repertoire")[0]);
      expect(onOpenDepartureInRepertoire).toHaveBeenLastCalledWith(departure, newer, true);
    });

    test("waits while a game is being opened", async () => {
      openingKey = "db:1:c-newer";
      await renderCard(makeInsights(makeMetrics({ topRepertoireDepartures: [departure] })));
      expect((byTestId("coach-repertoire-departure-button") as HTMLButtonElement).disabled).toBe(
        true,
      );
    });
  });
});

describe("Ask the Coach about these games (step 4, K5)", () => {
  type Writable = Parameters<ReturnType<typeof getDefaultStore>["set"]>[0];
  const setOn = (on: boolean) => getDefaultStore().set(coachOn.atom as Writable, on as never);

  afterEach(async () => {
    setOn(false);
    const { personalStartRequestAtom } = await import("@/state/personalCoach");
    getDefaultStore().set(personalStartRequestAtom, null);
  });

  test("is hidden without the personal coach and without numbers", async () => {
    await renderCard(makeInsights(makeMetrics()));
    expect(host.querySelector('[data-testid="coach-insights-ask-coach"]')).toBeNull();
    setOn(true);
    await renderCard({ ...makeInsights(makeMetrics()), hasEnoughGames: false });
    expect(host.querySelector('[data-testid="coach-insights-ask-coach"]')).toBeNull();
    // A failed load shows no numbers, so no button either.
    await act(async () => {
      root.render(
        <MantineProvider env="test">
          <InsightsCard
            filters={DEFAULT_INSIGHTS_FILTERS}
            onChangeFilters={() => {}}
            insights={makeInsights(makeMetrics())}
            loading={false}
            error="storage"
            onRetry={() => {}}
            openingKey={null}
            onOpenDepartureGame={() => {}}
            onOpenDepartureInRepertoire={() => {}}
          />
        </MantineProvider>,
      );
    });
    expect(host.querySelector('[data-testid="coach-insights-ask-coach"]')).toBeNull();
    await renderCard(makeInsights(makeMetrics()));
    expect(host.querySelector('[data-testid="coach-insights-ask-coach"]')).not.toBeNull();
  });

  test("places a pattern review for the section's window and filters and shows the Coach in the dock", async () => {
    setOn(true);
    const filters: InsightsFilters = {
      window: "last100",
      timeClasses: ["blitz", "rapid"],
      side: "black",
    };
    await renderCard(makeInsights(makeMetrics()), filters);
    await act(async () => byTestId("coach-insights-ask-coach").click());
    const { personalStartRequestAtom } = await import("@/state/personalCoach");
    const { coachDockOpenAtom } = await import("@/state/coachAvailability");
    const request = getDefaultStore().get(personalStartRequestAtom);
    expect(request).toMatchObject({ kind: "patternReview", filters });
    expect(request?.question).toBe(
      'PersonalCoach.PatternReview.FirstMessage:{"window":"Coach.Filters.Window.Last100","timeControl":"Coach.Filters.TimeClass.Rapid, Coach.Filters.TimeClass.Blitz","color":"Coach.Filters.Side.Black"}',
    );
    expect(getDefaultStore().get(coachDockOpenAtom)).toBe(true);
  });
});
