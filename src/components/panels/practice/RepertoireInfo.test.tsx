import { WorkspaceTabScope } from "@/state/tabScope";
import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act, useContext, useLayoutEffect } from "react";
import { useStore } from "zustand";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { buildDocument } from "@/state/repertoireDocument";
import { TreeStateProvider } from "@/components/common/TreeStateContext";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import { deferTreeView, releaseTreeView } from "@/state/deferredTreeView";
import { tabStorage } from "@/state/store/tabStorage";
import {
  activeTabAtom,
  confirmedRepliesAtom,
  coverageMinGamesAtom,
  deckAtomFamily,
  invisibleFamily,
  repertoireViewFamily,
  notationFocusFamily,
  practiceStartRequestFamily,
  tabFamily,
  referenceDbAtom,
  moveNotationTypeAtom,
  tabsAtom,
} from "@/state/atoms";
import { buildFromTree } from "@/components/files/opening";
import { createEmptyCard } from "ts-fsrs";
import { createNode, defaultTree, getBoardState, getNodeAtPath } from "@/utils/treeReducer";
import { parseUci } from "chessops";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { focusTokens } from "@/components/common/notationRows";
import type { Tab } from "@/utils/tabs";
import RepertoireInfo from "./RepertoireInfo";
import {
  removeFileFreshness,
  setFileFreshness,
  startFileRevisionPoll,
} from "@/state/fileFreshness";
import {
  heldReferenceStatistics,
  referenceStatisticsIdentity,
  resetReferenceStatisticsForTests,
  sendWaitingStatisticsForTests,
} from "@/state/referenceStatistics";
import { capabilityKey } from "@/utils/pathCapabilities";
import { treeFromLines } from "@/tests/treeFixtures";
import type { TreeCoverage } from "@/utils/repertoire";

const mocks = vi.hoisted(() => ({
  repertoireFileColor: vi.fn(async (): Promise<"white" | "black" | null> => null),
  searchPosition: vi.fn(),
  searchPositionsCounts: vi.fn(),
  notificationShow: vi.fn(),
  playSound: vi.fn(),
  collection: vi.fn<typeof import("@/platform/tauri").tauri.collectionForDatabase>(
    async () => null,
  ),
  placePracticeCards: { spy: null as null | ReturnType<typeof vi.fn> },
  /** `lineCardPositions`: each line's card positions for the Folders view. */
  lineCardPositions: { spy: null as null | ReturnType<typeof vi.fn> },
  /** `coverageOverTree`: the figures shown. */
  coverage: { spy: null as null | ReturnType<typeof vi.fn> },
  /** `coverageByPosition`: what they were computed from (side, threshold, the tree's moves). */
  byPosition: { spy: null as null | ReturnType<typeof vi.fn> },
  findNextGap: vi.fn(),
  openFile: vi.fn(),
  progress: {
    item: null as null | { progress: number; finished: boolean; phase?: "searchIndex" },
    ids: [] as (string | null | undefined)[],
    listeners: new Set<() => void>(),
    set(item: null | { progress: number; finished: boolean; phase?: "searchIndex" }) {
      this.item = item;
      for (const listener of this.listeners) listener();
    },
  },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    i18n: { language: "en-US" },
    t: (key: string, values?: { move?: string; after?: string }) =>
      values?.move === undefined
        ? key
        : `${key}(${[values.move, values.after].filter(Boolean).join("|")})`,
  }),
}));
vi.mock("@/components/files/repertoireColor", () => ({
  repertoireFileColor: mocks.repertoireFileColor,
  repertoireSharedColor: mocks.repertoireFileColor,
}));
vi.mock("@/utils/openFile", () => ({ openFile: mocks.openFile }));
vi.mock("@/utils/db", () => ({ searchPosition: mocks.searchPosition }));
vi.mock("@/utils/sound", () => ({ playSound: mocks.playSound }));
vi.mock("@/platform/native", async () => ({
  ...(await vi.importActual<typeof import("@/platform/native")>("@/platform/native")),
  platform: () => "linux",
}));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: new Proxy(actual.tauri, {
      get(target, property, receiver) {
        if (property === "searchPositionsCounts") return mocks.searchPositionsCounts;
        return property === "collectionForDatabase"
          ? mocks.collection
          : Reflect.get(target, property, receiver);
      },
    }),
  };
});
vi.mock("@/hooks/useProgress", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.progress.listeners.add(listener);
    return () => mocks.progress.listeners.delete(listener);
  };
  return {
    useProgress: (id: string | null | undefined) => {
      mocks.progress.ids.push(id);
      const item = useSyncExternalStore(subscribe, () => mocks.progress.item);
      return { item: id ? item : null };
    },
  };
});
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationShow },
}));
vi.mock("@/utils/repertoireCounts", async () => {
  const actual = await vi.importActual<typeof import("@/utils/repertoireCounts")>(
    "@/utils/repertoireCounts",
  );
  // A spy whose own implementation is the real function, so resetting mocks keeps it working.
  const spy = vi.fn(actual.placePracticeCards);
  mocks.placePracticeCards.spy = spy;
  return { ...actual, placePracticeCards: spy };
});
vi.mock("@/utils/repertoireFolders", async () => {
  const actual = await vi.importActual<typeof import("@/utils/repertoireFolders")>(
    "@/utils/repertoireFolders",
  );
  const spy = vi.fn(actual.lineCardPositions);
  mocks.lineCardPositions.spy = spy;
  return { ...actual, lineCardPositions: spy };
});
vi.mock("@/utils/repertoire", async () => {
  const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
  // Spies whose own implementation is the real function, so resetting mocks keeps them working.
  const coverage = vi.fn(actual.coverageOverTree);
  mocks.coverage.spy = coverage;
  const byPosition = vi.fn(actual.coverageByPosition);
  mocks.byPosition.spy = byPosition;
  return {
    ...actual,
    coverageOverTree: coverage,
    coverageByPosition: byPosition,
    findNextGap: mocks.findNextGap.mockImplementation(actual.findNextGap),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
Object.defineProperty(window, "ResizeObserver", {
  writable: true,
  value: ResizeObserverStub,
});

const askedRevisions = vi.hoisted(() => [] as unknown[]);
/** The document the panel reads in place of the file's, while a test sets one. */
const documentOverride = vi.hoisted(() => ({
  current: undefined as import("@/state/repertoireDocument").RepertoireDocument | undefined,
}));
vi.mock("./useRepertoireDocument", async (original) => {
  const actual = await original<typeof import("./useRepertoireDocument")>();
  return {
    ...actual,
    useTabRepertoireDocument: (
      ...args: Parameters<typeof actual.useTabRepertoireDocument>
    ): ReturnType<typeof actual.useTabRepertoireDocument> => {
      askedRevisions.push(args[3]);
      const document = actual.useTabRepertoireDocument(...args);
      return documentOverride.current ?? document;
    },
  };
});

vi.mock("./RepertoireGamesView", () => ({
  RepertoireGamesView: ({ file }: { file: { name: string } }) => (
    <div data-testid="games-view">{file.name}</div>
  ),
}));

const database = { id: { id: "reference" }, kind: "database" as const };
const readyReference: import("@/bindings").CollectionDescriptor = {
  id: "22222222-2222-4222-8222-222222222222",
  name: "Reference",
  file: { id: { id: "source" }, kind: "fileWorkspace" },
  database,
  status: "ready",
  generation: "ready-generation",
  omitted: 0,
  account: null,
  retiredDatabase: null,
  fetchSinceMs: null,
};

let root: Root;
let host: HTMLDivElement;
// jsdom has no scrollIntoView; the threshold's preset select scrolls its options.
const originalScroll = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(Element.prototype, "scrollIntoView", {
    configurable: true,
    value: vi.fn(),
  });
  mocks.collection.mockResolvedValue(null);
  resetReferenceStatisticsForTests();
  mocks.progress.item = null;
  mocks.progress.ids = [];
  localStorage.clear();
  sessionStorage.clear();
  mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
    fens.map((fen) => ({ fen, moves: [] })),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
  if (originalScroll) Object.defineProperty(Element.prototype, "scrollIntoView", originalScroll);
  else Reflect.deleteProperty(Element.prototype, "scrollIntoView");
});

function CaptureStore({
  onStore,
  children,
}: {
  onStore?: (store: TreeStore) => void;
  children: React.ReactNode;
}) {
  const store = useContext(TreeStateContext)!;
  onStore?.(store);
  return children;
}

async function renderRepertoireInfo(
  initial = defaultTree(),
  id = "repertoire-info-test",
  onStore?: (store: TreeStore) => void,
  onCommit?: () => void,
  gameOrigin: Tab["gameOrigin"] = { kind: "none" },
  deckPositions?: import("@/utils/practicePosition").Position[],
) {
  const store = createStore();
  // These tests read moves in English SAN; the notation setting has its own tests.
  store.set(moveNotationTypeAtom, "english");
  store.set(tabsAtom, [
    {
      name: "Repertoire",
      value: "tab",
      type: "analysis",
      gameOrigin,
    },
  ]);
  store.set(activeTabAtom, "tab");
  await act(async () => {
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <TreeStateProvider id={id} initial={initial}>
            <CaptureStore onStore={onStore}>
              <WorkspaceTabScope tabId="tab">
                <RepertoireInfo />
                <CoverageCommitProbe onCommit={onCommit} />
              </WorkspaceTabScope>
            </CaptureStore>
          </TreeStateProvider>
        </Provider>
      </MantineProvider>,
    );
    await Promise.resolve();
  });
  if (deckPositions) {
    // A board without a file has a ready, unwritten deck, mounted by the panel: seed its cards.
    await act(async () =>
      store.set(deckAtomFamily({ file: "", deck: "file" }), {
        positions: deckPositions,
        revision: 0,
        generation: 0,
        unappliedReviews: 0,
        orphansAcknowledged: true,
        status: "ready",
      }),
    );
  }
  await act(async () => store.set(referenceDbAtom, database));
  return store;
}

function CoverageCommitProbe({ onCommit }: { onCommit?: () => void }) {
  const store = useContext(TreeStateContext)!;
  const tree = useStore(store, (state) => state.root);
  const position = useStore(store, (state) => state.position);
  useLayoutEffect(() => onCommit?.(), [tree, position, onCommit]);
  return null;
}

type StatisticsCall = {
  fens: string[];
  operation: string;
  signal: AbortSignal | undefined;
  release: () => void;
  fail: (error: unknown) => void;
};

/**
 * Answers `searchPositionsCounts` from `replies` (board state → moves, each played in `games`
 * games). While held, a call waits for `release` or `fail`.
 */
function statisticsFixture(replies: Map<string, string[]>, games = 100) {
  const calls: StatisticsCall[] = [];
  let hold = false;
  mocks.searchPositionsCounts.mockImplementation(
    (_database: unknown, fens: string[], operation: string, options?: { signal?: AbortSignal }) =>
      new Promise((resolve, reject) => {
        const call: StatisticsCall = {
          fens,
          operation,
          signal: options?.signal,
          release: () =>
            resolve(
              fens.map((fen) => ({
                fen,
                moves: (replies.get(fen) ?? []).map((move) => ({
                  move,
                  white: games,
                  draw: 0,
                  black: 0,
                })),
              })),
            ),
          fail: reject,
        };
        // A cancelled call stays open until the test answers it, so a late reply reaches the
        // store's own guard.
        calls.push(call);
        if (!hold) call.release();
      }),
  );
  return {
    calls,
    hold: (value = true) => {
      hold = value;
    },
  };
}

/** 1.e4 e5 2.Nf3 with 1.d4 beside it, the cursor at the root; the database answers every move. */
async function realCoverageFixture() {
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  builder.getState().goToStart();
  builder.getState().makeMove({ payload: "d4", changePosition: false });
  builder.getState().save();
  const initial = builder.getState();

  const e4 = initial.root.children[0];
  const d4 = initial.root.children[1];
  const e5 = e4.children[0];
  const replies = new Map([
    [getBoardState(initial.root.fen), ["e4", "d4"]],
    [getBoardState(e4.fen), ["e5"]],
    [getBoardState(e5.fen), ["Nf3"]],
    [getBoardState(d4.fen), ["d5"]],
  ]);
  return { initial, replies, ...statisticsFixture(replies) };
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

/** Sends the positions an edit left waiting for quiet demands (the store's tests cover the wait). */
async function sendWaiting() {
  await act(async () => sendWaitingStatisticsForTests());
  await flush();
}

function moveRow(san: string) {
  const row = [...host.querySelectorAll("button")].find((button) =>
    [...button.querySelectorAll("p")].some((label) => label.textContent === `1. ${san}`),
  );
  expect(row).toBeDefined();
  return row!;
}

function renderedCoverage(san: string) {
  return moveRow(san)
    .querySelectorAll('[role="progressbar"]')
    .item(3)
    ?.getAttribute("aria-valuenow");
}

function retryButton() {
  const button = [...host.querySelectorAll("button")].find(
    (element) => element.textContent === "Common.Retry",
  );
  expect(button).toBeDefined();
  return button!;
}

function expectUnknownCoverage() {
  expect(host.textContent).not.toContain("Board.Practice.Build.NoGapsFound");
  expect(host.textContent).not.toContain("Board.Practice.Build.NextGap");
  expect(host.textContent).not.toContain("Board.Practice.Build.BiggestGap");
  for (const row of host.querySelectorAll("button")) {
    expect(row.querySelectorAll('[role="progressbar"]').length).toBeLessThanOrEqual(3);
  }
}

const lastCoverage = () => mocks.coverage.spy!.mock.results.at(-1)!.value as TreeCoverage;

test("on a first load the cursor's position is read alone, its figures show while the tree's request runs, and the tree's request leaves it out", async () => {
  const fixture = await realCoverageFixture();
  fixture.hold();
  const rootFen = getBoardState(fixture.initial.root.fen);
  await renderRepertoireInfo(fixture.initial, "first-load-cursor");
  await flush();
  expect(fixture.calls.map((call) => call.fens)).toEqual([[rootFen]]);
  // The table is busy while the position's own figures load.
  expect(moveRow("e4").closest('[aria-busy="true"]')).not.toBeNull();

  await act(async () => fixture.calls[0].release());
  await flush();
  expect(fixture.calls).toHaveLength(2);
  expect(fixture.calls[1].fens).not.toContain(rootFen);
  expect(fixture.calls[1].fens.length).toBeGreaterThan(1);
  // The table has the position's figures; the coverage is still loading.
  expect(moveRow("e4").textContent).toContain("100");
  expect(host.textContent).toContain("Board.Practice.Build.Loading");
  expect(renderedCoverage("e4")).toBeUndefined();

  await act(async () => fixture.calls[1].release());
  await flush();
  expect(renderedCoverage("e4")).toBe("100");
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
  expect(mocks.searchPosition).not.toHaveBeenCalled();
});

test("a failed cursor read shows the table's error with Retry instead of zero games, the tree's request sends its position, and Retry reads it again", async () => {
  const fixture = await realCoverageFixture();
  fixture.hold();
  const rootFen = getBoardState(fixture.initial.root.fen);
  await renderRepertoireInfo(fixture.initial, "failed-cursor");
  await flush();
  await act(async () => fixture.calls[0].fail(new Error("position query failed")));
  await flush();
  expect(host.querySelector("[data-position-statistics-error]")).not.toBeNull();
  expect(host.textContent).toContain("Board.Practice.Build.PositionFailed");
  const games = [...moveRow("e4").querySelectorAll("p")].map((label) => label.textContent);
  expect(games).not.toContain("0");
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    title: "Common.Error",
    message: "position query failed",
    color: "danger",
  });
  // The tree's request does not leave the failed position out (CR-1).
  expect(fixture.calls).toHaveLength(2);
  expect(fixture.calls[1].fens).toContain(rootFen);

  const retry = host
    .querySelector("[data-position-statistics-error]")!
    .querySelector("button") as HTMLButtonElement;
  await act(async () => retry.click());
  await flush();
  expect(fixture.calls).toHaveLength(3);
  expect(fixture.calls[2].fens).toEqual([rootFen]);
  await act(async () => fixture.calls[2].release());
  await flush();
  expect(host.querySelector("[data-position-statistics-error]")).toBeNull();
  expect(moveRow("e4").textContent).toContain("100");
});

test("with the tree's positions held a cursor inside the tree makes no call; outside Start it reads exactly its position", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  const initial = { ...fixture.initial, headers: { ...fixture.initial.headers, start: [0, 0] } };
  await renderRepertoireInfo(initial, "cursor-inside-tree", (value) => {
    tree = value;
  });
  await flush();
  const before = fixture.calls.length;
  // On the path to Start and below it.
  await act(async () => tree.getState().goToMove([0]));
  await flush();
  await act(async () => tree.getState().goToMove([0, 0, 0]));
  await flush();
  expect(fixture.calls).toHaveLength(before);

  // 1.d4 branches off the path to Start: its position is not part of the tree's request.
  await act(async () => tree.getState().goToMove([1]));
  await flush();
  expect(fixture.calls).toHaveLength(before + 1);
  expect(fixture.calls.at(-1)!.fens).toEqual([getBoardState(fixture.initial.root.children[1].fen)]);
  expect(mocks.searchPosition).not.toHaveBeenCalled();
  expect(host.textContent).toContain("1... d5");
});

