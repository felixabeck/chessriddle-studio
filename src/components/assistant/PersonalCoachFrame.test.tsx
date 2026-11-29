import { MantineProvider } from "@mantine/core";
import { createStore, Provider } from "jotai";
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { ConnectionSummary } from "@/bindings";
import { coachConnectionsAtom, coachSelectionAtom, selectCoachConnection } from "@/state/coach";
import {
  assistantAvailableAtom,
  assistantDockModeAtom,
  assistantPanelOpenAtom,
  coachConnectionHandlesAtom,
  coachEnabledAtom,
  personalCoachOnAtom,
} from "@/state/coachAvailability";
import {
  personalCoachNoticeAcceptedAtom,
  personalConversationAtom,
  personalDraftAtom,
  personalRunningTurnAtom,
} from "@/state/personalCoach";
import { personalCoachIntroDismissedAtom } from "@/state/personalCoachIntro";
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
    reviewCacheQueryReviewedWindow: mocks.reviewCacheQueryReviewedWindow,
  },
}));

vi.mock("@/platform/native", () => ({
  platform: vi.fn(() => "linux"),
  warn: vi.fn(() => Promise.resolve()),
  error: vi.fn(() => Promise.resolve()),
}));

vi.mock("@tanstack/react-router", () => ({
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

import { CoachIntroCard } from "@/components/coach/CoachIntroCard";
import { PersonalCoachSettingsRow } from "@/components/settings/coach/PersonalCoachSettingsRow";
import { AssistantPanelHost } from "./AssistantPanelHost";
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

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (!HTMLElement.prototype.scrollTo) {
    HTMLElement.prototype.scrollTo = vi.fn();
  }
  vi.resetAllMocks();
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
  test("shows three sentences and Turn on button before acceptance, no composer, and full C1 notice modal", async () => {
    const store = createStore();
    await store.set(coachConnectionsAtom);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);

    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-gate"]')).not.toBeNull(),
    );
    // No composer before acceptance.
    expect(el.querySelector("textarea")).toBeNull();

    // Open notice modal.
    const turnOnBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      /turn on the personal coach/i.test(b.textContent ?? ""),
    );
    await click(turnOnBtn ?? null);

    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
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
    expect(noticeText).toMatch(/undone/i);

    // Accept -> composer appears.
    const acceptBtn = Array.from(dialog.querySelectorAll("button")).find((b) =>
      /^turn on$/i.test((b.textContent ?? "").trim()),
    );
    await click(acceptBtn ?? null);

    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
    expect(store.get(personalCoachNoticeAcceptedAtom)).toContain("conn-1");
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
      /turn on the personal coach/i.test(b.textContent ?? ""),
    );
    await click(turnOnBtn ?? null);

    await vi.waitFor(() => expect(document.querySelector('[role="dialog"]')).not.toBeNull());
    const dialog = document.querySelector('[role="dialog"]')!;
    const acceptBtn = Array.from(dialog.querySelectorAll("button")).find((b) =>
      /^turn on$/i.test((b.textContent ?? "").trim()),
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
});

