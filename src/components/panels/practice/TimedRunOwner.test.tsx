import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { boardLayoutFamily } from "@/state/layoutStorage";
import {
  closingTabsAtom,
  activeTabAtom,
  disposeTabAtoms,
  practiceRunRequestFamily,
  practiceRunSummaryFamily,
  practiceSegmentGateFamily,
  practiceSegmentProgressAtom,
  practiceSessionEndAtom,
  tabFamily,
  tabsAtom,
  timedRunAtom,
  timedRunLaunchAtom,
  timedRunWeightsAtom,
  type TimedRunLaunch,
} from "@/state/atoms";
import type { FileMetadata } from "@/components/files/file";
import { removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
import { tabStorage } from "@/state/store/tabStorage";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import TimedRunOwner, { TIMED_RUN_GATE_WAIT_MS } from "./TimedRunOwner";

const harness = vi.hoisted(() => ({
  store: null as ReturnType<typeof createStore> | null,
  liveSubs: 0,
  openFile: vi.fn(),
  closeTab: vi.fn<(tabId: string | null, discard?: boolean) => Promise<void>>(
    async () => undefined,
  ),
  dirty: new Map<string, boolean>(),
  treeStatus: new Map<string, "available" | "not-read" | "unreadable" | "unavailable">(),
  notify: vi.fn(),
}));

const recording = vi.hoisted(() => ({ end: vi.fn(), auto: vi.fn() }));
vi.mock("@/utils/coach/practiceSessionRecorder", () => ({
  MAX_RECORDED_MOVES: 10,
  practiceSessionRecorder: { end: recording.end },
}));
vi.mock("@/utils/coach/practiceFeedback", () => ({
  autoBoardPracticeFeedback: recording.auto,
}));
vi.mock("@/utils/openFile", () => ({
  openFile: (...args: unknown[]) => harness.openFile(...args),
}));
vi.mock("@/state/store/tree", () => ({
  getCachedTreeStore: (tabId: string) =>
    harness.dirty.has(tabId)
      ? { getState: () => ({ dirty: harness.dirty.get(tabId) }) }
      : undefined,
}));
vi.mock("@/components/tabs/TabCommands", () => ({
  useTabCommands: () => ({
    closeTab: harness.closeTab,
    selectTab: (tabId: string) => {
      const current = harness.store;
      if (!current) return;
      if (!current.get(tabsAtom).some((tab) => tab.value === tabId)) return;
      current.set(activeTabAtom, tabId);
    },
    tabs: [],
    activeTab: null,
    showTab: vi.fn(),
    duplicateTab: vi.fn(),
    renameTab: vi.fn(),
    reorderTabs: vi.fn(),
    newTab: vi.fn(),
    pageTabs: [],
    showPageTab: vi.fn(),
    closePageTab: vi.fn(),
  }),
}));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: harness.notify },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStore>;

function metadata(id: string): FileMetadata {
  return {
    type: "file",
    handle: { kind: "fileWorkspace", id: { id } },
    name: `${id}.pgn`,
    numGames: 1,
    metadata: { type: "repertoire", tags: [] },
    lastModified: 0,
  };
}

function dueCandidate(fileId: string, positionKey: string, weight = 0.4) {
  return {
    file: fileWorkspaceKey(metadata(fileId).handle),
    game: 0,
    positionKey,
    kind: "due" as const,
    weight,
    dueAt: Date.now() - 1000,
    treeIndex: 0,
  };
}

function launch(partial: Partial<TimedRunLaunch> = {}): TimedRunLaunch {
  return {
    id: "run-1",
    deadline: Date.now() + 30 * 60 * 1000,
    startedAt: Date.now(),
    newTabId: "home",
    candidates: [dueCandidate("a", "a1", 0.4), dueCandidate("b", "b1", 0.2)],
    chapters: [
      { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
      { file: fileWorkspaceKey(metadata("b").handle), game: 0, metadata: metadata("b") },
    ],
    ...partial,
  };
}

function fileTab(id: string, fileId: string, game = 0) {
  return {
    value: id,
    name: fileId,
    type: "analysis" as const,
    gameOrigin: {
      kind: "file" as const,
      file: metadata(fileId),
      gameNumber: game,
    },
  };
}

function homeTab() {
  return {
    value: "home",
    name: "Home",
    type: "new" as const,
    gameOrigin: { kind: "none" as const },
  };
}

async function renderOwner() {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <TimedRunOwner />
      </Provider>,
    ),
  );
}

function admitOpenedTab(
  tabId: string,
  fileId: string,
  tabs: Array<ReturnType<typeof fileTab> | ReturnType<typeof homeTab>> = [],
) {
  const admitted = fileTab(tabId, fileId);
  store.set(tabsAtom, [admitted, ...tabs]);
  store.set(activeTabAtom, tabId);
  store.set(tabFamily(tabId), "practice");
  store.set(practiceSegmentGateFamily(tabId), { synced: true, status: "ready" });
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function endSegment(
  tabId: string,
  reason: "queue-exhausted" | "deadline" | "stop",
  correct = 1,
) {
  const request = store.get(practiceRunRequestFamily(tabId));
  expect(request).toBeTruthy();
  await act(async () => {
    store.set(practiceSessionEndAtom, {
      runId: request!.runId,
      segmentId: request!.segmentId,
      reason,
      correct,
      incorrect: 0,
    });
  });
  await flush();
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const tabId of [
    "tab-a",
    "tab-b",
    "tab-c",
    "tab-blocked",
    "existing-a",
    "tab-missing-gate",
    "tab-unreadable",
    "tab-unavailable",
    "tab-conflict",
  ]) {
    removeFileFreshness(tabId);
  }
  harness.dirty.clear();
  harness.treeStatus.clear();
  harness.liveSubs = 0;
  harness.openFile.mockReset();
  harness.closeTab.mockReset().mockResolvedValue(undefined);
  harness.notify.mockReset();
  vi.spyOn(tabStorage, "getStatus").mockImplementation((tabId: string) => {
    const kind = harness.treeStatus.get(tabId) ?? "available";
    if (kind === "unreadable") return { kind: "unreadable", rawValue: "" };
    if (kind === "unavailable") return { kind: "unavailable", error: new Error("unavailable") };
    if (kind === "not-read") return { kind: "not-read" };
    return { kind: "available" };
  });
  store = createStore();
  harness.store = store;
  const originalSub = store.sub.bind(store);
  store.sub = ((atom, listener) => {
    harness.liveSubs += 1;
    const unsub = originalSub(atom, listener);
    return () => {
      harness.liveSubs -= 1;
      unsub();
    };
  }) as typeof store.sub;
  store.set(tabsAtom, [homeTab()]);
  store.set(activeTabAtom, "home");
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  harness.store = null;
  vi.restoreAllMocks();
});

