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
import { tabFamily } from "@/state/atoms";
import { computeGameContentId } from "@/utils/coach/reviewDocuments";
import { resetPlanProposalRequestTimerForTests } from "@/components/coach/coachPageState";
import { coachConnectionsAtom, coachSelectionAtom } from "@/state/coach";
import {
  personalCoachNoticeAcceptedAtom,
  personalConversationAtom,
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
  getDatabases: vi.fn(),
  openDatabaseGame: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
  tauri: {
    coachAvailable: mocks.coachAvailable,
    coachConnectionHandles: mocks.coachConnectionHandles,
    coachConnections: mocks.coachConnections,
    coachModels: mocks.coachModels,
    prepareNativeRead: mocks.prepareNativeRead,
    cancelNativeRead: mocks.cancelNativeRead,
    personalTurn: mocks.personalTurn,
    notebookListCoachChanges: mocks.notebookListCoachChanges,
    notebookUndoCoachChange: mocks.notebookUndoCoachChange,
    notebookListEntries: mocks.notebookListEntries,
    notebookGetTrainingPlan: mocks.notebookGetTrainingPlan,
    reviewCacheQueryReviewedWindow: mocks.reviewCacheQueryReviewedWindow,
    getDbGame: mocks.getDbGame,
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
      { type: "line" as const, san: ["Nf3", "Nc6"], uci: ["g1f3", "b8c6"] },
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

  test("without an engine it says so, offers the engines page and no composer", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    const openEngines = vi.fn();
    const el = await mount(
      atBoard(tree, { tab, tree, engine: null, referenceDb: null }, { openEngines }),
      store,
    );
    await vi.waitFor(() => expect(el.textContent).toContain(translations["Coach.NoEngine"]));
    expect(el.querySelector("textarea")).toBeNull();
    await click(
      Array.from(el.querySelectorAll("button")).find(
        (b) => b.textContent === translations["Coach.OpenEngines"],
      ) ?? null,
    );
    expect(openEngines).toHaveBeenCalled();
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
    // The moves still preview: each is a button that pins the preview board.
    expect(el.querySelector('[data-testid="coach-line"]')?.textContent).toMatch(/2\.\s*.*f3/);
    expect(el.textContent).toContain(translations["Coach.FailedLines"]);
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
          { type: "gameMove" as const, halfMoves: 2, san: "e5", fen: AFTER_E4_E5 },
          { type: "text" as const, text: " was fine; " },
          { type: "gameMove" as const, halfMoves: 4, san: "Nc6", fen: AFTER_NC6 },
          { type: "text" as const, text: " came later." },
        ],
        board: { fen: AFTER_E4_E5, path: [0, 0] },
      };
    }

    test("a move the tab's game holds is a button that puts the board on it; one it lacks is text", async () => {
      const store = await readyStore();
      const { tab, tree } = boardTab(["e4", "e5", "Nf3"]);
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
      expect(buttons).toHaveLength(1);
      expect(buttons[0].textContent).toBe("1...e5");
      expect(buttons[0].getAttribute("aria-label")).toBe(
        translations["PersonalCoach.GameMove.GoTo"].replace("{{move}}", "1...e5"),
      );
      // 2...Nc6 is not in this game: it shows as text, never as a button.
      expect(el.querySelector('[data-testid="personal-coach-answer"]')?.textContent).toMatch(
        /2\.\.\..*c6 came later/,
      );
      await click(buttons[0]);
      expect(tree.getState().position).toEqual([0, 0]);
      // The game itself is unchanged.
      expect(tree.getState().root.children[0].children[0].children).toHaveLength(1);
    });

    test("in the dock a move of the game is text, not a button", async () => {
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
      expect(el.querySelector('[data-testid="coach-game-move"]')).toBeNull();
    });

    test("the move is found where the position is now, and never before the tree's root", () => {
      const { tree } = boardTab(["d4"]);
      tree.getState().goToStart();
      tree.getState().makeMoves({ payload: ["e4", "e5"] });
      const root = tree.getState().root;
      const e5 = { type: "gameMove" as const, halfMoves: 2, san: "e5", fen: AFTER_E4_E5 };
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
        locateGameMove(root, { type: "gameMove", halfMoves: 2, san: "e5", fen: AFTER_E4_E5 }),
      ).toBeNull();
      // 2...Nc6 is the game's second move from the root.
      expect(
        locateGameMove(root, { type: "gameMove", halfMoves: 4, san: "Nc6", fen: AFTER_NC6 }),
      ).toEqual([0, 0]);
    });
  });

  test("the draft belongs to the window: it survives an unmount and the move between the dock and the board", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    await act(async () => store.set(personalDraftAtom, "Half a question"));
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
    await rerender(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    expect((dock.querySelector("textarea") as HTMLTextAreaElement).value).toBe("Half a question");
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
      expect(answer.querySelectorAll("button")).toHaveLength(1);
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
