import { playingReading } from "@/tests/coachReading";
import { RUNNING_TURN_IDENTITY } from "@/tests/runningTurn";
import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type {
  CoachChangeRecord,
  ConnectionSummary,
  PersonalPlanProposal,
  PersonalTurnUpdate,
  TrainingPlan,
  TrainingPlanState,
  VoiceInput,
} from "@/bindings";
import {
  coachGameNoteOpenRequestAtom,
  coachNotebookKindAtom,
  coachNotebookRevisionAtom,
  coachNotebookShowArchivedAtom,
  coachProfileViewAtom,
  coachSectionAtom,
  coachTrainingCalendarDayRequestAtom,
  coachTrainingViewAtom,
  planProposalReviewRequestAtom,
  resetPlanProposalRequestTimerForTests,
} from "@/components/coach/coachPageState";
import { photoDropConsumer } from "@/components/coach/photoDropRouting";
import { CoachCommandError, NotebookCommandError } from "@/platform/coach";
import { coachConnectionsAtom, coachSelectionAtom, selectCoachConnection } from "@/state/coach";
import {
  assistantAvailableAtom,
  assistantDockModeAtom,
  assistantPanelOpenAtom,
  coachConnectionHandlesAtom,
  coachEnabledAtom,
} from "@/state/coachAvailability";
import {
  PERSONAL_COACH_NOTICE_VERSION,
  personalCoachNoticeAcceptedAtom,
  personalAttachmentsAtom,
  personalConversationAtom,
  personalDraftAtom,
  personalRunningTurnAtom,
  personalSetupCheckAtom,
  personalWaitingQuestionAtom,
} from "@/state/personalCoach";
import {
  personalCoachChangedCardDismissedAtom,
  personalCoachIntroDismissedAtom,
  personalCoachSetupCardDismissedAtom,
} from "@/state/personalCoachIntro";
import {
  addWaitingQuestion,
  resetPersonalTurnForTests,
  sendPersonalCoachMessage,
} from "@/state/personalCoachTurns";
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
  speechPlaybackControl: vi.fn(async () => true),
  voiceInputCancel: vi.fn(async () => true),
  voiceInputEvents: vi.fn(),
  coachChatTakeDroppedPictures: vi.fn(),
  notebookListCoachChanges: vi.fn(),
  notebookUndoCoachChange: vi.fn(),
  notebookUndoCoachTurn: vi.fn(),
  notebookListEntries: vi.fn(),
  notebookGetTrainingPlan: vi.fn(),
  notebookListCalendar: vi.fn(),
  notebookAddProposedTasks: vi.fn(),
  reviewCacheQueryReviewedWindow: vi.fn(),
  navigate: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
  // The window serves no Coach tools in these tests (step 18, G).
  tauriSubscriptions: {
    personalToolRequest: async () => () => {},
    personalToolCancel: async () => () => {},
    pgnFileDrag: async () => () => {},
    speechPlayback: async () => () => {},
    voiceInput: async (listener: unknown) => {
      mocks.voiceInputEvents(listener);
      return () => {};
    },
  },
  tauri: {
    coachAvailable: mocks.coachAvailable,
    coachConnectionHandles: mocks.coachConnectionHandles,
    coachConnections: mocks.coachConnections,
    coachModels: mocks.coachModels,
    prepareNativeRead: mocks.prepareNativeRead,
    cancelNativeRead: mocks.cancelNativeRead,
    personalTurn: mocks.personalTurn,
    speechPlaybackControl: mocks.speechPlaybackControl,
    speechInstalled: async () => [
      { id: "helper-linux", sha256: "a" },
      { id: "recognizer", sha256: "b" },
    ],
    voiceInputStart: async () => null,
    voiceInputCancel: mocks.voiceInputCancel,
    coachChatTakeDroppedPictures: mocks.coachChatTakeDroppedPictures,
    notebookListCoachChanges: mocks.notebookListCoachChanges,
    notebookUndoCoachChange: mocks.notebookUndoCoachChange,
    notebookUndoCoachTurn: mocks.notebookUndoCoachTurn,
    notebookListEntries: mocks.notebookListEntries,
    notebookGetTrainingPlan: mocks.notebookGetTrainingPlan,
    notebookListCalendar: mocks.notebookListCalendar,
    notebookAddProposedTasks: mocks.notebookAddProposedTasks,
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

vi.mock("@/utils/coach/speechCatalog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/coach/speechCatalog")>()),
  getSpeechCatalog: async () => [
    { kind: "helper", id: "helper-linux", os: "linux", version: "1", protocol: 1, sha256: "a" },
    { kind: "recognizer", id: "recognizer", sha256: "b" },
  ],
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

import { savedConversationSaveErrorAtom } from "@/state/savedConversations";
import { CoachIntroCard } from "@/components/coach/CoachIntroCard";
import { AssistantPanelHost } from "./AssistantPanelHost";
import PersonalCoachPanel from "./PersonalCoachPanel";
import { coachVoiceSpeedAtom } from "@/state/atoms";
import { type CoachReading, coachReadingAtom, voiceQuestionIdsAtom } from "./coachReading";
import { pendingVoiceQuestionsAtom, voiceInputAtom } from "./coachVoiceInput";

const CONN_1: ConnectionSummary = {
  handle: "conn-1",
  kind: "api",
  label: "OpenAI",
  address: "https://api.openai.com/v1",
  hasKey: true,
  account: null,
  status: "ready",
};