test("the coverage loading line shows the running request's percentage and the plain line without one", async () => {
  const fixture = await realCoverageFixture();
  fixture.hold();
  await renderRepertoireInfo(fixture.initial, "coverage-progress");
  await flush();
  await act(async () => fixture.calls[0].release());
  await flush();
  expect(host.textContent).toContain("Board.Practice.Build.Loading");
  expect(host.textContent).not.toContain("Board.Practice.Build.LoadingProgress");
  expect(mocks.progress.ids).toContain(fixture.calls[1].operation);

  mocks.progress.item = { progress: 42, finished: false };
  await act(async () => mocks.progress.set({ progress: 42, finished: false }));
  expect(host.textContent).toContain("Board.Practice.Build.LoadingProgress");

  // While the reference database's search index is built, the line says so instead.
  mocks.progress.item = { progress: 0, finished: false, phase: "searchIndex" };
  await act(async () => mocks.progress.set({ progress: 0, finished: false, phase: "searchIndex" }));
  expect(host.querySelector("[data-coverage-loading]")?.textContent).toContain(
    "Databases.SearchIndex.Preparing",
  );
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
  await act(async () => fixture.calls[1].release());
  await flush();
  expect(host.querySelector("[data-coverage-loading]")).toBeNull();
});

test("a promotion recomputes the coverage at the new paths with no call", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-promote", (value) => {
    tree = value;
  });
  await flush();
  expect(renderedCoverage("e4")).toBe("100");
  expect(renderedCoverage("d4")).toBe("3");
  const calls = fixture.calls.length;

  await act(async () => tree.getState().promoteVariation([1]));
  await act(async () => tree.getState().save());
  await flush();
  expect(tree.getState().root.children.map((node) => node.san)).toEqual(["d4", "e4"]);
  expect(fixture.calls).toHaveLength(calls);
  expect(renderedCoverage("d4")).toBe("3");
  expect(renderedCoverage("e4")).toBe("100");
  expect([...lastCoverage().coverageMap.entries()]).toEqual(
    expect.arrayContaining([
      ["0", 0],
      ["1", 1],
      ["1,0", 1],
      ["1,0,0", 1],
    ]),
  );
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
  mocks.playSound.mockClear();
  await act(async () => moveRow("e4").click());
  expect(tree.getState().position).toEqual([1]);
  // A clicked repertoire move sounds like stepping onto it.
  expect(mocks.playSound).toHaveBeenCalledExactlyOnceWith(false, false);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("unchanged positions make no call across a dirty edit, Save and navigation", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  tabStorage.seed("coverage-unchanged", fixture.initial);
  await renderRepertoireInfo(defaultTree(), "coverage-unchanged", (value) => {
    tree = value;
  });
  await flush();
  expect(renderedCoverage("e4")).toBe("100");
  const calls = fixture.calls.length;
  await act(async () => {
    tree.getState().setHeaders({ ...tree.getState().headers, event: "Metadata edit" });
  });
  expect(tree.getState().dirty).toBe(true);
  await act(async () => tree.getState().save());
  await act(async () => tree.getState().goToMove([0]));
  await act(async () => tree.getState().goToStart());
  await flush();
  expect(fixture.calls).toHaveLength(calls);
  expect(renderedCoverage("e4")).toBe("100");
  expect(renderedCoverage("d4")).toBe("3");
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
});

test.each([
  {
    input: "orientation",
    orientation: "black",
    minGames: 50,
    startPath: [],
    paths: ["", "0", "0,0", "0,0,0", "1"],
    rootIncluded: true,
    d4Coverage: 0,
  },
  {
    input: "minGames",
    orientation: "white",
    minGames: 101,
    startPath: [],
    paths: ["", "0", "0,0", "0,0,0", "1"],
    rootIncluded: true,
    d4Coverage: 1,
  },
  {
    input: "startPath",
    orientation: "white",
    minGames: 50,
    startPath: [0],
    paths: ["0", "0,0", "0,0,0"],
    rootIncluded: false,
    d4Coverage: undefined,
  },
])("coverage recomputes after $input changes with no call", async ({ input, ...expected }) => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(fixture.initial, `coverage-input-${input}`, (value) => {
    tree = value;
  });
  await flush();
  const calls = fixture.calls.length;
  await act(async () => {
    if (input === "orientation") {
      tree.getState().setHeaders({ ...tree.getState().headers, orientation: "black" });
    } else if (input === "minGames") {
      atoms.set(coverageMinGamesAtom, 101);
    } else {
      tree.getState().setStart([0]);
    }
    tree.getState().save();
  });
  await flush();
  expect(fixture.calls).toHaveLength(calls);
  const args = mocks.byPosition.spy!.mock.calls.at(-1)!;
  const result = lastCoverage();
  expect({
    orientation: args[0],
    minGames: args[2],
    startPath: mocks.coverage.spy!.mock.calls.at(-1)![2],
    paths: [...result.coverageMap.keys()],
    rootIncluded: (args[3] as Map<string, unknown>).has(getBoardState(fixture.initial.root.fen)),
    d4Coverage: result.coverageMap.get("1"),
  }).toEqual(expected);
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
});

test("an edit that adds a position sends only it once the demands are quiet", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-edit", (value) => {
    tree = value;
  });
  await flush();
  expect(renderedCoverage("e4")).toBe("100");
  fixture.hold();
  await act(async () => {
    tree.getState().goToMove([1]);
  });
  await flush();
  const before = fixture.calls.length;
  await act(async () => {
    tree.getState().makeMove({ payload: "d5", changePosition: false });
  });
  await flush();
  expect(fixture.calls).toHaveLength(before);
  await sendWaiting();
  const d5 = tree.getState().root.children[1].children[0];
  expect(fixture.calls).toHaveLength(before + 1);
  expect(fixture.calls.at(-1)!.fens).toEqual([getBoardState(d5.fen)]);
  await act(async () => fixture.calls.at(-1)!.release());
  await flush();
  expect(host.querySelector("[data-coverage-loading]")).toBeNull();
});

test("while an edit's new position loads the older coverage stays, marked as updating, and the gaps stay usable", async () => {
  const fixture = await realCoverageFixture();
  // 1.c4 is played in the reference database: once known, it has a coverage bar.
  fixture.replies.get(getBoardState(fixture.initial.root.fen))!.push("c4");
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-refreshing", (value) => {
    tree = value;
  });
  await flush();
  // Without 1.e4 the root is not covered: 1.d4 is a gap. A deletion adds no position.
  await act(async () => tree.getState().deleteMove([0]));
  await flush();
  expect(renderedCoverage("d4")).toBe("3");
  expect(host.textContent).toContain("Board.Practice.Build.BiggestGap");
  fixture.hold();
  await act(async () => tree.getState().makeMove({ payload: "c4", changePosition: false }));
  await flush();
  // The older figures with a visible marker instead of the loading line.
  expect(host.querySelector("[data-coverage-refreshing]")).not.toBeNull();
  expect(host.textContent).toContain("Board.Practice.Build.Updating");
  expect(host.querySelector("[data-coverage-loading]")).toBeNull();
  expect(renderedCoverage("d4")).toBe("3");
  expect(moveRow("d4").querySelector('[aria-busy="true"]')).not.toBeNull();
  // The new move has games but no coverage yet: a dash, not an empty bar.
  expect(moveRow("c4").textContent).toContain("100");
  expect(renderedCoverage("c4")).toBeUndefined();
  expect(moveRow("c4").textContent).toContain("—");
  // The gaps are figures too: shown, and marked busy with them.
  const gap = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Board.Practice.Build.BiggestGap"),
  )!;
  expect(gap.closest('[aria-busy="true"]')).not.toBeNull();
  // The percentage of the running request once it reports one.
  await sendWaiting();
  mocks.progress.item = { progress: 42, finished: false };
  await act(async () => mocks.progress.set({ progress: 42, finished: false }));
  expect(host.textContent).toContain("Board.Practice.Build.UpdatingProgress");
  // A refresh that waits for the reference database's search index says so instead.
  await act(async () => mocks.progress.set({ progress: 0, finished: false, phase: "searchIndex" }));
  expect(host.querySelector("[data-coverage-refreshing]")?.textContent).toContain(
    "Databases.SearchIndex.Preparing",
  );
  await act(async () => mocks.progress.set({ progress: 42, finished: false }));
  // The gap still leads into the current tree.
  await act(async () => gap.click());
  await flush();
  expect(tree.getState().position).toEqual([0]);
  expect(tree.getState().currentNode().san).toBe("d4");
  // The answer completes the figures and the marker goes.
  await act(async () => tree.getState().goToStart());
  await act(async () => fixture.calls.at(-1)!.release());
  await flush();
  expect(host.querySelector("[data-coverage-refreshing]")).toBeNull();
  // Now known: 1.c4 is answered by nothing the database holds, so it is covered.
  expect(renderedCoverage("c4")).toBe("100");
  expect(moveRow("d4").querySelector('[aria-busy="true"]')).toBeNull();
});

test("while the cursor's own figures load, a row's coverage is a dash, also for a move into a known position", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-cursor-loading", (value) => {
    tree = value;
  });
  await flush();
  fixture.hold();
  // 1.Nf3 e5 2.e4 transposes into 1.e4 e5 2.Nf3, whose coverage the older figures hold.
  await act(async () => {
    tree.getState().makeMoves({ payload: ["Nf3", "e5", "e4"] });
  });
  await act(async () => tree.getState().goToMove([2, 0]));
  await flush();
  const row = [...host.querySelectorAll("button")].find((button) =>
    [...button.querySelectorAll("p")].some((label) => label.textContent === "2. e4"),
  )!;
  expect(row).toBeDefined();
  expect(row.querySelectorAll('[role="progressbar"]').item(3)).toBeNull();
  expect(row.textContent).toContain("—");
  expect(row.textContent).not.toContain("Common.NotAvailable");
});

test("without gaps the updating line still shows while an edit's new position loads", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-refreshing-no-gaps", (value) => {
    tree = value;
  });
  await flush();
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
  fixture.hold();
  await act(async () => tree.getState().makeMove({ payload: "c4", changePosition: false }));
  await flush();
  expect(host.querySelector("[data-coverage-refreshing]")).not.toBeNull();
  expect(host.textContent).toContain("Board.Practice.Build.Updating");
  // Completeness is not claimed for figures being updated.
  expect(host.textContent).not.toContain("Board.Practice.Build.NoGapsFound");
  expect(renderedCoverage("e4")).toBe("100");
});

test("a failure while the coverage is being updated shows Retry instead of the older figures", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-refreshing-failure", (value) => {
    tree = value;
  });
  await flush();
  fixture.hold();
  await act(async () => tree.getState().makeMove({ payload: "c4", changePosition: false }));
  await sendWaiting();
  expect(host.querySelector("[data-coverage-refreshing]")).not.toBeNull();
  await act(async () => fixture.calls.at(-1)!.fail(new Error("Edited search failed")));
  await flush();
  expect(host.querySelector("[data-coverage-refreshing]")).toBeNull();
  expect(host.textContent).toContain("Common.Retry");
  expect(renderedCoverage("e4")).toBeUndefined();
});

test("edits while a request runs keep it, and what they added is sent together after it", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-coalesced", (value) => {
    tree = value;
  });
  await flush();
  fixture.hold();
  const before = fixture.calls.length;
  await act(async () => tree.getState().makeMove({ payload: "c4", changePosition: false }));
  await sendWaiting();
  const running = fixture.calls.at(-1)!;
  expect(fixture.calls).toHaveLength(before + 1);
  await act(async () => tree.getState().makeMove({ payload: "Nf3", changePosition: false }));
  await act(async () => tree.getState().makeMove({ payload: "g3", changePosition: false }));
  await sendWaiting();
  // The running request goes on; nothing else is sent while it runs.
  expect(running.signal?.aborted).toBe(false);
  expect(fixture.calls).toHaveLength(before + 1);
  await act(async () => running.release());
  await flush();
  const c4 = tree.getState().root.children.find((node) => node.san === "c4")!;
  const identity = referenceStatisticsIdentity(capabilityKey(database), undefined, 0);
  expect(heldReferenceStatistics(identity, [getBoardState(c4.fen)])).not.toBeNull();
  await sendWaiting();
  expect(fixture.calls).toHaveLength(before + 2);
  expect(fixture.calls.at(-1)!.fens).toHaveLength(2);
  await act(async () => fixture.calls.at(-1)!.release());
  await flush();
  expect(host.querySelector("[data-coverage-loading]")).toBeNull();
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("a cursor move keeps the running read of a position the tree still wants; closing the panel cancels it", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "cursor-keeps-read", (value) => {
    tree = value;
  });
  await flush();
  fixture.hold();
  const before = fixture.calls.length;
  // The new move becomes the cursor: its position is read at once.
  await act(async () => tree.getState().makeMove({ payload: "c4" }));
  await flush();
  expect(fixture.calls).toHaveLength(before + 1);
  const reading = fixture.calls.at(-1)!;
  // Back to the root, whose figures are held: the read of 1.c4 goes on for the tree.
  await act(async () => tree.getState().goToStart());
  await flush();
  expect(reading.signal?.aborted).toBe(false);
  expect(fixture.calls).toHaveLength(before + 1);
  // Nobody wants it once the panel is gone.
  await act(async () => root.unmount());
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
  expect(reading.signal?.aborted).toBe(true);
  root = createRoot(host);
});

test("reference loss cancels the request and choosing it again requests only what is missing", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(fixture.initial, "coverage-reference-loss", (value) => {
    tree = value;
  });
  await flush();
  fixture.hold();
  await act(async () => tree.getState().makeMove({ payload: "c4", changePosition: false }));
  await sendWaiting();
  const pending = fixture.calls.at(-1)!;
  await act(async () => atoms.set(referenceDbAtom, null));
  await flush();
  expect(pending.signal?.aborted).toBe(true);
  expect(host.textContent).toContain("Board.Practice.Build.NoRefDb");
  const calls = fixture.calls.length;
  await act(async () => atoms.set(referenceDbAtom, database));
  await flush();
  expect(fixture.calls).toHaveLength(calls + 1);
  expect(fixture.calls.at(-1)!.fens).toEqual([getBoardState(tree.getState().root.children[2].fen)]);
  await act(async () => fixture.calls.at(-1)!.release());
  await flush();
  expect(renderedCoverage("e4")).toBe("100");
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("a new linked generation or database requests the statistics again, a dirty tree stays dirty", async () => {
  const fixture = await realCoverageFixture();
  const collection: import("@/bindings").CollectionDescriptor = {
    ...readyReference,
    generation: "first",
  };
  mocks.collection.mockResolvedValue(collection);
  let focus!: () => void;
  const stop = startFileRevisionPoll({
    getTabs: () => [],
    fileRevision: vi.fn(),
    subscribeFocus: (callback) => {
      focus = callback;
      return () => undefined;
    },
  });
  onTestFinished(stop);
  let tree!: TreeStore;
  await renderRepertoireInfo(
    { ...fixture.initial, dirty: true },
    "coverage-generation",
    (value) => {
      tree = value;
    },
  );
  await flush();
  expect(renderedCoverage("d4")).toBe("3");
  const firstLoad = fixture.calls.length;

  mocks.collection.mockResolvedValue({ ...collection, generation: "second" });
  await act(async () => focus());
  await flush();
  expect(fixture.calls.length).toBeGreaterThan(firstLoad);
  const secondLoad = fixture.calls.length;
  expect(renderedCoverage("d4")).toBe("3");

  const replacement = { id: { id: "replacement-reference" }, kind: "database" as const };
  mocks.collection.mockResolvedValue({
    ...collection,
    generation: "second",
    database: replacement,
  });
  await act(async () => focus());
  await flush();
  expect(fixture.calls.length).toBeGreaterThan(secondLoad);
  expect(mocks.searchPositionsCounts.mock.calls.at(-1)![0]).toEqual(replacement);
  expect(tree.getState().dirty).toBe(true);
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("a failed request shows Retry without claiming completeness; Save does not retry, Retry does", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-failure", (value) => {
    tree = value;
  });
  await flush();
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
  fixture.hold();
  await act(async () => tree.getState().makeMove({ payload: "c4", changePosition: false }));
  await sendWaiting();
  await act(async () => fixture.calls.at(-1)!.fail(new Error("Edited search failed")));
  await flush();
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    title: "Common.Error",
    message: "Edited search failed",
    color: "danger",
  });
  expectUnknownCoverage();
  expect(renderedCoverage("e4")).toBeUndefined();
  expect(moveRow("e4").textContent).toContain("100");
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
  const calls = fixture.calls.length;
  await act(async () => tree.getState().save());
  await flush();
  expect(fixture.calls).toHaveLength(calls);
  fixture.hold(false);
  await act(async () => retryButton().click());
  await flush();
  expect(fixture.calls).toHaveLength(calls + 1);
  expect(renderedCoverage("e4")).toBe("100");
  expect(host.textContent).not.toContain("Common.Retry");
  expect(mocks.notificationShow).toHaveBeenCalledTimes(1);
});

