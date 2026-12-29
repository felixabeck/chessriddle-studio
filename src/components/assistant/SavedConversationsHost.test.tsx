import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  resume: vi.fn(),
  drain: vi.fn(),
  register: vi.fn(),
  unregister: vi.fn(),
}));

vi.mock("@/state/savedConversations", () => ({
  startSavedConversationSaver: mocks.start,
  resumeNewestAtStart: mocks.resume,
  drainSavedConversations: mocks.drain,
}));
vi.mock("@/state/quitGate", () => ({ registerExitDrain: mocks.register }));

import { SavedConversationsHost } from "./SavedConversationsHost";

let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  mocks.start.mockReturnValue(mocks.stop);
  mocks.register.mockReturnValue(mocks.unregister);
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
});

async function mount(store: ReturnType<typeof createStore>) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <SavedConversationsHost />
      </Provider>,
    ),
  );
}

test("starts the saver, resumes once, lets the quit wait for the queue, and stops both at unmount", async () => {
  const store = createStore();
  await mount(store);
  await vi.waitFor(() => expect(mocks.resume).toHaveBeenCalledExactlyOnceWith(store));
  expect(mocks.start).toHaveBeenCalledExactlyOnceWith(store);
  expect(mocks.register).toHaveBeenCalledOnce();
  mocks.register.mock.calls[0][0]();
  expect(mocks.drain).toHaveBeenCalledExactlyOnceWith(store);
  expect(mocks.stop).not.toHaveBeenCalled();

  await act(async () => root.render(null));
  expect(mocks.stop).toHaveBeenCalledOnce();
  expect(mocks.unregister).toHaveBeenCalledOnce();
});

test("an unmount before the module loaded starts nothing", async () => {
  // Rendered and removed in one act: the lazy module resolves only afterwards.
  act(() => {
    root.render(
      <Provider store={createStore()}>
        <SavedConversationsHost />
      </Provider>,
    );
  });
  act(() => root.render(null));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.resume).not.toHaveBeenCalled();
});
