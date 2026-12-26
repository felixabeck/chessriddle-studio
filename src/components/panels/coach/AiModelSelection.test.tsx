import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ConnectionSummary, ModelInfo } from "@/bindings";

const mocks = vi.hoisted(() => ({
  coachConnections: vi.fn(),
  coachModels: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));
vi.mock("@/platform/native", () => ({ warn: vi.fn(() => Promise.resolve()), error: vi.fn() }));

const { coachConnectionsAtom, coachSelectionAtom, KEYRING_RETRY_DELAYS_MS } =
  await import("@/state/coach");
const { CoachCommandError } = await import("@/platform/coach");
const { useAiModelSelection } = await import("./AiModelSelection");

function connection(handle: string): ConnectionSummary {
  return {
    handle,
    kind: "api",
    label: handle,
    address: "http://localhost:11434/v1",
    hasKey: false,
    account: null,
    status: "ready",
  };
}

type ModelList = { models: ModelInfo[]; truncated: boolean };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let host: HTMLDivElement;
let root: Root;
let settled: boolean[] = [];

function Probe() {
  settled.push(useAiModelSelection().modelsSettled);
  return null;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.resetAllMocks();
  localStorage.clear();
  settled = [];
  mocks.coachConnections.mockResolvedValue([connection("conn-1"), connection("conn-2")]);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

test("a start request waits while the keyring is asked again for the connections", async () => {
  vi.useFakeTimers();
  try {
    const atoms = createStore();
    mocks.coachConnections
      .mockRejectedValueOnce(new CoachCommandError("storage"))
      .mockResolvedValueOnce([{ ...connection("conn-1"), status: "storageUnavailable" }]);
    mocks.coachModels.mockResolvedValue({ models: [], truncated: false });
    await act(async () =>
      root.render(
        <Provider store={atoms}>
          <Probe />
        </Provider>,
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(settled.at(-1)).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(KEYRING_RETRY_DELAYS_MS[0]));
    expect(mocks.coachConnections).toHaveBeenCalledTimes(2);
    expect(settled.at(-1)).toBe(false);
    await act(async () => vi.runAllTimersAsync());
    expect(settled.at(-1)).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

test("an older model list read that answers late does not unsettle the newer connection (plan 13, T1)", async () => {
  const atoms = createStore();
  await atoms.set(coachConnectionsAtom);
  atoms.set(coachSelectionAtom, { connection: "conn-1", model: null, effort: null });
  const slow = deferred<ModelList>();
  mocks.coachModels.mockImplementation((handle: string) =>
    handle === "conn-1" ? slow.promise : Promise.reject(new CoachCommandError("keyRejected")),
  );
  await act(async () =>
    root.render(
      <Provider store={atoms}>
        <Probe />
      </Provider>,
    ),
  );
  expect(settled.at(-1)).toBe(false);

  // The player switches to a connection whose list fails at once: that failure settles.
  await act(async () =>
    atoms.set(coachSelectionAtom, { connection: "conn-2", model: null, effort: null }),
  );
  await act(async () => {});
  expect(settled.at(-1)).toBe(true);

  // The first connection's read answers late; it must not take the settledness away.
  await act(async () => slow.resolve({ models: [], truncated: false }));
  await act(async () => {});
  expect(settled.at(-1)).toBe(true);
});