test("a reference still being checked keeps the panel busy without a notice; a failed check is unavailable and recovers", async () => {
  const fixture = await realCoverageFixture();
  let rejectCheck!: (error: unknown) => void;
  mocks.collection.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      rejectCheck = reject;
    }),
  );
  let focus!: () => void;
  const stop = startFileRevisionPoll({
    getTabs: () => [],
    fileRevision: vi.fn(),
    subscribeFocus: (callback) => {
      focus = callback;
      return () => undefined;
    },
  });
  onTestFinished(stop);
  let tree!: TreeStore;
  await renderRepertoireInfo(
    { ...fixture.initial, dirty: true },
    "unavailable-reference",
    (value) => {
      tree = value;
    },
  );
  await flush();
  expect(fixture.calls).toHaveLength(0);
  expect(host.textContent).not.toContain("Collections.Unavailable");
  expect(host.textContent).not.toContain("Board.Practice.Build.NoRefDb");
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  // The repertoire's own rows are there while it is busy.
  expect(moveRow("e4")).toBeDefined();

  await act(async () => rejectCheck(new Error("reference currency failed")));
  await flush();
  expect(host.textContent).toContain("Collections.Unavailable");
  expect(mocks.notificationShow).toHaveBeenCalledWith({
    title: "Common.Error",
    message: "reference currency failed",
    color: "danger",
  });
  mocks.collection.mockResolvedValue(null);
  await act(async () => focus());
  await flush();
  expect(host.textContent).not.toContain("Collections.Unavailable");
  expect(fixture.calls.length).toBeGreaterThan(0);
  expect(tree.getState().dirty).toBe(true);
});

test("at a position without moves the table is busy, not empty, while the reference is resolved", async () => {
  const fixture = await realCoverageFixture();
  let resolveCheck!: (value: null) => void;
  mocks.collection.mockReturnValueOnce(new Promise((resolve) => (resolveCheck = resolve)));
  const leaf = { ...fixture.initial, position: [0, 0, 0] };
  await renderRepertoireInfo(leaf, "pending-leaf");
  await flush();
  expect(host.textContent).not.toContain("Board.Practice.Build.NoMovesFound");
  expect(host.textContent).not.toContain("Collections.Unavailable");
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  expect(fixture.calls).toHaveLength(0);
  await act(async () => resolveCheck(null));
  await flush();
  expect(fixture.calls.length).toBeGreaterThan(0);
});

test.each(["missing", "preservedOriginal"] as const)(
  "a selected %s reference reports unavailable rather than asking for a new selection",
  async (status) => {
    mocks.collection.mockResolvedValue({ ...readyReference, status });
    await renderRepertoireInfo();
    await flush();
    expect(host.textContent).toContain("Collections.Unavailable");
    expect(host.textContent).not.toContain("Board.Practice.Build.NoRefDb");
    expect(mocks.searchPositionsCounts).not.toHaveBeenCalled();
  },
);

test("receives the complete memoized board-state map for transposed nodes", async () => {
  const initial = defaultTree();
  const first = createNode({
    fen: "same w - - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  const second = createNode({
    fen: "same w - - 0 1",
    move: parseUci("d2d4")!,
    san: "d4",
    halfMoves: 1,
  });
  first.children = [
    createNode({
      fen: "after-e4 b - - 0 1",
      move: parseUci("e7e5")!,
      san: "e5",
      halfMoves: 2,
    }),
  ];
  second.children = [
    createNode({
      fen: "after-d4 b - - 0 1",
      move: parseUci("d7d5")!,
      san: "d5",
      halfMoves: 2,
    }),
  ];
  initial.root.children = [first, second];

  await renderRepertoireInfo(initial, "repertoire-info-transpositions");
  await vi.waitFor(() => expect(mocks.byPosition.spy).toHaveBeenCalled());

  const stateMoves = mocks.byPosition.spy!.mock.calls.at(-1)![3] as Map<
    string,
    Map<string, string>
  >;
  expect(stateMoves.get(getBoardState(first.fen))).toEqual(
    new Map([
      ["e5", getBoardState(first.children[0].fen)],
      ["d5", getBoardState(second.children[0].fen)],
    ]),
  );
});

test("marking an own move as a mistake takes its line out of the coverage with no call", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  tabStorage.seed("coverage-mistake", fixture.initial);
  await renderRepertoireInfo(defaultTree(), "coverage-mistake", (value) => {
    tree = value;
  });
  await flush();
  const calls = fixture.calls.length;
  const { coverageMap: before } = lastCoverage();
  // 1. e4 is fully covered, so the start position is; 1. d4 is not.
  expect(before.get("")).toBe(1);
  expect(before.get("1")).toBeLessThan(1);
  expect(renderedCoverage("e4")).toBe("100");
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");

  await act(async () => tree.getState().goToMove([0]));
  await act(async () => tree.getState().setAnnotation("?"));
  await flush();
  expect(tree.getState().root.children[0].nags).toEqual([2]);
  const { coverageMap: after } = lastCoverage();
  expect([...after.keys()]).toEqual(["", "1"]);
  expect(after.get("")).toBe(before.get("1"));
  await act(async () => tree.getState().goToStart());
  await flush();
  // The marked move shows no coverage, and the panel no longer calls the repertoire complete.
  expect(renderedCoverage("e4")).toBeUndefined();
  expect(renderedCoverage("d4")).toBe("3");
  expect(host.textContent).not.toContain("Board.Practice.Build.NoGapsFound");
  expect(host.textContent).toContain("Board.Practice.Build.BiggestGap");
  expect(fixture.calls).toHaveLength(calls);
});

test.each(["KQkq e3", "HAha -"])(
  "a legal repetition finds the raw %s root's prepared repertoire answer",
  async (rightsAndEp) => {
    const id = crypto.randomUUID();
    onTestFinished(() => closeTreeStore(id));
    const fen = `rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b ${rightsAndEp} 0 1`;
    const builder = createTreeStore(undefined, defaultTree(fen));
    expect(
      builder.getState().makeMoves({ payload: ["g8f6", "g1f3", "f6g8", "f3g1"] }).success,
    ).toBe(true);
    const initial = builder.getState();
    let tree!: TreeStore;
    const atoms = await renderRepertoireInfo(
      { ...initial, headers: { ...initial.headers, orientation: "black" } },
      id,
      (value) => {
        tree = value;
      },
    );
    await flush();
    const stateMoves = mocks.byPosition.spy!.mock.calls.at(-1)![3] as Map<
      string,
      Map<string, string>
    >;
    expect(stateMoves.get(getBoardState(tree.getState().currentNode().fen))?.get("Nf6")).toBe(
      getBoardState(initial.root.children[0].fen),
    );
    // After 3.Ng1 the repertoire's 1...Nf6 is played from here: numbered from this position (CR-1),
    // not from the ply its node has at the root.
    const row = [...host.querySelectorAll("button")].find((button) =>
      [...button.querySelectorAll("p")].some((label) => label.textContent === "3... Nf6"),
    );
    expect(row).toBeDefined();
    // Move rows follow the notation setting.
    await act(async () => atoms.set(moveNotationTypeAtom, "symbols"));
    expect(
      [...host.querySelectorAll("button p")].some((label) => label.textContent === "3... ♘f6"),
    ).toBe(true);
    await act(async () => atoms.set(moveNotationTypeAtom, "english"));
    await act(async () => row!.click());
    expect(tree.getState().position).toEqual([0]);
    expect(tree.getState().root.fen).toBe(fen);
    expect(tree.getState().headers.fen).toBe(fen);
  },
);

test.each([true, false])(
  "with a Start, the tree's moves before and outside it are repertoire moves with — coverage, reference database %s",
  async (withReference) => {
    const id = crypto.randomUUID();
    onTestFinished(() => closeTreeStore(id));
    // Start after 1.e4 e5; 1.d4 d5 lies outside it.
    const builder = createTreeStore();
    expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
    builder.getState().goToMove([]);
    expect(builder.getState().makeMoves({ payload: ["d4", "d5"] }).success).toBe(true);
    builder.getState().goToMove([]);
    const initial = builder.getState();
    const rootFen = getBoardState(initial.root.fen);
    const d4Fen = getBoardState(initial.root.children[1].fen);
    mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
      fens.map((fen) => ({
        fen,
        moves:
          fen === rootFen
            ? [
                { move: "e4", white: 100, draw: 0, black: 0 },
                { move: "d4", white: 80, draw: 0, black: 0 },
                { move: "c4", white: 60, draw: 0, black: 0 },
              ]
            : fen === d4Fen
              ? [{ move: "d5", white: 100, draw: 0, black: 0 }]
              : [],
      })),
    );
    let tree!: TreeStore;
    const atoms = await renderRepertoireInfo(
      { ...initial, headers: { ...initial.headers, start: [0, 0] } },
      id,
      (value) => {
        tree = value;
      },
    );
    if (!withReference) await act(async () => atoms.set(referenceDbAtom, null));
    await flush();
    const held = () =>
      [...host.querySelectorAll<HTMLElement>("[data-repertoire-row][data-in-repertoire]")].map(
        (row) => row.getAttribute("data-repertoire-row"),
      );
    // At the root, before Start: both moves of the tree, most played first.
    expect(held()).toEqual(["e4", "d4"]);
    // With a reference database: the result bars, but before or outside Start no coverage figure.
    for (const san of ["e4", "d4"]) {
      expect(moveRow(san).querySelectorAll('[role="progressbar"]')).toHaveLength(
        withReference ? 3 : 0,
      );
    }
    expect(host.textContent?.includes("Board.Repertoire.OtherMoves")).toBe(withReference);
    // On the branch outside Start the tree's reply is a repertoire move too.
    await act(async () => tree.getState().goToMove([1]));
    await flush();
    expect(held()).toEqual(["d5"]);
    expect(host.querySelector("[data-repertoire-row]:not([data-in-repertoire])")).toBeNull();
  },
);

test("renders the shared tree-stats row with and without a reference database", async () => {
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5"] }).success).toBe(true);
  const initial = builder.getState();
  const atoms = await renderRepertoireInfo(
    initial,
    "repertoire-info-tree-stats",
    undefined,
    undefined,
    repertoireFileOrigin(1),
  );
  const stats = () =>
    Array.from(host.querySelectorAll("[data-tree-stats] p"), (element) => element.textContent);
  const expected = [
    "Board.Practice.Build.Lines: 1",
    "TreeStats.LongestLine: 2",
    "TreeStats.TotalMoves: 2",
  ];
  expect(stats()).toEqual(expected);

  await act(async () => atoms.set(referenceDbAtom, null));
  expect(stats()).toEqual(expected);
});

test("renders exact White and Black move labels", async () => {
  const initial = defaultTree();
  const whiteMove = createNode({
    fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    move: parseUci("e2e4")!,
    san: "e4",
    halfMoves: 1,
  });
  whiteMove.children = [
    createNode({
      fen: "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
      move: parseUci("e7e5")!,
      san: "e5",
      halfMoves: 2,
    }),
  ];
  initial.root.children = [whiteMove];
  let store: TreeStore | undefined;
  await renderRepertoireInfo(initial, "repertoire-info-move-labels", (captured) => {
    store = captured;
  });

  const renderedLabels = () =>
    [...host.querySelectorAll("button p")].map((element) => element.textContent);
  expect(renderedLabels()).toContain("1. e4");

  await act(async () => store?.getState().goToMove([0]));
  expect(renderedLabels()).toContain("1... e5");
});

test("a refused Italian preset preserves the reported black-to-move tree and all user state", async () => {
  const initial = defaultTree("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1");
  let tree!: TreeStore;
  await renderRepertoireInfo(initial, "preset-refused-custom-root", (value) => {
    tree = value;
  });
  const before = tree.getState();
  const preset = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Italian Game",
  )!;
  expect(preset).toBeDefined();
  mocks.playSound.mockClear();
  await act(async () => preset.click());
  expect(tree.getState()).toBe(before);
  expect(tree.getState().headers.start).toBeUndefined();
  expect(tree.getState().root.children).toEqual([]);
  expect(mocks.playSound).not.toHaveBeenCalled();
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    title: "Common.Error",
    message: expect.stringContaining("(1)"),
    color: "danger",
  });
  expect(host.textContent).not.toContain("Board.Practice.Build.GoToStart");
});

test.each([
  {
    name: "standard-white",
    fen: undefined,
    orientation: "white" as const,
    preset: "Italian Game",
    length: 5,
    final: "Bc4",
  },
  {
    name: "standard-black",
    fen: undefined,
    orientation: "black" as const,
    preset: "French Defense",
    length: 4,
    final: "d5",
  },
  {
    name: "custom-white",
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 7 4",
    orientation: "white" as const,
    preset: "Italian Game",
    length: 5,
    final: "Bc4",
  },
])(
  "legal $name preset installs its actual resulting cursor as start",
  async ({ name, fen, orientation, preset, length, final }) => {
    const initial = defaultTree(fen);
    initial.headers.orientation = orientation;
    let tree!: TreeStore;
    await renderRepertoireInfo(initial, `preset-legal-${name}`, (value) => {
      tree = value;
    });
    const button = [...host.querySelectorAll("button")].find(
      (element) => element.textContent === preset,
    )!;
    expect(button).toBeDefined();
    mocks.playSound.mockClear();
    await act(async () => button.click());
    const state = tree.getState();
    expect(state.position).toHaveLength(length);
    expect(state.headers.start).toBe(state.position);
    expect(state.currentNode().san).toBe(final);
    expect(state.root.fen).toBe(initial.root.fen);
    expect(state.dirty).toBe(true);
    expect(mocks.playSound).toHaveBeenCalledTimes(1);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test("a preset on a repertoire's tree tab plays its moves and sets no Start (f-20261212-08)", async () => {
  const initial = defaultTree();
  initial.headers.orientation = "white";
  let tree!: TreeStore;
  await renderRepertoireInfo(
    initial,
    "preset-tree-tab",
    (value) => {
      tree = value;
    },
    undefined,
    {
      kind: "repertoireTree",
      file: {
        type: "file",
        handle: { id: { id: "preset-tree" }, kind: "fileWorkspace" },
        name: "Preset.pgn",
        numGames: 0,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
      },
    },
  );
  const button = [...host.querySelectorAll("button")].find(
    (element) => element.textContent === "Italian Game",
  )!;
  expect(button).toBeDefined();
  await act(async () => button.click());
  const state = tree.getState();
  expect(state.position).toHaveLength(5);
  expect(state.headers.start).toBeUndefined();
  expect(state.dirty).toBe(true);
});

test("shared teardown clears the debounce scheduled by repertoire edits", async () => {
  let store: TreeStore | undefined;
  await renderRepertoireInfo(defaultTree(), "repertoire-teardown", (captured) => {
    store = captured;
  });
  const schedule = vi.spyOn(globalThis, "setTimeout");
  const clear = vi.spyOn(globalThis, "clearTimeout");
  await act(async () => {
    store!.getState().setHeaders({ ...store!.getState().headers, event: "Edited repertoire" });
  });
  const index = schedule.mock.calls.findLastIndex(([, delay]) => delay === 300);
  expect(index).toBeGreaterThanOrEqual(0);
  const timer = schedule.mock.results[index].value;
  expect(tabStorage.pendingCount()).toBeGreaterThan(0);
  onTestFinished(() => {
    try {
      expect(clear).toHaveBeenCalledWith(timer);
      expect(tabStorage.pendingCount()).toBe(0);
    } finally {
      schedule.mockRestore();
      clear.mockRestore();
    }
  });
});

test.each([100, 9])(
  "successful Italian marked-start coverage admits completeness only for covered significant games, games=%s",
  async (games) => {
    const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
    const builder = createTreeStore();
    expect(
      builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bc4"] }).success,
    ).toBe(true);
    const startFen = getBoardState(builder.getState().currentNode().fen);
    mocks.searchPositionsCounts.mockImplementation(async (_db, fens: string[]) =>
      fens.map((fen) => ({
        fen,
        moves: fen === startFen ? [{ move: "Bc5", white: games, draw: 0, black: 0 }] : [],
      })),
    );
    let tree!: TreeStore;
    const atoms = await renderRepertoireInfo(defaultTree(), `italian-start-${games}`, (value) => {
      tree = value;
    });
    await act(async () => atoms.set(coverageMinGamesAtom, 10));
    const preset = [...host.querySelectorAll("button")].find(
      (button) => button.textContent === "Italian Game",
    )!;
    await act(async () => preset.click());
    await sendWaiting();
    const state = tree.getState();
    const start = state.headers.start!;
    expect(state.currentNode().san).toBe("Bc4");
    expect(state.position).toEqual(start);
    await flush();
    const result = lastCoverage();
    expect(result.coverageMap.get(start.join(","))).toBe(games >= 10 ? 0 : 1);
    expect(result.missingGamesMap.get(start.join(","))).toBe(games >= 10 ? games : 0);
    expect(result.gamesMap.get(start.join(","))).toBe(games);
    expect(
      actual.findNextGap(
        state.root,
        start,
        "white",
        result.coverageMap,
        result.gamesMap,
        result.missingGamesMap,
        10,
      ),
    ).toBeNull();
    expect(
      actual.findBiggestGap(
        state.root,
        "white",
        result.coverageMap,
        result.gamesMap,
        result.missingGamesMap,
        10,
        start,
      ),
    ).toBeNull();
    expect(host.textContent).toContain("3... Bc5");
    expect(host.textContent?.includes("Board.Practice.Build.NoGapsFound")).toBe(games < 10);
    expect(host.textContent).not.toContain("Common.Retry");
    expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
    expect(host.textContent).not.toContain("Board.Practice.Build.NextGap");
    expect(host.textContent).not.toContain("Board.Practice.Build.BiggestGap");
    // The unanswered reply at the start is named, also with no gap below it.
    expect(host.querySelector("[data-start-gap]")?.textContent).toBe(
      games >= 10 ? `Board.Repertoire.Gaps.NoAnswer(3... Bc5)Common.Games: ${games}` : undefined,
    );
    const calls = mocks.searchPositionsCounts.mock.calls.length;
    await act(async () => tree.getState().save());
    expect(mocks.searchPositionsCounts).toHaveBeenCalledTimes(calls);
    expect(host.textContent?.includes("Board.Practice.Build.NoGapsFound")).toBe(games < 10);
  },
);

test("ten fully covered fractional continuations admit healthy completeness and a real missing branch removes it", async () => {
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bc4"] }).success).toBe(
    true,
  );
  const start = builder.getState().position;
  builder.getState().setStart(start);
  const replies = ["Bc5", "Be7", "Nf6", "d6", "a6", "h6", "d5", "f5", "g6", "b6"];
  for (const san of replies) {
    builder.getState().goToMove(start);
    expect(builder.getState().makeMoves({ payload: [san, "d3"] }).success).toBe(true);
  }
  builder.getState().goToMove(start);
  builder.getState().save();
  const initial = builder.getState();
  const startNode = getNodeAtPath(initial.root, start);
  const continuations = new Set(startNode.children.map((node) => getBoardState(node.fen)));
  mocks.searchPositionsCounts.mockImplementation(async (_db, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves: (fen === getBoardState(startNode.fen)
        ? replies
        : continuations.has(fen)
          ? ["d3"]
          : []
      ).map((move) => ({ move, white: 10, draw: 0, black: 0 })),
    })),
  );
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(initial, "fractional-complete-start", (value) => {
    tree = value;
  });
  await act(async () => atoms.set(coverageMinGamesAtom, 10));
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
  await flush();
  let result = lastCoverage();
  expect(result.coverageMap.get(start.join(","))).toBe(1);
  expect(result.missingGamesMap.get(start.join(","))).toBe(0);
  await act(async () => tree.getState().deleteMove([...start, 9]));
  await flush();
  result = lastCoverage();
  expect(result.coverageMap.get(start.join(","))).toBeLessThan(1);
  expect(result.missingGamesMap.get(start.join(","))).toBe(10);
  expect(host.textContent).not.toContain("Board.Practice.Build.NoGapsFound");
  expect(host.textContent).not.toContain("Common.Retry");
  await act(async () => {
    tree.getState().goToMove(start);
    expect(tree.getState().makeMoves({ payload: ["b6", "d3"] }).success).toBe(true);
    tree.getState().goToMove(start);
  });
  await flush();
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("move row result bar renders W/D/L sections, >20 bare integer labels, and ResultDistribution tooltip", async () => {
  const builder = createTreeStore();
  builder.getState().makeMove({ payload: "e4", changePosition: false });
  const initial = builder.getState();
  const rootFen = getBoardState(initial.root.fen);
  mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves: fen === rootFen ? [{ move: "e4", white: 45, draw: 35, black: 20 }] : [],
    })),
  );

  await renderRepertoireInfo(initial, "move-row-result-bar");
  await flush();

  const row = moveRow("e4");
  const resultBar = row.querySelector<HTMLElement>(".mantine-Progress-root")!;
  const sections = resultBar.querySelectorAll<HTMLElement>(".mantine-Progress-section");
  expect(sections).toHaveLength(3);
  expect(Array.from(sections, (section) => section.getAttribute("aria-valuenow"))).toEqual([
    "45",
    "35",
    "20",
  ]);
  expect(Array.from(sections, (section) => section.getAttribute("aria-label"))).toEqual([
    "Board.Analysis.Tablebase.WhiteWins",
    "Board.Analysis.Tablebase.Draw",
    "Board.Analysis.Tablebase.BlackWins",
  ]);
  expect(sections[0].querySelector(".mantine-Progress-label")?.textContent).toBe("45");
  expect(sections[1].querySelector(".mantine-Progress-label")?.textContent).toBe("35");
  expect(sections[2].querySelector(".mantine-Progress-label")).toBeNull();
  expect(
    [...resultBar.querySelectorAll<HTMLElement>(".mantine-Progress-label")].map(
      (label) => label.style.color,
    ),
  ).toEqual(["var(--cf-eval-bar-dark)", "var(--mantine-color-black)"]);

  await act(async () => {
    resultBar.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    resultBar.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  await vi.waitFor(() => {
    const tooltips = Array.from(
      document.querySelectorAll('[role="tooltip"]'),
      (node) => node.textContent,
    );
    expect(tooltips).toContain("Board.Practice.ResultDistribution");
  });
});

