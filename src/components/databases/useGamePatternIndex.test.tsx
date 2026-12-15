import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { DatabaseHandle } from "@/bindings";
import { type GamePatternIndexState, useGamePatternIndex } from "./useGamePatternIndex";

const native = vi.hoisted(() => ({
  indexGamePatterns: vi.fn(),
  cancelConversion: vi.fn(async () => undefined),
  releaseConversion: vi.fn(),
  // While set, tickets wait for it: the moment between asking for a ticket and receiving it.
  ticketGate: { current: null as Promise<void> | null },
  progress: { current: null as { progress: number } | null },
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    indexGamePatterns: native.indexGamePatterns,
    cancelConversion: native.cancelConversion,
  },
  cancellationError: () => new Error("Cancellation"),
  // Like the real helper: a continuation that throws has its prepared ticket released.
  withConversionTicket: async (continuation: (ticket: string) => Promise<unknown>) => {
    if (native.ticketGate.current) await native.ticketGate.current;
    try {
      return await continuation("ticket-1");
    } catch (cause) {
      native.releaseConversion("ticket-1");
      throw cause;
    }
  },
}));
vi.mock("@/hooks/useProgress", () => ({
  useProgress: (id: string | null) => ({ item: id ? native.progress.current : null }),
}));

const first: DatabaseHandle = { id: { id: "db-1" }, kind: "database" };
const second: DatabaseHandle = { id: { id: "db-2" }, kind: "database" };

let container: HTMLDivElement;
let root: Root;
let seen: { state: GamePatternIndexState; cancel: () => void };
const onStored = vi.fn();

function Probe({ file, active }: { file: DatabaseHandle; active: boolean }) {
  const result = useGamePatternIndex({ file, presetsActive: active, onStored });
  useEffect(() => {
    seen = result;
  });
  return null;
}

async function render(file: DatabaseHandle, active: boolean) {
  await act(async () => root.render(<Probe file={file} active={active} />));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  native.progress.current = null;
  native.ticketGate.current = null;
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
});

test("starts once when a preset is applied, shows progress and ends idle", async () => {
  const run = deferred<{ indexed: number; status: string }>();
  native.indexGamePatterns.mockReturnValue(run.promise);
  await render(first, false);
  expect(native.indexGamePatterns).not.toHaveBeenCalled();
  native.progress.current = { progress: 40 };
  await render(first, true);
  expect(native.indexGamePatterns).toHaveBeenCalledTimes(1);
  const [id, file, ticket] = native.indexGamePatterns.mock.calls[0]!;
  expect(id).toMatch(/^patterns:/);
  expect(file).toBe(first);
  expect(ticket).toBe("ticket-1");
  expect(seen.state).toEqual({ kind: "running", progress: 40, cancelPending: false });
  expect(onStored).not.toHaveBeenCalled();
  await act(async () => run.resolve({ indexed: 3, status: "done" }));
  expect(seen.state).toEqual({ kind: "idle" });
  expect(onStored).toHaveBeenCalledTimes(1);
  // Removing and applying a preset again does not start a second run for this database.
  await render(first, false);
  await render(first, true);
  expect(native.indexGamePatterns).toHaveBeenCalledTimes(1);
});

test("Cancel cancels through the ticket and a cancellation shows nothing", async () => {
  const run = deferred<never>();
  native.indexGamePatterns.mockReturnValue(run.promise);
  await render(first, true);
  await act(async () => seen.cancel());
  expect(native.cancelConversion).toHaveBeenCalledWith("ticket-1");
  expect(seen.state).toMatchObject({ kind: "running", cancelPending: true });
  await act(async () => run.reject(new Error("Cancellation")));
  expect(seen.state).toEqual({ kind: "idle" });
});

test("a failure is shown and not retried; removing the preset does not cancel a run", async () => {
  const run = deferred<never>();
  native.indexGamePatterns.mockReturnValue(run.promise);
  await render(first, true);
  await render(first, false);
  expect(native.cancelConversion).not.toHaveBeenCalled();
  await act(async () => run.reject(new Error("disk full")));
  expect(seen.state.kind).toBe("failed");
  await render(first, true);
  expect(native.indexGamePatterns).toHaveBeenCalledTimes(1);
});

test("closing the view or switching database cancels the run; a new database starts its own", async () => {
  native.indexGamePatterns.mockReturnValue(new Promise(() => undefined));
  await render(first, true);
  await render(second, true);
  expect(native.cancelConversion).toHaveBeenCalledTimes(1);
  expect(native.indexGamePatterns).toHaveBeenCalledTimes(2);
  expect(native.indexGamePatterns.mock.calls[1]![1]).toBe(second);
  await act(async () => root.unmount());
  expect(native.cancelConversion).toHaveBeenCalledTimes(2);
  root = createRoot(container);
});

test("Cancel before the ticket arrives keeps the backfill from starting", async () => {
  const gate = deferred<void>();
  native.ticketGate.current = gate.promise;
  await render(first, true);
  await act(async () => seen.cancel());
  expect(seen.state).toMatchObject({ kind: "running", cancelPending: true });
  await act(async () => gate.resolve());
  expect(native.indexGamePatterns).not.toHaveBeenCalled();
  expect(native.releaseConversion).toHaveBeenCalledWith("ticket-1");
  expect(seen.state).toEqual({ kind: "idle" });
});

test("a database switch before the ticket arrives never backfills either database by mistake", async () => {
  const gate = deferred<void>();
  native.ticketGate.current = gate.promise;
  native.indexGamePatterns.mockReturnValue(new Promise(() => undefined));
  await render(first, true);
  await render(second, true);
  await act(async () => gate.resolve());
  // Only the second database's own run reaches the backend, with its own handle.
  expect(native.indexGamePatterns).toHaveBeenCalledTimes(1);
  expect(native.indexGamePatterns.mock.calls[0]![1]).toBe(second);
  expect(native.releaseConversion).toHaveBeenCalledTimes(1);
  expect(seen.state).toMatchObject({ kind: "running" });
});

test("the closed run's late result does not touch the next database's run", async () => {
  const stale = deferred<never>();
  native.indexGamePatterns.mockReturnValueOnce(stale.promise);
  native.indexGamePatterns.mockReturnValueOnce(new Promise(() => undefined));
  native.progress.current = { progress: 25 };
  await render(first, true);
  await render(second, true);
  await act(async () => stale.reject(new Error("disk full")));
  expect(seen.state).toEqual({ kind: "running", progress: 25, cancelPending: false });
});

test("a refused cancel request makes Cancel available again", async () => {
  native.indexGamePatterns.mockReturnValue(new Promise(() => undefined));
  native.cancelConversion.mockRejectedValueOnce(new Error("unknown ticket"));
  await render(first, true);
  await act(async () => seen.cancel());
  expect(seen.state).toMatchObject({ kind: "running", cancelPending: false });
});

test("only a run that stored values reports them", async () => {
  for (const status of ["nothing", "notWritable", "alreadyRunning"]) {
    native.indexGamePatterns.mockResolvedValueOnce({ indexed: 0, status });
    await render(first, true);
    expect(seen.state).toEqual({ kind: "idle" });
    await act(async () => root.unmount());
    root = createRoot(container);
  }
  // A run the view left behind does not report either.
  const stale = deferred<{ indexed: number; status: string }>();
  native.indexGamePatterns.mockReturnValueOnce(stale.promise);
  native.indexGamePatterns.mockReturnValueOnce(new Promise(() => undefined));
  await render(first, true);
  await render(second, true);
  await act(async () => stale.resolve({ indexed: 5, status: "done" }));
  expect(onStored).not.toHaveBeenCalled();
});
