import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { useDueFigures } from "./useDueFigures";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function Boundary({ nextDue, owner }: { nextDue: Date | null; owner: string }) {
  useDueFigures(
    () => nextDue,
    (due) => due,
    owner,
  );
  return null;
}

test("due timers are absent for null and cleared on owner change and unmount", async () => {
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const baseline = vi.getTimerCount();
  try {
    await act(async () => root.render(<Boundary nextDue={null} owner="first" />));
    expect(vi.getTimerCount()).toBe(baseline);
    const nextDue = new Date(Date.now() + 1_000);
    await act(async () => root.render(<Boundary nextDue={nextDue} owner="first" />));
    expect(vi.getTimerCount()).toBe(baseline + 1);
    await act(async () => root.render(<Boundary nextDue={nextDue} owner="second" />));
    expect(vi.getTimerCount()).toBe(baseline + 1);
  } finally {
    await act(async () => root.unmount());
    try {
      expect(vi.getTimerCount()).toBe(baseline);
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(vi.getTimerCount()).toBe(baseline);
    } finally {
      vi.useRealTimers();
    }
  }
});

function Clock({ dueAt, onCompute }: { dueAt: number; onCompute?: () => void }) {
  const state = useDueFigures(
    () => {
      onCompute?.();
      return Date.now() >= dueAt ? "due" : "waiting";
    },
    (value) => (value === "waiting" ? new Date(dueAt) : null),
    "clock",
  );
  return <span>{state}</span>;
}

test("figures that read the clock are computed again once their due time has passed", async () => {
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Clock dueAt={Date.now() + 1_000} />));
    expect(host.textContent).toBe("waiting");
    await act(async () => vi.advanceTimersByTimeAsync(1_001));
    expect(host.textContent).toBe("due");
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});

test("a due time that passed while the timers stood still counts on focus, on becoming visible and within a minute", async () => {
  vi.useFakeTimers();
  const host = document.createElement("div");
  const root = createRoot(host);
  const baseline = vi.getTimerCount();
  const HOUR = 3_600_000;
  const wakes: [string, () => unknown][] = [
    ["focus", () => window.dispatchEvent(new Event("focus"))],
    ["visible", () => document.dispatchEvent(new Event("visibilitychange"))],
    ["no event", () => vi.advanceTimersByTimeAsync(60_000)],
  ];
  try {
    for (const [name, wake] of wakes) {
      const dueAt = Date.now() + HOUR;
      const computed = vi.fn();
      await act(async () => root.render(<Clock key={name} dueAt={dueAt} onCompute={computed} />));
      computed.mockClear();
      await act(async () => {
        await wake();
      });
      expect([name, host.textContent]).toEqual([name, "waiting"]);
      expect(computed).not.toHaveBeenCalled();
      // Asleep: the clock moves on, no timer runs.
      vi.setSystemTime(dueAt + HOUR);
      expect([name, host.textContent]).toEqual([name, "waiting"]);
      await act(async () => {
        await wake();
      });
      expect([name, host.textContent]).toEqual([name, "due"]);
    }
  } finally {
    await act(async () => root.unmount());
    expect(vi.getTimerCount()).toBe(baseline);
    vi.useRealTimers();
  }
});

test("no listener is left once the figures are no longer shown", async () => {
  const live = new Map<string, unknown>();
  const spies = [window, document].flatMap((target) => [
    vi.spyOn(target, "addEventListener").mockImplementation((type: string, listener: unknown) => {
      if (type === "focus" || type === "visibilitychange") live.set(type, listener);
    }),
    vi
      .spyOn(target, "removeEventListener")
      .mockImplementation((type: string, listener: unknown) => {
        if (live.get(type) === listener) live.delete(type);
      }),
  ]);
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(<Clock dueAt={Date.now() + 60_000} />));
    expect(live.size).toBe(2);
    await act(async () => root.unmount());
    expect(live.size).toBe(0);
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
});