test("Import PGN button is rendered both without and with a reference database (empty and non-empty)", async () => {
  const store = createStore();
  // These tests read moves in English SAN; the notation setting has its own tests.
  store.set(moveNotationTypeAtom, "english");
  store.set(tabsAtom, [
    { name: "Repertoire", value: "tab", type: "analysis", gameOrigin: { kind: "none" } },
  ]);
  store.set(activeTabAtom, "tab");
  store.set(referenceDbAtom, null);

  await act(async () => {
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <TreeStateProvider id="no-ref-db-import-button" initial={defaultTree()}>
            <WorkspaceTabScope tabId="tab">
              <RepertoireInfo />
            </WorkspaceTabScope>
          </TreeStateProvider>
        </Provider>
      </MantineProvider>,
    );
    await Promise.resolve();
  });

  const findImportBtn = () =>
    [...host.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Board.Practice.Build.ImportPgn",
    );

  expect(host.textContent).toContain("Board.Practice.Build.NoRefDb");
  expect(findImportBtn()).toBeDefined();

  await act(async () => {
    findImportBtn()!.click();
  });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Board.Practice.Build.ImportPgnTitle"),
  );

  await act(async () => store.set(referenceDbAtom, database));
  expect(findImportBtn()).toBeDefined();
});

test("Import PGN button renders on a non-empty tree both with and without reference DB and opens import modal", async () => {
  const tree = defaultTree();
  const builder = createTreeStore(undefined, tree);
  builder.getState().makeMoves({ payload: ["e4", "e5"] });
  builder.getState().save();

  const store = createStore();
  // These tests read moves in English SAN; the notation setting has its own tests.
  store.set(moveNotationTypeAtom, "english");
  store.set(tabsAtom, [
    { name: "Repertoire", value: "tab", type: "analysis", gameOrigin: { kind: "none" } },
  ]);
  store.set(activeTabAtom, "tab");
  store.set(referenceDbAtom, null);

  await act(async () => {
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <TreeStateProvider id="non-empty-import-button" initial={builder.getState()}>
            <WorkspaceTabScope tabId="tab">
              <RepertoireInfo />
            </WorkspaceTabScope>
          </TreeStateProvider>
        </Provider>
      </MantineProvider>,
    );
    await Promise.resolve();
  });

  const findImportBtn = () =>
    [...host.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Board.Practice.Build.ImportPgn",
    );

  // Without reference database on non-empty tree.
  expect(host.textContent).toContain("Board.Practice.Build.NoRefDb");
  expect(findImportBtn()).toBeDefined();

  // With reference database on non-empty tree, button sits after the move/stats content.
  await act(async () => store.set(referenceDbAtom, database));
  const importBtn = findImportBtn();
  expect(importBtn).toBeDefined();
  const table = host.querySelector("[data-repertoire-table]")!;
  expect(table).not.toBeNull();
  expect(table.compareDocumentPosition(importBtn!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  await act(async () => {
    importBtn!.click();
  });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Board.Practice.Build.ImportPgnTitle"),
  );
});

test("database moves below the threshold dim their SAN, and they are listed without the expander where the tree holds no move", async () => {
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4"] }).success).toBe(true);
  const initial = builder.getState();
  const afterE4Fen = getBoardState(initial.root.children[0].fen);
  mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves:
        fen === afterE4Fen
          ? [
              { move: "e5", white: 50, draw: 0, black: 0 },
              { move: "c5", white: 2, draw: 0, black: 0 },
            ]
          : [],
    })),
  );

  const store = await renderRepertoireInfo(initial, "rare-move-dimmed");
  await act(async () => store.set(coverageMinGamesAtom, 10));
  await flush();
  // The tree holds no move after 1. e4: the database's moves show without an expander.
  expect(host.querySelector("[data-repertoire-other-moves]")).toBeNull();

  const findOpponentRow = (san: string) =>
    [...host.querySelectorAll("button")].find((button) =>
      [...button.querySelectorAll("p")].some((label) => label.textContent === `1... ${san}`),
    )!;

  const relevantRow = findOpponentRow("e5");
  const rareRow = findOpponentRow("c5");
  expect(relevantRow).toBeDefined();
  expect(rareRow).toBeDefined();

  expect(rareRow.style.opacity).toBe("");
  expect(rareRow.getAttribute("style") ?? "").not.toContain("opacity");
  const rareSan = [...rareRow.querySelectorAll("p")].find((p) => p.textContent === "1... c5")!;
  expect(rareSan.style.color).toBe("var(--mantine-color-dimmed)");

  const relevantSan = [...relevantRow.querySelectorAll("p")].find(
    (p) => p.textContent === "1... e5",
  )!;
  expect(relevantSan.style.color).toBe("");
});

const blackRepertoireChapter: Tab["gameOrigin"] = {
  kind: "file",
  gameNumber: 1,
  file: {
    type: "file",
    handle: { id: { id: "black-rep" }, kind: "fileWorkspace" },
    name: "Black.pgn",
    numGames: 2,
    metadata: { type: "repertoire", tags: [] },
    lastModified: 1,
  },
};

test.each([true, false])(
  "Build names an uncolored chapter of a Black repertoire, reference database %s",
  async (withReference) => {
    mocks.repertoireFileColor.mockResolvedValue("black");
    const store = await renderRepertoireInfo(
      defaultTree(),
      `uncolored-${withReference}`,
      undefined,
      undefined,
      blackRepertoireChapter,
    );
    if (!withReference) await act(async () => store.set(referenceDbAtom, null));
    await vi.waitFor(() =>
      expect(host.querySelector("[data-chapter-color-notice]")?.textContent).toContain(
        "Repertoire.Color.ChapterMissing",
      ),
    );
    mocks.repertoireFileColor.mockReset().mockResolvedValue(null);
  },
);

test("a new deck re-sums the part counts without placing the cards again; a new tree places them", async () => {
  // 1. e4 e5 2. Nf3 with "Open game" on 1... e5: its part owns the card after 1... e5.
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  builder.getState().goToStart();
  builder.getState().setPositionName([0, 0], "Open game");
  builder.getState().save();
  const initial = builder.getState();
  const e5 = initial.root.children[0].children[0];
  const deck = buildFromTree(initial.root, "white", []);
  const dueDeck = deck.map((position) =>
    getBoardState(position.fen) === getBoardState(e5.fen)
      ? { ...position, card: { ...createEmptyCard(), reps: 1, due: new Date(Date.now() - 60_000) } }
      : position,
  );
  const openGameDue = () =>
    host.querySelector('[data-named-position="Open game"]')?.getAttribute("data-due") ?? null;
  let tree!: TreeStore;
  const render = (positions: typeof deck) =>
    renderRepertoireInfo(
      initial,
      "repertoire-info-placed-once",
      (value) => {
        tree = value;
      },
      undefined,
      { kind: "none" },
      positions,
    );

  await render(deck);
  expect(openGameDue()).toBe("0");
  const placements = mocks.placePracticeCards.spy!.mock.calls.length;
  expect(placements).toBeGreaterThan(0);

  // The deck changes (a rating, the deck sync): the counts follow, the placement is reused.
  await render(dueDeck);
  expect(openGameDue()).toBe("1");
  expect(mocks.placePracticeCards.spy!.mock.calls.length).toBe(placements);

  // The tree changes: the cards are placed again.
  await act(async () => {
    tree.getState().goToMove([0, 0, 0]);
    tree.getState().makeMove({ payload: "Nc6" });
  });
  expect(mocks.placePracticeCards.spy!.mock.calls.length).toBeGreaterThan(placements);
});

test("Build shows lines and due cards per repertoire move and lists the named positions", async () => {
  // 1. e4 e5 2. Nf3 (named "Open game" on e5, "King's knight" on Nf3) and 1. d4 d5.
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  builder.getState().goToStart();
  expect(builder.getState().makeMoves({ payload: ["d4", "d5"] }).success).toBe(true);
  builder.getState().goToStart();
  builder.getState().setPositionName([0, 0], "Open game");
  builder.getState().setPositionName([0, 0, 0], "King's knight");
  builder.getState().setPositionName([1], "Queen's pawn");
  builder.getState().save();
  const initial = builder.getState();
  const [e4, d4] = initial.root.children;
  const e5 = e4.children[0];
  const d5 = d4.children[0];
  const replies = new Map([
    [getBoardState(initial.root.fen), ["e4", "d4"]],
    [getBoardState(e4.fen), ["e5", "c5"]],
    [getBoardState(e5.fen), ["Nf3"]],
    [getBoardState(d4.fen), ["d5", "Nf6"]],
    [getBoardState(d5.fen), ["c4"]],
  ]);
  // 1... d5 is in the repertoire but rare in the reference database.
  const rare = new Set([`${getBoardState(d4.fen)} d5`]);
  mocks.searchPositionsCounts.mockImplementation(async (_database, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves: (replies.get(fen) ?? []).map((move) => ({
        move,
        white: rare.has(`${fen} ${move}`) ? 1 : 100,
        draw: 0,
        black: 0,
      })),
    })),
  );

  const dueCard = { ...createEmptyCard(), reps: 1, due: new Date(Date.now() - 60_000) };
  const deck = buildFromTree(initial.root, "white", []).map((position) =>
    getBoardState(position.fen) === getBoardState(e5.fen)
      ? { ...position, card: dueCard }
      : position,
  );
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(
    initial,
    "repertoire-info-counts",
    (value) => {
      tree = value;
    },
    undefined,
    { kind: "none" },
    deck,
  );

  // One card is due; Practice then opens on all cards, not on the part the notation shows.
  expect(host.querySelector<HTMLElement>("[data-repertoire-due]")!.dataset.repertoireDue).toBe("1");
  atoms.set(notationFocusFamily("tab"), {
    documentId: tree.getState().documentId,
    tokens: focusTokens(tree.getState().root, [1]),
  });
  await act(async () => host.querySelector<HTMLElement>("[data-open-practice]")!.click());
  expect(atoms.get(tabFamily("tab"))).toBe("practice");
  expect(atoms.get(notationFocusFamily("tab"))).toBeNull();
  expect(tree.getState().position).toEqual([]);

  const row = (label: string) => {
    const found = [...host.querySelectorAll("button")].find((button) =>
      [...button.querySelectorAll("p")].some((element) => element.textContent === label),
    );
    expect(found).toBeDefined();
    return found!;
  };
  const lines = (label: string) => row(label).querySelector("[data-move-row-lines]")?.textContent;
  const due = (label: string) => row(label).querySelector("[data-move-row-due]");

  // At the start White is to move: both replies are in the repertoire.
  expect(lines("1. e4")).toBe("1");
  expect(due("1. e4")?.textContent).toBe("Board.Practice.Build.DueCount");
  expect(lines("1. d4")).toBe("1");
  expect(due("1. d4")).toBeNull();
  // Black to move: e5 is in the repertoire; c5 is one of the database's other moves, behind
  // the expander.
  await act(async () => tree.getState().goToMove([0]));
  await flush();
  expect(lines("1... e5")).toBe("1");
  const otherMoves = () => host.querySelector<HTMLElement>("[data-repertoire-other-moves]")!;
  expect(otherMoves().getAttribute("aria-expanded")).toBe("false");
  expect(
    [...host.querySelectorAll("button p")].some((label) => label.textContent === "1... c5"),
  ).toBe(false);
  await act(async () => otherMoves().click());
  expect(lines("1... c5")).toBe("—");
  // A rare move in the repertoire is listed first and undimmed.
  await act(async () => tree.getState().goToMove([1]));
  await flush();
  expect(lines("1... d5")).toBe("1");
  const d5Label = [...row("1... d5").querySelectorAll("p")].find(
    (p) => p.textContent === "1... d5",
  )!;
  expect(d5Label.style.color).toBe("");
  expect(
    [...host.querySelectorAll<HTMLElement>("[data-repertoire-row]")].map((element) =>
      element.getAttribute("data-repertoire-row"),
    ),
  ).toEqual(["d5", "Nf6"]);
  expect(lines("1... Nf6")).toBe("—");
  // White to move without a reply of its own: the reference moves are no repertoire moves.
  await act(async () => tree.getState().goToMove([1, 0]));
  await flush();
  expect(lines("2. c4")).toBe("—");

  const entries = () =>
    [...host.querySelectorAll<HTMLElement>("[data-named-position]")].map((entry) => [
      entry.getAttribute("data-named-position"),
      entry.getAttribute("data-lines"),
      entry.getAttribute("data-due"),
      entry.style.paddingInlineStart,
    ]);
  expect(entries()).toEqual([
    ["Open game", "1", "1", "calc(0 * var(--mantine-spacing-md))"],
    ["King's knight", "1", "0", "calc(1 * var(--mantine-spacing-md))"],
    ["Queen's pawn", "1", "0", "calc(0 * var(--mantine-spacing-md))"],
  ]);
  const openGame = host.querySelector('[data-named-position="Open game"]')!;
  // The counts are shown, the due count only where a card is due.
  expect(openGame.textContent).toContain("Notation.Focus.Lines");
  expect(openGame.textContent).toContain("Board.Practice.Build.DueCount");
  const queensPawn = host.querySelector('[data-named-position="Queen\'s pawn"]')!;
  expect(queensPawn.textContent).toContain("Notation.Focus.Lines");
  expect(queensPawn.textContent).not.toContain("Board.Practice.Build.DueCount");

  // Activating an entry moves the cursor there and focuses the notation on it.
  await act(async () => openGame.querySelector("button")!.click());
  expect(tree.getState().position).toEqual([0, 0]);
  expect(atoms.get(notationFocusFamily("tab"))).toEqual({
    documentId: tree.getState().documentId,
    tokens: ["e4", "e5"],
  });

  // Rename through the entry's menu.
  const menuItem = async (entry: string, label: string) => {
    // A menu closed before has finished its exit transition.
    await vi.waitFor(() => expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(0));
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          `[data-named-position="${entry}"] [aria-label="Common.MoreOptions"]`,
        )!
        .click(),
    );
    // The dropdown opens through a transition.
    const item = await vi.waitFor(() => {
      const found = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
        (element) => element.textContent === label,
      );
      expect(found).toBeDefined();
      return found!;
    });
    await act(async () => item.click());
  };
  await menuItem("Open game", "Notation.Name.Rename");
  const input = document.querySelector<HTMLInputElement>("input[data-autofocus]")!;
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setValue.call(input, "  Open\tgame,   mainline ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => input.form!.requestSubmit());
  expect(getNodeAtPath(tree.getState().root, [0, 0]).positionName).toBe("Open game, mainline");
  expect(entries().map(([name]) => name)).toEqual([
    "Open game, mainline",
    "King's knight",
    "Queen's pawn",
  ]);

  await menuItem("Queen's pawn", "Notation.Name.Remove");
  expect(getNodeAtPath(tree.getState().root, [1]).positionName).toBeUndefined();
  expect(entries().map(([name]) => name)).toEqual(["Open game, mainline", "King's knight"]);
  notationFocusFamily.remove("tab");
});

