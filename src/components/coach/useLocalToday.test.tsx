import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { CalendarDate } from "@/utils/coach/week";
import { useLocalToday } from "./useLocalToday";

let host: HTMLDivElement;
let root: Root;
let seen: CalendarDate[];

function Probe({ pinned }: { pinned?: CalendarDate }) {
  const today = useLocalToday(pinned);
  seen.push(today);
  return <span data-testid="today">{today}</span>;
}

function shown(): string | null | undefined {
  return host.querySelector('[data-testid="today"]')?.textContent;
}

function setVisibility(state: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

beforeEach(() => {
  vi.useFakeTimers();
  seen = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setVisibility("visible");
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  setVisibility("visible");
});

describe("useLocalToday", () => {
  test("moves to the new date at local midnight while the page stays open", async () => {
    vi.setSystemTime(new Date(2026, 11, 14, 23, 59, 0));
    await act(async () => root.render(<Probe />));
    expect(shown()).toBe("2026-12-14");

    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000);
    });
    expect(shown()).toBe("2026-12-15");

    // The timer re-arms for the following midnight.
    await act(async () => {
      vi.advanceTimersByTime(24 * 60 * 60_000);
    });
    expect(shown()).toBe("2026-12-16");
  });

  test("re-reads the date when the window becomes visible or regains focus", async () => {
    vi.setSystemTime(new Date(2026, 11, 14, 22, 0, 0));
    await act(async () => root.render(<Probe />));
    expect(shown()).toBe("2026-12-14");

    // A suspended machine wakes after midnight without the timer having run.
    vi.setSystemTime(new Date(2026, 11, 15, 8, 0, 0));
    setVisibility("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(shown()).toBe("2026-12-14");

    setVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(shown()).toBe("2026-12-15");

    vi.setSystemTime(new Date(2026, 11, 16, 8, 0, 0));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(shown()).toBe("2026-12-16");
  });

  test("re-reads the date within a minute of waking without a focus or visibility event", async () => {
    vi.setSystemTime(new Date(2026, 11, 14, 22, 0, 0));
    await act(async () => root.render(<Probe />));
    vi.setSystemTime(new Date(2026, 11, 15, 8, 0, 0));
    expect(shown()).toBe("2026-12-14");
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(shown()).toBe("2026-12-15");
  });

  test("a pinned date wins and the clock is not watched", async () => {
    vi.setSystemTime(new Date(2026, 11, 14, 23, 59, 0));
    await act(async () => root.render(<Probe pinned="2026-11-29" />));
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      vi.advanceTimersByTime(2 * 60_000);
      window.dispatchEvent(new Event("focus"));
    });
    expect(shown()).toBe("2026-11-29");
    expect(new Set(seen)).toEqual(new Set(["2026-11-29"]));
  });

  test("unmounting removes the timer and listeners", async () => {
    vi.setSystemTime(new Date(2026, 11, 14, 12, 0, 0));
    await act(async () => root.render(<Probe />));
    expect(vi.getTimerCount()).toBe(1);
    await act(async () => root.render(<></>));
    expect(vi.getTimerCount()).toBe(0);
  });
});
