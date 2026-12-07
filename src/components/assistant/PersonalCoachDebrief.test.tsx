import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ConnectionSummary, TrainingPlanState } from "@/bindings";
import { resetPlanProposalRequestTimerForTests } from "@/components/coach/coachPageState";
import { coachConnectionsAtom, coachModelsAtom, coachSelectionAtom } from "@/state/coach";
import {
  markGameNoteProposalSaved,
  personalCoachNoticeAcceptedAtom,
  personalConversationAtom,
  personalDraftAtom,
  personalRunningTurnAtom,
} from "@/state/personalCoach";
import { resetPersonalTurnForTests } from "@/state/personalCoachTurns";
import {
  COACH_EXPLAIN_REQUEST_MAX_AGE_MS,
  coachExplainRequestFamily,
  gameNoteRequestFamily,
} from "@/state/atoms";
import type { PersonalTurnInput } from "@/bindings";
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
  prepareAnalysis: vi.fn(),
  cancelAnalysis: vi.fn(),
  repertoireContext: vi.fn(),
  computeAnalysisKeyFromRoot: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
  // The window serves no Coach tools in these tests (step 18, G).
  tauriSubscriptions: {
    personalToolRequest: async () => () => {},
    personalToolCancel: async () => () => {},
  },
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
    prepareAnalysis: mocks.prepareAnalysis,
    cancelAnalysis: mocks.cancelAnalysis,
  },
}));

vi.mock("@/state/repertoireIndex", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  repertoireContext: mocks.repertoireContext,
}));
vi.mock("@/utils/coach/reviewDocuments", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  computeAnalysisKeyFromRoot: mocks.computeAnalysisKeyFromRoot,
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));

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
const KEY = "k".repeat(64);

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
  mocks.prepareAnalysis.mockResolvedValue("analysis-ticket");
  mocks.cancelAnalysis.mockResolvedValue(undefined);
  mocks.repertoireContext.mockResolvedValue({ text: null, partial: false });
  mocks.computeAnalysisKeyFromRoot.mockResolvedValue(KEY);
  mocks.personalTurn.mockResolvedValue({
    type: "completed",
    text: "Debriefed.",
    segments: [{ type: "text", text: "Debriefed." }],
  });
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
  const tab = `debrief-tab-${tabCount++}`;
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

async function rerenderBoard(ui: ReactElement, store: ReturnType<typeof createStore>) {
  await act(async () => {
    root!.render(
      <Provider store={store}>
        <MantineProvider>{ui}</MantineProvider>
      </Provider>,
    );
  });
}

function debriefRequest(tree: ReturnType<typeof createTreeStore>, over: object = {}) {
  const state = tree.getState();
  return {
    id: `debrief-${Math.random()}`,
    kind: "debrief" as const,
    analysisKey: KEY,
    documentId: state.documentId,
    fen: state.currentNode().fen,
    clickedAt: Date.now(),
    question: translations["PersonalCoach.Debrief.FirstMessage"],
    ...over,
  };
}

function button(el: HTMLElement, testId: string) {
  return el.ownerDocument.querySelector(`[data-testid="${testId}"]`);
}

const PROPOSAL = {
  note: {
    conclusion: "Kept the centre.",
    takeaways: [
      {
        moveNumber: 1,
        side: "black" as const,
        category: "Calculation",
        text: "Answer e4 with e5.",
      },
      { moveNumber: 30, side: "white" as const, category: null, text: "Overall." },
    ],
    principleMarks: [],
  },
  analysisKey: KEY,
  game: { white: "Me", black: "Them", date: "2026.11.20" },
};

