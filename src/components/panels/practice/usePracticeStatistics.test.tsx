import { useStore } from "zustand";
import { WorkspaceTabScope } from "@/state/tabScope";
import { MantineProvider } from "@mantine/core";
import { Provider, atom, createStore, useAtomValue } from "jotai";
import { act, useContext } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TreeStateContext, TreeStateProvider } from "@/components/common/TreeStateContext";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import { activeTabAtom, coverageMinGamesAtom, referenceDbAtom, tabsAtom } from "@/state/atoms";
import {
  resetReferenceStatisticsForTests,
  sendWaitingStatisticsForTests,
} from "@/state/referenceStatistics";
import { cancellationError } from "@/platform/tauri";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { deferTreeView, releaseTreeView } from "@/state/deferredTreeView";
import {
  collectStatisticsFens,
  coverageFromStatistics,
  treeStatisticsFromCounts,
} from "@/utils/repertoire";
import {
  defaultTree,
  getBoardState,
  getMemoizedBoardStateMap,
  type TreeState,
} from "@/utils/treeReducer";
import { mergeIntoRepertoire } from "@/utils/repertoireImport";
import { usePracticeStatistics, type PracticeStatistics } from "./usePracticeStatistics";

installMatchMediaStub();

const mocks = vi.hoisted(() => ({
  collection: vi.fn(),
  searchPositionsCounts: vi.fn(),
  notificationShow: vi.fn(),
}));

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/hooks/useProgress", () => ({ useProgress: () => ({ item: null }) }));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationShow },
}));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: new Proxy(actual.tauri, {
      get(target, property, receiver) {
        if (property === "searchPositionsCounts") return mocks.searchPositionsCounts;
        if (property === "collectionForDatabase") return mocks.collection;
        return Reflect.get(target, property, receiver);
      },
    }),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const database = { id: { id: "reference" }, kind: "database" as const };
const TREE_ID = "practice-statistics";

type Call = { fens: string[]; resolve: () => void; reject: (error: unknown) => void };
let calls: Call[];
let holdCalls: boolean;
let lookups: (() => void)[];
let root: Root;
let host: HTMLDivElement;

function openings(fen: string) {
  // A deterministic reply per position: three moves, each played in 10, 20 and 30 games.
  void fen;
  return [
    { move: "e4", white: 10, draw: 0, black: 0 },
    { move: "d4", white: 0, draw: 20, black: 0 },
    { move: "c4", white: 0, draw: 0, black: 30 },
  ];
}