const CONN_2: ConnectionSummary = {
  handle: "conn-2",
  kind: "chatGpt",
  label: "ChatGPT",
  address: null,
  hasKey: false,
  account: "me@example.com",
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

function typeDraft(el: HTMLElement, value: string) {
  const field = el.querySelector("textarea") as HTMLTextAreaElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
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

describe("PersonalCoachPanel states & notice (C1, C6)", () => {
  test("shows the conversation and composer before acceptance; a question asks the full C1 notice first and goes out once accepted", async () => {
    mocks.personalTurn.mockResolvedValue({
      type: "completed",
      text: "Hello",
      segments: [{ type: "text", text: "Hello" }],
    });
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

    // No gate: the composer is there before acceptance.
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    expect(el.querySelector('[data-testid="personal-coach-gate"]')).toBeNull();

    await act(async () => typeDraft(el, "What should I train?"));
    await click(el.querySelector('button[aria-label="Send"]'));

    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    // Nothing is sent before the notice is accepted.
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="dialog"]')!;
    const noticeText = dialog.textContent ?? "";
    expect(noticeText).toContain("OpenAI");
    expect(noticeText).toMatch(/question/i);
    expect(noticeText).toMatch(/notes/i);
    expect(noticeText).toMatch(/plan/i);
    expect(noticeText).toMatch(/principles/i);
    expect(noticeText).toMatch(/training log/i);
    expect(noticeText).toMatch(/game notes/i);
    expect(noticeText).toMatch(/opponents/i);
    expect(noticeText).toMatch(/open page/i);
    expect(noticeText).toMatch(/undo its changes, except a new repertoire file/i);
    // Step 8: the notice is set in sections, each with a heading.
    expect(dialog.querySelectorAll("h3")).toHaveLength(4);

    const acceptBtn = Array.from(dialog.querySelectorAll("button")).find(
      (b) => (b.textContent ?? "").trim() === translations["PersonalCoach.Notice.Accept"],
    );
    await click(acceptBtn ?? null);

    expect(store.get(personalCoachNoticeAcceptedAtom)).toContain("conn-1");
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
    const sentInput = mocks.personalTurn.mock.calls[0][2] as { question: string };
    expect(sentInput.question).toBe("What should I train?");
  });

  describe("Send while no model can answer", () => {
    const sendButton = (el: HTMLElement) =>
      el.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    const connecting = (el: HTMLElement) =>
      el.querySelector('[data-testid="ai-composer-connecting"]');
    const problem = () => document.querySelector('[data-testid="ai-connection-problem"]');
    const MODELS = {
      models: [{ id: "gpt-test", name: "GPT Test", effortLevels: [], defaultEffort: null }],
    };

    /** The Coach whose model list failed; the next read of it answers when the test says so. */
    async function failedPanel() {
      let answer!: (list: typeof MODELS) => void;
      let refuse!: (cause: unknown) => void;
      mocks.coachModels.mockRejectedValueOnce(new CoachCommandError("network"));
      mocks.coachModels.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          answer = resolve;
          refuse = reject;
        }),
      );
      mocks.personalTurn.mockReturnValue(new Promise<PersonalTurnUpdate>(() => {}));
      const store = createStore();
      await store.set(coachConnectionsAtom);
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      expect(problem()).not.toBeNull();
      await act(async () => typeDraft(el, "What should I train?"));
      return { el, store, answer, refuse };
    }

    test("the question stays in the field while the connection is tried and goes out once by itself", async () => {
      const { el, answer } = await failedPanel();
      await click(sendButton(el));
      expect(connecting(el)).not.toBeNull();
      expect(problem()).toBeNull();
      expect(el.querySelector("textarea")!.value).toBe("What should I train?");
      expect(sendButton(el).disabled).toBe(true);
      expect(mocks.personalTurn).not.toHaveBeenCalled();

      await act(async () => answer(MODELS));
      await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
      expect(mocks.personalTurn.mock.calls[0][2]).toMatchObject({
        question: "What should I train?",
      });
      expect(el.querySelector("textarea")!.value).toBe("");
      expect(connecting(el)).toBeNull();
    });

    test("an edited question is not sent by itself", async () => {
      const { el, answer } = await failedPanel();
      await click(sendButton(el));
      await act(async () => typeDraft(el, "What should I train today?"));
      expect(connecting(el)).toBeNull();
      await act(async () => answer(MODELS));
      await act(async () => {});
      expect(mocks.personalTurn).not.toHaveBeenCalled();
      expect(el.querySelector("textarea")!.value).toBe("What should I train today?");
      expect(sendButton(el).disabled).toBe(false);
    });

    test("another chosen model lets the question go", async () => {
      const { el, store, answer } = await failedPanel();
      await click(sendButton(el));
      await act(async () =>
        store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null }),
      );
      await act(async () => answer(MODELS));
      await act(async () => {});
      expect(mocks.personalTurn).not.toHaveBeenCalled();
      expect(el.querySelector("textarea")!.value).toBe("What should I train?");
    });

    test("a connection that fails again keeps the question and says why with Retry", async () => {
      const { el, refuse } = await failedPanel();
      await click(sendButton(el));
      await act(async () => refuse(new CoachCommandError("network")));
      await act(async () => {});
      expect(connecting(el)).toBeNull();
      expect(problem()?.textContent).toContain(translations["Coach.Error.Network"]);
      expect(problem()?.querySelector("button")?.textContent).toBe(translations["Common.Retry"]);
      expect(el.querySelector("textarea")!.value).toBe("What should I train?");
      expect(mocks.personalTurn).not.toHaveBeenCalled();
      // A later recovery does not send what the player no longer waits for.
      await click(problem()!.querySelector("button"));
      await act(async () => {});
      expect(problem()).toBeNull();
      expect(mocks.personalTurn).not.toHaveBeenCalled();
    });

    test("Send while the first model list still loads waits for it", async () => {
      let answer!: (list: typeof MODELS) => void;
      mocks.coachModels.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      mocks.personalTurn.mockReturnValue(new Promise<PersonalTurnUpdate>(() => {}));
      const store = createStore();
      await store.set(coachConnectionsAtom);
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await act(async () => typeDraft(el, "What should I train?"));
      await click(sendButton(el));
      expect(connecting(el)).not.toBeNull();
      expect(mocks.coachModels).toHaveBeenCalledTimes(1);
      await act(async () => answer(MODELS));
      await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
    });

    test("opening the model menu tries the failed connection again", async () => {
      const { el, answer } = await failedPanel();
      const reads = mocks.coachModels.mock.calls.length;
      await click(el.querySelector('form button[aria-label^="AI model: "]'));
      expect(mocks.coachModels).toHaveBeenCalledTimes(reads + 1);
      await act(async () => answer(MODELS));
      await act(async () => {});
      expect(problem()).toBeNull();
      expect(mocks.personalTurn).not.toHaveBeenCalled();
    });

    test("pictures stay when the connection fails again, and a picture taken away lets the question go", async () => {
      const { el, store, refuse } = await failedPanel();
      const pictures = () => store.get(personalAttachmentsAtom).pictures;
      await act(async () =>
        store.set(personalAttachmentsAtom, (state) => ({ ...state, pictures: ["data:a"] })),
      );
      await click(sendButton(el));
      await act(async () => refuse(new CoachCommandError("network")));
      await act(async () => {});
      expect(pictures()).toEqual(["data:a"]);

      let answer!: (list: typeof MODELS) => void;
      mocks.coachModels.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      await click(sendButton(el));
      expect(connecting(el)).not.toBeNull();
      await act(async () =>
        store.set(personalAttachmentsAtom, (state) => ({ ...state, pictures: [] })),
      );
      await act(async () => answer(MODELS));
      await act(async () => {});
      expect(mocks.personalTurn).not.toHaveBeenCalled();
    });

    test("another conversation lets the question go", async () => {
      const { el, store, answer } = await failedPanel();
      await click(sendButton(el));
      await act(async () =>
        store.set(personalConversationAtom, (current) => ({ ...current, id: "another" })),
      );
      await act(async () => answer(MODELS));
      await act(async () => {});
      expect(mocks.personalTurn).not.toHaveBeenCalled();
    });

    test("a connection list that cannot be read says Connecting… first, then why with Retry", async () => {
      vi.useFakeTimers();
      try {
        mocks.coachConnections.mockRejectedValue(new CoachCommandError("storage"));
        const store = createStore();
        const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
        await act(async () => vi.advanceTimersByTimeAsync(0));
        expect(el.querySelector('[role="alert"]')).toBeNull();
        expect(el.textContent).toContain(translations["Coach.Connecting"]);
        await act(async () => vi.runAllTimersAsync());
        expect(el.querySelector('[role="alert"]')?.textContent).toBe(
          translations["Coach.Error.Storage"],
        );
        mocks.coachConnections.mockResolvedValue([CONN_1]);
        const retry = [...el.querySelectorAll("button")].find(
          (candidate) => candidate.textContent === translations["Common.Retry"],
        );
        await click(retry ?? null);
        expect(el.querySelector("textarea")).not.toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    test("with no connection chosen, Send opens the model menu", async () => {
      mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
      const store = createStore();
      await store.set(coachConnectionsAtom);
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await act(async () => typeDraft(el, "What should I train?"));
      const menu = el.querySelector('form button[aria-label^="AI model: "]')!;
      expect(menu.getAttribute("aria-expanded")).toBe("false");
      await click(sendButton(el));
      expect(menu.getAttribute("aria-expanded")).toBe("true");
      expect(mocks.personalTurn).not.toHaveBeenCalled();
    });

    test("a chosen connection the keyring does not answer for is not replaced by another one", async () => {
      mocks.coachConnections.mockResolvedValue([
        { ...CONN_1, status: "storageUnavailable" },
        CONN_2,
      ]);
      const store = createStore();
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      store.set(personalCoachNoticeAcceptedAtom, ["conn-1", "conn-2"]);
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      // It is still asked again by itself: nothing is red yet.
      expect(problem()).toBeNull();
      expect(mocks.coachModels).not.toHaveBeenCalled();
      await act(async () => typeDraft(el, "What should I train?"));

      // It answers again: Send reaches the connection the player chose.
      mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
      mocks.personalTurn.mockReturnValue(new Promise<PersonalTurnUpdate>(() => {}));
      await click(sendButton(el));
      expect(connecting(el)).not.toBeNull();
      await act(async () => store.set(coachConnectionsAtom));
      await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(1));
      expect(mocks.coachModels).toHaveBeenCalledWith("conn-1");
      expect(mocks.coachModels).not.toHaveBeenCalledWith("conn-2");
    });

    test("an ended sign-in is named with Retry, and nothing goes to the other connection", async () => {
      mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
      mocks.coachModels.mockImplementation((handle: string) => {
        if (handle !== "conn-1") return Promise.resolve(MODELS);
        // The read finds it out; from then on the native list says so.
        mocks.coachConnections.mockResolvedValue([{ ...CONN_1, status: "signInAgain" }, CONN_2]);
        return Promise.reject(new CoachCommandError("signInAgain"));
      });
      const store = createStore();
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      store.set(personalCoachNoticeAcceptedAtom, ["conn-1", "conn-2"]);
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await act(async () => typeDraft(el, "What should I train?"));
      expect(problem()?.textContent).toContain(translations["Coach.Error.SignInAgain"]);
      const reads = mocks.coachConnections.mock.calls.length;
      await click(sendButton(el));
      await act(async () => {});
      expect(mocks.coachConnections).toHaveBeenCalledTimes(reads + 1);
      expect(problem()?.textContent).toContain(translations["Coach.Error.SignInAgain"]);
      expect(el.querySelector("textarea")!.value).toBe("What should I train?");
      expect(mocks.personalTurn).not.toHaveBeenCalled();
      expect(mocks.coachModels).not.toHaveBeenCalledWith("conn-2");
    });

    test("a chosen connection that needs repair is named beside a ready one", async () => {
      mocks.coachConnections.mockResolvedValue([{ ...CONN_1, status: "needsRepair" }, CONN_2]);
      const store = createStore();
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      expect(problem()?.textContent).toContain(translations["Coach.Error.NeedsRepair"]);
      expect(problem()?.textContent).toContain(translations["Common.Retry"]);
      expect(mocks.coachModels).not.toHaveBeenCalled();
    });

    test.each([
      ["signInAgain", "Coach.Error.SignInAgain"],
      ["needsRepair", "Coach.Error.NeedsRepair"],
    ] as const)(
      "an only connection listed as %s is named, with the way to Settings",
      async (status, text) => {
        mocks.coachConnections.mockResolvedValue([{ ...CONN_1, status }]);
        const openSettings = vi.fn();
        const el = await mount(<PersonalCoachPanel openSettings={openSettings} />, createStore());
        expect(el.querySelector('[role="alert"]')?.textContent).toBe(translations[text]);
        expect(el.textContent).not.toContain(translations["PersonalCoach.NoConnection"]);
        const settings = [...el.querySelectorAll("button")].find(
          (candidate) => candidate.textContent === translations["Coach.OpenSettings"],
        );
        await click(settings ?? null);
        expect(openSettings).toHaveBeenCalledOnce();
      },
    );
  });

  test("a picture dropped on the conversation goes out alone, and one dropped while the Coach answers waits", async () => {
    mocks.coachChatTakeDroppedPictures
      .mockResolvedValueOnce({ photos: [{ dataUrl: "data:a" }], skipped: 0, failed: 0 })
      .mockResolvedValueOnce({ photos: [{ dataUrl: "data:b" }], skipped: 0, failed: 0 });
    // The first answer runs on until the test ends.
    mocks.personalTurn.mockReturnValue(new Promise<PersonalTurnUpdate>(() => {}));
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    const send = () => el.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    const dropOn = async (testId: string) => {
      const target = el.querySelector(`[data-testid="${testId}"]`);
      expect(target).not.toBeNull();
      const take = photoDropConsumer(
        { drop: testId, position: { window: "main", x: 0, y: 0 } },
        () => target,
      );
      expect(take).not.toBeNull();
      await act(async () => take!(testId, new AbortController().signal));
    };
    expect(send().disabled).toBe(true);

    // The empty start screen takes it; the drop itself sends nothing.
    await dropOn("personal-coach-empty");
    expect(el.querySelectorAll('[data-testid="ai-composer-picture"]')).toHaveLength(1);
    expect(send().disabled).toBe(false);
    expect(mocks.personalTurn).not.toHaveBeenCalled();

    // The notice comes first, as for a question with words.
    await click(send());
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    const accept = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (b) => (b.textContent ?? "").trim() === translations["PersonalCoach.Notice.Accept"],
    );
    await click(accept ?? null);
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
    expect(mocks.personalTurn.mock.calls[0][2]).toMatchObject({
      question: "",
      pictures: ["data:a"],
    });
    expect(el.querySelectorAll('[data-testid="ai-composer-picture"]')).toHaveLength(0);

    // While it answers, a picture alone waits like any question.
    await dropOn("personal-coach-running");
    expect(send().disabled).toBe(false);
    await click(send());
    expect(store.get(personalWaitingQuestionAtom)?.request).toMatchObject({
      question: "",
      pictures: ["data:b"],
    });
    expect(
      el.querySelector(
        '[data-testid="personal-coach-waiting-question"] [data-testid="chat-question-picture"]',
      ),
    ).not.toBeNull();
    expect(mocks.personalTurn).toHaveBeenCalledOnce();
  });

  test("sending a question asked by voice closes the microphone and marks its answer for reading", async () => {
    mocks.personalTurn.mockReturnValue(new Promise<PersonalTurnUpdate>(() => {}));
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    const record = async () => {
      await click(el.querySelector('[data-testid="coach-voice-input"]'));
      await vi.waitFor(() => expect(store.get(voiceInputAtom).kind).toBe("starting"));
      const status = store.get(voiceInputAtom);
      if (status.kind === "idle") throw new Error("no session");
      return status.sessionId;
    };

    const spoken = await record();
    const listener = mocks.voiceInputEvents.mock.calls.at(-1)?.[0] as (event: {
      payload: VoiceInput;
    }) => void;
    await act(async () =>
      listener({
        payload: {
          sessionId: spoken,
          kind: { type: "ended", outcome: { type: "text", text: "What after e4?" } },
        },
      }),
    );
    expect(el.querySelector("textarea")?.value).toBe("What after e4?");
    expect(mocks.personalTurn).not.toHaveBeenCalled();

    // A second recording still runs when the question is sent.
    const second = await record();
    await click(el.querySelector('button[aria-label="Send"]'));
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(mocks.voiceInputCancel).toHaveBeenCalledWith(second));
    const running = store.get(personalRunningTurnAtom);
    expect(running?.question).toBe("What after e4?");
    expect(store.get(voiceQuestionIdsAtom).has(running!.questionId)).toBe(true);

    // A spoken question that waits for the running answer keeps its mark until it goes out.
    const third = await record();
    await act(async () =>
      listener({
        payload: {
          sessionId: third,
          kind: { type: "ended", outcome: { type: "text", text: "And after d4?" } },
        },
      }),
    );
    await click(el.querySelector('button[aria-label="Send after this answer"]'));
    expect(store.get(personalWaitingQuestionAtom)?.request.question).toBe("And after d4?");
    expect(store.get(pendingVoiceQuestionsAtom)).toEqual(["And after d4?"]);
  });

  test("while an answer is read a bar above the composer holds the controls, the speed among them", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(personalConversationAtom, {
      id: "c",
      messages: [
        { id: "q1", role: "user", text: "Why?" },
        {
          id: "a1",
          role: "assistant",
          state: "completed",
          text: "",
          segments: [{ type: "text", text: "It wins. It is simple." }],
        },
      ],
    });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    const bar = () => el.querySelector('[data-testid="coach-reading-bar"]');
    const reading = {
      jobId: "job-1",
      messageId: "a1",
      status: "playing" as const,
      marker: null,
      chunk: 1,
      sources: [
        [{ segment: 0, text: { start: 0, end: 8 } }],
        [{ segment: 0, text: { start: 9, end: 22 } }],
      ],
      speed: 1,
      voice: null,
      byItself: false,
    };
    // The reading of an answer that is not shown here has no bar here.
    await act(async () => store.set(coachReadingAtom, { ...reading, messageId: "elsewhere" }));
    expect(bar()).toBeNull();
    await act(async () => store.set(coachReadingAtom, reading));
    expect(bar()).not.toBeNull();
    expect([...el.querySelectorAll("[data-spoken]")].map((mark) => mark.textContent)).toEqual([
      "It is simple.",
    ]);

    // jsdom has no scrollIntoView; the open list brings its chosen option into view.
    Element.prototype.scrollIntoView ??= () => {};
    mocks.speechPlaybackControl.mockClear();
    await act(async () => bar()!.querySelector<HTMLElement>("input")!.click());
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((option) => option.textContent)).toEqual(
      ["0.5", "0.75", "1", "1.25", "1.5", "1.75", "2", "2.5", "3"].map((speed) => `${speed}×`),
    );
    await act(async () => options.at(-1)!.click());
    expect(store.get(coachVoiceSpeedAtom)).toBe(300);
    expect(mocks.speechPlaybackControl.mock.calls).toEqual([["job-1", { setSpeed: 3 }]]);

    await click(bar()!.querySelector('[data-testid="coach-read-aloud-stop"]'));
    expect(bar()).toBeNull();
    expect(el.querySelector("[data-spoken]")).toBeNull();
  });

  test("a new question stops the reading of an answer", async () => {
    mocks.personalTurn.mockReturnValue(new Promise<PersonalTurnUpdate>(() => {}));
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    store.set(coachReadingAtom, playingReading());

    await act(async () => typeDraft(el, "And now?"));
    await click(el.querySelector('button[aria-label="Send"]'));

    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
    expect(mocks.speechPlaybackControl).toHaveBeenCalledWith("job-1", "stop");
    expect(store.get(coachReadingAtom)).toBeNull();
  });

  test("cancelling the notice sends nothing and keeps the question in the composer", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());

    await act(async () => typeDraft(el, "Keep me"));
    await click(el.querySelector('button[aria-label="Send"]'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    const cancel = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (b) => (b.textContent ?? "").trim() === translations["Common.Cancel"],
    );
    await click(cancel ?? null);

    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(store.get(personalCoachNoticeAcceptedAtom)).not.toContain("conn-1");
    expect(el.querySelector("textarea")?.value).toBe("Keep me");
    // A later acceptance from elsewhere does not send the cancelled question.
    await act(async () => store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]));
    await act(async () => {});
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(el.querySelector("textarea")?.value).toBe("Keep me");
  });

  test("a notice accepted while the model is missing sends nothing then or later", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    await act(async () => typeDraft(el, "Not now"));
    await click(el.querySelector('button[aria-label="Send"]'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());

    // The model goes while the notice is open; the notice is accepted all the same.
    await act(async () => {
      store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    });
    const acceptBtn = Array.from(document.querySelectorAll('[role="dialog"] button')).find(
      (b) => (b.textContent ?? "").trim() === translations["PersonalCoach.Notice.Accept"],
    );
    await click(acceptBtn ?? null);
    expect(store.get(personalCoachNoticeAcceptedAtom)).toContain("conn-1");

    // The model comes back: the question is not sent on its own.
    await act(async () => {
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    });
    await act(async () => {});
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(el.querySelector("textarea")?.value).toBe("Not now");
  });

  test("a question waiting for the notice is not sent for another connection chosen meanwhile", async () => {
    mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-2"]);
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    await act(async () => typeDraft(el, "For OpenAI only"));
    await click(el.querySelector('button[aria-label="Send"]'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());

    // The accepted conn-2 is chosen while the notice for conn-1 is open: nothing is sent.
    await act(async () => {
      store.set(coachSelectionAtom, { connection: "conn-2", model: "gpt-test", effort: null });
    });
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    await act(async () => {});
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    expect(el.querySelector("textarea")?.value).toBe("For OpenAI only");
  });

  test("shows running turn with lookingUp activity line, saved draft, and own error texts", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    store.set(personalRunningTurnAtom, {
      question: "Check my rook notes",
      text: "",
      activity: { source: "lookingUp", text: "rook" },
      stopping: false,
      orphaned: false,
      ...RUNNING_TURN_IDENTITY,
    });
    store.set(personalConversationAtom, {
      id: "conv-1",
      messages: [
        { id: "u1", role: "user", text: "Earlier" },
        { id: "a1", role: "assistant", text: "", state: "failed", error: "noFunctionCalling" },
      ],
    });
    store.set(personalDraftAtom, "Saved draft");

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-running"]')).not.toBeNull(),
    );
    expect(el.querySelector('[data-testid="personal-coach-running"]')?.textContent).toContain(
      "rook",
    );
    expect(el.querySelector('[data-testid="personal-coach-answer"]')?.textContent).toMatch(
      /notebook tools/i,
    );
    expect(el.querySelector("textarea")?.value).toBe("Saved draft");
  });

  test.each([
    [{ source: "findingGames" as const, text: null }, "Looking through your games…"],
    [{ source: "readingGame" as const, text: null }, "Reading one of your games…"],
    [
      { source: "readingGame" as const, text: "Me – <b>Müller</b>" },
      "Reading your game Me – <b>Müller</b>…",
    ],
    [{ source: "searchingMaterials" as const, text: null }, "Looking through your materials…"],
    [
      { source: "searchingMaterials" as const, text: "Endgame <i>Manual</i>" },
      "Looking through “Endgame <i>Manual</i>”…",
    ],
    // Step 8, R3.4: a query is named only from three characters on; a list has none.
    [{ source: "lookingUp" as const, text: null }, "Looking up your notebook…"],
    [{ source: "lookingUp" as const, text: "e4" }, "Looking up your notebook…"],
    [{ source: "lookingUp" as const, text: "Nf3" }, "Looking up Nf3…"],
    [{ source: "readingMaterial" as const, text: null }, "Reading a material…"],
    [
      { source: "readingMaterial" as const, text: "Endgame <i>Manual</i>" },
      "Reading “Endgame <i>Manual</i>”…",
    ],
    [{ source: "readingPictures" as const, text: null }, "Reading the pictures…"],
    [{ source: "readingPictures" as const, text: "3 / 20" }, "Reading the pictures (3 / 20)…"],
    // Step 18, F: the database look-ups.
    [{ source: "searchingDatabase" as const, text: null }, "Looking through your databases…"],
    [{ source: "readingRepertoire" as const, text: null }, "Looking through your repertoire…"],
    [{ source: "readingPractice" as const, text: null }, "Reading your practice results…"],
    [{ source: "readingOpeningBooks" as const, text: null }, "Looking in your opening books…"],
    [
      { source: "readingTrainingOptions" as const, text: null },
      "Looking at the ways you can train…",
    ],
    [{ source: "checkingAnswer" as const, text: null }, "Checking the lines of the answer…"],
    [{ source: "preparingOpponent" as const, text: null }, "Preparing for your opponent…"],
    [
      { source: "preparingOpponent" as const, text: "Doe, <b>Jane</b>" },
      "Preparing for Doe, <b>Jane</b>…",
    ],
    [
      { source: "searchingDatabase" as const, text: "Mega <b>2024</b>" },
      "Looking up in “Mega <b>2024</b>”…",
    ],
  ])(
    "the activity line of the games look-ups (step 4b) and the file tools (step 6): %o",
    async (activity, line) => {
      const store = createStore();
      await store.set(coachConnectionsAtom);
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
      store.set(personalRunningTurnAtom, {
        question: "How were my last three games?",
        text: "",
        activity,
        stopping: false,
        orphaned: false,
        ...RUNNING_TURN_IDENTITY,
      });

      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

      await vi.waitFor(() =>
        expect(el.querySelector('[data-testid="personal-coach-running"]')).not.toBeNull(),
      );
      const running = el.querySelector('[data-testid="personal-coach-running"]')!;
      expect(running.textContent).toContain(line);
      // The players' names and a material's title are text, never markup.
      expect(running.querySelector("b")).toBeNull();
      expect(running.querySelector("i")).toBeNull();
    },
  );

  test("a connection accepted under step 4b's notice is asked once more", async () => {
    localStorage.setItem("personal-coach-notice-accepted-v4", JSON.stringify(["conn-1"]));
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

    // Step 8b: -v4 is the newest earlier key this profile has, so the panel says what changed.
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-notice-changed"]')).not.toBeNull(),
    );
    expect(el.querySelector('[data-testid="personal-coach-notice-changed"]')?.textContent).toBe(
      translations["PersonalCoach.Intro.Changed.Body"].replace("{{provider}}", "OpenAI"),
    );
    await act(async () => typeDraft(el, "Hello again"));
    await click(el.querySelector('button[aria-label="Send"]'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Import notes: the text of your notes, part by part",
    );
    expect(mocks.personalTurn).not.toHaveBeenCalled();
    localStorage.removeItem("personal-coach-notice-accepted-v4");
  });
});