describe("the debrief and Explain at the board (step 4, K3 and K5)", () => {
  test("an empty conversation starts the debrief at once with the board part and the debrief flag", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const [, ticket, input] = mocks.personalTurn.mock.calls[0] as [
      string,
      string,
      PersonalTurnInput,
    ];
    expect(ticket).toBe("analysis-ticket");
    expect(input.board?.debrief).toBe(true);
    expect(input.board?.analysisKey).toBe(KEY);
    expect(input.question).toBe(translations["PersonalCoach.Debrief.FirstMessage"]);
    expect(store.get(coachExplainRequestFamily(tab))).toBeNull();
    expect(button(el, "personal-coach-start-new")).toBeNull();
  });

  test("with a conversation it asks first; not now leaves the conversation as it was and sends nothing", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    const before = { id: "c", messages: [{ id: "q1", role: "user" as const, text: "Earlier" }] };
    store.set(personalConversationAtom, before);
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(button(el, "personal-coach-start-not-now")).not.toBeNull());
    expect(button(el, "personal-coach-start-new")).not.toBeNull();
    expect(button(el, "personal-coach-start-continue")).not.toBeNull();
    // The board part was built before the question.
    expect(mocks.computeAnalysisKeyFromRoot).toHaveBeenCalled();
    await click(button(el, "personal-coach-start-not-now"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(store.get(personalConversationAtom)).toBe(before);
  });

  test("start a new conversation clears the conversation, then sends the debrief", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(personalConversationAtom, {
      id: "c",
      messages: [{ id: "q1", role: "user" as const, text: "Earlier" }],
    });
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(button(el, "personal-coach-start-new")).not.toBeNull());
    await click(button(el, "personal-coach-start-new"));
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
    expect(input.history).toEqual([]);
    expect(store.get(personalConversationAtom).messages.some((m) => m.text === "Earlier")).toBe(
      false,
    );
  });

  test("continue keeps the conversation and sends the debrief into it", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(personalConversationAtom, {
      id: "c",
      messages: [
        { id: "q1", role: "user" as const, text: "Earlier" },
        { id: "a1", role: "assistant" as const, state: "completed" as const, text: "Answer" },
      ],
    });
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(button(el, "personal-coach-start-continue")).not.toBeNull());
    await click(button(el, "personal-coach-start-continue"));
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
    expect(input.history.length).toBeGreaterThan(0);
  });

  test("a game changed while the question was open neither clears the conversation nor sends", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    const before = { id: "c", messages: [{ id: "q1", role: "user" as const, text: "Earlier" }] };
    store.set(personalConversationAtom, before);
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(button(el, "personal-coach-start-new")).not.toBeNull());
    await act(async () => tree.getState().makeMoves({ payload: ["Nf3"] }));
    await click(button(el, "personal-coach-start-new"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(store.get(personalConversationAtom)).toBe(before);
  });

  test("moves that no longer have the request's analysis key start nothing and say so (plan 13, T2)", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    mocks.computeAnalysisKeyFromRoot.mockResolvedValue("o".repeat(64));
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(status(el)).toBe(translations["PersonalCoach.Debrief.MovesChanged"]),
    );
    expect(store.get(coachExplainRequestFamily(tab))).toBeNull();
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("a game that cannot be read sends nothing and says so; the composer is free again", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    mocks.computeAnalysisKeyFromRoot.mockRejectedValue(new Error("unreadable"));
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')?.textContent).toBe(
        translations["PersonalCoach.Debrief.GameUnreadable"],
      ),
    );
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(store.get(personalDraftAtom)).toBe("");
  });

  test("a debrief waits while the engine list loads and starts once an engine is there", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(
      atBoard(tree, { tab, tree, engine: undefined, referenceDb: null }),
      store,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(el.querySelector('[data-testid="personal-coach-start-status"]')).toBeNull();
    expect(store.get(coachExplainRequestFamily(tab))).not.toBeNull();
    await rerenderBoard(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    expect((mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput).board?.debrief).toBe(true);
  });

  test("a debrief that cannot start says what is missing and becomes no draft", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')?.textContent).toBe(
        translations["PersonalCoach.Start.NoModel"],
      ),
    );
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(store.get(personalDraftAtom)).toBe("");
  });

  test("Explain is an ordinary question with the board part, or the draft when it cannot be sent", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), {
      ...debriefRequest(tree),
      kind: "explain" as const,
      analysisKey: undefined,
      question: "Why was 2... e5 a mistake?",
    });
    await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
    expect(input.question).toBe("Why was 2... e5 a mistake?");
    expect(input.board?.debrief).toBe(false);

    await act(async () => root!.unmount());
    root = null;
    const blocked = await readyStore();
    blocked.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    const other = boardTab();
    blocked.set(coachExplainRequestFamily(other.tab), {
      ...debriefRequest(other.tree),
      kind: "explain" as const,
      question: "Explain this.",
    });
    await mount(
      atBoard(other.tree, { tab: other.tab, tree: other.tree, engine, referenceDb: null }),
      blocked,
    );
    await vi.waitFor(() => expect(blocked.get(personalDraftAtom)).toBe("Explain this."));
    expect(mocks.personalTurn).toHaveBeenCalledTimes(1);
  });

  test("a request for another position or an old one is dropped without a line", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree, { fen: "other" }));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(store.get(coachExplainRequestFamily(tab))).toBeNull());
    await act(async () =>
      store.set(coachExplainRequestFamily(tab), debriefRequest(tree, { clickedAt: 0 })),
    );
    await vi.waitFor(() => expect(store.get(coachExplainRequestFamily(tab))).toBeNull());
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(status(el)).toBeNull();
  });
});