beforeEach(() => {
  vi.resetAllMocks();
  resetReferenceStatisticsForTests();
  calls = [];
  holdCalls = false;
  lookups = [];
  localStorage.clear();
  sessionStorage.clear();
  // The real collection resolution over a lookup that resolves when the test says so.
  mocks.collection.mockImplementation(
    () => new Promise((resolve) => lookups.push(() => resolve(null))),
  );
  mocks.searchPositionsCounts.mockImplementation(
    (_db: unknown, fens: string[]) =>
      new Promise((resolve, reject) => {
        const call: Call = {
          fens,
          resolve: () => resolve(fens.map((fen) => ({ fen, moves: openings(fen) }))),
          reject,
        };
        calls.push(call);
        if (!holdCalls) call.resolve();
      }),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  closeTreeStore(TREE_ID);
  resetReferenceStatisticsForTests();
  localStorage.clear();
  sessionStorage.clear();
});

/** 1.e4 e5 2.Nf3 with 1.d4 d5 beside it. */
function repertoireTree(start?: number[]): TreeState {
  const builder = createTreeStore();
  expect(builder.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  builder.getState().goToStart();
  expect(builder.getState().makeMoves({ payload: ["d4", "d5"] }).success).toBe(true);
  builder.getState().goToStart();
  if (start) builder.getState().setStart(start);
  builder.getState().save();
  return builder.getState();
}

/** The repertoire's colour the probe passes for a game without its own Orientation. */
const repertoireColorAtom = atom<"white" | "black">("white");

type Probe = { results: PracticeStatistics[]; statuses: string[] };

function Hook({ probe, onStore }: { probe: Probe; onStore?: (store: TreeStore) => void }) {
  const store = useContext(TreeStateContext)!;
  // The panel's colour: the game's own Orientation, else the repertoire's (white unless a test
  // sets another for a game without a colour).
  const repertoireColor = useAtomValue(repertoireColorAtom);
  const orientation = useStore(store, (state) => state.headers.orientation ?? repertoireColor);
  const result = usePracticeStatistics(orientation);
  onStore?.(store);
  probe.results.push(result);
  probe.statuses.push(result.statisticsStatus);
  return null;
}

function newProbe(): Probe {
  return { results: [], statuses: [] };
}

const latest = (probe: Probe) => probe.results.at(-1)!;

async function settle() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

/** Sends the positions an edit left waiting for quiet demands (the store's tests cover the wait). */
async function sendWaiting() {
  await act(async () => sendWaitingStatisticsForTests());
  await settle();
}

async function resolveLookups() {
  await act(async () => {
    await Promise.resolve();
    for (const resolve of lookups.splice(0)) resolve();
  });
  await settle();
}

async function render(
  jotai: ReturnType<typeof createStore>,
  initial: TreeState,
  probes: Probe[],
  onStore?: (store: TreeStore) => void,
) {
  await act(async () => {
    root.render(
      <MantineProvider>
        <Provider store={jotai}>
          <TreeStateProvider id={TREE_ID} initial={initial}>
            <WorkspaceTabScope tabId="tab">
              {probes.map((probe, index) => (
                <Hook key={index} probe={probe} onStore={index === 0 ? onStore : undefined} />
              ))}
            </WorkspaceTabScope>
          </TreeStateProvider>
        </Provider>
      </MantineProvider>,
    );
  });
  await settle();
}

function jotaiStore(withReference = true) {
  const store = createStore();
  store.set(tabsAtom, [
    { name: "Repertoire", value: "tab", type: "analysis", gameOrigin: { kind: "none" } },
  ]);
  store.set(activeTabAtom, "tab");
  if (withReference) store.set(referenceDbAtom, database);
  return store;
}

function boardStates(state: TreeState, ...paths: number[][]) {
  return paths.map((path) => {
    let node = state.root;
    for (const index of path) node = node.children[index];
    return getBoardState(node.fen);
  });
}

test("a remount with an unchanged tree and reference is pending, then succeeds with no call and no loading line", async () => {
  const jotai = jotaiStore();
  const initial = repertoireTree();
  const first = newProbe();
  await render(jotai, initial, [first]);
  await resolveLookups();
  expect(latest(first).statisticsStatus).toBe("success");
  expect(calls).toHaveLength(1);

  await act(async () => root.render(null));
  const second = newProbe();
  await render(jotai, initial, [second]);
  // Busy until the reference is resolved, never "absent" (which shows a notice).
  expect(second.statuses[0]).toBe("pending");
  expect(second.statuses).not.toContain("absent");
  await resolveLookups();
  expect(latest(second).statisticsStatus).toBe("success");
  expect(second.statuses).not.toContain("loading");
  expect(calls).toHaveLength(1);
});

test("the figures equal coverage computed from the same statistics, and a threshold change recomputes with no call", async () => {
  const jotai = jotaiStore();
  const initial = repertoireTree();
  const probe = newProbe();
  await render(jotai, initial, [probe]);
  await resolveLookups();
  const fens = collectStatisticsFens(initial.root, []);
  const statistics = treeStatisticsFromCounts(fens.map((fen) => ({ fen, moves: openings(fen) })));
  const stateMoves = new Map<string, Map<string, string>>();
  for (const [fen, entries] of Object.entries(getMemoizedBoardStateMap(initial.root, []))) {
    const moves = new Map<string, string>();
    for (const { node } of entries) {
      for (const child of node.children) moves.set(child.san!, getBoardState(child.fen));
    }
    if (moves.size > 0) stateMoves.set(fen, moves);
  }
  const before = latest(probe).statisticsResult!;
  expect(before).toEqual(
    coverageFromStatistics(initial.root, "white", statistics, 50, [], stateMoves),
  );

  await act(async () => jotai.set(coverageMinGamesAtom, 15));
  const after = latest(probe).statisticsResult!;
  expect(after).not.toBe(before);
  expect(after).toEqual(
    coverageFromStatistics(initial.root, "white", statistics, 15, [], stateMoves),
  );
  expect(calls).toHaveLength(1);
});

test("an edit that adds one position requests exactly that position", async () => {
  const jotai = jotaiStore();
  let tree!: TreeStore;
  const probe = newProbe();
  await render(jotai, repertoireTree(), [probe], (store) => (tree = store));
  await resolveLookups();
  expect(calls).toHaveLength(1);

  await act(async () => {
    tree.getState().goToMove([1, 0]);
    tree.getState().makeMove({ payload: "c4" });
  });
  await settle();
  // The edit's position waits for quiet demands, then goes alone.
  expect(calls).toHaveLength(1);
  await sendWaiting();
  expect(calls).toHaveLength(2);
  expect(calls[1].fens).toEqual(boardStates(tree.getState(), [1, 0, 0]));
  expect(latest(probe).statisticsStatus).toBe("success");
});

test("a cleared or moved Start requests exactly the newly needed positions and never reports them covered before the answer", async () => {
  const jotai = jotaiStore();
  let tree!: TreeStore;
  const probe = newProbe();
  const initial = repertoireTree([0, 0]);
  await render(jotai, initial, [probe], (store) => (tree = store));
  await resolveLookups();
  expect(new Set(calls[0].fens)).toEqual(new Set(boardStates(initial, [], [0], [0, 0], [0, 0, 0])));

  // Moving Start to the 1.d4 branch needs its two positions only.
  holdCalls = true;
  await act(async () => tree.getState().setStart([1]));
  await sendWaiting();
  expect(calls).toHaveLength(2);
  expect(new Set(calls[1].fens)).toEqual(new Set(boardStates(initial, [1], [1, 0])));
  expect(latest(probe).statisticsStatus).toBe("loading");
  expect(latest(probe).coverageMap).toBeUndefined();
  await act(async () => calls[1].resolve());
  await settle();
  expect(latest(probe).statisticsStatus).toBe("success");

  // Every position is held now: clearing Start and narrowing it again make no call.
  await act(async () => tree.getState().setStart([]));
  await settle();
  await act(async () => tree.getState().setStart([0, 0]));
  await settle();
  expect(calls).toHaveLength(2);
  expect(latest(probe).statisticsStatus).toBe("success");
});

test("clearing a Start requests the branches outside it", async () => {
  const jotai = jotaiStore();
  let tree!: TreeStore;
  const probe = newProbe();
  const initial = repertoireTree([0, 0]);
  await render(jotai, initial, [probe], (store) => (tree = store));
  await resolveLookups();
  await act(async () => tree.getState().setStart([]));
  await sendWaiting();
  expect(calls).toHaveLength(2);
  expect(new Set(calls[1].fens)).toEqual(new Set(boardStates(initial, [1], [1, 0])));
});

test("a failure shows the retry state, Retry requests again, and two hooks on one batch are notified once", async () => {
  const jotai = jotaiStore();
  holdCalls = true;
  const left = newProbe();
  const right = newProbe();
  await render(jotai, repertoireTree(), [left, right]);
  await resolveLookups();
  expect(calls).toHaveLength(1);
  await act(async () => calls[0].reject(new Error("index unavailable")));
  await settle();
  expect(latest(left).statisticsStatus).toBe("error");
  expect(latest(right).statisticsStatus).toBe("error");
  expect(mocks.notificationShow).toHaveBeenCalledTimes(1);

  await act(async () => latest(left).retryStatistics());
  await settle();
  expect(calls).toHaveLength(2);
  await act(async () => calls[1].resolve());
  await settle();
  expect(latest(left).statisticsStatus).toBe("success");
  // The other hook follows the store without a Retry of its own.
  expect(latest(right).statisticsStatus).toBe("success");
  expect(calls).toHaveLength(2);
});

test("a replaced tree (another document) is a first load: its positions are requested at once", async () => {
  const jotai = jotaiStore();
  let tree!: TreeStore;
  const probe = newProbe();
  await render(jotai, repertoireTree(), [probe], (store) => (tree = store));
  await resolveLookups();
  expect(calls).toHaveLength(1);
  const other = createTreeStore();
  expect(other.getState().makeMoves({ payload: ["c4", "e5", "Nc3"] }).success).toBe(true);
  other.getState().goToStart();
  await act(async () => tree.getState().setState(other.getState()));
  await settle();
  // No quiet period for another document: the request is out without sendWaiting.
  expect(calls).toHaveLength(2);
  expect(calls[1].fens).toEqual(
    expect.arrayContaining(boardStates(tree.getState(), [0], [0, 0], [0, 0, 0])),
  );
});

test("a hook mounted while its positions' batch has failed shows the failure, not loading", async () => {
  const jotai = jotaiStore();
  holdCalls = true;
  const first = newProbe();
  await render(jotai, repertoireTree(), [first]);
  await resolveLookups();
  await act(async () => calls[0].reject(new Error("index unavailable")));
  await settle();
  expect(latest(first).statisticsStatus).toBe("error");
  // Another panel mounts beside it: it wants the same failed positions.
  const second = newProbe();
  await render(jotai, repertoireTree(), [first, second]);
  await resolveLookups();
  expect(latest(second).statisticsStatus).toBe("error");
  expect(calls).toHaveLength(1);
});

test("after an added move the older figures stay (refreshing), the new position has none, then the answer completes them", async () => {
  const jotai = jotaiStore();
  let tree!: TreeStore;
  const probe = newProbe();
  await render(jotai, repertoireTree(), [probe], (store) => (tree = store));
  await resolveLookups();
  const before = latest(probe).statisticsResult!;
  expect(latest(probe).statisticsStatus).toBe("success");
  holdCalls = true;
  await act(async () => {
    tree.getState().goToMove([1, 0]);
    tree.getState().makeMove({ payload: "c4" });
  });
  await settle();
  expect(latest(probe).statisticsStatus).toBe("refreshing");
  const shown = latest(probe).statisticsResult!;
  for (const [path, coverage] of before.coverageMap) {
    expect(shown.coverageMap.get(path)).toBe(coverage);
  }
  expect(shown.coverageMap.has("1,0,0")).toBe(false);
  await sendWaiting();
  // Still the older figures while the request runs.
  expect(latest(probe).statisticsStatus).toBe("refreshing");
  await act(async () => calls.at(-1)!.resolve());
  await settle();
  expect(latest(probe).statisticsStatus).toBe("success");
  expect(latest(probe).statisticsResult!.coverageMap.has("1,0,0")).toBe(true);
});

/** Renders the tab's provider with no hook: the panel is unmounted, the tree store stays. */
async function unmountPanel(jotai: ReturnType<typeof createStore>) {
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={jotai}>
          <TreeStateProvider id={TREE_ID} initial={repertoireTree()}>
            <WorkspaceTabScope tabId="tab">{null}</WorkspaceTabScope>
          </TreeStateProvider>
        </Provider>
      </MantineProvider>,
    ),
  );
}

