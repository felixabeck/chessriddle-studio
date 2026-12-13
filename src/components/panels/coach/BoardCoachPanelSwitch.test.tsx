import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({
  tauri: { coachAvailable: vi.fn(() => Promise.resolve(true)) },
}));
const seen = vi.hoisted(() => ({ requests: [] as unknown[] }));
vi.mock("./CoachPanel", async () => {
  const { useAtomValue } = await import("jotai");
  const { coachExplainRequestFamily } = await import("@/state/atoms");
  const { useTabAtom } = await import("@/state/tabScope");
  return {
    default: () => {
      // Records what today's panel would read: it must never see a debrief.
      seen.requests.push(useAtomValue(useTabAtom(coachExplainRequestFamily)));
      return <div data-testid="board-own-coach" />;
    },
  };
});
vi.mock("./BoardCoachPanel", () => ({ default: () => <div data-testid="one-coach" /> }));

const { coachConnectionHandlesAtom, coachEnabledAtom } = await import("@/state/coachAvailability");
const { personalCoachNoticeAcceptedAtom } = await import("@/state/personalCoach");
const { default: BoardCoachPanelSwitch } = await import("./BoardCoachPanelSwitch");
const { coachExplainRequestFamily } = await import("@/state/atoms");
const { WorkspaceTabScope } = await import("@/state/tabScope");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

test("the panel shows the board's own Coach until the personal coach is on for an existing connection", async () => {
  const store = createStore();
  store.sub(coachEnabledAtom, () => {});
  await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
  store.set(coachConnectionHandlesAtom, ["conn-1"]);
  await act(async () => {
    root.render(
      <Provider store={store}>
        <WorkspaceTabScope tabId="tab-1">
          <BoardCoachPanelSwitch />
        </WorkspaceTabScope>
      </Provider>,
    );
  });
  expect(container.querySelector('[data-testid="board-own-coach"]')).not.toBeNull();

  // Accepted for a connection that no longer exists: still the board's own Coach.
  await act(async () => store.set(personalCoachNoticeAcceptedAtom, ["gone"]));
  expect(container.querySelector('[data-testid="board-own-coach"]')).not.toBeNull();

  await act(async () => store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]));
  expect(container.querySelector('[data-testid="one-coach"]')).not.toBeNull();
  expect(container.querySelector('[data-testid="board-own-coach"]')).toBeNull();

  // Turned off again: the board's own Coach, with the tab's stored conversation, is back.
  await act(async () => store.set(personalCoachNoticeAcceptedAtom, []));
  expect(container.querySelector('[data-testid="board-own-coach"]')).not.toBeNull();
});

test("a debrief request left when the personal coach is turned off is dropped, never taken by today's panel", async () => {
  const store = createStore();
  store.sub(coachEnabledAtom, () => {});
  await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
  store.set(coachConnectionHandlesAtom, ["conn-1"]);
  store.set(personalCoachNoticeAcceptedAtom, ["conn-1"]);
  const debrief = {
    id: "debrief-1",
    kind: "debrief" as const,
    analysisKey: "k".repeat(64),
    documentId: 1,
    fen: "fen",
    clickedAt: Date.now(),
    question: "Go through this game with me.",
  };
  store.set(coachExplainRequestFamily("tab-1"), debrief);
  seen.requests.length = 0;
  await act(async () => {
    root.render(
      <Provider store={store}>
        <WorkspaceTabScope tabId="tab-1">
          <BoardCoachPanelSwitch />
        </WorkspaceTabScope>
      </Provider>,
    );
  });
  expect(container.querySelector('[data-testid="one-coach"]')).not.toBeNull();
  // While the personal coach is on, the request is the one Coach's and stays for it.
  expect(store.get(coachExplainRequestFamily("tab-1"))).toEqual(debrief);
  await act(async () => store.set(personalCoachNoticeAcceptedAtom, []));
  expect(container.querySelector('[data-testid="board-own-coach"]')).not.toBeNull();
  expect(store.get(coachExplainRequestFamily("tab-1"))).toBeNull();
  expect(seen.requests).not.toContainEqual(debrief);

  // An Explain request is today's panel's, as before.
  const explain = { ...debrief, id: "explain-1", kind: "explain" as const, analysisKey: undefined };
  await act(async () => store.set(coachExplainRequestFamily("tab-1"), explain));
  expect(store.get(coachExplainRequestFamily("tab-1"))).toEqual(explain);
  expect(seen.requests).toContainEqual(explain);
});

test("a practice feedback request left when the personal coach is turned off is dropped too", async () => {
  const store = createStore();
  store.sub(coachEnabledAtom, () => {});
  await vi.waitFor(() => expect(store.get(coachEnabledAtom)).toBe(true));
  store.set(coachConnectionHandlesAtom, ["conn-1"]);
  store.set(personalCoachNoticeAcceptedAtom, []);
  const feedback = {
    id: "practice-feedback-1",
    kind: "practiceFeedback" as const,
    practiceSession: "s1",
    documentId: 1,
    fen: "fen",
    clickedAt: Date.now(),
    question: "",
  };
  store.set(coachExplainRequestFamily("tab-1"), feedback);
  seen.requests.length = 0;
  await act(async () => {
    root.render(
      <Provider store={store}>
        <WorkspaceTabScope tabId="tab-1">
          <BoardCoachPanelSwitch />
        </WorkspaceTabScope>
      </Provider>,
    );
  });
  expect(store.get(coachExplainRequestFamily("tab-1"))).toBeNull();
  expect(seen.requests).not.toContainEqual(feedback);
});
