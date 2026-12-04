import { WorkspaceTabScope } from "@/state/tabScope";
import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act, StrictMode, useContext, useLayoutEffect } from "react";
import { useStore } from "zustand";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { TreeStateProvider } from "@/components/common/TreeStateContext";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import { deferTreeView, releaseTreeView } from "@/state/deferredTreeView";
import { tabStorage } from "@/state/store/tabStorage";
import {
  activeTabAtom,
  coverageMinGamesAtom,
  notationFocusFamily,
  referenceDbAtom,
  moveNotationTypeAtom,
  tabsAtom,
} from "@/state/atoms";
import { buildFromTree } from "@/components/files/opening";
import { createEmptyCard } from "ts-fsrs";
import { createNode, defaultTree, getBoardState, getNodeAtPath } from "@/utils/treeReducer";
import { parseUci } from "chessops";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { Tab } from "@/utils/tabs";
import RepertoireInfo from "./RepertoireInfo";
import { PracticeStatisticsContext, type PracticeStatistics } from "./usePracticeStatistics";
import { startFileRevisionPoll } from "@/state/fileFreshness";

const mocks = vi.hoisted(() => ({
  repertoireFileColor: vi.fn(async (): Promise<"white" | "black" | null> => null),
  computeTreeCoverage: vi.fn(),
  fetchPositionMoves: vi.fn(),
  searchPosition: vi.fn(),
  searchPositionsStats: vi.fn(),
  notificationShow: vi.fn(),
  playSound: vi.fn(),
  collection: vi.fn<typeof import("@/platform/tauri").tauri.collectionForDatabase>(
    async () => null,
  ),
  placePracticeCards: { spy: null as null | ReturnType<typeof vi.fn> },
  findNextGap: vi.fn(),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ i18n: { language: "en-US" }, t: (key: string) => key }),
}));
vi.mock("@/components/files/repertoireColor", () => ({
  repertoireFileColor: mocks.repertoireFileColor,
}));
vi.mock("@/utils/db", () => ({ searchPosition: mocks.searchPosition }));
vi.mock("@/utils/sound", () => ({ playSound: mocks.playSound }));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: new Proxy(actual.tauri, {
      get(target, property, receiver) {
        if (property === "searchPositionsStats") return mocks.searchPositionsStats;
        return property === "collectionForDatabase"
          ? mocks.collection
          : Reflect.get(target, property, receiver);
      },
    }),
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
vi.mock("@/utils/repertoire", async () => {
  const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
  return {
    ...actual,
    computeTreeCoverage: mocks.computeTreeCoverage,
    fetchPositionMoves: mocks.fetchPositionMoves,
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
const emptyCoverage = {
  coverageMap: new Map<string, number>(),
  gamesMap: new Map<string, number>(),
  missingGamesMap: new Map<string, number>(),
  dbMovesMap: new Map(),
};

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.collection.mockResolvedValue(null);
  localStorage.clear();
  sessionStorage.clear();
  mocks.fetchPositionMoves.mockResolvedValue({ moves: [], total: 0 });
  mocks.computeTreeCoverage.mockResolvedValue(emptyCoverage);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  localStorage.clear();
  sessionStorage.clear();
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
  nextDue?: number | null,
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
                <RepertoireInfo deckPositions={deckPositions} nextDue={nextDue} />
                <CoverageCommitProbe onCommit={onCommit} />
              </WorkspaceTabScope>
            </CaptureStore>
          </TreeStateProvider>
        </Provider>
      </MantineProvider>,
    );
    await Promise.resolve();
  });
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
  const pending: { signal: AbortSignal; release: () => void; reject: (error: Error) => void }[] =
    [];
  let hold = false;
  mocks.searchPositionsStats.mockImplementation(
    async (
      _database,
      fens: string[],
      _filter: unknown,
      _readOnly: boolean,
      _operation: string,
      { signal }: { signal: AbortSignal },
    ) => {
      if (hold && fens.includes(getBoardState(initial.root.fen))) {
        // Hold the real algorithm at its database boundary, including late obsolete replies.
        await new Promise<void>((release, reject) => pending.push({ signal, release, reject }));
      }
      return fens.map((fen) => ({
        fen,
        openings: (replies.get(fen) ?? []).map((move) => ({ move, white: 100, draw: 0, black: 0 })),
      }));
    },
  );
  const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
  mocks.computeTreeCoverage.mockImplementation(actual.computeTreeCoverage);
  return { initial, pending, hold: () => (hold = true) };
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

test.each(["Save", "autosave"])(
  "%s during actual promoted coverage preserves current paths and reaches terminal loading",
  async (saveKind) => {
    const fixture = await realCoverageFixture();
    let tree!: TreeStore;
    await renderRepertoireInfo(fixture.initial, `coverage-promote-${saveKind}`, (value) => {
      tree = value;
    });
    expect(tree.getState().dirty).toBe(false);
    expect(renderedCoverage("e4")).toBe("100");
    expect(renderedCoverage("d4")).toBe("3");
    expect(host.textContent).not.toContain("Board.Practice.Build.Loading");

    fixture.hold();
    await act(async () => tree.getState().promoteVariation([1]));
    expect(fixture.pending).toHaveLength(1);
    expect(tree.getState().root.children.map((node) => node.san)).toEqual(["d4", "e4"]);
    expect(tree.getState().dirty).toBe(true);
    expect(host.textContent).toContain("Board.Practice.Build.Loading");
    await act(async () => {
      // Both saveToFile routes finish through this store action. Autosave supplies the write stamp.
      tree.getState().save(saveKind === "autosave" ? "b".repeat(64) : undefined);
    });
    expect(tree.getState().dirty).toBe(false);
    await act(async () => {
      for (const request of fixture.pending) request.release();
    });

    // Coverage must follow the move's meaning at its newly derived path.
    expect(renderedCoverage("d4")).toBe("3");
    expect(renderedCoverage("e4")).toBe("100");
    expect(
      moveRow("e4").querySelectorAll('[role="progressbar"]').item(3)?.getAttribute("aria-label"),
    ).toBe("Board.Practice.Build.YourCoverage");
    expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
    const result = await mocks.computeTreeCoverage.mock.results.at(-1)!.value;
    expect([...result.coverageMap.entries()]).toEqual(
      expect.arrayContaining([
        ["0", 0],
        ["1", 1],
        ["1,0", 1],
        ["1,0,0", 1],
      ]),
    );
    await act(async () => moveRow("e4").click());
    expect(tree.getState().position).toEqual([1]);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  },
);