describe("PersonalCoachPanel saved conversations", () => {
  test("a failed save shows one line until a save succeeds", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    expect(el.querySelector('[data-testid="personal-coach-save-failed"]')).toBeNull();
    await act(async () => store.set(savedConversationSaveErrorAtom, "storage"));
    expect(el.querySelector('[data-testid="personal-coach-save-failed"]')?.textContent).toBe(
      translations["PersonalCoach.SaveFailed"],
    );
    await act(async () => store.set(savedConversationSaveErrorAtom, null));
    expect(el.querySelector('[data-testid="personal-coach-save-failed"]')).toBeNull();
  });

  test("the list of earlier conversations sits beside New conversation", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() =>
      expect(
        el.querySelector(`button[aria-label="${translations["Coach.Conversations"]}"]`),
      ).not.toBeNull(),
    );
  });
});

describe("CoachIntroCard (C6)", () => {
  test("shown before acceptance, opens dock on accept, and Dismiss persists put-away mark", async () => {
    const store = createStore();
    store.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
    store.set(coachConnectionHandlesAtom, ["conn-1", "conn-2"]);
    mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });

    const el = await mount(<CoachIntroCard />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="coach-intro-card"]')).not.toBeNull(),
    );

    const turnOnBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      /show the notice/i.test(b.textContent ?? ""),
    );
    await click(turnOnBtn ?? null);

    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    const dialog = document.querySelector('[role="dialog"]')!;
    const acceptBtn = Array.from(dialog.querySelectorAll("button")).find((b) =>
      /^accept$/i.test((b.textContent ?? "").trim()),
    );
    await click(acceptBtn ?? null);

    await vi.waitFor(() => expect(el.querySelector('[data-testid="coach-intro-card"]')).toBeNull());
    expect(store.get(assistantDockModeAtom)).toBe("coach");
    expect(store.get(assistantPanelOpenAtom)).toBe(true);
  });

  test("Dismiss persists put-away mark", async () => {
    const store = createStore();
    store.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
    store.set(coachConnectionHandlesAtom, ["conn-1"]);
    await store.set(coachConnectionsAtom);

    const el = await mount(<CoachIntroCard />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="coach-intro-card"]')).not.toBeNull(),
    );

    const dismissBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      /dismiss/i.test(b.textContent ?? ""),
    );
    await click(dismissBtn ?? null);

    expect(store.get(personalCoachIntroDismissedAtom)).toBe(true);
    expect(el.querySelector('[data-testid="coach-intro-card"]')).toBeNull();
  });

  test("with two connections and none chosen, shows connection select and disables Turn on", async () => {
    const store = createStore();
    store.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
    store.set(coachConnectionHandlesAtom, ["conn-1", "conn-2"]);
    mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: null, model: null, effort: null });

    const el = await mount(<CoachIntroCard />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="coach-intro-card"]')).not.toBeNull(),
    );

    const connectionSelect = el.querySelector('input[aria-label="Connection"]');
    expect(connectionSelect).not.toBeNull();

    const turnOnBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      /show the notice/i.test(b.textContent ?? ""),
    );
    expect(turnOnBtn).toBeDefined();
    expect(turnOnBtn?.disabled).toBe(true);
  });
});

describe("CoachIntroCard while the chosen connection's sign-in has ended", () => {
  test("the only ready connection is offered for choosing, never taken by itself", async () => {
    const store = createStore();
    store.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
    store.set(coachConnectionHandlesAtom, ["conn-1", "conn-2"]);
    mocks.coachConnections.mockResolvedValue([{ ...CONN_1, status: "signInAgain" }, CONN_2]);
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    const el = await mount(<CoachIntroCard />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="coach-intro-card"]')).not.toBeNull(),
    );
    const select = el.querySelector<HTMLInputElement>('input[aria-label="Connection"]');
    expect(select?.value).toBe("");
  });
});

