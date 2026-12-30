import { playingReading } from "@/tests/coachReading";
import { RUNNING_TURN_IDENTITY } from "@/tests/runningTurn";
import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ConnectionSummary, TrainingPlanState } from "@/bindings";
import { resetPlanProposalRequestTimerForTests } from "@/components/coach/coachPageState";
import {
  coachConnectionsAtom,
  coachModelsAtom,
  coachSelectionAtom,
  MAX_QUESTION_CHARS,
} from "@/state/coach";
import {
  personalCoachNoticeAcceptedAtom,
  personalConversationAtom,
  personalDraftAtom,
  personalRunningTurnAtom,
  personalWaitingQuestionAtom,
} from "@/state/personalCoach";
import { addWaitingQuestion, resetPersonalTurnForTests } from "@/state/personalCoachTurns";
import { COACH_EXPLAIN_REQUEST_MAX_AGE_MS, coachExplainRequestFamily } from "@/state/atoms";
import type { PersonalTurnInput } from "@/bindings";
import enUS from "@/translation/en-US.json";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import { practiceSessionRecorder } from "@/utils/coach/practiceSessionRecorder";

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
  speechPlaybackControl: vi.fn(),
  repertoireContext: vi.fn(),
  computeAnalysisKeyFromRoot: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
  // The window serves no Coach tools in these tests (step 18, G).
  tauriSubscriptions: {
    personalToolRequest: async () => () => {},
    personalToolCancel: async () => () => {},
    pgnFileDrag: async () => () => {},
    speechPlayback: async () => () => {},
    voiceInput: async () => () => {},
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
    speechPlaybackControl: mocks.speechPlaybackControl,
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
import { coachReadingAtom } from "./coachReading";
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
  mocks.speechPlaybackControl.mockResolvedValue(true);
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

  test("without an engine a debrief stays blocked, although the chat answers", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), debriefRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine: null, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.textContent).toContain(translations["PersonalCoach.Start.NoEngine"]),
    );
    expect(mocks.personalTurn).not.toHaveBeenCalled();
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

test.each([true, false])(
  "a question that waited for the connection asks about the position Send was pressed on (notice accepted: %s)",
  async (accepted) => {
    mocks.personalTurn.mockReturnValue(new Promise(() => {}));
    mocks.coachModels.mockRejectedValueOnce(new Error("network"));
    const later = deferred<typeof MODEL_LIST>();
    mocks.coachModels.mockReturnValueOnce(later.promise);
    const store = await readyStore();
    const { tab, tree } = boardTab(["e4", "e5"]);
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    if (!accepted) await act(async () => store.set(personalCoachNoticeAcceptedAtom, []));
    const asked = tree.getState().currentNode().fen;
    await act(async () => store.set(personalDraftAtom, "What now?"));
    await click(el.querySelector('form button[type="submit"]'));
    await act(async () => tree.getState().goToStart());
    expect(tree.getState().currentNode().fen).not.toBe(asked);
    await act(async () => later.resolve(MODEL_LIST));
    await act(async () => {});
    expect(mocks.personalTurn.mock.calls.length > 0).toBe(accepted);
    await act(async () => store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]));
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
    expect(input.board?.moves).toEqual(["e2e4", "e7e5"]);
  },
);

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

