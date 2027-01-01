import { WorkspaceTabScope } from "@/state/tabScope";
import { parseUci } from "chessops";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { TimedRunTranspositions } from "@/state/atoms";

const fixtures = vi.hoisted(() => ({
  language: "en-US",
  moveNotation: "english",
  stats: { due: 1, nextDue: null as Date | null, learned: 0, total: 1, unseen: 1 },
  atoms: {
    currentEvalOpen: Symbol("current-eval-open"),
    currentInvisible: Symbol("current-invisible"),
    practiceStartRequest: Symbol("practice-start-request"),
    currentShowComments: Symbol("current-show-comments"),
    currentTab: Symbol("current-tab"),
    deck: Symbol("deck"),
    practiceGrading: Symbol("practice-grading"),
    moveNotation: Symbol("move-notation"),
    practiceCompletedSummary: Symbol("practice-completed-summary"),
    practiceMoveController: Symbol("practice-move-controller"),
    practiceSessionStats: Symbol("practice-session-stats"),
    practiceState: Symbol("practice-state"),
    practiceRunRequest: Symbol("practice-run-request"),
    timedRun: Symbol("timed-run"),
    runSummary: Symbol("run-summary"),
    notationFocus: Symbol("notation-focus"),
  },
  deck: null as any,
  setDeck: vi.fn(),
  atomStore: { get: vi.fn((): unknown[] => []), set: vi.fn() },
  collectOpenTabTrees: vi.fn(() => ({ trees: [] as unknown[], unreadable: false })),
  // The tab's file document: a file without other games unless a test says otherwise.
  repertoireDocument: {
    status: "ready",
    revision: "r1",
    games: [],
    complete: true,
    color: "white",
    tree: null,
  } as any,
  practiceState: { phase: "idle" } as any,
  setPracticeState: vi.fn(),
  practiceStats: {
    mode: "anki",
    remainingPositionKeys: [],
    correct: 0,
    incorrect: 0,
    streak: 0,
    bestStreak: 0,
  } as any,
  setPracticeStats: vi.fn(),
  setPracticeMoveController: vi.fn(),
  buildFromSources: vi.fn(() => []),
  getNextReviewTimes: vi.fn(() => null as Record<1 | 2 | 3 | 4, Date> | null),
  syncDeck: vi.fn((..._args: unknown[]) => ({
    added: 0,
    positions: [] as unknown[],
    removed: 0,
    updated: 0,
    reordered: false,
    dropped: [] as unknown[],
  })),
  updateCardPerformance: vi.fn(),
  loadPracticeReviews: vi.fn(),
  repertoireFileColor: vi.fn(async (): Promise<"white" | "black" | null> => null),
  tabFile: undefined as unknown,
  libraryEntries: undefined as unknown[] | undefined,
  treeTab: false,
  destinationFile: undefined as unknown,
  node: { halfMoves: 0, san: "e4" },
  tree: {
    currentNode: () => ({ fen: "root" }),
    goToMove: vi.fn(),
    goToNext: vi.fn(),
    headers: { orientation: "white", start: [] as number[] },
    makeMove: vi.fn(),
    root: {},
    setPracticePath: vi.fn(),
  },
  currentTab: { value: "practice-tab" },
  grading: "auto" as "auto" | "manual",
  timedRun: null as {
    phase: string;
    id: string;
    deadline: number;
    currentSegment?: { tabId: string; status: string };
    transpositions?: TimedRunTranspositions;
  } | null,
  runSummary: null as {
    positions: number;
    correct: number;
    incorrect: number;
    elapsedMs: number;
    sessionId: string;
  } | null,
}));