describe("CoachIntroCard after a notice change (step 8b)", () => {
  const V8_KEY = "personal-coach-notice-accepted-v8";
  const CHANGED_DISMISSED_KEY = "personal-coach-changed-card-dismissed";

  /** A store with the Coach available and the given handles; the earlier keys are read from it. */
  async function coachStore(handles: string[]) {
    // Loading the connections refreshes availability, which reads the handles again.
    mocks.coachConnectionHandles.mockResolvedValue(handles);
    const store = createStore();
    store.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
    store.set(coachConnectionHandlesAtom, handles);
    return store;
  }

  function card(el: HTMLElement) {
    return el.querySelector<HTMLElement>('[data-testid="coach-intro-card"]');
  }

  function button(el: ParentNode, name: RegExp): HTMLButtonElement | null {
    return (
      Array.from(el.querySelectorAll("button")).find((b) =>
        name.test((b.textContent ?? "").trim()),
      ) ?? null
    );
  }

  test("a connection that was on under the earlier text gets the changed form, also after the first-time card was put away", async () => {
    localStorage.setItem(V8_KEY, JSON.stringify(["conn-1"]));
    const store = await coachStore(["conn-1"]);
    store.set(personalCoachIntroDismissedAtom, true);

    const el = await mount(<CoachIntroCard />, store);
    await vi.waitFor(() => expect(card(el)).not.toBeNull());
    expect(card(el)!.dataset.form).toBe("changed");
    expect(card(el)!.textContent).toContain("What your personal Coach sends has changed");
    expect(card(el)!.textContent).toContain("You had accepted the Coach's notice for OpenAI.");
    expect(card(el)!.textContent).not.toContain("Your personal Coach knows");

    await click(button(el, /^see what it sends now$/i));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    await click(button(document.querySelector('[role="dialog"]')!, /^accept$/i));
    await vi.waitFor(() => expect(card(el)).toBeNull());
    expect(store.get(personalCoachNoticeAcceptedAtom)).toEqual(["conn-1"]);
    expect(store.get(assistantDockModeAtom)).toBe("coach");
    expect(store.get(assistantPanelOpenAtom)).toBe(true);
    expect(localStorage.getItem(V8_KEY)).toBe(JSON.stringify(["conn-1"]));
  });

  test("dismissing the changed form hides the card for the current text, never showing the first-time form, and survives a restart", async () => {
    localStorage.setItem(V8_KEY, JSON.stringify(["conn-1"]));
    const store = await coachStore(["conn-1"]);
    const el = await mount(<CoachIntroCard />, store);
    await vi.waitFor(() => expect(card(el)?.dataset.form).toBe("changed"));

    await click(button(el, /^dismiss$/i));
    expect(card(el)).toBeNull();
    expect(store.get(personalCoachChangedCardDismissedAtom)).toBe(PERSONAL_COACH_NOTICE_VERSION);
    expect(store.get(personalCoachIntroDismissedAtom)).toBe(false);
    expect(localStorage.getItem(CHANGED_DISMISSED_KEY)).toBe(String(PERSONAL_COACH_NOTICE_VERSION));

    // A store that starts with the stored dismissal hides the card without reading the
    // connections (keyring). The stored value surviving a restart is proven in
    // personalCoachIntro.test.ts: these atoms read storage when their module loads.
    mocks.coachConnections.mockClear();
    const restarted = await coachStore(["conn-1"]);
    restarted.set(personalCoachChangedCardDismissedAtom, PERSONAL_COACH_NOTICE_VERSION);
    await rerender(<CoachIntroCard />, restarted);
    expect(card(el)).toBeNull();
    expect(mocks.coachConnections).not.toHaveBeenCalled();
  });

  test("a dismissal stored for an earlier text does not hide the changed form", async () => {
    for (const stored of [PERSONAL_COACH_NOTICE_VERSION - 1, 1]) {
      localStorage.clear();
      localStorage.setItem(V8_KEY, JSON.stringify(["conn-1"]));
      const store = await coachStore(["conn-1"]);
      store.set(personalCoachChangedCardDismissedAtom, stored);
      const el = await mount(<CoachIntroCard />, store);
      await vi.waitFor(() => expect(card(el)?.dataset.form).toBe("changed"));
      await act(async () => root?.unmount());
      root = null;
    }
  });

  test("a chosen connection that was not on before follows the first-time rules while another one changed", async () => {
    localStorage.setItem(V8_KEY, JSON.stringify(["conn-2"]));
    mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
    const store = await coachStore(["conn-1", "conn-2"]);
    store.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    const el = await mount(<CoachIntroCard />, store);
    await vi.waitFor(() => expect(card(el)?.dataset.form).toBe("first"));

    store.set(personalCoachIntroDismissedAtom, true);
    await vi.waitFor(() => expect(card(el)).toBeNull());

    // Choosing the changed connection brings its own form.
    store.set(coachSelectionAtom, { connection: "conn-2", model: null, effort: null });
    await vi.waitFor(() => expect(card(el)?.dataset.form).toBe("changed"));
    expect(card(el)!.textContent).toContain("You had accepted the Coach's notice for ChatGPT.");
  });

  test("with two connections and none chosen, the card speaks for the changed one and accepting chooses it", async () => {
    localStorage.setItem(V8_KEY, JSON.stringify(["conn-2"]));
    mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
    const store = await coachStore(["conn-1", "conn-2"]);
    store.set(personalCoachIntroDismissedAtom, true);
    store.set(coachSelectionAtom, { connection: null, model: null, effort: null });
    const el = await mount(<CoachIntroCard />, store);
    await vi.waitFor(() => expect(card(el)?.dataset.form).toBe("changed"));
    expect(card(el)!.textContent).toContain("You had accepted the Coach's notice for ChatGPT.");

    await click(button(el, /^see what it sends now$/i));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    await click(button(document.querySelector('[role="dialog"]')!, /^accept$/i));
    await vi.waitFor(() => expect(card(el)).toBeNull());
    expect(store.get(personalCoachNoticeAcceptedAtom)).toEqual(["conn-2"]);
    expect(store.get(coachSelectionAtom).connection).toBe("conn-2");
  });

  test("no connection read while no form can show", async () => {
    // Nothing on before, the first-time card put away, two connections, none chosen.
    const plain = await coachStore(["conn-1", "conn-2"]);
    plain.set(personalCoachIntroDismissedAtom, true);
    const el = await mount(<CoachIntroCard />, plain);
    expect(card(el)).toBeNull();

    // Changed, but the changed form was put away for the current text.
    localStorage.setItem(V8_KEY, JSON.stringify(["conn-1"]));
    const dismissed = await coachStore(["conn-1"]);
    dismissed.set(personalCoachIntroDismissedAtom, true);
    dismissed.set(personalCoachChangedCardDismissedAtom, PERSONAL_COACH_NOTICE_VERSION);
    await rerender(<CoachIntroCard />, dismissed);
    expect(card(el)).toBeNull();

    // Two connections, none chosen, one changed, both forms put away.
    localStorage.setItem(V8_KEY, JSON.stringify(["conn-2"]));
    const both = await coachStore(["conn-1", "conn-2"]);
    both.set(coachSelectionAtom, { connection: null, model: null, effort: null });
    both.set(personalCoachIntroDismissedAtom, true);
    both.set(personalCoachChangedCardDismissedAtom, PERSONAL_COACH_NOTICE_VERSION);
    await rerender(<CoachIntroCard />, both);
    expect(card(el)).toBeNull();

    // Two connections, none chosen, both changed and the changed form put away: the first-time
    // card (never put away) does not stand in for them.
    // The earlier cases' first-time dismissal must not carry over: storage is re-read on mount.
    localStorage.removeItem("personal-coach-intro-dismissed");
    localStorage.setItem(V8_KEY, JSON.stringify(["conn-1", "conn-2"]));
    const allChanged = await coachStore(["conn-1", "conn-2"]);
    allChanged.set(coachSelectionAtom, { connection: null, model: null, effort: null });
    allChanged.set(personalCoachIntroDismissedAtom, false);
    allChanged.set(personalCoachChangedCardDismissedAtom, PERSONAL_COACH_NOTICE_VERSION);
    await rerender(<CoachIntroCard />, allChanged);
    expect(card(el)).toBeNull();
    expect(allChanged.get(personalCoachIntroDismissedAtom)).toBe(false);

    expect(mocks.coachConnections).not.toHaveBeenCalled();
    expect(mocks.coachModels).not.toHaveBeenCalled();
  });

  test("with none chosen, dismissing the changed form leaves the first-time form only for a connection that was never on", async () => {
    mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
    // conn-2 was on before; conn-1 never was.
    localStorage.setItem(V8_KEY, JSON.stringify(["conn-2"]));
    const store = await coachStore(["conn-1", "conn-2"]);
    store.set(coachSelectionAtom, { connection: null, model: null, effort: null });
    const el = await mount(<CoachIntroCard />, store);
    await vi.waitFor(() => expect(card(el)?.dataset.form).toBe("changed"));
    await click(button(el, /^dismiss$/i));
    await vi.waitFor(() => expect(card(el)?.dataset.form).toBe("first"));

    // When every connection was on before, dismissing the changed form hides the card.
    localStorage.removeItem(CHANGED_DISMISSED_KEY);
    localStorage.setItem(V8_KEY, JSON.stringify(["conn-1", "conn-2"]));
    const allChanged = await coachStore(["conn-1", "conn-2"]);
    allChanged.set(coachSelectionAtom, { connection: null, model: null, effort: null });
    await rerender(<CoachIntroCard />, allChanged);
    await vi.waitFor(() => expect(card(el)?.dataset.form).toBe("changed"));
    await click(button(el, /^dismiss$/i));
    await vi.waitFor(() => expect(card(el)).toBeNull());
  });
});

describe("AssistantPanelHost mode switch (C6)", () => {
  test("renders mode switch only when showModeSwitch is true and loads Coach body in coach mode", async () => {
    const store = createStore();
    const onModeChange = vi.fn();
    const StubCoach = () => <div data-testid="stub-coach-body">Coach body</div>;
    const StubAssistant = () => <div data-testid="stub-assistant-body">Assistant body</div>;

    const el = await mount(
      <AssistantPanelHost
        opened
        mode="assistant"
        showModeSwitch={false}
        onModeChange={onModeChange}
        onClose={vi.fn()}
        createNewTab={vi.fn()}
        openAccounts={vi.fn()}
        openEngines={vi.fn()}
        openSettings={vi.fn()}
        loadPanel={async () => ({ default: StubAssistant })}
        loadPersonalCoachPanel={async () => ({ default: StubCoach })}
      />,
      store,
    );

    expect(el.querySelector('[data-testid="dock-mode-switch"]')).toBeNull();
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="stub-assistant-body"]')).not.toBeNull(),
    );

    await rerender(
      <AssistantPanelHost
        opened
        mode="coach"
        showModeSwitch
        onModeChange={onModeChange}
        onClose={vi.fn()}
        createNewTab={vi.fn()}
        openAccounts={vi.fn()}
        openEngines={vi.fn()}
        openSettings={vi.fn()}
        loadPanel={async () => ({ default: StubAssistant })}
        loadPersonalCoachPanel={async () => ({ default: StubCoach })}
      />,
      store,
    );

    expect(el.querySelector('[data-testid="dock-mode-switch"]')).not.toBeNull();
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="stub-coach-body"]')).not.toBeNull(),
    );

    const assistantTab = Array.from(el.querySelectorAll('[role="tab"]')).find((b) =>
      /assistant/i.test(b.textContent ?? ""),
    );
    await click(assistantTab ?? null);
    expect(onModeChange).toHaveBeenCalledWith("assistant");
  });
});

describe("Gating, switching, error states, and shell wiring (C1, C6, C10)", () => {
  test("PersonalCoachPanel keeps its composer across connections; only an unaccepted one asks the notice on send", async () => {
    const store = createStore();
    mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
    await store.set(coachConnectionsAtom);
    // Two connections, none chosen -> the shared hint says to choose one.
    store.set(coachSelectionAtom, { connection: null, model: null, effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() => expect(el.textContent).toMatch(/choose a connection/i));
    expect(el.querySelector('[data-testid="personal-coach-gate"]')).toBeNull();

    // Switch to unaccepted conn-2 -> the composer stays; Send asks the notice and sends nothing.
    await act(async () => {
      store.set(coachSelectionAtom, { connection: "conn-2", model: "gpt-test", effort: null });
    });
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    await act(async () => typeDraft(el, "Hi"));
    await click(el.querySelector('button[aria-label="Send"]'));
    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("ChatGPT");
    expect(mocks.personalTurn).not.toHaveBeenCalled();
  });

  test("PersonalCoachPanel shows invalidInput personal error text and supports New conversation during a running turn", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    store.set(personalConversationAtom, {
      id: "conv-err",
      messages: [
        { id: "u1", role: "user", text: "Too long" },
        { id: "a1", role: "assistant", text: "", state: "failed", error: "invalidInput" },
      ],
    });
    store.set(personalRunningTurnAtom, {
      question: "Active Q",
      text: "Streaming",
      activity: null,
      stopping: false,
      orphaned: false,
      ...RUNNING_TURN_IDENTITY,
    });

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-answer"]')).not.toBeNull(),
    );
    expect(el.querySelector('[data-testid="personal-coach-answer"]')?.textContent).toMatch(
      /shorten the question/i,
    );

    const newConvBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      /new conversation/i.test(b.getAttribute("aria-label") ?? b.textContent ?? ""),
    );
    await click(newConvBtn ?? null);
    expect(store.get(personalConversationAtom).messages).toEqual([]);
  });

  test("CoachIntroCard makes zero keyring or model reads when Coach is off, dismissed, or already accepted, and resets model/effort on connection switch", async () => {
    // 1. Coach unavailable -> null, zero coachConnections/coachModels calls.
    mocks.coachAvailable.mockResolvedValueOnce(false);
    const offStore = createStore();
    offStore.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(offStore.get(coachEnabledAtom)).toBe(false));
    const elOff = await mount(<CoachIntroCard />, offStore);
    expect(elOff.querySelector('[data-testid="coach-intro-card"]')).toBeNull();
    expect(mocks.coachConnections).not.toHaveBeenCalled();
    expect(mocks.coachModels).not.toHaveBeenCalled();

    // 2. Dismissed -> null, zero coachConnections/coachModels calls.
    const dismissedStore = createStore();
    dismissedStore.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(dismissedStore.get(coachEnabledAtom)).toBe(true));
    dismissedStore.set(personalCoachIntroDismissedAtom, true);
    await rerender(<CoachIntroCard />, dismissedStore);
    expect(elOff.querySelector('[data-testid="coach-intro-card"]')).toBeNull();
    expect(mocks.coachConnections).not.toHaveBeenCalled();
    expect(mocks.coachModels).not.toHaveBeenCalled();

    // 3. Already accepted for the sole handle -> null, zero coachConnections/coachModels calls.
    const acceptedStore = createStore();
    acceptedStore.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(acceptedStore.get(coachEnabledAtom)).toBe(true));
    acceptedStore.set(coachConnectionHandlesAtom, ["conn-1"]);
    acceptedStore.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    await rerender(<CoachIntroCard />, acceptedStore);
    expect(elOff.querySelector('[data-testid="coach-intro-card"]')).toBeNull();
    expect(mocks.coachConnections).not.toHaveBeenCalled();
    expect(mocks.coachModels).not.toHaveBeenCalled();

    // 4. Shown with no connections -> shows "Open settings", zero coachModels calls.
    localStorage.clear();
    mocks.coachConnections.mockResolvedValueOnce([]);
    const noConnStore = createStore();
    noConnStore.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(noConnStore.get(coachEnabledAtom)).toBe(true));
    noConnStore.set(coachConnectionHandlesAtom, []);
    await rerender(<CoachIntroCard />, noConnStore);
    await vi.waitFor(() =>
      expect(elOff.querySelector('[data-testid="coach-intro-card"]')).not.toBeNull(),
    );
    expect(elOff.textContent).toMatch(/open settings/i);
    expect(mocks.coachModels).not.toHaveBeenCalled();

    // 5. selectCoachConnection clears model and effort when switching connections.
    expect(selectCoachConnection("conn-2")).toEqual({
      connection: "conn-2",
      model: null,
      effort: null,
    });
  });

  test("startup before coach_connection_handles settles hides the intro card and header buttons with zero keyring reads", async () => {
    const store = createStore();
    store.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });

    // Before handles settle (null), availability atoms are false.
    expect(store.get(coachConnectionHandlesAtom)).toBeNull();
    expect(store.get(assistantAvailableAtom)).toBe(false);

    // CoachIntroCard renders nothing and performs zero keyring/model calls.
    const el = await mount(<CoachIntroCard />, store);
    expect(el.querySelector('[data-testid="coach-intro-card"]')).toBeNull();
    expect(mocks.coachConnections).not.toHaveBeenCalled();
    expect(mocks.coachModels).not.toHaveBeenCalled();
  });
});

