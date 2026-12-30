import { RUNNING_TURN_IDENTITY } from "@/tests/runningTurn";
import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  CoachChangeRecord,
  ConnectionSummary,
  DatabaseHandle,
  NormalizedGame,
  PersonalGameLink,
  TrainingPlanState,
} from "@/bindings";
import { photoDropConsumer } from "@/components/coach/photoDropRouting";
import { activeTabAtom, focusLandingFamily, tabFamily, tabsAtom } from "@/state/atoms";
import type { Tab } from "@/state/workspaceTypes";
import { gameOriginKey } from "@/utils/tabs";
import { computeAnalysisKey, computeGameContentId } from "@/utils/coach/reviewDocuments";
import { resetPlanProposalRequestTimerForTests } from "@/components/coach/coachPageState";
import { coachConnectionsAtom, coachSelectionAtom } from "@/state/coach";
import {
  personalCoachNoticeAcceptedAtom,
  personalConversationAtom,
  personalAttachmentsAtom,
  personalDraftAtom,
  personalRunningTurnAtom,
} from "@/state/personalCoach";
import { personalCoachSetupCardDismissedAtom } from "@/state/personalCoachIntro";
import { resetPersonalTurnForTests } from "@/state/personalCoachTurns";
import enUS from "@/translation/en-US.json";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { locateGameMove } from "@/components/panels/coach/CoachSegments";

const mocks = vi.hoisted(() => ({
  coachAvailable: vi.fn(),
  coachConnectionHandles: vi.fn(),
  coachConnections: vi.fn(),
  coachModels: vi.fn(),
  coachChatChoosePictures: vi.fn(),
  prepareNativeRead: vi.fn(),
  cancelNativeRead: vi.fn(),
  personalTurn: vi.fn(),
  notebookListCoachChanges: vi.fn(),
  notebookUndoCoachChange: vi.fn(),
  notebookListEntries: vi.fn(),
  notebookGetTrainingPlan: vi.fn(),
  reviewCacheQueryReviewedWindow: vi.fn(),
  navigate: vi.fn(),
  getDbGame: vi.fn(),
  getGames: vi.fn(),
  lexPgn: vi.fn(),
  resolveLinkedGame: vi.fn(async () => null),
  getDatabases: vi.fn(),
  openDatabaseGame: vi.fn(),
  miniBoard: vi.fn(),
}));

vi.mock("@/components/common/MiniBoard", () => ({
  MiniBoard: (props: Record<string, unknown>) => {
    mocks.miniBoard(props);
    return null;
  },
}));

vi.mock("@/platform/tauri", () => ({
  tauriSubscriptions: {
    personalToolRequest: async () => () => {},
    personalToolCancel: async () => () => {},
    pgnFileDrag: async () => () => {},
    speechPlayback: async () => () => {},
    voiceInput: async () => () => {},
  },
  tauri: {
    speechPlaybackControl: async () => true,
    coachAvailable: mocks.coachAvailable,
    coachConnectionHandles: mocks.coachConnectionHandles,
    coachConnections: mocks.coachConnections,
    coachModels: mocks.coachModels,
    coachChatChoosePictures: mocks.coachChatChoosePictures,
    prepareNativeRead: mocks.prepareNativeRead,
    cancelNativeRead: mocks.cancelNativeRead,
    personalTurn: mocks.personalTurn,
    notebookListCoachChanges: mocks.notebookListCoachChanges,
    notebookUndoCoachChange: mocks.notebookUndoCoachChange,
    notebookListEntries: mocks.notebookListEntries,
    notebookGetTrainingPlan: mocks.notebookGetTrainingPlan,
    reviewCacheQueryReviewedWindow: mocks.reviewCacheQueryReviewedWindow,
    getDbGame: mocks.getDbGame,
    getGames: mocks.getGames,
    lexPgn: mocks.lexPgn,
    resolveLinkedGame: mocks.resolveLinkedGame,
  },
}));

// Step 9: a game link opens the game through the real `openReviewedGame`; only the source
// listing and the new tab's creation are replaced.
vi.mock("@/utils/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/db")>()),
  getDatabases: mocks.getDatabases,
}));
vi.mock("@/utils/databaseGame", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/databaseGame")>()),
  openDatabaseGame: mocks.openDatabaseGame,
}));

vi.mock("@/platform/native", () => ({
  platform: vi.fn(() => "linux"),
  warn: vi.fn(() => Promise.resolve()),
  error: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => () => ({}),
  useNavigate: () => mocks.navigate,
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) =>
    select({ location: { pathname: "/coach" } }),
}));

const translations = enUS.translation as Record<string, string>;

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, params?: Record<string, unknown>) => {
      let text = translations[key] ?? key;
      if (params) {
        for (const [k, v] of Object.entries(params)) {
          text = text.replaceAll(`{{${k}}}`, String(v));
        }
      }
      return text;
    },
    i18n: { language: "en-US" },
  }),
}));

import { TreeStateContext } from "@/components/common/TreeStateContext";
import { closeTreeStore, createTreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { defaultTree } from "@/utils/treeReducer";
import type { LocalEngine } from "@/utils/engines";
import PersonalCoachPanel from "./PersonalCoachPanel";
import { coachReadingAtom } from "./coachReading";
import type { PersonalCoachBoardContext } from "./usePersonalCoachSend";

const CONN_1: ConnectionSummary = {
  handle: "conn-1",
  kind: "api",
  label: "OpenAI",
  address: "https://api.openai.com/v1",
  hasKey: true,
  account: null,
  status: "ready",
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function mount(ui: ReactElement, store: ReturnType<typeof createStore>) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(
      <Provider store={store}>
        <MantineProvider>{ui}</MantineProvider>
      </Provider>,
    );
  });
  return container;
}

async function rerender(ui: ReactElement, store: ReturnType<typeof createStore>) {
  await act(async () => {
    root!.render(
      <Provider store={store}>
        <MantineProvider>{ui}</MantineProvider>
      </Provider>,
    );
  });
}

const preview = () => document.querySelector('[data-testid="engine-line-preview"]');

/** What the open preview board was given. */
function previewedPosition() {
  expect(preview()).not.toBeNull();
  const { fen, lastMove } = previewProps();
  return { fen, lastMove };
}

const previewProps = () => mocks.miniBoard.mock.calls.at(-1)![0];

async function pointer(element: Element, type: "mouseover" | "mouseout") {
  await act(async () => {
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, relatedTarget: document.body }));
  });
}