vi.mock("@/state/atoms", () => ({
  fileWorkspaceAtom: Symbol("file-workspace"),
  evalOpenFamily: () => fixtures.atoms.currentEvalOpen,
  invisibleFamily: () => fixtures.atoms.currentInvisible,
  practiceStartRequestFamily: () => fixtures.atoms.practiceStartRequest,
  showCommentsFamily: () => fixtures.atoms.currentShowComments,
  tabsAtom: fixtures.atoms.currentTab,
  updateTabById: vi.fn(),
  deckAtomFamily: () => fixtures.atoms.deck,
  practiceGradingAtom: fixtures.atoms.practiceGrading,
  moveNotationTypeAtom: fixtures.atoms.moveNotation,
  practiceNewPerSessionAtom: Symbol("new-per-session"),
  activeTabAtom: Symbol("active-tab"),
  practiceCompletedSummaryFamily: () => fixtures.atoms.practiceCompletedSummary,
  practiceMoveControllerFamily: () => fixtures.atoms.practiceMoveController,
  practiceSessionStatsFamily: () => fixtures.atoms.practiceSessionStats,
  practiceStateFamily: () => fixtures.atoms.practiceState,
  practiceRunRequestFamily: () => fixtures.atoms.practiceRunRequest,
  practiceSegmentProgressAtom: Symbol("segment-progress"),
  practiceSessionEndAtom: Symbol("session-end"),
  timedRunAtom: fixtures.atoms.timedRun,
  practiceRunSummaryFamily: () => fixtures.atoms.runSummary,
  practiceSegmentGateFamily: () => Symbol("gate"),
  removedPracticeCardsAtom: Symbol("removed-cards"),
  notationFocusFamily: () => fixtures.atoms.notationFocus,
}));
vi.mock("jotai", () => ({
  atom: () => ({}),
  useStore: () => fixtures.atomStore,
  useAtom: (atom: symbol) => {
    if (atom === fixtures.atoms.deck) return [fixtures.deck, fixtures.setDeck];
    if (atom === fixtures.atoms.practiceStartRequest) return [null, vi.fn()];
    if (atom === fixtures.atoms.practiceState) {
      return [fixtures.practiceState, fixtures.setPracticeState];
    }
    if (atom === fixtures.atoms.practiceSessionStats) {
      return [fixtures.practiceStats, fixtures.setPracticeStats];
    }
    if (atom === fixtures.atoms.practiceMoveController) {
      return [null, fixtures.setPracticeMoveController];
    }
    if (atom === fixtures.atoms.practiceCompletedSummary) return [null, vi.fn()];
    if (atom === fixtures.atoms.runSummary) return [null, vi.fn()];
    if (atom === fixtures.atoms.notationFocus) return [null, vi.fn()];
    return [false, vi.fn()];
  },
  useAtomValue: (atom: symbol) => {
    if (atom === fixtures.atoms.currentTab) return [fixtures.currentTab];
    if (atom === fixtures.atoms.practiceGrading) return fixtures.grading;
    if (atom === fixtures.atoms.moveNotation) return fixtures.moveNotation;
    if (atom === fixtures.atoms.practiceRunRequest) return null;
    if (atom === fixtures.atoms.timedRun) return fixtures.timedRun;
    if (atom === fixtures.atoms.runSummary) return fixtures.runSummary;
    return 10;
  },
  useSetAtom: (atom: symbol) =>
    atom === fixtures.atoms.practiceMoveController ? fixtures.setPracticeMoveController : vi.fn(),
}));
// The stored practice session and its Coach feedback have their own tests (f-20261212-03).
vi.mock("./PracticeFeedbackOffer", () => ({
  PracticeFeedbackOffer: ({ sessionId }: { sessionId: string }) => (
    <div data-testid="practice-feedback-offer" data-session={sessionId} />
  ),
}));
vi.mock("@/utils/coach/practiceFeedback", () => ({ autoBoardPracticeFeedback: vi.fn() }));
vi.mock("@/utils/coach/practiceSessionRecorder", () => ({
  MAX_RECORDED_MOVES: 10,
  isAnotherDaysTraining: () => false,
  practiceSessionRecorder: {
    append: vi.fn(),
    end: vi.fn(),
    settled: vi.fn(),
    holdPending: vi.fn(() => () => undefined),
  },
}));
vi.mock("./fileDeckSources", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./fileDeckSources")>()),
  collectOpenTabTrees: fixtures.collectOpenTabTrees,
}));
vi.mock("./useRepertoireDocument", () => ({
  useTabRepertoireDocument: () => fixtures.repertoireDocument,
}));
vi.mock("@/components/files/repertoireColor", () => ({
  repertoireFileColor: fixtures.repertoireFileColor,
  repertoireSharedColor: fixtures.repertoireFileColor,
}));
vi.mock("zustand", () => ({
  useStore: (_store: unknown, selector: (value: typeof fixtures.tree) => unknown) =>
    selector(fixtures.tree),
}));
vi.mock("@/state/stripTab", () => ({ selectStripTab: vi.fn() }));
vi.mock("@/components/tabs/BoardTabLayout", async () => {
  const { createContext } = await import("react");
  return {
    BoardArrangementContext: createContext({
      shownPanelAreas: new Set<string>(),
      windowAreas: new Set<string>(),
    }),
  };
});
vi.mock("@/hooks/useHotkeys", () => ({ useHotkeys: vi.fn() }));
vi.mock("@/state/practiceStorage", () => ({
  PRACTICE_LOG_PAGE_SIZE: 100,
  loadPracticeReviews: fixtures.loadPracticeReviews,
  fileDeckKey: (file: string) => ({ file, deck: "file" }),
}));
vi.mock("@/components/files/opening", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/files/opening")>()),
  buildFromSources: fixtures.buildFromSources,
  getNextReviewTimes: fixtures.getNextReviewTimes,
  getStats: () => fixtures.stats,
  syncDeck: fixtures.syncDeck,
  updateCardPerformance: fixtures.updateCardPerformance,
}));
vi.mock("@/components/library/useWorkspaceListing", () => ({
  useWorkspaceListing: () => ({ data: fixtures.libraryEntries }),
}));
vi.mock("./TrainWholeRepertoire", () => ({
  default: ({ tabId, file }: { tabId: string; file: { name: string } }) => (
    <span data-test-whole-repertoire>{`${tabId} ${file.name}`}</span>
  ),
}));
vi.mock("@/utils/tabs", () => ({
  useTabActions: () => ({ getTab: () => fixtures.currentTab }),
  sameTabOwner: (current: unknown, captured: unknown) => current === captured,
  getTabFile: () => fixtures.tabFile,
  getTabStoredFile: () => fixtures.tabFile,
  isTreeTab: () => fixtures.treeTab,
  getTabGameNumber: () => 0,
  getTabDestinationFile: () => fixtures.destinationFile,
}));
vi.mock("@/utils/pathCapabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/pathCapabilities")>()),
  fileWorkspaceKey: (handle: { id: { id: string } }) => handle.id.id,
}));
vi.mock("@/utils/treeReducer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/utils/treeReducer")>();
  // The isolated harness supplies card frames. Gameplay tests use the real tree.
  const harnessFrames = function* () {
    for (const card of [
      ...fixtures.deck.positions,
      { fen: fixtures.tree.currentNode().fen, answer: "e4" },
    ]) {
      if (card.fen === "gone" || card.fen === "root") continue;
      yield {
        position: [0],
        node: { ...fixtures.node, fen: card.fen, children: [{ san: card.answer }] },
        answer: card.answer,
      };
    }
  };
  return {
    ...actual,
    treeIterator: function* (root: TreeNode) {
      if (Array.isArray(root.children)) {
        yield* actual.treeIterator(root);
        return;
      }
      for (const { position, node } of harnessFrames()) yield { position, node };
    },
    practiceCardNodes: function* (root: TreeNode, color: "white" | "black", start: number[]) {
      if (Array.isArray(root.children)) {
        yield* actual.practiceCardNodes(root, color, start);
        return;
      }
      const seen = new Set<string>();
      for (const frame of harnessFrames()) {
        const boardState = actual.getBoardState(frame.node.fen);
        if (seen.has(boardState)) continue;
        seen.add(boardState);
        yield { ...frame, boardState };
      }
    },
  };
});
vi.mock("@/components/common/AppModal", () => ({
  default: ({ opened, onClose, title, children }: any) =>
    opened ? (
      <div role="dialog">
        <h2>{title}</h2>
        <button type="button" aria-label="close" onClick={onClose}>
          close
        </button>
        {children}
      </div>
    ) : null,
}));
vi.mock("@/components/common/ConfirmModal", () => ({
  default: ({ opened, title, description, onConfirm, onClose }: any) =>
    opened ? (
      <div role="alertdialog">
        <div>{title}</div>
        <div>{description}</div>
        <button type="button" onClick={onConfirm}>
          confirm
        </button>
        <button type="button" onClick={onClose}>
          cancel
        </button>
      </div>
    ) : null,
}));
vi.mock("@/components/common/IconAction", () => ({
  IconAction: ({ children, ...props }: any) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}));