/** The tab's tree with 2. c4 added after 1. d4 d5: the rebuilt tree of a file with one game more. */
function withAddedMove(
  tree: TreeStore,
): Parameters<ReturnType<TreeStore["getState"]>["installStoredGame"]>[0] {
  const builder = createTreeStore(undefined, tree.getState());
  builder.getState().goToMove([1, 0]);
  expect(builder.getState().makeMoves({ payload: ["c4"] }).success).toBe(true);
  const rebuilt = builder.getState();
  return { ...defaultTree(), root: rebuilt.root, headers: rebuilt.headers };
}

/**
 * Figures complete, the panel unmounts (the tree tab waits for its file), the file install adds a
 * move, and the panel mounts again, with the install still deferring the tree when `deferred`.
 */
async function remountAfterFileInstall(deferred: boolean) {
  const jotai = jotaiStore();
  let tree!: TreeStore;
  const probe = newProbe();
  await render(jotai, repertoireTree(), [probe], (store) => (tree = store));
  await resolveLookups();
  expect(latest(probe).statisticsStatus).toBe("success");
  const documentId = tree.getState().documentId;
  await unmountPanel(jotai);
  holdCalls = true;
  await act(async () => {
    deferTreeView(tree);
    tree.getState().installStoredGame(withAddedMove(tree));
  });
  if (!deferred) await act(async () => releaseTreeView(tree));
  expect(tree.getState().documentId).toBe(documentId);
  const again = newProbe();
  await render(jotai, repertoireTree(), [again]);
  // The reference resolves first (pending shows no line), as on every mount.
  await resolveLookups();
  return { tree, again };
}

