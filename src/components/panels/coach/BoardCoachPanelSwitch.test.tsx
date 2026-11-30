import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("@/platform/tauri", () => ({
  tauri: { coachAvailable: vi.fn(() => Promise.resolve(true)) },
}));
vi.mock("./CoachPanel", () => ({ default: () => <div data-testid="board-own-coach" /> }));
vi.mock("./BoardCoachPanel", () => ({ default: () => <div data-testid="one-coach" /> }));

const { coachConnectionHandlesAtom, coachEnabledAtom } = await import("@/state/coachAvailability");
const { personalCoachNoticeAcceptedAtom } = await import("@/state/personalCoach");
const { default: BoardCoachPanelSwitch } = await import("./BoardCoachPanelSwitch");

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
        <BoardCoachPanelSwitch />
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