test("unchanged coverage inputs preserve completed work across dirty, Save and navigation", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  tabStorage.seed("coverage-unchanged", fixture.initial);
  await renderRepertoireInfo(defaultTree(), "coverage-unchanged", (value) => {
    tree = value;
  });
  const originalRoot = tree.getState().root;
  expect(renderedCoverage("e4")).toBe("100");
  const computations = mocks.computeTreeCoverage.mock.calls.length;
  await act(async () => {
    tree.getState().setHeaders({ ...tree.getState().headers, event: "Metadata edit" });
  });
  expect(tree.getState().dirty).toBe(true);
  await act(async () => tree.getState().save());
  await act(async () => tree.getState().goToMove([0]));
  await act(async () => tree.getState().goToStart());
  expect(tree.getState().root).toBe(originalRoot);
  expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(computations);
  expect(renderedCoverage("e4")).toBe("100");
  expect(renderedCoverage("d4")).toBe("3");
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
});

test("superseded actual tree computations cannot publish after a newer promotion", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-superseded", (value) => {
    tree = value;
  });
  fixture.hold();
  await act(async () => tree.getState().promoteVariation([1]));
  const obsolete = fixture.pending[0];
  await act(async () => tree.getState().promoteVariation([1]));
  expect(fixture.pending).toHaveLength(2);
  expect(obsolete.signal.aborted).toBe(true);
  await act(async () => tree.getState().save());
  await act(async () => obsolete.release());
  expect(host.textContent).toContain("Board.Practice.Build.Loading");
  expect(renderedCoverage("e4")).toBeUndefined();
  await act(async () => fixture.pending[1].release());
  expect(renderedCoverage("e4")).toBe("100");
  expect(renderedCoverage("d4")).toBe("3");
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("reference loss cancels actual coverage and clean recovery recomputes current paths", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(fixture.initial, "coverage-reference-loss", (value) => {
    tree = value;
  });
  fixture.hold();
  await act(async () => tree.getState().promoteVariation([1]));
  await act(async () => tree.getState().save());
  await act(async () => atoms.set(referenceDbAtom, null));
  expect(fixture.pending[0].signal.aborted).toBe(true);
  await act(async () => fixture.pending[0].release());
  expect(host.textContent).toContain("Board.Practice.Build.NoRefDb");
  await act(async () => atoms.set(referenceDbAtom, database));
  expect(fixture.pending).toHaveLength(2);
  await act(async () => fixture.pending[1].release());
  expect(renderedCoverage("d4")).toBe("3");
  expect(renderedCoverage("e4")).toBe("100");
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("a new linked generation supersedes actual clean coverage and settles only its own work", async () => {
  const fixture = await realCoverageFixture();
  const collection: import("@/bindings").CollectionDescriptor = {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Reference",
    file: { id: { id: "source" }, kind: "fileWorkspace" },
    database,
    status: "ready",
    generation: "first",
    omitted: 0,
    account: null,
    retiredDatabase: null,
    fetchSinceMs: null,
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
  try {
    let tree!: TreeStore;
    const atoms = await renderRepertoireInfo(
      fixture.initial,
      "coverage-clean-generation",
      (value) => {
        tree = value;
      },
    );
    expect(renderedCoverage("d4")).toBe("3");
    fixture.hold();
    await act(async () => atoms.set(coverageMinGamesAtom, 101));
    expect(fixture.pending).toHaveLength(1);
    const obsolete = fixture.pending[0];
    mocks.collection.mockResolvedValue({ ...collection, generation: "second" });
    await act(async () => focus());
    expect(fixture.pending).toHaveLength(2);
    expect(obsolete.signal.aborted).toBe(true);
    await act(async () => obsolete.release());
    expect(host.textContent).toContain("Board.Practice.Build.Loading");
    await act(async () => fixture.pending[1].release());
    expect(tree.getState().dirty).toBe(false);
    expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
    const result = await mocks.computeTreeCoverage.mock.results.at(-1)!.value;
    expect(result.coverageMap.get("1")).toBe(1);
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  } finally {
    stop();
  }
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
])("clean coverage recomputes after $input changes", async ({ input, ...expected }) => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(fixture.initial, `coverage-input-${input}`, (value) => {
    tree = value;
  });
  const computations = mocks.computeTreeCoverage.mock.calls.length;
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
  expect(tree.getState().dirty).toBe(false);
  expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(computations + 1);
  const args = mocks.computeTreeCoverage.mock.calls.at(-1)!;
  const result = await mocks.computeTreeCoverage.mock.results.at(-1)!.value;
  expect({
    orientation: args[1],
    minGames: args[3],
    startPath: args[4],
    paths: [...result.coverageMap.keys()],
    rootIncluded: args[5].has(getBoardState(fixture.initial.root.fen)),
    d4Coverage: result.coverageMap.get("1"),
  }).toEqual(expected);
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
});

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
  await vi.waitFor(() => expect(mocks.computeTreeCoverage).toHaveBeenCalled());

  const stateMoves = mocks.computeTreeCoverage.mock.calls.at(-1)![5] as Map<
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
    const stateMoves = mocks.computeTreeCoverage.mock.calls.at(-1)![5] as Map<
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

test("Build lists no move outside Start as a repertoire move", async () => {
  const id = crypto.randomUUID();
  onTestFinished(() => closeTreeStore(id));
  // Start after 1.e4 e5; 1.d4 d5 lies outside it.
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  builder.getState().goToMove([]);
  expect(builder.getState().makeMoves({ payload: ["d4", "d5"] }).success).toBe(true);
  builder.getState().goToMove([1]);
  const initial = builder.getState();
  let tree!: TreeStore;
  await renderRepertoireInfo(
    { ...initial, headers: { ...initial.headers, start: [0, 0] } },
    id,
    (value) => {
      tree = value;
    },
  );
  expect(tree.getState().position).toEqual([1]);
  const labels = [...host.querySelectorAll("button p")].map((label) => label.textContent);
  expect(labels).not.toContain("1... d5");
});

test("renders the shared tree-stats row with and without a reference database", async () => {
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5"] }).success).toBe(true);
  const initial = builder.getState();
  const atoms = await renderRepertoireInfo(initial, "repertoire-info-tree-stats");
  const stats = () =>
    [...host.querySelectorAll("p")]
      .map((element) => element.textContent)
      .filter((text) => text?.startsWith("TreeStats."));
  const expected = [
    "TreeStats.Variations: 1",
    "TreeStats.MaxDepth: 2",
    "TreeStats.TotalMoves: 2",
    "TreeStats.OpenVariations: 0",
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

test("initial ready-reference cache reset can deliver the second native query failure to position statistics", async () => {
  const fixture = await realCoverageFixture();
  mocks.collection.mockResolvedValue(readyReference);
  const { commands } = await vi.importActual<{ commands: typeof import("@/bindings").commands }>(
    "@/bindings/generated",
  );
  const actualDb = await vi.importActual<typeof import("@/utils/db")>("@/utils/db");
  const actualPlatform =
    await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
  let ticket = 0;
  const prepare = vi.spyOn(commands, "prepareNativeRead").mockImplementation(async () => ({
    status: "ok",
    data: `coverage-initial-${++ticket}`,
  }));
  const cancel = vi
    .spyOn(commands, "cancelNativeRead")
    .mockResolvedValue({ status: "ok", data: null });
  const stats = (
    move: string,
  ): [import("@/bindings").PositionStats[], import("@/bindings").NormalizedGame[]] => [
    [
      {
        move,
        white: 100,
        draw: 0,
        black: 0,
        unknown: 0,
        last_played: null,
        year_counts: [],
        recent: [],
      },
    ],
    [],
  ];
  const query = vi
    .spyOn(commands, "searchPosition")
    .mockResolvedValueOnce({
      status: "error",
      error: {
        tag: "backend-error",
        category: "database",
        message: "Repertoire coverage query failed",
      },
    })
    .mockResolvedValue({ status: "ok", data: [[], []] });
  // The original six native replies included one current-position error. The other five
  // were coverage replies: e4, e4, c5, empty, empty, in DFS order root, d4, e4, e5, Nf3.
  const coverageReplies = [stats("e4")[0], stats("e4")[0], stats("c5")[0]];
  const batch = vi
    .spyOn(commands, "searchPositionsStats")
    .mockImplementation(async (_db, fens) => ({
      status: "ok",
      data: fens.map((fen, index) => ({
        fen,
        openings: coverageReplies[index] ?? [],
      })),
    }));
  onTestFinished(() => {
    prepare.mockRestore();
    cancel.mockRestore();
    query.mockRestore();
    batch.mockRestore();
  });
  mocks.searchPosition.mockImplementation(actualDb.searchPosition);
  mocks.searchPositionsStats.mockImplementation(actualPlatform.tauri.searchPositionsStats);
  mocks.fetchPositionMoves.mockImplementation(actual.fetchPositionMoves);
  mocks.computeTreeCoverage.mockImplementation(actual.computeTreeCoverage);
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-initial-native-order", (value) => {
    tree = value;
  });
  expect(mocks.computeTreeCoverage).toHaveBeenCalledOnce();
  expect(mocks.fetchPositionMoves).toHaveBeenCalledTimes(2);
  expect(cancel).toHaveBeenCalledWith("coverage-initial-1");
  expect(query).toHaveBeenCalledOnce();
  expect(batch).toHaveBeenCalledOnce();
  expect(batch.mock.calls[0][1].slice(0, 3)).toEqual([
    getBoardState(fixture.initial.root.fen),
    getBoardState(fixture.initial.root.children[1].fen),
    getBoardState(fixture.initial.root.children[0].fen),
  ]);
  expect(query.mock.calls[0][3]).not.toBe(batch.mock.calls[0][4]);
  const result = await mocks.computeTreeCoverage.mock.results[0].value;
  expect(result.coverageMap.size).toBeGreaterThan(0);
  expect(host.textContent).not.toContain("Common.Retry");
  expect(host.textContent).toContain("Board.Practice.Build.BiggestGap");
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
    title: "Common.Error",
    message: "Repertoire coverage query failed",
    color: "danger",
  });

  // Once metadata and the independent cache are ready, the same-FEN ordinary edit owns
  // one new coverage request. Its failure stays current until the explicit Retry.
  batch.mockResolvedValueOnce({
    status: "error",
    error: { tag: "backend-error", category: "database", message: "Stable edited coverage failed" },
  });
  await act(async () => tree.getState().setComment("edited"));
  expect(tree.getState()).toMatchObject({ dirty: true, root: { comment: "edited" } });
  expect(batch).toHaveBeenCalledTimes(2);
  expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(2);
  expect(mocks.fetchPositionMoves).toHaveBeenCalledTimes(2);
  expectUnknownCoverage();
  await act(async () => tree.getState().save());
  expect(batch).toHaveBeenCalledTimes(2);
  expect(retryButton().disabled).toBe(false);
  batch.mockImplementation(async (_db, fens) => ({
    status: "ok",
    data: fens.map((fen) => ({ fen, openings: [] })),
  }));
  await act(async () => retryButton().click());
  expect(batch).toHaveBeenCalledTimes(3);
  expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(3);
  expect(mocks.fetchPositionMoves).toHaveBeenCalledTimes(2);
  expect(host.textContent).not.toContain("Common.Retry");
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
  expect(mocks.notificationShow).toHaveBeenCalledTimes(2);
});