/** Focus as the keyboard gives it: jsdom has no tab order, so it is told the focus is visible. */
async function tabTo(element: HTMLElement) {
  const matches = element.matches.bind(element);
  vi.spyOn(element, "matches").mockImplementation(
    (selector) => selector === ":focus-visible" || matches(selector),
  );
  await act(async () => element.focus());
}

async function click(element: Element | null) {
  expect(element).not.toBeNull();
  await act(async () => {
    (element as HTMLElement).click();
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (!HTMLElement.prototype.scrollTo) {
    HTMLElement.prototype.scrollTo = vi.fn();
  }
  vi.resetAllMocks();
  resetPersonalTurnForTests();
  resetPlanProposalRequestTimerForTests();
  localStorage.clear();
  installMatchMediaStub();
  installResizeObserverStub();
  mocks.coachAvailable.mockResolvedValue(true);
  mocks.coachConnectionHandles.mockResolvedValue(["conn-1"]);
  mocks.coachConnections.mockResolvedValue([CONN_1]);
  mocks.coachModels.mockResolvedValue({
    models: [{ id: "gpt-test", name: "GPT Test", effortLevels: [], defaultEffort: null }],
  });
  mocks.prepareNativeRead.mockResolvedValue("ticket-1");
  mocks.cancelNativeRead.mockResolvedValue(undefined);
  mocks.notebookListCoachChanges.mockResolvedValue([]);
  mocks.notebookUndoCoachChange.mockResolvedValue(undefined);
  mocks.notebookListEntries.mockResolvedValue({ entries: [], total: 1 });
  mocks.notebookGetTrainingPlan.mockResolvedValue({
    plan: null,
    setupDismissed: false,
  } satisfies TrainingPlanState);
  mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows: [], cut: false });
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
});

const engine = {
  type: "local",
  id: "engine-1",
  name: "Engine",
  handle: { id: { id: "engine-ref" }, kind: "engine" },
  loaded: true,
  settings: [],
} as unknown as LocalEngine;

let tabCount = 0;
const openTabs: string[] = [];

function boardTab(moves: string[] = ["e4", "e5"]) {
  const tab = `board-coach-tab-${tabCount++}`;
  openTabs.push(tab);
  const tree = createTreeStore(tab);
  tree.getState().setState(defaultTree());
  tree.getState().makeMoves({ payload: moves });
  return { tab, tree };
}

afterEach(() => {
  for (const tab of openTabs.splice(0)) closeTreeStore(tab);
});

async function readyStore() {
  const store = createStore();
  await store.set(coachConnectionsAtom);
  store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
  store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
  return store;
}

function atBoard(
  tree: ReturnType<typeof createTreeStore>,
  board: PersonalCoachBoardContext,
  props: { openEngines?: () => void } = {},
) {
  return (
    <WorkspaceTabScope tabId={board.tab}>
      <TreeStateContext.Provider value={tree}>
        <PersonalCoachPanel openSettings={vi.fn()} board={board} {...props} />
      </TreeStateContext.Provider>
    </WorkspaceTabScope>
  );
}

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const AFTER_E4_E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

function boardAnswer(path: number[]) {
  return {
    id: "a1",
    role: "assistant" as const,
    state: "completed" as const,
    text: "Play [[Nf3 Nc6]].",
    turnId: "turn-1",
    changes: {
      status: "loaded" as const,
      changes: [
        {
          entryDate: null,
          id: "change-1",
          changedAt: 1,
          turnId: "turn-1",
          action: "written",
          entryId: "entry-1",
          entryKind: "coachNote",
          entryTitle: "Likes open games",
          undone: false,
          canUndo: true,
        } satisfies CoachChangeRecord,
      ],
    },
    segments: [
      { type: "text" as const, text: "Play " },
      { type: "line" as const, san: ["Nf3", "Nc6"], uci: ["g1f3", "b8c6"], startFen: null },
      { type: "text" as const, text: "." },
    ],
    board: {
      failedLines: 1,
      fen: AFTER_E4_E5,
      path,
    },
  };
}