describe("Explain and what the composer holds (f-20261229-07, f-20261229-08)", () => {
  function explainRequest(tree: ReturnType<typeof createTreeStore>, question: string) {
    return {
      ...debriefRequest(tree),
      kind: "explain" as const,
      analysisKey: undefined,
      question,
    };
  }

  /** The panel at a board with an answer running that ends only through `end`. */
  async function whileAnswering() {
    const store = await readyStore();
    const answer = deferred<object>();
    mocks.personalTurn.mockReturnValueOnce(answer.promise);
    const { tab, tree } = boardTab();
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    const explain = (question: string) =>
      act(async () => store.set(coachExplainRequestFamily(tab), explainRequest(tree, question)));
    await explain("Explain A.");
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const end = () =>
      act(async () =>
        answer.resolve({
          type: "completed",
          text: "Done.",
          segments: [{ type: "text", text: "Done." }],
        }),
      );
    return { store, el, tab, tree, explain, end };
  }

  const waitingText = (store: ReturnType<typeof createStore>) =>
    store.get(personalWaitingQuestionAtom)?.request.question;

  test("during an answer every Explain waits, the typed draft stays, and they go out by themselves", async () => {
    const { store, el, explain, end } = await whileAnswering();
    await act(async () => store.set(personalDraftAtom, "my long typed text"));
    await explain("Explain B.");
    await explain("Explain C.");
    expect(store.get(personalDraftAtom)).toBe("my long typed text");
    expect(waitingText(store)).toBe("Explain B.\n\nExplain C.");
    expect(status(el)).toBeNull();

    await end();
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
    expect((mocks.personalTurn.mock.calls[1][2] as PersonalTurnInput).question).toBe(
      "Explain B.\n\nExplain C.",
    );
    expect(store.get(personalDraftAtom)).toBe("my long typed text");
  });

  test.each(["", "typed"])(
    "an Explain does not join a question waiting from another game (draft: %j)",
    async (draft) => {
      const { store, el, tab, explain } = await whileAnswering();
      await explain("Explain B.");
      const waiting = store.get(personalWaitingQuestionAtom)!;
      for (const elsewhere of [
        { tab: "another-tab", documentId: waiting.request.board!.documentId },
        { tab, documentId: -1 },
        // Asked in the dock.
        null,
      ]) {
        const board = elsewhere ? { ...waiting.request.board!, ...elsewhere } : undefined;
        const other = { ...waiting, request: { ...waiting.request, board } };
        await act(async () => {
          store.set(personalWaitingQuestionAtom, other);
          store.set(personalDraftAtom, draft);
        });
        await explain("Explain C.");
        expect(store.get(personalWaitingQuestionAtom)).toBe(other);
        expect(store.get(personalDraftAtom)).toBe(draft || "Explain C.");
        expect(status(el)).toBe(translations["PersonalCoach.Start.Running"]);
      }
    },
  );

  test("an Explain that no longer fits the waiting question says so and fills an empty draft only", async () => {
    const { store, el, explain } = await whileAnswering();
    await explain("Explain B.");
    const { request } = store.get(personalWaitingQuestionAtom)!;
    act(() => {
      addWaitingQuestion(store, { ...request, question: "x".repeat(MAX_QUESTION_CHARS - 20) });
    });
    const before = store.get(personalWaitingQuestionAtom);
    await explain("Explain C, which is too long.");
    expect(store.get(personalWaitingQuestionAtom)).toBe(before);
    expect(store.get(personalDraftAtom)).toBe("Explain C, which is too long.");
    expect(el.querySelector('[data-testid="personal-coach-waiting-refused"]')?.textContent).toBe(
      translations["PersonalCoach.Waiting.TooLong"],
    );
    await explain("Explain D, which is too long.");
    expect(store.get(personalDraftAtom)).toBe("Explain C, which is too long.");
  });

  test("the line of an earlier Explain goes when a later one waits or meets another block", async () => {
    const { store, el, explain } = await whileAnswering();
    const refused = () => el.querySelector('[data-testid="personal-coach-waiting-refused"]');
    await explain("Explain B.");
    const waiting = store.get(personalWaitingQuestionAtom)!;
    const elsewhere = { ...waiting, request: { ...waiting.request, board: undefined } };
    const full = {
      ...waiting,
      request: { ...waiting.request, question: "x".repeat(MAX_QUESTION_CHARS) },
    };

    await act(async () => store.set(personalWaitingQuestionAtom, elsewhere));
    await explain("Explain C.");
    expect(status(el)).toBe(translations["PersonalCoach.Start.Running"]);
    await act(async () => store.set(personalWaitingQuestionAtom, full));
    await explain("Explain D.");
    expect(status(el)).toBeNull();
    expect(refused()).not.toBeNull();
    await act(async () => store.set(personalWaitingQuestionAtom, elsewhere));
    await explain("Explain E.");
    expect(refused()).toBeNull();
    expect(status(el)).toBe(translations["PersonalCoach.Start.Running"]);
    await act(async () => store.set(personalWaitingQuestionAtom, waiting));
    await explain("Explain F.");
    expect(waitingText(store)).toBe("Explain B.\n\nExplain F.");
    expect(status(el)).toBeNull();
  });

  test("with the notice not accepted the typed draft stays and the line names the block until it is gone", async () => {
    const store = await readyStore();
    store.set(personalCoachNoticeAcceptedAtom, []);
    store.set(personalDraftAtom, "my long typed text");
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), explainRequest(tree, "Explain A."));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(status(el)).toBe(translations["PersonalCoach.Start.NoticeNotAccepted"]),
    );
    expect(store.get(personalDraftAtom)).toBe("my long typed text");
    await act(async () => store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]));
    expect(status(el)).toBeNull();
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("when nothing blocks it is sent into the conversation, asks nothing and leaves the draft", async () => {
    const store = await readyStore();
    store.set(personalConversationAtom, {
      id: "c",
      messages: [{ id: "q1", role: "user" as const, text: "Earlier" }],
    });
    store.set(personalDraftAtom, "my long typed text");
    const { tab, tree } = boardTab();
    store.set(coachExplainRequestFamily(tab), explainRequest(tree, "Explain A."));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    expect(button(el, "personal-coach-start-new")).toBeNull();
    expect(store.get(personalDraftAtom)).toBe("my long typed text");
  });

  test("an Explain that is sent ends the reading of the last answer", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await act(async () => store.set(coachReadingAtom, playingReading()));
    await act(async () =>
      store.set(coachExplainRequestFamily(tab), explainRequest(tree, "Explain A.")),
    );
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    expect(store.get(coachReadingAtom)).toBeNull();
    expect(mocks.speechPlaybackControl).toHaveBeenCalledWith("job-1", "stop");
  });

  test("a waiting Explain ends the reading when it is asked, not when it goes out by itself", async () => {
    const { store, explain, end } = await whileAnswering();
    await act(async () => store.set(coachReadingAtom, playingReading()));
    await explain("Explain B.");
    expect(store.get(coachReadingAtom)).toBeNull();
    expect(mocks.speechPlaybackControl).toHaveBeenCalledWith("job-1", "stop");

    const next = playingReading({ jobId: "job-2" });
    await act(async () => store.set(coachReadingAtom, next));
    await end();
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
    expect(store.get(coachReadingAtom)).toMatchObject({ jobId: "job-2" });
  });

  test("an Explain that is not asked leaves the reading alone", async () => {
    const store = await readyStore();
    store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    const { tab, tree } = boardTab();
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await act(async () => store.set(coachReadingAtom, playingReading()));
    await act(async () =>
      store.set(coachExplainRequestFamily(tab), explainRequest(tree, "Explain A.")),
    );
    await vi.waitFor(() => expect(status(el)).toBe(translations["PersonalCoach.Start.NoModel"]));
    expect(store.get(coachReadingAtom)).toMatchObject({ jobId: "job-1" });
  });
});