test("advances to the next chapter after queue exhaustion and skips a failed open without selecting it again", async () => {
  const fileA = fileWorkspaceKey(metadata("a").handle);
  const fileB = fileWorkspaceKey(metadata("b").handle);
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    if (!file.name.startsWith("a")) return null;
    admitOpenedTab("tab-a", "a");
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  expect(harness.openFile).toHaveBeenCalledTimes(1);
  expect(harness.openFile.mock.calls[0]?.[0]).toMatchObject({ name: "a.pgn" });
  // openFile selects Practice (and shows a hidden tab strip) in the run's own store.
  expect(harness.openFile.mock.calls[0]?.[2]).toMatchObject({ panel: "practice", store });
  await endSegment("tab-a", "queue-exhausted", 1);
  expect(harness.notify).toHaveBeenCalledTimes(1);
  expect(harness.notify.mock.calls[0]?.[0]).toMatchObject({
    message: "Board.Practice.SegmentSkipped",
  });
  expect(harness.openFile).toHaveBeenCalledTimes(2);
  expect(harness.openFile.mock.calls[1]?.[0]).toMatchObject({ name: "b.pgn" });
  const run = store.get(timedRunAtom);
  expect(run?.phase).toBe("finished");
  expect(run?.candidates.some((candidate) => candidate.file === fileB)).toBe(false);
  expect(run?.candidates.some((candidate) => candidate.file === fileA)).toBe(false);
  expect(store.get(practiceRunSummaryFamily("tab-a"))).toEqual({
    positions: 1,
    correct: 1,
    incorrect: 0,
    elapsedMs: expect.any(Number),
    sessionId: run?.id,
  });
  // f-20261212-03: the run is one stored session; its finish ends it and may start the feedback.
  expect(recording.end).toHaveBeenCalledWith(run?.id);
  expect(recording.auto).toHaveBeenCalledWith(store, "tab-a", run?.id, expect.any(Function));
});

/** Three one-card files a, b and c without weights. */
function unweightedLaunch(): TimedRunLaunch {
  const unseen = (fileId: string, treeIndex: number) => ({
    ...dueCandidate(fileId, `${fileId}1`),
    kind: "unseen" as const,
    weight: undefined,
    treeIndex,
  });
  return launch({
    candidates: [unseen("a", 0), unseen("b", 1), unseen("c", 2)],
    chapters: ["a", "b", "c"].map((id) => ({
      file: fileWorkspaceKey(metadata(id).handle),
      game: 0,
      metadata: metadata(id),
    })),
  });
}

test("a chapter open in two tabs is trained in the one on screen", async () => {
  await renderOwner();
  await act(async () => {
    admitOpenedTab("second", "a");
    admitOpenedTab("first", "a", [fileTab("second", "a")]);
    store.set(activeTabAtom, "second");
  });
  await act(async () => store.set(timedRunLaunchAtom, { ...launch(), newTabId: null }));
  await flush();
  expect(harness.openFile).not.toHaveBeenCalled();
  expect(store.get(timedRunAtom)?.currentSegment?.tabId).toBe("second");
  expect(store.get(activeTabAtom)).toBe("second");
});

test("a chapter tab that is closing is not trained in", async () => {
  await renderOwner();
  await act(async () => {
    admitOpenedTab("second", "a");
    admitOpenedTab("first", "a", [fileTab("second", "a"), homeTab()]);
    store.set(activeTabAtom, "home");
    store.set(closingTabsAtom, new Set(["first"]));
  });
  await act(async () => store.set(timedRunLaunchAtom, launch()));
  await flush();
  expect(store.get(timedRunAtom)?.currentSegment?.tabId).toBe("second");
});

/** c is the most played. */
function countedWeights(launchId: string) {
  const weightOf = { a: 0.1, b: 0.2, c: 0.9 };
  return {
    launchId,
    files: [],
    weights: new Map(
      Object.entries(weightOf).map(([id, weight]) => [
        fileWorkspaceKey(metadata(id).handle),
        new Map([[`${id}1`, weight]]),
      ]),
    ),
  };
}

function openEveryFile() {
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    const id = file.name[0];
    admitOpenedTab(`tab-${id}`, id);
    return `tab-${id}`;
  });
}

const openedFiles = () => harness.openFile.mock.calls.map((call) => (call[0] as FileMetadata).name);

test("weights counted during a segment leave it alone and order the next one", async () => {
  openEveryFile();
  await renderOwner();
  await act(async () => store.set(timedRunLaunchAtom, unweightedLaunch()));
  await flush();
  const request = store.get(practiceRunRequestFamily("tab-a"));
  expect(request?.positionKeys).toEqual(["a1"]);
  await act(async () => store.set(timedRunWeightsAtom, countedWeights("run-1")));
  await flush();
  expect(store.get(practiceRunRequestFamily("tab-a"))).toBe(request);

  await endSegment("tab-a", "queue-exhausted");
  expect(openedFiles()).toEqual(["a.pgn", "c.pgn"]);
  // c went ahead of b, which follows.
  await endSegment("tab-c", "queue-exhausted");
  await endSegment("tab-b", "queue-exhausted");
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
  expect(openedFiles()).toEqual(["a.pgn", "c.pgn", "b.pgn"]);
});

