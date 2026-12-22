import { createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  activeUserReportsAtom,
  backgroundReviewPausedAtom,
  backgroundReviewSettingsAtom,
  backgroundReviewStateAtom,
  backgroundReviewTriggerAtom,
  enginesAtom,
  INITIAL_BACKGROUND_REVIEW_STATE,
  reviewRequestsAtom,
} from "@/state/atoms";

const mocks = vi.hoisted(() => ({
  warnSafely: vi.fn(),
}));

vi.mock("@/platform/errors", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/platform/errors")>();
  return { ...actual, warnSafely: mocks.warnSafely };
});

vi.mock("@/platform/tauri", () => ({
  tauri: {
    reconcileEngineAttachments: vi.fn().mockResolvedValue(undefined),
  },
}));

const { BackgroundReviewHost } = await import("./BackgroundReviewHost");

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;

const VALID_LOCAL_ENGINE = {
  type: "local" as const,
  id: "sf",
  name: "Stockfish",
  version: "17",
  handle: { kind: "engine" as const, id: { id: "e1" } },
  filename: "stockfish",
  loaded: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("BackgroundReviewHost", () => {
  test("derives noEngine, off, paused, and notStarted synchronously before the 20s delay", async () => {
    const store = createStore();
    store.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
    store.set(backgroundReviewSettingsAtom, {
      enabled: true,
      includeOlderGames: false,
      strength: "quick",
    });
    store.set(backgroundReviewPausedAtom, false);
    store.set(activeUserReportsAtom, 0);
    store.set(enginesAtom, []);

    const loadDriver = vi.fn().mockResolvedValue({
      startProductionBackgroundReviewer: vi.fn(() => vi.fn()),
    });

    await act(async () => {
      root.render(
        <BackgroundReviewHost jotaiStore={store} startupDelayMs={20_000} loadDriver={loadDriver} />,
      );
    });

    expect(loadDriver).not.toHaveBeenCalled();
    expect(store.get(backgroundReviewStateAtom).phase).toBe("noEngine");

    // Installing a local engine moves to notStarted (never "idle" before a pass completes).
    await act(async () => {
      await store.set(enginesAtom, [VALID_LOCAL_ENGINE]);
    });
    expect(store.get(backgroundReviewStateAtom).phase).toBe("notStarted");

    // Turning setting off derives "off" immediately.
    await act(async () => {
      store.set(backgroundReviewSettingsAtom, {
        enabled: false,
        includeOlderGames: false,
        strength: "quick",
      });
    });
    expect(store.get(backgroundReviewStateAtom).phase).toBe("off");

    // Re-enabling and pausing derives "paused".
    await act(async () => {
      store.set(backgroundReviewSettingsAtom, {
        enabled: true,
        includeOlderGames: false,
        strength: "quick",
      });
      store.set(backgroundReviewPausedAtom, true);
    });
    expect(store.get(backgroundReviewStateAtom).phase).toBe("paused");
  });

  test("starts the driver immediately when backgroundReviewTriggerAtom bumps before startup delay", async () => {
    const store = createStore();
    store.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
    store.set(backgroundReviewSettingsAtom, {
      enabled: true,
      includeOlderGames: false,
      strength: "quick",
    });
    await store.set(enginesAtom, [VALID_LOCAL_ENGINE]);

    const startProductionBackgroundReviewer = vi.fn(() => vi.fn());
    const loadDriver = vi.fn().mockResolvedValue({ startProductionBackgroundReviewer });

    await act(async () => {
      root.render(
        <BackgroundReviewHost jotaiStore={store} startupDelayMs={20_000} loadDriver={loadDriver} />,
      );
    });

    expect(loadDriver).not.toHaveBeenCalled();

    await act(async () => {
      store.set(backgroundReviewTriggerAtom, (n) => n + 1);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(loadDriver).toHaveBeenCalledOnce();
    expect(startProductionBackgroundReviewer).toHaveBeenCalledWith(store, 0);
  });

  test("a requested review counts like automatic review before the driver runs", async () => {
    const store = createStore();
    store.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
    store.set(backgroundReviewSettingsAtom, {
      enabled: false,
      includeOlderGames: false,
      strength: "quick",
    });
    store.set(backgroundReviewPausedAtom, false);
    store.set(reviewRequestsAtom, []);
    await store.set(enginesAtom, []);
    const loadDriver = vi.fn().mockRejectedValue(new Error("chunk failed"));
    await act(async () => {
      root.render(
        <BackgroundReviewHost jotaiStore={store} startupDelayMs={100} loadDriver={loadDriver} />,
      );
    });
    expect(store.get(backgroundReviewStateAtom).phase).toBe("off");

    await act(async () => {
      store.set(reviewRequestsAtom, [
        { sourceId: "database:mine.db3", contentId: "a".repeat(64), requestedAt: 1 },
      ]);
    });
    expect(store.get(backgroundReviewStateAtom).phase).toBe("noEngine");

    await act(async () => {
      vi.advanceTimersByTime(100);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(store.get(backgroundReviewStateAtom).phase).toBe("startFailed");
  });

  test("sets phase to startFailed and warns if loading the driver rejects", async () => {
    const store = createStore();
    store.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
    store.set(backgroundReviewSettingsAtom, {
      enabled: true,
      includeOlderGames: false,
      strength: "quick",
    });
    await store.set(enginesAtom, [VALID_LOCAL_ENGINE]);

    const loadDriver = vi.fn().mockRejectedValue(new Error("chunk failed"));

    await act(async () => {
      root.render(
        <BackgroundReviewHost jotaiStore={store} startupDelayMs={100} loadDriver={loadDriver} />,
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(100);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.warnSafely).toHaveBeenCalled();
    expect(store.get(backgroundReviewStateAtom).phase).toBe("startFailed");
  });

  test("sets phase to startFailed if startProductionBackgroundReviewer throws synchronously", async () => {
    const store = createStore();
    store.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
    store.set(backgroundReviewSettingsAtom, {
      enabled: true,
      includeOlderGames: false,
      strength: "quick",
    });
    await store.set(enginesAtom, [VALID_LOCAL_ENGINE]);

    const startProductionBackgroundReviewer = vi.fn(() => {
      throw new Error("sync startup failure");
    });
    const loadDriver = vi.fn().mockResolvedValue({ startProductionBackgroundReviewer });

    await act(async () => {
      root.render(
        <BackgroundReviewHost jotaiStore={store} startupDelayMs={100} loadDriver={loadDriver} />,
      );
    });

    await act(async () => {
      vi.advanceTimersByTime(100);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mocks.warnSafely).toHaveBeenCalledWith(expect.stringContaining("sync startup failure"));
    expect(store.get(backgroundReviewStateAtom).phase).toBe("startFailed");
  });
});