function makeChange(overrides: Partial<CoachChangeRecord> = {}): CoachChangeRecord {
  return {
    entryDate: null,
    id: "chg-1",
    changedAt: 1732876800000,
    turnId: "turn-1",
    action: "written",
    entryId: "entry-1",
    entryKind: "coachNote",
    entryTitle: "Goal: 1900 rapid",
    undone: false,
    canUndo: true,
    ...overrides,
  };
}

describe("PersonalCoachPanel change lines, undo, retry, Open and noting activity (C5, C6, phase 4)", () => {
  test("renders noting activity, change lines with undo states (running, undone, refusals, cancelled), and Open for archived entry leaving dock open", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    store.set(assistantPanelOpenAtom, true);
    store.set(assistantDockModeAtom, "coach");

    const written = makeChange({
      id: "chg-written",
      action: "written",
      entryTitle: "Goal: 1900 rapid",
    });
    const changed = makeChange({
      id: "chg-changed",
      action: "changed",
      entryKind: "principle",
      entryTitle: "Calculate checks first",
    });
    const archived = makeChange({
      id: "chg-archived",
      action: "archived",
      entryKind: "note",
      entryTitle: "Old opening plan",
    });
    const cancelledUndo = makeChange({
      id: "chg-cancel",
      action: "written",
      entryTitle: "Cancellable note",
    });

    store.set(personalRunningTurnAtom, {
      question: "Remember my goal",
      text: "",
      activity: { source: "noting", text: "Goal: 1900 rapid" },
      stopping: false,
      orphaned: false,
      ...RUNNING_TURN_IDENTITY,
    });
    store.set(personalConversationAtom, {
      id: "conv-changes",
      messages: [
        { id: "u1", role: "user", text: "Update my notes" },
        {
          id: "a1",
          role: "assistant",
          text: "I updated your notes.",
          state: "completed",
          turnId: "turn-1",
          changes: { status: "loaded", changes: [written, changed, archived, cancelledUndo] },
        },
      ],
    });

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

    // Noting activity line shown while running.
    expect(el.querySelector('[data-testid="personal-coach-running"]')?.textContent).toContain(
      "Noting Goal: 1900 rapid",
    );

    // All change lines rendered with Noted / Changed / Archived and titles.
    expect(
      el.querySelector('[data-testid="coach-change-line-chg-written"]')?.textContent,
    ).toContain("Noted");
    expect(
      el.querySelector('[data-testid="coach-change-line-chg-changed"]')?.textContent,
    ).toContain("Changed");
    expect(
      el.querySelector('[data-testid="coach-change-line-chg-archived"]')?.textContent,
    ).toContain("Archived");

    // Undo button disabled while running, then re-reads turn changes from the log, updates
    // personalConversationAtom through the panel handler, and bumps coachNotebookRevisionAtom.
    let resolveUndo!: () => void;
    mocks.notebookUndoCoachChange.mockReturnValueOnce(
      new Promise<void>((res) => {
        resolveUndo = res;
      }),
    );
    const reloadedAfterUndo = [
      { ...written, undone: true, canUndo: false },
      changed,
      archived,
      cancelledUndo,
    ];
    mocks.notebookListCoachChanges.mockResolvedValueOnce(reloadedAfterUndo);
    const revBeforeUndo = store.get(coachNotebookRevisionAtom);

    const undoWritten = el.querySelector<HTMLButtonElement>(
      '[data-testid="coach-change-undo-chg-written"]',
    );
    await click(undoWritten);
    expect(undoWritten?.disabled).toBe(true);
    await act(async () => {
      resolveUndo();
    });
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="coach-change-status-chg-written"]')?.textContent).toBe(
        "Undone",
      ),
    );
    await vi.waitFor(() => {
      expect(store.get(personalConversationAtom).messages[1]).toMatchObject({
        role: "assistant",
        changes: {
          status: "loaded",
          changes: expect.arrayContaining([
            expect.objectContaining({
              id: "chg-written",
              undone: true,
              canUndo: false,
            }),
          ]),
        },
      });
    });
    expect(mocks.notebookListCoachChanges).toHaveBeenCalledWith("turn-1");
    expect(store.get(coachNotebookRevisionAtom)).toBeGreaterThan(revBeforeUndo);

    // Refusal: invalidInput -> "Changed in the meantime".
    mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("invalidInput"));
    await click(el.querySelector('[data-testid="coach-change-undo-chg-changed"]'));
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="coach-change-status-chg-changed"]')?.textContent).toBe(
        "Changed in the meantime",
      ),
    );

    // Refusal: notFound -> "Nothing left to undo".
    mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("notFound"));
    await click(el.querySelector('[data-testid="coach-change-undo-chg-archived"]'));
    await vi.waitFor(() =>
      expect(
        el.querySelector('[data-testid="coach-change-status-chg-archived"]')?.textContent,
      ).toBe("Nothing left to undo"),
    );

    // Cancelled undo shows no error and keeps Undo enabled.
    mocks.notebookUndoCoachChange.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await click(el.querySelector('[data-testid="coach-change-undo-chg-cancel"]'));
    await vi.waitFor(() => {
      const btn = el.querySelector<HTMLButtonElement>(
        '[data-testid="coach-change-undo-chg-cancel"]',
      );
      expect(btn).not.toBeNull();
      expect(btn?.disabled).toBe(false);
    });
    expect(el.querySelector('[data-testid="coach-change-status-chg-cancel"]')).toBeNull();

    // Open on an archived entry navigates to Notebook + entryKind, enables showArchived, bumps
    // coachNotebookRevisionAtom so an already-mounted tab reloads, and leaves dock open.
    const revBeforeOpen = store.get(coachNotebookRevisionAtom);
    await click(el.querySelector('[data-testid="coach-change-open-chg-archived"]'));
    expect(store.get(coachSectionAtom)).toBe("notebook");
    expect(store.get(coachNotebookKindAtom)).toBe("note");
    expect(store.get(coachNotebookShowArchivedAtom)).toBe(true);
    expect(store.get(coachNotebookRevisionAtom)).toBe(revBeforeOpen + 1);
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/coach",
      search: { section: "notebook", kind: "note", view: undefined },
    });
    expect(store.get(assistantPanelOpenAtom)).toBe(true);
    expect(store.get(assistantDockModeAtom)).toBe("coach");
  });

  test.each([
    { entryId: "mentalGame", label: "Mental game and nerves", view: "about" },
    { entryId: "background", label: "Your chess background", view: "background" },
  ])(
    "a change of $entryId names its field and Open goes to its Profile tab",
    async ({ entryId, label, view }) => {
      const store = createStore();
      await store.set(coachConnectionsAtom);
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
      const profileChange = makeChange({
        id: "chg-profile",
        action: "changed",
        entryKind: "profile",
        entryId,
        entryTitle: "raw-stored-title",
      });
      store.set(personalConversationAtom, {
        id: "conv-profile",
        messages: [
          { id: "u1", role: "user", text: "I get nervous when I am better" },
          {
            id: "a1",
            role: "assistant",
            text: "Noted in your profile.",
            state: "completed",
            turnId: "turn-profile",
            changes: { status: "loaded", changes: [profileChange] },
          },
        ],
      });
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      expect(
        el.querySelector('[data-testid="coach-change-line-chg-profile"]')?.textContent,
      ).toContain(label);
      expect(
        el.querySelector('[data-testid="coach-change-line-chg-profile"]')?.textContent,
      ).not.toContain("raw-stored-title");
      const revBefore = store.get(coachNotebookRevisionAtom);
      await click(el.querySelector('[data-testid="coach-change-open-chg-profile"]'));
      expect(store.get(coachSectionAtom)).toBe("profile");
      expect(store.get(coachProfileViewAtom)).toBe(view);
      expect(store.get(coachNotebookRevisionAtom)).toBe(revBefore + 1);
      expect(mocks.navigate).toHaveBeenCalledWith({
        to: "/coach",
        search: { section: "profile", kind: undefined, view: undefined },
      });
    },
  );

  test.each([
    {
      kind: "material" as const,
      action: "written" as const,
      section: "training",
      search: { section: "training", kind: undefined, view: "materials" },
      profileView: "about",
      view: "materials",
      showArchived: false,
    },
    {
      kind: "coachNote" as const,
      action: "archived" as const,
      section: "profile",
      search: { section: "profile", kind: undefined, view: undefined },
      profileView: "notes",
      view: "week",
      showArchived: true,
    },
    {
      kind: "procedure" as const,
      action: "archived" as const,
      section: "profile",
      search: { section: "profile", kind: undefined, view: undefined },
      profileView: "procedures",
      view: "week",
      showArchived: true,
    },
  ])(
    "Open on a $kind change goes to its own place (step 21)",
    async ({ kind, action, section, search, profileView, view, showArchived }) => {
      const store = createStore();
      await store.set(coachConnectionsAtom);
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
      store.set(coachNotebookShowArchivedAtom, false);
      const change = makeChange({
        id: "chg-routed",
        action,
        entryKind: kind,
        entryId: "e-routed",
        entryTitle: "Routed",
      });
      store.set(personalConversationAtom, {
        id: "conv-routed",
        messages: [
          { id: "u1", role: "user", text: "Save this" },
          {
            id: "a1",
            role: "assistant",
            text: "Saved.",
            state: "completed",
            turnId: "turn-routed",
            changes: { status: "loaded", changes: [change] },
          },
        ],
      });
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await click(el.querySelector('[data-testid="coach-change-open-chg-routed"]'));
      expect(store.get(coachSectionAtom)).toBe(section);
      expect(mocks.navigate).toHaveBeenCalledWith({ to: "/coach", search });
      expect(store.get(coachProfileViewAtom)).toBe(profileView);
      expect(store.get(coachTrainingViewAtom)).toBe(view);
      expect(store.get(coachNotebookShowArchivedAtom)).toBe(showArchived);
    },
  );

  test("Open on a game-note change opens that note in the Game notes tab; two undoable changes offer Undo all (area 1)", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    const key = "a".repeat(64);
    const first = makeChange({
      id: "chg-note",
      action: "written",
      entryKind: "gameNote",
      entryId: key,
      entryTitle: "Beck – Boos, 2026.10.29",
    });
    const second = makeChange({ id: "chg-note-2", entryKind: "gameNote", entryId: "b".repeat(64) });
    store.set(personalConversationAtom, {
      id: "conv-note",
      messages: [
        { id: "u1", role: "user", text: "Write the notes" },
        {
          id: "a1",
          role: "assistant",
          text: "Written.",
          state: "completed",
          turnId: "turn-note",
          changes: { status: "loaded", changes: [first, second] },
        },
      ],
    });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    expect(el.querySelector('[data-testid="coach-changes-undo-all-button"]')).not.toBeNull();
    await click(el.querySelector('[data-testid="coach-change-open-chg-note"]'));
    expect(store.get(coachSectionAtom)).toBe("notebook");
    expect(store.get(coachNotebookKindAtom)).toBe("gameNote");
    expect(store.get(coachGameNoteOpenRequestAtom)).toBe(key);
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/coach",
      search: { section: "notebook", kind: "gameNote", view: undefined },
    });
  });

  test("Open on a change of the kinds of mistake shows the Game notes tab and opens no note", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    const change = makeChange({
      id: "chg-kind",
      action: "written",
      entryKind: "mistakeKind",
      entryId: "kind-1",
      entryTitle: "Endgame",
    });
    store.set(personalConversationAtom, {
      id: "conv-kind",
      messages: [
        { id: "u1", role: "user", text: "Add a kind" },
        {
          id: "a1",
          role: "assistant",
          text: "Added.",
          state: "completed",
          turnId: "turn-kind",
          changes: { status: "loaded", changes: [change] },
        },
      ],
    });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    const requested = store.get(coachGameNoteOpenRequestAtom);
    await click(el.querySelector('[data-testid="coach-change-open-chg-kind"]'));
    expect(store.get(coachNotebookKindAtom)).toBe("gameNote");
    expect(store.get(coachGameNoteOpenRequestAtom)).toBe(requested);
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/coach",
      search: { section: "notebook", kind: "gameNote", view: undefined },
    });
  });

  test("undoing a later change of the same entry in one turn re-reads the log and restores Undo on the earlier write", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

    const writeChange = makeChange({
      id: "chg-1-write",
      turnId: "turn-same-entry",
      action: "written",
      entryId: "entry-shared",
      entryTitle: "Goal: 1900 rapid",
      undone: false,
      canUndo: false,
    });
    const editChange = makeChange({
      id: "chg-2-edit",
      turnId: "turn-same-entry",
      action: "changed",
      entryId: "entry-shared",
      entryTitle: "Goal: 2000 rapid",
      undone: false,
      canUndo: true,
    });

    store.set(personalConversationAtom, {
      id: "conv-same-entry",
      messages: [
        { id: "u1", role: "user", text: "Note and refine my goal" },
        {
          id: "a1",
          role: "assistant",
          text: "Done.",
          state: "completed",
          turnId: "turn-same-entry",
          changes: { status: "loaded", changes: [editChange, writeChange] },
        },
      ],
    });

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

    // Before undo: only the later change has an Undo button.
    expect(el.querySelector('[data-testid="coach-change-undo-chg-2-edit"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="coach-change-undo-chg-1-write"]')).toBeNull();

    // After undoing the later change, list_coach_changes reports the earlier write as undoable again.
    mocks.notebookListCoachChanges.mockResolvedValueOnce([
      { ...editChange, undone: true, canUndo: false },
      { ...writeChange, undone: false, canUndo: true },
    ]);
    await click(el.querySelector('[data-testid="coach-change-undo-chg-2-edit"]'));

    await vi.waitFor(() => {
      expect(el.querySelector('[data-testid="coach-change-status-chg-2-edit"]')?.textContent).toBe(
        "Undone",
      );
      expect(el.querySelector('[data-testid="coach-change-undo-chg-1-write"]')).not.toBeNull();
    });
    expect(mocks.notebookListCoachChanges).toHaveBeenCalledWith("turn-same-entry");
  });

  test.each(["coach-change-undo-chg-2a", "coach-changes-undo-all-button"])(
    "an undo under one answer (%s) reads the changes of the other answers again",
    async (button) => {
      const older = makeChange({ id: "chg-1", turnId: "turn-1", canUndo: false });
      const newer = ["chg-2a", "chg-2b"].map((id) => makeChange({ id, turnId: "turn-2" }));
      const answer = (id: string, turnId: string, changes: CoachChangeRecord[]) => ({
        id,
        role: "assistant" as const,
        text: "Done.",
        state: "completed" as const,
        turnId,
        changes: { status: "loaded" as const, changes },
      });
      const store = createStore();
      await store.set(coachConnectionsAtom);
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
      store.set(personalConversationAtom, {
        id: "conv-two-answers",
        messages: [answer("a1", "turn-1", [older]), answer("a2", "turn-2", newer)],
      });
      mocks.notebookUndoCoachTurn.mockResolvedValue({ undone: 2, skipped: 0, failed: 0 });
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      expect(el.querySelector('[data-testid="coach-change-undo-chg-1"]')).toBeNull();

      mocks.notebookListCoachChanges.mockImplementation(async (turnId: string) =>
        turnId === "turn-1"
          ? [{ ...older, canUndo: true }]
          : newer.map((change) => ({ ...change, undone: true, canUndo: false })),
      );
      await click(el.querySelector(`[data-testid="${button}"]`));
      await vi.waitFor(() =>
        expect(el.querySelector('[data-testid="coach-change-undo-chg-1"]')).not.toBeNull(),
      );
    },
  );

  test("shows retry line when changes failed to load, shows changes on cancelled/failed turns, and supports New conversation during a turn", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

    const cancelledChange = makeChange({
      id: "chg-on-cancel",
      entryTitle: "Saved before cancel",
    });
    const failedChange = makeChange({
      id: "chg-on-fail",
      entryTitle: "Saved before fail",
    });

    store.set(personalConversationAtom, {
      id: "conv-retry",
      messages: [
        { id: "u1", role: "user", text: "Q1" },
        {
          id: "a1",
          role: "assistant",
          text: "Answer 1",
          state: "completed",
          turnId: "turn-retry",
          changes: { status: "failed" },
        },
        { id: "u2", role: "user", text: "Q2" },
        {
          id: "a2",
          role: "assistant",
          text: "Partial",
          state: "cancelled",
          turnId: "turn-c",
          changes: { status: "loaded", changes: [cancelledChange] },
        },
        { id: "u3", role: "user", text: "Q3" },
        {
          id: "a3",
          role: "assistant",
          text: "Before error",
          state: "failed",
          error: "network",
          turnId: "turn-f",
          changes: { status: "loaded", changes: [failedChange] },
        },
      ],
    });

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

    // Failed changes load line + Retry reloads changes.
    expect(el.querySelector('[data-testid="personal-coach-changes-error"]')).not.toBeNull();
    const reloaded = makeChange({ id: "chg-reloaded", entryTitle: "Reloaded note" });
    mocks.notebookListCoachChanges.mockResolvedValueOnce([reloaded]);
    await click(el.querySelector('[data-testid="personal-coach-changes-retry"]'));
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="coach-change-line-chg-reloaded"]')).not.toBeNull(),
    );

    // Cancelled and failed turns show their changes.
    expect(el.querySelector('[data-testid="coach-change-line-chg-on-cancel"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="coach-change-line-chg-on-fail"]')).not.toBeNull();

    // New conversation during a real live turn started through sendPersonalCoachMessage
    // cancels the reservation, orphans the running turn, and clears the conversation.
    let resolveLiveTurn!: (update: PersonalTurnUpdate) => void;
    mocks.personalTurn.mockReturnValueOnce(
      new Promise<PersonalTurnUpdate>((res) => {
        resolveLiveTurn = res;
      }),
    );
    const liveTurnPromise = sendPersonalCoachMessage(store, {
      question: "Still running",
      connection: "conn-1",
      model: "gpt-test",
      effort: null,
      language: "en-US",
      page: "coach",
    });
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-running"]')).not.toBeNull(),
    );

    const newConvBtn = el.querySelector<HTMLButtonElement>('button[aria-label="New conversation"]');
    await click(newConvBtn);

    expect(mocks.cancelNativeRead).toHaveBeenCalledWith("ticket-1");
    expect(store.get(personalRunningTurnAtom)).toMatchObject({ stopping: true, orphaned: true });
    expect(store.get(personalConversationAtom).messages).toEqual([]);

    await act(async () => {
      resolveLiveTurn({ type: "cancelled", text: "" });
      await liveTurnPromise;
    });
    expect(store.get(personalConversationAtom).messages).toEqual([]);
  });
});