test("a skipped file's other cards do not come back with the counted weights", async () => {
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    const id = file.name[0];
    if (id === "a") return null;
    admitOpenedTab(`tab-${id}`, id);
    return `tab-${id}`;
  });
  const base = unweightedLaunch();
  // a's second new card comes last (any tier after the new cards' own) and is the most played of all.
  const second = { ...base.candidates[0], positionKey: "a2", treeIndex: 3, tier: 3 };
  const weighing = countedWeights("run-1");
  weighing.weights.set(base.candidates[0].file, new Map([["a2", 1]]));
  await renderOwner();
  await act(async () =>
    store.set(timedRunLaunchAtom, { ...base, candidates: [...base.candidates, second] }),
  );
  await flush();
  await act(async () => store.set(timedRunWeightsAtom, weighing));
  await endSegment("tab-b", "queue-exhausted");
  await endSegment("tab-c", "queue-exhausted");
  expect(openedFiles()).toEqual(["a.pgn", "b.pgn", "c.pgn"]);
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
});

test("the run keeps the opponent's move orders its launch carries", async () => {
  openEveryFile();
  await renderOwner();
  const transpositions = {
    opponent: "Poysti",
    orders: new Map([["a1", { moves: ["c4", "f5", "g3"], startHalfMoves: 0 }]]),
  };
  await act(async () => store.set(timedRunLaunchAtom, launch({ transpositions })));
  await flush();
  expect(store.get(timedRunAtom)?.transpositions).toBe(transpositions);
});

test("another run's weights do not order this one", async () => {
  openEveryFile();
  store.set(timedRunWeightsAtom, countedWeights("an-earlier-run"));
  await renderOwner();
  await act(async () => store.set(timedRunLaunchAtom, unweightedLaunch()));
  await flush();
  await endSegment("tab-a", "queue-exhausted");
  expect(openedFiles()).toEqual(["a.pgn", "b.pgn"]);
});

test("a tree segment opens the file without a game number and reuses its open tree tab (C6)", async () => {
  const fileA = fileWorkspaceKey(metadata("a").handle);
  const treeTab = {
    value: "tab-a",
    name: "a",
    type: "analysis" as const,
    gameOrigin: { kind: "repertoireTree" as const, file: metadata("a") },
  };
  harness.openFile.mockImplementation(async () => {
    store.set(tabsAtom, [treeTab, homeTab()]);
    store.set(activeTabAtom, "tab-a");
    store.set(tabFamily("tab-a"), "practice");
    store.set(practiceSegmentGateFamily("tab-a"), { synced: true, status: "ready" });
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [
          { ...dueCandidate("a", "a1"), game: "tree", answers: ["e5"] },
          { ...dueCandidate("a", "a2", 0.2), game: "tree" },
        ],
        chapters: [{ file: fileA, game: "tree", metadata: metadata("a") }],
      }),
    );
  });
  await flush();
  expect(harness.openFile).toHaveBeenCalledOnce();
  expect(harness.openFile.mock.calls[0]?.[2]).not.toHaveProperty("gameNumber");
  expect(store.get(timedRunAtom)?.currentSegment).toMatchObject({ game: "tree", tabId: "tab-a" });
  // The replies a preparation asks go along; a card without any has none.
  expect(store.get(practiceRunRequestFamily("tab-a"))).toMatchObject({
    positionKeys: ["a1", "a2"],
    answers: new Map([["a1", ["e5"]]]),
  });

  // The next tree segment of the file finds that tab open and trains there; one being closed is
  // not reused (checked at the end).
  await endSegment("tab-a", "stop");
  harness.openFile.mockClear();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        id: "run-2",
        candidates: [{ ...dueCandidate("a", "a3"), game: "tree" }],
        chapters: [{ file: fileA, game: "tree", metadata: metadata("a") }],
      }),
    );
  });
  await flush();
  expect(harness.openFile).not.toHaveBeenCalled();
  expect(store.get(practiceRunRequestFamily("tab-a"))?.positionKeys).toEqual(["a3"]);
  expect(store.get(practiceRunRequestFamily("tab-a"))).not.toHaveProperty("answers");

  await endSegment("tab-a", "stop");
  store.set(closingTabsAtom, new Set(["tab-a"]));
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        id: "run-3",
        candidates: [{ ...dueCandidate("a", "a4"), game: "tree" }],
        chapters: [{ file: fileA, game: "tree", metadata: metadata("a") }],
      }),
    );
  });
  await flush();
  expect(harness.openFile).toHaveBeenCalledOnce();
});

test("Stop cancels the run", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-a", "a");
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  await endSegment("tab-a", "stop", 0);
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
});

test("leaving the tab while a segment is waiting cancels the run", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-a", "a", [fileTab("other", "z")]);
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  expect(store.get(practiceRunRequestFamily("tab-a"))).toBeTruthy();
  await act(async () => {
    store.set(activeTabAtom, "other");
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
});

test("reuses an already-open chapter tab without cancelling", async () => {
  const fileA = fileWorkspaceKey(metadata("a").handle);
  const existing = fileTab("existing-a", "a");
  store.set(tabsAtom, [homeTab(), existing, fileTab("foreign", "z")]);
  store.set(activeTabAtom, "home");
  store.set(tabFamily("existing-a"), "info");
  store.set(boardLayoutFamily("repertoire"), (prev) => ({ ...prev, tabsHidden: true }));
  store.set(practiceSegmentGateFamily("existing-a"), { synced: true, status: "ready" });
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [{ file: fileA, game: 0, metadata: metadata("a") }],
      }),
    );
  });
  await flush();
  expect(harness.openFile).not.toHaveBeenCalled();
  expect(store.get(activeTabAtom)).toBe("existing-a");
  expect(store.get(tabFamily("existing-a"))).toBe("practice");
  expect(store.get(boardLayoutFamily("repertoire")).tabsHidden).toBe(false);
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(practiceRunRequestFamily("existing-a"))).toBeTruthy();
});