test("a card falling due shows in the due counts once the deck's next due time has passed", async () => {
  vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  builder.getState().goToStart();
  builder.getState().save();
  const initial = builder.getState();
  const e5 = initial.root.children[0].children[0];
  const untilDue = 1_000;
  const dueAt = Date.now() + untilDue;
  const practiced = { ...createEmptyCard(), reps: 1, due: new Date(dueAt) };
  const deck = buildFromTree(initial.root, "white", []).map((position) =>
    getBoardState(position.fen) === getBoardState(e5.fen)
      ? { ...position, card: practiced }
      : position,
  );
  const dueOf = () =>
    host.querySelector('[data-named-position="Open game"]')?.getAttribute("data-due") ?? null;
  const named = { ...initial, root: structuredClone(initial.root) };
  named.root.children[0].children[0].positionName = "Open game";

  await renderRepertoireInfo(
    named,
    "repertoire-info-due",
    undefined,
    undefined,
    { kind: "none" },
    deck,
  );
  expect(dueOf()).toBe("0");
  await act(async () => vi.advanceTimersByTimeAsync(untilDue - 1));
  expect(dueOf()).toBe("0");
  // The panel re-renders just after the deck's next due time.
  await act(async () => vi.advanceTimersByTimeAsync(2));
  expect(dueOf()).toBe("1");
});

test("equal names in the named-position list show their moves, numbered from a Black-to-move start", async () => {
  // The tree starts after 1. e4: 1... c5 [Sicilian] 2. Nf3 d6 [Main line], 1... e6 2. Nf3 d6
  // [Main line], 1... e6 2. d4 d5 [Other], 1... d6 2. d4 [Other].
  const builder = createTreeStore(
    undefined,
    defaultTree("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"),
  );
  expect(builder.getState().makeMoves({ payload: ["c5", "Nf3", "d6"] }).success).toBe(true);
  builder.getState().goToStart();
  expect(builder.getState().makeMoves({ payload: ["e6", "Nf3", "d6"] }).success).toBe(true);
  builder.getState().goToStart();
  expect(builder.getState().makeMoves({ payload: ["e6", "d4", "d5"] }).success).toBe(true);
  builder.getState().goToStart();
  expect(builder.getState().makeMoves({ payload: ["d6", "d4"] }).success).toBe(true);
  builder.getState().goToStart();
  builder.getState().setPositionName([0], "Sicilian");
  builder.getState().setPositionName([0, 0, 0], "Main line");
  builder.getState().setPositionName([1, 0, 0], "Main line");
  builder.getState().setPositionName([1, 1, 0], "Other");
  builder.getState().setPositionName([2, 0], "Other");
  builder.getState().save();

  await renderRepertoireInfo(builder.getState(), "repertoire-info-equal-names");

  const entries = [...host.querySelectorAll<HTMLElement>("[data-named-position]")];
  expect(
    entries.map((entry) => [
      entry.getAttribute("data-named-position"),
      entry.getAttribute("data-moves"),
    ]),
  ).toEqual([
    // A name the list holds once shows no move.
    ["Sicilian", null],
    // On the same move: back to where the lines part, numbered from the start's Black move.
    ["Main line", "1...\u00a0c5 2.\u00a0Nf3 d6"],
    ["Main line", "1...\u00a0e6 2.\u00a0Nf3 d6"],
    // On different moves: just the move.
    ["Other", "2...\u00a0d5"],
    ["Other", "2.\u00a0d4"],
  ]);
  expect(entries[1].textContent).toContain("Main line1...\u00a0c5 2.\u00a0Nf3 d6");
  expect(entries[0].querySelector("[data-named-position-moves]")).toBeNull();
});

// The Repertoire panel follows the settled tree (f-20261201-06): a click inside the edit's own render
// window acts on a tree that is no longer the store's and is refused.
test("a moves-table click on the tree before an edit is refused", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "settled-click-root", (value) => {
    tree = value;
  });
  expect(tree.getState().position).toEqual([]);
  const e4 = moveRow("e4");
  await act(async () => {
    // 1. d4 becomes the main line: the row's path [0] now names 1. d4 in the store's tree.
    tree.getState().promoteVariation([1]);
    e4.click();
  });
  expect(tree.getState().position).toEqual([]);
  await act(async () => moveRow("e4").click());
  expect(tree.getState().position).toEqual([1]);
});

test("a moves-table click right after a live engine score moves the cursor", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "settled-click-score", (value) => {
    tree = value;
  });
  const e4 = moveRow("e4");
  await act(async () => {
    tree.getState().setEngineScore({ value: { type: "cp", value: 30 }, wdl: null });
    e4.click();
  });
  expect(tree.getState().position).toEqual([0]);
});

test("a moves-table click is refused while only the headers changed", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "settled-click-headers", (value) => {
    tree = value;
  });
  const e4 = moveRow("e4");
  await act(async () => {
    tree.getState().setStart([0]);
    e4.click();
  });
  expect(tree.getState().position).toEqual([]);
});

function repertoireFileOrigin(numGames: number): Tab["gameOrigin"] {
  return {
    kind: "file",
    gameNumber: 0,
    file: {
      type: "file",
      handle: { id: { id: `repertoire-${numGames}` }, kind: "fileWorkspace" },
      name: "Repertoire.pgn",
      numGames,
      metadata: { type: "repertoire", tags: [] },
      lastModified: 0,
    },
  };
}

const hasStartHint = () =>
  [...host.querySelectorAll("button")].some(
    (button) => button.textContent === "Board.Practice.Build.SetAsStart",
  );

test("a game tab of a repertoire keeps the Start hint, also with a stray tree tag", async () => {
  const fixture = await realCoverageFixture();
  // A game of the file, whatever its tag says: the tree tab alone holds the whole repertoire.
  const initial = {
    ...fixture.initial,
    headers: { ...fixture.initial.headers, other: { RepertoireLayout: "tree" } },
  };
  await renderRepertoireInfo(
    initial,
    "chapter-start",
    undefined,
    undefined,
    repertoireFileOrigin(2),
  );
  expect(host.textContent).toContain("Board.Practice.MarkStart");
  expect(hasStartHint()).toBe(true);
});

test("a tree tab gets no Start hint; a Start it has stays visible", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  const { file } = repertoireFileOrigin(1) as Extract<Tab["gameOrigin"], { kind: "file" }>;
  await renderRepertoireInfo(
    fixture.initial,
    "tree-tab-start",
    (value) => {
      tree = value;
    },
    undefined,
    { kind: "repertoireTree", file },
  );
  expect(host.textContent).not.toContain("Board.Practice.MarkStart");
  expect(hasStartHint()).toBe(false);
  // A Start set by hand (move menu) still shows the before-Start notice.
  await act(async () => tree.getState().setStart([0, 0]));
  expect(host.textContent).toContain("Board.Practice.Build.BeforeStart");
});

test("Set as start writes the store's cursor, not the settled one", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "settled-set-start", (value) => {
    tree = value;
  });
  const setAsStart = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Board.Practice.Build.SetAsStart",
  );
  expect(setAsStart).toBeDefined();
  await act(async () => {
    tree.getState().goToMove([0]);
    setAsStart!.click();
  });
  expect(tree.getState().headers.start).toEqual([0]);
});

test("the next gap walks only cursor paths of the tree it is given", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "settled-next-gap", (value) => {
    tree = value;
  });
  const states: { root: unknown; position: number[] }[] = [];
  const record = () => {
    const { root, position } = tree.getState();
    states.push({ root, position });
  };
  record();
  const unsubscribe = tree.subscribe(record);
  try {
    mocks.findNextGap.mockClear();
    await act(async () => tree.getState().goToMove([0, 0]));
    // Deleting the move at the cursor moves the cursor to [0] in the edited tree; [0] was never
    // the cursor in the tree before the edit.
    await act(async () => tree.getState().deleteMove([0, 0]));
    await act(async () => tree.getState().promoteVariation([1]));
  } finally {
    unsubscribe();
  }
  expect(mocks.findNextGap).toHaveBeenCalled();
  for (const [root, position] of mocks.findNextGap.mock.calls) {
    expect(
      states.some(
        (state) =>
          state.root === root && JSON.stringify(state.position) === JSON.stringify(position),
      ),
    ).toBe(true);
  }
});

test("Go to Start is refused while only the headers changed", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(
    { ...fixture.initial, headers: { ...fixture.initial.headers, start: [0, 0] } },
    "settled-go-to-start",
    (value) => {
      tree = value;
    },
  );
  const goToStart = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Board.Practice.Build.GoToStart",
  );
  expect(goToStart).toBeDefined();
  await act(async () => {
    tree.getState().setStart([1]);
    goToStart!.click();
  });
  expect(tree.getState().position).toEqual([]);
});

test("a database move is not added after the cursor moved on before the table follows it", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "settled-click-cursor", (value) => {
    tree = value;
  });
  // After 1. d4 the reference database answers 1... d5, which the repertoire does not hold.
  await act(async () => tree.getState().goToMove([1]));
  const d5 = [...host.querySelectorAll("button")].find((button) =>
    [...button.querySelectorAll("p")].some((label) => label.textContent === "1... d5"),
  );
  expect(d5).toBeDefined();
  const before = tree.getState().root;
  await act(async () => {
    // The table still lists the moves after 1. d4; the store's cursor is already on 1. e4.
    tree.getState().goToMove([0]);
    d5!.click();
  });
  expect(tree.getState().root).toBe(before);
  expect(tree.getState().position).toEqual([0]);
});

test("a move to another position commits the previous moves table marked busy, then the new one", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  const labels = () =>
    [...host.querySelectorAll("button p")]
      .map((label) => label.textContent ?? "")
      .filter((text) => /^1\.(\.\.)? /.test(text));
  const commits: { labels: string[]; busy: boolean }[] = [];
  await renderRepertoireInfo(
    fixture.initial,
    "settled-navigation",
    (value) => {
      tree = value;
    },
    () => {
      commits.push({
        labels: labels(),
        busy: host.querySelector('[aria-busy="true"]') !== null,
      });
    },
  );
  expect(labels()).toEqual(expect.arrayContaining(["1. e4", "1. d4"]));
  await act(async () => tree.getState().goToMove([1]));
  // The navigation's own commit still shows the moves at the start, marked busy.
  expect(commits.at(-1)).toEqual({
    labels: expect.arrayContaining(["1. e4", "1. d4"]),
    busy: true,
  });
  expect(labels()).toContain("1... d5");
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
});

test("a database move is added at the cursor the table belongs to", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "settled-add-move", (value) => {
    tree = value;
  });
  await act(async () => tree.getState().goToMove([1]));
  const d5 = [...host.querySelectorAll("button")].find((button) =>
    [...button.querySelectorAll("p")].some((label) => label.textContent === "1... d5"),
  );
  await act(async () => d5!.click());
  expect(tree.getState().position).toEqual([1, 0]);
  expect(getNodeAtPath(tree.getState().root, [1, 0]).san).toBe("d5");
});

test("a preset is not added once the empty tree it belongs to has a move", async () => {
  let tree!: TreeStore;
  await renderRepertoireInfo(defaultTree(), "settled-preset", (value) => {
    tree = value;
  });
  const italian = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Italian Game",
  );
  expect(italian).toBeDefined();
  await act(async () => {
    // The cursor stays on the start, where the preset's moves are legal.
    tree.getState().makeMove({ payload: "c4", changePosition: false });
    italian!.click();
  });
  expect(tree.getState().root.children.map((child) => child.san)).toEqual(["c4"]);
  expect(tree.getState().headers.start).toBeUndefined();
});

test("Set as start is refused once the tree it belongs to has changed", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "settled-set-start-refused", (value) => {
    tree = value;
  });
  const setAsStart = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Board.Practice.Build.SetAsStart",
  );
  await act(async () => {
    tree.getState().promoteVariation([1]);
    setAsStart!.click();
  });
  expect(tree.getState().headers.start).toBeUndefined();
});

test("while a file install defers the view, the moves table stays on the retained cursor", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "settled-retained-cursor", (value) => {
    tree = value;
  });
  const labels = () =>
    [...host.querySelectorAll("button p")]
      .map((label) => label.textContent ?? "")
      .filter((text) => /^1\.(\.\.)? /.test(text));
  deferTreeView(tree);
  await act(async () => tree.getState().goToMove([1]));
  expect(labels()).toEqual(expect.arrayContaining(["1. e4", "1. d4"]));
  expect(labels()).not.toContain("1... d5");
  await act(async () => releaseTreeView(tree));
  expect(labels()).toContain("1... d5");
});

test("a placeholder replaces the table, gaps and named positions while the moves are hidden or a drill runs", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(fixture.initial, "placeholder", (value) => {
    tree = value;
  });
  await flush();
  expect(host.querySelector("[data-repertoire-table]")).not.toBeNull();
  await act(async () => atoms.set(invisibleFamily("tab"), true));
  expect(host.querySelector("[data-repertoire-placeholder]")).not.toBeNull();
  expect(host.querySelector("[data-repertoire-table]")).toBeNull();
  expect(host.querySelector("[data-named-positions-section]")).toBeNull();
  await act(async () => atoms.set(invisibleFamily("tab"), false));
  expect(host.querySelector("[data-repertoire-table]")).not.toBeNull();
  await act(async () => tree.getState().setPracticePath([0]));
  expect(host.querySelector("[data-repertoire-placeholder]")).not.toBeNull();
  expect(host.textContent).not.toContain("Board.Practice.Build.NextGap");
  await act(async () => tree.getState().setPracticePath(null));
  expect(host.querySelector("[data-repertoire-table]")).not.toBeNull();
  invisibleFamily.remove("tab");
});

test("rows show the position's name, the transposition sign and moves numbered from the position", async () => {
  // 1. e4 e5 2. Nf3 Nc6 and 1. Nf3 Nc6 2. e4 e5 reach the same position by two orders.
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] }).success).toBe(
    true,
  );
  builder.getState().goToStart();
  expect(builder.getState().makeMoves({ payload: ["Nf3", "Nc6", "e4", "e5"] }).success).toBe(true);
  builder.getState().goToStart();
  builder.getState().setPositionName([0, 0, 0, 0, 0], "Ruy Lopez");
  builder.getState().goToMove([1, 0, 0, 0]);
  builder.getState().save();
  await renderRepertoireInfo(builder.getState(), "names-transpositions");
  await flush();
  const row = host.querySelector<HTMLElement>('[data-repertoire-row="Bb5"]')!;
  expect(row).not.toBeNull();
  expect(row.textContent).toContain("3. Bb5");
  expect(row.querySelector("[data-move-row-name]")?.textContent).toBe("Ruy Lopez");
  expect(row.getAttribute("data-tooltip")).toBe("Notation.Transposition");
});