async function answerAndExpectNoLoading(again: Probe) {
  await sendWaiting();
  await act(async () => calls.at(-1)!.resolve());
  await settle();
  expect(latest(again).statisticsStatus).toBe("success");
  expect(again.statuses).not.toContain("loading");
}

test("a panel mounted again after a file install with an added move shows the older figures as updating, never loading (f-20261212-07, d-20261208-04)", async () => {
  const { again } = await remountAfterFileInstall(false);
  expect(latest(again).statisticsStatus).toBe("refreshing");
  expect(latest(again).statisticsResult).not.toBeNull();
  await answerAndExpectNoLoading(again);
});

test("a panel mounted while the file install still defers the tree says updating without figures, never loading", async () => {
  const { tree, again } = await remountAfterFileInstall(true);
  expect(latest(again).statisticsStatus).toBe("refreshing");
  // No figures from the retained tree while the install defers it.
  expect(latest(again).statisticsResult).toBeNull();
  await act(async () => releaseTreeView(tree));
  await settle();
  expect(latest(again).statisticsStatus).toBe("refreshing");
  expect(latest(again).statisticsResult).not.toBeNull();
  await answerAndExpectNoLoading(again);
});

test("a panel mounted again with another reference database loads: the store's figures are another reference's", async () => {
  const jotai = jotaiStore();
  const probe = newProbe();
  await render(jotai, repertoireTree(), [probe]);
  await resolveLookups();
  expect(latest(probe).statisticsStatus).toBe("success");
  await unmountPanel(jotai);
  holdCalls = true;
  jotai.set(referenceDbAtom, { id: { id: "other-reference" }, kind: "database" as const });
  const again = newProbe();
  await render(jotai, repertoireTree(), [again]);
  await resolveLookups();
  expect(latest(again).statisticsStatus).toBe("loading");
  expect(latest(again).statisticsResult).toBeNull();
});