test("a two-segment run closes the previous clean run-opened tab and keeps dirty or foreign tabs", async () => {
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    if (file.name.startsWith("a")) {
      admitOpenedTab("tab-a", "a", [fileTab("foreign", "z")]);
      return "tab-a";
    }
    admitOpenedTab("tab-b", "b", [fileTab("tab-a", "a"), fileTab("foreign", "z")]);
    return "tab-b";
  });
  await renderOwner();
  const baseline = harness.liveSubs;
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  const duringFirst = harness.liveSubs;
  await endSegment("tab-a", "queue-exhausted", 1);
  expect(harness.closeTab).toHaveBeenCalledWith("tab-a");
  expect(harness.closeTab).not.toHaveBeenCalledWith("foreign");
  expect(harness.liveSubs).toBeLessThanOrEqual(duringFirst);
  await endSegment("tab-b", "queue-exhausted", 1);
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
  expect(store.get(practiceRunSummaryFamily("tab-b"))).toMatchObject({
    positions: 2,
    correct: 2,
  });
  expect(harness.liveSubs).toBe(baseline);

  harness.closeTab.mockClear();
  harness.dirty.set("tab-a", true);
  store.set(timedRunAtom, null);
  store.set(timedRunLaunchAtom, null);
  store.set(practiceSessionEndAtom, null);
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    if (file.name.startsWith("a")) {
      admitOpenedTab("tab-a", "a");
      return "tab-a";
    }
    admitOpenedTab("tab-b", "b", [fileTab("tab-a", "a")]);
    return "tab-b";
  });
  await act(async () => {
    store.set(timedRunLaunchAtom, launch({ id: "run-dirty" }));
  });
  await flush();
  await endSegment("tab-a", "queue-exhausted", 1);
  expect(harness.closeTab).not.toHaveBeenCalled();
});

test("a run-opened tab reused by a later segment is still closed later", async () => {
  const fileA = fileWorkspaceKey(metadata("a").handle);
  const fileB = fileWorkspaceKey(metadata("b").handle);
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    if (file.name.startsWith("a")) {
      admitOpenedTab("tab-a", "a");
      return "tab-a";
    }
    admitOpenedTab("tab-b", "b", [fileTab("tab-a", "a")]);
    return "tab-b";
  });
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        deadline: Date.now() + 15_000,
        candidates: [
          { ...dueCandidate("a", "a1", 0.9), treeIndex: 0 },
          { ...dueCandidate("a", "a2", 0.8), treeIndex: 1 },
          { ...dueCandidate("b", "b1", 0.1), treeIndex: 0 },
        ],
        chapters: [
          { file: fileA, game: 0, metadata: metadata("a") },
          { file: fileB, game: 0, metadata: metadata("b") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.openFile).toHaveBeenCalledTimes(1);
  await endSegment("tab-a", "queue-exhausted", 1);
  expect(harness.openFile).toHaveBeenCalledTimes(1);
  expect(store.get(practiceRunRequestFamily("tab-a"))).toBeTruthy();
  expect(harness.closeTab).not.toHaveBeenCalled();
  expect(store.get(timedRunAtom)?.openedTabIds).toContain("tab-a");
  await endSegment("tab-a", "queue-exhausted", 1);
  expect(harness.openFile).toHaveBeenCalledTimes(2);
  expect(harness.closeTab).toHaveBeenCalledWith("tab-a");
});

test("cancel while opening aborts the open and creates no tab", async () => {
  store.set(tabsAtom, [homeTab(), fileTab("other", "z")]);
  store.set(activeTabAtom, "home");
  harness.openFile.mockImplementation(
    (_file: FileMetadata, _setTabs: unknown, options?: { signal?: AbortSignal }) =>
      new Promise((resolve) => {
        const signal = options?.signal;
        if (!signal) return;
        if (signal.aborted) {
          resolve(null);
          return;
        }
        signal.addEventListener("abort", () => resolve(null), { once: true });
      }),
  );
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.openFile).toHaveBeenCalled();
  await act(async () => {
    store.set(activeTabAtom, "other");
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["home", "other"]);
  expect(harness.openFile.mock.calls[0]?.[2]).toMatchObject({
    signal: expect.objectContaining({ aborted: true }),
  });
});

test("closing the run tab cancels the run", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-a", "a");
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  await act(async () => {
    store.set(tabsAtom, [homeTab()]);
    store.set(activeTabAtom, "home");
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
});

test("leaving Practice or Train cancels the run", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-a", "a");
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  await act(async () => {
    store.set(tabFamily("tab-a"), "info");
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");

  store.set(timedRunAtom, null);
  store.set(practiceSessionEndAtom, null);
  await act(async () => {
    store.set(timedRunLaunchAtom, launch({ id: "run-subtab" }));
  });
  await flush();
  await act(async () => {
    store.set(tabFamily("tab-a"), "repertoire");
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
});

test("a read-failed or write-blocked gate skips the chapter once", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-a", "a");
    store.set(practiceSegmentGateFamily("tab-a"), { synced: true, status: "read-failed" });
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.notify).toHaveBeenCalledTimes(1);
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
  expect(store.get(practiceRunRequestFamily("tab-a"))).toBeNull();

  harness.notify.mockClear();
  store.set(timedRunAtom, null);
  store.set(timedRunLaunchAtom, null);
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-blocked", "a");
    store.set(practiceSegmentGateFamily("tab-blocked"), {
      synced: true,
      status: "write-blocked",
    });
    return "tab-blocked";
  });
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        id: "run-write-blocked",
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.notify).toHaveBeenCalledTimes(1);
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
});

test("an unavailable file-freshness surface skips the chapter", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-a", "a");
    store.set(practiceSegmentGateFamily("tab-a"), null);
    setFileFreshness("tab-a", "unavailable");
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.notify).toHaveBeenCalledTimes(1);
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
});

test("a missing gate bound skips the chapter", async () => {
  vi.useFakeTimers();
  try {
    harness.openFile.mockImplementation(async () => {
      store.set(tabsAtom, [fileTab("tab-missing-gate", "a")]);
      store.set(activeTabAtom, "tab-missing-gate");
      store.set(tabFamily("tab-missing-gate"), "practice");
      return "tab-missing-gate";
    });
    await renderOwner();
    await act(async () => {
      store.set(
        timedRunLaunchAtom,
        launch({
          candidates: [dueCandidate("a", "a1")],
          chapters: [
            { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
          ],
        }),
      );
    });
    await flush();
    expect(store.get(timedRunAtom)?.phase).toBe("running");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TIMED_RUN_GATE_WAIT_MS);
    });
    await flush();
    expect(harness.notify).toHaveBeenCalledTimes(1);
    expect(store.get(timedRunAtom)?.phase).toBe("finished");
  } finally {
    vi.useRealTimers();
  }
});