test.each(["success", "error"] as const)(
  "fresh native metadata with equivalent capabilities preserves failed coverage until Retry, stale %s stays retired",
  async (staleOutcome) => {
    const fixture = await realCoverageFixture();
    const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
    const actualDb = await vi.importActual<typeof import("@/utils/db")>("@/utils/db");
    const actualPlatform =
      await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
    const { commands } = await vi.importActual<{ commands: typeof import("@/bindings").commands }>(
      "@/bindings/generated",
    );
    let metadata = readyReference;
    const decoded: import("@/bindings").CollectionDescriptor[] = [];
    let ticket = 0;
    const prepare = vi.spyOn(commands, "prepareNativeRead").mockImplementation(async () => ({
      status: "ok",
      data: `metadata-coverage-${++ticket}`,
    }));
    const cancel = vi
      .spyOn(commands, "cancelNativeRead")
      .mockResolvedValue({ status: "ok", data: null });
    const read = vi.spyOn(commands, "collectionForDatabase").mockImplementation(async () => {
      // Model native IPC decoding, not the browser fixture's shared object reference.
      const value = structuredClone(metadata);
      decoded.push(value);
      return { status: "ok", data: value };
    });
    const e4 = fixture.initial.root.children[0];
    const replies = new Map([
      [getBoardState(fixture.initial.root.fen), ["e4", "d4"]],
      [getBoardState(e4.fen), ["e5"]],
      [getBoardState(e4.children[0].fen), ["Nf3"]],
      [getBoardState(fixture.initial.root.children[1].fen), ["d5"]],
    ]);
    const positionQuery = vi
      .spyOn(commands, "searchPosition")
      .mockImplementation(async (_file, request) => ({
        status: "ok",
        data: [
          (replies.get(request.position?.fen ?? "") ?? []).map((move) => ({
            move,
            white: 100,
            draw: 0,
            black: 0,
            unknown: 0,
            last_played: null,
            year_counts: [],
            recent: [],
          })),
          [],
        ],
      }));
    const query = vi
      .spyOn(commands, "searchPositionsStats")
      .mockImplementation(async (_file, fens) => ({
        status: "ok",
        data: fens.map((fen) => ({
          fen,
          openings: (replies.get(fen) ?? []).map((move) => ({
            move,
            white: 100,
            draw: 0,
            black: 0,
            unknown: 0,
            last_played: null,
            year_counts: [],
            recent: [],
          })),
        })),
      }));
    mocks.collection.mockImplementation(actualPlatform.tauri.collectionForDatabase);
    mocks.searchPosition.mockImplementation(actualDb.searchPosition);
    mocks.searchPositionsStats.mockImplementation(actualPlatform.tauri.searchPositionsStats);
    mocks.fetchPositionMoves.mockImplementation(actual.fetchPositionMoves);
    mocks.computeTreeCoverage.mockImplementation(actual.computeTreeCoverage);
    vi.useFakeTimers();
    let focus!: () => void;
    const stop = startFileRevisionPoll({
      getTabs: () => [],
      fileRevision: vi.fn(),
      subscribeFocus: (callback) => {
        focus = callback;
        return () => undefined;
      },
    });
    onTestFinished(() => {
      stop();
      prepare.mockRestore();
      cancel.mockRestore();
      read.mockRestore();
      query.mockRestore();
      positionQuery.mockRestore();
      vi.useRealTimers();
    });
    let tree!: TreeStore;
    const atoms = await renderRepertoireInfo(
      fixture.initial,
      `coverage-native-metadata-${staleOutcome}`,
      (value) => {
        tree = value;
      },
    );
    expect(read).toHaveBeenCalledOnce();
    expect(mocks.computeTreeCoverage).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledTimes(1);
    expect(renderedCoverage("e4")).toBe("100");

    query.mockResolvedValueOnce({
      status: "error",
      error: {
        tag: "backend-error",
        category: "database",
        message: "Current edited coverage failed",
      },
    });
    await act(async () => tree.getState().setComment("edited"));
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenCalledTimes(2);
    expectUnknownCoverage();
    expect(retryButton().disabled).toBe(false);
    expect(moveRow("e4").textContent).toContain("100");
    expect(mocks.notificationShow).toHaveBeenCalledTimes(1);
    const positionReads = mocks.fetchPositionMoves.mock.calls.length;
    for (const count of [2, 3]) {
      await act(async () => vi.advanceTimersByTimeAsync(2_000));
      expect(read).toHaveBeenCalledTimes(count);
      expect(decoded.at(-1)).not.toBe(decoded.at(-2));
      expect(decoded.at(-1)?.database).not.toBe(decoded.at(-2)?.database);
      expect(decoded.at(-1)?.database).toEqual(database);
      expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(2);
      expect(query).toHaveBeenCalledTimes(2);
      expect(mocks.fetchPositionMoves).toHaveBeenCalledTimes(positionReads);
      expect(mocks.notificationShow).toHaveBeenCalledTimes(1);
      expectUnknownCoverage();
      expect(retryButton().disabled).toBe(false);
      expect(moveRow("e4").textContent).toContain("100");
    }
    await act(async () => atoms.set(referenceDbAtom, structuredClone(database)));
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenCalledTimes(2);
    await act(async () => retryButton().click());
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(3);
    expect(query).toHaveBeenCalledTimes(3);
    expect(renderedCoverage("e4")).toBe("100");
    expect(mocks.fetchPositionMoves).toHaveBeenCalledTimes(positionReads);

    // A real capability replacement must retire the cache even with unchanged generation.
    const held = Promise.withResolvers<Awaited<ReturnType<typeof commands.searchPositionsStats>>>();
    query.mockReturnValueOnce(held.promise);
    metadata = { ...metadata, database: { id: { id: "replacement-reference" }, kind: "database" } };
    await act(async () => focus());
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(4);
    const obsolete = mocks.computeTreeCoverage.mock.calls.at(-1)![6] as AbortSignal;
    expect(obsolete.aborted).toBe(false);
    expect(mocks.fetchPositionMoves).toHaveBeenCalledTimes(positionReads + 1);
    expect(query.mock.calls.at(-1)![0]).toEqual(metadata.database);
    expectUnknownCoverage();
    metadata = { ...metadata, generation: "next-generation" };
    await act(async () => focus());
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(5);
    expect(obsolete.aborted).toBe(true);
    expect(renderedCoverage("e4")).toBe("100");
    const currentQueries = query.mock.calls.length;
    await act(async () =>
      held.resolve(
        staleOutcome === "success"
          ? { status: "ok", data: [] }
          : {
              status: "error",
              error: {
                tag: "backend-error",
                category: "database",
                message: "Obsolete native error",
              },
            },
      ),
    );
    expect(query).toHaveBeenCalledTimes(currentQueries);
    expect(mocks.notificationShow).toHaveBeenCalledTimes(1);
    expect(renderedCoverage("e4")).toBe("100");

    metadata = { ...metadata, status: "unavailable" };
    await act(async () => focus());
    expect(host.textContent).toContain("Collections.Unavailable");
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(5);
    metadata = { ...metadata, status: "ready" };
    await act(async () => focus());
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(6);
    expect(renderedCoverage("e4")).toBe("100");
    expect(mocks.notificationShow).toHaveBeenCalledTimes(1);
  },
);