describe("the one Coach in a board panel (step 4, K1)", () => {
  test("without any AI connection the board's panel says how to connect one", async () => {
    mocks.coachConnections.mockResolvedValue([]);
    const store = createStore();
    await store.set(coachConnectionsAtom);
    const { tab, tree } = boardTab();
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.textContent).toContain(translations["PersonalCoach.NoConnection"]),
    );
    expect(el.querySelector("textarea")).toBeNull();
  });

  test("without an engine it says so, offers the engines page and still answers, without the board", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    const openEngines = vi.fn();
    const el = await mount(
      atBoard(tree, { tab, tree, engine: null, referenceDb: null }, { openEngines }),
      store,
    );
    await vi.waitFor(() => expect(el.textContent).toContain(translations["Coach.NoEngine"]));
    const body = el.querySelector('[data-testid="personal-coach-body"]');
    expect(
      photoDropConsumer({ drop: "d", position: { window: "main", x: 0, y: 0 } }, () => body),
    ).not.toBeNull();
    await click(
      Array.from(el.querySelectorAll("button")).find(
        (b) => b.textContent === translations["Coach.OpenEngines"],
      ) ?? null,
    );
    expect(openEngines).toHaveBeenCalled();

    mocks.getDatabases.mockResolvedValue({ databases: [], unread: [] });
    mocks.personalTurn.mockResolvedValue({ type: "completed", text: "Yes.", segments: [] });
    await act(async () => store.set(personalDraftAtom, "How do I add an engine?"));
    const send = el.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    await click(send);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const [, , input] = mocks.personalTurn.mock.calls[0];
    expect(input.question).toBe("How do I add an engine?");
    expect(input).not.toHaveProperty("board");
  });

  test("while the engine list loads a question waits instead of losing its board", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    const el = await mount(
      atBoard(tree, { tab, tree, engine: undefined, referenceDb: null }),
      store,
    );
    await act(async () => store.set(personalDraftAtom, "What should I play?"));
    const send = () => el.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    await vi.waitFor(() => expect(send()).not.toBeNull());
    expect(el.textContent).not.toContain(translations["Coach.NoEngine"]);
    expect(send().disabled).toBe(true);
    await click(send());
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test.each([false, true])(
    "without notes the board keeps the filled small button and never shows the start card (step 10, U3; Not now stored: %s)",
    async (dismissed) => {
      mocks.notebookListEntries.mockResolvedValue({ entries: [], total: 0 });
      const store = await readyStore();
      store.set(personalCoachSetupCardDismissedAtom, dismissed);
      const { tab, tree } = boardTab();
      const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      await vi.waitFor(() =>
        expect(el.querySelector('[data-testid="personal-coach-setup-button"]')).not.toBeNull(),
      );
      const setupButton = el.querySelector('[data-testid="personal-coach-setup-button"]')!;
      expect(setupButton.getAttribute("data-variant")).toBe("filled");
      expect(setupButton.textContent).toBe(translations["PersonalCoach.Setup.Button"]);
      expect(el.querySelector('[data-testid="personal-coach-setup-card"]')).toBeNull();
    },
  );

  test("a running turn names the line the engine checks and the line looked up in the database", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(personalRunningTurnAtom, {
      question: "Plan?",
      text: "",
      activity: { source: "engine", text: null, line: ["Nf3", "Nc6"] },
      stopping: false,
      orphaned: false,
      ...RUNNING_TURN_IDENTITY,
    });
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-running"]')?.textContent).toMatch(
        /The engine is checking .*f3.*c6/,
      ),
    );
    await act(async () =>
      store.set(personalRunningTurnAtom, {
        question: "Plan?",
        text: "",
        activity: { source: "database", text: null, line: ["Nf3"] },
        stopping: false,
        orphaned: false,
        ...RUNNING_TURN_IDENTITY,
      }),
    );
    expect(el.querySelector('[data-testid="personal-coach-running"]')?.textContent).toMatch(
      /Looking up .*f3 in the reference database/,
    );
  });

  test("an answer shows its lines, the failed-lines note and its change line with Undo, and inserts a line asked on another tab", async () => {
    const store = await readyStore();
    // The question was asked on another tab whose game took another route to the same position.
    const { tab, tree } = boardTab(["e4", "e5"]);
    store.set(personalConversationAtom, {
      id: "c",
      messages: [{ id: "q1", role: "user", text: "Plan?" }, boardAnswer([1, 0, 0])],
    });
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(el.querySelector('[data-testid="coach-line"]')).not.toBeNull());
    expect(el.textContent).toContain(translations["Coach.FailedLines"]);
    expect(el.textContent).toContain("Likes open games");
    expect(el.querySelector('[data-testid="personal-coach-changes"]')?.textContent).toMatch(/Undo/);
    const insert = el.querySelector(
      `[data-testid="coach-line"] button[aria-label="${translations["Coach.InsertLine"]}"]`,
    ) as HTMLButtonElement | null;
    expect(insert).not.toBeNull();
    expect(insert!.disabled).toBe(false);
    await click(insert);
    const root = tree.getState().root;
    // The line went into the game as moves after 1. e4 e5.
    expect(root.children[0].children[0].children.some((child) => child.san === "Nf3")).toBe(true);
    expect(insert!.closest('[data-testid="coach-line"]')?.textContent).toMatch(/f3/);
  });

  test("in the dock a board answer's lines preview and are not offered for insertion", async () => {
    const store = await readyStore();
    store.set(personalConversationAtom, {
      id: "c",
      messages: [{ id: "q1", role: "user", text: "Plan?" }, boardAnswer([0, 0])],
    });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() => expect(el.querySelector('[data-testid="coach-line"]')).not.toBeNull());
    expect(
      el.querySelector(
        `[data-testid="coach-line"] button[aria-label="${translations["Coach.InsertLine"]}"]`,
      ),
    ).toBeNull();
    expect(
      el.querySelector(
        `[data-testid="coach-line"] button[aria-label="${translations["Coach.InsertUnavailable"]}"]`,
      ),
    ).toBeNull();
    expect(el.querySelector('[data-testid="coach-line"]')?.textContent).toMatch(/2\.\s*.*f3/);
    // The moves still preview: on hover, by keyboard, and pinned by a click.
    const [nf3, nc6] = el.querySelectorAll<HTMLElement>('[data-testid="coach-line"] button');
    await pointer(nf3, "mouseover");
    expect(previewedPosition().lastMove).toEqual(["g1", "f3"]);
    await pointer(nf3, "mouseout");
    expect(preview()).toBeNull();
    await tabTo(nc6);
    expect(previewedPosition().lastMove).toEqual(["b8", "c6"]);
    await act(async () => nc6.blur());
    expect(preview()).toBeNull();
    await click(nf3);
    await pointer(nf3, "mouseout");
    expect(previewedPosition().lastMove).toEqual(["g1", "f3"]);
    await click(nf3);
    expect(preview()).toBeNull();
    expect(el.textContent).toContain(translations["Coach.FailedLines"]);
  });

  describe("lines from other moments of the game (f-20261215-19)", () => {
    const AFTER_NF3 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2";
    // Not in the tab's game: 1.e4 c5.
    const AFTER_C5 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

    function linesAnswer() {
      const line = (startFen: string | null, ...san: string[]) => ({
        type: "line" as const,
        san,
        uci: [],
        startFen,
      });
      return {
        id: "a1",
        role: "assistant" as const,
        state: "completed" as const,
        text: "",
        segments: [
          line(null, "d4"),
          line(AFTER_NF3, "d6", "d4"),
          line(AFTER_E4, "c5"),
          line(AFTER_C5, "Nc3"),
        ],
        board: { fen: AFTER_E4_E5, path: [0, 0] },
      };
    }

    test("the move being read aloud is marked in its chip; the preview and the board stay", async () => {
      const store = await readyStore();
      const { tab, tree } = boardTab(["e4", "e5", "Nf3", "Nc6"]);
      tree.getState().goToStart();
      store.set(personalConversationAtom, {
        id: "c",
        messages: [{ id: "q1", role: "user", text: "The whole game?" }, linesAnswer()],
      });
      const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      await vi.waitFor(() =>
        expect(el.querySelectorAll('[data-testid="coach-line"]')).toHaveLength(4),
      );
      const spoken = () =>
        [...el.querySelectorAll("[data-spoken]")].map((mark) => mark.textContent);
      expect(spoken()).toEqual([]);
      // The second line's second move ("3.d4") is read.
      await act(async () => {
        store.set(coachReadingAtom, {
          jobId: "j",
          messageId: "a1",
          status: "playing",
          marker: "1:1",
          chunk: 0,
          sources: [],
          speed: 1,
          voice: null,
          byItself: false,
        });
      });
      expect(spoken()).toEqual(["3.d4"]);
      expect(el.querySelector("[data-previewed]")).toBeNull();
      expect(tree.getState().position).toEqual([]);
      // Another answer's reading marks nothing here.
      await act(async () => {
        store.set(coachReadingAtom, {
          jobId: "j",
          messageId: "other",
          status: "playing",
          marker: "1:1",
          chunk: 0,
          sources: [],
          speed: 1,
          voice: null,
          byItself: false,
        });
      });
      expect(spoken()).toEqual([]);
    });

    test("each line previews, is numbered and is inserted from its own start", async () => {
      const store = await readyStore();
      const { tab, tree } = boardTab(["e4", "e5", "Nf3", "Nc6"]);
      tree.getState().goToStart();
      store.set(personalConversationAtom, {
        id: "c",
        messages: [{ id: "q1", role: "user", text: "The whole game?" }, linesAnswer()],
      });
      const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      await vi.waitFor(() =>
        expect(el.querySelectorAll('[data-testid="coach-line"]')).toHaveLength(4),
      );
      const lines = [...el.querySelectorAll<HTMLElement>('[data-testid="coach-line"]')];
      expect(lines.map((line) => line.textContent)).toEqual([
        "2.d4",
        "2...d63.d4",
        "1...c5",
        "2.♘c3",
      ]);

      const move = [...lines[1].querySelectorAll("button")].find((b) => b.textContent === "d6")!;
      await pointer(move, "mouseover");
      expect(previewedPosition()).toEqual({
        fen: "rnbqkbnr/ppp2ppp/3p4/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3",
        lastMove: ["d7", "d6"],
      });
      expect(previewProps().orientation).toBe("white");
      // Previewing left the board and the game alone.
      expect(tree.getState().position).toEqual([]);
      await pointer(move, "mouseout");

      const insert = (line: HTMLElement) =>
        line.querySelector<HTMLButtonElement>(
          `button[aria-label="${translations["Coach.InsertLine"]}"]`,
        );
      // 1.e4 c5 is not in the game yet, so a line from there has nowhere to go.
      expect(insert(lines[3])).toBeNull();
      await click(insert(lines[1]));
      await click(insert(lines[2]));
      const afterE4 = tree.getState().root.children[0];
      expect(afterE4.children.map((child) => child.san)).toEqual(["e5", "c5"]);
      expect(afterE4.children[0].children[0].children.map((child) => child.san)).toEqual([
        "Nc6",
        "d6",
      ]);
      // The inserted variation holds the last line's start now.
      await click(insert(lines[3]));
      expect(afterE4AfterC5(tree)).toEqual(["Nc3"]);
    });

    const answerOf = (...segments: ReturnType<typeof linesAnswer>["segments"]) => ({
      ...linesAnswer(),
      segments,
    });
    const line = (startFen: string, san: string) => ({
      type: "line" as const,
      san: [san],
      uci: [],
      startFen,
    });

    async function mountLines(
      tree: ReturnType<typeof createTreeStore>,
      tab: string,
      answer: ReturnType<typeof answerOf>,
    ) {
      const store = await readyStore();
      store.set(personalConversationAtom, {
        id: "c",
        messages: [{ id: "q1", role: "user", text: "Lines?" }, answer],
      });
      const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      await vi.waitFor(() =>
        expect(el.querySelectorAll('[data-testid="coach-line"]')).toHaveLength(
          answer.segments.length,
        ),
      );
      return [...el.querySelectorAll<HTMLElement>('[data-testid="coach-line"]')];
    }

    test("castling, promotion, en passant and mate preview from the board's side, check marked", async () => {
      const { tab, tree } = boardTab();
      tree.getState().setHeaders({ ...tree.getState().headers, orientation: "black" });
      const lines = await mountLines(
        tree,
        tab,
        answerOf(
          line("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 20", "O-O"),
          line("8/P6k/8/8/8/8/8/K7 w - - 0 40", "a8=N"),
          line("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 30", "exd6"),
          line("6k1/5ppp/8/8/8/8/8/K2R4 w - - 0 33", "Rd8#"),
        ),
      );
      const shown = [];
      for (const shownLine of lines) {
        const move = shownLine.querySelector("button")!;
        await pointer(move, "mouseover");
        const { fen, orientation, turnColor, check } = previewProps();
        shown.push({ board: fen.split(" ")[0], orientation, turnColor, check });
        await pointer(move, "mouseout");
      }
      const side = { orientation: "black", turnColor: "black" };
      expect(shown).toEqual([
        { board: "r3k2r/8/8/8/8/8/8/R4RK1", ...side, check: false },
        { board: "N7/7k/8/8/8/8/8/K7", ...side, check: false },
        { board: "4k3/8/3P4/8/8/8/8/4K3", ...side, check: false },
        { board: "3R2k1/5ppp/8/8/8/8/8/K7", ...side, check: true },
      ]);
    });

    test("a line goes in at the game's first position, and never before it", async () => {
      const tab = `board-coach-tab-${tabCount++}`;
      openTabs.push(tab);
      const tree = createTreeStore(tab);
      // The tab's game is set up after 1.e4 e5.
      tree.getState().setState(defaultTree(AFTER_E4_E5));
      tree.getState().makeMoves({ payload: ["Nf3"] });
      const [atRoot, before] = await mountLines(
        tree,
        tab,
        answerOf(line(AFTER_E4_E5, "Nc3"), line(AFTER_E4, "c5")),
      );
      const insert = (shownLine: HTMLElement) =>
        shownLine.querySelector<HTMLButtonElement>("button[aria-label]")!;
      expect(insert(before).disabled).toBe(true);
      await click(insert(atRoot));
      expect(tree.getState().root.children.map((child) => child.san)).toEqual(["Nf3", "Nc3"]);
    });

    function afterE4AfterC5(tree: ReturnType<typeof createTreeStore>) {
      return tree.getState().root.children[0].children[1].children.map((child) => child.san);
    }
  });

  describe("moves of the board's game", () => {
    const AFTER_NC6 = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";

    function moveAnswer() {
      return {
        id: "a1",
        role: "assistant" as const,
        state: "completed" as const,
        text: "Your [[move:1...e5]] was fine; [[move:2...Nc6]] came later.",
        turnId: "turn-1",
        segments: [
          { type: "text" as const, text: "Your " },
          {
            type: "gameMove" as const,
            halfMoves: 2,
            san: "e5",
            startFen: AFTER_E4,
            fen: AFTER_E4_E5,
          },
          { type: "text" as const, text: " was fine; " },
          {
            type: "gameMove" as const,
            halfMoves: 4,
            san: "Nc6",
            startFen: null,
            fen: AFTER_NC6,
          },
          { type: "text" as const, text: " came later." },
        ],
        board: { fen: AFTER_E4_E5, path: [0, 0] },
      };
    }

    test("a click on a move the tab's game holds puts the board on it; one it lacks only previews", async () => {
      const store = await readyStore();
      const { tab, tree } = boardTab(["e4", "e5", "Nf3"]);
      tree.getState().setHeaders({ ...tree.getState().headers, orientation: "black" });
      expect(tree.getState().position).toEqual([0, 0, 0]);
      store.set(personalConversationAtom, {
        id: "c",
        messages: [{ id: "q1", role: "user", text: "Mistakes?" }, moveAnswer()],
      });
      const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      await vi.waitFor(() =>
        expect(el.querySelector('[data-testid="coach-game-move"]')).not.toBeNull(),
      );
      const buttons = el.querySelectorAll('[data-testid="coach-game-move"]');
      expect(buttons).toHaveLength(2);
      expect(buttons[0].textContent).toBe("1...e5");
      expect(buttons[0].getAttribute("aria-label")).toBe(
        translations["PersonalCoach.GameMove.GoTo"].replace("{{move}}", "1...e5"),
      );
      expect(el.querySelector('[data-testid="personal-coach-answer"]')?.textContent).toMatch(
        /2\.\.\..*c6 came later/,
      );
      // 2...Nc6 is not in this game: a click pins its preview and goes nowhere.
      expect(buttons[1].hasAttribute("aria-label")).toBe(false);
      await click(buttons[1]);
      expect(preview()).not.toBeNull();
      expect(tree.getState().position).toEqual([0, 0, 0]);
      await click(buttons[1]);
      expect(preview()).toBeNull();

      await pointer(buttons[0], "mouseover");
      expect(preview()).not.toBeNull();
      expect(previewProps().orientation).toBe("black");
      await click(buttons[0]);
      expect(tree.getState().position).toEqual([0, 0]);
      // The board shows the move now; the preview is gone, so the move keys walk the game.
      expect(preview()).toBeNull();
      // The game itself is unchanged.
      expect(tree.getState().root.children[0].children[0].children).toHaveLength(1);
    });

    test("in the dock a move of the game previews on hover and by keyboard, and goes nowhere", async () => {
      const store = await readyStore();
      store.set(personalConversationAtom, {
        id: "c",
        messages: [{ id: "q1", role: "user", text: "Mistakes?" }, moveAnswer()],
      });
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await vi.waitFor(() =>
        expect(el.querySelector('[data-testid="personal-coach-answer"]')?.textContent).toMatch(
          /Your 1\.\.\.e5 was fine/,
        ),
      );
      const buttons = el.querySelectorAll<HTMLElement>('[data-testid="coach-game-move"]');
      expect([...buttons].map((button) => button.hasAttribute("aria-label"))).toEqual([
        false,
        false,
      ]);
      await pointer(buttons[0], "mouseover");
      // The position after 1...e5, with the move marked.
      expect(previewedPosition()).toEqual({ fen: AFTER_E4_E5, lastMove: ["e7", "e5"] });
      await pointer(buttons[0], "mouseout");
      expect(preview()).toBeNull();
      // An answer stored without the position before the move: the same board, without the mark.
      // A click focuses a move too; only the keyboard's focus opens the board.
      await act(async () => buttons[1].focus());
      expect(preview()).toBeNull();
      await act(async () => buttons[1].blur());
      await tabTo(buttons[1]);
      expect(previewedPosition()).toEqual({ fen: AFTER_NC6, lastMove: undefined });
      expect(previewProps()).toMatchObject({
        orientation: "white",
        turnColor: "white",
        check: false,
      });
      await act(async () => buttons[1].blur());
      expect(preview()).toBeNull();
    });

    test("the move is found where the position is now, and never before the tree's root", () => {
      const { tree } = boardTab(["d4"]);
      tree.getState().goToStart();
      tree.getState().makeMoves({ payload: ["e4", "e5"] });
      const root = tree.getState().root;
      const e5 = {
        type: "gameMove" as const,
        halfMoves: 2,
        san: "e5",
        startFen: AFTER_E4,
        fen: AFTER_E4_E5,
      };
      // The main line (1.d4) does not reach it; the side line does.
      expect(locateGameMove(root, e5)).toEqual([1, 0]);
      // The same position at another move number is another moment of the game.
      expect(locateGameMove(root, { ...e5, halfMoves: 4 })).toBeNull();
      expect(locateGameMove(root, { ...e5, halfMoves: 0 })).toBeNull();
      expect(locateGameMove(root, { ...e5, halfMoves: -3 })).toBeNull();
    });

    test("in a game from a set-up position the move is counted from the root's own move", () => {
      // The tab's game starts after 1.e4 e5 (half-move 2) and goes on with 2.Nf3 Nc6.
      const tab = `board-coach-tab-${tabCount++}`;
      openTabs.push(tab);
      const tree = createTreeStore(tab);
      tree.getState().setState(defaultTree(AFTER_E4_E5));
      tree.getState().makeMoves({ payload: ["Nf3", "Nc6"] });
      const root = tree.getState().root;
      expect(root.halfMoves).toBe(2);
      // The root's own position is no move of this game: nothing was played to reach it here.
      expect(
        locateGameMove(root, {
          type: "gameMove",
          halfMoves: 2,
          san: "e5",
          startFen: null,
          fen: AFTER_E4_E5,
        }),
      ).toBeNull();
      // 2...Nc6 is the game's second move from the root.
      expect(
        locateGameMove(root, {
          type: "gameMove",
          halfMoves: 4,
          san: "Nc6",
          startFen: null,
          fen: AFTER_NC6,
        }),
      ).toEqual([0, 0]);
    });
  });

  test("the draft and its pictures belong to the window: they survive an unmount and the move between the dock and the board", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    await act(async () => store.set(personalDraftAtom, "Half a question"));
    mocks.coachChatChoosePictures.mockResolvedValueOnce({
      photos: [{ dataUrl: "data:image/jpeg;base64,AAAA" }],
      skipped: 0,
      failed: 0,
    });
    await act(async () =>
      el.querySelector<HTMLButtonElement>('[data-testid="ai-composer-attach"]')!.click(),
    );
    const previews = (within: HTMLElement) =>
      within.querySelectorAll('[data-testid="ai-composer-picture"]');
    expect(previews(el)).toHaveLength(1);
    expect(store.get(personalAttachmentsAtom).pictures).toHaveLength(1);
    await act(async () => root!.unmount());
    root = null;
    container!.remove();
    container = null;
    const dock = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() =>
      expect((dock.querySelector("textarea") as HTMLTextAreaElement | null)?.value).toBe(
        "Half a question",
      ),
    );
    expect(previews(dock)).toHaveLength(1);
    await rerender(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    expect((dock.querySelector("textarea") as HTMLTextAreaElement).value).toBe("Half a question");
    expect(previews(dock)).toHaveLength(1);
  });

  describe("game links (step 9)", () => {
    const database = { id: { id: "db-own" }, kind: "database" } as unknown as DatabaseHandle;
    const ownGame = {
      id: 5,
      fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
      event: "Casual",
      event_id: 1,
      site: "https://lichess.org/abcdefgh",
      site_id: 1,
      date: "2026.11.20",
      time: "14:00:00",
      round: "1",
      white: "Felix",
      white_id: 1,
      white_elo: null,
      black: "Elena",
      black_id: 2,
      black_elo: null,
      result: "0-1",
      time_control: "300+0",
      eco: "B90",
      ply_count: 4,
      moves: "1. e4 c5 2. Nf3 d6 0-1",
    } as NormalizedGame;

    async function link(): Promise<PersonalGameLink> {
      return {
        sourceId: "database:my-games.db3",
        contentId: await computeGameContentId(ownGame),
        rowNumberHint: 5,
        players: "Felix – Elena",
        dateKey: "20261120",
        analysisKey: null,
      };
    }

    function linkedAnswer(game: PersonalGameLink, text: string) {
      return {
        id: "a-link",
        role: "assistant" as const,
        state: "completed" as const,
        text,
        segments: [
          { type: "text" as const, text: "You lost to Elena " },
          { type: "game" as const, game },
          { type: "text" as const, text: "." },
        ],
      };
    }

    function sourcesWithOwnDatabase() {
      const listing = {
        collectionsSupported: false,
        collections: [],
        databases: [
          { type: "success", filename: "my-games.db3", file: database, title: "My games" },
        ],
        folders: [],
        unread: [],
        workspaceFilenames: ["my-games.db3"],
        root: { id: { id: "root" }, kind: "databaseRoot" },
      };
      mocks.getDatabases.mockResolvedValue(listing);
      mocks.getDbGame.mockResolvedValue({ kind: "found", game: ownGame });
    }

    test("a click in a board panel opens the game in a new tab with its review and leaves the board alone", async () => {
      const store = await readyStore();
      const { tab, tree } = boardTab(["e4", "e5"]);
      const before = JSON.stringify(tree.getState().root);
      const game = await link();
      store.set(personalConversationAtom, {
        id: "c",
        messages: [
          { id: "q1", role: "user", text: "My last loss?" },
          linkedAnswer(game, "You lost to Elena [[game:0123456789ab]]."),
        ],
      });
      sourcesWithOwnDatabase();
      mocks.openDatabaseGame.mockResolvedValue("tab-opened");
      const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      const button = await vi.waitFor(() => {
        const found = el.querySelector('[data-testid="personal-coach-game-link"]');
        expect(found).not.toBeNull();
        return found as HTMLButtonElement;
      });
      expect(button.getAttribute("aria-label")).toBe("Open the game Felix – Elena, Nov 20, 2026");
      await click(button);
      await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" }));
      // The game was read from the player's own database by its row and checked by content.
      expect(mocks.getDbGame).toHaveBeenCalledWith(database, 5, null, expect.anything());
      expect(mocks.openDatabaseGame).toHaveBeenCalledWith(
        expect.objectContaining({ game: ownGame, database, databaseTitle: "My games" }),
      );
      // A new tab with its Review panel in front; the board's tab and game are as they were.
      expect(store.get(tabFamily("tab-opened"))).toBe("report");
      expect(store.get(tabFamily(tab))).not.toBe("report");
      expect(JSON.stringify(tree.getState().root)).toBe(before);
    });

    test("a link from before a comment edit opens that game, not the day's other one", async () => {
      const store = await readyStore();
      const { tab, tree } = boardTab(["e4", "e5"]);
      const game = {
        ...(await link()),
        analysisKey: await computeAnalysisKey(ownGame.fen, ["e2e4", "c7c5", "g1f3", "d7d6"]),
      };
      store.set(personalConversationAtom, {
        id: "c",
        messages: [
          { id: "q1", role: "user", text: "My last loss?" },
          linkedAnswer(game, "You lost to Elena [[game:0123456789ab]]."),
        ],
      });
      sourcesWithOwnDatabase();
      const edited = { ...ownGame, moves: "1. e4 c5 { a comment } 2. Nf3 d6 0-1" };
      const rematch = { ...ownGame, id: 6, moves: "1. e4 *" };
      mocks.getDbGame.mockResolvedValue({ kind: "found", game: rematch });
      mocks.getGames.mockResolvedValue({ data: [rematch, edited], count: null });
      const played = ["e4", "c5", "Nf3", "d6"].map((value) => ({ type: "San", value }));
      mocks.lexPgn.mockImplementation(async (moves: string) =>
        moves === rematch.moves ? played.slice(0, 1) : played,
      );
      mocks.openDatabaseGame.mockResolvedValue("tab-opened");
      const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      const button = await vi.waitFor(() => {
        const found = el.querySelector('[data-testid="personal-coach-game-link"]');
        expect(found).not.toBeNull();
        return found as HTMLButtonElement;
      });
      await click(button);
      await vi.waitFor(() =>
        expect(mocks.openDatabaseGame).toHaveBeenCalledWith(
          expect.objectContaining({ game: edited }),
        ),
      );
    });

    describe("moves and lines of another game", () => {
      const AFTER_C5 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

      async function otherGame() {
        return { game: await link(), orientation: "black" as const };
      }

      /** Names 1.e4 (a position the board's game has too), 1...c5 and a line after it. */
      async function crossAnswer(asked = false) {
        const game = await otherGame();
        return {
          id: "a-cross",
          role: "assistant" as const,
          state: "completed" as const,
          text: "x",
          segments: [
            {
              type: "gameMove" as const,
              halfMoves: 1,
              san: "e4",
              startFen: START_FEN,
              fen: AFTER_E4,
              ...(asked ? {} : { game }),
            },
            {
              type: "line" as const,
              san: ["Nc3"],
              uci: ["b1c3"],
              startFen: AFTER_C5,
              ...(asked ? {} : { game, atFen: AFTER_C5 }),
            },
          ],
          ...(asked ? { board: { fen: AFTER_E4_E5, path: [0, 0], tab: "gone", game } } : {}),
        };
      }

      function storedMoves() {
        const played = ["e4", "c5", "Nf3", "d6"].map((value) => ({ type: "San", value }));
        mocks.lexPgn.mockResolvedValue(played);
      }

      const gameTab = (value: string) =>
        ({
          value,
          name: value,
          type: "analysis",
          gameOrigin: { kind: "database", database, gameId: 5 },
        }) as Tab;

      async function shown(el: Element, selector: string) {
        return vi.waitFor(() => {
          const found = el.querySelector<HTMLElement>(selector);
          expect(found).not.toBeNull();
          return found!;
        });
      }

      test("a click opens the move's own game there and leaves the board's game alone", async () => {
        const store = await readyStore();
        const { tab, tree } = boardTab(["e4", "e5"]);
        store.set(personalConversationAtom, { id: "c", messages: [await crossAnswer()] });
        sourcesWithOwnDatabase();
        storedMoves();
        mocks.openDatabaseGame.mockResolvedValue("tab-opened");
        const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
        const move = await shown(el, '[data-testid="coach-game-move"]');
        expect(move.getAttribute("aria-label")).toBe(
          "Open the game Felix – Elena, Nov 20, 2026 at move 1.e4",
        );
        // The preview shows the other game from its player's side.
        await pointer(move, "mouseover");
        expect(previewedPosition()).toEqual({ fen: AFTER_E4, lastMove: ["e2", "e4"] });
        expect(previewProps().orientation).toBe("black");
        await click(move);
        await vi.waitFor(() => expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" }));
        expect(store.get(focusLandingFamily("tab-opened"))?.path).toEqual([0]);
        // The board's game holds the same position, and is neither moved nor changed.
        expect(tree.getState().position).toEqual([0, 0]);
      });

      test("a line goes into its own game only, in the tab its link opened", async () => {
        const store = await readyStore();
        // The board's game has the line's start too: it is still another game.
        const { tab, tree } = boardTab(["e4", "c5"]);
        store.set(personalConversationAtom, { id: "c", messages: [await crossAnswer()] });
        sourcesWithOwnDatabase();
        storedMoves();
        const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
        const line = await shown(el, '[data-testid="coach-line"]');
        const insert = `button[aria-label="${translations["Coach.InsertLine"]}"]`;
        const open =
          'button[aria-label="Open the game Felix – Elena, Nov 20, 2026 where this line starts"]';
        expect(line.querySelector(insert)).toBeNull();
        // The tab turns out to hold that game: the click lands in it.
        await act(async () => {
          store.set(tabsAtom, [gameTab(tab)]);
          store.set(activeTabAtom, tab);
        });
        await click(line.querySelector(open));
        await vi.waitFor(() => expect(line.querySelector(insert)).not.toBeNull());
        // Opening the game changes nothing in it.
        expect(tree.getState().root.children[0].children[0].children).toHaveLength(0);
        expect(mocks.openDatabaseGame).not.toHaveBeenCalled();
        expect(store.get(focusLandingFamily(tab))?.path).toEqual([0, 0]);
        expect(line.querySelector(open)).toBeNull();
        await click(line.querySelector(insert));
        expect(tree.getState().root.children[0].children[0].children[0].san).toBe("Nc3");
        // Another game in the same tab: no insertion any more.
        await act(async () =>
          store.set(tabsAtom, [
            { ...gameTab(tab), gameOrigin: { kind: "database", database, gameId: 6 } } as Tab,
          ]),
        );
        expect(line.querySelector(insert)).toBeNull();
        expect(line.querySelector(open)).not.toBeNull();
      });

      test("in the dock both open their game", async () => {
        const store = await readyStore();
        store.set(personalConversationAtom, { id: "c", messages: [await crossAnswer()] });
        sourcesWithOwnDatabase();
        storedMoves();
        mocks.openDatabaseGame.mockResolvedValue("tab-opened");
        const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
        const line = await shown(el, '[data-testid="coach-line"]');
        await click(line.querySelector("button[aria-label]"));
        await vi.waitFor(() =>
          expect(store.get(focusLandingFamily("tab-opened"))?.path).toEqual([0, 0]),
        );
      });

      test("a move of the board an older answer was asked at opens that game beside another one", async () => {
        const store = await readyStore();
        const { tab, tree } = boardTab(["e4", "e5"]);
        store.set(personalConversationAtom, { id: "c", messages: [await crossAnswer(true)] });
        sourcesWithOwnDatabase();
        storedMoves();
        mocks.openDatabaseGame.mockResolvedValue("tab-opened");
        const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
        await click(await shown(el, '[data-testid="coach-game-move"]'));
        await vi.waitFor(() =>
          expect(store.get(focusLandingFamily("tab-opened"))?.path).toEqual([0]),
        );
        expect(tree.getState().position).toEqual([0, 0]);
      });

      test("in the tab it was asked in such a move moves the board itself", async () => {
        const store = await readyStore();
        const { tab, tree } = boardTab(["e4", "e5"]);
        const answer = await crossAnswer(true);
        store.set(personalConversationAtom, {
          id: "c",
          messages: [{ ...answer, board: { ...answer.board!, tab } }],
        });
        const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
        await click(await shown(el, '[data-testid="coach-game-move"]'));
        expect(tree.getState().position).toEqual([0]);
        expect(mocks.getDbGame).not.toHaveBeenCalled();
      });

      test("once that tab stepped on to another game, its moves and lines open the asked one", async () => {
        const store = await readyStore();
        // The next game of the database, with the same opening.
        const { tab, tree } = boardTab(["e4", "c5"]);
        const nextGame = {
          ...gameTab(tab),
          gameOrigin: { kind: "database", database, gameId: 6 },
        } as Tab;
        store.set(tabsAtom, [nextGame]);
        const answer = await crossAnswer(true);
        store.set(personalConversationAtom, {
          id: "c",
          messages: [
            {
              ...answer,
              board: { ...answer.board!, tab, origin: gameOriginKey(gameTab(tab).gameOrigin) },
            },
          ],
        });
        sourcesWithOwnDatabase();
        storedMoves();
        mocks.openDatabaseGame.mockResolvedValue("tab-opened");
        const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
        const line = await shown(el, '[data-testid="coach-line"]');
        const insert = `button[aria-label="${translations["Coach.InsertLine"]}"]`;
        expect(line.querySelector(insert)).toBeNull();
        await click(await shown(el, '[data-testid="coach-game-move"]'));
        await vi.waitFor(() =>
          expect(store.get(focusLandingFamily("tab-opened"))?.path).toEqual([0]),
        );
        expect(tree.getState().position).toEqual([0, 0]);
        // Back at the game the question was about, both act on the board again.
        await act(async () => store.set(tabsAtom, [gameTab(tab)]));
        expect(line.querySelector(insert)).not.toBeNull();
      });

      test("a line behind moves that lead to it opens the game where those moves leave it", async () => {
        const store = await readyStore();
        const answer = await crossAnswer();
        const [move, line] = answer.segments;
        store.set(personalConversationAtom, {
          id: "c",
          // From 1.e4, after 1...c5, which a variation could hold: the game opens after 1.e4.
          messages: [{ ...answer, segments: [move, { ...line, atFen: AFTER_E4 } as typeof line] }],
        });
        sourcesWithOwnDatabase();
        storedMoves();
        mocks.openDatabaseGame.mockResolvedValue("tab-opened");
        const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
        const shownLine = await shown(el, '[data-testid="coach-line"]');
        await click(shownLine.querySelector("button[aria-label]"));
        await vi.waitFor(() =>
          expect(store.get(focusLandingFamily("tab-opened"))?.path).toEqual([0]),
        );
      });
    });

    test("a game link is busy while its game is being opened", async () => {
      const store = await readyStore();
      const game = await link();
      store.set(personalConversationAtom, {
        id: "c",
        messages: [
          { id: "q1", role: "user", text: "My last loss?" },
          linkedAnswer(game, "You lost to Elena [[game:0123456789ab]]."),
          // Another game's link, which must not show the first one's open as its own.
          {
            ...linkedAnswer({ ...game, contentId: "f".repeat(64) }, "Ali [[game:ffffffffffff]]."),
            id: "a-other",
          },
        ],
      });
      sourcesWithOwnDatabase();
      let found!: (value: { kind: "found"; game: NormalizedGame }) => void;
      mocks.getDbGame.mockReturnValue(
        new Promise((resolve) => {
          found = resolve;
        }),
      );
      mocks.openDatabaseGame.mockResolvedValue("tab-opened");
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      const links = () =>
        Array.from(el.querySelectorAll('[data-testid="personal-coach-game-link"]'));
      await vi.waitFor(() => expect(links()).toHaveLength(2));
      expect(links().some((shown) => shown.hasAttribute("aria-busy"))).toBe(false);
      await click(links()[0]);
      await vi.waitFor(() => expect(mocks.getDbGame).toHaveBeenCalled());
      expect(links()[0].getAttribute("aria-busy")).toBe("true");
      expect(links()[1].hasAttribute("aria-busy")).toBe(false);
      await act(async () => found({ kind: "found", game: ownGame }));
      await vi.waitFor(() =>
        expect(links().some((shown) => shown.hasAttribute("aria-busy"))).toBe(false),
      );
    });

    test("in the dock a web address and a Markdown link stay plain text and only the game is a button", async () => {
      const store = await readyStore();
      const game = await link();
      const written = "See https://lichess.org/abcdefgh and [game](https://lichess.org/abcdefgh).";
      store.set(personalConversationAtom, {
        id: "c",
        messages: [
          { id: "q1", role: "user", text: "My last loss?" },
          {
            ...linkedAnswer(game, written),
            segments: [
              { type: "text" as const, text: written },
              { type: "game" as const, game },
            ],
          },
        ],
      });
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await vi.waitFor(() =>
        expect(el.querySelector('[data-testid="personal-coach-game-link"]')).not.toBeNull(),
      );
      const answer = el.querySelector('[data-testid="personal-coach-answer"]')!;
      expect(answer.textContent).toContain(written);
      expect(answer.querySelector("a")).toBeNull();
      // In the answer's text only the game is a button; the read-aloud controls sit under it.
      const prose = answer.querySelector(
        '[data-testid="personal-coach-game-link"]',
      )!.parentElement!;
      expect(prose.querySelectorAll("button")).toHaveLength(1);
      expect(answer.querySelectorAll("button:not([data-testid^='coach-read-aloud'])")).toHaveLength(
        1,
      );
    });

    test("game marks are never shown as text while a turn runs or after it was stopped or failed", async () => {
      const store = await readyStore();
      store.set(personalConversationAtom, {
        id: "c",
        messages: [
          { id: "q1", role: "user", text: "Stopped?" },
          {
            id: "a-stopped",
            role: "assistant",
            state: "cancelled",
            text: "You lost to Elena [[game:0123456789ab]] on Sunday [[ga",
          },
          { id: "q2", role: "user", text: "Failed?" },
          {
            id: "a-failed",
            role: "assistant",
            state: "failed",
            error: "network",
            text: "Against Ali [[game:ba9876543210]] you won.",
          },
        ],
      });
      store.set(personalRunningTurnAtom, {
        question: "And now?",
        text: "Your loss to Elena [[game:0123456789ab]] shows [[game:01",
        activity: null,
        stopping: false,
        orphaned: false,
        ...RUNNING_TURN_IDENTITY,
      });
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await vi.waitFor(() =>
        expect(el.querySelector('[data-testid="personal-coach-running"]')).not.toBeNull(),
      );
      const shown = el.textContent ?? "";
      expect(shown).not.toContain("[[");
      expect(shown).toContain("You lost to Elena  on Sunday ");
      expect(shown).toContain("Against Ali  you won.");
      expect(el.querySelector('[data-testid="personal-coach-running"]')?.textContent).toContain(
        "Your loss to Elena  shows ",
      );
      // What is stored keeps its marks.
      expect(store.get(personalConversationAtom).messages[1].text).toContain(
        "[[game:0123456789ab]]",
      );
    });
  });
});