test("a stale driver of run 1 cannot cancel or overwrite run 2", async () => {
  let releaseFirst: ((value: string | null) => void) | undefined;
  harness.openFile.mockImplementation(
    async (file: FileMetadata, _setTabs, options?: { signal?: AbortSignal }) => {
      if (file.name.startsWith("a")) {
        return await new Promise<string | null>((resolve) => {
          releaseFirst = resolve;
          options?.signal?.addEventListener("abort", () => resolve(null), { once: true });
        });
      }
      admitOpenedTab("tab-b", "b");
      return "tab-b";
    },
  );
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        id: "run-1",
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        id: "run-2",
        candidates: [dueCandidate("b", "b1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("b").handle), game: 0, metadata: metadata("b") },
        ],
      }),
    );
  });
  await flush();
  expect(store.get(timedRunAtom)?.id).toBe("run-2");
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  await act(async () => {
    releaseFirst?.(null);
  });
  await flush();
  expect(store.get(timedRunAtom)?.id).toBe("run-2");
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(practiceRunRequestFamily("tab-b"))).toBeTruthy();
});

test("a stale session end for another run is ignored", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-a", "a");
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  await act(async () => {
    store.set(practiceSessionEndAtom, {
      runId: "other-run",
      segmentId: "other-seg",
      reason: "stop",
      correct: 9,
      incorrect: 9,
    });
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(practiceRunSummaryFamily("tab-a"))).toBeNull();
});

test("a skip after answers still puts the summary on the last segment tab", async () => {
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    if (!file.name.startsWith("a")) return null;
    admitOpenedTab("tab-a", "a");
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  await endSegment("tab-a", "queue-exhausted", 1);
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
  expect(store.get(practiceRunSummaryFamily("tab-a"))).toMatchObject({
    positions: 1,
    correct: 1,
  });
});

test("cancel while opening after answers still puts the summary on the last segment tab", async () => {
  store.set(tabsAtom, [homeTab(), fileTab("other", "z")]);
  store.set(activeTabAtom, "home");
  harness.openFile.mockImplementation(
    async (file: FileMetadata, _setTabs: unknown, options?: { signal?: AbortSignal }) => {
      if (file.name.startsWith("a")) {
        admitOpenedTab("tab-a", "a", [fileTab("other", "z")]);
        return "tab-a";
      }
      return await new Promise<string | null>((resolve) => {
        options?.signal?.addEventListener("abort", () => resolve(null), { once: true });
      });
    },
  );
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  await endSegment("tab-a", "queue-exhausted", 1);
  expect(harness.openFile).toHaveBeenCalledTimes(2);
  await act(async () => {
    store.set(activeTabAtom, "other");
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
  const run = store.get(timedRunAtom);
  expect(store.get(practiceRunSummaryFamily("tab-a"))).toMatchObject({
    positions: 1,
    correct: 1,
    sessionId: run?.id,
  });
  // f-20261212-03: a cancelled run ends its stored session but never starts the feedback itself.
  expect(recording.end).toHaveBeenCalledWith(run?.id);
  expect(recording.auto).not.toHaveBeenCalled();
});

/** The running segment's answers so far, as the practice session leaves them at each answer. */
async function answerSoFar(tabId: string, correct: number, incorrect: number) {
  const request = store.get(practiceRunRequestFamily(tabId))!;
  await act(async () => {
    store.set(practiceSegmentProgressAtom, {
      runId: request.runId,
      segmentId: request.segmentId,
      correct,
      incorrect,
    });
  });
}

async function startRun(tabs: ReturnType<typeof fileTab>[] = []) {
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    const id = file.name.startsWith("a") ? "a" : "b";
    admitOpenedTab(`tab-${id}`, id, tabs);
    return `tab-${id}`;
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
}

test.each(["another tab", "another panel", "unmount"])(
  "leaving a run by %s counts the answers of the running segment",
  async (way) => {
    await startRun([fileTab("other", "z")]);
    await answerSoFar("tab-a", 18, 2);
    await act(async () => {
      if (way === "another tab") store.set(activeTabAtom, "other");
      else if (way === "another panel") store.set(tabFamily("tab-a"), "info");
      else root.unmount();
    });
    await flush();
    expect(store.get(timedRunAtom)).toMatchObject({
      phase: "cancelled",
      correct: 18,
      incorrect: 2,
    });
    expect(store.get(practiceRunSummaryFamily("tab-a"))).toMatchObject({
      positions: 20,
      correct: 18,
      incorrect: 2,
    });
    expect(store.get(practiceRunRequestFamily("tab-a"))).toBeNull();
  },
);

test("a run left in its second segment adds that segment's answers to the first one's", async () => {
  await startRun([fileTab("other", "z")]);
  await answerSoFar("tab-a", 3, 1);
  const first = store.get(practiceRunRequestFamily("tab-a"))!;
  await act(async () => {
    store.set(practiceSessionEndAtom, {
      runId: first.runId,
      segmentId: first.segmentId,
      reason: "queue-exhausted",
      correct: 3,
      incorrect: 1,
    });
  });
  await flush();
  await answerSoFar("tab-b", 18, 2);
  await act(async () => store.set(activeTabAtom, "other"));
  await flush();
  expect(store.get(practiceRunSummaryFamily("tab-b"))).toMatchObject({
    positions: 24,
    correct: 21,
    incorrect: 3,
  });
});

test.each([
  ["another run", { runId: "run-old" }],
  ["another segment", { segmentId: "seg-old" }],
])("leaving a run does not count the answers of %s", async (_name, other) => {
  await startRun([fileTab("other", "z")]);
  const request = store.get(practiceRunRequestFamily("tab-a"))!;
  store.set(practiceSegmentProgressAtom, {
    runId: request.runId,
    segmentId: request.segmentId,
    correct: 9,
    incorrect: 1,
    ...other,
  });
  await act(async () => store.set(activeTabAtom, "other"));
  await flush();
  expect(store.get(timedRunAtom)).toMatchObject({ phase: "cancelled", correct: 0, incorrect: 0 });
  expect(store.get(practiceRunSummaryFamily("tab-a"))).toBeNull();
});

test("Stop counts a segment once", async () => {
  await startRun();
  await answerSoFar("tab-a", 5, 0);
  await endSegment("tab-a", "stop", 5);
  expect(store.get(practiceRunSummaryFamily("tab-a"))).toMatchObject({ positions: 5, correct: 5 });
});

test("closing the run's tab writes nothing to that tab", async () => {
  await startRun([fileTab("other", "z")]);
  await answerSoFar("tab-a", 2, 0);
  await act(async () => {
    store.set(tabsAtom, [fileTab("other", "z")]);
    disposeTabAtoms("tab-a");
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
  const kept = [practiceRunSummaryFamily, practiceRunRequestFamily].map((family) =>
    [...family.getParams()].includes("tab-a"),
  );
  expect(kept).toEqual([false, false]);
});

function hangUntilAbort(signal?: AbortSignal) {
  return new Promise<string | null>((resolve) => {
    if (!signal) return;
    if (signal.aborted) {
      resolve(null);
      return;
    }
    signal.addEventListener("abort", () => resolve(null), { once: true });
  });
}

function openFileOwnerId(call: unknown[] | undefined) {
  return (call?.[2] as { ownerId?: string } | undefined)?.ownerId;
}

function installRemovingCloseTabMock() {
  harness.closeTab.mockImplementation(async (tabId: string | null) => {
    if (!tabId) return;
    const current = store.get(tabsAtom);
    const index = current.findIndex((tab) => tab.value === tabId);
    if (index === -1) return;
    const remaining = current.filter((tab) => tab.value !== tabId);
    store.set(tabsAtom, remaining);
    if (store.get(activeTabAtom) === tabId) {
      store.set(activeTabAtom, remaining[index]?.value ?? remaining[index - 1]?.value ?? null);
    }
  });
}

test("consumes the unused launch New Tab after reusing an already-open first chapter and keeps neighbor tabs", async () => {
  const fileA = fileWorkspaceKey(metadata("a").handle);
  const existing = fileTab("existing-a", "a");
  const neighbor = fileTab("neighbor", "z");
  store.set(tabsAtom, [homeTab(), existing, neighbor]);
  store.set(activeTabAtom, "home");
  store.set(tabFamily("existing-a"), "info");
  store.set(practiceSegmentGateFamily("existing-a"), { synced: true, status: "ready" });
  installRemovingCloseTabMock();
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [{ file: fileA, game: 0, metadata: metadata("a") }],
      }),
    );
  });
  await flush();
  expect(harness.openFile).not.toHaveBeenCalled();
  expect(harness.closeTab).toHaveBeenCalledTimes(1);
  expect(harness.closeTab).toHaveBeenCalledWith("home");
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["existing-a", "neighbor"]);
  expect(store.get(activeTabAtom)).toBe("existing-a");
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(timedRunAtom)?.currentSegment?.status).toBe("active");
  expect(store.get(practiceRunRequestFamily("existing-a"))).toBeTruthy();
});

