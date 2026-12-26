import { MantineProvider } from "@mantine/core";
import { createInstance, type TFunction } from "i18next";
import { Provider, createStore as createAtomStore, getDefaultStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ReportPosition, Score } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { buildExplainQuestion, buildKeyMomentItems, type KeyMomentItem } from "./KeyMoments";
import { buildKeyMomentNoteText } from "@/utils/coach/notebook";
import { Scoreboard } from "./Scoreboard";
import ReportPanel from "./ReportPanel";
import { TimeStrip } from "./TimeStrip";
import { openingNameCache } from "@/hooks/useOpeningName";
import {
  coachExplainRequestFamily,
  disposeTabAtoms,
  fileWorkspaceAtom,
  gameNoteRequestFamily,
  mistakePracticeFamily,
  ownGamesIdentityAtom,
  reviewFocusFamily,
  sessionsAtom,
  tabFamily,
  tabsAtom,
  moveNotationTypeAtom,
  showKeyMomentInaccuraciesAtom,
} from "@/state/atoms";
import {
  assistantAvailableAtom,
  coachEnabledAtom,
  refreshAssistantAvailabilityAtom,
} from "@/state/coachAvailability";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import { ANNOTATION_INFO, type MomentAnnotation } from "@/utils/annotation";
import {
  type AnnotationCounts,
  type GameStats,
  getMainLine,
  reportRootFingerprint,
} from "@/utils/chess";
import {
  type DerivedReport,
  getMoveTimeUsage,
  resolveMainlineJudgements,
} from "@/utils/gameReview";
import { formatScore } from "@/utils/score";
import { defaultTree, getBoardState, treeIteratorMainLine } from "@/utils/treeReducer";

const zeroCounts: AnnotationCounts = {
  "!!": 0,
  "!": 0,
  "!?": 0,
  "?!": 0,
  "?": 0,
  "??": 0,
};

const mocks = vi.hoisted(() => ({
  t: (key: string, options?: Record<string, unknown>) => {
    if (!options) return key;
    if ("opening" in options) return `${key}:${String(options.opening)}`;
    if ("played" in options && "repertoire" in options && "file" in options && "move" in options) {
      return `${key}:${String(options.move)}:${String(options.played)}:${String(options.repertoire)}:${String(options.file)}`;
    }
    if ("before" in options && "after" in options) {
      const marks =
        "playerMark" in options || "engineMark" in options
          ? `:${String(options.playerMark ?? "")}:${String(options.engineMark ?? "")}`
          : "";
      return `${key}:${String(options.move)}:${String(options.kind ?? "")}:${String(options.before)}:${String(options.after)}${marks}`;
    }
    if ("better" in options && "move" in options) {
      return `${key}:${String(options.move)}:${String(options.better)}`;
    }
    if ("better" in options) return `${key}:${String(options.better)}`;
    if ("move" in options) return `${key}:${String(options.move)}`;
    if ("moves" in options) return `${key}:${String(options.moves)}`;
    if ("count" in options) return `${key}:${String(options.count)}`;
    return key;
  },
  cancelAnalysis: vi.fn(),
  getProgress: vi.fn().mockResolvedValue(null),
  getOpeningFromFens: vi.fn().mockResolvedValue(""),
  coachAvailable: vi.fn().mockResolvedValue(false),
  coachConnectionHandles: vi.fn().mockResolvedValue([]),
  refreshRepertoireIndex: vi.fn().mockResolvedValue(undefined),
  readRepertoireIndex: vi.fn().mockReturnValue(null),
  notifyUnlessCancelled: vi.fn(),
  chartProps: null as null | {
    isAnalysing: boolean;
    highlightedMovePath?: number[] | null;
    onHoverMove?: (movePath: number[] | null) => void;
    momentMarks?: ReadonlyMap<number, MomentAnnotation>;
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: mocks.t, i18n: { language: "en-US" } }),
  Trans: ({ i18nKey }: { i18nKey: string }) => <>{i18nKey}</>,
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children?: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    cancelAnalysis: mocks.cancelAnalysis,
    getProgress: mocks.getProgress,
    getOpeningFromFens: mocks.getOpeningFromFens,
    coachAvailable: mocks.coachAvailable,
    coachConnectionHandles: mocks.coachConnectionHandles,
    reviewCacheGetAnalysis: vi.fn().mockResolvedValue(null),
    reviewCacheReportInvalid: vi.fn().mockResolvedValue(null),
  },
}));
vi.mock("@/state/repertoireIndex", async (original) => ({
  ...(await original<typeof import("@/state/repertoireIndex")>()),
  refreshRepertoireIndex: mocks.refreshRepertoireIndex,
  readRepertoireIndex: mocks.readRepertoireIndex,
}));
vi.mock("@/hooks/useProgress", () => ({
  useProgress: () => ({
    finished: false,
    progress: 0,
    isActive: false,
    item: null,
    clear: vi.fn(),
  }),
}));
vi.mock("@/components/common/EvalChart", () => ({
  default: (props: {
    isAnalysing: boolean;
    highlightedMovePath?: number[] | null;
    onHoverMove?: (movePath: number[] | null) => void;
    momentMarks?: ReadonlyMap<number, MomentAnnotation>;
  }) => {
    mocks.chartProps = props;
    return <div data-testid="mock-eval-chart" />;
  },
}));
vi.mock("./ReportModal", () => ({ default: () => null }));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
installResizeObserverStub();

let host: HTMLDivElement;
let root: Root;
let store: TreeStore;
let atoms: ReturnType<typeof createAtomStore>;

const cp = (value: number): Score => ({ value: { type: "cp", value }, wdl: null });

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  atoms = createAtomStore();
  // These tests read moves in English SAN; the notation setting has its own tests.
  atoms.set(moveNotationTypeAtom, "english");
  atoms.set(tabsAtom, [
    {
      value: "tab-1",
      name: "Game",
      type: "analysis",
      gameOrigin: { kind: "none" },
    },
  ]);
  store = createTreeStore();
  openingNameCache.clear();
  mocks.getOpeningFromFens.mockReset().mockResolvedValue("");
  mocks.coachAvailable.mockReset().mockResolvedValue(false);
  mocks.coachConnectionHandles.mockReset().mockResolvedValue([]);
  mocks.refreshRepertoireIndex.mockReset().mockResolvedValue(undefined);
  mocks.readRepertoireIndex.mockReset().mockReturnValue(null);
});

afterEach(async () => {
  await act(async () => root.unmount());
  disposeTabAtoms("tab-1");
  mocks.chartProps = null;
  host.remove();
});

async function renderReport() {
  await act(async () => {
    root.render(
      <MantineProvider>
        <Provider store={atoms}>
          <TreeStateContext.Provider value={store}>
            <WorkspaceTabScope tabId="tab-1">
              <ReportPanel />
            </WorkspaceTabScope>
          </TreeStateContext.Provider>
        </Provider>
      </MantineProvider>,
    );
  });
}