test("the threshold is set in the panel: its sentence, a preset recomputes coverage with no call and changes the setting", async () => {
  const fixture = await realCoverageFixture();
  const atoms = await renderRepertoireInfo(fixture.initial, "threshold-control");
  await flush();
  expect(renderedCoverage("d4")).toBe("3");
  const calls = fixture.calls.length;
  await act(async () =>
    host.querySelector<HTMLButtonElement>("[data-coverage-threshold]")!.click(),
  );
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Board.Repertoire.ThresholdHelp"),
  );
  // The preset select of the setting: "Essential" (200) puts every move below the threshold.
  const select = document.querySelector<HTMLInputElement>(".mantine-Popover-dropdown input")!;
  await act(async () => select.click());
  const option = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((element) =>
      element.textContent?.startsWith("Settings.Repertoire.Essential"),
    );
    expect(found).toBeDefined();
    return found!;
  });
  await act(async () => option.click());
  expect(atoms.get(coverageMinGamesAtom)).toBe(200);
  await flush();
  expect(fixture.calls).toHaveLength(calls);
  expect(renderedCoverage("d4")).toBeUndefined();
  expect(moveRow("d4").textContent).toContain("Common.NotAvailable");
});

test("the other moves' expander is remembered across a remount", async () => {
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4"] }).success).toBe(true);
  builder.getState().goToStart();
  builder.getState().save();
  const rootFen = getBoardState(builder.getState().root.fen);
  mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves:
        fen === rootFen
          ? [
              { move: "e4", white: 100, draw: 0, black: 0 },
              { move: "d4", white: 90, draw: 0, black: 0 },
            ]
          : [],
    })),
  );
  const shown = () =>
    [...host.querySelectorAll("[data-repertoire-row]")].map((row) =>
      row.getAttribute("data-repertoire-row"),
    );
  await renderRepertoireInfo(builder.getState(), "expander-remount");
  await flush();
  expect(shown()).toEqual(["e4"]);
  await act(async () =>
    host.querySelector<HTMLButtonElement>("[data-repertoire-other-moves]")!.click(),
  );
  expect(shown()).toEqual(["e4", "d4"]);
  await renderRepertoireInfo(builder.getState(), "expander-remount-2");
  await flush();
  expect(shown()).toEqual(["e4", "d4"]);
  expect(localStorage.getItem("repertoire-other-moves-open")).toBe("true");
});

/** A tree built from SAN lines, each played from the start; the cursor goes back to the start. */
function treeOf(lines: string[][], initial = defaultTree()) {
  const builder = createTreeStore(undefined, initial);
  for (const line of lines) {
    if (!builder.getState().makeMoves({ payload: line }).success)
      throw new Error(`the fixture cannot play ${line.join(" ")}`);
    builder.getState().goToStart();
  }
  return builder;
}

const heldOrder = () =>
  [...host.querySelectorAll("[data-repertoire-row][data-in-repertoire]")].map((row) =>
    row.getAttribute("data-repertoire-row"),
  );

test("the tree's moves are listed most played first, then the moves without games in tree order", async () => {
  const builder = treeOf([["e4"], ["d4"], ["c4"], ["Nf3"]]);
  builder.getState().save();
  const rootFen = getBoardState(builder.getState().root.fen);
  mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves:
        fen === rootFen
          ? [
              { move: "c4", white: 50, draw: 0, black: 0 },
              { move: "d4", white: 100, draw: 0, black: 0 },
            ]
          : [],
    })),
  );
  await renderRepertoireInfo(builder.getState(), "held-order");
  // 1. e4 and 1. Nf3 have no games: after the played moves, in the tree's order.
  await vi.waitFor(() => expect(heldOrder()).toEqual(["d4", "c4", "e4", "Nf3"]));
});

test("table rows are numbered from a Black-to-move start", async () => {
  const builder = treeOf(
    [["c5", "Nf3"], ["e6"]],
    defaultTree("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"),
  );
  builder.getState().save();
  let tree!: TreeStore;
  await renderRepertoireInfo(builder.getState(), "black-start-rows", (value) => {
    tree = value;
  });
  await flush();
  const rowText = (san: string) =>
    host.querySelector(`[data-repertoire-row="${san}"] p`)?.textContent?.replace(/\s/g, " ");
  expect(rowText("c5")).toBe("1... c5");
  expect(rowText("e6")).toBe("1... e6");
  await act(async () => tree.getState().goToMove([0]));
  await vi.waitFor(() => expect(rowText("Nf3")).toBe("2. Nf3"));
});

test("inside Start a move held inside Start is the row, not its occurrence outside Start", async () => {
  // 1. c4 Nf6 2. d4 e6 3. Nf3 d5 4. Nc3 lies outside Start (1. d4). Inside it, 1. d4 Nf6 2. c4 e6
  // 3. Nf3 d5 (the cursor, without 4. Nc3) and 1. d4 d5 2. c4 e6 3. Nf3 Nf6 4. Nc3 reach the same
  // position; 4. Nc3 is the one inside Start.
  const builder = treeOf([
    ["c4", "Nf6", "d4", "e6", "Nf3", "d5", "Nc3"],
    ["d4", "Nf6", "c4", "e6", "Nf3", "d5"],
    ["d4", "d5", "c4", "e6", "Nf3", "Nf6", "Nc3"],
  ]);
  builder.getState().setStart([1]);
  builder.getState().goToMove([1, 0, 0, 0, 0, 0]);
  builder.getState().save();
  let tree!: TreeStore;
  await renderRepertoireInfo(builder.getState(), "inside-start-precedence", (value) => {
    tree = value;
  });
  await flush();
  const row = host.querySelector<HTMLButtonElement>('[data-repertoire-row="Nc3"]')!;
  expect(row).not.toBeNull();
  await act(async () => row.click());
  expect(tree.getState().position).toEqual([1, 1, 0, 0, 0, 0, 0]);
});

test("due figures are absent while the board's deck cannot be read; the line figures show", async () => {
  const builder = treeOf([["e4", "e5", "Nf3"]]);
  builder.getState().setPositionName([0, 0], "Open game");
  builder.getState().save();
  // A file's deck is read from disk; here the read never succeeds.
  await renderRepertoireInfo(
    builder.getState(),
    "due-unreadable-deck",
    undefined,
    undefined,
    repertoireFileOrigin(1),
  );
  await flush();
  const openGame = host.querySelector('[data-named-position="Open game"]')!;
  expect(openGame.getAttribute("data-lines")).toBe("1");
  expect(openGame.hasAttribute("data-due")).toBe(false);
});

test("the threshold's preset list stays inside its popover: Custom keeps it open, Escape closes the list first", async () => {
  const fixture = await realCoverageFixture();
  await renderRepertoireInfo(fixture.initial, "threshold-in-popover");
  await flush();
  await act(async () =>
    host.querySelector<HTMLButtonElement>("[data-coverage-threshold]")!.click(),
  );
  const popover = await vi.waitFor(() => {
    const found = document.querySelector<HTMLElement>(".mantine-Popover-dropdown");
    expect(found?.textContent).toContain("Board.Repertoire.ThresholdHelp");
    return found!;
  });
  const select = popover.querySelector<HTMLInputElement>("input.mantine-Select-input")!;
  await act(async () => {
    select.focus();
    select.click();
  });
  // The list renders inside the popover, so pressing on an option is not a click outside it.
  const custom = await vi.waitFor(() => {
    const found = [...popover.querySelectorAll<HTMLElement>('[role="option"]')].find((option) =>
      option.textContent?.startsWith("Settings.Repertoire.Custom"),
    );
    expect(found).toBeDefined();
    return found!;
  });
  await act(async () => {
    custom.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    custom.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    custom.click();
  });
  await flush();
  expect(document.body.textContent).toContain("Board.Repertoire.ThresholdHelp");
  // Custom shows the number field, labelled by the control.
  expect(popover.querySelector('input[aria-label="Board.Repertoire.Threshold"]')).not.toBeNull();

  // With the list open, Escape closes the list and leaves the popover.
  await act(async () => {
    select.focus();
    select.click();
  });
  const list = popover.querySelector<HTMLElement>(".mantine-Select-dropdown")!;
  expect(list).not.toBeNull();
  await act(async () => {
    select.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(getComputedStyle(list).display).toBe("none");
  expect(document.body.textContent).toContain("Board.Repertoire.ThresholdHelp");
});

test("on a move played beside the repertoire the lines list numbers its lines from the tree's position (row 75)", async () => {
  const initial = defaultTree();
  initial.root = treeFromLines([
    ["e4", "e5", "Nf3"],
    ["e4", "e5", "Bc4"],
  ]);
  initial.headers.orientation = "white";
  let tree!: TreeStore;
  await renderRepertoireInfo(initial, "repertoire-info-lines-trial", (value) => {
    tree = value;
  });
  await flush();
  await act(async () => {
    tree.getState().goToMove([0, 0]);
    tree.getState().setEditMode("read");
  });
  await act(async () => tree.getState().makeMove({ payload: "Qh5" }));
  expect(tree.getState().readLine?.ply).toBe(1);
  // jsdom lays nothing out; the lines list virtualises its rows by `offsetHeight`.
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-lines-scroll") ? 400 : 30;
    },
  });
  onTestFinished(() => {
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  });
  await act(async () => host.querySelector<HTMLElement>("[data-open-lines]")!.click());
  await vi.waitFor(() => expect(host.querySelector("[data-repertoire-lines]")).not.toBeNull());
  await vi.waitFor(() => expect(host.querySelectorAll("[data-line-row]")).toHaveLength(2));
  const text = host.querySelector("[data-repertoire-lines]")!.textContent ?? "";
  // Numbered from 1... e5 (the tree's node), not from the trial move 2. Qh5.
  expect(text).toMatch(/2\.[\s\u00a0]Nf3/);
  expect(text).not.toMatch(/2\.\.\.[\s\u00a0]Nf3/);
});

describe("training one move per position from the panel", () => {
  // The virtualised list needs a height.
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  beforeEach(() => {
    Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        return this.hasAttribute("data-replies-scroll") ? 400 : 60;
      },
    });
  });
  afterEach(() => {
    documentOverride.current = undefined;
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  });

  const chapter = (index: number, lines: string[][], paused = false) => {
    const tree = defaultTree();
    tree.root = treeFromLines(lines);
    tree.headers.orientation = "white";
    if (paused) tree.headers.other = { Training: "paused" };
    return { index, stamp: `s${index}`, parsed: { tree, losses: [] } };
  };
  // 2. Nf3 and 2. Nc3 stand in active chapters, 2. Bc4 and 1. d4 only in a paused one.
  const fileDocument = () =>
    buildDocument(
      "r",
      [
        chapter(0, [["e4", "e5", "Nf3"]]),
        // 2. Nc3 is a side line of its chapter.
        chapter(1, [
          ["e4", "c5"],
          ["e4", "e5", "Nc3"],
        ]),
        chapter(2, [["e4", "e5", "Bc4"], ["d4"]], true),
      ],
      null,
    );
  const open = async (
    kind: "repertoireTree" | "file" | "none",
    shown: import("@/state/repertoireDocument").RepertoireDocument,
    // A tab's tree is stored: a test that must not see another one's edits names its own.
    tab = `one-move-${kind}-${shown.status}`,
  ) => {
    documentOverride.current = shown;
    const initial = structuredClone(fileDocument().tree!);
    initial.headers.orientation = "white";
    let tree!: TreeStore;
    const { file } = repertoireFileOrigin(3) as Extract<Tab["gameOrigin"], { kind: "file" }>;
    const origin: Tab["gameOrigin"] =
      kind === "file" ? { kind, file, gameNumber: 0 } : kind === "none" ? { kind } : { kind, file };
    await renderRepertoireInfo(
      initial,
      tab,
      (value) => {
        tree = value;
      },
      undefined,
      origin,
    );
    await flush();
    const count = host.querySelector("[data-open-several-replies]")?.textContent;
    await act(async () => host.querySelector<HTMLElement>("[data-open-several-replies]")!.click());
    await vi.waitFor(() => expect(host.querySelector("[data-several-replies]")).not.toBeNull());
    return { tree, count };
  };
  const trainMain = () => host.querySelector<HTMLElement>("[data-replies-train-main]");

  test("a tree tab leaves paused chapters' moves out, pauses the others and counts what is open", async () => {
    const { tree, count } = await open("repertoireTree", fileDocument());
    expect(count).toMatch(/1$/);
    expect(host.textContent).not.toContain("Replies.ChapterOnly");
    // While a Read command is being saved nothing can be paused.
    const saving = { readCommandSave: {} } as unknown as Partial<ReturnType<TreeStore["getState"]>>;
    await act(async () => tree.setState(saving));
    expect(trainMain()).toBeNull();
    await act(async () => tree.setState({ readCommandSave: null }));
    await act(async () => trainMain()!.click());
    // An edit the panel has not drawn yet: its paths are another tree's, so nothing is written.
    await act(async () => {
      tree.getState().setPositionName([0], "Open");
      host.querySelector<HTMLElement>("[data-replies-apply]")!.click();
    });
    const knight = () => tree.getState().root.children[0].children[0].children[1];
    expect([knight().san, knight().trainingPaused]).toEqual(["Nc3", undefined]);
    await act(async () => trainMain()!.click());
    await act(async () => host.querySelector<HTMLElement>("[data-replies-apply]")!.click());
    const replies = tree.getState().root.children[0].children[0].children;
    expect(replies.map((node) => [node.san, node.trainingPaused === true])).toEqual([
      ["Nf3", false],
      ["Nc3", true],
      ["Bc4", false],
    ]);
    await act(async () => host.querySelector<HTMLElement>("[data-repertoire-list-back]")!.click());
    expect(host.querySelector("[data-open-several-replies]")?.textContent).toMatch(/0$/);
  });

  test("a tree tab leaves a chapter's own main line unticked and names the chapters", async () => {
    const own = buildDocument(
      "r",
      [chapter(0, [["e4", "e5", "Nf3"]]), chapter(1, [["e4", "e5", "Nc3"]])],
      null,
    );
    await open("repertoireTree", own, "one-move-own-chapter");
    await act(async () => trainMain()!.click());
    const entry = host.querySelector('[data-replies-entry="0.0"]')!;
    expect(entry.querySelector<HTMLInputElement>("[data-replies-tick]")?.checked).toBe(false);
    expect(entry.querySelectorAll("[data-replies-main-line]")).toHaveLength(2);
  });

  test("a tree tab whose file cannot be read as a tree pauses nothing and says so", async () => {
    await open("repertoireTree", {
      ...fileDocument(),
      tree: null,
      noTree: { reason: "bound", bound: "games" },
    });
    expect(trainMain()).toBeNull();
    expect(host.textContent).toContain("Replies.PauseUnavailable");
  });

  test("a chapter's own tab says that it covers this chapter only", async () => {
    const { count } = await open("file", fileDocument());
    expect(trainMain()).not.toBeNull();
    expect(host.textContent).toContain("Replies.ChapterOnly");
    // Its own practice ignores a chapter's pause, and so does the list: 1. d4 and 2. Bc4 count.
    expect(count).toMatch(/2$/);
  });

  test("a chapter's tab pauses without the file's tree, a board without a file never", async () => {
    await open("file", { ...fileDocument(), tree: null, noTree: { reason: "starts" } });
    expect(trainMain()).not.toBeNull();
    expect(host.textContent).not.toContain("Replies.PauseUnavailable");
    await act(async () => root.unmount());
    root = createRoot(host);
    await open("none", fileDocument());
    expect(trainMain()).toBeNull();
    expect(host.querySelector("[data-replies-train-only]")).toBeNull();
  });
});