test("a rejected closeTab on the unused launch tab does not cancel the run or skip the first segment", async () => {
  const fileA = fileWorkspaceKey(metadata("a").handle);
  const existing = fileTab("existing-a", "a");
  store.set(tabsAtom, [homeTab(), existing]);
  store.set(activeTabAtom, "home");
  store.set(tabFamily("existing-a"), "info");
  store.set(practiceSegmentGateFamily("existing-a"), { synced: true, status: "ready" });
  harness.closeTab.mockRejectedValueOnce(new Error("close refused"));
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [{ file: fileA, game: 0, metadata: metadata("a") }],
      }),
    );
  });
  await flush();
  expect(harness.openFile).not.toHaveBeenCalled();
  expect(harness.closeTab).toHaveBeenCalledWith("home");
  expect(harness.notify).not.toHaveBeenCalled();
  expect(store.get(activeTabAtom)).toBe("existing-a");
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(timedRunAtom)?.currentSegment).toMatchObject({
    tabId: "existing-a",
    status: "active",
  });
  expect(store.get(practiceRunRequestFamily("existing-a"))).toBeTruthy();
});

test("an AbortError from closeTab on the unused launch tab cancels the run without activating the segment", async () => {
  const fileA = fileWorkspaceKey(metadata("a").handle);
  const existing = fileTab("existing-a", "a");
  store.set(tabsAtom, [homeTab(), existing]);
  store.set(activeTabAtom, "home");
  store.set(tabFamily("existing-a"), "info");
  store.set(practiceSegmentGateFamily("existing-a"), { synced: true, status: "ready" });
  harness.closeTab.mockRejectedValueOnce(new DOMException("Cancellation", "AbortError"));
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [{ file: fileA, game: 0, metadata: metadata("a") }],
      }),
    );
  });
  await flush();
  expect(harness.closeTab).toHaveBeenCalledWith("home");
  expect(harness.notify).not.toHaveBeenCalled();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
  expect(store.get(timedRunAtom)?.currentSegment?.status).not.toBe("active");
  expect(store.get(practiceRunRequestFamily("existing-a"))).toBeFalsy();
});

test("does not close the launch tab when it is no longer a new tab", async () => {
  const fileA = fileWorkspaceKey(metadata("a").handle);
  const existing = fileTab("existing-a", "a");
  store.set(tabsAtom, [{ ...homeTab(), type: "analysis" as const }, existing]);
  store.set(activeTabAtom, "home");
  store.set(tabFamily("existing-a"), "info");
  store.set(practiceSegmentGateFamily("existing-a"), { synced: true, status: "ready" });
  installRemovingCloseTabMock();
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [{ file: fileA, game: 0, metadata: metadata("a") }],
      }),
    );
  });
  await flush();
  expect(harness.openFile).not.toHaveBeenCalled();
  expect(harness.closeTab).not.toHaveBeenCalled();
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["home", "existing-a"]);
  expect(store.get(activeTabAtom)).toBe("existing-a");
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(timedRunAtom)?.currentSegment).toMatchObject({
    tabId: "existing-a",
    status: "active",
  });
});