test.each([
  { empty: false, orientation: "white" as const },
  { empty: false, orientation: "black" as const },
  { empty: true, orientation: "white" as const },
  { empty: true, orientation: "black" as const },
])(
  "current search failure is unknown and explicit Retry recovers, empty=$empty orientation=$orientation",
  async ({ empty, orientation }) => {
    const fixture = await realCoverageFixture();
    mocks.collection.mockResolvedValue(readyReference);
    const initial = empty
      ? defaultTree()
      : { ...fixture.initial, headers: { ...fixture.initial.headers } };
    initial.headers.orientation = orientation;
    let tree!: TreeStore;
    await renderRepertoireInfo(initial, `coverage-failure-${empty}-${orientation}`, (value) => {
      tree = value;
    });
    expect(host.textContent?.includes("Board.Practice.Build.BiggestGap")).toBe(
      !empty && orientation === "black",
    );
    const before = mocks.computeTreeCoverage.mock.calls.length;
    const failure = new Error("Current coverage search refused");
    mocks.searchPositionsStats.mockRejectedValueOnce(failure);
    await act(async () => tree.getState().setComment("Ordinary edited repertoire"));
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(before + 1);
    expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith({
      title: "Common.Error",
      message: failure.message,
      color: "danger",
    });
    expect(host.textContent).not.toContain("Collections.Unavailable");
    expect(host.textContent).toContain("Common.Error");
    expectUnknownCoverage();
    expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
    expect(host.textContent).toContain("1. e4");
    const queriesAfterFailure = mocks.searchPositionsStats.mock.calls.length;
    await act(async () => {
      tree.getState().save();
      await Promise.resolve();
    });
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(before + 1);
    expect(mocks.searchPositionsStats).toHaveBeenCalledTimes(queriesAfterFailure);
    await act(async () => retryButton().click());
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(before + 2);
    expect(host.textContent).not.toContain("Common.Retry");
    expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
    const result = await mocks.computeTreeCoverage.mock.results.at(-1)!.value;
    expect(result.coverageMap.size).toBeGreaterThan(0);
    expect(mocks.notificationShow).toHaveBeenCalledTimes(1);
  },
);