test("the lists open from the panel and go back to it; a confirmed position leaves the count of several replies", async () => {
  const initial = defaultTree();
  initial.root = treeFromLines([
    ["e4", "e5", "Nf3"],
    ["e4", "e5", "Bc4"],
    ["d4", "d5"],
  ]);
  initial.headers.orientation = "white";
  await renderRepertoireInfo(initial, "repertoire-info-lists");
  await flush();
  const pane = () => host.querySelector("[data-repertoire-pane]")!;
  expect(pane().textContent).not.toMatch(/Replies\.(Desc|ShowSettled|Empty)/);
  expect(host.querySelector("[data-several-replies]")).toBeNull();
  // The start (1. e4, 1. d4) and after 1. e4 e5 (2. Nf3, 2. Bc4).
  const repliesRow = () => host.querySelector("[data-open-several-replies]")?.textContent;
  expect(repliesRow()).toBe("Board.Repertoire.Replies.OpenBoard.Repertoire.Check.RepliesDesc2");

  const openLines = host.querySelector<HTMLElement>("[data-open-lines]")!;
  expect(openLines.dataset.tooltip).toBe("Board.Repertoire.Lines.OpenHint");
  await act(async () => openLines.click());
  // The list loads on first use.
  await vi.waitFor(() => expect(host.querySelector("[data-repertoire-lines]")).not.toBeNull());
  expect(host.querySelector("[data-repertoire-table]")).toBeNull();
  await act(async () => host.querySelector<HTMLElement>("[data-repertoire-list-back]")!.click());
  expect(host.querySelector("[data-repertoire-table]")).not.toBeNull();

  // jsdom lays nothing out; the replies list virtualises its entries by `offsetHeight`.
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-replies-scroll") ? 400 : 60;
    },
  });
  onTestFinished(() => {
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  });
  await act(async () => host.querySelector<HTMLElement>("[data-open-several-replies]")!.click());
  // The list loads on first use.
  await vi.waitFor(() => expect(host.querySelector("[data-replies-reply]")).not.toBeNull());
  // A reply is a clicked move: it goes there with its sound; the position entry stays silent.
  mocks.playSound.mockClear();
  await act(async () =>
    host.querySelector<HTMLElement>('[data-replies-entry="0.0"] [data-replies-position]')!.click(),
  );
  expect(mocks.playSound).not.toHaveBeenCalled();
  await act(async () => host.querySelector<HTMLElement>('[data-replies-reply="Bc4"]')!.click());
  expect(mocks.playSound).toHaveBeenCalledExactlyOnceWith(false, false);
  await act(async () =>
    host.querySelector<HTMLElement>('[data-replies-entry="0.0"] [data-replies-confirm]')!.click(),
  );
  await act(async () => host.querySelector<HTMLElement>("[data-repertoire-list-back]")!.click());
  expect(host.querySelector("[data-several-replies]")).toBeNull();
  expect(repliesRow()).toBe("Board.Repertoire.Replies.OpenBoard.Repertoire.Check.RepliesDesc1");
});

/** Serves the games of each move per board state, and finds the next gap for real. */
async function serveGapGames(movesByState: ReadonlyMap<string, [san: string, games: number][]>) {
  mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves: (movesByState.get(getBoardState(fen)) ?? []).map(([move, white]) => ({
        move,
        white,
        draw: 0,
        black: 0,
      })),
    })),
  );
  const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
  mocks.findNextGap.mockImplementation(actual.findNextGap);
}

test("a gap names the opponent move without an answer and its games; a covered share shows as a number", async () => {
  const initial = defaultTree();
  // 1. e4 e5 is answered, 1... c5 is not held, and 1... c6 ends at White's turn.
  initial.root = treeFromLines([
    ["e4", "e5", "Nf3"],
    ["e4", "c6"],
  ]);
  initial.headers.orientation = "white";
  const afterE4 = getBoardState(getNodeAtPath(initial.root, [0]).fen);
  const afterC6 = getBoardState(getNodeAtPath(initial.root, [0, 1]).fen);
  const afterE5 = getBoardState(getNodeAtPath(initial.root, [0, 0]).fen);
  const start = getBoardState(initial.root.fen);
  const moves: Record<string, [string, number][]> = {
    [start]: [["e4", 1000]],
    [afterE4]: [
      ["d5", 150],
      ["c5", 500],
      ["d6", 100],
      ["e5", 300],
      ["c6", 200],
    ],
    [afterE5]: [["Nf3", 300]],
    [afterC6]: [["d4", 200]],
  };
  await serveGapGames(new Map(Object.entries(moves)));
  let tree!: TreeStore;
  await renderRepertoireInfo(initial, "repertoire-info-gap-names", (value) => {
    tree = value;
  });
  await sendWaiting();
  await flush();
  const rows = () =>
    Array.from(host.querySelectorAll("[data-repertoire-gaps] button"), (row) => row.textContent);
  expect(rows()).toEqual([
    "Board.Practice.Build.BiggestGapBoard.Repertoire.Gaps.NoAnswerAfter(1... c5|1. e4) · Common.Games: 500",
    "Board.Practice.Build.NextGapBoard.Repertoire.Gaps.NoAnswer(1... c6) · Common.Games: 200",
  ]);
  // 300 of the 1,250 games after 1. e4 are answered, and the share is never rounded up.
  expect(
    host.querySelector('[data-repertoire-row="e4"] [data-move-row-coverage]')?.textContent,
  ).toBe("24%");
  await act(async () => host.querySelector<HTMLElement>("[data-repertoire-gaps] button")!.click());
  expect(tree.getState().position).toEqual([0]);
  await act(async () => tree.getState().goToStart());
  await act(async () =>
    host.querySelectorAll<HTMLElement>("[data-repertoire-gaps] button")[1].click(),
  );
  expect(tree.getState().position).toEqual([0, 1]);
});

describe("an opponent move without an answer right at the start position", () => {
  const START_ROW = "Board.Repertoire.Gaps.NoAnswer(2. Nc3)Common.Games: 2,500";
  const DEEPER_ROW =
    "Board.Practice.Build.BiggestGapBoard.Repertoire.Gaps.NoAnswerAfter(3. Bb5|2... d6) · Common.Games: 60";

  /** A Black repertoire with the given lines, Start and games per position (by path). */
  async function renderBlackRepertoire(
    id: string,
    {
      fen,
      lines = [["e4", "c5", "Nf3", "d6"]],
      start,
      games,
    }: {
      fen?: string;
      lines?: string[][];
      start: number[];
      games: [path: number[], [string, number][]][];
    },
  ) {
    const initial = defaultTree(fen);
    initial.root = treeFromLines(lines, fen);
    initial.headers.orientation = "black";
    initial.headers.start = start;
    const byPosition = new Map(
      games.map(([path, moves]) => [getBoardState(getNodeAtPath(initial.root, path).fen), moves]),
    );
    await serveGapGames(byPosition);
    let tree!: TreeStore;
    await renderRepertoireInfo(initial, id, (value) => {
      tree = value;
    });
    await act(async () => tree.getState().goToMove(start));
    await sendWaiting();
    return tree;
  }
  const rows = () =>
    Array.from(
      host.querySelectorAll("[data-repertoire-gaps] button, [data-start-gap]"),
      (row) => row.textContent,
    );
  const startRow = () => host.querySelector<HTMLElement>("[data-start-gap]");

  test("it has a row of its own above the biggest gap, which stays on the deeper one", async () => {
    const tree = await renderBlackRepertoire("start-gap-deeper", {
      start: [0, 0],
      games: [
        [
          [0, 0],
          [
            ["Nf3", 5000],
            ["Nc3", 2500],
          ],
        ],
        [[0, 0, 0], [["d6", 5000]]],
        [[0, 0, 0, 0], [["Bb5", 60]]],
      ],
    });
    expect(rows()).toEqual([START_ROW, DEEPER_ROW]);
    // At the start position there is nowhere to go; from elsewhere the row leads there.
    expect(startRow()!.tagName).toBe("DIV");
    await act(async () => tree.getState().goToMove([0, 0, 0]));
    await flush();
    expect(startRow()!.tagName).toBe("BUTTON");
    await act(async () => startRow()!.click());
    expect(tree.getState().position).toEqual([0, 0]);
  });

  test("a trial move played at the start leaves the row a way back", async () => {
    const tree = await renderBlackRepertoire("start-gap-trial", {
      start: [0, 0],
      games: [
        [
          [0, 0],
          [
            ["Nf3", 5000],
            ["Nc3", 2500],
          ],
        ],
      ],
    });
    await act(async () => tree.getState().setEditMode("read"));
    await flush();
    expect(startRow()!.tagName).toBe("DIV");
    await act(async () => tree.getState().makeMove({ payload: "Nc3" }));
    await flush();
    expect(tree.getState().readLine?.ply).toBe(1);
    expect(startRow()!.tagName).toBe("BUTTON");
    await act(async () => startRow()!.click());
    await flush();
    expect(tree.getState().readLine?.ply ?? 0).toBe(0);
    expect(startRow()!.tagName).toBe("DIV");
  });

  test("the move is numbered from the file's own start position", async () => {
    const fen = "4k3/8/8/8/8/8/4P3/4K3 w - - 0 12";
    await renderBlackRepertoire("start-gap-custom-root", {
      fen,
      lines: [["e4", "Ke7"]],
      start: [],
      games: [
        [
          [],
          [
            ["e4", 900],
            ["e3", 700],
          ],
        ],
      ],
    });
    expect(rows()).toEqual(["Board.Repertoire.Gaps.NoAnswer(12. e3)Common.Games: 700"]);
  });

  test("without a deeper gap the row stands alone", async () => {
    await renderBlackRepertoire("start-gap-alone", {
      start: [0, 0],
      games: [
        [
          [0, 0],
          [
            ["Nf3", 5000],
            ["Nc3", 2500],
          ],
        ],
        [[0, 0, 0], [["d6", 5000]]],
      ],
    });
    expect(rows()).toEqual([START_ROW]);
    expect(host.textContent).not.toContain("Board.Practice.Build.NoGapsFound");
  });

  test("a whole file without a Start names the missing first move", async () => {
    await renderBlackRepertoire("start-gap-root", {
      start: [],
      games: [
        [
          [],
          [
            ["e4", 9000],
            ["d4", 7000],
          ],
        ],
      ],
    });
    expect(rows()).toEqual(["Board.Repertoire.Gaps.NoAnswer(1. d4)Common.Games: 7,000"]);
  });

  test("no row when every common move is answered", async () => {
    await renderBlackRepertoire("start-gap-answered", {
      start: [0, 0],
      games: [
        [
          [0, 0],
          [
            ["Nf3", 5000],
            ["Nc3", 1],
          ],
        ],
        [[0, 0, 0], [["d6", 5000]]],
        [[0, 0, 0, 0], [["Bb5", 60]]],
      ],
    });
    expect(rows()).toEqual([DEEPER_ROW]);
  });

  test("no row when the Start is on the player's own turn", async () => {
    await renderBlackRepertoire("start-gap-own-turn", {
      lines: [["e4"]],
      start: [0],
      games: [[[0], [["c5", 5000]]]],
    });
    // The coverage is there: 5,000 games without a reply, but no opponent move is missing.
    expect(lastCoverage().missingGamesMap.get("0")).toBe(5000);
    expect(lastCoverage().missingMovesMap.has("0")).toBe(false);
    expect(host.querySelector("[data-repertoire-gaps]")).toBeNull();
  });

  test("no row while the tree is empty", async () => {
    await renderBlackRepertoire("start-gap-empty", {
      lines: [],
      start: [],
      games: [[[], [["e4", 9000]]]],
    });
    expect(lastCoverage().missingMovesMap.get("")).toBe("e4");
    expect(startRow()).toBeNull();
  });
});

test("the next gap has no row of its own when it is the biggest one", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "repertoire-info-one-gap", (value) => {
    tree = value;
  });
  // Without 1. e4 one gap is left, after 1. d4: the biggest and the next.
  mocks.findNextGap.mockReturnValue([0]);
  await act(async () => tree.getState().deleteMove([0]));
  await act(async () => tree.getState().goToStart());
  await sendWaiting();
  const rows = Array.from(
    host.querySelectorAll("[data-repertoire-gaps] button"),
    (row) => row.textContent,
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]).toContain("Board.Practice.Build.BiggestGap");
});

test("the button under the named positions names the board's position, and the start has none", async () => {
  const initial = defaultTree();
  initial.root = treeFromLines([["e4", "e5"]]);
  initial.headers.orientation = "white";
  let tree!: TreeStore;
  await renderRepertoireInfo(initial, "repertoire-info-name-button", (value) => {
    tree = value;
  });
  await flush();
  const button = () => host.querySelector<HTMLElement>("[data-name-position]");
  expect(button()).toBeNull();
  await act(async () => tree.getState().goToMove([0]));
  await flush();
  expect(button()!.textContent).toBe("Notation.Name.Title");
  await act(async () => button()!.click());
  const input = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Open");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => input.form!.requestSubmit());
  await flush();
  expect(tree.getState().getNode([0])?.positionName).toBe("Open");
  expect(button()!.textContent).toBe("Notation.Name.RenameTitle");
});

test.each([
  [0.004, "<1%"],
  [0.999, "99%"],
  [1, "100%"],
])("a coverage of %s shows as %s", async (share, text) => {
  const initial = defaultTree();
  initial.root = treeFromLines([["e4", "e5", "Nf3"]]);
  initial.headers.orientation = "white";
  const start = getBoardState(initial.root.fen);
  const afterE4 = getBoardState(getNodeAtPath(initial.root, [0]).fen);
  const answered = Math.round(share * 100_000);
  mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves: (getBoardState(fen) === start
        ? [["e4", 100_000] as const]
        : getBoardState(fen) === afterE4
          ? [["e5", answered] as const, ["c5", 100_000 - answered] as const]
          : []
      ).map(([move, white]) => ({ move, white, draw: 0, black: 0 })),
    })),
  );
  await renderRepertoireInfo(initial, `repertoire-info-coverage-${share}`);
  await sendWaiting();
  await flush();
  expect(
    host.querySelector('[data-repertoire-row="e4"] [data-move-row-coverage]')?.textContent,
  ).toBe(text);
});

test("the check rows are links only while there is something to see", async () => {
  const initial = defaultTree();
  initial.root = treeFromLines([["e4", "e5", "Nf3"]]);
  initial.headers.orientation = "white";
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(
    initial,
    "repertoire-info-check-rows",
    (value) => {
      tree = value;
    },
    undefined,
    repertoireFileOrigin(1),
  );
  await flush();
  const replies = () => host.querySelector<HTMLElement>("[data-open-several-replies]")!;
  const open = () => host.querySelector<HTMLElement>("[data-next-open-variation]")!;
  expect([replies().tagName, open().tagName]).toEqual(["DIV", "DIV"]);
  expect(open().textContent).toMatch(/0$/);

  // 2. Bc4 beside 2. Nf3 is both: a second own move and a side line one move long.
  await act(async () => tree.getState().goToMove([0, 0]));
  await act(async () => tree.getState().makeMove({ payload: "Bc4" }));
  await act(async () => tree.getState().goToStart());
  await flush();
  expect([replies().tagName, open().tagName]).toEqual(["BUTTON", "BUTTON"]);
  await act(async () => open().click());
  expect(tree.getState().position).toEqual([0, 0, 1]);

  // Once confirmed nothing is left to check, but the list can still show it.
  const { severalReplies } =
    await vi.importActual<typeof import("@/utils/repertoireLines")>("@/utils/repertoireLines");
  const [entry] = severalReplies(tree.getState().root, "white");
  await act(async () => atoms.set(confirmedRepliesAtom, [entry.key]));
  expect(replies().textContent).toMatch(/0$/);
  expect(replies().tagName).toBe("BUTTON");
});

test("an empty tree offers neither list", async () => {
  await renderRepertoireInfo(defaultTree(), "repertoire-info-empty-lists");
  await flush();
  expect(host.querySelector("[data-open-lines]")).toBeNull();
  expect(host.querySelector("[data-open-several-replies]")).toBeNull();
});

test("an opponent move into a position held after another move order is a held, covered transposition, and a click goes there without adding a move", async () => {
  // White holds 1. Nf3 d5 2. g3 e6 3. Bg2 and 1. Nf3 e6 2. g3; 2... d5 here reaches the position
  // after 2... e6 of the first order (f-20261212-13).
  const builder = treeOf([
    ["Nf3", "d5", "g3", "e6", "Bg2"],
    ["Nf3", "e6", "g3"],
  ]);
  builder.getState().goToMove([0, 1, 0]);
  builder.getState().save();
  const initial = builder.getState();
  const g3 = getNodeAtPath(initial.root, [0, 1, 0]);
  const target = getNodeAtPath(initial.root, [0, 0, 0, 0]);
  statisticsFixture(
    new Map([
      [getBoardState(g3.fen), ["d5"]],
      [getBoardState(target.fen), ["Bg2"]],
    ]),
  );
  let tree!: TreeStore;
  await renderRepertoireInfo(initial, "transposing-opponent-move", (value) => {
    tree = value;
  });
  await flush();
  const row = () => host.querySelector<HTMLElement>('[data-repertoire-row="d5"]');
  await vi.waitFor(() => expect(row()?.hasAttribute("data-in-repertoire")).toBe(true));
  expect(row()!.getAttribute("data-tooltip")).toBe("Notation.Transposition");
  await vi.waitFor(() => expect(lastCoverage().coverageMap.get("0,1,0")).toBe(1));
  const before = tree.getState().root;
  await act(async () => row()!.click());
  expect(tree.getState().position).toEqual([0, 0, 0, 0]);
  expect(tree.getState().root).toBe(before);
});

test("an opponent move back into the root position goes to the root without adding a move", async () => {
  // 1. Nf3 Nf6 2. Ng1: 2... Ng8 reaches the start position, whose path is [].
  const builder = treeOf([["Nf3", "Nf6", "Ng1"]]);
  builder.getState().goToMove([0, 0, 0]);
  builder.getState().save();
  const initial = builder.getState();
  statisticsFixture(
    new Map([[getBoardState(getNodeAtPath(initial.root, [0, 0, 0]).fen), ["Ng8"]]]),
  );
  let tree!: TreeStore;
  await renderRepertoireInfo(initial, "transposing-into-root", (value) => {
    tree = value;
  });
  await flush();
  const row = () => host.querySelector<HTMLElement>('[data-repertoire-row="Ng8"]');
  await vi.waitFor(() => expect(row()?.hasAttribute("data-in-repertoire")).toBe(true));
  const before = tree.getState().root;
  await act(async () => row()!.click());
  expect(tree.getState().position).toEqual([]);
  expect(tree.getState().root).toBe(before);
});