vi.mock("./RepertoireInfo", () => ({ default: () => null }));
vi.mock("./usePracticeStatistics", () => ({ useMergedTreeStatistics: () => null }));
vi.mock("./useDeckWeights", () => ({ useDeckWeights: vi.fn() }));
vi.mock("lucide-react", async (importOriginal) => {
  const Icon = () => null;
  return {
    ...(await importOriginal<typeof import("lucide-react")>()),
    Undo2: Icon,
    ArrowRight: Icon,
    Check: Icon,
    Flame: Icon,
    Info: Icon,
    Target: Icon,
    X: Icon,
  };
});
vi.mock("@mantine/core", () => {
  const element = ({ children, ...props }: any) => <div {...props}>{children}</div>;
  const button = ({ children, leftSection, rightSection, ...props }: any) => (
    <button type="button" {...props}>
      {leftSection}
      {children}
      {rightSection}
    </button>
  );
  const Tabs = ({ children, ...props }: any) => <div {...props}>{children}</div>;
  Tabs.List = element;
  Tabs.Panel = element;
  Tabs.Tab = button;
  return {
    Alert: ({ title, children, ...props }: any) => (
      <div {...props}>
        {title}
        {children}
      </div>
    ),
    Badge: element,
    Button: button,
    Card: element,
    Divider: element,
    Group: element,
    Paper: element,
    Progress: { Root: element, Section: element },
    SimpleGrid: element,
    Stack: element,
    Tabs,
    Text: element,
    ThemeIcon: element,
    Tooltip: element,
  };
});
vi.mock("@mantine/hooks", async () => {
  const actual = await vi.importActual<typeof import("@mantine/hooks")>("@mantine/hooks");
  return actual;
});
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (
      key: string,
      options?: {
        count?: number;
        cause?: string;
        date?: string;
        value?: string;
        time?: string;
        elapsed?: string;
        positions?: number;
        correct?: number;
        incorrect?: number;
        accuracy?: number;
        name?: string;
      },
    ) =>
      options?.cause !== undefined
        ? `${key}:${options.cause}`
        : options?.name !== undefined
          ? `${key}:${options.name}`
          : options?.time !== undefined
            ? `${key}:${options.time}`
            : options?.elapsed !== undefined
              ? `${key}:${options.elapsed}:${options.positions}:${options.correct}:${options.incorrect}:${options.accuracy}`
              : options?.date !== undefined
                ? `${key}:${options.date}`
                : options?.value !== undefined
                  ? `${key}:${options.value}`
                  : options?.count === undefined
                    ? key
                    : `${key}:${options.count}`,
    i18n: { language: fixtures.language },
  }),
}));
vi.mock("ts-fsrs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ts-fsrs")>()),
  formatDate: (date: unknown) => `date:${String(date)}`,
  formatReviewLog: () => "",
}));

import { TreeStateContext } from "@/components/common/TreeStateContext";
import { deferTreeView, releaseTreeView } from "@/state/deferredTreeView";
import { createNode, defaultTree, getBoardState, type TreeNode } from "@/utils/treeReducer";
import PracticePanel from "./PracticePanel";
import { PRACTICE_RUN_COUNTDOWN_TICK_MS } from "./session";

/** The sources the panel's `index`-th deck sync was given (the current tab's tree first). */
const syncedSources = (index: number) =>
  fixtures.syncDeck.mock.calls[index][1] as { root: unknown; color: string; start: number[] }[];

const position = (fen: string, card = { due: "2026-09-22T00:00:00.000Z", reps: 0 }) => ({
  fen,
  answer: "e4",
  card,
});

function deck(overrides: Record<string, unknown> = {}) {
  return {
    epoch: "no-map",
    positions: [position("in-repertoire")],
    revision: 1,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
    status: "ready",
    ...overrides,
  };
}

const practiceFile = {
  handle: { id: { id: "file-a" } },
  name: "opening.pgn",
  metadata: { type: "repertoire", tags: [] },
};

function renderPanel() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      <TreeStateContext.Provider value={fixtures.tree as any}>
        <WorkspaceTabScope tabId={"practice-tab"}>
          <PracticePanel />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    );
  });
  return { container, root };
}

let root: Root | undefined;
let container: HTMLDivElement | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  fixtures.language = "en-US";
  fixtures.moveNotation = "english";
  fixtures.stats = { due: 1, nextDue: null, learned: 0, total: 1, unseen: 1 };
  fixtures.deck = deck();
  fixtures.node = { halfMoves: 0, san: "e4" };
  fixtures.grading = "auto";
  fixtures.getNextReviewTimes.mockReset().mockReturnValue(null);
  fixtures.updateCardPerformance.mockReset();
  fixtures.syncDeck.mockReset().mockReturnValue({
    added: 0,
    positions: [],
    removed: 0,
    updated: 0,
    reordered: false,
    dropped: [],
  });
  fixtures.tree.headers = { orientation: "white", start: [] };
  fixtures.tabFile = practiceFile;
  fixtures.libraryEntries = undefined;
  fixtures.treeTab = false;
  fixtures.repertoireDocument = {
    status: "ready",
    revision: "r1",
    games: [],
    complete: true,
    color: "white",
    tree: null,
  };
  fixtures.destinationFile = practiceFile;
  fixtures.tree.root = {};
  fixtures.practiceState = { phase: "idle" };
  fixtures.timedRun = null;
  fixtures.runSummary = null;
  fixtures.practiceStats = {
    mode: "anki",
    remainingPositionKeys: [],
    correct: 0,
    incorrect: 0,
    streak: 0,
    bestStreak: 0,
  };
  fixtures.setPracticeState.mockImplementation((next: any) => {
    fixtures.practiceState = next;
  });
  fixtures.setPracticeStats.mockImplementation((next: any) => {
    fixtures.practiceStats = typeof next === "function" ? next(fixtures.practiceStats) : next;
  });
  fixtures.setPracticeMoveController.mockImplementation(() => undefined);
  fixtures.loadPracticeReviews.mockResolvedValue({ entries: [], nextCursor: null });
  ({ root, container } = renderPanel());
});

afterEach(async () => {
  await act(async () => root?.unmount());
  container?.remove();
  root = undefined;
  container = undefined;
});

test("Train names an uncolored chapter of a Black repertoire, a new chapter included", async () => {
  fixtures.repertoireFileColor.mockResolvedValueOnce("black");
  // A new chapter not yet saved belongs to its repertoire only as a destination.
  fixtures.tabFile = undefined;
  fixtures.tree.headers = { start: [] } as unknown as typeof fixtures.tree.headers;
  // The fake tree store does not notify, so mount afresh on the uncolored chapter.
  await act(async () => root?.unmount());
  container?.remove();
  ({ root, container } = renderPanel());
  await vi.waitFor(() =>
    expect(container?.querySelector("[data-chapter-color-notice]")?.textContent).toContain(
      "Repertoire.Color.ChapterMissing",
    ),
  );
});