const MODEL_LIST = {
  models: [{ id: "gpt-test", name: "GPT Test", effortLevels: [], defaultEffort: null }],
  truncated: false,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function status(el: HTMLElement) {
  return el.querySelector('[data-testid="personal-coach-start-status"]')?.textContent ?? null;
}

/** How the panel's own read of the model list answers after it mounted. */
type Reread = "slow" | "instant" | "failing" | "slowFailing";

/**
 * The model list was read earlier in the window (another panel, the dock, this tab's Coach tab):
 * `before` is what that read left, `reread` how the panel's own read on mount answers. Returns a
 * function that lets a slow read answer.
 */
async function listReadBefore(
  store: ReturnType<typeof createStore>,
  before: "ready" | "failed",
  reread: Reread,
) {
  if (before === "ready") mocks.coachModels.mockResolvedValueOnce(MODEL_LIST);
  else mocks.coachModels.mockRejectedValueOnce(new Error("network"));
  await store.set(coachModelsAtom, "conn-1");
  expect(store.get(coachModelsAtom).status).toBe(before);
  const later = deferred<typeof MODEL_LIST>();
  if (reread === "instant") mocks.coachModels.mockResolvedValueOnce(MODEL_LIST);
  else if (reread === "failing") mocks.coachModels.mockRejectedValueOnce(new Error("network"));
  else mocks.coachModels.mockReturnValueOnce(later.promise);
  return async () => {
    await act(async () => {
      if (reread === "slow") later.resolve(MODEL_LIST);
      if (reread === "slowFailing") later.reject(new Error("network"));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
}

async function settleFor(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

describe("a model list read before the panel mounts (plan 13, T1 and T2)", () => {
  for (const reread of ["slow", "instant", "failing"] as const) {
    test(`a debrief from an empty conversation is sent once with a known list (${reread} re-read)`, async () => {
      const store = await readyStore();
      const answer = await listReadBefore(store, "ready", reread);
      const { tab, tree } = boardTab();
      store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
      const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
      await answer();
      await settleFor(20);
      expect(mocks.personalTurn).toHaveBeenCalledTimes(1);
      const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
      expect(input.board?.debrief).toBe(true);
      expect(status(el)).toBeNull();
    });
  }

  for (const reread of ["slow", "instant"] as const) {
    test(`a list that failed before the mount waits for the panel's own read (${reread}), then the debrief is sent`, async () => {
      const store = await readyStore();
      const answer = await listReadBefore(store, "failed", reread);
      const { tab, tree } = boardTab();
      store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
      const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      await answer();
      await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
      await settleFor(20);
      expect(mocks.personalTurn).toHaveBeenCalledTimes(1);
      expect(status(el)).toBeNull();
    });
  }

  test("a list that fails again on the panel's slow own read waits for it, then sends nothing and says so", async () => {
    const store = await readyStore();
    const answer = await listReadBefore(store, "failed", "slowFailing");
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    // The failure from before the mount settles nothing: the request still waits, silently.
    expect(store.get(coachExplainRequestFamily(tab))).not.toBeNull();
    expect(status(el)).toBeNull();
    await answer();
    await vi.waitFor(() =>
      expect(status(el)).toBe(translations["PersonalCoach.Start.ModelsFailed"]),
    );
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("a list that fails again at once on the panel's own read sends nothing and says so", async () => {
    const store = await readyStore();
    const answer = await listReadBefore(store, "failed", "failing");
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await answer();
    await vi.waitFor(() =>
      expect(status(el)).toBe(translations["PersonalCoach.Start.ModelsFailed"]),
    );
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("a stop after preparation leaves its line after the blocker has cleared", async () => {
    const store = await readyStore();
    const key = deferred<string>();
    mocks.computeAnalysisKeyFromRoot.mockReturnValueOnce(key.promise);
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(mocks.computeAnalysisKeyFromRoot).toHaveBeenCalled());
    // While the board part is built, the model is taken away.
    await act(async () =>
      store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null }),
    );
    await act(async () => key.resolve(KEY));
    await vi.waitFor(() => expect(status(el)).toBe(translations["PersonalCoach.Start.NoModel"]));
    // The model is chosen again: the line stays until the next start.
    await act(async () =>
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null }),
    );
    await settleFor(20);
    expect(status(el)).toBe(translations["PersonalCoach.Start.NoModel"]);
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("a request whose lifetime runs out before the lists settle says the Coach was not ready", async () => {
    const store = await readyStore();
    // The model list answers only after the request's lifetime, so the request cannot be taken.
    const late = deferred<typeof MODEL_LIST>();
    mocks.coachModels.mockReturnValue(late.promise);
    const { tab, tree } = boardTab();
    // The test owns the clock, so the lifetime ends when the test says and not when a loaded
    // machine finishes mounting.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let el: HTMLElement;
    try {
      store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
      el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
      await act(async () => {
        vi.advanceTimersByTime(COACH_EXPLAIN_REQUEST_MAX_AGE_MS);
      });
      expect(status(el)).toBeNull();
      expect(store.get(coachExplainRequestFamily(tab))).not.toBeNull();
      await act(async () => {
        vi.advanceTimersByTime(1);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(status(el)).toBe(translations["PersonalCoach.Start.NotReadyInTime"]);
    expect(store.get(coachExplainRequestFamily(tab))).toBeNull();
    // The list arrives afterwards and nothing blocks any more: the line stays until the next start.
    await act(async () => late.resolve(MODEL_LIST));
    await settleFor(20);
    expect(status(el)).toBe(translations["PersonalCoach.Start.NotReadyInTime"]);
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });
});

describe("the proposed game note (step 4, K4)", () => {
  function withProposal() {
    return {
      id: "c",
      messages: [
        { id: "q1", role: "user" as const, text: "Debrief" },
        {
          id: "a1",
          role: "assistant" as const,
          state: "completed" as const,
          text: "Here is my view.",
          gameNoteProposal: PROPOSAL,
        },
      ],
    };
  }

  test("beside its game a takeaway moves the board and Review opens the game note dialog with the proposal", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab(["e4", "e5", "Nf3"]);
    store.set(personalConversationAtom, withProposal());
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="game-note-proposal-review"]')).not.toBeNull(),
    );
    const takeaways = el.querySelectorAll('[data-testid="game-note-proposal-takeaway"]');
    expect(takeaways[0].tagName).toBe("BUTTON");
    expect(el.textContent).toContain(translations["PersonalCoach.GameNoteProposal.WholeGame"]);
    await click(takeaways[0]);
    // The position before 1... e5.
    expect(tree.getState().position).toEqual([0]);
    await click(el.querySelector('[data-testid="game-note-proposal-review"]'));
    // The request names the conversation and the message, so a save can mark it (step 11b, T6).
    expect(store.get(gameNoteRequestFamily(tab))?.proposal).toEqual({
      analysisKey: KEY,
      note: PROPOSAL.note,
      conversationId: "c",
      messageId: "a1",
    });
  });

  /** The conversation after the player saved the note with the proposal (step 11b, T6). */
  function withSavedProposal() {
    const conversation = withProposal();
    return markGameNoteProposalSaved(conversation, "c", "a1");
  }

  test("after its note was saved the card says so and Open the note opens the saved note without the proposal", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab(["e4", "e5", "Nf3"]);
    store.set(personalConversationAtom, withSavedProposal());
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="game-note-proposal-open-note"]')).not.toBeNull(),
    );
    expect(el.querySelector('[data-testid="game-note-proposal-saved"]')?.textContent).toBe(
      translations["PersonalCoach.GameNoteProposal.Saved"],
    );
    expect(el.querySelector('[data-testid="game-note-proposal-review"]')).toBeNull();
    await click(el.querySelector('[data-testid="game-note-proposal-open-note"]'));
    const request = store.get(gameNoteRequestFamily(tab));
    expect(request).not.toBeNull();
    expect(request?.proposal).toBeUndefined();
  });

  test("after its note was saved the card in the dock says so instead of where it can be reviewed", async () => {
    const store = await readyStore();
    store.set(personalConversationAtom, withSavedProposal());
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="game-note-proposal-saved"]')).not.toBeNull(),
    );
    expect(el.querySelector('[data-testid="game-note-proposal-elsewhere"]')).toBeNull();
    expect(el.querySelector('[data-testid="game-note-proposal-open-note"]')).toBeNull();
    expect(el.textContent).toContain("Me – Them, 2026.11.20");
  });

  test("beside another game the card shows the note as text and says where it can be reviewed", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    mocks.computeAnalysisKeyFromRoot.mockResolvedValue("o".repeat(64));
    store.set(personalConversationAtom, withProposal());
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="game-note-proposal-elsewhere"]')).not.toBeNull(),
    );
    expect(el.querySelector('[data-testid="game-note-proposal-review"]')).toBeNull();
    expect(el.textContent).toContain("Me – Them, 2026.11.20");
  });

  test("in the dock the card is text only", async () => {
    const store = await readyStore();
    store.set(personalConversationAtom, withProposal());
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="game-note-proposal-elsewhere"]')).not.toBeNull(),
    );
    expect(el.textContent).toContain("Kept the centre.");
    expect(el.querySelector('[data-testid="game-note-proposal-takeaway"]')?.tagName).not.toBe(
      "BUTTON",
    );
  });

  test("a running propose_game_note says that the Coach writes down the game note", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(personalRunningTurnAtom, {
      question: "Debrief",
      text: "",
      activity: { source: "gameNote", text: null },
      stopping: false,
      orphaned: false,
    });
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-running"]')?.textContent).toContain(
        translations["PersonalCoach.WritingGameNote"],
      ),
    );
  });
});