test("does not close the launch tab when it is the first segment tab", async () => {
  const chapterMeta = metadata("a");
  const fileA = fileWorkspaceKey(chapterMeta.handle);
  store.set(tabsAtom, [
    {
      value: "home",
      name: chapterMeta.name,
      type: "new" as const,
      gameOrigin: {
        kind: "file" as const,
        file: chapterMeta,
        gameNumber: 0,
      },
    },
  ]);
  store.set(activeTabAtom, "home");
  store.set(tabFamily("home"), "info");
  store.set(practiceSegmentGateFamily("home"), { synced: true, status: "ready" });
  installRemovingCloseTabMock();
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [{ file: fileA, game: 0, metadata: chapterMeta }],
      }),
    );
  });
  await flush();
  expect(harness.openFile).not.toHaveBeenCalled();
  expect(harness.closeTab).not.toHaveBeenCalled();
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["home"]);
  expect(store.get(activeTabAtom)).toBe("home");
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(timedRunAtom)?.currentSegment).toMatchObject({
    tabId: "home",
    status: "active",
  });
});

test("opening the next chapter does not cancel while a reused chapter tab is still active", async () => {
  const existing = fileTab("existing-a", "a");
  store.set(tabsAtom, [homeTab(), existing]);
  store.set(activeTabAtom, "home");
  store.set(tabFamily("existing-a"), "info");
  store.set(practiceSegmentGateFamily("existing-a"), { synced: true, status: "ready" });
  installRemovingCloseTabMock();
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    admitOpenedTab("tab-b", "b", [existing]);
    expect(file.name).toBe("b.pgn");
    return "tab-b";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  expect(harness.openFile).not.toHaveBeenCalled();
  expect(store.get(activeTabAtom)).toBe("existing-a");
  expect(store.get(timedRunAtom)?.openedTabIds).toEqual([]);
  expect(harness.closeTab).toHaveBeenCalledTimes(1);
  expect(harness.closeTab).toHaveBeenCalledWith("home");
  await endSegment("existing-a", "queue-exhausted", 1);
  expect(harness.openFile).toHaveBeenCalledTimes(1);
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(practiceRunRequestFamily("tab-b"))).toBeTruthy();
  expect(harness.closeTab).toHaveBeenCalledTimes(1);
  expect(harness.closeTab).not.toHaveBeenCalledWith("existing-a");
});

test("first openFile replaces New Tab with ownerId and a later open appends without it", async () => {
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    if (file.name.startsWith("a")) {
      admitOpenedTab("tab-a", "a");
      return "tab-a";
    }
    admitOpenedTab("tab-b", "b", [fileTab("tab-a", "a")]);
    return "tab-b";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  expect(openFileOwnerId(harness.openFile.mock.calls[0])).toBe("home");
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(activeTabAtom)).toBe("tab-a");
  await endSegment("tab-a", "queue-exhausted", 1);
  expect(openFileOwnerId(harness.openFile.mock.calls[1])).toBeUndefined();
  expect(store.get(timedRunAtom)?.phase).toBe("running");
});

