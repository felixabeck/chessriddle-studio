import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ConnectionSummary, TrainingPlanState } from "@/bindings";
import { resetPlanProposalRequestTimerForTests } from "@/components/coach/coachPageState";
import { coachConnectionsAtom, coachSelectionAtom } from "@/state/coach";
import {
  personalCoachNoticeAcceptedAtom,
  personalConversationAtom,
  personalDraftAtom,
} from "@/state/personalCoach";
import { resetPersonalTurnForTests } from "@/state/personalCoachTurns";
import { personalStartRequestAtom } from "@/state/personalCoach";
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

import PersonalCoachPanel from "./PersonalCoachPanel";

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

async function readyStore() {
  const store = createStore();
  await store.set(coachConnectionsAtom);
  store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
  store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
  return store;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const SUMMARY = {
  state: "reviewed",
  rulesVersion: 1,
  analysisKey: "a".repeat(64),
  date: "2026.11.20",
  dateKey: "20261120",
  time: null,
  white: "Me",
  black: "Them",
  userSide: "white",
  result: "1-0",
  timeControl: "300+0",
  timeClass: "blitz",
  plyCount: 60,
  accuracy: 80,
  phaseAccuracy: { opening: 90, middlegame: 75, endgame: null },
  mistakesByKind: {
    allowsMate: 0,
    missesMate: 0,
    losesMaterial: 1,
    missesMaterial: 0,
    missesWin: 0,
    decisive: 0,
    other: 0,
  },
  mistakesByPhase: { opening: 0, middlegame: 1, endgame: 0 },
  clockedMoves: 30,
  timeTroubleMoves: 2,
  timeTroubleMistakes: 0,
  repertoire: { status: "none" },
};

function windowRows() {
  return {
    rows: [
      {
        sourceId: "database:mine.db3",
        contentId: "c".repeat(64),
        rowNumberHint: 1,
        document: JSON.stringify(SUMMARY),
      },
    ],
    cut: false,
  };
}

const FILTERS = {
  window: "last30" as const,
  timeClasses: ["blitz" as const],
  side: "all" as const,
};

function patternRequest(over: object = {}) {
  return {
    id: `start-${Math.random()}`,
    clickedAt: Date.now(),
    question: "What repeats in these games of mine?",
    kind: "patternReview" as const,
    filters: FILTERS,
    ...over,
  };
}

function button(testId: string) {
  return document.querySelector(`[data-testid="${testId}"]`);
}

const dock = () => <PersonalCoachPanel openSettings={vi.fn()} />;

describe("the Coach page's start request in the dock (step 4, K5)", () => {
  test("a pattern review reads its packet and sends it in place of the digest", async () => {
    const store = await readyStore();
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue(windowRows());
    store.set(personalStartRequestAtom, patternRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const [, ticket, input] = mocks.personalTurn.mock.calls[0] as [
      string,
      string,
      PersonalTurnInput,
    ];
    expect(ticket).toBe("ticket-1");
    expect(input.work).toBe("patternReview");
    expect(input.question).toBe("What repeats in these games of mine?");
    expect(input.digest.kind).toBe("packet");
    expect(input.digest.kind === "packet" && input.digest.text).toContain(
      "Filters: Window: Last 30 games | Time control: Blitz | Color: All",
    );
    // Only the packet's one window was read: no games digest for this turn.
    expect(mocks.reviewCacheQueryReviewedWindow).toHaveBeenCalledTimes(1);
    expect(store.get(personalStartRequestAtom)).toBeNull();
  });

  test("the start card's Start waits while a start request is prepared (step 10)", async () => {
    mocks.notebookListEntries.mockResolvedValue({ entries: [], total: 0 });
    const read = deferred<ReturnType<typeof windowRows>>();
    mocks.reviewCacheQueryReviewedWindow.mockReturnValue(read.promise);
    const store = await readyStore();
    store.set(personalStartRequestAtom, patternRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(button("personal-coach-start-status")).not.toBeNull());
    await vi.waitFor(() => expect(button("personal-coach-setup-start")).not.toBeNull());
    expect((button("personal-coach-setup-start") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      read.resolve(windowRows());
    });
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    expect((mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput).work).toBe("patternReview");
  });

  test("with a conversation it asks first, after the packet was read; not now leaves it as it was", async () => {
    const store = await readyStore();
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue(windowRows());
    const before = { id: "c", messages: [{ id: "q1", role: "user" as const, text: "Earlier" }] };
    store.set(personalConversationAtom, before);
    store.set(personalStartRequestAtom, patternRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(button("personal-coach-start-not-now")).not.toBeNull());
    expect(mocks.reviewCacheQueryReviewedWindow).toHaveBeenCalledTimes(1);
    await click(button("personal-coach-start-not-now"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(store.get(personalConversationAtom)).toBe(before);
  });

  test("start a new conversation clears it only after the packet was read, then sends", async () => {
    const store = await readyStore();
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue(windowRows());
    store.set(personalConversationAtom, {
      id: "c",
      messages: [{ id: "q1", role: "user" as const, text: "Earlier" }],
    });
    store.set(personalStartRequestAtom, patternRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(button("personal-coach-start-new")).not.toBeNull());
    await click(button("personal-coach-start-new"));
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    expect((mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput).history).toEqual([]);
  });

  test("games that cannot be read start nothing, say so and leave the conversation as it was", async () => {
    const store = await readyStore();
    mocks.reviewCacheQueryReviewedWindow.mockRejectedValue(new Error("storage"));
    const before = { id: "c", messages: [{ id: "q1", role: "user" as const, text: "Earlier" }] };
    store.set(personalConversationAtom, before);
    store.set(personalStartRequestAtom, patternRequest());
    const el = await mount(dock(), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')?.textContent).toBe(
        translations["PersonalCoach.PatternReview.GamesUnreadable"],
      ),
    );
    expect(button("personal-coach-start-new")).toBeNull();
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(store.get(personalConversationAtom)).toBe(before);
  });

  test("a result is dropped when the body was left or the connection changed meanwhile", async () => {
    const store = await readyStore();
    const left = deferred<ReturnType<typeof windowRows>>();
    mocks.reviewCacheQueryReviewedWindow.mockReturnValueOnce(left.promise);
    store.set(personalStartRequestAtom, patternRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(mocks.reviewCacheQueryReviewedWindow).toHaveBeenCalled());
    await act(async () => root!.unmount());
    root = null;
    await act(async () => left.resolve(windowRows()));
    expect(mocks.personalTurn).not.toHaveBeenCalled();

    const changed = deferred<ReturnType<typeof windowRows>>();
    mocks.reviewCacheQueryReviewedWindow.mockReturnValueOnce(changed.promise);
    store.set(personalStartRequestAtom, patternRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(mocks.reviewCacheQueryReviewedWindow).toHaveBeenCalledTimes(2));
    await act(async () =>
      store.set(coachSelectionAtom, { connection: "conn-2", model: "gpt-test", effort: null }),
    );
    await act(async () => changed.resolve(windowRows()));
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("a request older than its lifetime is dropped", async () => {
    const store = await readyStore();
    store.set(personalStartRequestAtom, patternRequest({ clickedAt: 0 }));
    await mount(dock(), store);
    await vi.waitFor(() => expect(store.get(personalStartRequestAtom)).toBeNull());
    expect(mocks.reviewCacheQueryReviewedWindow).not.toHaveBeenCalled();
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("a request that cannot start says what is missing and sends nothing", async () => {
    const store = await readyStore();
    store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    store.set(personalStartRequestAtom, patternRequest());
    const el = await mount(dock(), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')?.textContent).toBe(
        translations["PersonalCoach.Start.NoModel"],
      ),
    );
    expect(mocks.reviewCacheQueryReviewedWindow).not.toHaveBeenCalled();
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("talking a review through sends its first message with the work and the ordinary digest", async () => {
    const store = await readyStore();
    store.set(personalStartRequestAtom, {
      id: "review-1",
      clickedAt: Date.now(),
      question: "Let's talk through my weekly review for Nov 23 – 29, 2026.",
      kind: "reviewTalk",
    });
    await mount(dock(), store);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
    expect(input.work).toBe("reviewTalk");
    expect(input.digest.kind).not.toBe("packet");
    expect(input.question).toBe("Let's talk through my weekly review for Nov 23 – 29, 2026.");
  });

  test("a cancelled games read starts nothing and says the games could not be read", async () => {
    const store = await readyStore();
    const { ReviewCacheCommandError } = await import("@/platform/coach");
    mocks.reviewCacheQueryReviewedWindow.mockRejectedValue(
      new ReviewCacheCommandError("cancelled"),
    );
    store.set(personalStartRequestAtom, patternRequest());
    const el = await mount(dock(), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')?.textContent).toBe(
        translations["PersonalCoach.PatternReview.GamesUnreadable"],
      ),
    );
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("a newer request while the packet is read drops the older one's result", async () => {
    const store = await readyStore();
    const slow = deferred<ReturnType<typeof windowRows>>();
    mocks.reviewCacheQueryReviewedWindow.mockReturnValueOnce(slow.promise);
    store.set(personalStartRequestAtom, patternRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(mocks.reviewCacheQueryReviewedWindow).toHaveBeenCalledTimes(1));
    await act(async () =>
      store.set(personalStartRequestAtom, {
        id: "review-newer",
        clickedAt: Date.now(),
        question: "Let's talk through my monthly review.",
        kind: "reviewTalk",
      }),
    );
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    await act(async () => slow.resolve(windowRows()));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.personalTurn).toHaveBeenCalledTimes(1);
    expect((mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput).work).toBe("reviewTalk");
  });

  test("a newer request while the question is open answers the older one with not now", async () => {
    const store = await readyStore();
    mocks.reviewCacheQueryReviewedWindow.mockResolvedValue(windowRows());
    store.set(personalConversationAtom, {
      id: "c",
      messages: [{ id: "q1", role: "user" as const, text: "Earlier" }],
    });
    store.set(personalStartRequestAtom, patternRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(button("personal-coach-start-continue")).not.toBeNull());
    await act(async () =>
      store.set(personalStartRequestAtom, {
        id: "review-newer",
        clickedAt: Date.now(),
        question: "Let's talk through my weekly review.",
        kind: "reviewTalk",
      }),
    );
    await vi.waitFor(() => expect(button("personal-coach-start-continue")).not.toBeNull());
    await click(button("personal-coach-start-continue"));
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mocks.personalTurn).toHaveBeenCalledTimes(1);
    expect((mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput).work).toBe("reviewTalk");
  });

  test("the line about what blocks a start clears once nothing blocks", async () => {
    const store = await readyStore();
    store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    store.set(personalStartRequestAtom, patternRequest());
    const el = await mount(dock(), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')).not.toBeNull(),
    );
    await act(async () =>
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null }),
    );
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')).toBeNull(),
    );
  });
});

describe("Plan it with the Coach through the start procedure (step 8, R3.3)", () => {
  const PLAN_QUESTION = "Help me make a training plan.";
  const planRequest = () => ({
    id: `plan-${Math.random()}`,
    clickedAt: Date.now(),
    question: PLAN_QUESTION,
    kind: "planWithCoach" as const,
  });

  test("an empty conversation gets the question at once, with no work of its own", async () => {
    const store = await readyStore();
    const before = store.get(personalConversationAtom).id;
    store.set(personalStartRequestAtom, planRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
    expect(input.question).toBe(PLAN_QUESTION);
    expect(input.work ?? null).toBeNull();
    expect(store.get(personalConversationAtom).id).toBe(before);
    expect(button("personal-coach-start-new")).toBeNull();
    // A question that is sent does not also wait in the composer.
    expect(store.get(personalDraftAtom)).toBe("");
  });

  test("a filled conversation asks first; a new conversation gets a new id and the question", async () => {
    const store = await readyStore();
    store.set(personalConversationAtom, {
      id: "c-old",
      messages: [{ id: "q1", role: "user" as const, text: "Earlier" }],
    });
    store.set(personalStartRequestAtom, planRequest());
    await mount(dock(), store);
    await vi.waitFor(() => expect(button("personal-coach-start-new")).not.toBeNull());
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    await click(button("personal-coach-start-new"));
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    const conversation = store.get(personalConversationAtom);
    expect(conversation.id).not.toBe("c-old");
    expect(conversation.messages.some((message) => message.text === "Earlier")).toBe(false);
    const input = mocks.personalTurn.mock.calls[0][2] as PersonalTurnInput;
    expect(input.question).toBe(PLAN_QUESTION);
    expect(input.work ?? null).toBeNull();
    expect(store.get(personalDraftAtom)).toBe("");
  });

  test("while the Coach cannot send, the question waits in an empty composer and the line says why", async () => {
    const store = await readyStore();
    store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    store.set(personalStartRequestAtom, planRequest());
    const el = await mount(dock(), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')?.textContent).toBe(
        translations["PersonalCoach.Start.NoModel"],
      ),
    );
    expect(store.get(personalDraftAtom)).toBe(PLAN_QUESTION);
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("a draft the player typed is never replaced", async () => {
    const store = await readyStore();
    store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    store.set(personalDraftAtom, "My own words");
    store.set(personalStartRequestAtom, planRequest());
    const el = await mount(dock(), store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-start-status"]')).not.toBeNull(),
    );
    expect(store.get(personalDraftAtom)).toBe("My own words");
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });
});