test.each([
  [false, "Board.Practice.PracticeWholeChapter"],
  [true, "Board.Practice.PracticeFullRepertoire"],
])(
  "the all-cards button names what it trains (tree tab: %s) and its total",
  async (tree, label) => {
    fixtures.treeTab = tree;
    fixtures.deck = deck({
      positions: [position("a"), position("b"), position("c")],
    });
    fixtures.stats = { due: 0, nextDue: null, learned: 0, total: 7, unseen: 0 };
    await rerenderPracticePanel();
    const button = [...(container?.querySelectorAll("button") ?? [])].find((element) =>
      element.textContent?.includes(label),
    );
    expect(button?.textContent).toContain("7");
  },
);

test("the next due date follows the German interface language", async () => {
  fixtures.language = "de-DE";
  fixtures.stats = {
    due: 0,
    nextDue: new Date(2099, 0, 22, 15, 4),
    learned: 1,
    total: 1,
    unseen: 0,
  };
  await rerenderPracticePanel();
  expect(container?.textContent).toContain("Board.Practice.PracticedAll1");
  expect(container?.textContent).toContain("Board.Practice.NextDue:22. Jan., 15:04");
  expect(container?.textContent).not.toContain("Jan 22");
});

test("grade buttons format review intervals in the active German locale", async () => {
  const now = Date.UTC(2026, 10, 11, 12);
  vi.useFakeTimers();
  vi.setSystemTime(now);
  try {
    fixtures.language = "de-DE";
    fixtures.grading = "manual";
    fixtures.practiceState = {
      phase: "correct",
      positionKey: "in-repertoire",
      timeTaken: 2500,
    };
    fixtures.getNextReviewTimes.mockReturnValue({
      1: new Date(now + 20 * 1000),
      2: new Date(now + 10 * 60 * 1000),
      3: new Date(now + 5 * 3600 * 1000),
      4: new Date(now + 3 * 24 * 3600 * 1000),
    });
    await rerenderPracticePanel();

    expect(container?.textContent).toContain("(Common.SecondsShort:2,5)");
    const buttons = [...(container?.querySelectorAll("button") ?? [])];
    const buttonTextFor = (label: string) =>
      buttons.find((button) => button.textContent?.includes(label))?.textContent;
    expect(buttonTextFor("Board.Practice.Again")).toBe("Board.Practice.Again< 1 Min.");
    expect(buttonTextFor("Board.Practice.Hard")).toBe("Board.Practice.Hard10 Min.");
    expect(buttonTextFor("Board.Practice.Good")).toBe("Board.Practice.Good5 Std.");
    expect(buttonTextFor("Board.Practice.Easy")).toBe("Board.Practice.Easy3 Tg.");
  } finally {
    vi.useRealTimers();
  }
});

test("grade buttons request next-review times with the current card's weight", async () => {
  fixtures.grading = "manual";
  fixtures.practiceState = {
    phase: "correct",
    positionKey: "in-repertoire",
    timeTaken: 2500,
  };
  fixtures.deck = deck({
    positions: [{ ...position("in-repertoire"), weight: 0.1 }],
  });
  fixtures.getNextReviewTimes.mockReturnValue({
    1: new Date(),
    2: new Date(),
    3: new Date(),
    4: new Date(),
  });
  await rerenderPracticePanel();
  expect(fixtures.getNextReviewTimes).toHaveBeenCalledWith(fixtures.deck.positions[0].card, 0.1);
});

test("shows loading without an empty deck, reset, or session start", async () => {
  fixtures.deck = deck({ positions: [], status: "loading" });
  await rerenderPracticePanel();

  expect(container?.textContent).toContain("Board.Practice.Loading");
  expect(container?.textContent).not.toContain("Board.Practice.StartPractice");
  expect(container?.textContent).not.toContain("Common.Reset");
  expect(fixtures.setDeck).not.toHaveBeenCalled();
});

test("a blocked write names no internal label", async () => {
  fixtures.deck = deck({
    status: "write-blocked",
    error: { category: "unexpected", backendCategory: "io", message: "I/O failure" },
  });
  await rerenderPracticePanel();
  expect(container?.textContent).toContain(
    "Board.Practice.WriteBlocked:Common.ConfirmationError.unexpected",
  );
});

test("shows a read failure with repair, no empty deck, and blocked controls", async () => {
  fixtures.deck = deck({
    positions: [],
    status: "read-failed",
    error: { category: "unexpected", backendCategory: "io", message: "I/O failure" },
  });
  await rerenderPracticePanel();

  expect(container?.textContent).toContain("Board.Practice.ReadFailed");
  expect(container?.textContent).toContain("Common.ConfirmationError.unexpected");
  expect(container?.textContent).toContain("Board.Practice.Repair");
  expect(container?.textContent).not.toContain("Board.Practice.StartPractice");
  expect(container?.textContent).not.toContain("Common.Reset");
  expect(fixtures.setDeck).not.toHaveBeenCalled();
});

test("dispatches retry without repair for an unreadable deck", async () => {
  fixtures.deck = deck({
    positions: [],
    status: "read-failed",
    repairable: false,
    error: { message: "read failed" },
  });
  await rerenderPracticePanel();

  expect(container?.textContent).toContain("Board.Practice.Retry");
  expect(container?.textContent).not.toContain("Board.Practice.Repair");
  const retry = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.Retry"),
  );
  await act(async () => retry?.click());
  expect(fixtures.setDeck).toHaveBeenCalledWith({ type: "retry" });
  expect(fixtures.setDeck).not.toHaveBeenCalledWith({ type: "repair" });
});

test("dispatches repair only after confirmation, naming the file with its folder beside a namesake", async () => {
  fixtures.libraryEntries = [
    { type: "directory", name: "White", children: [{ ...practiceFile, type: "file" }] },
    { ...practiceFile, type: "file", handle: { id: { id: "namesake" } } },
  ];
  fixtures.deck = deck({ positions: [], status: "read-failed", error: { message: "read failed" } });
  await rerenderPracticePanel();

  const repair = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.Repair"),
  );
  await act(async () => repair?.click());
  const dialog = container?.querySelector('[role="alertdialog"]');
  expect(dialog?.textContent).toContain("Board.Practice.Repair.Description:White / opening.pgn");
  await act(async () => dialog?.querySelector<HTMLButtonElement>("button:last-child")?.click());
  expect(fixtures.setDeck).not.toHaveBeenCalledWith({ type: "repair" });

  const reopen = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.Repair"),
  );
  await act(async () => reopen?.click());
  await act(async () =>
    container?.querySelector<HTMLButtonElement>('[role="alertdialog"] button')?.click(),
  );
  expect(fixtures.setDeck).toHaveBeenCalledWith({ type: "repair" });
});