test.each(["white", "black"] as const)(
  "empty MovesView feedback permits explicit Retry for %s without inventing completeness",
  async (orientation) => {
    await realCoverageFixture();
    mocks.collection.mockResolvedValue(readyReference);
    mocks.searchPositionsStats.mockImplementation(async (_db, fens: string[]) =>
      fens.map((fen) => ({ fen, openings: [] })),
    );
    const initial = defaultTree();
    initial.headers.orientation = orientation;
    let tree!: TreeStore;
    await renderRepertoireInfo(initial, `coverage-no-position-moves-${orientation}`, (value) => {
      tree = value;
    });
    expect(host.textContent).toContain("Board.Practice.Build.NoMovesFound");
    mocks.searchPositionsStats.mockRejectedValueOnce(new Error("Empty coverage search failed"));
    await act(async () => tree.getState().setComment("Empty repertoire edit"));
    expectUnknownCoverage();
    expect(host.textContent).toContain("Board.Practice.Build.NoMovesFound");
    expect(retryButton().disabled).toBe(false);
    const attempts = mocks.searchPositionsStats.mock.calls.length;
    await act(async () => tree.getState().save());
    expect(mocks.searchPositionsStats).toHaveBeenCalledTimes(attempts);
    await act(async () => retryButton().click());
    expect(mocks.searchPositionsStats).toHaveBeenCalledTimes(attempts + 1);
    expect(host.textContent).toContain("Board.Practice.Build.NoMovesFound");
    expect(host.textContent).not.toContain("Common.Retry");
    expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
    expect(host.textContent).not.toContain("Board.Practice.Build.NoGapsFound");
  },
);

test("coverage failure after an ordinary edit cannot claim completeness and Retry restores real success", async () => {
  const fixture = await realCoverageFixture();
  mocks.collection.mockResolvedValue(readyReference);
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-completeness-recovery", (value) => {
    tree = value;
  });
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
  mocks.searchPositionsStats.mockRejectedValueOnce(new Error("Edited search failed"));
  await act(async () => tree.getState().deleteMove([1]));
  expectUnknownCoverage();
  expect(renderedCoverage("e4")).toBeUndefined();
  expect(moveRow("e4").textContent).toContain("100");
  expect(retryButton().disabled).toBe(false);
  await act(async () => retryButton().click());
  expect(renderedCoverage("e4")).toBe("100");
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
  expect(host.textContent).not.toContain("Common.Retry");
});

test("old coverage success is never presented as the edited tree's coverage", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  const committedCoverage: { coverage: string | undefined | null; busy: boolean }[] = [];
  await renderRepertoireInfo(
    fixture.initial,
    "coverage-before-passive-effect",
    (value) => {
      tree = value;
    },
    () => {
      const row = [...host.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("1. e4"),
      );
      committedCoverage.push({
        coverage: row
          ?.querySelectorAll('[role="progressbar"]')
          .item(3)
          ?.getAttribute("aria-valuenow"),
        busy: row?.closest('[aria-busy="true"]') != null,
      });
    },
  );
  expect(renderedCoverage("e4")).toBe("100");
  fixture.hold();
  await act(async () => tree.getState().promoteVariation([1]));
  // The commit of the edit itself still shows the tree before it (the Build view follows the
  // settled tree), and marks it busy; the settled render then shows the edited tree without the
  // old coverage.
  const editCommit = committedCoverage.at(-1)!;
  expect(editCommit).toEqual({ coverage: "100", busy: true });
  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  expectUnknownCoverage();
  await act(async () => fixture.pending[0].release());
  expect(renderedCoverage("e4")).toBe("100");
});