test("publishes cursor figures for Read right-arrow navigation and clears them when absent or unmounted", async () => {
  const initial = defaultTree();
  initial.root = treeFromLines([
    ["e4", "e5"],
    ["d4", "d5"],
  ]);
  const rootBoardState = getBoardState(initial.root.fen);
  mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves:
        fen === rootBoardState
          ? [
              { move: "e4", white: 10, draw: 5, black: 3 },
              { move: "d4", white: 20, draw: 10, black: 5 },
            ]
          : [],
    })),
  );
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(initial, "read-next-move-figures", (value) => {
    tree = value;
  });
  await flush();

  expect(tree.getState().nextMoveFigures).toEqual({
    boardState: rootBoardState,
    games: { e4: 18, d4: 35 },
  });

  await act(async () => {
    tree.getState().setEditMode("read");
  });
  await act(async () => {
    tree.getState().goToNext();
  });
  expect(tree.getState().position).toEqual([1]);
  expect(tree.getState().currentNode().san).toBe("d4");

  await act(async () => {
    tree.getState().goToStart();
  });
  await flush();
  expect(tree.getState().nextMoveFigures).toEqual({
    boardState: rootBoardState,
    games: { e4: 18, d4: 35 },
  });

  // Clearing the reference database makes the cursor entry absent, clearing nextMoveFigures.
  await act(async () => atoms.set(referenceDbAtom, null));
  await flush();
  expect(tree.getState().nextMoveFigures).toBeNull();

  await act(async () => atoms.set(referenceDbAtom, database));
  await flush();
  expect(tree.getState().nextMoveFigures).toEqual({
    boardState: rootBoardState,
    games: { e4: 18, d4: 35 },
  });

  await act(async () => root.unmount());
  expect(tree.getState().nextMoveFigures).toBeNull();
});

test("in Read on a move beside the repertoire the table lists only the shown position's reference moves (row 75)", async () => {
  const initial = defaultTree();
  initial.root = treeFromLines([
    ["e4", "e5"],
    ["d4", "d5"],
  ]);
  const afterC4 = getBoardState("rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1");
  mocks.searchPositionsCounts.mockImplementation(async (_db: unknown, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      moves:
        fen === afterC4
          ? [
              { move: "e5", white: 4, draw: 2, black: 2 },
              { move: "c5", white: 3, draw: 1, black: 1 },
            ]
          : [],
    })),
  );
  let tree!: TreeStore;
  await renderRepertoireInfo(initial, "read-trial-move", (value) => {
    tree = value;
  });
  await flush();
  await act(async () => {
    tree.getState().setEditMode("read");
  });
  const before = tree.getState().root;
  await act(async () => tree.getState().makeMove({ payload: "c4" }));
  await flush();
  const row = (san: string) => host.querySelector<HTMLElement>(`[data-repertoire-row="${san}"]`);
  await vi.waitFor(() => expect(row("e5")).not.toBeNull());
  expect(row("c5")).not.toBeNull();
  // The tree's own moves at the anchor (1. e4, 1. d4) are not this position's.
  expect(host.querySelector("[data-in-repertoire]")).toBeNull();
  expect(row("e4")).toBeNull();
  // Nor can the position on the board take a name: the tree does not hold it.
  expect(host.querySelector("[data-name-position]")).toBeNull();
  await act(async () => row("e5")!.click());
  expect(tree.getState().readLine?.nodes.map((node) => node.san)).toEqual(["c4", "e5"]);
  expect(tree.getState().root).toBe(before);
});

test("in Read on an empty tree, a start preset switches to Edit and plays its moves", async () => {
  const initial = defaultTree();
  initial.headers.orientation = "white";
  let tree!: TreeStore;
  await renderRepertoireInfo(initial, "read-start-preset", (value) => {
    tree = value;
  });
  await flush();
  await act(async () => {
    tree.getState().setEditMode("read");
  });

  const preset = [...host.querySelectorAll("button")].find(
    (element) => element.textContent === "Italian Game",
  )!;
  expect(preset).toBeDefined();
  await act(async () => preset.click());

  const state = tree.getState();
  expect(state.editMode).toBe("edit");
  expect(state.position).toHaveLength(5);
  expect(state.currentNode().san).toBe("Bc4");
  expect(state.headers.start).toEqual(state.position);
  expect(state.dirty).toBe(true);
  expect(state.readLine).toBeNull();
});

test("a repertoire's tree tab switches between its tree and its games (f-20261212-08)", async () => {
  const file = {
    type: "file" as const,
    handle: { id: { id: "tree-switch" }, kind: "fileWorkspace" as const },
    name: "Switch.pgn",
    numGames: 3,
    metadata: { type: "repertoire" as const, tags: [] },
    lastModified: 1,
  };
  await renderRepertoireInfo(defaultTree(), "tree-switch", undefined, undefined, {
    kind: "repertoireTree",
    file,
  });
  expect(host.querySelector('[data-testid="games-view"]')).toBeNull();
  const games = [...host.querySelectorAll("label")].find(
    (label) => label.textContent === "Repertoire.View.Games",
  );
  expect(games).toBeDefined();
  await act(async () => games!.click());
  await vi.waitFor(() =>
    expect(host.querySelector('[data-testid="games-view"]')?.textContent).toBe("Switch.pgn"),
  );
});

test("a tree tab's Folders view is the lines list: from the view switch, over an open list, hidden with the moves", async () => {
  const file = {
    type: "file" as const,
    handle: { id: { id: "tree-folders" }, kind: "fileWorkspace" as const },
    name: "Folders.pgn",
    numGames: 1,
    metadata: { type: "repertoire" as const, tags: [] },
    lastModified: 1,
  };
  const initial = defaultTree();
  initial.root = treeFromLines([
    ["e4", "e5", "Nf3"],
    ["e4", "e5", "Bc4"],
    ["d4", "d5"],
  ]);
  initial.headers.orientation = "white";
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(
    initial,
    "tree-folders",
    (value) => {
      tree = value;
    },
    undefined,
    { kind: "repertoireTree", file },
  );
  await flush();
  const label = (name: string) =>
    [...host.querySelectorAll("label")].find((element) => element.textContent === name)!;
  const lineCards = () => mocks.lineCardPositions.spy!.mock.calls.length;
  mocks.lineCardPositions.spy!.mockClear();
  // jsdom lays nothing out; the lines list virtualises its rows by `offsetHeight`.
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-lines-scroll") ? 400 : 30;
    },
  });
  onTestFinished(() => {
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  });

  // The Tree view computes no line's card positions; Folders takes over an open list.
  await act(async () => host.querySelector<HTMLElement>("[data-open-several-replies]")!.click());
  await vi.waitFor(() => expect(host.querySelector("[data-several-replies]")).not.toBeNull());
  expect(lineCards()).toBe(0);
  await act(async () => label("Repertoire.View.Folders").click());
  await vi.waitFor(() => expect(host.querySelector("[data-repertoire-lines]")).not.toBeNull());
  expect(host.querySelector("[data-several-replies]")).toBeNull();
  // The view switch is the way back: the list has no back button.
  expect(host.querySelector("[data-repertoire-list-back]")).toBeNull();
  expect(host.querySelector("[data-folder-header]")).not.toBeNull();
  const computed = lineCards();
  expect(computed).toBeGreaterThan(0);
  // Moving the cursor lists other lines from the same card positions.
  await act(async () => tree.getState().goToMove([0]));
  await flush();
  expect(host.querySelectorAll("[data-line-row]")).toHaveLength(2);
  expect(lineCards()).toBe(computed);

  // Back on Tree the table shows, not the list that was open before.
  await act(async () => label("Repertoire.View.Tree").click());
  expect(host.querySelector("[data-repertoire-table]")).not.toBeNull();
  expect(host.querySelector("[data-several-replies]")).toBeNull();
  await act(async () => tree.getState().goToMove([1]));
  await flush();
  expect(lineCards()).toBe(computed);
  // The view switch is the one way to the lines: the table offers no second one.
  expect(host.querySelector("[data-open-lines]")).toBeNull();
  await act(async () => label("Repertoire.View.Folders").click());
  expect(atoms.get(repertoireViewFamily("tab"))).toBe("folders");
  await vi.waitFor(() => expect(host.querySelector("[data-repertoire-lines]")).not.toBeNull());
  // While the moves are hidden the Folders view shows the placeholder, as the table does.
  await act(async () => atoms.set(invisibleFamily("tab"), true));
  expect(host.querySelector("[data-repertoire-placeholder]")).not.toBeNull();
  expect(host.querySelector("[data-repertoire-lines]")).toBeNull();
  invisibleFamily.remove("tab");
  repertoireViewFamily.remove("tab");
});

test.each([
  { origin: "repertoireTree", numGames: 1, views: ["Tree", "Games", "Folders"] },
  { origin: "file", numGames: 2, views: ["ThisChapter", "Games"] },
  { origin: "file", numGames: 1, views: [] },
] as const)("a $origin tab of $numGames game(s) offers the views $views", async (tab) => {
  const shownFile = {
    type: "file" as const,
    handle: { id: { id: "views" }, kind: "fileWorkspace" as const },
    name: "Views.pgn",
    numGames: tab.numGames,
    metadata: { type: "repertoire" as const, tags: [] },
    lastModified: 1,
  };
  await renderRepertoireInfo(
    defaultTree(),
    `views-${tab.origin}-${tab.numGames}`,
    undefined,
    undefined,
    tab.origin === "file"
      ? { kind: "file", file: shownFile, gameNumber: 0 }
      : { kind: "repertoireTree", file: shownFile },
  );
  await flush();
  expect(
    [...host.querySelectorAll("[data-repertoire-view] label")].map((label) => label.textContent),
  ).toEqual(tab.views.map((view) => `Repertoire.View.${view}`));
  // Only the tab of one of several chapters needs a way to the repertoire.
  expect(host.querySelectorAll("[data-back-to-repertoire]")).toHaveLength(
    tab.origin === "file" && tab.numGames > 1 ? 1 : 0,
  );
});

test("the button with the repertoire's name opens the repertoire's own tab", async () => {
  const file = {
    type: "file" as const,
    handle: { id: { id: "back" }, kind: "fileWorkspace" as const },
    name: "Caro Kann.pgn",
    numGames: 2,
    metadata: { type: "repertoire" as const, tags: [] },
    lastModified: 1,
  };
  await renderRepertoireInfo(defaultTree(), "back", undefined, undefined, {
    kind: "file",
    file,
    gameNumber: 1,
  });
  await flush();
  const back = host.querySelector<HTMLButtonElement>("[data-back-to-repertoire]")!;
  expect(back.textContent).toBe("Caro Kann");
  mocks.openFile.mockReset().mockResolvedValue("tree-tab");
  await act(async () => back.click());
  // Without a game number a repertoire file opens, or shows, its tree tab.
  expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(file, expect.any(Function));
});

test("the Games view of a game's tab reads the document at the tab's checked revision", async () => {
  setFileFreshness("tab", "verified", { verifiedRevision: "r1" });
  onTestFinished(() => {
    removeFileFreshness("tab");
    repertoireViewFamily.remove("tab");
  });
  repertoireViewFamily.remove("tab");
  const atoms = await renderRepertoireInfo(defaultTree(), "games-revision", undefined, undefined, {
    kind: "file",
    file: {
      type: "file",
      handle: { id: { id: "games-revision" }, kind: "fileWorkspace" },
      name: "Revision.pgn",
      numGames: 2,
      metadata: { type: "repertoire", tags: [] },
      lastModified: 1,
    },
    gameNumber: 0,
  });
  await act(async () => atoms.set(repertoireViewFamily("tab"), "games"));
  await vi.waitFor(() => expect(host.querySelector('[data-testid="games-view"]')).not.toBeNull());
  expect(askedRevisions.at(-1)).toBe("r1");
  await act(async () => setFileFreshness("tab", "verified", { verifiedRevision: "r2" }));
  expect(askedRevisions.at(-1)).toBe("r2");
});

test("Train on a folder hands Practice the folder's cards for this tree; the deck and a running save reach the list", async () => {
  // A game tab: its lines list opens in place, grouped by folder.
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  builder.getState().goToStart();
  expect(builder.getState().makeMoves({ payload: ["e4", "c5", "Nf3"] }).success).toBe(true);
  builder.getState().goToStart();
  builder.getState().save();
  const initial = builder.getState();
  const afterE5 = getBoardState(initial.root.children[0].children[0].fen);
  // The card after 1... e5 is due; the one after 1... c5 was never practised.
  const deck = buildFromTree(initial.root, "white", []).map((position) =>
    getBoardState(position.fen) === afterE5
      ? { ...position, card: { ...createEmptyCard(), reps: 1, due: new Date(Date.now() - 60_000) } }
      : position,
  );
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.hasAttribute("data-lines-scroll") ? 400 : 30;
    },
  });
  onTestFinished(() => {
    if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
  });
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(
    initial,
    "folder-train",
    (value) => {
      tree = value;
    },
    undefined,
    { kind: "none" },
    deck,
  );
  await flush();
  await act(async () => host.querySelector<HTMLElement>("[data-open-lines]")!.click());
  await vi.waitFor(() => expect(host.querySelector("[data-folder-header]")).not.toBeNull());
  // A game tab's list keeps its way back.
  expect(host.querySelector("[data-repertoire-list-back]")).not.toBeNull();
  const main = host.querySelector<HTMLElement>('[data-folder-header=""]')!;
  // The deck's states reach the list: its learned and due figures show, and Train can start.
  expect(main.querySelector("[data-folder-due]")).not.toBeNull();
  expect(main.querySelector("[data-folder-learned]")).not.toBeNull();
  expect(main.querySelector<HTMLButtonElement>("[data-folder-train]")?.disabled).toBe(false);

  await act(async () => main.querySelector<HTMLElement>("[data-folder-train]")!.click());
  // Practice gets the folder and where its lines are listed, and reads their cards itself.
  expect(atoms.get(practiceStartRequestFamily("tab"))).toEqual({
    documentId: tree.getState().documentId,
    tokens: [],
    folder: "",
  });
  expect(atoms.get(tabFamily("tab"))).toBe("practice");
  practiceStartRequestFamily.remove("tab");

  // A named folder below a position: the request names that folder and the position's moves.
  await act(async () => tree.getState().setFolderMarks([{ path: [0, 1], folder: "Sicilian" }]));
  await act(async () => tree.getState().goToMove([0]));
  await flush();
  const sicilian = await vi.waitFor(() => {
    const found = host.querySelector<HTMLElement>('[data-folder-header="Sicilian"]');
    expect(found).not.toBeNull();
    return found!;
  });
  await act(async () => sicilian.querySelector<HTMLElement>("[data-folder-train]")!.click());
  expect(atoms.get(practiceStartRequestFamily("tab"))).toEqual({
    documentId: tree.getState().documentId,
    tokens: focusTokens(tree.getState().root, [0]),
    folder: "Sicilian",
  });
  practiceStartRequestFamily.remove("tab");

  // Every card practised and not due yet: the deck's states say there is nothing to train (an
  // empty status map would count both cards as new).
  const practised = { ...createEmptyCard(), reps: 1, due: new Date(Date.now() + 86_400_000) };
  await act(async () =>
    atoms.set(deckAtomFamily({ file: "", deck: "file" }), {
      positions: deck.map((position) => ({ ...position, card: practised })),
      revision: 1,
      generation: 0,
      unappliedReviews: 0,
      orphansAcknowledged: true,
      status: "ready",
    }),
  );
  await act(async () => tree.getState().goToMove([]));
  await flush();
  const mainTrain = () =>
    host.querySelector<HTMLButtonElement>('[data-folder-header=""] [data-folder-train]');
  await vi.waitFor(() => expect(mainTrain()?.disabled).toBe(true));
  expect(mainTrain()?.parentElement?.dataset.tooltip).toBe(
    "Board.Repertoire.Folders.TrainNothingDue",
  );
  // The card after 1... e5 falls due a minute ago: read at now, Main has it to train.
  const overdue = { ...createEmptyCard(), reps: 1, due: new Date(Date.now() - 60_000) };
  await act(async () =>
    atoms.set(deckAtomFamily({ file: "", deck: "file" }), {
      positions: deck.map((position) => ({
        ...position,
        card: getBoardState(position.fen) === afterE5 ? overdue : practised,
      })),
      revision: 2,
      generation: 0,
      unappliedReviews: 0,
      orphansAcknowledged: true,
      status: "ready",
    }),
  );
  await vi.waitFor(() => expect(mainTrain()?.disabled).toBe(false));

  // While a command made in Read is being saved, the list offers no Move or Delete.
  await act(async () => host.querySelector<HTMLElement>("[data-line-row]")!.click());
  expect(host.querySelector<HTMLButtonElement>("[data-lines-move]")?.disabled).toBe(false);
  await act(async () => tree.setState({ readCommandSave: 1 }));
  expect(host.querySelector<HTMLButtonElement>("[data-lines-move]")?.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>("[data-lines-delete]")?.disabled).toBe(true);
});

test("a game tab of a repertoire file has no view switch", async () => {
  await renderRepertoireInfo();
  expect(host.textContent).not.toContain("Repertoire.View.Games");
});