test("re-diffs the same tree once a new hydration lands", async () => {
  // A remount renders the atom's previous "ready" snapshot first (the mount in beforeEach diffed
  // it); the sync diffed from it is dropped while the deck loads, so the hydrated deck must be
  // diffed again against the same tree.
  const extended = [position("in-repertoire"), position("added-by-the-new-tree")];
  fixtures.syncDeck.mockReturnValue({
    added: 1,
    positions: extended,
    removed: 0,
    updated: 0,
    reordered: false,
    dropped: [],
  });
  fixtures.setDeck.mockClear();

  fixtures.deck = deck({ positions: [], status: "loading" });
  await rerenderPracticePanel();
  fixtures.deck = deck({ positions: [position("in-repertoire")] });
  await rerenderPracticePanel();

  expect(fixtures.setDeck).toHaveBeenCalledTimes(1);
  const update = fixtures.setDeck.mock.calls[0][0] as (value: unknown) => { positions: unknown };
  expect(update(fixtures.deck).positions).toBe(extended);
});

test.each([
  {
    name: "EP",
    raw: "4k3/8/8/3p4/8/8/4P3/4K3 w - d6 0 2",
    canonical: "4k3/8/8/3p4/8/8/4P3/4K3 w - - 12 8",
  },
  {
    name: "castling",
    raw: "4k3/8/8/3p4/8/8/4P3/R3K2R w HA - 0 2",
    canonical: "4k3/8/8/3p4/8/8/4P3/R3K2R w KQ - 12 8",
  },
])(
  "persists an unchanged-answer $name duplicate removal from real syncDeck",
  async ({ raw, canonical }) => {
    const actual = await vi.importActual<typeof import("@/components/files/opening")>(
      "@/components/files/opening",
    );
    const tree = defaultTree().root;
    const node = createNode({
      fen: canonical,
      move: parseUci("d7d5")!,
      san: "d5",
      halfMoves: 14,
    });
    node.children.push(
      createNode({ fen: canonical, move: parseUci("e2e4")!, san: "e4", halfMoves: 15 }),
    );
    tree.children.push(node);
    const [fresh] = actual.buildFromTree(tree, "white", []);
    expect(fresh).toMatchObject({ fen: canonical, answer: "e4" });
    const first = { ...fresh, fen: raw, card: { ...fresh.card, reps: 4 } };
    const last = { ...fresh, card: { ...fresh.card, reps: 9 } };
    fixtures.deck = deck({ positions: [first, last] });
    const inputBefore = structuredClone(fixtures.deck);
    fixtures.tree.root = tree;
    fixtures.setDeck.mockClear();
    fixtures.syncDeck
      .mockClear()
      .mockImplementation((...args) =>
        actual.syncDeck(...(args as Parameters<typeof actual.syncDeck>)),
      );

    await rerenderPracticePanel();

    expect(fixtures.syncDeck).toHaveBeenCalledOnce();
    const result = fixtures.syncDeck.mock.results[0].value;
    expect(result).toMatchObject({ added: 0, updated: 0, reordered: false });
    expect(result.positions).toEqual([last]);
    expect(result.positions[0].card).toBe(last.card);
    expect(fixtures.deck).toEqual(inputBefore);
    expect(fixtures.setDeck).toHaveBeenCalledOnce();
    const update = fixtures.setDeck.mock.calls[0][0];
    expect(typeof update).toBe("function");
    expect(update(fixtures.deck)).toEqual({ ...fixtures.deck, positions: [last] });
    expect(result.removed).toBe(1);
  },
);

test("re-diffs an unchanged tree when the practised side or start changes", async () => {
  fixtures.syncDeck.mockClear();
  fixtures.tree.headers = { orientation: "black", start: [] };
  await rerenderPracticePanel();
  expect(fixtures.syncDeck).toHaveBeenCalledTimes(1);
  expect(syncedSources(0)[0].color).toBe("black");

  fixtures.tree.headers = { orientation: "black", start: [0] };
  await rerenderPracticePanel();
  expect(fixtures.syncDeck).toHaveBeenCalledTimes(2);
  expect(syncedSources(1)[0].start).toEqual([0]);
});

test("a sync reads the file's open tabs and, while one cannot be inspected, retains every card", async () => {
  const latestTabs = [fixtures.currentTab, { value: "other-tab" }];
  fixtures.atomStore.get.mockReturnValue(latestTabs);
  fixtures.collectOpenTabTrees.mockReturnValueOnce({ trees: [], unreadable: true });
  fixtures.syncDeck.mockClear();
  fixtures.tree.root = { ...fixtures.tree.root };
  await rerenderPracticePanel();
  expect(fixtures.collectOpenTabTrees).toHaveBeenCalledWith({
    tabs: latestTabs,
    currentTabId: fixtures.currentTab.value,
    file: "file-a",
  });
  const retained = fixtures.syncDeck.mock.calls[0][2] as ReadonlySet<string>;
  expect(retained).toEqual(
    new Set(fixtures.deck.positions.map((card: { fen: string }) => getBoardState(card.fen))),
  );
});

test("persists a changed answer even when no position was added or removed", async () => {
  const promoted = [{ ...position("in-repertoire"), answer: "d4" }];
  fixtures.syncDeck.mockReturnValue({
    added: 0,
    positions: promoted,
    removed: 0,
    updated: 1,
    reordered: false,
    dropped: [],
  });
  fixtures.setDeck.mockClear();
  fixtures.tree.root = {};
  await rerenderPracticePanel();

  expect(fixtures.setDeck).toHaveBeenCalledTimes(1);
  const update = fixtures.setDeck.mock.calls[0][0] as (value: unknown) => { positions: unknown };
  expect(update(fixtures.deck).positions).toBe(promoted);
});