test.each(["success", "error"] as const)(
  "stale %s cannot publish or notify over a newer explicit Retry",
  async (staleOutcome) => {
    const fixture = await realCoverageFixture();
    let tree!: TreeStore;
    await renderRepertoireInfo(fixture.initial, `coverage-stale-${staleOutcome}`, (value) => {
      tree = value;
    });
    const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
    let releaseOld!: () => void;
    let oldSignal!: AbortSignal;
    mocks.computeTreeCoverage.mockImplementationOnce(
      async (...args: Parameters<typeof actual.computeTreeCoverage>) => {
        oldSignal = args[6]!;
        const result = await actual.computeTreeCoverage(...args);
        return new Promise((resolve, reject) => {
          releaseOld = () =>
            staleOutcome === "success"
              ? resolve(result)
              : reject(new Error("Obsolete coverage failure"));
        });
      },
    );
    await act(async () => tree.getState().setComment("Earlier edit"));
    expect(releaseOld).toBeTypeOf("function");
    mocks.searchPositionsStats.mockRejectedValueOnce(
      new Error("Current retryable coverage failure"),
    );
    await act(async () => tree.getState().setComment("Current edit"));
    expect(oldSignal.aborted).toBe(true);
    expectUnknownCoverage();
    fixture.hold();
    await act(async () => retryButton().click());
    expect(fixture.pending).toHaveLength(1);
    await act(async () => releaseOld());
    expectUnknownCoverage();
    expect(host.textContent).toContain("Board.Practice.Build.Loading");
    expect(mocks.notificationShow).toHaveBeenCalledTimes(1);
    await act(async () => fixture.pending[0].release());
    expect(renderedCoverage("e4")).toBe("100");
    expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
    expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
    expect(mocks.notificationShow).toHaveBeenCalledTimes(1);
  },
);