test.each(["orientation", "threshold", "Start"])(
  "a changed %s while older figures show switches to loading",
  async (change) => {
    const jotai = jotaiStore();
    let tree!: TreeStore;
    const probe = newProbe();
    await render(jotai, repertoireTree(), [probe], (store) => (tree = store));
    await resolveLookups();
    holdCalls = true;
    await act(async () => {
      tree.getState().goToMove([1, 0]);
      tree.getState().makeMove({ payload: "c4" });
    });
    await settle();
    expect(latest(probe).statisticsStatus).toBe("refreshing");
    await act(async () => {
      if (change === "orientation") {
        tree.getState().setHeaders({ ...tree.getState().headers, orientation: "black" });
      } else if (change === "threshold") {
        jotai.set(coverageMinGamesAtom, 15);
      } else {
        tree.getState().setStart([1]);
      }
    });
    await settle();
    // The older figures were computed for another side, threshold or Start.
    expect(latest(probe).statisticsStatus).toBe("loading");
    expect(latest(probe).statisticsResult).toBeNull();
  },
);

test("a game without a colour takes the colour it is given, not white", async () => {
  const jotai = jotaiStore();
  let tree!: TreeStore;
  const probe = newProbe();
  await render(jotai, repertoireTree(), [probe], (store) => (tree = store));
  await resolveLookups();
  holdCalls = true;
  await act(async () => {
    tree.getState().setHeaders({ ...tree.getState().headers, orientation: undefined });
    tree.getState().goToMove([1, 0]);
    tree.getState().makeMove({ payload: "c4" });
  });
  await settle();
  expect(latest(probe).statisticsStatus).toBe("refreshing");
  // Only the repertoire's colour changes; the game's headers stay without a colour.
  await act(async () => jotai.set(repertoireColorAtom, "black"));
  await settle();
  expect(latest(probe).statisticsStatus).toBe("loading");
  expect(latest(probe).statisticsResult).toBeNull();
});

test.each(["reference", "document"])(
  "another %s while older figures show switches to loading",
  async (change) => {
    const jotai = jotaiStore();
    let tree!: TreeStore;
    const probe = newProbe();
    await render(jotai, repertoireTree(), [probe], (store) => (tree = store));
    await resolveLookups();
    holdCalls = true;
    await act(async () => {
      tree.getState().goToMove([1, 0]);
      tree.getState().makeMove({ payload: "c4" });
    });
    await settle();
    expect(latest(probe).statisticsStatus).toBe("refreshing");
    // Another chapter with the same start position: a new document, the root unchanged.
    const other = createTreeStore();
    expect(other.getState().makeMoves({ payload: ["d4", "Nf6", "c4"] }).success).toBe(true);
    other.getState().goToStart();
    if (change === "reference") {
      await act(async () =>
        jotai.set(referenceDbAtom, { id: { id: "another-reference" }, kind: "database" }),
      );
      await resolveLookups();
    } else {
      await act(async () => tree.getState().setState(other.getState()));
      await settle();
    }
    // The older figures belong to another database or document.
    expect(latest(probe).statisticsStatus).toBe("loading");
    expect(latest(probe).statisticsResult).toBeNull();
  },
);