test("persists a reordering of the same cards", async () => {
  const reorderedDeck = [position("second"), position("in-repertoire")];
  fixtures.syncDeck.mockReturnValue({
    added: 0,
    positions: reorderedDeck,
    removed: 0,
    updated: 0,
    reordered: true,
    dropped: [],
  });
  fixtures.setDeck.mockClear();
  fixtures.tree.root = {};
  await rerenderPracticePanel();

  expect(fixtures.setDeck).toHaveBeenCalledTimes(1);
});

test("a committed rating does not re-diff an unchanged tree", async () => {
  fixtures.syncDeck.mockClear();
  fixtures.deck = deck({ positions: [position("in-repertoire")], status: "write-pending" });
  await rerenderPracticePanel();
  fixtures.deck = deck({ positions: [position("in-repertoire", { due: "2026-09-30", reps: 1 })] });
  await rerenderPracticePanel();

  expect(fixtures.syncDeck).not.toHaveBeenCalled();
});

test("defers deck sync until the retained view is released", async () => {
  const store = fixtures.tree as typeof fixtures.tree & {
    getState: () => typeof fixtures.tree;
  };
  store.getState = () => store;
  const deferredStore = store as unknown as Parameters<typeof deferTreeView>[0];
  deferTreeView(deferredStore);
  fixtures.syncDeck.mockClear();
  fixtures.tree.root = { children: [] };
  await rerenderPracticePanel();

  expect(fixtures.syncDeck).not.toHaveBeenCalled();

  releaseTreeView(deferredStore);
  await act(async () => {});
  expect(fixtures.syncDeck).toHaveBeenCalledOnce();
});

test("does not create a native deck when an empty tree yields no positions", async () => {
  fixtures.setDeck.mockClear();
  fixtures.syncDeck.mockClear();
  fixtures.deck = deck({ positions: [] });
  fixtures.tree.root = {};
  await rerenderPracticePanel();

  expect(fixtures.syncDeck).toHaveBeenCalledOnce();
  expect(fixtures.setDeck).not.toHaveBeenCalled();
});

test("renders and dismisses only unacknowledged unapplied reviews", async () => {
  fixtures.deck = deck({ unappliedReviews: 2, orphansAcknowledged: false });
  await rerenderPracticePanel();
  expect(container?.textContent).toContain("Board.Practice.UnappliedReviews:2");
  const dismiss = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.DismissUnappliedReviews"),
  );
  await act(async () => dismiss?.click());
  expect(fixtures.setDeck).toHaveBeenCalledWith({ type: "acknowledge" });

  fixtures.deck = deck({ unappliedReviews: 0, orphansAcknowledged: false });
  await rerenderPracticePanel();
  expect(container?.textContent).not.toContain("Board.Practice.UnappliedReviews");
});

test.each([
  { halfMoves: 2, answer: "Nf3", expected: "2. Nf3", notation: "english" },
  { halfMoves: 2, answer: "Nf3", expected: "2. ♘f3", notation: "symbols" },
  { halfMoves: 1, answer: "e5", expected: "1... e5", notation: "english" },
])(
  "renders the exact positions card label $expected",
  async ({ halfMoves, answer, expected, notation }) => {
    // jsdom lays nothing out: the list's virtualiser reads `offsetHeight`.
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(300);
    fixtures.moveNotation = notation;
    fixtures.node = { halfMoves, san: "e4" };
    fixtures.tree.headers = { orientation: halfMoves % 2 === 0 ? "white" : "black", start: [] };
    fixtures.deck = deck({ positions: [{ ...position("in-repertoire"), answer }] });
    await rerenderPracticePanel();
    const showPositions = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
      button.textContent?.includes("Board.Practice.ShowAll"),
    );
    await act(async () => showPositions?.click());

    const dialog = container?.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const labels = [...(dialog?.querySelectorAll("div") ?? [])]
      .filter((element) => element.children.length === 0)
      .map((element) => element.textContent);
    expect(labels).toContain(expected);
    height.mockRestore();
  },
);

test.each([
  { halfMoves: 2, san: "e5", expected: "1... e5" },
  { halfMoves: 1, san: "e4", expected: "1. e4" },
])("renders the exact logs card label $expected", async ({ halfMoves, san, expected }) => {
  fixtures.node = { halfMoves, san };
  fixtures.tree.headers = { orientation: halfMoves % 2 === 0 ? "white" : "black", start: [] };
  fixtures.loadPracticeReviews.mockResolvedValueOnce({
    entries: [
      {
        id: "numbered-log",
        entry: JSON.stringify({ due: "2026-09-22", fen: "in-repertoire", rating: 3 }),
      },
    ],
    nextCursor: null,
  });
  const showLogs = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.ShowLogs"),
  );
  await act(async () => showLogs?.click());
  await vi.waitFor(() =>
    expect(
      container?.querySelector('[data-practice-entry-id="numbered-log"]')?.firstElementChild
        ?.textContent,
    ).toBe(expected),
  );
});

test("logs show the review date instead of the card's previous due date", async () => {
  const due = "2026-09-22T00:00:00.000Z";
  const review = "2026-11-12T12:00:00.000Z";
  fixtures.loadPracticeReviews.mockResolvedValueOnce({
    entries: [
      {
        id: "review-date",
        entry: JSON.stringify({ due, review, fen: "in-repertoire", rating: 3 }),
      },
    ],
    nextCursor: null,
  });
  const showLogs = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.ShowLogs"),
  );
  expect(showLogs).toBeDefined();
  await act(async () => showLogs?.click());

  const log = container?.querySelector('[data-practice-entry-id="review-date"]');
  expect(log?.textContent).toContain(`date:${review}`);
  expect(log?.textContent).not.toContain(`date:${due}`);
});

test("pages logs in backend order until the cursor is exhausted and keeps off-repertoire FENs", async () => {
  const entry = (id: string, fen: string) => ({
    id,
    entry: JSON.stringify({ due: "2026-09-22", fen, rating: 3 }),
  });
  fixtures.loadPracticeReviews
    .mockResolvedValueOnce({
      entries: [entry("one", "in-repertoire"), entry("two", "gone")],
      nextCursor: "next",
    })
    .mockResolvedValueOnce({ entries: [entry("three", "in-repertoire")], nextCursor: null });
  const showLogs = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.ShowLogs"),
  );
  await act(async () => showLogs?.click());
  await vi.waitFor(() =>
    expect(container?.querySelectorAll("[data-practice-entry-id]")).toHaveLength(2),
  );
  expect(
    [...container!.querySelectorAll<HTMLElement>("[data-practice-entry-id]")].map(
      (node) => node.dataset.practiceEntryId,
    ),
  ).toEqual(["one", "two"]);
  expect(container?.textContent).toContain("gone");

  const loadMore = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.LoadMore"),
  );
  await act(async () => loadMore?.click());
  await vi.waitFor(() =>
    expect(container?.querySelectorAll("[data-practice-entry-id]")).toHaveLength(3),
  );
  expect(
    [...container!.querySelectorAll<HTMLElement>("[data-practice-entry-id]")].map(
      (node) => node.dataset.practiceEntryId,
    ),
  ).toEqual(["one", "two", "three"]);
  expect(container?.textContent).not.toContain("Board.Practice.LoadMore");
});