test("a canceled Retry cannot replace or notify over a successful newer tree", async () => {
  const fixture = await realCoverageFixture();
  let tree!: TreeStore;
  await renderRepertoireInfo(fixture.initial, "coverage-canceled-retry", (value) => {
    tree = value;
  });
  mocks.searchPositionsStats.mockRejectedValueOnce(new Error("Retryable coverage error"));
  await act(async () => tree.getState().setComment("Current coverage edit"));
  fixture.hold();
  await act(async () => retryButton().click());
  const retry = fixture.pending[0];
  await act(async () => tree.getState().promoteVariation([1]));
  expect(retry.signal.aborted).toBe(true);
  expect(fixture.pending).toHaveLength(2);
  await act(async () => fixture.pending[1].release());
  expect(renderedCoverage("e4")).toBe("100");
  expect(renderedCoverage("d4")).toBe("3");
  await act(async () => retry.reject(new Error("Canceled Retry failure")));
  expect(renderedCoverage("e4")).toBe("100");
  expect(renderedCoverage("d4")).toBe("3");
  expect(host.textContent).not.toContain("Common.Retry");
  expect(host.textContent).not.toContain("Board.Practice.Build.Loading");
  expect(mocks.notificationShow).toHaveBeenCalledTimes(1);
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

test("reports the current-position query failure", async () => {
  mocks.fetchPositionMoves.mockRejectedValue(new Error("position query failed"));
  await renderRepertoireInfo();
  await vi.waitFor(() =>
    expect(mocks.notificationShow).toHaveBeenCalledWith({
      title: "Common.Error",
      message: "position query failed",
      color: "danger",
    }),
  );
});

test("reports the current coverage query failure", async () => {
  let rejectCoverage!: (error: unknown) => void;
  let coverageSignal!: AbortSignal;
  mocks.computeTreeCoverage.mockImplementation((...args: unknown[]) => {
    coverageSignal = args[6] as AbortSignal;
    return new Promise((_resolve, reject) => (rejectCoverage = reject));
  });
  await renderRepertoireInfo();
  await vi.waitFor(() => expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(1));
  expect(coverageSignal.aborted).toBe(false);
  await act(async () => rejectCoverage(new Error("coverage query failed")));
  await vi.waitFor(() =>
    expect(mocks.notificationShow).toHaveBeenCalledWith({
      title: "Common.Error",
      message: "coverage query failed",
      color: "danger",
    }),
  );
});

test("coverage completion leaves dirty edits dirty", async () => {
  const initial = defaultTree();
  initial.dirty = true;
  initial.headers.event = "Unsaved user edit";
  let store: TreeStore | undefined;
  await renderRepertoireInfo(initial, "coverage-dirty-stays", (captured) => {
    store = captured;
  });
  await vi.waitFor(() => expect(mocks.computeTreeCoverage).toHaveBeenCalledOnce());
  await act(async () => Promise.resolve());

  expect(store?.getState()).toMatchObject({ dirty: true, headers: { event: "Unsaved user edit" } });
});

test("linked reference changes cancel earlier coverage while preserving the live dirty repertoire", async () => {
  const collection: import("@/bindings").CollectionDescriptor = {
    id: "22222222-2222-4222-8222-222222222222",
    name: "Reference",
    file: { id: { id: "source" }, kind: "fileWorkspace" },
    database,
    status: "ready",
    generation: "first",
    omitted: 0,
    account: null,
    retiredDatabase: null,
    fetchSinceMs: null,
  };
  mocks.collection.mockResolvedValue(collection);
  const requests: { signal: AbortSignal; resolve: (value: typeof emptyCoverage) => void }[] = [];
  mocks.computeTreeCoverage.mockImplementation(
    (...args: unknown[]) =>
      new Promise((resolve) => requests.push({ signal: args[6] as AbortSignal, resolve })),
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
  try {
    const initial = defaultTree();
    initial.dirty = true;
    initial.headers.event = "Live repertoire edits";
    let tree!: TreeStore;
    await renderRepertoireInfo(initial, "linked-coverage-generation", (value) => {
      tree = value;
    });
    await vi.waitFor(() => expect(requests.length).toBeGreaterThan(0));
    const old = requests.at(-1)!;
    expect(old.signal.aborted).toBe(false);
    mocks.collection.mockResolvedValue({ ...collection, generation: "second" });
    await act(async () => {
      focus();
      for (let i = 0; i < 8; i++) await Promise.resolve();
    });
    expect(old.signal.aborted).toBe(true);
    await act(async () => {
      for (const request of requests) request.resolve(emptyCoverage);
    });
    expect(tree.getState()).toMatchObject({
      dirty: true,
      headers: { event: "Live repertoire edits" },
    });
    expect(mocks.notificationShow).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

test("an unchecked or failed selected reference is unavailable and recovers through the shared focus check without losing dirty edits", async () => {
  let rejectCheck!: (error: unknown) => void;
  mocks.collection.mockReturnValueOnce(
    new Promise((_resolve, reject) => {
      rejectCheck = reject;
    }),
  );
  const initial = defaultTree();
  initial.dirty = true;
  initial.headers.event = "Live unavailable repertoire";
  let tree!: TreeStore;
  let focus!: () => void;
  const stop = startFileRevisionPoll({
    getTabs: () => [],
    fileRevision: vi.fn(),
    subscribeFocus: (callback) => {
      focus = callback;
      return () => undefined;
    },
  });
  try {
    await renderRepertoireInfo(initial, "unavailable-reference", (value) => {
      tree = value;
    });
    // Unverified references must not dispatch coverage.
    expect(mocks.computeTreeCoverage).not.toHaveBeenCalled();
    expect(mocks.fetchPositionMoves).not.toHaveBeenCalled();
    expect(host.textContent).toContain("Collections.Unavailable");
    expect(host.textContent).not.toContain("Board.Practice.Build.NoRefDb");
    await act(async () => rejectCheck(new Error("reference currency failed")));
    expect(host.textContent).toContain("Collections.Unavailable");
    expect(mocks.notificationShow).toHaveBeenCalledWith({
      title: "Common.Error",
      message: "reference currency failed",
      color: "danger",
    });
    mocks.collection.mockResolvedValue(null);
    await act(async () => focus());
    expect(host.textContent).not.toContain("Collections.Unavailable");
    expect(mocks.computeTreeCoverage).toHaveBeenCalledOnce();
    expect(tree.getState()).toMatchObject({
      dirty: true,
      headers: { event: "Live unavailable repertoire" },
    });
  } finally {
    stop();
  }
});

test.each(["missing", "preservedOriginal"] as const)(
  "a selected %s reference reports unavailable rather than asking for a new selection",
  async (status) => {
    mocks.collection.mockResolvedValue({
      id: "22222222-2222-4222-8222-222222222222",
      name: "Reference",
      file: { id: { id: "source" }, kind: "fileWorkspace" },
      database,
      status,
      generation: "first",
      omitted: 0,
      account: null,
      retiredDatabase: null,
      fetchSinceMs: null,
    });
    await renderRepertoireInfo();
    expect(host.textContent).toContain("Collections.Unavailable");
    expect(host.textContent).not.toContain("Board.Practice.Build.NoRefDb");
    expect(mocks.computeTreeCoverage).not.toHaveBeenCalled();
  },
);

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
    mocks.computeTreeCoverage.mockImplementation(actual.computeTreeCoverage);
    mocks.fetchPositionMoves.mockImplementation(actual.fetchPositionMoves);
    mocks.searchPosition.mockImplementation(async ({ fen }: { fen: string }) => [
      fen === startFen ? [{ move: "Bc5", white: games, draw: 0, black: 0 }] : [],
      [],
    ]);
    mocks.searchPositionsStats.mockImplementation(async (_db, fens: string[]) =>
      fens.map((fen) => ({
        fen,
        openings: fen === startFen ? [{ move: "Bc5", white: games, draw: 0, black: 0 }] : [],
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
    const state = tree.getState();
    const start = state.headers.start!;
    expect(state.currentNode().san).toBe("Bc4");
    expect(state.position).toEqual(start);
    const result = await mocks.computeTreeCoverage.mock.results.at(-1)!.value;
    expect(result.coverageMap.get(start.join(","))).toBe(games >= 10 ? 0 : 1);
    expect(result.missingGamesMap.get(start.join(","))).toBe(games >= 10 ? games : 0);
    expect(result.gamesMap.get(start.join(","))).toBe(games);
    expect(
      actual.findNextGap(state.root, start, "white", result.coverageMap, result.gamesMap, 10),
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
    const computations = mocks.computeTreeCoverage.mock.calls.length;
    await act(async () => tree.getState().save());
    expect(mocks.computeTreeCoverage).toHaveBeenCalledTimes(computations);
    expect(host.textContent?.includes("Board.Practice.Build.NoGapsFound")).toBe(games < 10);
  },
);

test("ten fully covered fractional continuations admit healthy completeness and a real missing branch removes it", async () => {
  const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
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
  mocks.searchPosition.mockImplementation(async ({ fen }: { fen: string }) => [
    (fen === getBoardState(startNode.fen) ? replies : continuations.has(fen) ? ["d3"] : []).map(
      (move) => ({ move, white: 10, draw: 0, black: 0 }),
    ),
    [],
  ]);
  mocks.searchPositionsStats.mockImplementation(async (_db, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      openings: (fen === getBoardState(startNode.fen)
        ? replies
        : continuations.has(fen)
          ? ["d3"]
          : []
      ).map((move) => ({ move, white: 10, draw: 0, black: 0 })),
    })),
  );
  mocks.computeTreeCoverage.mockImplementation(actual.computeTreeCoverage);
  mocks.fetchPositionMoves.mockImplementation(actual.fetchPositionMoves);
  let tree!: TreeStore;
  const atoms = await renderRepertoireInfo(initial, "fractional-complete-start", (value) => {
    tree = value;
  });
  await act(async () => atoms.set(coverageMinGamesAtom, 10));
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
  let result = await mocks.computeTreeCoverage.mock.results.at(-1)!.value;
  expect(result.coverageMap.get(start.join(","))).toBe(1);
  expect(result.missingGamesMap.get(start.join(","))).toBe(0);
  await act(async () => tree.getState().deleteMove([...start, 9]));
  result = await mocks.computeTreeCoverage.mock.results.at(-1)!.value;
  expect(result.coverageMap.get(start.join(","))).toBeLessThan(1);
  expect(result.missingGamesMap.get(start.join(","))).toBe(10);
  expect(host.textContent).not.toContain("Board.Practice.Build.NoGapsFound");
  expect(host.textContent).not.toContain("Common.Retry");
  await act(async () => {
    tree.getState().goToMove(start);
    expect(tree.getState().makeMoves({ payload: ["b6", "d3"] }).success).toBe(true);
    tree.getState().goToMove(start);
  });
  expect(host.textContent).toContain("Board.Practice.Build.NoGapsFound");
  expect(mocks.notificationShow).not.toHaveBeenCalled();
});

test("move row result bar renders W/D/L sections, >20 bare integer labels, and ResultDistribution tooltip", async () => {
  const builder = createTreeStore();
  builder.getState().makeMove({ payload: "e4", changePosition: false });
  const initial = builder.getState();
  const rootFen = getBoardState(initial.root.fen);
  const dbMoves = {
    moves: [{ move: "e4", white: 45, draw: 35, black: 20 }],
    total: 100,
  };
  mocks.fetchPositionMoves.mockResolvedValue(dbMoves);
  mocks.computeTreeCoverage.mockResolvedValue({
    ...emptyCoverage,
    dbMovesMap: new Map([[rootFen, dbMoves]]),
  });

  await renderRepertoireInfo(initial, "move-row-result-bar");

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

test("StrictMode remount under an existing success owner seeds the reference move row", async () => {
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  builder.getState().goToMove([0]);
  const initial = builder.getState();
  const e4Fen = getBoardState(initial.root.children[0].fen);
  const statistics: PracticeStatistics = {
    statisticsResult: {
      coverageMap: new Map(),
      gamesMap: new Map(),
      missingGamesMap: new Map(),
      dbMovesMap: new Map([
        [
          e4Fen,
          {
            moves: [
              { move: "e5", white: 30, draw: 0, black: 0 },
              { move: "c5", white: 70, draw: 0, black: 0 },
            ],
            total: 100,
          },
        ],
      ]),
    },
    statisticsStatus: "success",
    coverageMap: new Map(),
    retryStatistics: () => undefined,
    referenceDb: database,
    selectedReference: database,
    selectedReferenceKey: "db:reference",
    referenceKey: "db:reference",
    currencyGeneration: undefined,
    currencyStatus: undefined,
    currencyError: undefined,
    currencyPending: false,
  };
  mocks.fetchPositionMoves.mockResolvedValue({ moves: [], total: 0 });
  const store = createStore();
  // These tests read moves in English SAN; the notation setting has its own tests.
  store.set(moveNotationTypeAtom, "english");
  store.set(tabsAtom, [
    { name: "Repertoire", value: "tab", type: "analysis", gameOrigin: { kind: "none" } },
  ]);
  store.set(activeTabAtom, "tab");
  store.set(referenceDbAtom, database);
  await act(async () => {
    root.render(
      <StrictMode>
        <MantineProvider>
          <Provider store={store}>
            <TreeStateProvider id="seed-on-remount" initial={initial}>
              <WorkspaceTabScope tabId="tab">
                <PracticeStatisticsContext.Provider value={statistics}>
                  <RepertoireInfo />
                </PracticeStatisticsContext.Provider>
              </WorkspaceTabScope>
            </TreeStateProvider>
          </Provider>
        </MantineProvider>
      </StrictMode>,
    );
  });
  expect(host.textContent).toContain("c5");
  expect(host.textContent).toContain("70%");
  expect(mocks.computeTreeCoverage).not.toHaveBeenCalled();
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
  const divider = host.querySelector(".mantine-Divider-root")!;
  expect(divider).not.toBeNull();
  expect(
    divider.compareDocumentPosition(importBtn!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  await act(async () => {
    importBtn!.click();
  });
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Board.Practice.Build.ImportPgnTitle"),
  );
});

test("rare opponent move row dims its SAN via Mantine dimmed colour instead of button opacity", async () => {
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4"] }).success).toBe(true);
  const initial = builder.getState();
  const afterE4Fen = getBoardState(initial.root.children[0].fen);
  const dbMoves = {
    moves: [
      { move: "e5", white: 50, draw: 0, black: 0 },
      { move: "c5", white: 2, draw: 0, black: 0 },
    ],
    total: 52,
  };
  mocks.fetchPositionMoves.mockResolvedValue(dbMoves);
  mocks.computeTreeCoverage.mockResolvedValue({
    ...emptyCoverage,
    dbMovesMap: new Map([[afterE4Fen, dbMoves]]),
  });

  const store = await renderRepertoireInfo(initial, "rare-move-dimmed");
  await act(async () => store.set(coverageMinGamesAtom, 10));

  const rareToggle = [...host.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("Board.Practice.Build.RareMoves"),
  )!;
  expect(rareToggle).toBeDefined();
  await act(async () => rareToggle.click());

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
  mocks.searchPositionsStats.mockImplementation(async (_database, fens: string[]) =>
    fens.map((fen) => ({
      fen,
      openings: (replies.get(fen) ?? []).map((move) => ({
        move,
        white: rare.has(`${fen} ${move}`) ? 1 : 100,
        draw: 0,
        black: 0,
      })),
    })),
  );
  const actual = await vi.importActual<typeof import("@/utils/repertoire")>("@/utils/repertoire");
  mocks.computeTreeCoverage.mockImplementation(actual.computeTreeCoverage);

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
  // Black to move: e5 is in the repertoire, c5 is not.
  await act(async () => tree.getState().goToMove([0]));
  expect(lines("1... e5")).toBe("1");
  expect(lines("1... c5")).toBe("—");
  // A rare move in the repertoire shows its lines once the rare moves are opened.
  await act(async () => tree.getState().goToMove([1]));
  await act(async () =>
    [...host.querySelectorAll<HTMLButtonElement>("button")]
      .find((button) => button.textContent === "Board.Practice.Build.RareMoves")!
      .click(),
  );
  expect(lines("1... d5")).toBe("1");
  expect(lines("1... Nf6")).toBe("—");
  // White to move without a reply of its own: the reference moves are no repertoire moves.
  await act(async () => tree.getState().goToMove([1, 0]));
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
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  builder.getState().goToStart();
  builder.getState().save();
  const initial = builder.getState();
  const e5 = initial.root.children[0].children[0];
  const dueAt = Date.now() + 60 * 60_000;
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
    dueAt,
  );
  expect(dueOf()).toBe("0");
  // Without a next due time the counts use the current time, still before the card's due time.
  await renderRepertoireInfo(
    named,
    "repertoire-info-due",
    undefined,
    undefined,
    { kind: "none" },
    deck,
    null,
  );
  expect(dueOf()).toBe("0");
  // With a later next due time the card is due by then.
  await renderRepertoireInfo(
    named,
    "repertoire-info-due",
    undefined,
    undefined,
    { kind: "none" },
    deck,
    dueAt + 60_000,
  );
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

// The Build view follows the settled tree (f-20261201-06): a click inside the edit's own render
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

test("a chapter repertoire keeps the Start hint, also with a stray tree tag", async () => {
  const fixture = await realCoverageFixture();
  // Two games: a chapter repertoire whatever its tag says (O6).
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

test("a single-tree repertoire gets no Start hint; a Start it has stays visible", async () => {
  const fixture = await realCoverageFixture();
  const initial = {
    ...fixture.initial,
    headers: { ...fixture.initial.headers, other: { RepertoireLayout: "tree" } },
  };
  let tree!: TreeStore;
  await renderRepertoireInfo(
    initial,
    "single-tree-start",
    (value) => {
      tree = value;
    },
    undefined,
    repertoireFileOrigin(1),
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