describe("PersonalCoachSettingsRow (C1)", () => {
  test("lists enabled connections with SwitchRow, turns off without touching notebook, and offers Show the introduction", async () => {
    const store = createStore();
    store.set(coachConnectionHandlesAtom, ["conn-1"]);
    await store.set(coachConnectionsAtom);
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    store.set(personalCoachIntroDismissedAtom, true);

    const el = await mount(<PersonalCoachSettingsRow />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-settings-list"]')).not.toBeNull(),
    );

    const input = el.querySelector('input[type="checkbox"]');
    await click(input);
    expect(store.get(personalCoachNoticeAcceptedAtom)).toEqual([]);

    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-settings-empty"]')).not.toBeNull(),
    );
    const showIntroBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      /show the introduction/i.test(b.textContent ?? ""),
    );
    await click(showIntroBtn ?? null);
    expect(store.get(personalCoachIntroDismissedAtom)).toBe(false);
    expect(mocks.navigate).toHaveBeenCalledWith({ to: "/coach", search: { section: "games" } });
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
  test("PersonalCoachPanel switches between accepted and unaccepted connections and shows two-connections-none-chosen hint", async () => {
    const store = createStore();
    mocks.coachConnections.mockResolvedValue([CONN_1, CONN_2]);
    await store.set(coachConnectionsAtom);
    // Two connections, none chosen -> shared hint, no Turn on button, no composer.
    store.set(coachSelectionAtom, { connection: null, model: null, effort: null });
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);

    const el = await mount(<PersonalCoachPanel openSettings={vi.fn()} />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-gate"]')).not.toBeNull(),
    );
    expect(el.querySelector("textarea")).toBeNull();
    expect(el.textContent).toMatch(/choose a connection/i);

    // Choose accepted conn-1 -> composer appears.
    await act(async () => {
      store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });
    });
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());

    // Switch to unaccepted conn-2 -> composer disappears, gate returns.
    await act(async () => {
      store.set(coachSelectionAtom, selectCoachConnection("conn-2"));
    });
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-gate"]')).not.toBeNull(),
    );
    expect(el.querySelector("textarea")).toBeNull();

    // Switch back to accepted conn-1 -> composer returns.
    await act(async () => {
      store.set(coachSelectionAtom, selectCoachConnection("conn-1"));
    });
    await vi.waitFor(() => expect(el.querySelector("textarea")).not.toBeNull());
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

  test("PersonalCoachSettingsRow shows loading, failed with retry, and stale-handle empty state", async () => {
    const store = createStore();
    store.set(coachConnectionHandlesAtom, ["conn-1"]);
    // 1. Loading state: never shows "not turned on".
    const pending = new Promise<ConnectionSummary[]>(() => {});
    mocks.coachConnections.mockReturnValueOnce(pending);
    const el = await mount(<PersonalCoachSettingsRow />, store);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-settings-loading"]')).not.toBeNull(),
    );
    expect(el.querySelector('[data-testid="personal-coach-settings-empty"]')).toBeNull();

    // 2. Failed state -> error alert + Retry button, never "not turned on".
    const failStore = createStore();
    failStore.set(coachConnectionHandlesAtom, ["conn-2"]);
    mocks.coachConnections.mockRejectedValueOnce(new Error("storage"));
    await rerender(<PersonalCoachSettingsRow />, failStore);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-settings-error"]')).not.toBeNull(),
    );
    expect(el.querySelector('[data-testid="personal-coach-settings-empty"]')).toBeNull();
    mocks.coachConnections.mockResolvedValueOnce([CONN_2]);
    const retryBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      /retry/i.test(b.textContent ?? ""),
    );
    await click(retryBtn ?? null);

    // 3. Stale accepted handle (conn-1 removed, conn-2 unaccepted) -> empty state with Show intro.
    failStore.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    await vi.waitFor(() =>
      expect(el.querySelector('[data-testid="personal-coach-settings-empty"]')).not.toBeNull(),
    );
  });

  test("startup before coach_connection_handles settles hides intro card, header buttons, and Settings empty state with zero keyring reads", async () => {
    const store = createStore();
    store.sub(coachEnabledAtom, () => {});
    await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
    store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
    store.set(coachSelectionAtom, { connection: "conn-1", model: "gpt-test", effort: null });

    // Before handles settle (null), availability atoms are false.
    expect(store.get(coachConnectionHandlesAtom)).toBeNull();
    expect(store.get(assistantAvailableAtom)).toBe(false);
    expect(store.get(personalCoachOnAtom)).toBe(false);

    // CoachIntroCard renders nothing and performs zero keyring/model calls.
    const el = await mount(<CoachIntroCard />, store);
    expect(el.querySelector('[data-testid="coach-intro-card"]')).toBeNull();
    expect(mocks.coachConnections).not.toHaveBeenCalled();
    expect(mocks.coachModels).not.toHaveBeenCalled();

    // PersonalCoachSettingsRow renders loading, never the "none on" sentence.
    await rerender(<PersonalCoachSettingsRow />, store);
    expect(el.querySelector('[data-testid="personal-coach-settings-loading"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="personal-coach-settings-empty"]')).toBeNull();
  });
});