test("keeps existing logs and cursor after a failed page", async () => {
  fixtures.loadPracticeReviews
    .mockResolvedValueOnce({
      entries: [
        {
          id: "kept",
          entry: JSON.stringify({ due: "2026-09-22", fen: "in-repertoire", rating: 3 }),
        },
      ],
      nextCursor: "retry",
    })
    .mockRejectedValueOnce({ tag: "backend-error", category: "io", message: "I/O failure" });
  const showLogs = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.ShowLogs"),
  );
  await act(async () => showLogs?.click());
  await vi.waitFor(() =>
    expect(container?.querySelectorAll("[data-practice-entry-id]")).toHaveLength(1),
  );
  const loadMore = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.LoadMore"),
  );
  await act(async () => loadMore?.click());
  await vi.waitFor(() =>
    expect(container?.textContent).toContain(
      "Board.Practice.LogsLoadFailed:Common.ConfirmationError.unexpected",
    ),
  );
  expect(container?.querySelectorAll("[data-practice-entry-id]")).toHaveLength(1);
  expect(container?.textContent).toContain("Board.Practice.LoadMore");
});

test("drops a late log page after the modal closes", async () => {
  let release!: (value: { entries: any[]; nextCursor: null }) => void;
  fixtures.loadPracticeReviews.mockImplementationOnce(
    () => new Promise((resolve) => (release = resolve)),
  );
  const showLogs = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.ShowLogs"),
  );
  await act(async () => showLogs?.click());
  const close = container?.querySelector<HTMLButtonElement>('button[aria-label="close"]');
  await act(async () => close?.click());
  release({
    entries: [{ id: "late", entry: JSON.stringify({ due: "2026-09-22", fen: "gone", rating: 3 }) }],
    nextCursor: null,
  });
  await act(async () => Promise.resolve());
  expect(container?.textContent).not.toContain("late");
});

test("drops a log page that started before the deck generation changed", async () => {
  let release!: (value: { entries: any[]; nextCursor: null }) => void;
  fixtures.loadPracticeReviews.mockImplementationOnce(
    () => new Promise((resolve) => (release = resolve)),
  );
  const showLogs = [...(container?.querySelectorAll("button") ?? [])].find((button) =>
    button.textContent?.includes("Board.Practice.ShowLogs"),
  );
  await act(async () => showLogs?.click());

  fixtures.deck = deck({ generation: 1 });
  await rerenderPracticePanel();
  release({
    entries: [{ id: "reset-late", entry: JSON.stringify({ due: "2026-09-22", fen: "gone" }) }],
    nextCursor: null,
  });
  await act(async () => Promise.resolve());
  expect(container?.textContent).not.toContain("reset-late");
});

test("countdown ticks from timedRunAtom", async () => {
  vi.useFakeTimers();
  try {
    fixtures.timedRun = {
      phase: "running",
      id: "run-clock",
      deadline: Date.now() + 65_000,
    };
    await rerenderPracticePanel();
    expect(container?.textContent).toContain("Board.Practice.RunCountdown:1:05");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(PRACTICE_RUN_COUNTDOWN_TICK_MS);
    });
    expect(container?.textContent).toContain("Board.Practice.RunCountdown:1:04");
  } finally {
    vi.useRealTimers();
  }
});

test("a preparation run's card names the opponent's other move order", async () => {
  fixtures.practiceState = { phase: "waiting", positionKey: "in-repertoire", currentFen: "root" };
  const running = {
    phase: "running",
    id: "run-order",
    deadline: Date.now() + 65_000,
    currentSegment: { tabId: "practice-tab", status: "active" },
    transpositions: {
      opponent: "Poysti",
      orders: new Map([["in-repertoire", { moves: ["f5", "g3", "O-O"], startHalfMoves: 1 }]]),
    },
  };
  fixtures.timedRun = running;
  await rerenderPracticePanel();
  const note = () => container?.querySelector("[data-practice-transposed]");
  expect(note()?.textContent).toBe("Board.Practice.TheirOrder:Poysti 1...\u00a0f5 2.\u00a0g3 O-O");
  // A name that shortens to nothing reads "Player".
  fixtures.timedRun = { ...running, transpositions: { ...running.transpositions, opponent: "" } };
  await rerenderPracticePanel();
  expect(note()?.textContent).toMatch(
    /^Board\.Practice\.TheirOrder:Databases\.OpeningTree\.Player /,
  );

  // Another position of the run, the run's segment in another tab or still waiting for its tab,
  // or a run that has ended, names nothing.
  fixtures.practiceState = { phase: "waiting", positionKey: "elsewhere", currentFen: "root" };
  await rerenderPracticePanel();
  expect(note()).toBeNull();
  fixtures.practiceState = { phase: "waiting", positionKey: "in-repertoire", currentFen: "root" };
  for (const ended of [
    { ...running, currentSegment: { tabId: "other-tab", status: "active" } },
    { ...running, currentSegment: { tabId: "practice-tab", status: "waiting" } },
    { ...running, phase: "finished" },
  ]) {
    fixtures.timedRun = ended;
    await rerenderPracticePanel();
    expect(note()).toBeNull();
  }
});

test("the run summary renders from practiceRunSummaryFamily", async () => {
  fixtures.runSummary = {
    positions: 4,
    correct: 3,
    incorrect: 1,
    elapsedMs: 125_000,
    sessionId: "run-7",
  };
  await rerenderPracticePanel();
  expect(container?.textContent).toContain("Board.Practice.RunSummary:2:05:4:3:1:75");
  // f-20261212-03: the run's summary offers the Coach's feedback on the run's stored session.
  expect(
    container
      ?.querySelector('[data-testid="practice-feedback-offer"]')
      ?.getAttribute("data-session"),
  ).toBe("run-7");
});

