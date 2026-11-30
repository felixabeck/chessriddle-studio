import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CoachChangeRecord, ConnectionSummary, TrainingPlanState } from "@/bindings";
import { resetPlanProposalRequestTimerForTests } from "@/components/coach/coachPageState";
import { coachConnectionsAtom, coachSelectionAtom } from "@/state/coach";
import {
  personalCoachNoticeAcceptedAtom,
  personalConversationAtom,
  personalDraftAtom,
  personalRunningTurnAtom,
} from "@/state/personalCoach";
import { resetPersonalTurnForTests } from "@/state/personalCoachTurns";
import enUS from "@/translation/en-US.json";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";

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
  },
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
    board: {
      segments: [
        { type: "text" as const, text: "Play " },
        { type: "line" as const, san: ["Nf3", "Nc6"], uci: ["g1f3", "b8c6"] },
        { type: "text" as const, text: "." },
      ],
      failedLines: 1,
      fen: AFTER_E4_E5,
      path,
    },
  };
}

describe("the one Coach in a board panel (step 4, K1)", () => {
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

  test("a running turn names the line the engine checks and the line looked up in the database", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(personalRunningTurnAtom, {
      question: "Plan?",
      text: "",
      activity: { source: "engine", text: null, line: ["Nf3", "Nc6"] },
      stopping: false,
      orphaned: false,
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
});