describe("PersonalCoachPanel plan proposal card and setup offer (C6, C10)", () => {
  const sampleProposal: PersonalPlanProposal = {
    goal: "Reach 1950 rapid",
    note: "Keep Sundays light.",
    areas: [
      { name: "Tactics", weeklyTargetMinutes: 120, activities: [] },
      { name: "Endgames", weeklyTargetMinutes: 60, activities: [] },
      { name: "Openings", weeklyTargetMinutes: null, activities: [] },
    ],
    weeklyQuestions: ["What worked?"],
    monthlyQuestions: ["What improved?"],
  };

  const sampleExistingPlan: TrainingPlan = {
    goal: "Reach 1800",
    note: "",
    firstWeekday: 7,
    areas: [
      { id: "a-tactics", name: "Tactics", weeklyTargetMinutes: 90, activities: [], sortOrder: 0 },
      { id: "a-old", name: "Blitz review", weeklyTargetMinutes: 30, activities: [], sortOrder: 1 },
    ],
    weeklyQuestions: [],
    monthlyQuestions: [],
    createdAt: 1000,
    updatedAt: 2000,
  };

  // The panel with one answer that carries `proposal`, and its proposal card.
  async function mountProposalCard(proposal: PersonalPlanProposal) {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    store.set(personalConversationAtom, {
      id: "conv-prop",
      messages: [
        { id: "u1", role: "user", text: "Suggest a training plan" },
        {
          id: "a1",
          role: "assistant",
          text: "Here is a proposed plan.",
          state: "completed",
          planProposal: proposal,
        },
      ],
    });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    const card = el.querySelector('[data-testid="personal-coach-plan-proposal"]');
    expect(card).not.toBeNull();
    return { store, el, card: card! };
  }

  test("proposed tasks show under the answer, and Show in calendar opens Training at their first day", async () => {
    mocks.notebookListCalendar.mockResolvedValue({
      events: [],
      occurrences: [],
      tasks: [],
      trained: [],
      truncated: false,
    });
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    store.set(personalConversationAtom, {
      id: "conv-tasks",
      messages: [
        { id: "u1", role: "user", text: "Plan my week" },
        {
          id: "a1",
          role: "assistant",
          text: "Here are tasks.",
          state: "completed",
          tasksProposal: {
            reason: "Light week.",
            tasks: [
              {
                date: "2026-12-10",
                title: "Tactics",
                minutes: 20,
                areaId: null,
                areaName: null,
                materialId: null,
                materialTitle: null,
                activity: null,
              },
            ],
            added: { count: 1, firstDay: "2026-12-10" },
          },
        },
      ],
    });
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-tasks-proposal-show"]')).not.toBeNull(),
    );
    await click(el.querySelector('[data-testid="personal-coach-tasks-proposal-show"]'));
    expect(store.get(coachTrainingCalendarDayRequestAtom)).toBe("2026-12-10");
    expect(store.get(coachSectionAtom)).toBe("training");
    expect(store.get(coachTrainingViewAtom)).toBe("week");
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/coach",
      search: { section: "training", kind: undefined, view: "week" },
    });
  });

  // Step 15, D1: the card shows everything the proposal holds, each block only when it holds
  // something.
  const emptyProposal: PersonalPlanProposal = {
    goal: "",
    note: "",
    areas: [],
    weeklyQuestions: [],
    monthlyQuestions: [],
  };

  test("a proposal with only a note shows the note under its label, line breaks kept", async () => {
    const { card } = await mountProposalCard({
      ...emptyProposal,
      note: "Train in the morning.\nOne long game a week.",
    });
    const note = card.querySelector('[data-testid="personal-coach-proposal-note"]');
    expect(note).not.toBeNull();
    const [label, text] = Array.from(note!.children) as HTMLElement[];
    expect(label.textContent).toBe("Notes");
    expect(text.textContent).toBe("Train in the morning.\nOne long game a week.");
    expect(text.style.whiteSpace).toBe("pre-wrap");
    expect(
      card.querySelector('[data-testid="personal-coach-proposal-weekly-questions"]'),
    ).toBeNull();
    expect(
      card.querySelector('[data-testid="personal-coach-proposal-monthly-questions"]'),
    ).toBeNull();
  });

  test("a proposal with only review questions shows both lists with every question in order", async () => {
    const { card } = await mountProposalCard({
      ...emptyProposal,
      weeklyQuestions: ["Did I solve puzzles daily?", "Which game taught me most?"],
      monthlyQuestions: ["Did my rating rise?", "Which opening needs work?", "Am I rested?"],
    });
    const texts = (testId: string) =>
      Array.from(card.querySelector(`[data-testid="${testId}"]`)?.children ?? []).map(
        (element) => element.textContent,
      );
    expect(texts("personal-coach-proposal-weekly-questions")).toEqual([
      "Weekly review questions",
      "Did I solve puzzles daily?",
      "Which game taught me most?",
    ]);
    expect(texts("personal-coach-proposal-monthly-questions")).toEqual([
      "Monthly review questions",
      "Did my rating rise?",
      "Which opening needs work?",
      "Am I rested?",
    ]);
    expect(card.querySelector('[data-testid="personal-coach-proposal-note"]')).toBeNull();
  });

  test("a proposal with goal and areas only shows no note or question heading", async () => {
    const { card } = await mountProposalCard({
      ...emptyProposal,
      goal: "Reach 1950 rapid",
      note: "  \n ",
      areas: [{ name: "Tactics", weeklyTargetMinutes: 120, activities: [] }],
    });
    expect(card.textContent).toContain("Reach 1950 rapid");
    expect(card.textContent).toContain("Tactics");
    expect(card.textContent).not.toContain("Notes");
    expect(card.textContent).not.toContain("Weekly review questions");
    expect(card.textContent).not.toContain("Monthly review questions");
  });

  test("proposal card loads current plan, places request and navigates to Training, and shows retry on failure without placing anything", async () => {
    const { store, el, card } = await mountProposalCard(sampleProposal);

    expect(card.textContent).toContain("Tactics");
    expect(card.textContent).toContain("120 min / week");
    expect(card.textContent).toContain("Endgames");
    expect(card.textContent).toContain("60 min / week");
    expect(card.textContent).toContain("Openings");
    // Visual bar marks rendered for areas with weekly minutes.
    expect(card.querySelectorAll("[data-bar-fill]").length).toBe(2);

    // Failed load shows error + Retry, places nothing, and does not navigate.
    mocks.notebookGetTrainingPlan.mockRejectedValueOnce(new NotebookCommandError("storage"));
    await click(el.querySelector('[data-testid="personal-coach-proposal-review"]'));

    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-proposal-error"]')).not.toBeNull(),
    );
    expect(store.get(planProposalReviewRequestAtom)).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();

    // Retry succeeds -> places window request with proposal + loaded plan and navigates to Training.
    mocks.notebookGetTrainingPlan.mockResolvedValueOnce({
      plan: sampleExistingPlan,
      setupDismissed: false,
    } satisfies TrainingPlanState);
    await click(el.querySelector('[data-testid="personal-coach-proposal-retry"]'));

    await vi.waitFor(() => expect(store.get(planProposalReviewRequestAtom)).not.toBeNull());
    const placed = store.get(planProposalReviewRequestAtom);
    expect(placed?.proposal).toEqual(sampleProposal);
    expect(placed?.loadedPlan).toEqual(sampleExistingPlan);
    expect(store.get(coachSectionAtom)).toBe("training");
    expect(store.get(coachTrainingViewAtom)).toBe("plan");
    expect(mocks.navigate).toHaveBeenCalledWith({
      to: "/coach",
      search: { section: "training", kind: undefined, view: "plan" },
    });
  });

  test("setup offer is shown only when Coach has no non-archived notes and a question can be sent, and sends the fixed message", async () => {
    mocks.notebookListEntries.mockResolvedValue({ entries: [], total: 0 });
    mocks.personalTurn.mockResolvedValue({
      type: "completed",
      text: "Let's get started!",
      segments: [{ type: "text", text: "Let's get started!" }],
    });

    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-setup-start"]')).not.toBeNull(),
    );

    await click(el.querySelector('[data-testid="personal-coach-setup-start"]'));
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
    const sentInput = mocks.personalTurn.mock.calls[0][2] as { question: string };
    expect(sentInput.question).toBe(translations["PersonalCoach.Setup.FirstMessage"]);
  });

  describe("the start card in the dock (step 10)", () => {
    async function dockWithoutNotes() {
      mocks.notebookListEntries.mockResolvedValue({ entries: [], total: 0 });
      const store = createStore();
      await store.set(coachConnectionsAtom);
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
      return store;
    }
    const card = (el: HTMLElement) =>
      el.querySelector<HTMLElement>('[data-testid="personal-coach-setup-card"]');
    const smallButton = (el: HTMLElement) =>
      el.querySelector<HTMLElement>('[data-testid="personal-coach-setup-button"]');

    test("shows a labelled region with title, text, Start and Not now in place of the small button", async () => {
      const store = await dockWithoutNotes();
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await vi.waitFor(() => expect(card(el)).not.toBeNull());

      const region = card(el)!;
      expect(region.tagName).toBe("SECTION");
      const heading = document.getElementById(region.getAttribute("aria-labelledby")!);
      expect(heading?.textContent).toBe(translations["PersonalCoach.Setup.CardTitle"]);
      expect(region.textContent).toContain(translations["PersonalCoach.Setup.CardBody"]);
      expect(region.querySelector('[data-testid="personal-coach-setup-start"]')!.textContent).toBe(
        translations["PersonalCoach.Setup.Start"],
      );
      expect(
        region.querySelector('[data-testid="personal-coach-setup-not-now"]')!.textContent,
      ).toBe(translations["PersonalCoach.Setup.NotNow"]);
      // The line above the card stays, so the player also reads that they can simply ask.
      expect(el.querySelector('[data-testid="personal-coach-empty"]')!.textContent).toContain(
        translations["PersonalCoach.Empty"],
      );
      expect(smallButton(el)).toBeNull();
    });

    test("Start sends the fixed first message once, and the card goes while the turn runs", async () => {
      mocks.personalTurn.mockReturnValue(new Promise<PersonalTurnUpdate>(() => {}));
      const store = await dockWithoutNotes();
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await vi.waitFor(() => expect(card(el)).not.toBeNull());

      await click(el.querySelector('[data-testid="personal-coach-setup-start"]'));
      await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
      const sentInput = mocks.personalTurn.mock.calls[0][2] as { question: string };
      expect(sentInput.question).toBe(translations["PersonalCoach.Setup.FirstMessage"]);
      expect(card(el)).toBeNull();
      expect(mocks.personalTurn).toHaveBeenCalledOnce();
    });

    test("Not now stores the mark, takes the card away and leaves the small button in the default variant", async () => {
      const store = await dockWithoutNotes();
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await vi.waitFor(() => expect(card(el)).not.toBeNull());

      await click(el.querySelector('[data-testid="personal-coach-setup-not-now"]'));
      expect(localStorage.getItem("personal-coach-setup-card-dismissed")).toBe("true");
      expect(store.get(personalCoachSetupCardDismissedAtom)).toBe(true);
      expect(card(el)).toBeNull();
      expect(smallButton(el)).not.toBeNull();
      expect(smallButton(el)!.getAttribute("data-variant")).toBe("default");
      expect(el.querySelector('[data-testid="personal-coach-empty"]')!.textContent).toContain(
        translations["PersonalCoach.Empty"],
      );

      await click(smallButton(el));
      await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledOnce());
      const sentInput = mocks.personalTurn.mock.calls[0][2] as { question: string };
      expect(sentInput.question).toBe(translations["PersonalCoach.Setup.FirstMessage"]);
    });

    test("a stored Not now shows the default small button and no card", async () => {
      const store = await dockWithoutNotes();
      store.set(personalCoachSetupCardDismissedAtom, true);
      const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
      await vi.waitFor(() => expect(smallButton(el)).not.toBeNull());
      expect(card(el)).toBeNull();
      expect(smallButton(el)!.getAttribute("data-variant")).toBe("default");
    });

    test("no card while the first check runs, during a turn or with messages", async () => {
      // The first check after mounting is still running.
      mocks.notebookListEntries.mockReturnValueOnce(new Promise(() => {}));
      const pending = createStore();
      await pending.set(coachConnectionsAtom);
      pending.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
      pending.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
      const el0 = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, pending);
      await vi.waitFor(() => expect(mocks.notebookListEntries).toHaveBeenCalledOnce());
      expect(pending.get(personalSetupCheckAtom)).toEqual({ status: "checking" });
      expect(card(el0)).toBeNull();
      expect(smallButton(el0)).toBeNull();
      await act(async () => {
        root!.unmount();
      });
      container!.remove();

      // A running turn.
      const running = await dockWithoutNotes();
      running.set(personalRunningTurnAtom, {
        question: "Hello",
        text: "",
        activity: null,
        stopping: false,
        orphaned: false,
        ...RUNNING_TURN_IDENTITY,
      });
      const el4 = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, running);
      await vi.waitFor(() =>
        expect(running.get(personalSetupCheckAtom)).toEqual({ status: "needsSetup" }),
      );
      expect(card(el4)).toBeNull();
      await act(async () => {
        root!.unmount();
      });
      container!.remove();

      // A conversation with messages.
      const talking = await dockWithoutNotes();
      talking.set(personalConversationAtom, {
        id: "conv-talking",
        messages: [{ id: "u1", role: "user", text: "Hello" }],
      });
      const el5 = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, talking);
      await vi.waitFor(() =>
        expect(talking.get(personalSetupCheckAtom)).toEqual({ status: "needsSetup" }),
      );
      expect(card(el5)).toBeNull();
    });
  });

  test("setup offer (card and button) is hidden when Coach already has notes, when no model is chosen, or when the store is damaged/failed", async () => {
    // Case 1: Coach already has notes -> no card, no setup button, no error line.
    mocks.notebookListEntries.mockResolvedValueOnce({ entries: [], total: 2 });
    const store1 = createStore();
    await store1.set(coachConnectionsAtom);
    store1.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store1.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

    const el1 = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store1);
    await vi.waitFor(() => expect(mocks.notebookListEntries).toHaveBeenCalledOnce());
    expect(el1.querySelector('[data-testid="personal-coach-setup-button"]')).toBeNull();
    expect(el1.querySelector('[data-testid="personal-coach-setup-card"]')).toBeNull();
    expect(el1.querySelector('[data-testid="personal-coach-setup-error"]')).toBeNull();

    // Case 2: No notes, but no model chosen (cannot send a question) -> no card, no setup button.
    await act(async () => {
      root!.unmount();
    });
    container!.remove();
    mocks.notebookListEntries.mockResolvedValueOnce({ entries: [], total: 0 });
    mocks.coachModels.mockResolvedValueOnce({ models: [] });
    const store2 = createStore();
    await store2.set(coachConnectionsAtom);
    store2.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
    store2.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

    const el2 = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store2);
    await vi.waitFor(() => expect(mocks.notebookListEntries).toHaveBeenCalledTimes(2));
    expect(el2.querySelector('[data-testid="personal-coach-setup-button"]')).toBeNull();
    expect(el2.querySelector('[data-testid="personal-coach-setup-card"]')).toBeNull();

    // Case 3: Damaged store -> one-line error, no card, no setup button.
    await act(async () => {
      root!.unmount();
    });
    container!.remove();
    mocks.notebookListEntries.mockRejectedValueOnce(new NotebookCommandError("damaged"));
    mocks.coachModels.mockResolvedValueOnce({
      models: [{ id: "gpt-test", name: "GPT Test", effortLevels: [], defaultEffort: null }],
    });
    const store3 = createStore();
    await store3.set(coachConnectionsAtom);
    store3.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store3.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

    const el3 = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store3);
    await vi.waitFor(() =>
      expect(el3.querySelector('[data-testid="personal-coach-setup-error"]')).not.toBeNull(),
    );
    expect(el3.querySelector('[data-testid="personal-coach-setup-button"]')).toBeNull();
    expect(el3.querySelector('[data-testid="personal-coach-setup-card"]')).toBeNull();
    expect(el3.querySelector('[data-testid="personal-coach-setup-error"]')!.textContent).toBe(
      translations["Coach.Notebook.Error.Damaged"],
    );
  });

  test("proposal card ignores a late plan load after retry or unmount and shows nothing on cancelled load", async () => {
    const { store, el } = await mountProposalCard(sampleProposal);

    // 1. Cancelled load shows no error, places no request, and does not navigate.
    mocks.notebookGetTrainingPlan.mockRejectedValueOnce(new NotebookCommandError("cancelled"));
    await click(el.querySelector('[data-testid="personal-coach-proposal-review"]'));
    await vi.waitFor(() => expect(mocks.notebookGetTrainingPlan).toHaveBeenCalledTimes(1));
    expect(el.querySelector('[data-testid="personal-coach-proposal-error"]')).toBeNull();
    expect(store.get(planProposalReviewRequestAtom)).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();

    // 2. Unmount guard: start a deferred plan load and unmount before it resolves;
    // the late resolution places no request and does not navigate.
    let resolveUnmounted!: (state: TrainingPlanState) => void;
    mocks.notebookGetTrainingPlan.mockReturnValueOnce(
      new Promise<TrainingPlanState>((res) => {
        resolveUnmounted = res;
      }),
    );

    const reviewBtn = el.querySelector<HTMLButtonElement>(
      '[data-testid="personal-coach-proposal-review"]',
    );
    await click(reviewBtn);
    await vi.waitFor(() => expect(mocks.notebookGetTrainingPlan).toHaveBeenCalledTimes(2));

    await act(async () => {
      root!.unmount();
    });
    container!.remove();
    root = null;
    container = null;

    await act(async () => {
      resolveUnmounted({ plan: sampleExistingPlan, setupDismissed: false });
      await Promise.resolve();
    });
    expect(store.get(planProposalReviewRequestAtom)).toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();

    // 3. Token guard: re-mount and trigger two overlapping loads (rapid double-click
    // before loading commits); the second resolves first and the late first load is ignored.
    let resolveSlow!: (state: TrainingPlanState) => void;
    let resolveFast!: (state: TrainingPlanState) => void;
    mocks.notebookGetTrainingPlan.mockReset();
    mocks.notebookGetTrainingPlan
      .mockReturnValueOnce(
        new Promise<TrainingPlanState>((res) => {
          resolveSlow = res;
        }),
      )
      .mockReturnValueOnce(
        new Promise<TrainingPlanState>((res) => {
          resolveFast = res;
        }),
      );

    const el2 = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    const reviewBtn2 = el2.querySelector<HTMLButtonElement>(
      '[data-testid="personal-coach-proposal-review"]',
    )!;
    await act(async () => {
      reviewBtn2.click();
      reviewBtn2.click();
      await Promise.resolve();
    });
    expect(mocks.notebookGetTrainingPlan).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolveFast({ plan: sampleExistingPlan, setupDismissed: false });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(store.get(planProposalReviewRequestAtom)?.loadedPlan).toEqual(sampleExistingPlan);

    // Earlier slow call (#1) resolves late with a different (null) plan -> ignored by token guard!
    await act(async () => {
      resolveSlow({ plan: null, setupDismissed: false });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(store.get(planProposalReviewRequestAtom)?.loadedPlan).toEqual(sampleExistingPlan);
  });
});