async function rerenderPracticePanel() {
  await act(async () =>
    root?.render(
      <TreeStateContext.Provider value={fixtures.tree as any}>
        <WorkspaceTabScope tabId={"practice-tab"}>
          <PracticePanel />
        </WorkspaceTabScope>
      </TreeStateContext.Provider>,
    ),
  );
}

test("while the settled tree is behind the edit, no deck is synced from it", async () => {
  fixtures.syncDeck.mockClear();
  const after = { ...defaultTree().root };
  fixtures.tree.root = after;
  await rerenderPracticePanel();
  expect(fixtures.syncDeck).toHaveBeenCalled();
  expect(
    fixtures.syncDeck.mock.calls.every((_, index) => syncedSources(index)[0].root === after),
  ).toBe(true);
});

test("a chapter switch with an edit never syncs the previous tree into the new chapter's deck", async () => {
  const after = { ...defaultTree().root };
  fixtures.syncDeck.mockClear();
  // The new chapter's deck is already loaded; its tree reaches the panel in the same update.
  fixtures.tabFile = { ...practiceFile, handle: { id: { id: "file-b" } } };
  fixtures.tree.root = after;
  await rerenderPracticePanel();
  expect(fixtures.syncDeck).toHaveBeenCalled();
  expect(
    fixtures.syncDeck.mock.calls.every((_, index) => syncedSources(index)[0].root === after),
  ).toBe(true);
});

test("the Train counts are marked busy while the deck is not synced with the edited tree", async () => {
  const counts = () =>
    [...container!.querySelectorAll("[aria-busy]")].filter((element) =>
      element.textContent?.includes("Board.Practice.Due"),
    );
  expect(counts()).toEqual([]);
  // Every element the panel marked busy at some point during the edit, in mutation order.
  const marked: string[] = [];
  const collect = (records: MutationRecord[]) => {
    for (const record of records) {
      const target = record.target as Element;
      if (record.oldValue !== "true" && target.textContent?.includes("Board.Practice.Due")) {
        marked.push(record.oldValue ?? "unset");
      }
    }
  };
  const observer = new MutationObserver(collect);
  observer.observe(container!, {
    attributes: true,
    attributeOldValue: true,
    subtree: true,
    attributeFilter: ["aria-busy"],
  });
  try {
    fixtures.tree.root = { ...defaultTree().root };
    await rerenderPracticePanel();
  } finally {
    collect(observer.takeRecords());
    observer.disconnect();
  }
  // The counts went busy (from unset) and came back.
  expect(marked).toContain("unset");
  expect(counts()).toEqual([]);
});

async function remountPanel() {
  // The fake tree store does not notify, so mount afresh on the changed fixtures.
  await act(async () => root?.unmount());
  container?.remove();
  ({ root, container } = renderPanel());
}

function pauseNote() {
  return container?.querySelector("[data-practice-paused]");
}

test("a paused chapter tab still trains and says where it is left out", async () => {
  fixtures.tree.headers = {
    orientation: "white",
    start: [],
    other: { Training: "paused" },
  } as unknown as typeof fixtures.tree.headers;
  await remountPanel();
  await vi.waitFor(() => expect(pauseNote()?.getAttribute("data-practice-paused")).toBe("chapter"));
  expect(pauseNote()?.textContent).toContain("Board.Practice.PausedChapter");
});

test("an unpaused chapter tab shows no pause note", async () => {
  await remountPanel();
  expect(pauseNote()).toBeNull();
});

test("a repertoire tab notes a wholly or partly paused file and nothing for an unread one", async () => {
  const game = (trainingPaused: boolean) => ({ tree: {}, trainingPaused });
  fixtures.treeTab = true;
  fixtures.repertoireDocument = { ...fixtures.repertoireDocument, games: [game(true), game(true)] };
  await remountPanel();
  await vi.waitFor(() =>
    expect(pauseNote()?.getAttribute("data-practice-paused")).toBe("repertoire"),
  );
  expect(pauseNote()?.textContent).toContain("Board.Practice.PausedRepertoire");

  fixtures.repertoireDocument = {
    ...fixtures.repertoireDocument,
    games: [game(true), game(false)],
  };
  await remountPanel();
  await vi.waitFor(() => expect(pauseNote()?.getAttribute("data-practice-paused")).toBe("some"));
  expect(pauseNote()?.textContent).toContain("Board.Practice.PausedSome");

  // A tree tab ignores the root headers; an unknown state shows nothing.
  fixtures.tree.headers = {
    orientation: "white",
    start: [],
    other: { Training: "paused" },
  } as unknown as typeof fixtures.tree.headers;
  fixtures.repertoireDocument = { ...fixtures.repertoireDocument, games: [{ tree: null }] };
  await remountPanel();
  expect(pauseNote()).toBeNull();
});

test("a chapter's tab offers its whole repertoire only where that trains more", async () => {
  const game = (trainingPaused: boolean) => ({ tree: {}, trainingPaused });
  const document = { ...fixtures.repertoireDocument, games: [game(false), game(false)] };
  const offered = () =>
    container?.querySelector("[data-test-whole-repertoire]")?.textContent ?? null;
  fixtures.repertoireDocument = document;
  await remountPanel();
  await vi.waitFor(() => expect(offered()).toBe("practice-tab opening.pgn"));
  // With one chapter paused the others still train.
  fixtures.repertoireDocument = { ...document, games: [game(true), game(false)] };
  await remountPanel();
  await vi.waitFor(() => expect(offered()).toBe("practice-tab opening.pgn"));

  const hidden: [string, () => void][] = [
    ["the whole tree is open", () => (fixtures.treeTab = true)],
    ["one chapter", () => (fixtures.repertoireDocument = { ...document, games: [game(false)] })],
    [
      "every chapter paused",
      () => (fixtures.repertoireDocument = { ...document, games: [game(true), game(true)] }),
    ],
    ["the file was not read", () => (fixtures.repertoireDocument = { status: "failed" })],
    [
      "not a repertoire",
      () => (fixtures.tabFile = { ...practiceFile, metadata: { type: "game", tags: [] } }),
    ],
    [
      "a run is on",
      () => (fixtures.timedRun = { phase: "running", id: "run", deadline: Date.now() + 60_000 }),
    ],
  ];
  for (const [reason, change] of hidden) {
    fixtures.treeTab = false;
    fixtures.tabFile = practiceFile;
    fixtures.timedRun = null;
    fixtures.repertoireDocument = document;
    change();
    await remountPanel();
    await act(async () => undefined);
    expect({ reason, offered: offered() }).toEqual({ reason, offered: null });
  }
});