test("scoreboard shows BoardBar player names/ratings, accuracy hero, spelled-out average loss, phases and accessible counts", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5", "Qh5", "Nc6"], mainline: true });
  store.setState((state) => {
    const e4 = state.root.children[0];
    const e5 = e4.children[0];
    const qh5 = e5.children[0];
    const nc6 = qh5.children[0];
    return {
      headers: {
        ...state.headers,
        white: "Alice",
        white_elo: 1920,
        black: "?",
        black_elo: null,
      },
      root: {
        ...state.root,
        score: cp(15),
        children: [
          {
            ...e4,
            score: cp(20),
            children: [
              {
                ...e5,
                score: cp(20),
                children: [
                  {
                    ...qh5,
                    nags: [6],
                    score: cp(-350),
                    // 10 majors+minors so middlegame starts at this move.
                    fen: "r2qk2r/pppp1ppp/2n2n2/4p2Q/4P3/8/PPPP1PPP/R3KBNR w KQkq - 2 3",
                    children: [
                      {
                        ...nc6,
                        nags: [4],
                        score: cp(450),
                        fen: "4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 4",
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    };
  });
  store.getState().goToStart();

  await renderReport();

  // No ACPL anywhere on the page.
  expect(host.textContent).not.toContain("ACPL");
  expect(host.textContent).toContain("Board.Analysis.Report.AverageLoss");

  // Column heads follow BoardBar rule.
  const colHeads = [...host.querySelectorAll("thead th")].map((th) => th.textContent);
  expect(colHeads[0]).toContain("Alice");
  expect(colHeads[0]).toContain("(1920)");
  expect(colHeads[2]).toBe("Common.BLACK");

  // Two accuracy cells with percentage format.
  const accuracyCells = [...host.querySelectorAll('[data-testid="report-accuracy"]')];
  expect(accuracyCells).toHaveLength(2);
  expect(accuracyCells.every((cell) => /\d+\.\d%/.test(cell.textContent ?? ""))).toBe(true);

  // Phases: Opening (both scored), Middlegame (White scored, Black dash), Endgame (White dash, Black scored).
  const rowHeaders = [...host.querySelectorAll("tbody th")].map((th) => th.textContent);
  expect(rowHeaders).toContain("Board.Analysis.Opening");
  expect(rowHeaders).toContain("Board.Analysis.Middlegame");
  expect(rowHeaders).toContain("Board.Analysis.Endgame");
  const endgameRow = [...host.querySelectorAll("tbody tr")].find(
    (tr) => tr.querySelector("th")?.textContent === "Board.Analysis.Endgame",
  )!;
  expect(endgameRow.querySelectorAll("td")[0].textContent).toBe("–");
  expect(endgameRow.querySelectorAll("td")[1].textContent).toMatch(/\d+\.\d%/);

  // Summary sentence rendered above scoreboard.
  expect(host.querySelector('[data-testid="report-summary"]')?.textContent).toContain(
    "Board.Analysis.Report.Summary.TurnedGameWhite:2... Nc6",
  );
  // The summary follows the notation setting.
  await act(async () => atoms.set(moveNotationTypeAtom, "symbols"));
  expect(host.querySelector('[data-testid="report-summary"]')?.textContent).toContain(
    "Board.Analysis.Report.Summary.TurnedGameWhite:2... ♘c6",
  );
  await act(async () => atoms.set(moveNotationTypeAtom, "english"));

  // Accessible count buttons step through annotations.
  const whiteDubious = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Board.Analysis.NextAnnotationByWhite"]',
  )!;
  await act(async () => whiteDubious.click());
  expect(store.getState().position).toEqual([0, 0, 0]);
});

test("summary sentence is omitted for an unbalanced start position", async () => {
  store.getState().makeMoves({ payload: ["e4"], mainline: true });
  store.setState((state) => ({
    root: {
      ...state.root,
      score: cp(400),
      children: [{ ...state.root.children[0], score: cp(400) }],
    },
  }));
  await renderReport();
  expect(host.querySelector('[data-testid="report-summary"]')).toBeNull();
});

test("Scoreboard omits Middlegame and Endgame rows when only Opening phase exists", async () => {
  const tree = defaultTree();
  const stats: GameStats = {
    white: { accuracy: 92.5, acpl: 12.4, annotations: zeroCounts },
    black: { accuracy: 88.0, acpl: 24.1, annotations: zeroCounts },
    scoredPositions: 4,
    phases: { middlegamePly: null, endgamePly: null },
    phaseAccuracy: {
      white: { opening: 92.5, middlegame: null, endgame: null },
      black: { opening: 88.0, middlegame: null, endgame: null },
    },
  };

  await act(async () => {
    root.render(
      <MantineProvider>
        <Scoreboard stats={stats} headers={tree.headers} goToAnnotation={vi.fn()} />
      </MantineProvider>,
    );
  });

  const rowHeaders = [...host.querySelectorAll("tbody th")].map((th) => th.textContent);
  expect(rowHeaders).toContain("Board.Analysis.Opening");
  expect(rowHeaders).not.toContain("Board.Analysis.Middlegame");
  expect(rowHeaders).not.toContain("Board.Analysis.Endgame");
});

test("every O8 explanation appears on both keyboard focus and pointer hover", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5"], mainline: true });
  store.setState((state) => {
    const e4 = state.root.children[0];
    const e5 = e4.children[0];
    return {
      root: {
        ...state.root,
        score: cp(15),
        children: [
          {
            ...e4,
            nags: [4],
            score: cp(-200),
            children: [{ ...e5, score: cp(-200) }],
          },
        ],
      },
    };
  });
  await renderReport();

  const tooltips = () =>
    [...document.querySelectorAll('[role="tooltip"]')].map((node) => node.textContent);

  const targets: { label: string; desc: string }[] = [
    { label: "Board.Analysis.Accuracy", desc: "Board.Analysis.Report.AccuracyDesc" },
    {
      label: "Board.Analysis.Report.AverageLoss",
      desc: "Board.Analysis.Report.AverageLossDesc",
    },
    {
      label: "Board.Analysis.Report.EvalDirectionLabel",
      desc: "Board.Analysis.Report.EvalDirectionDesc",
    },
    { label: "Board.Analysis.Report.Evaluation", desc: "Board.Analysis.Report.EvaluationDesc" },
  ];

  for (const { label, desc } of targets) {
    const button = [...host.querySelectorAll("button")].find(
      (candidate) => candidate.textContent === label,
    )!;
    expect(button).toBeDefined();

    // Pointer hover
    await act(async () => {
      button.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
    });
    await vi.waitFor(() => expect(tooltips()).toContain(desc));
    await act(async () => {
      button.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
      button.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
    });
    await vi.waitFor(() => expect(tooltips()).not.toContain(desc));

    // Keyboard focus
    await act(async () => button.focus());
    await vi.waitFor(() => expect(tooltips()).toContain(desc));
    await act(async () => button.blur());
    await vi.waitFor(() => expect(tooltips()).not.toContain(desc));
  }

  // Hover-open then Escape on window (not the button) closes the tooltip; mouseleave + mouseenter re-opens it.
  const accuracyButton = [...host.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === "Board.Analysis.Accuracy",
  )!;
  await act(async () => {
    accuracyButton.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    accuracyButton.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  await vi.waitFor(() => expect(tooltips()).toContain("Board.Analysis.Report.AccuracyDesc"));
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  await vi.waitFor(() => expect(tooltips()).not.toContain("Board.Analysis.Report.AccuracyDesc"));
  await act(async () => {
    accuracyButton.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    accuracyButton.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
  });
  await act(async () => {
    accuracyButton.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    accuracyButton.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  await vi.waitFor(() => expect(tooltips()).toContain("Board.Analysis.Report.AccuracyDesc"));
  await act(async () => {
    accuracyButton.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    accuracyButton.dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
  });

  // Focus-open, Escape on the button itself closes it, then blur + new focus re-opens it.
  await act(async () => accuracyButton.focus());
  await vi.waitFor(() => expect(tooltips()).toContain("Board.Analysis.Report.AccuracyDesc"));
  await act(async () => {
    accuracyButton.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  await vi.waitFor(() => expect(tooltips()).not.toContain("Board.Analysis.Report.AccuracyDesc"));
  await act(async () => accuracyButton.blur());
  await act(async () => accuracyButton.focus());
  await vi.waitFor(() => expect(tooltips()).toContain("Board.Analysis.Report.AccuracyDesc"));
  await act(async () => accuracyButton.blur());
});

test("TimeStrip keeps an empty slot for opening-fill moves", async () => {
  const entry = (halfMoves: number, spent: number, estimated?: true) => ({
    mainlineIndex: halfMoves,
    halfMoves,
    color: halfMoves % 2 === 1 ? ("white" as const) : ("black" as const),
    san: `m${halfMoves}`,
    clock: 5400,
    spent,
    inTimeTrouble: false,
    ...(estimated ? { estimated } : {}),
  });
  await act(async () => {
    root.render(
      <MantineProvider>
        <TimeStrip
          usage={{
            moves: [entry(1, 0, true), entry(2, 0, true), entry(3, 60), entry(4, 30)],
            showTimeStrip: true,
          }}
          paths={[[0], [0, 0], [0, 0, 0], [0, 0, 0, 0]]}
          currentPosition={[]}
          onSelectMove={vi.fn()}
        />
      </MantineProvider>,
    );
  });
  const bars = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="report-time-bar"]')];
  // Only the two recorded moves get a bar; the filled moves 1 and 2 keep their empty slots.
  const track = host.querySelector('[data-testid="report-time-strip"]')!.firstElementChild!;
  expect(track.children).toHaveLength(4);
  expect(track.querySelectorAll(':scope > [aria-hidden="true"]')).toHaveLength(2);
  expect(bars).toHaveLength(2);
  expect(bars.map((bar) => bar.getAttribute("aria-label"))).toEqual([
    expect.stringContaining("m3"),
    expect.stringContaining("m4"),
  ]);
});

test("TimeStrip hides below half clocked moves, renders from half, omits spent=null bars, shows tooltip, and navigates on click", async () => {
  // 4 moves, only 1 clocked -> 25% < 50% -> absent.
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6"], mainline: true });
  store.setState((state) => {
    const e4 = state.root.children[0];
    return {
      headers: { ...state.headers, time_control: "300+0" },
      root: {
        ...state.root,
        children: [{ ...e4, clock: 295 }],
      },
    };
  });
  let state = store.getState();
  let usage = getMoveTimeUsage(state.root, state.headers);
  expect(usage.showTimeStrip).toBe(false);

  const onSelectMove = vi.fn();
  await act(async () => {
    root.render(
      <MantineProvider>
        <TimeStrip
          usage={usage}
          paths={[[0], [0, 0], [0, 0, 0], [0, 0, 0, 0]]}
          currentPosition={[]}
          onSelectMove={onSelectMove}
        />
      </MantineProvider>,
    );
  });
  expect(host.querySelector('[data-testid="report-time-strip"]')).toBeNull();

  // Add clocks on moves 2 and 3 (3/4 = 75% >= 50%), with move 2 adding time (clock > prev) -> spent=null -> no bar for move 2.
  store.setState((prev) => {
    const e4 = prev.root.children[0];
    const e5 = e4.children[0];
    const nf3 = e5.children[0];
    return {
      root: {
        ...prev.root,
        children: [
          {
            ...e4,
            clock: 290, // spent = 10
            children: [
              {
                ...e5,
                clock: 320, // rose above 300 base -> spent = null
                children: [
                  {
                    ...nf3,
                    clock: 25, // spent = 265, <= 30s -> time trouble
                  },
                ],
              },
            ],
          },
        ],
      },
    };
  });
  state = store.getState();
  usage = getMoveTimeUsage(state.root, state.headers);
  expect(usage.showTimeStrip).toBe(true);

  await act(async () => {
    root.render(
      <MantineProvider>
        <TimeStrip
          usage={usage}
          paths={[[0], [0, 0], [0, 0, 0], [0, 0, 0, 0]]}
          currentPosition={[]}
          onSelectMove={onSelectMove}
        />
      </MantineProvider>,
    );
  });

  const strip = host.querySelector('[data-testid="report-time-strip"]');
  expect(strip).not.toBeNull();
  const slots = strip!.querySelectorAll(":scope > div > div");
  expect(slots).toHaveLength(4);
  expect(strip!.querySelectorAll('[aria-hidden="true"]')).toHaveLength(2);
  const bars = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="report-time-bar"]')];
  // Only move 1 (e4) and move 3 (Nf3) have valid spent !== null.
  expect(bars).toHaveLength(2);
  expect(bars[0].getAttribute("data-side")).toBe("white");
  expect(bars[1].getAttribute("data-time-trouble")).toBe("true");
  expect(bars[0].hasAttribute("data-current")).toBe(false);
  expect(bars[1].hasAttribute("data-current")).toBe(false);

  await act(async () => {
    bars[1].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    bars[1].dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  await vi.waitFor(() => {
    const tip = document.querySelector('[role="tooltip"]')?.textContent ?? "";
    expect(tip).toContain("2. Nf3");
    expect(tip).toContain("Board.Analysis.Report.TimeSpent");
    expect(tip).toContain("Board.Analysis.Report.TimeLeft");
    expect(tip).toContain("Board.Analysis.Report.Tag.TimeTrouble");
  });
  // The time bar's move follows the notation setting (TimeStrip renders on the default store).
  await act(async () => getDefaultStore().set(moveNotationTypeAtom, "symbols"));
  expect(bars[1].getAttribute("aria-label")).toContain("2. ♘f3");
  await act(async () => getDefaultStore().set(moveNotationTypeAtom, "english"));

  await act(async () => bars[1].click());
  expect(onSelectMove).toHaveBeenCalledWith([0, 0, 0]);

  // Re-render with currentPosition equal to the first bar's path marks only that bar current.
  await act(async () => {
    root.render(
      <MantineProvider>
        <TimeStrip
          usage={usage}
          paths={[[0], [0, 0], [0, 0, 0], [0, 0, 0, 0]]}
          currentPosition={[0]}
          onSelectMove={onSelectMove}
        />
      </MantineProvider>,
    );
  });
  const updatedBars = [
    ...host.querySelectorAll<HTMLButtonElement>('[data-testid="report-time-bar"]'),
  ];
  expect(updatedBars[0].getAttribute("data-current")).toBe("true");
  expect(updatedBars[1].hasAttribute("data-current")).toBe(false);
});

const catalogues = import.meta.glob<{ translation: Record<string, string> }>(
  "../../../translation/*.json",
  { eager: true, import: "default" },
);

const phase2To5FiniteKeys = [
  "Board.Analysis.Opening",
  "Board.Analysis.Middlegame",
  "Board.Analysis.Endgame",
  "Board.Analysis.Accuracy",
  "Board.Analysis.Report.AccuracyDesc",
  "Board.Analysis.Report.AverageLoss",
  "Board.Analysis.Report.AverageLossDesc",
  "Board.Analysis.Report.EvalDirectionDesc",
  "Board.Analysis.Report.EvalDirectionLabel",
  "Board.Analysis.Report.Evaluation",
  "Board.Analysis.Report.EvaluationDesc",
  "Board.Analysis.Report.Explain",
  "Board.Analysis.Report.ExplainQuestion.Ask",
  "Board.Analysis.Report.ExplainQuestion.AskWithBetter",
  "Board.Analysis.Report.ExplainQuestion.DisagreedEngineMistake",
  "Board.Analysis.Report.ExplainQuestion.GameMarkEngineMistake",
  "Board.Analysis.Report.ExplainQuestion.GameOnlyMistake",
  "Board.Analysis.Report.ExplainQuestion.OpponentEngineMistake",
  "Board.Analysis.Report.ExplainQuestion.OpponentGameMistake",
  "Board.Analysis.Report.ExplainQuestion.OpponentPlayerMistake",
  "Board.Analysis.Report.ExplainQuestion.Played",
  "Board.Analysis.Report.ExplainQuestion.PlayedWithKind",
  "Board.Analysis.Report.ExplainQuestion.PlayerOnlyMistake",
  "Board.Analysis.Report.FilterBlack",
  "Board.Analysis.Report.FilterBoth",
  "Board.Analysis.Report.FilterSide",
  "Board.Analysis.Report.FilterWhite",
  "Board.Analysis.Report.JudgementEngine",
  "Board.Analysis.Report.JudgementGame",
  "Board.Analysis.Report.JudgementYou",
  "Board.Analysis.Report.Metric",
  "Board.Analysis.Report.MistakeKind.AllowsMate",
  "Board.Analysis.Report.MistakeKind.Decisive",
  "Board.Analysis.Report.MistakeKind.LosesMaterial",
  "Board.Analysis.Report.MistakeKind.MissesMate",
  "Board.Analysis.Report.MistakeKind.MissesMaterial",
  "Board.Analysis.Report.MistakeKind.MissesWin",
  "Board.Analysis.Report.NextMoment",
  "Board.Analysis.Report.NoMark",
  "Board.Analysis.Report.NoMomentsAllOverridden",
  "Board.Analysis.Report.NoMomentsForSide",
  "Board.Analysis.Report.NoMomentsNoneFound",
  "Board.Analysis.Report.NoMomentsNoReview",
  "Board.Analysis.Report.Novelty",
  "Board.Analysis.Report.Opening",
  "Board.Analysis.Report.PreviousMoment",
  "Board.Analysis.Report.Provenance",
  "Board.Analysis.Report.Regenerate",
  "Board.Analysis.Report.RepertoireFollowed",
  "Board.Analysis.Report.RepertoireIncomplete",
  "Board.Analysis.Report.RepertoireLeft",
  "Board.Analysis.Report.RepertoireLeftWithMistake",
  "Board.Analysis.Report.ReplyMissed",
  "Board.Analysis.Report.ReplyPunished",
  "Board.Analysis.Report.Summary.BalancedAgainBlack",
  "Board.Analysis.Report.Summary.BalancedAgainWhite",
  "Board.Analysis.Report.Summary.StayedBalanced",
  "Board.Analysis.Report.Summary.TookLeadBlack",
  "Board.Analysis.Report.Summary.TookLeadWhite",
  "Board.Analysis.Report.Summary.TurnedGameBlack",
  "Board.Analysis.Report.Summary.TurnedGameWhite",
  "Board.Analysis.Report.Tag.Opponent",
  "Board.Analysis.Report.Tag.TimeTrouble",
  "Board.Analysis.Report.Tag.TurningPoint",
  "Board.Analysis.Report.TimeBarLabel",
  "Board.Analysis.Report.TimeLeft",
  "Board.Analysis.Report.TimeSpent",
  "Board.Analysis.Report.TimeUsage",
] as const;

test("key moments: selection goes to before-path, previous/next walk filtered rows, filter uses halfMoves, and row/chart highlight each other", async () => {
  // 1. e4 e5 2. Qh5?! Nc6 3. Bc4 Nf6?? 4. Qxf7#
  store
    .getState()
    .makeMoves({ payload: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"], mainline: true });
  // Add a child variation g6 at the position before 3...Nf6 so its better line is a link.
  store.getState().goToMove([0, 0, 0, 0, 0]);
  store.getState().makeMoves({ payload: ["g6"] });
  store.getState().goToStart();

  const createdAt = Date.UTC(2026, 10, 27);
  store.setState((state) => {
    const e4 = state.root.children[0];
    const e5 = e4.children[0];
    const qh5 = e5.children[0];
    const nc6 = qh5.children[0];
    const bc4 = nc6.children[0];
    const [nf6, g6] = bc4.children;
    const qxf7 = nf6.children[0];
    const updatedRoot = {
      ...state.root,
      score: cp(20),
      children: [
        {
          ...e4,
          score: cp(20),
          clock: 295,
          children: [
            {
              ...e5,
              score: cp(25),
              clock: 290,
              children: [
                {
                  ...qh5,
                  nags: [6], // ?!
                  score: cp(-60),
                  clock: 280,
                  children: [
                    {
                      ...nc6,
                      score: cp(-40),
                      clock: 270,
                      children: [
                        {
                          ...bc4,
                          score: cp(-50),
                          clock: 260,
                          children: [
                            {
                              ...nf6,
                              nags: [4], // ??
                              score: { value: { type: "mate" as const, value: 1 }, wdl: null },
                              clock: 20, // <= 30s -> time trouble
                              children: [{ ...qxf7, score: null, clock: 255 }],
                            },
                            g6,
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    return {
      headers: { ...state.headers, time_control: "300+3" },
      root: updatedRoot,
      report: {
        ...state.report,
        summary: {
          engine: "Stockfish 17",
          goMode: { t: "Time" as const, c: 500 },
          createdAt,
          missingEvaluations: 0,
          novelty: "notRequested" as const,
          fingerprint: reportRootFingerprint(updatedRoot.fen, getMainLine(updatedRoot)),
          facts: [
            { mainlineIndex: 3, kind: "decisive" as const, betterLine: ["Nf3", "Nc6"] },
            { mainlineIndex: 6, kind: "allowsMate" as const, betterLine: ["g6", "Qf3"] },
          ],
        },
      },
    };
  });

  await renderReport();

  const rows = () => [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  expect(rows()).toHaveLength(2);
  expect(rows()[0].textContent).toContain("2. Qh5?!");
  expect(rows()[0].textContent).toContain("Board.Analysis.Report.MistakeKind.Decisive");
  expect(rows()[0].textContent).toContain("Board.Analysis.Report.BetterMove:Nf3 Nc6");
  // No child Nf3 before 2.Qh5 -> better line is plain text (row button + Note button = 2).
  expect(rows()[0].querySelectorAll("button")).toHaveLength(2);

  expect(rows()[1].textContent).toContain("3... Nf6??");
  expect(rows()[1].textContent).toContain("Board.Analysis.Report.MistakeKind.AllowsMate");
  expect(rows()[1].textContent).toContain("Board.Analysis.Report.Tag.TurningPoint");
  expect(rows()[1].textContent).toContain("Board.Analysis.Report.Tag.TimeTrouble");
  expect(rows()[1].textContent).toContain("Board.Analysis.Report.BetterMove:g6 4. Qf3");
  // Key moments and their better lines follow the notation setting.
  await act(async () => atoms.set(moveNotationTypeAtom, "symbols"));
  expect(rows()[0].textContent).toContain("2. ♕h5?!");
  expect(rows()[0].textContent).toContain("Board.Analysis.Report.BetterMove:♘f3 ♘c6");
  expect(rows()[1].textContent).toContain("Board.Analysis.Report.BetterMove:g6 4. ♕f3");
  await act(async () => atoms.set(moveNotationTypeAtom, "english"));
  // Child g6 exists before 3...Nf6 -> better line is a link (row + better-line + Note = 3).
  expect(rows()[1].querySelectorAll("button")).toHaveLength(3);

  // Selecting row 0 focuses before-path [0, 0] and sets transient per-tab review focus.
  await act(async () => rows()[0].querySelector("button")!.click());
  expect(store.getState().position).toEqual([0, 0]);
  expect(rows()[0].getAttribute("data-current")).toBe("true");
  expect(rows()[1].hasAttribute("data-current")).toBe(false);
  expect(atoms.get(reviewFocusFamily("tab-1"))).toEqual({
    documentId: store.getState().documentId,
    path: [0, 0],
    fen: store.getState().currentNode().fen,
    summaryCreatedAt: createdAt,
    playedSan: "Qh5",
    betterSan: "Nf3",
  });
  expect(mocks.chartProps?.highlightedMovePath).toEqual([0, 0, 0]);

  // Previous is disabled at first moment; Next moves to second moment.
  const findBtn = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
  expect(findBtn("Board.Analysis.Report.PreviousMoment").disabled).toBe(true);
  expect(findBtn("Board.Analysis.Report.NextMoment").disabled).toBe(false);

  await act(async () => findBtn("Board.Analysis.Report.NextMoment").click());
  expect(store.getState().position).toEqual([0, 0, 0, 0, 0]);
  expect(rows()[1].getAttribute("data-current")).toBe("true");
  expect(findBtn("Board.Analysis.Report.NextMoment").disabled).toBe(true);
  expect(findBtn("Board.Analysis.Report.PreviousMoment").disabled).toBe(false);

  await act(async () => findBtn("Board.Analysis.Report.PreviousMoment").click());
  expect(store.getState().position).toEqual([0, 0]);
  expect(rows()[0].getAttribute("data-current")).toBe("true");

  // Hovering a row highlights its move on the chart; leaving falls back to the focused moment.
  await act(async () => {
    rows()[1].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    rows()[1].dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  expect(mocks.chartProps?.highlightedMovePath).toEqual([0, 0, 0, 0, 0, 0]);
  await act(async () => {
    rows()[1].dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    rows()[1].dispatchEvent(new MouseEvent("mouseleave", { bubbles: true }));
  });
  expect(mocks.chartProps?.highlightedMovePath).toEqual([0, 0, 0]);

  // Chart hovering a move highlights its row.
  await act(async () => mocks.chartProps?.onHoverMove?.([0, 0, 0, 0, 0, 0]));
  expect(rows()[1].getAttribute("data-highlighted")).toBe("true");
  expect(rows()[0].hasAttribute("data-highlighted")).toBe(false);
  await act(async () => mocks.chartProps?.onHoverMove?.(null));
  expect(rows()[1].hasAttribute("data-highlighted")).toBe(false);

  // Clicking the better-line link on row 1 navigates to the g6 child [0, 0, 0, 0, 0, 1].
  await act(async () => rows()[1].querySelectorAll("button")[1].click());
  expect(store.getState().position).toEqual([0, 0, 0, 0, 0, 1]);

  // Side filter: Black shows only 3...Nf6??, White shows only 2.Qh5?!.
  const blackRadio = host.querySelector<HTMLInputElement>('input[type="radio"][value="black"]')!;
  await act(async () => blackRadio.click());
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain("3... Nf6??");

  const whiteRadio = host.querySelector<HTMLInputElement>('input[type="radio"][value="white"]')!;
  await act(async () => whiteRadio.click());
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain("2. Qh5?!");
});

test("side filter derives mover colour from root-anchored halfMoves on a Black-to-move start FEN", async () => {
  // Position after 1. e4, Black to move (halfMoves starts at 1, first move e5 has halfMoves = 2 -> Black).
  store.getState().setFen("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
  store.getState().makeMoves({ payload: ["e5"], mainline: true });
  store.setState((state) => ({
    root: {
      ...state.root,
      score: cp(20),
      children: [{ ...state.root.children[0], nags: [4], score: cp(300) }],
    },
  }));
  store.getState().goToStart();
  await renderReport();

  const rows = () => [...host.querySelectorAll('[data-testid="report-key-moment"]')];
  expect(rows()).toHaveLength(1);

  const whiteRadio = host.querySelector<HTMLInputElement>('input[type="radio"][value="white"]')!;
  await act(async () => whiteRadio.click());
  expect(rows()).toHaveLength(0);
  expect(host.textContent).toContain("Board.Analysis.Report.NoMomentsForSide");

  const blackRadio = host.querySelector<HTMLInputElement>('input[type="radio"][value="black"]')!;
  await act(async () => blackRadio.click());
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain("1... e5??");
});

function seedScholarsMateMoments({ markE4 = false }: { markE4?: boolean } = {}) {
  store
    .getState()
    .makeMoves({ payload: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"], mainline: true });
  store.getState().goToStart();

  const createdAt = Date.UTC(2026, 10, 27);
  store.setState((state) => {
    const e4 = state.root.children[0];
    const e5 = e4.children[0];
    const qh5 = e5.children[0];
    const nc6 = qh5.children[0];
    const bc4 = nc6.children[0];
    const nf6 = bc4.children[0];
    const qxf7 = nf6.children[0];
    const updatedRoot = {
      ...state.root,
      score: cp(20),
      children: [
        {
          ...e4,
          nags: markE4 ? [2] : [],
          score: cp(20),
          children: [
            {
              ...e5,
              score: cp(25),
              children: [
                {
                  ...qh5,
                  nags: [6],
                  score: cp(-60),
                  children: [
                    {
                      ...nc6,
                      score: cp(-40),
                      children: [
                        {
                          ...bc4,
                          score: cp(-50),
                          children: [
                            {
                              ...nf6,
                              nags: [4],
                              score: { value: { type: "mate" as const, value: 1 }, wdl: null },
                              children: [{ ...qxf7, score: null }],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    return {
      root: updatedRoot,
      report: {
        ...state.report,
        summary: {
          engine: "Stockfish 17",
          goMode: { t: "Time" as const, c: 500 },
          createdAt,
          missingEvaluations: 0,
          novelty: "notRequested" as const,
          fingerprint: reportRootFingerprint(updatedRoot.fen, getMainLine(updatedRoot)),
          facts: [
            { mainlineIndex: 3, kind: "decisive" as const, betterLine: ["Nf3", "Nc6"] },
            { mainlineIndex: 6, kind: "allowsMate" as const, betterLine: ["g6", "Qf3"] },
          ],
        },
      },
    };
  });
}

test("previous/next walkthrough steps only through filtered rows and handles an unfocused filter switch", async () => {
  seedScholarsMateMoments({ markE4: true });
  await renderReport();

  const rows = () => [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  const findBtn = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === label)!;
  const sideRadio = (value: "both" | "white" | "black") =>
    host.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`)!;

  // All three moments visible in "both": 1. e4?, 2. Qh5?!, 3... Nf6??.
  expect(rows()).toHaveLength(3);

  // Filter White: two rows (1. e4?, 2. Qh5?!).
  await act(async () => sideRadio("white").click());
  expect(rows()).toHaveLength(2);
  expect(rows()[0].textContent).toContain("1. e4?");
  expect(rows()[1].textContent).toContain("2. Qh5?!");

  // Select first White row (1. e4?, beforePath []): Next goes to 2. Qh5?! (beforePath [0, 0]), then disables.
  await act(async () => rows()[0].querySelector("button")!.click());
  expect(store.getState().position).toEqual([]);
  await act(async () => findBtn("Board.Analysis.Report.NextMoment").click());
  expect(store.getState().position).toEqual([0, 0]);
  expect(rows()[1].getAttribute("data-current")).toBe("true");
  expect(findBtn("Board.Analysis.Report.NextMoment").disabled).toBe(true);

  // Previous returns to 1. e4?.
  await act(async () => findBtn("Board.Analysis.Report.PreviousMoment").click());
  expect(store.getState().position).toEqual([]);
  expect(rows()[0].getAttribute("data-current")).toBe("true");

  // Select Black's 3... Nf6?? in "both", then filter White so currentIndex === -1.
  await act(async () => sideRadio("both").click());
  await act(async () => rows()[2].querySelector("button")!.click());
  expect(store.getState().position).toEqual([0, 0, 0, 0, 0]);
  await act(async () => sideRadio("white").click());
  expect(rows().every((r) => !r.hasAttribute("data-current"))).toBe(true);

  // From unfocused filter state: Next selects first White moment (1. e4?).
  await act(async () => findBtn("Board.Analysis.Report.NextMoment").click());
  expect(store.getState().position).toEqual([]);
  expect(rows()[0].getAttribute("data-current")).toBe("true");

  // Re-select Black's 3... Nf6??, filter White again: Previous selects last White moment (2. Qh5?!).
  await act(async () => sideRadio("both").click());
  await act(async () => rows()[2].querySelector("button")!.click());
  await act(async () => sideRadio("white").click());
  await act(async () => findBtn("Board.Analysis.Report.PreviousMoment").click());
  expect(store.getState().position).toEqual([0, 0]);
  expect(rows()[1].getAttribute("data-current")).toBe("true");
});

test("keyboard focus on a key moment row highlights its move on the chart and blur clears it", async () => {
  seedScholarsMateMoments();
  await renderReport();

  const firstRowButton = host
    .querySelector<HTMLLIElement>('[data-testid="report-key-moment"]')!
    .querySelector<HTMLButtonElement>("button")!;

  expect(mocks.chartProps?.highlightedMovePath).toBeNull();
  await act(async () => firstRowButton.focus());
  expect(mocks.chartProps?.highlightedMovePath).toEqual([0, 0, 0]);

  await act(async () => firstRowButton.blur());
  expect(mocks.chartProps?.highlightedMovePath).toBeNull();
});

test("mistake-kind labels from review facts disappear when the summary fingerprint is outdated", async () => {
  seedScholarsMateMoments();
  await renderReport();

  expect(host.textContent).toContain("Board.Analysis.Report.MistakeKind.Decisive");
  expect(host.textContent).toContain("Board.Analysis.Report.MistakeKind.AllowsMate");

  await act(async () => {
    store.setState((state) => ({
      report: {
        ...state.report,
        summary: { ...state.report.summary!, fingerprint: "different-game-fingerprint" },
      },
    }));
  });

  expect(host.textContent).not.toContain("Board.Analysis.Report.MistakeKind.Decisive");
  expect(host.textContent).not.toContain("Board.Analysis.Report.MistakeKind.AllowsMate");
});

test.each(Object.entries(catalogues))(
  "every phase 2 to 5 finite message resolves without fallback in %s",
  async (_path, catalogue) => {
    const instance = createInstance();
    await instance.init({
      lng: "test",
      fallbackLng: false,
      keySeparator: false,
      nsSeparator: false,
      resources: { test: catalogue },
    });
    for (const key of phase2To5FiniteKeys) {
      expect({
        key,
        value: catalogue.translation[key],
        exists: instance.exists(key),
        resolved: instance.t(key, {
          move: "1. e4",
          aheadMove: "1. e4",
          balancedMove: "2. Nf3",
          time: "5s",
          spent: "5s",
          left: "04:55",
          engine: "Stockfish",
          limit: "depth 18",
          date: "Nov 27, 2026",
          opening: "King's Pawn Game",
          played: "Qh5",
          repertoire: "Nf3, Bc4",
          file: "White Repertoire",
          kind: "Allows mate",
          before: "-0.50",
          after: "+M1",
          better: "g6 4. Qf3",
          playerMark: "?",
          engineMark: "??",
        }),
      }).toEqual({
        key,
        value: expect.stringMatching(/\S/),
        exists: true,
        resolved: expect.not.stringContaining(key),
      });
    }
  },
);

test("the opening block reads the game up to its end and names no move where the repertoire only marks the played one", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5", "Qh5"], mainline: true });
  store.getState().setGameEnd([0, 0, 0]);
  store.getState().goToEnd();
  store.getState().makeMoves({ payload: ["Nc6", "Bc4"] });
  const ws = { id: { id: "ws-1" }, kind: "fileWorkspace" as const };
  const line = [...treeIteratorMainLine(store.getState().root)].slice(0, 4);
  atoms.set(fileWorkspaceAtom, ws);
  atoms.set(sessionsAtom, []);
  mocks.readRepertoireIndex.mockReturnValue({
    partial: false,
    signature: "read-1",
    partialReason: null,
    files: [
      {
        workspaceKey: "ws-1",
        label: "White Rep",
        path: "White Rep",
        file: {
          type: "file",
          name: "White Rep",
          numGames: 1,
          lastModified: 0,
          handle: ws,
          metadata: { type: "repertoire", tags: [] },
        },
        partial: false,
        chapters: [
          {
            chapter: 0,
            headers: { orientation: "white", start: undefined, white: "", black: "", event: "" },
            nodes: line.map(({ node, position }, index) => ({
              boardState: getBoardState(node.fen),
              parent: index - 1,
              san: node.san,
              path: position,
              halfMoves: node.halfMoves,
              hasContinuation: index < 3,
              ...(node.san === "Qh5" ? { mistake: true as const } : {}),
            })),
          },
        ],
      },
    ],
  } satisfies RepertoireSnapshot);

  await renderReport();
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  // The start position and the three played moves, without the two added ones.
  expect(mocks.getOpeningFromFens.mock.calls.map(([fens]) => fens.length)).toEqual([4]);
  expect(host.querySelector('[data-testid="report-repertoire-note"]')?.textContent).toBe(
    "Board.Analysis.Report.RepertoireLeftWithMistake:2",
  );
});

test("O6 opening block looks up the mainline-end opening, hides non-text/empty answers, links novelty, and focuses deviation/followed/partial repertoire notes", async () => {
  // 1. e4 e5 2. Qh5 (novelty NAG 146, deviation from repertoire [Nf3, Bc4]) with reportLine sibling Nf3
  store.getState().makeMoves({ payload: ["e4", "e5", "Qh5"], mainline: true });
  store.getState().goToMove([0, 0]);
  store.getState().makeMoves({ payload: ["Nf3"] });
  store.getState().goToMove([0]); // Cursor sits at 1. e4, NOT the mainline end!
  const beforeQh5Fen = store.getState().root.children[0].children[0].fen;
  const afterE4Fen = store.getState().root.children[0].fen;

  store.setState((state) => {
    const e4 = state.root.children[0];
    const e5 = e4.children[0];
    const [qh5, nf3] = e5.children;
    return {
      headers: { ...state.headers, orientation: "white" as const },
      root: {
        ...state.root,
        children: [
          {
            ...e4,
            children: [
              {
                ...e5,
                children: [
                  { ...qh5, nags: [146] },
                  { ...nf3, reportLine: true },
                ],
              },
            ],
          },
        ],
      },
    };
  });

  // 1) Opening name lookup uses mainline-end FENs (4 FENs: root, e4, e5, Qh5), not cursor (2 FENs).
  mocks.getOpeningFromFens.mockResolvedValue("King's Pawn Game");

  // 2) Settled complete repertoire snapshot with Nf3, Bc4 after 1. e4 e5.
  const ws = { id: { id: "ws-1" }, kind: "fileWorkspace" as const };
  const snapshot: RepertoireSnapshot = {
    partial: false,
    signature: "read-1",
    partialReason: null,
    files: [
      {
        workspaceKey: "ws-1",
        label: "White Rep",
        path: "White Rep",
        file: {
          type: "file",
          name: "White Rep",
          numGames: 1,
          lastModified: 0,
          handle: ws,
          metadata: { type: "repertoire", tags: [] },
        },
        partial: false,
        chapters: [
          {
            chapter: 0,
            headers: { orientation: "white", start: undefined, white: "", black: "", event: "" },
            nodes: [
              {
                boardState: getBoardState(store.getState().root.fen),
                parent: -1,
                san: null,
                path: [],
                halfMoves: 0,
                hasContinuation: true,
              },
              {
                boardState: getBoardState(afterE4Fen),
                parent: 0,
                san: "e4",
                path: [0],
                halfMoves: 1,
                hasContinuation: true,
              },
              {
                boardState: getBoardState(beforeQh5Fen),
                parent: 1,
                san: "e5",
                path: [0, 0],
                halfMoves: 2,
                hasContinuation: true,
              },
              {
                boardState: "after-nf3",
                parent: 2,
                san: "Nf3",
                path: [0, 0, 0],
                halfMoves: 3,
                hasContinuation: false,
              },
              {
                boardState: "after-bc4",
                parent: 2,
                san: "Bc4",
                path: [0, 0, 1],
                halfMoves: 3,
                hasContinuation: false,
              },
            ],
          },
        ],
      },
    ],
  };
  atoms.set(fileWorkspaceAtom, ws);
  atoms.set(sessionsAtom, []);
  mocks.readRepertoireIndex.mockReturnValue(snapshot);

  await renderReport();
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  // Mainline-end FEN count is 4 (root + 3 moves), even though board cursor is at [0].
  expect(mocks.getOpeningFromFens).toHaveBeenCalledTimes(1);
  expect(mocks.getOpeningFromFens.mock.calls[0][0]).toHaveLength(4);
  expect(host.querySelector('[data-testid="report-opening"]')?.textContent).toBe(
    "Board.Analysis.Report.Opening:King's Pawn Game",
  );

  // Clicking the novelty focuses its before-position ([0, 0], playedSan "Qh5", betterSan "Nf3").
  const noveltyBtn = host.querySelector<HTMLButtonElement>('[data-testid="report-novelty"]')!;
  expect(noveltyBtn.textContent).toBe("Board.Analysis.Report.Novelty:2. Qh5");
  await act(async () => noveltyBtn.click());
  expect(store.getState().position).toEqual([0, 0]);
  expect(atoms.get(reviewFocusFamily("tab-1"))).toEqual({
    documentId: store.getState().documentId,
    path: [0, 0],
    fen: beforeQh5Fen,
    summaryCreatedAt: null,
    playedSan: "Qh5",
    betterSan: "Nf3",
  });

  // Clicking the repertoire deviation focuses before-path with first repertoire SAN as betterSan.
  const devBtn = host.querySelector<HTMLButtonElement>('[data-testid="report-repertoire-note"]')!;
  expect(devBtn.getAttribute("data-repertoire-kind")).toBe("deviation");
  expect(devBtn.textContent).toBe("Board.Analysis.Report.RepertoireLeft:2:Qh5:Nf3, Bc4:White Rep");
  // Novelty and repertoire notes follow the notation setting.
  await act(async () => atoms.set(moveNotationTypeAtom, "symbols"));
  expect(noveltyBtn.textContent).toBe("Board.Analysis.Report.Novelty:2. ♕h5");
  expect(devBtn.textContent).toBe("Board.Analysis.Report.RepertoireLeft:2:♕h5:♘f3, ♗c4:White Rep");
  await act(async () => atoms.set(moveNotationTypeAtom, "english"));
  await act(async () => store.getState().goToStart());
  await act(async () => devBtn.click());
  expect(store.getState().position).toEqual([0, 0]);
  expect(atoms.get(reviewFocusFamily("tab-1"))).toEqual({
    documentId: store.getState().documentId,
    path: [0, 0],
    fen: beforeQh5Fen,
    summaryCreatedAt: null,
    playedSan: "Qh5",
    betterSan: "Nf3",
  });

  // Followed repertoire link focuses before-path with playedSan and betterSan null.
  await act(async () => {
    store.setState((state) => {
      const e4 = state.root.children[0];
      const e5 = e4.children[0];
      const qh5 = e5.children[0];
      return {
        root: {
          ...state.root,
          children: [{ ...e4, children: [{ ...e5, children: [{ ...qh5, san: "Nf3" }] }] }],
        },
      };
    });
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  const followedBtn = host.querySelector<HTMLButtonElement>(
    '[data-testid="report-repertoire-note"]',
  )!;
  expect(followedBtn.getAttribute("data-repertoire-kind")).toBe("followed");
  expect(followedBtn.textContent).toBe("Board.Analysis.Report.RepertoireFollowed:2");
  await act(async () => store.getState().goToStart());
  await act(async () => followedBtn.click());
  expect(store.getState().position).toEqual([0, 0]);
  expect(atoms.get(reviewFocusFamily("tab-1"))).toEqual({
    documentId: store.getState().documentId,
    path: [0, 0],
    fen: beforeQh5Fen,
    summaryCreatedAt: null,
    playedSan: "Nf3",
    betterSan: null,
  });

  // Partial index hides deviation/followed and shows the muted incomplete-index line.
  mocks.readRepertoireIndex.mockReturnValue({
    ...snapshot,
    partial: true,
    partialReason: "bound-reached",
  });
  await act(async () => {
    atoms.set(fileWorkspaceAtom, { id: { id: "ws-2" }, kind: "fileWorkspace" });
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  const partialEl = host.querySelector('[data-testid="report-repertoire-note"]')!;
  expect(partialEl.getAttribute("data-repertoire-kind")).toBe("partial");
  expect(partialEl.textContent).toBe("Board.Analysis.Report.RepertoireIncomplete");

  // Non-text opening answer + no novelty + no repertoire => opening block omitted completely.
  openingNameCache.clear();
  mocks.getOpeningFromFens.mockResolvedValue([]);
  mocks.readRepertoireIndex.mockReturnValue(null);
  await act(async () => {
    store.setState((state) => {
      const e4 = state.root.children[0];
      const e5 = e4.children[0];
      const nf3 = e5.children[0];
      return {
        root: {
          ...state.root,
          children: [{ ...e4, children: [{ ...e5, children: [{ ...nf3, nags: [] }] }] }],
        },
      };
    });
    atoms.set(fileWorkspaceAtom, null);
  });
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(host.querySelector('[data-testid="report-opening-block"]')).toBeNull();
});

test("O7 Explain action is hidden without a connection, and when available focuses the moment, posts the request and shows the Coach tab", async () => {
  // 1. e4! e5 2. Qh5?! Nc6 3. Bc4 Nf6?? 4. Qxf7#
  seedScholarsMateMoments();
  // Mark 1. e4 as Good (!) so we verify Explain is NOT rendered for positive marks.
  store.setState((state) => {
    const e4 = state.root.children[0];
    return {
      root: {
        ...state.root,
        children: [{ ...e4, nags: [1] }],
      },
    };
  });

  // Without a connection (`assistantAvailableAtom` false): no Explain button anywhere.
  await renderReport();
  expect(atoms.get(assistantAvailableAtom)).toBe(false);
  const explainButtons = () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].filter(
      (b) => b.textContent === "Board.Analysis.Report.Explain",
    );
  expect(explainButtons()).toHaveLength(0);

  // Enable Coach + connection so `assistantAvailableAtom` becomes true.
  mocks.coachAvailable.mockResolvedValue(true);
  mocks.coachConnectionHandles.mockResolvedValue(["conn-1"]);
  // Fresh atom store so `coachAvailableAtom` reads the mocked true value.
  atoms = createAtomStore();
  // These tests read moves in English SAN; the notation setting has its own tests.
  atoms.set(moveNotationTypeAtom, "english");
  atoms.set(tabFamily("tab-1"), "report");
  atoms.get(coachEnabledAtom);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => {
    await atoms.set(refreshAssistantAvailabilityAtom);
  });
  expect(atoms.get(assistantAvailableAtom)).toBe(true);

  await renderReport();

  const rows = [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  expect(rows).toHaveLength(3);
  // Row 0 is 1. e4! -> no Explain button; Row 1 (2. Qh5?!) and Row 2 (3... Nf6??) each have one.
  expect(
    [...rows[0].querySelectorAll("button")].filter(
      (b) => b.textContent === "Board.Analysis.Report.Explain",
    ),
  ).toHaveLength(0);
  expect(explainButtons()).toHaveLength(2);

  // Click Explain on 3... Nf6?? (row 2): focuses before-path [0,0,0,0,0], sets request, opens Coach tab.
  const nf6BeforeFen =
    store.getState().root.children[0].children[0].children[0].children[0].children[0].fen;
  const nf6ExplainBtn = [...rows[2].querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Board.Analysis.Report.Explain",
  )!;
  await act(async () => nf6ExplainBtn.click());

  expect(store.getState().position).toEqual([0, 0, 0, 0, 0]);
  expect(atoms.get(reviewFocusFamily("tab-1"))).toEqual({
    documentId: store.getState().documentId,
    path: [0, 0, 0, 0, 0],
    fen: nf6BeforeFen,
    summaryCreatedAt: store.getState().report.summary?.createdAt ?? null,
    playedSan: "Nf6",
    betterSan: "g6",
  });
  const firstRequest = atoms.get(coachExplainRequestFamily("tab-1"));
  expect(firstRequest).not.toBeNull();
  expect(firstRequest!.documentId).toBe(store.getState().documentId);
  expect(firstRequest!.fen).toBe(nf6BeforeFen);
  expect(firstRequest!.question).toContain("Board.Analysis.Report.ExplainQuestion.PlayedWithKind");
  expect(firstRequest!.question).toContain("3... Nf6??");
  expect(firstRequest!.question).toContain("Board.Analysis.Report.MistakeKind.AllowsMate");
  expect(firstRequest!.question).toContain("Board.Analysis.Report.ExplainQuestion.AskWithBetter");
  expect(firstRequest!.question).toContain("g6 4. Qf3");
  expect(firstRequest!.question.length).toBeLessThan(4000);
  // The Coach question stays English SAN whatever notation the screen shows.
  await act(async () => atoms.set(moveNotationTypeAtom, "symbols"));
  await act(async () => nf6ExplainBtn.click());
  const symbolsRequest = atoms.get(coachExplainRequestFamily("tab-1"));
  expect(symbolsRequest!.id).not.toBe(firstRequest!.id);
  expect(symbolsRequest!.question).toContain("3... Nf6??");
  expect(symbolsRequest!.question).toContain("g6 4. Qf3");
  expect(symbolsRequest!.question).not.toContain("♘");
  await act(async () => atoms.set(moveNotationTypeAtom, "english"));
  expect(atoms.get(tabFamily("tab-1"))).toBe("coach");

  // A second Explain click replaces the previous request with a new unique id.
  const qh5ExplainBtn = [...rows[1].querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Board.Analysis.Report.Explain",
  )!;
  await act(async () => qh5ExplainBtn.click());
  const secondRequest = atoms.get(coachExplainRequestFamily("tab-1"));
  expect(secondRequest).not.toBeNull();
  expect(secondRequest!.id).not.toBe(firstRequest!.id);
  expect(secondRequest!.question).toContain("2. Qh5?!");
  expect(store.getState().position).toEqual([0, 0]);
});

test("O7 buildExplainQuestion handles missing mistakeKind, empty betterLine, missing evals, and formatted evals", () => {
  const t = mocks.t as unknown as TFunction;
  const baseItem: KeyMomentItem = {
    path: [0, 0, 0],
    mainlineIndex: 3,
    halfMoves: 3,
    san: "Qh5",
    color: "white",
    before: null,
    after: null,
    engineMark: "?!",
    playerMark: null,
    isOpponent: false,
    replyOutcome: null,
    beforePath: [0, 0],
    beforeFen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
    mistakeKind: null,
    betterLine: [],
    betterChildPath: null,
    isTurningPoint: false,
    inTimeTrouble: false,
    onlyThroughInaccuracy: false,
    reviewMarkStands: false,
  };

  // No mistakeKind, empty betterLine, missing before/after evals -> Played + Ask + "–" placeholders.
  const minimal = buildExplainQuestion(t, baseItem);
  expect(minimal).toContain("Board.Analysis.Report.ExplainQuestion.Played:");
  expect(minimal).not.toContain("Board.Analysis.Report.ExplainQuestion.PlayedWithKind");
  expect(minimal).toContain("2. Qh5?!");
  expect(minimal).toContain(":–:–");
  expect(minimal).toMatch(/Board\.Analysis\.Report\.ExplainQuestion\.Ask$/);
  expect(minimal).not.toContain("Board.Analysis.Report.ExplainQuestion.AskWithBetter");

  // Present evals, mistakeKind, and betterLine -> formatted formatScore strings + PlayedWithKind + AskWithBetter.
  const beforeScore = cp(-50);
  const afterScore: Score = { value: { type: "mate", value: 1 }, wdl: null };
  const full = buildExplainQuestion(t, {
    ...baseItem,
    before: beforeScore,
    after: afterScore,
    mistakeKind: "allowsMate",
    betterLine: ["Nf3", "Nc6"],
  });
  expect(full).toContain("Board.Analysis.Report.ExplainQuestion.PlayedWithKind:");
  expect(full).toContain("Board.Analysis.Report.MistakeKind.AllowsMate");
  expect(full).toContain(formatScore(beforeScore.value));
  expect(full).toContain(formatScore(afterScore.value));
  expect(full).toContain("Board.Analysis.Report.ExplainQuestion.AskWithBetter:Nf3 Nc6");
});

test("G4 Review panel Note action opens game note request with prefilled takeaway and leaves tree and dirty state untouched", async () => {
  // Non-standard Black-to-move start position at move 15: 15... Bd7?! 16. a3!
  const blackAt15 = "r1bq1rk1/pp2bppp/2n1pn2/2pp4/3P4/2PBPN2/PP1N1PPP/R1BQ1RK1 b - - 3 15";
  store.getState().setFen(blackAt15);
  store.getState().makeMoves({ payload: ["Bd7", "a3"], mainline: true });
  const fp = reportRootFingerprint(store.getState().root.fen, getMainLine(store.getState().root));
  store.setState((state) => {
    const bd7 = state.root.children[0];
    const a3 = bd7.children[0];
    return {
      dirty: false,
      root: {
        ...state.root,
        score: cp(10),
        children: [
          {
            ...bd7,
            nags: [6],
            score: cp(80),
            children: [
              {
                ...a3,
                nags: [1],
                score: cp(90),
              },
            ],
          },
        ],
      },
      report: {
        ...state.report,
        summary: {
          fingerprint: fp,
          engine: "Stockfish 17",
          goMode: { t: "Time" as const, c: 500 },
          novelty: "notRequested" as const,
          createdAt: Date.UTC(2026, 10, 22, 10, 0, 0),
          missingEvaluations: 0,
          facts: [{ mainlineIndex: 1, kind: "decisive" as const, betterLine: ["c4", "Bc2"] }],
        },
      },
    };
  });
  store.getState().goToStart();
  const rootBefore = store.getState().root;
  const posBefore = [...store.getState().position];

  await renderReport();

  const noteButtons = [
    ...host.querySelectorAll<HTMLButtonElement>('[data-testid="report-key-moment-note"]'),
  ];
  expect(noteButtons).toHaveLength(2);

  // First move of the game (15... Bd7?!, path [0]) with better move c4.
  await act(async () => noteButtons[0].click());
  const firstReq = atoms.get(gameNoteRequestFamily("tab-1"));
  expect(firstReq).not.toBeNull();
  expect(firstReq!.takeaway).toEqual({
    path: [0],
    moveSan: "Bd7",
    beforeFen: rootBefore.fen,
    reviewBetterSan: "c4",
  });
  expect(store.getState().root).toBe(rootBefore);
  expect(store.getState().position).toEqual(posBefore);
  expect(store.getState().dirty).toBe(false);

  // Second move (16. a3!, path [0, 0]) without a better move.
  await act(async () => noteButtons[1].click());
  const secondReq = atoms.get(gameNoteRequestFamily("tab-1"));
  expect(secondReq).not.toBeNull();
  expect(secondReq!.id).not.toBe(firstReq!.id);
  expect(secondReq!.takeaway).toEqual({
    path: [0, 0],
    moveSan: "a3",
    beforeFen: rootBefore.children[0].fen,
    reviewBetterSan: null,
  });
  expect(store.getState().dirty).toBe(false);

  // Non-analysis tab hides the Note button via the shared visibility predicate (G3).
  await act(async () => {
    atoms.set(tabsAtom, [
      { value: "tab-1", name: "Play", type: "play", gameOrigin: { kind: "none" } },
    ]);
  });
  expect(host.querySelectorAll('[data-testid="report-key-moment-note"]')).toHaveLength(0);
});

test("G4 buildKeyMomentNoteText formats played and better move with real en-US strings", async () => {
  const { default: enUS } = await import("@/translation/en-US.json");
  const i18n = createInstance();
  await i18n.init({
    lng: "en-US",
    fallbackLng: false,
    keySeparator: false,
    nsSeparator: false,
    resources: { "en-US": enUS },
  });
  expect(buildKeyMomentNoteText(i18n.t, "2. Qh5", "Nf3")).toBe("Played 2. Qh5; better was Nf3.");
  expect(buildKeyMomentNoteText(i18n.t, "3... Nf6", null)).toBe("Played 3... Nf6.");
});

async function enableCoachConnection() {
  mocks.coachAvailable.mockResolvedValue(true);
  mocks.coachConnectionHandles.mockResolvedValue(["conn-1"]);
  atoms.set(tabFamily("tab-1"), "report");
  atoms.get(coachEnabledAtom);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  await act(async () => {
    await atoms.set(refreshAssistantAvailabilityAtom);
  });
}

function scholarsMateDerivedReport(): DerivedReport {
  return {
    evaluations: [
      { score: cp(20), depth: 18 },
      { score: cp(25), depth: 18 },
      { score: cp(30), depth: 18 },
      { score: cp(-60), depth: 18 },
      { score: cp(-40), depth: 18 },
      { score: cp(-50), depth: 18 },
      { score: { value: { type: "mate", value: 1 }, wdl: null }, depth: 18 },
      { score: null, depth: null },
    ],
    marks: [null, null, null, "?!", null, null, "??", null],
    facts: [
      { mainlineIndex: 3, kind: "decisive", betterLine: ["Nf3", "Nc6"] },
      { mainlineIndex: 6, kind: "allowsMate", betterLine: ["g6", "Qf3"] },
    ],
    missingEvaluations: 0,
  };
}

test.each(["applyReport", "showStoredReview"] as const)(
  "F3/F5 gap: %s with mode 'none' lists engine key moments, counts, chart map and jump without touching node nags",
  async (method) => {
    store
      .getState()
      .makeMoves({ payload: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"], mainline: true });
    store.getState().goToStart();
    const fingerprint = reportRootFingerprint(
      store.getState().root.fen,
      getMainLine(store.getState().root),
    );
    const derived = scholarsMateDerivedReport();

    let applied = false;
    if (method === "applyReport") {
      const positions: ReportPosition[] = derived.evaluations.map((entry, idx) => ({
        best:
          entry.score && entry.score.value.type !== "dtz"
            ? [
                {
                  depth: entry.depth ?? 18,
                  multipv: 1,
                  nodes: 1000n,
                  nps: 1000n,
                  score: { value: entry.score.value, wdl: entry.score.wdl },
                  sanMoves: [],
                  uciMoves: idx === 2 ? ["g1f3", "b8c6"] : idx === 5 ? ["g7g6", "h5f3"] : [],
                },
              ]
            : [],
        terminal: idx === 7 ? "checkmate" : null,
        isSacrifice: false,
      }));
      store.getState().setReportOperationId("op-1");
      applied = store.getState().applyReport(
        { positions, novelty: { kind: "notRequested" } },
        {
          operationId: "op-1",
          fingerprint,
          engine: "Stockfish 17",
          goMode: { t: "Time", c: 500 },
          marks: "none",
          lines: false,
          createdAt: Date.UTC(2026, 10, 20),
        },
      );
    } else {
      applied = store.getState().showStoredReview(derived, {
        fingerprint,
        engine: "Stockfish 17",
        goMode: { t: "Time", c: 500 },
        marks: "none",
        lines: false,
        createdAt: Date.UTC(2026, 10, 20),
      });
    }
    expect(applied).toBe(true);

    // Every mainline node's nags remain empty.
    let cursor = store.getState().root;
    while (cursor.children.length > 0) {
      cursor = cursor.children[0];
      expect(cursor.nags).toEqual([]);
    }

    await renderReport();

    const rows = [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("2. Qh5?!");
    expect(rows[1].textContent).toContain("3... Nf6??");
    // Unmarked game -> no judgement labels.
    expect(host.querySelectorAll('[data-testid="report-key-moment-judgements"]')).toHaveLength(0);

    // Chart receives the exact key-moment map.
    expect(mocks.chartProps?.momentMarks).toEqual(
      new Map<number, MomentAnnotation>([
        [3, "?!"],
        [6, "??"],
      ]),
    );

    // Scoreboard counts reflect engine marks and jump works despite empty nags.
    const whiteJump = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Board.Analysis.NextAnnotationByWhite"]',
    )!;
    expect(whiteJump.textContent).toBe("1");
    await act(async () => whiteJump.click());
    expect(store.getState().position).toEqual([0, 0, 0]);

    const blackJump = host.querySelector<HTMLButtonElement>(
      'button[aria-label="Board.Analysis.NextAnnotationByBlack"]',
    )!;
    expect(blackJump.textContent).toBe("1");
    await act(async () => blackJump.click());
    expect(store.getState().position).toEqual([0, 0, 0, 0, 0, 0]);
  },
);

test("F3/F4/F5: empty judgement [] with a game's ? of unknown origin labels the row 'Game', offers Explain, and shows 0 engine counts", async () => {
  await enableCoachConnection();
  store.getState().makeMoves({ payload: ["e4", "e5"], mainline: true });
  store.setState((state) => {
    const e4 = state.root.children[0];
    const e5 = e4.children[0];
    const updatedRoot = {
      ...state.root,
      score: cp(20),
      children: [{ ...e4, nags: [2], score: cp(20), children: [{ ...e5, score: cp(20) }] }],
    };
    return {
      root: updatedRoot,
      report: {
        ...state.report,
        summary: {
          engine: "Stockfish 17",
          goMode: { t: "Time" as const, c: 500 },
          createdAt: Date.UTC(2026, 10, 27),
          missingEvaluations: 0,
          novelty: "notRequested" as const,
          fingerprint: reportRootFingerprint(updatedRoot.fen, getMainLine(updatedRoot)),
          judgement: [],
        },
      },
    };
  });

  await renderReport();

  const rows = [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  expect(rows).toHaveLength(1);
  expect(
    rows[0].querySelector('[data-testid="report-key-moment-judgements"]')?.textContent,
  ).toContain("Board.Analysis.Report.JudgementGame?");
  expect(
    rows[0].querySelector('[data-testid="report-key-moment-judgements"]')?.textContent,
  ).toContain("Board.Analysis.Report.JudgementEngineBoard.Analysis.Report.NoMark");
  // Explain is offered and sends variant (4), naming the ? as the game's: nothing shows the
  // player set it (d-20261221-08).
  const explainBtn = [...rows[0].querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Board.Analysis.Report.Explain",
  )!;
  expect(explainBtn).toBeDefined();
  await act(async () => explainBtn.click());
  expect(atoms.get(coachExplainRequestFamily("tab-1"))?.question).toContain(
    "Board.Analysis.Report.ExplainQuestion.GameOnlyMistake",
  );

  // Scoreboard counts are all 0 (no clickable jump buttons).
  expect(
    host.querySelectorAll('button[aria-label="Board.Analysis.NextAnnotationByWhite"]'),
  ).toHaveLength(0);
  expect(
    host.querySelectorAll('button[aria-label="Board.Analysis.NextAnnotationByBlack"]'),
  ).toHaveLength(0);
});

test("F3/F4/F5: earlier build's current summary (no judgement field) uses stand-in with one mark, no labels/reply, today's Explain, facts, and notation counts", async () => {
  await enableCoachConnection();
  atoms.set(ownGamesIdentityAtom, { names: ["Alice"], sources: [], excluded: [] });
  store
    .getState()
    .makeMoves({ payload: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"], mainline: true });
  store.setState((state) => {
    const e4 = state.root.children[0];
    const e5 = e4.children[0];
    const qh5 = e5.children[0];
    const nc6 = qh5.children[0];
    const bc4 = nc6.children[0];
    const nf6 = bc4.children[0];
    const qxf7 = nf6.children[0];
    const updatedRoot = {
      ...state.root,
      score: cp(20),
      children: [
        {
          ...e4,
          score: cp(20),
          children: [
            {
              ...e5,
              score: cp(25),
              children: [
                {
                  ...qh5,
                  nags: [6],
                  reportMark: 6,
                  score: cp(-60),
                  children: [
                    {
                      ...nc6,
                      score: cp(-40),
                      children: [
                        {
                          ...bc4,
                          score: cp(-50),
                          children: [
                            {
                              ...nf6,
                              nags: [4],
                              reportMark: 4,
                              score: { value: { type: "mate" as const, value: 1 }, wdl: null },
                              children: [{ ...qxf7, score: null }],
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    return {
      headers: { ...state.headers, white: "Alice", black: "Bob" },
      root: updatedRoot,
      report: {
        ...state.report,
        summary: {
          engine: "Stockfish 17",
          goMode: { t: "Time" as const, c: 500 },
          createdAt: Date.UTC(2026, 10, 27),
          missingEvaluations: 0,
          novelty: "notRequested" as const,
          fingerprint: reportRootFingerprint(updatedRoot.fen, getMainLine(updatedRoot)),
          facts: [
            { mainlineIndex: 3, kind: "decisive" as const, betterLine: ["Nf3", "Nc6"] },
            { mainlineIndex: 6, kind: "allowsMate" as const, betterLine: ["g6", "Qf3"] },
          ],
        },
      },
    };
  });

  await renderReport();

  const rows = [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  expect(rows).toHaveLength(2);
  expect(rows[0].textContent).toContain("2. Qh5?!");
  expect(rows[0].textContent).toContain("Board.Analysis.Report.MistakeKind.Decisive");
  expect(rows[1].textContent).toContain("3... Nf6??");
  expect(rows[1].textContent).toContain("Board.Analysis.Report.MistakeKind.AllowsMate");
  // No judgement labels and no reply statement on earlier build's summary.
  expect(host.querySelectorAll('[data-testid="report-key-moment-judgements"]')).toHaveLength(0);
  expect(host.querySelectorAll('[data-testid="report-key-moment-reply"]')).toHaveLength(0);
  // Opponent tag still appears because userSide is White.
  expect(rows[1].querySelector('[data-testid="report-key-moment-opponent"]')).not.toBeNull();

  // Explain uses today's PlayedWithKind question (not the new opponent variant).
  const explainBtn = [...rows[1].querySelectorAll<HTMLButtonElement>("button")].find(
    (b) => b.textContent === "Board.Analysis.Report.Explain",
  )!;
  await act(async () => explainBtn.click());
  expect(atoms.get(coachExplainRequestFamily("tab-1"))?.question).toContain(
    "Board.Analysis.Report.ExplainQuestion.PlayedWithKind",
  );

  // Scoreboard counts come from notation as today.
  expect(
    host.querySelector('button[aria-label="Board.Analysis.NextAnnotationByWhite"]')?.textContent,
  ).toBe("1");
  expect(
    host.querySelector('button[aria-label="Board.Analysis.NextAnnotationByBlack"]')?.textContent,
  ).toBe("1");
});

test("F4: opponent checkmating reply says punished, missed reply says missed, and opponent ?!/! hides Explain", async () => {
  await enableCoachConnection();
  atoms.set(ownGamesIdentityAtom, { names: ["Alice"], sources: [], excluded: [] });
  // 1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6?? 4. Qxf7#
  store
    .getState()
    .makeMoves({ payload: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"], mainline: true });
  store.setState((state) => {
    const e4 = state.root.children[0];
    const e5 = e4.children[0];
    const qh5 = e5.children[0];
    const nc6 = qh5.children[0];
    const bc4 = nc6.children[0];
    const nf6 = bc4.children[0];
    const qxf7 = nf6.children[0];
    const updatedRoot = {
      ...state.root,
      score: cp(20),
      children: [
        {
          ...e4,
          score: cp(20),
          children: [
            {
              ...e5,
              nags: [1], // Opponent move: the game marks ! (origin unknown) while the engine marked ?! -> key moment via the game's !, Explain NOT offered!
              score: cp(25),
              children: [
                {
                  ...qh5,
                  nags: [2], // User move: the game marks ? (origin unknown) while the engine marked ?! -> differing labels
                  score: cp(-60),
                  children: [
                    {
                      ...nc6,
                      score: cp(200), // Opponent mistake ?; White's reply 3. Bc4 marked ? by engine -> missed!
                      children: [
                        {
                          ...bc4,
                          score: cp(-50),
                          children: [
                            {
                              ...nf6,
                              score: { value: { type: "mate" as const, value: 1 }, wdl: null },
                              children: [{ ...qxf7, score: null }], // Checkmate reply -> punished!
                            },
                          ],
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    return {
      headers: { ...state.headers, white: "Alice", black: "Bob" },
      root: updatedRoot,
      report: {
        ...state.report,
        summary: {
          engine: "Stockfish 17",
          goMode: { t: "Time" as const, c: 500 },
          createdAt: Date.UTC(2026, 10, 27),
          missingEvaluations: 0,
          novelty: "notRequested" as const,
          fingerprint: reportRootFingerprint(updatedRoot.fen, getMainLine(updatedRoot)),
          judgement: [
            { mainlineIndex: 2, mark: "?!" as const },
            { mainlineIndex: 3, mark: "?!" as const },
            { mainlineIndex: 4, mark: "?" as const },
            { mainlineIndex: 5, mark: "?" as const },
            { mainlineIndex: 6, mark: "??" as const },
          ],
        },
      },
    };
  });

  await renderReport();

  const rows = [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  // Rows: 1...e5 (game !, engine ?!), 2.Qh5 (game ?, engine ?!), 2...Nc6 (engine ?, reply 3.Bc4 ?), 3.Bc4 (engine ?), 3...Nf6 (engine ??, reply 4.Qxf7#).
  expect(rows).toHaveLength(5);

  // Row 0: 1...e5 opponent row with engine ?! and game ! -> Opponent tag, differing marks, NO reply, NO Explain.
  expect(rows[0].querySelector('[data-testid="report-key-moment-opponent"]')).not.toBeNull();
  expect(rows[0].querySelector('[data-testid="report-key-moment-reply"]')).toBeNull();
  expect(
    [...rows[0].querySelectorAll("button")].filter(
      (b) => b.textContent === "Board.Analysis.Report.Explain",
    ),
  ).toHaveLength(0);

  // Row 2: 2...Nc6 opponent ? followed by White's ? -> "You missed it".
  expect(rows[2].querySelector('[data-testid="report-key-moment-reply"]')?.textContent).toBe(
    "Board.Analysis.Report.ReplyMissed",
  );

  // Row 4: 3...Nf6 opponent ?? followed by 4.Qxf7# (null score checkmate) -> "You punished it".
  expect(rows[4].querySelector('[data-testid="report-key-moment-reply"]')?.textContent).toBe(
    "Board.Analysis.Report.ReplyPunished",
  );
});

test("F4: buildExplainQuestion selects the four new variants in fixed order when hasCurrentJudgement is true", () => {
  const t = mocks.t as unknown as TFunction;
  const base: KeyMomentItem = {
    path: [0, 0, 0],
    mainlineIndex: 3,
    halfMoves: 3,
    san: "Qh5",
    color: "white",
    before: cp(20),
    after: cp(-60),
    engineMark: null,
    playerMark: null,
    isOpponent: false,
    replyOutcome: null,
    beforePath: [0, 0],
    beforeFen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
    mistakeKind: null,
    betterLine: ["Nf3"],
    betterChildPath: null,
    isTurningPoint: false,
    inTimeTrouble: false,
    onlyThroughInaccuracy: false,
    reviewMarkStands: false,
  };

  // (1) Opponent row whose engine's mark is ? or ?? (whatever the player's mark).
  const v1 = buildExplainQuestion(
    t,
    { ...base, isOpponent: true, engineMark: "??", playerMark: "!" },
    true,
  );
  expect(v1).toContain("Board.Analysis.Report.ExplainQuestion.OpponentEngineMistake:2. Qh5:");
  expect(v1).not.toContain("2. Qh5??");

  // (2) Opponent row whose engine's mark is not ?/?? while player marked ?/??.
  const v2 = buildExplainQuestion(
    t,
    { ...base, isOpponent: true, engineMark: null, playerMark: "?", markOrigin: "player" },
    true,
  );
  expect(v2).toContain("Board.Analysis.Report.ExplainQuestion.OpponentPlayerMistake:2. Qh5:");
  expect(v2).toContain(":?:Board.Analysis.Report.NoMark");

  // (3) User/unknown move where player set a mark differing from engine's mistake mark.
  const v3 = buildExplainQuestion(
    t,
    { ...base, isOpponent: false, engineMark: "?!", playerMark: "!", markOrigin: "player" },
    true,
  );
  expect(v3).toContain("Board.Analysis.Report.ExplainQuestion.DisagreedEngineMistake:2. Qh5:");
  expect(v3).toContain(":!:?!");
  expect(v3).toContain("Board.Analysis.Report.ExplainQuestion.AskWithBetter:Nf3");

  // (4) User/unknown move where player marked a mistake and engine sees none.
  const v4 = buildExplainQuestion(
    t,
    { ...base, isOpponent: false, engineMark: null, playerMark: "?", markOrigin: "player" },
    true,
  );
  expect(v4).toContain("Board.Analysis.Report.ExplainQuestion.PlayerOnlyMistake:2. Qh5:");
  expect(v4).toContain(":?:Board.Analysis.Report.NoMark");

  // A review mark the player changed is the player's too.
  const changed = buildExplainQuestion(
    t,
    { ...base, isOpponent: false, engineMark: "?!", playerMark: "!", override: "changed" },
    true,
  );
  expect(changed).toContain("Board.Analysis.Report.ExplainQuestion.DisagreedEngineMistake:");

  // (2) to (4) with a mark of unknown origin (an import, an earlier review saved into the game):
  // the question names the mark as the game's, never "I marked" (d-20261221-08).
  for (const markOrigin of ["unknown", undefined] as const) {
    const u2 = buildExplainQuestion(
      t,
      { ...base, isOpponent: true, engineMark: null, playerMark: "?", markOrigin },
      true,
    );
    expect(u2).toContain("Board.Analysis.Report.ExplainQuestion.OpponentGameMistake:2. Qh5:");
    expect(u2).toContain(":?:Board.Analysis.Report.NoMark");
    const u3 = buildExplainQuestion(
      t,
      { ...base, isOpponent: false, engineMark: "?!", playerMark: "!", markOrigin },
      true,
    );
    expect(u3).toContain("Board.Analysis.Report.ExplainQuestion.GameMarkEngineMistake:2. Qh5:");
    expect(u3).toContain(":!:?!");
    expect(u3).toContain("Board.Analysis.Report.ExplainQuestion.AskWithBetter:Nf3");
    const u4 = buildExplainQuestion(
      t,
      { ...base, isOpponent: false, engineMark: null, playerMark: "?", markOrigin },
      true,
    );
    expect(u4).toContain("Board.Analysis.Report.ExplainQuestion.GameOnlyMistake:2. Qh5:");
    expect(u4).toContain(":?:Board.Analysis.Report.NoMark");
  }

  // Fallback: agreeing marks -> today's question.
  const fallback = buildExplainQuestion(
    t,
    { ...base, isOpponent: false, engineMark: "?", playerMark: "?" },
    true,
  );
  expect(fallback).toContain("Board.Analysis.Report.ExplainQuestion.Played:2. Qh5?:");
});

test("F4 empty states: no review names NoMomentsNoReview; current empty review names NoMomentsNoneFound", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5"], mainline: true });
  await renderReport();

  expect(host.querySelector('[data-testid="report-key-moments-empty"]')?.textContent).toBe(
    "Board.Analysis.Report.NoMomentsNoReview",
  );
  // No side filter or walkthrough buttons when empty.
  expect(host.querySelector('input[type="radio"][value="white"]')).toBeNull();

  // Apply a current summary with empty judgement and no player marks.
  await act(async () => {
    store.setState((state) => ({
      report: {
        ...state.report,
        summary: {
          engine: "Stockfish 17",
          goMode: { t: "Time" as const, c: 500 },
          createdAt: Date.UTC(2026, 10, 27),
          missingEvaluations: 0,
          novelty: "notRequested" as const,
          fingerprint: reportRootFingerprint(state.root.fen, getMainLine(state.root)),
          judgement: [],
        },
      },
    }));
  });

  expect(host.querySelector('[data-testid="report-key-moments-empty"]')?.textContent).toBe(
    "Board.Analysis.Report.NoMomentsNoneFound",
  );
  expect(host.querySelector('input[type="radio"][value="white"]')).toBeNull();
});

test("F3/D3: unmatched player names with board turned to Black tag no row Opponent and still list White's inaccuracies", async () => {
  atoms.set(ownGamesIdentityAtom, { names: ["UnrelatedPlayer"], sources: [], excluded: [] });
  store.getState().makeMoves({ payload: ["e4", "e5", "Qh5"], mainline: true });
  store.setState((state) => ({
    headers: { ...state.headers, white: "Weiss", black: "Schwarz", orientation: "black" as const },
    report: {
      ...state.report,
      summary: {
        engine: "Stockfish 17",
        goMode: { t: "Time" as const, c: 500 },
        createdAt: Date.UTC(2026, 10, 27),
        missingEvaluations: 0,
        novelty: "notRequested" as const,
        fingerprint: reportRootFingerprint(state.root.fen, getMainLine(state.root)),
        judgement: [{ mainlineIndex: 3, mark: "?!" as const }],
      },
    },
  }));

  await renderReport();

  const rows = [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain("2. Qh5?!");
  expect(rows[0].querySelector('[data-testid="report-key-moment-opponent"]')).toBeNull();
});

test("buildKeyMomentItems treats a promoted report line as the played move, not the better move", () => {
  store.getState().makeMoves({ payload: ["d4"], mainline: true });
  store.getState().goToStart();
  store.getState().makeMoves({ payload: ["Nf3"] });
  store.setState((state) => {
    const [d4, nf3] = state.root.children;
    return {
      root: {
        ...state.root,
        score: cp(20),
        children: [
          { ...d4, reportLine: true, score: cp(-500), nags: [4] },
          { ...nf3, reportLine: true },
        ],
      },
    };
  });

  const rootNode = store.getState().root;
  const judgements = resolveMainlineJudgements({ root: rootNode, summary: null, userSide: null });
  const items = buildKeyMomentItems({
    root: rootNode,
    judgements,
    facts: undefined,
    gameSummary: null,
    timeUsage: { moves: [], showTimeStrip: false },
  });
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({ san: "d4", betterLine: ["Nf3"] });

  const withoutSibling = { ...rootNode, children: [rootNode.children[0]] };
  const itemsNoSibling = buildKeyMomentItems({
    root: withoutSibling,
    judgements: resolveMainlineJudgements({ root: withoutSibling, summary: null, userSide: null }),
    facts: undefined,
    gameSummary: null,
    timeUsage: { moves: [], showTimeStrip: false },
  });
  expect(itemsNoSibling[0].betterLine).toEqual([]);
});

test("F4/F5: current judgement Explain offering matrix, agreeing marks without labels, and game-mark-only chart marks", async () => {
  await enableCoachConnection();
  atoms.set(ownGamesIdentityAtom, { names: ["Alice"], sources: [], excluded: [] });
  // 12 plies: White (Alice) is user, Black (Bob) is opponent.
  store.getState().makeMoves({
    payload: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Nf3", "d6", "d3", "Be7", "O-O", "O-O"],
    mainline: true,
  });

  // Assign game marks by 1-based mainline index. They are written onto the tree without
  // `playerSetMark`, so their origin is unknown and Explain uses the "Game" variants:
  // 2 (1...e5, opp): !     | 5 (3.Bc4, user): ?    | 7 (4.Nf3, user): ?
  // 8 (4...d6, opp): ?     | 9 (5.d3, user): □     | 10 (5...Be7, opp): ??
  // 11 (6.O-O, user): ?
  const gameNagsByPly = new Map<number, number[]>([
    [2, [1]],
    [5, [2]],
    [7, [2]],
    [8, [2]],
    [9, [7]],
    [10, [4]],
    [11, [2]],
  ]);
  store.setState((state) => {
    const cloneWithScores = (node: typeof state.root, ply: number): typeof state.root => ({
      ...node,
      score: cp(10),
      nags: gameNagsByPly.get(ply) ?? [],
      children: node.children.map((child, idx) =>
        idx === 0 ? cloneWithScores(child, ply + 1) : child,
      ),
    });
    const updatedRoot = cloneWithScores(state.root, 0);
    return {
      headers: { ...state.headers, white: "Alice", black: "Bob" },
      root: updatedRoot,
      report: {
        ...state.report,
        summary: {
          engine: "Stockfish 17",
          goMode: { t: "Time" as const, c: 500 },
          createdAt: Date.UTC(2026, 10, 27),
          missingEvaluations: 0,
          novelty: "notRequested" as const,
          fingerprint: reportRootFingerprint(updatedRoot.fen, getMainLine(updatedRoot)),
          judgement: [
            { mainlineIndex: 1, mark: "!" as const }, // user engine ! only -> no Explain
            { mainlineIndex: 2, mark: "?!" as const }, // opp engine ?! + game ! -> no Explain
            { mainlineIndex: 3, mark: "?!" as const }, // user engine ?! only -> Explain
            { mainlineIndex: 4, mark: "?" as const }, // opp engine ? -> Explain
            { mainlineIndex: 6, mark: "??" as const }, // opp engine ?? -> Explain
            { mainlineIndex: 7, mark: "?" as const }, // user engine ? + game ? -> agree, no labels, Explain
            { mainlineIndex: 10, mark: "?!" as const }, // opp engine ?! + game ?? -> Explain (variant 2, Game)
            { mainlineIndex: 11, mark: "!" as const }, // user engine ! + game ? -> Explain (variant 4, Game)
          ],
        },
      },
    };
  });

  await renderReport();

  const rows = [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  expect(rows).toHaveLength(11);

  const findExplain = (row: HTMLLIElement) =>
    [...row.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Board.Analysis.Report.Explain",
    );

  // Row 0 (ply 1, 1. e4, user engine ! only): Explain NOT rendered.
  expect(rows[0].textContent).toContain("1. e4");
  expect(findExplain(rows[0])).toBeUndefined();

  // Row 1 (ply 2, 1... e5, opp engine ?! + game !): Explain NOT rendered.
  expect(rows[1].textContent).toContain("1... e5");
  expect(findExplain(rows[1])).toBeUndefined();

  // Row 2 (ply 3, 2. Qh5, user engine ?! only): Explain IS rendered.
  expect(rows[2].textContent).toContain("2. Qh5");
  expect(findExplain(rows[2])).toBeDefined();

  // Row 3 (ply 4, 2... Nc6, opp engine ?): Explain IS rendered.
  expect(rows[3].textContent).toContain("2... Nc6");
  expect(findExplain(rows[3])).toBeDefined();

  // Row 4 (ply 5, 3. Bc4, user game ? only): Explain IS rendered.
  expect(rows[4].textContent).toContain("3. Bc4");
  expect(findExplain(rows[4])).toBeDefined();

  // Row 5 (ply 6, 3... Nf6, opp engine ??): Explain IS rendered.
  expect(rows[5].textContent).toContain("3... Nf6");
  expect(findExplain(rows[5])).toBeDefined();

  // Row 6 (ply 7, 4. Nf3, user engine ? and game ? agree): one plain mark, NO judgement labels, Explain IS rendered.
  expect(rows[6].textContent).toContain("4. Nf3?");
  expect(rows[6].querySelector('[data-testid="report-key-moment-judgements"]')).toBeNull();
  expect(findExplain(rows[6])).toBeDefined();

  // Row 7 (ply 8, 4... d6, opp engine null + game ?): Explain IS rendered.
  expect(rows[7].textContent).toContain("4... d6");
  expect(findExplain(rows[7])).toBeDefined();

  // Row 8 (ply 9, 5. d3, user game □ only): Explain NOT rendered.
  expect(rows[8].textContent).toContain("5. d3");
  expect(findExplain(rows[8])).toBeUndefined();

  // Row 9 (ply 10, 5... Be7, opp engine ?! + game ??): Explain IS rendered and uses variant 2, Game.
  expect(rows[9].textContent).toContain("5... Be7");
  const oppDisagreeExplain = findExplain(rows[9]);
  expect(oppDisagreeExplain).toBeDefined();
  await act(async () => oppDisagreeExplain!.click());
  expect(atoms.get(coachExplainRequestFamily("tab-1"))?.question).toContain(
    "Board.Analysis.Report.ExplainQuestion.OpponentGameMistake:5... Be7:",
  );
  expect(atoms.get(coachExplainRequestFamily("tab-1"))?.question).toContain(":??:?!");

  // Row 10 (ply 11, 6. O-O, user engine ! + game ?): Explain IS rendered and uses variant 4, Game.
  expect(rows[10].textContent).toContain("6. O-O");
  const userDisagreeExplain = findExplain(rows[10]);
  expect(userDisagreeExplain).toBeDefined();
  await act(async () => userDisagreeExplain!.click());
  expect(atoms.get(coachExplainRequestFamily("tab-1"))?.question).toContain(
    "Board.Analysis.Report.ExplainQuestion.GameOnlyMistake:6. O-O:",
  );
  expect(atoms.get(coachExplainRequestFamily("tab-1"))?.question).toContain(":?:!");

  // EvalChart momentMarks map carries both engine marks and game-mark-only key moments (? and □).
  expect(mocks.chartProps?.momentMarks).toEqual(
    new Map<number, MomentAnnotation>([
      [1, "!"],
      [2, "?!"],
      [3, "?!"],
      [4, "?"],
      [5, "?"],
      [6, "??"],
      [7, "?"],
      [8, "?"],
      [9, "□"],
      [10, "?!"],
      [11, "!"],
    ]),
  );
});

test("F5: clicking a Scoreboard count with two engine marks of the same type for one side steps through both moves", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5", "Qh5", "Nc6", "Bc4"], mainline: true });
  store.getState().goToStart();
  store.setState((state) => ({
    report: {
      ...state.report,
      summary: {
        engine: "Stockfish 17",
        goMode: { t: "Time" as const, c: 500 },
        createdAt: Date.UTC(2026, 10, 27),
        missingEvaluations: 0,
        novelty: "notRequested" as const,
        fingerprint: reportRootFingerprint(state.root.fen, getMainLine(state.root)),
        judgement: [
          { mainlineIndex: 1, mark: "?" as const },
          { mainlineIndex: 5, mark: "?" as const },
        ],
      },
    },
  }));

  await renderReport();

  const whiteMistakeBtn = host.querySelector<HTMLButtonElement>(
    'button[aria-label="Board.Analysis.NextAnnotationByWhite"]',
  )!;
  expect(whiteMistakeBtn.textContent).toBe("2");

  // Steps through ply 1 (1. e4), ply 5 (3. Bc4), and wraps back to ply 1.
  await act(async () => whiteMistakeBtn.click());
  expect(store.getState().position).toEqual([0]);

  await act(async () => whiteMistakeBtn.click());
  expect(store.getState().position).toEqual([0, 0, 0, 0, 0]);

  await act(async () => whiteMistakeBtn.click());
  expect(store.getState().position).toEqual([0]);
});

/** Applies a stored review with `marks` (index 0 is the root) through the real store path. */
function applyReviewMarks(
  marks: DerivedReport["marks"],
  mode: "unmarked" | "all" | "none" = "unmarked",
) {
  const state = store.getState();
  return state.showStoredReview(
    {
      evaluations: marks.map((_, index) => ({ score: cp(index % 2 ? -10 : 10), depth: 18 })),
      marks,
      facts: [],
      missingEvaluations: 0,
    },
    {
      fingerprint: reportRootFingerprint(state.root.fen, getMainLine(state.root)),
      engine: "Stockfish 17",
      goMode: { t: "Time", c: 500 },
      marks: mode,
      lines: false,
      createdAt: Date.UTC(2026, 10, 29),
    },
  );
}

const keyMomentRows = () =>
  [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')].map(
    // The move's SAN with its one mark; a row with "You … Engine …" shows the SAN alone.
    (row) => row.querySelector('[class*="keyMomentMove"]')?.textContent ?? "",
  );

async function setMark(path: number[], mark: "!" | "?" | "??" | "?!" | "!?") {
  await act(async () => {
    store.getState().goToMove(path);
    store.getState().setAnnotation(mark);
  });
}

async function toggleInaccuracies() {
  const input = host.querySelector<HTMLInputElement>(
    'input[data-testid="report-key-moments-inaccuracies"]',
  );
  expect(input).not.toBeNull();
  await act(async () => input!.click());
}

test("changing or removing a review mark makes the player's mark decide, and a later review leaves the removed mark out", async () => {
  atoms.set(showKeyMomentInaccuraciesAtom, true);
  store.getState().makeMoves({
    payload: ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3"],
    mainline: true,
  });
  // The player's own marks before the review: ?! on 3...Bc5 (the review finds nothing there) and
  // ?! on 4.c3 (the review calls it ??, case D).
  await setMark([0, 0, 0, 0, 0, 0], "?!");
  await setMark([0, 0, 0, 0, 0, 0, 0], "?!");
  const REVIEW: DerivedReport["marks"] = [null, "?!", "??", "?", "!?", "?!", null, "??"];
  expect(applyReviewMarks(REVIEW)).toBe(true);
  await renderReport();

  // `!?` (2...Nc6) makes no key moment.
  expect(keyMomentRows()).toEqual(["e4?!", "e5??", "Nf3?", "Bc4?!", "Bc5", "c3"]);

  // Case B: 2.Nf3's ? becomes the player's !?, which makes no key moment. Case C: 1...e5's ?? is removed.
  await setMark([0, 0, 0], "!?");
  await setMark([0, 0], "??");
  expect(keyMomentRows()).toEqual(["e4?!", "Bc4?!", "Bc5", "c3"]);

  // The review runs again with "Only moves I did not mark": 1...e5 stays unmarked.
  await act(async () => {
    expect(applyReviewMarks(REVIEW)).toBe(true);
  });
  expect(store.getState().root.children[0].children[0].nags).toEqual([]);
  expect(store.getState().root.children[0].children[0].children[0].nags).toEqual([
    ANNOTATION_INFO["!?"].nag,
  ]);
  // Black's `!?` (2...Nc6) still counts in the scoreboard.
  const interestingRow = [...host.querySelectorAll("tr")].find((row) =>
    row.textContent?.includes("Annotate.Interesting"),
  );
  expect(
    interestingRow?.querySelector('button[aria-label="Board.Analysis.NextAnnotationByBlack"]')
      ?.textContent,
  ).toBe("1");
  // The review still writes `!?` (2...Nc6) into the notation; it only makes no key moment.
  expect(store.getState().root.children[0].children[0].children[0].children[0].nags).toEqual([
    ANNOTATION_INFO["!?"].nag,
  ]);
  expect(keyMomentRows()).toEqual(["e4?!", "Bc4?!", "Bc5", "c3"]);
  const chartMarks = new Map(mocks.chartProps?.momentMarks);
  expect(chartMarks.size).toBe(4);

  // Inaccuracies off: only 4.c3 stays, through the engine's ??; the chart keeps every key moment.
  await toggleInaccuracies();
  expect(atoms.get(showKeyMomentInaccuraciesAtom)).toBe(false);
  expect(keyMomentRows()).toEqual(["c3"]);
  expect(mocks.chartProps?.momentMarks).toEqual(chartMarks);

  // Previous/next step only through the shown rows.
  const next = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Board.Analysis.Report.NextMoment",
  )!;
  await act(async () => next.click());
  expect(next.disabled).toBe(true);

  await toggleInaccuracies();
  expect(keyMomentRows()).toEqual(["e4?!", "Bc4?!", "Bc5", "c3"]);

  // Case B where the player's new mark still makes a key moment: the row shows both marks.
  await setMark([0], "?");
  expect(keyMomentRows()).toEqual(["e4", "Bc4?!", "Bc5", "c3"]);
  const e4Row = host.querySelector<HTMLLIElement>('[data-testid="report-key-moment"]')!;
  const judgements = e4Row.querySelector('[data-testid="report-key-moment-judgements"]');
  expect(judgements?.textContent).toBe(
    "Board.Analysis.Report.JudgementYou?Board.Analysis.Report.JudgementEngine?!",
  );
});

test("with inaccuracies off, a list of only inaccuracies says how many it hides and keeps the switch", async () => {
  atoms.set(showKeyMomentInaccuraciesAtom, false);
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"], mainline: true });
  await setMark([0, 0], "?!");
  expect(applyReviewMarks([null, "?!", null, null])).toBe(true);
  await renderReport();

  expect(keyMomentRows()).toEqual([]);
  expect(host.querySelector('[data-testid="report-key-moments-empty"]')?.textContent).toBe(
    "Board.Analysis.Report.NoMomentsInaccuraciesHidden:2",
  );
  await toggleInaccuracies();
  expect(keyMomentRows()).toEqual(["e4?!", "e5"]);
  expect(host.querySelector('[data-testid="report-key-moments-empty"]')).toBeNull();
});

test.each([
  { label: "removed", mark: "??" as const },
  { label: "replaced with !?", mark: "!?" as const },
])(
  "when the review's only finding is $label by the player, the empty list says so instead of 'found nothing'",
  async ({ mark }) => {
    store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"], mainline: true });
    expect(applyReviewMarks([null, null, "??", null])).toBe(true);
    await renderReport();
    // The review's `??` on 1...e5 is the one key moment, its mark shown on the move.
    expect(keyMomentRows()).toEqual(["e5??"]);

    // Choosing `??` again removes the review's mark (case C); `!?` replaces it (case B).
    await setMark([0, 0], mark);
    expect(keyMomentRows()).toEqual([]);
    expect(host.querySelector('[data-testid="report-key-moments-empty"]')?.textContent).toBe(
      "Board.Analysis.Report.NoMomentsAllOverridden",
    );
  },
);

test("an earlier build's summary (no judgement) also names the player's removal in the empty list", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5"], mainline: true });
  store.setState((state) => {
    const e4 = state.root.children[0];
    const updatedRoot = {
      ...state.root,
      children: [
        { ...e4, nags: [ANNOTATION_INFO["??"].nag], reportMark: ANNOTATION_INFO["??"].nag },
      ],
    };
    return {
      root: updatedRoot,
      report: {
        ...state.report,
        summary: {
          engine: "Stockfish 17",
          goMode: { t: "Time" as const, c: 500 },
          createdAt: Date.UTC(2026, 10, 27),
          missingEvaluations: 0,
          novelty: "notRequested" as const,
          fingerprint: reportRootFingerprint(updatedRoot.fen, getMainLine(updatedRoot)),
        },
      },
    };
  });
  await renderReport();
  expect(keyMomentRows()).toEqual(["e4??"]);

  await setMark([0], "??");
  expect(host.querySelector('[data-testid="report-key-moments-empty"]')?.textContent).toBe(
    "Board.Analysis.Report.NoMomentsAllOverridden",
  );
});

test("a review mark the player left standing shows one mark without You/Engine, beside a changed mark and the player's own mark", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bc4"], mainline: true });
  // The player's own ?! on 2...Nc6 before the review, which calls it ?? (case D).
  await setMark([0, 0, 0, 0], "?!");
  expect(applyReviewMarks([null, "?!", null, "??", "??", "!"])).toBe(true);
  await renderReport();
  // Case B: the player changes 2.Nf3's ?? to ?.
  await setMark([0, 0, 0], "?");

  const rows = [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  const judgementsOf = (row: HTMLLIElement) =>
    row.querySelector('[data-testid="report-key-moment-judgements"]')?.textContent ?? null;
  expect(keyMomentRows()).toEqual(["e4?!", "Nf3", "Nc6", "Bc4!"]);
  // Case A (1.e4?!, 3.Bc4!): the review's untouched mark, accepted by the player.
  expect(judgementsOf(rows[0])).toBeNull();
  expect(judgementsOf(rows[3])).toBeNull();
  expect(rows[0].textContent).not.toContain("Board.Analysis.Report.NoMark");
  // Case B and case D keep both judgements.
  expect(judgementsOf(rows[1])).toBe(
    "Board.Analysis.Report.JudgementYou?Board.Analysis.Report.JudgementEngine??",
  );
  expect(judgementsOf(rows[2])).toBe(
    "Board.Analysis.Report.JudgementYou?!Board.Analysis.Report.JudgementEngine??",
  );

  // Guard: the Coach question for the accepted mark is not a disagreement or a move the player
  // left unmarked (those variants need a player's mark, which an accepted review mark is not).
  const state = store.getState();
  const judgements = resolveMainlineJudgements({
    root: state.root,
    summary: state.report.summary,
    userSide: null,
  });
  expect(
    judgements.moves.map((move, index) => [
      ["e4", "e5", "Nf3", "Nc6", "Bc4"][index],
      move.reviewMarkStands,
    ]),
  ).toEqual([
    ["e4", true],
    ["e5", false],
    ["Nf3", false],
    ["Nc6", false],
    ["Bc4", true],
  ]);
  const items = buildKeyMomentItems({
    root: state.root,
    judgements,
    facts: undefined,
    gameSummary: null,
    timeUsage: { moves: [], showTimeStrip: false },
  });
  const question = buildExplainQuestion(mocks.t as unknown as TFunction, items[0], true);
  expect(question).toContain("Board.Analysis.Report.ExplainQuestion.Played");
  expect(question).not.toContain("DisagreedEngineMistake");
  expect(question).not.toContain("PlayerOnlyMistake");
  expect(question).not.toContain("GameMarkEngineMistake");
  expect(question).not.toContain("GameOnlyMistake");
});

test("in a game with player marks, the player's own mark says 'You' and a move without any mark says 'Game no mark · Engine'", async () => {
  store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"], mainline: true });
  // The player's own ! on 1.e4; the review runs with "None", so 1...e5 stays unmarked.
  await setMark([0], "!");
  expect(applyReviewMarks([null, null, "??", null], "none")).toBe(true);
  await renderReport();

  const rows = [...host.querySelectorAll<HTMLLIElement>('[data-testid="report-key-moment"]')];
  expect(keyMomentRows()).toEqual(["e4", "e5"]);
  // The ! was set by hand in this session, so it is the player's.
  expect(rows[0].querySelector('[data-testid="report-key-moment-judgements"]')?.textContent).toBe(
    "Board.Analysis.Report.JudgementYou!Board.Analysis.Report.JudgementEngineBoard.Analysis.Report.NoMark",
  );
  // Nothing shows that the player chose to leave 1...e5 unmarked.
  expect(rows[1].querySelector('[data-testid="report-key-moment-judgements"]')?.textContent).toBe(
    "Board.Analysis.Report.JudgementGameBoard.Analysis.Report.NoMarkBoard.Analysis.Report.JudgementEngine??",
  );
});

test("Practice mistakes starts with the known player's mistakes, only while the review is current", async () => {
  atoms.set(ownGamesIdentityAtom, { names: ["Alice"], sources: [], excluded: [] });
  store
    .getState()
    .makeMoves({ payload: ["e4", "e5", "Qh5", "Nc6", "Bc4", "Nf6", "Qxf7#"], mainline: true });
  store.setState((state) => ({
    headers: { ...state.headers, white: "Bob", black: "Alice" },
    report: {
      ...state.report,
      summary: {
        engine: "Stockfish 17",
        goMode: { t: "Depth" as const, c: 14 },
        createdAt: Date.UTC(2026, 10, 27),
        missingEvaluations: 0,
        novelty: "notRequested" as const,
        fingerprint: reportRootFingerprint(state.root.fen, getMainLine(state.root)),
        judgement: [
          { mainlineIndex: 3, mark: "?" as const },
          { mainlineIndex: 6, mark: "??" as const },
        ],
        facts: [
          { mainlineIndex: 3, kind: null, betterLine: ["Nf3"] },
          { mainlineIndex: 6, kind: null, betterLine: ["g6", "Qf3"] },
        ],
      },
    },
  }));
  await renderReport();
  const start = () =>
    host.querySelector<HTMLButtonElement>('[data-testid="report-practice-mistakes"]');
  expect(start()?.textContent).toBe("MistakePractice.Start:1");
  await act(async () => start()!.click());
  const session = atoms.get(mistakePracticeFamily("tab-1"))!;
  expect(session).toMatchObject({
    documentId: store.getState().documentId,
    goMode: { t: "Depth", c: 14 },
    side: "black",
    index: 0,
    phase: { kind: "solving" },
  });
  expect(session.exercises.black).toEqual([
    {
      fen: "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3",
      previousMove: ["f1", "c4"],
      halfMoves: 6,
      playedSan: "Nf6",
      betterLine: ["g6", "Qf3"],
    },
  ]);
  expect(session.exercises.white.map((exercise) => exercise.playedSan)).toEqual(["Qh5"]);

  await act(async () =>
    store.setState((state) => ({
      report: {
        ...state.report,
        summary: { ...state.report.summary!, fingerprint: "another-game" },
      },
    })),
  );
  expect(start()).toBeNull();
});
