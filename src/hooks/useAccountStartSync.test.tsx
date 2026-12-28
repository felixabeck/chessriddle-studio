import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => ({ sync: vi.fn(), warnSafely: vi.fn() }));

vi.mock("@/state/accountDownload", () => ({ syncDownloadedAccounts: mocks.sync }));
vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  warnSafely: mocks.warnSafely,
}));

import { useAccountStartSync } from "./useAccountStartSync";

function Probe() {
  useAccountStartSync();
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.sync.mockReset().mockResolvedValue(undefined);
  mocks.warnSafely.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

test("fetches once, some seconds after the start, and ends with the window", async () => {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await pass(4_000);
  expect(mocks.sync).not.toHaveBeenCalled();

  await pass(1_000);
  await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
  await act(async () => root.render(<Probe />));
  await pass(60_000);
  expect(mocks.sync).toHaveBeenCalledOnce();

  const signal = mocks.sync.mock.calls[0][2] as AbortSignal;
  expect(signal.aborted).toBe(false);
  await act(async () => root.unmount());
  expect(signal.aborted).toBe(true);
});

test("starts nothing when the window closes first", async () => {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await act(async () => root.unmount());
  await pass(60_000);
  expect(mocks.sync).not.toHaveBeenCalled();
});

test("logs a database list that cannot be read", async () => {
  mocks.sync.mockRejectedValue(new Error("no folder"));
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await pass(5_000);
  await vi.waitFor(() =>
    expect(mocks.warnSafely).toHaveBeenCalledExactlyOnceWith(
      "Fetching new account games stopped: no folder",
    ),
  );
  await act(async () => root.unmount());
});

test("fetches again when the player comes back, at least five minutes apart", async () => {
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  // A return before the first fetch leaves the start's delay alone.
  window.dispatchEvent(new Event("focus"));
  await pass(4_000);
  expect(mocks.sync).not.toHaveBeenCalled();
  await pass(1_000);
  await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());

  await pass(60_000);
  window.dispatchEvent(new Event("focus"));
  await pass(3 * 60_000);
  expect(mocks.sync).toHaveBeenCalledOnce();
  await pass(60_000);
  expect(mocks.sync).toHaveBeenCalledTimes(2);

  await pass(20 * 60_000);
  window.dispatchEvent(new Event("focus"));
  await pass(1);
  expect(mocks.sync).toHaveBeenCalledTimes(3);
  await act(async () => root.unmount());
  window.dispatchEvent(new Event("focus"));
  await pass(60 * 60_000);
  expect(mocks.sync).toHaveBeenCalledTimes(3);
});

test("fetches every half hour, only while the window is visible", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await pass(5_000);
  await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledOnce());
  await pass(30 * 60_000);
  expect(mocks.sync).toHaveBeenCalledTimes(2);

  visibility.mockReturnValue("hidden");
  await pass(90 * 60_000);
  expect(mocks.sync).toHaveBeenCalledTimes(2);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(1);
  expect(mocks.sync).toHaveBeenCalledTimes(3);
  await act(async () => root.unmount());
});

test("a window hidden when the start delay ends fetches as soon as the player comes back", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await pass(10 * 60_000);
  expect(mocks.sync).not.toHaveBeenCalled();

  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(1);
  expect(mocks.sync).toHaveBeenCalledOnce();

  // The five minutes between two fetches count from this one.
  await pass(60_000);
  window.dispatchEvent(new Event("focus"));
  await pass(1);
  expect(mocks.sync).toHaveBeenCalledOnce();
  await pass(4 * 60_000);
  expect(mocks.sync).toHaveBeenCalledTimes(2);
  await act(async () => root.unmount());
});

test("a window hidden and shown again during the start delay fetches when the delay ends", async () => {
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  await pass(2_000);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await pass(2_000);
  expect(mocks.sync).not.toHaveBeenCalled();
  await pass(1_000);
  expect(mocks.sync).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
});