test("activating an unrelated present tab during openFile cancels and aborts the child", async () => {
  store.set(tabsAtom, [homeTab(), fileTab("other", "z")]);
  store.set(activeTabAtom, "home");
  harness.openFile.mockImplementation(
    (_file: FileMetadata, _setTabs: unknown, options?: { signal?: AbortSignal }) =>
      hangUntilAbort(options?.signal),
  );
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  await act(async () => {
    store.set(activeTabAtom, "other");
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
  expect(harness.openFile.mock.calls[0]?.[2]).toMatchObject({
    signal: expect.objectContaining({ aborted: true }),
  });
});

test("closing the origin tab during open leaves via the remaining neighbor", async () => {
  store.set(tabsAtom, [homeTab(), fileTab("other", "z")]);
  store.set(activeTabAtom, "home");
  harness.openFile.mockImplementation(
    (_file: FileMetadata, _setTabs: unknown, options?: { signal?: AbortSignal }) =>
      hangUntilAbort(options?.signal),
  );
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  await act(async () => {
    store.set(tabsAtom, [fileTab("other", "z")]);
    store.set(activeTabAtom, "other");
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["other"]);
});

test("closing the only New Tab during first load cancels and does not replace", async () => {
  store.set(tabsAtom, [homeTab()]);
  store.set(activeTabAtom, "home");
  harness.openFile.mockImplementation(
    (_file: FileMetadata, _setTabs: unknown, options?: { signal?: AbortSignal }) =>
      hangUntilAbort(options?.signal),
  );
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.openFile).toHaveBeenCalled();
  await act(async () => {
    store.set(tabsAtom, []);
    store.set(activeTabAtom, null);
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
  expect(store.get(tabsAtom)).toEqual([]);
  expect(store.get(activeTabAtom)).toBeNull();
  expect(harness.openFile.mock.calls[0]?.[2]).toMatchObject({
    signal: expect.objectContaining({ aborted: true }),
  });
});

test.each([
  {
    name: "Practice panel",
    leave: () => store.set(tabFamily("tab-a"), "info"),
  },
  {
    name: "Practice for the Repertoire panel",
    leave: () => store.set(tabFamily("tab-a"), "repertoire"),
  },
] as const)("leaving $name on the origin tab during a later load cancels", async ({ leave }) => {
  harness.openFile.mockImplementation(
    async (file: FileMetadata, _setTabs: unknown, options?: { signal?: AbortSignal }) => {
      if (file.name.startsWith("a")) {
        admitOpenedTab("tab-a", "a");
        return "tab-a";
      }
      return hangUntilAbort(options?.signal);
    },
  );
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  await endSegment("tab-a", "queue-exhausted", 1);
  expect(harness.openFile).toHaveBeenCalledTimes(2);
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  await act(async () => {
    leave();
  });
  await flush();
  expect(store.get(timedRunAtom)?.phase).toBe("cancelled");
  expect(harness.openFile.mock.calls[1]?.[2]).toMatchObject({
    signal: expect.objectContaining({ aborted: true }),
  });
});

test.each(["not-read", "unreadable", "unavailable"] as const)(
  "closePreviousIfOwned skips a %s previous tab and the run stays on the destination",
  async (status) => {
    harness.openFile.mockImplementation(async (file: FileMetadata) => {
      if (file.name.startsWith("a")) {
        admitOpenedTab("tab-a", "a");
        return "tab-a";
      }
      harness.treeStatus.set("tab-a", status);
      admitOpenedTab("tab-b", "b", [fileTab("tab-a", "a")]);
      return "tab-b";
    });
    await renderOwner();
    await act(async () => {
      store.set(timedRunLaunchAtom, launch());
    });
    await flush();
    await endSegment("tab-a", "queue-exhausted", 1);
    expect(harness.closeTab).not.toHaveBeenCalled();
    expect(store.get(timedRunAtom)?.phase).toBe("running");
    expect(store.get(activeTabAtom)).toBe("tab-b");
    expect(store.get(practiceRunRequestFamily("tab-b"))).toBeTruthy();
  },
);

test("closePreviousIfOwned never closes a tab the run did not open", async () => {
  const existing = fileTab("existing-a", "a");
  store.set(tabsAtom, [homeTab(), existing]);
  store.set(activeTabAtom, "home");
  store.set(tabFamily("existing-a"), "practice");
  store.set(practiceSegmentGateFamily("existing-a"), { synced: true, status: "ready" });
  installRemovingCloseTabMock();
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-b", "b", [existing]);
    return "tab-b";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch());
  });
  await flush();
  expect(harness.closeTab).toHaveBeenCalledTimes(1);
  expect(harness.closeTab).toHaveBeenCalledWith("home");
  await endSegment("existing-a", "queue-exhausted", 1);
  expect(harness.closeTab).toHaveBeenCalledTimes(1);
  expect(harness.closeTab).not.toHaveBeenCalledWith("existing-a");
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(store.get(practiceRunRequestFamily("tab-b"))).toBeTruthy();
});

test("a failed first open still passes ownerId newTabId to the next openFile", async () => {
  const fileC = fileWorkspaceKey(metadata("c").handle);
  let closeCallsBeforeB: unknown[][] = [];
  let homeTypeBeforeB: string | undefined;
  installRemovingCloseTabMock();
  harness.openFile.mockImplementation(async (file: FileMetadata) => {
    if (file.name.startsWith("a")) return null;
    if (file.name.startsWith("b")) {
      closeCallsBeforeB = [...harness.closeTab.mock.calls];
      homeTypeBeforeB = store.get(tabsAtom).find((tab) => tab.value === "home")?.type;
      admitOpenedTab("tab-b", "b", [homeTab(), fileTab("other", "z")]);
      return "tab-b";
    }
    admitOpenedTab("tab-c", "c", [homeTab(), fileTab("other", "z"), fileTab("tab-b", "b")]);
    return "tab-c";
  });
  store.set(tabsAtom, [homeTab(), fileTab("other", "z")]);
  store.set(activeTabAtom, "home");
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [
          dueCandidate("a", "a1", 0.4),
          dueCandidate("b", "b1", 0.2),
          dueCandidate("c", "c1", 0.1),
        ],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
          { file: fileWorkspaceKey(metadata("b").handle), game: 0, metadata: metadata("b") },
          { file: fileC, game: 0, metadata: metadata("c") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.openFile).toHaveBeenCalledTimes(2);
  expect(openFileOwnerId(harness.openFile.mock.calls[0])).toBe("home");
  expect(closeCallsBeforeB.some((args) => args[0] === "home")).toBe(false);
  expect(homeTypeBeforeB).toBe("new");
  expect(openFileOwnerId(harness.openFile.mock.calls[1])).toBe("home");
  expect(store.get(practiceRunRequestFamily("tab-b"))).toBeTruthy();
  await endSegment("tab-b", "queue-exhausted", 1);
  expect(harness.openFile).toHaveBeenCalledTimes(3);
  expect(openFileOwnerId(harness.openFile.mock.calls[2])).toBeUndefined();
});

test("an unreadable tree surface skips the chapter", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-unreadable", "a");
    store.set(practiceSegmentGateFamily("tab-unreadable"), null);
    harness.treeStatus.set("tab-unreadable", "unreadable");
    return "tab-unreadable";
  });
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.notify).toHaveBeenCalledTimes(1);
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
});

test("an unavailable tree surface skips the chapter", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-unavailable", "a");
    store.set(practiceSegmentGateFamily("tab-unavailable"), null);
    harness.treeStatus.set("tab-unavailable", "unavailable");
    return "tab-unavailable";
  });
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.notify).toHaveBeenCalledTimes(1);
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
});

test("a tab in conflict is skipped although its kept board has a ready gate", async () => {
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-conflict", "a");
    setFileFreshness("tab-conflict", "conflict");
    return "tab-conflict";
  });
  await renderOwner();
  await act(async () => {
    store.set(
      timedRunLaunchAtom,
      launch({
        candidates: [dueCandidate("a", "a1")],
        chapters: [
          { file: fileWorkspaceKey(metadata("a").handle), game: 0, metadata: metadata("a") },
        ],
      }),
    );
  });
  await flush();
  expect(harness.notify).toHaveBeenCalledTimes(1);
  expect(store.get(timedRunAtom)?.phase).toBe("finished");
});

test("a run started from a board opens its own tab and keeps the board's tab", async () => {
  installRemovingCloseTabMock();
  store.set(tabsAtom, [fileTab("board", "z")]);
  store.set(activeTabAtom, "board");
  store.set(tabFamily("board"), "practice");
  harness.openFile.mockImplementation(async () => {
    admitOpenedTab("tab-a", "a", [fileTab("board", "z")]);
    return "tab-a";
  });
  await renderOwner();
  await act(async () => {
    store.set(timedRunLaunchAtom, launch({ newTabId: null }));
  });
  await flush();
  expect(harness.openFile.mock.calls[0]?.[2]).toMatchObject({ ownerId: undefined });
  expect(store.get(timedRunAtom)?.currentSegment).toMatchObject({ tabId: "tab-a" });
  expect(store.get(timedRunAtom)?.phase).toBe("running");
  expect(harness.closeTab).not.toHaveBeenCalled();
});