test("an import that replaces the root (same document id) loads at once and shows loading, not older figures", async () => {
  const jotai = jotaiStore();
  let tree!: TreeStore;
  const probe = newProbe();
  await render(jotai, defaultTree(), [probe], (store) => (tree = store));
  await resolveLookups();
  expect(latest(probe).statisticsStatus).toBe("success");
  expect(calls).toHaveLength(1);
  const documentId = tree.getState().documentId;
  // A game that starts after 1.Nf3: importing it into the empty tree replaces the root.
  const game = defaultTree("rnbqkbnr/pppppppp/8/8/8/5N2/PPPPPPPP/RNBQKB1R b KQkq - 1 1");
  const builder = createTreeStore(undefined, game);
  expect(builder.getState().makeMoves({ payload: ["Nf6", "Ng1"] }).success).toBe(true);
  const snapshot = tree.getState();
  const merged = mergeIntoRepertoire(snapshot, [builder.getState()]);
  expect(merged.ok).toBe(true);
  if (!merged.ok) throw new Error("Expected the import to merge");
  holdCalls = true;
  await act(async () => {
    // The tree of the same document is replaced, as a rebuild from the file's games does.
    tree.setState({ root: merged.tree.root, headers: merged.tree.headers, position: [] });
  });
  await settle();
  expect(tree.getState().documentId).toBe(documentId);
  expect(getBoardState(tree.getState().root.fen)).not.toBe(getBoardState(snapshot.root.fen));
  // A first load: requested without waiting for quiet demands, and no older figures.
  expect(calls).toHaveLength(2);
  expect(latest(probe).statisticsStatus).toBe("loading");
  expect(latest(probe).statisticsResult).toBeNull();
});

test("a failure while refreshing shows the error; Retry shows the older figures again until the answer", async () => {
  const jotai = jotaiStore();
  let tree!: TreeStore;
  const probe = newProbe();
  await render(jotai, repertoireTree(), [probe], (store) => (tree = store));
  await resolveLookups();
  holdCalls = true;
  await act(async () => {
    tree.getState().goToMove([1, 0]);
    tree.getState().makeMove({ payload: "c4" });
  });
  await sendWaiting();
  expect(latest(probe).statisticsStatus).toBe("refreshing");
  await act(async () => calls.at(-1)!.reject(new Error("index unavailable")));
  await settle();
  expect(latest(probe).statisticsStatus).toBe("error");
  expect(latest(probe).statisticsResult).toBeNull();
  await act(async () => latest(probe).retryStatistics());
  await settle();
  expect(latest(probe).statisticsStatus).toBe("refreshing");
  expect(latest(probe).statisticsResult).not.toBeNull();
  await act(async () => calls.at(-1)!.resolve());
  await settle();
  expect(latest(probe).statisticsStatus).toBe("success");
});

test("a cancellation this hook did not cause ends in the retry state without a notice", async () => {
  const jotai = jotaiStore();
  holdCalls = true;
  const probe = newProbe();
  await render(jotai, repertoireTree(), [probe]);
  await resolveLookups();
  // Native cancels the read (the renderer's signal stays live).
  await act(async () => calls[0].reject(cancellationError()));
  await settle();
  expect(latest(probe).statisticsStatus).toBe("error");
  expect(mocks.notificationShow).not.toHaveBeenCalled();
  holdCalls = false;
  await act(async () => latest(probe).retryStatistics());
  await settle();
  expect(latest(probe).statisticsStatus).toBe("success");
});

test("one failed reference lookup is notified once with two hooks mounted", async () => {
  mocks.collection.mockImplementation(
    () => new Promise((_resolve, reject) => lookups.push(() => reject(new Error("lookup failed")))),
  );
  const left = newProbe();
  const right = newProbe();
  await render(jotaiStore(), repertoireTree(), [left, right]);
  await resolveLookups();
  expect(latest(left).statisticsStatus).toBe("absent");
  expect(mocks.notificationShow).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: "lookup failed" }),
  );
});

test("without a selected reference the status is absent and nothing is requested", async () => {
  const probe = newProbe();
  await render(jotaiStore(false), repertoireTree(), [probe]);
  await resolveLookups();
  expect(latest(probe).statisticsStatus).toBe("absent");
  expect(calls).toHaveLength(0);
});