describe("the game note at the board (area 1)", () => {
  test("a running write_game_notes says that the Coach writes down the game note", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(personalRunningTurnAtom, {
      question: "Debrief",
      text: "",
      activity: { source: "gameNote", text: null },
      stopping: false,
      orphaned: false,
      ...RUNNING_TURN_IDENTITY,
    });
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-running"]')?.textContent).toContain(
        translations["PersonalCoach.WritingGameNote"],
      ),
    );
  });
});

describe("feedback on a practice session at the board (f-20261212-03)", () => {
  function feedbackRequest(tree: ReturnType<typeof createTreeStore>, over: object = {}) {
    const state = tree.getState();
    return {
      id: `practice-feedback-${Math.random()}`,
      kind: "practiceFeedback" as const,
      practiceSession: "practice-session-1",
      documentId: state.documentId,
      fen: state.currentNode().fen,
      clickedAt: Date.now(),
      question: "",
      ...over,
    };
  }

  test("it sends the fixed message with the session, the work and the board part", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    // Placed for another position: practice feedback does not depend on the board's position.
    store.set(coachExplainRequestFamily(tab), feedbackRequest(tree, { fen: "other" }));
    await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
    expect(input.work).toBe("practiceFeedback");
    expect(input.practiceSession).toBe("practice-session-1");
    expect(input.question).toBe(translations["PersonalCoach.PracticeFeedback.FirstMessage"]);
    expect(input.board?.debrief).toBe(false);
    expect(store.get(coachExplainRequestFamily(tab))).toBeNull();
  });

  test("a session none of whose attempts was stored sends nothing and says so", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    // The window has no append command here, so the one write fails and nothing is stored.
    practiceSessionRecorder.append(
      { id: "practice-unstored", surface: "practice", subject: "Ruy Lopez.pgn" },
      {
        exercise: "card",
        fen: tree.getState().currentNode().fen,
        result: "right",
        expected: "e4",
        moves: ["e4"],
        retries: 0,
        hint: false,
        solutionShown: false,
        responseMs: 1000,
        at: Date.now(),
      },
    );
    store.set(
      coachExplainRequestFamily(tab),
      feedbackRequest(tree, { practiceSession: "practice-unstored" }),
    );
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')?.textContent).toBe(
        translations["PersonalCoach.PracticeFeedback.NotStored"],
      ),
    );
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(store.get(coachExplainRequestFamily(tab))).toBeNull();
  });

  test("a move on the board while the start question is open still sends it", async () => {
    const store = await readyStore();
    const { tab, tree } = boardTab();
    store.set(personalConversationAtom, {
      id: "c",
      messages: [{ id: "q1", role: "user" as const, text: "Earlier" }],
    });
    store.set(coachExplainRequestFamily(tab), feedbackRequest(tree));
    const el = await mount(atBoard(tree, { tab, tree, engine, referenceDb: null }), store);
    await vi.waitFor(() => expect(button(el, "personal-coach-start-continue")).not.toBeNull());
    await act(async () => {
      tree.getState().makeMoves({ payload: ["Nf3"] });
    });
    await click(button(el, "personal-coach-start-continue"));
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
    expect(input.work).toBe("practiceFeedback");
    expect(input.practiceSession).toBe("practice-session-1");
  });
});