describe("PersonalCoachPanel: a question that waits for the running answer (2026-12-10)", () => {
  async function press(el: HTMLElement, key: string, init: KeyboardEventInit = {}) {
    const field = el.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      field.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
      );
    });
  }

  test("Enter lets it wait, ↑ brings it back, Remove drops it, and it goes out after the answer", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

    let resolveTurn!: (update: PersonalTurnUpdate) => void;
    mocks.personalTurn.mockReturnValueOnce(
      new Promise<PersonalTurnUpdate>((res) => {
        resolveTurn = res;
      }),
    );
    const turn = sendPersonalCoachMessage(store, {
      question: "First",
      connection: "conn-1",
      model: "gpt-test",
      effort: null,
      language: "en-US",
      page: "coach",
    });
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-running"]')).not.toBeNull(),
    );
    expect(el.querySelector('button[aria-label="Send after this answer"]')).not.toBeNull();

    await act(async () => typeDraft(el, "Follow-up"));
    await press(el, "Enter");
    const waiting = el.querySelector('[data-testid="personal-coach-waiting"]');
    expect(waiting?.textContent).toContain("Follow-up");
    expect(waiting?.textContent).toContain("Sent when the answer ends");
    expect(el.querySelector("textarea")?.value).toBe("");

    await press(el, "ArrowUp");
    expect(el.querySelector('[data-testid="personal-coach-waiting"]')).toBeNull();
    expect(el.querySelector("textarea")?.value).toBe("Follow-up");

    await press(el, "Enter");
    await click(el.querySelector('[data-testid="personal-coach-waiting-remove"]'));
    expect(store.get(personalWaitingQuestionAtom)).toBeNull();

    await act(async () => typeDraft(el, "Second try"));
    await press(el, "Enter");
    await click(el.querySelector('[data-testid="personal-coach-waiting-edit"]'));
    expect(el.querySelector("textarea")?.value).toBe("Second try");
    await press(el, "Enter");

    mocks.personalTurn.mockResolvedValueOnce({ type: "completed", text: "Second", segments: [] });
    await act(async () => {
      resolveTurn({ type: "completed", text: "Answer", segments: [] });
      await turn;
    });
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
    expect(mocks.personalTurn.mock.calls[1][2].question).toBe("Second try");
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-waiting"]')).toBeNull(),
    );
  });

  const request = {
    connection: "conn-1",
    model: "gpt-test",
    effort: null,
    language: "en-US",
    page: "coach" as const,
  };

  async function mountRunning(firstPictures?: string[]) {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    let rejectTurn!: (cause: unknown) => void;
    mocks.personalTurn.mockReturnValueOnce(
      new Promise<PersonalTurnUpdate>((_, rej) => {
        rejectTurn = rej;
      }),
    );
    const turn = sendPersonalCoachMessage(store, {
      ...request,
      question: "First",
      ...(firstPictures ? { pictures: firstPictures } : {}),
    });
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-running"]')).not.toBeNull(),
    );
    return { store, el, rejectTurn, turn };
  }

  const composerPictures = (el: HTMLElement) =>
    Array.from(
      el.querySelectorAll<HTMLImageElement>('[data-testid="ai-composer-pictures"] img'),
    ).map((image) => image.getAttribute("src"));

  test("a refused join says why, keeps the draft, and the line goes when the waiting question does", async () => {
    const { store, el } = await mountRunning();
    act(() => {
      addWaitingQuestion(store, { ...request, question: "x".repeat(31_990) });
    });
    await act(async () => typeDraft(el, "This one does not fit any more"));
    await press(el, "Enter");
    expect(el.querySelector('[data-testid="personal-coach-waiting-refused"]')?.textContent).toBe(
      "This doesn't fit into the waiting question. Edit it with ↑ first.",
    );
    expect(el.querySelector("textarea")?.value).toBe("This one does not fit any more");

    await click(el.querySelector('[data-testid="personal-coach-waiting-remove"]'));
    expect(el.querySelector('[data-testid="personal-coach-waiting-refused"]')).toBeNull();
  });

  test("a failed answer gives back the waiting question with its own pictures, not the failed question's", async () => {
    const { store, el, rejectTurn, turn } = await mountRunning(["data:failed-1", "data:failed-2"]);
    act(() => {
      addWaitingQuestion(store, {
        ...request,
        question: "Waiting",
        pictures: ["data:waiting-1", "data:waiting-2"],
      });
    });
    await act(async () => {
      rejectTurn(new CoachCommandError("network"));
      await turn;
    });
    await vi.waitFor(() => expect(el.querySelector("textarea")?.value).toBe("Waiting"));
    expect(composerPictures(el)).toEqual(["data:waiting-1", "data:waiting-2"]);
  });

  test("a failed answer gives back a text-only waiting question without the failed question's pictures", async () => {
    const { store, el, rejectTurn, turn } = await mountRunning(["data:failed-1"]);
    act(() => {
      addWaitingQuestion(store, { ...request, question: "Waiting, no pictures" });
    });
    await act(async () => {
      rejectTurn(new CoachCommandError("network"));
      await turn;
    });
    await vi.waitFor(() =>
      expect(el.querySelector("textarea")?.value).toBe("Waiting, no pictures"),
    );
    expect(composerPictures(el)).toEqual([]);
  });

  test("after New conversation a question can wait for the old answer to stop and shows in the new one", async () => {
    const { el, rejectTurn, turn } = await mountRunning();
    const newConversation = Array.from(el.querySelectorAll("button")).find((b) =>
      /new conversation/i.test(b.getAttribute("aria-label") ?? b.textContent ?? ""),
    );
    await click(newConversation ?? null);
    await act(async () => typeDraft(el, "For the new conversation"));
    await press(el, "Enter");
    expect(el.querySelector('[data-testid="personal-coach-waiting"]')?.textContent).toContain(
      "For the new conversation",
    );

    mocks.personalTurn.mockResolvedValueOnce({ type: "completed", text: "New", segments: [] });
    await act(async () => {
      rejectTurn(new CoachCommandError("cancelled"));
      await turn;
    });
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
    expect(mocks.personalTurn.mock.calls[1][2].question).toBe("For the new conversation");
  });

  const waitingText = (el: HTMLElement) =>
    el.querySelector('[data-testid="personal-coach-waiting"]')?.textContent;

  async function expectStoppedAndSent(
    { store, rejectTurn, turn }: Awaited<ReturnType<typeof mountRunning>>,
    question: string,
  ) {
    expect(store.get(personalRunningTurnAtom)?.stopping).toBe(true);
    expect(mocks.personalTurn).toHaveBeenCalledOnce();
    mocks.personalTurn.mockResolvedValueOnce({ type: "completed", text: "Next", segments: [] });
    await act(async () => {
      rejectTurn(new CoachCommandError("cancelled"));
      await turn;
    });
    await vi.waitFor(() => expect(mocks.personalTurn).toHaveBeenCalledTimes(2));
    expect(mocks.personalTurn.mock.calls[1][2].question).toBe(question);
  }

  test("a second Enter in the empty field sends the waiting question now; a held one does not", async () => {
    const mounted = await mountRunning();
    const { store, el } = mounted;
    // Nothing waits: Enter in the empty field stops nothing.
    await press(el, "Enter");
    expect(store.get(personalRunningTurnAtom)?.stopping).toBe(false);

    await act(async () => typeDraft(el, "Correction"));
    await press(el, "Enter");
    expect(waitingText(el)).toContain("Enter to send now");
    await press(el, "Enter", { repeat: true });
    expect(store.get(personalRunningTurnAtom)?.stopping).toBe(false);

    await press(el, "Enter");
    await expectStoppedAndSent(mounted, "Correction");
  });

  test("Send now on the waiting question does the same and leaves the keyboard in the field", async () => {
    const mounted = await mountRunning();
    const { el } = mounted;
    await act(async () => typeDraft(el, "Correction"));
    await press(el, "Enter");
    await click(el.querySelector('[data-testid="personal-coach-waiting-send-now"]'));
    expect(document.activeElement).toBe(el.querySelector("textarea"));
    // Being stopped: nothing more to send now, and the line no longer offers it.
    expect(el.querySelector('[data-testid="personal-coach-waiting-send-now"]')).toBeNull();
    expect(waitingText(el)).not.toContain("Enter to send now");
    await expectStoppedAndSent(mounted, "Correction");
  });

  async function askThenChange(
    accepted: string[],
    change: (store: ReturnType<typeof createStore>) => unknown,
  ) {
    mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
    const mounted = await mountRunning();
    const { store, el } = mounted;
    await act(async () => store.set(personalCoachNoticeAcceptedAtom, accepted));
    await act(async () => typeDraft(el, "Correction"));
    await press(el, "Enter");
    expect(waitingText(el)).toContain("Correction");
    mocks.coachModels.mockResolvedValue({
      models: [
        {
          id: "gpt-6.3-astra",
          name: "GPT-6.3 Astra",
          effortLevels: ["low", "medium"],
          defaultEffort: "medium",
        },
      ],
    });
    await act(async () => void (await change(store)));
    await vi.waitFor(() => expect(mocks.coachModels).toHaveBeenLastCalledWith("conn-2"));
    await act(async () => {});
    return mounted;
  }

  // As the model menu chooses it: the model and its effort come from the connection's defaults.
  const chooseConn2 = (store: ReturnType<typeof createStore>) =>
    store.set(coachSelectionAtom, selectCoachConnection("conn-2"));
  // The stored choice stays, and the panel shows the only connection left.
  const removeConn1 = (store: ReturnType<typeof createStore>) => {
    mocks.coachConnections.mockResolvedValue([CONN_2]);
    return store.set(coachConnectionsAtom);
  };

  test.each([
    ["chosen", chooseConn2],
    ["the only one left", removeConn1],
  ])("a question that waits goes to the connection that is %s meanwhile", async (_, change) => {
    const mounted = await askThenChange(["conn-1", "conn-2"], change);
    await click(mounted.el.querySelector('[data-testid="personal-coach-waiting-send-now"]'));
    await expectStoppedAndSent(mounted, "Correction");
    expect(mocks.personalTurn.mock.calls[1][2]).toMatchObject({
      connection: "conn-2",
      model: "gpt-6.3-astra",
      effort: "medium",
    });
  });

  test("a question waiting when a connection without an accepted notice is chosen comes back", async () => {
    const { el, rejectTurn, turn } = await askThenChange(["conn-1"], chooseConn2);
    await click(el.querySelector('[data-testid="personal-coach-waiting-send-now"]'));
    await act(async () => {
      rejectTurn(new CoachCommandError("cancelled"));
      await turn;
    });
    await vi.waitFor(() => expect(el.querySelector("textarea")?.value).toBe("Correction"));
    expect(mocks.personalTurn).toHaveBeenCalledOnce();
  });

  test("Escape stops the answer, and a question sent while it stops goes out after it", async () => {
    const mounted = await mountRunning();
    const { el } = mounted;
    await press(el, "Escape");
    await act(async () => typeDraft(el, "Correction"));
    await press(el, "Enter");
    expect(waitingText(el)).toContain("Correction");
    await expectStoppedAndSent(mounted, "Correction");
  });

  test("Escape leaves the answer alone while an answer is read, a list is open, or outside the chat", async () => {
    const { store, el } = await mountRunning();
    const stopping = () => store.get(personalRunningTurnAtom)?.stopping;
    await act(async () =>
      store.set(coachReadingAtom, {
        jobId: "job",
        messageId: "elsewhere",
      } as CoachReading),
    );
    await press(el, "Escape");
    expect(stopping()).toBe(false);
    await act(async () => store.set(coachReadingAtom, null));

    const list = document.createElement("input");
    list.setAttribute("aria-haspopup", "listbox");
    list.setAttribute("aria-expanded", "true");
    el.querySelector('[data-testid="personal-coach-body"]')?.append(list);
    const escape = () =>
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    act(() => void list.dispatchEvent(escape()));
    expect(stopping()).toBe(false);
    list.remove();

    act(() => void document.body.dispatchEvent(escape()));
    expect(stopping()).toBe(false);

    await press(el, "Escape");
    expect(stopping()).toBe(true);
  });
});
