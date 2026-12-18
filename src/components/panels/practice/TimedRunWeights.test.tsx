import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildFromTree } from "@/components/files/opening";
import {
  deckAtomFamily,
  referenceDbAtom,
  timedRunWeightsAtom,
  type TimedRunWeightFile,
} from "@/state/atoms";
import { fileDeckKey, type PracticeDeckValue } from "@/state/practiceStorage";
import { resetReferenceStatisticsForTests } from "@/state/referenceStatistics";
import { buildDocument } from "@/state/repertoireDocument";
import { createTreeStore } from "@/state/store/tree";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { Position } from "@/utils/practicePosition";
import { getBoardState, type TreeState } from "@/utils/treeReducer";
import TimedRunWeightsHost from "./TimedRunWeightsHost";
import { fileNeedsWeights } from "./weighTimedRun";
import { useMergedTreeStatistics } from "./usePracticeStatistics";

installMatchMediaStub();

const mocks = vi.hoisted(() => ({
  searchPositionsCounts: vi.fn(),
  notify: vi.fn(),
  warn: vi.fn(),
  unmountedWrites: 0,
  mountedDecks: new Set<string>(),
  failWrites: false,
}));

// A deck atom that, like the real one, saves only while it is mounted.
vi.mock("@/state/atoms", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/atoms")>();
  const { atom } = await import("jotai");
  const { atomFamily } = await import("jotai/utils");
  const deckAtomFamily = atomFamily(
    ({ file }: { file: string; deck: "file" }) => {
      const inner = atom<PracticeDeckValue | null>(null);
      inner.onMount = () => {
        mocks.mountedDecks.add(file);
        return () => {
          mocks.mountedDecks.delete(file);
        };
      };
      return atom(
        (get) => get(inner),
        async (
          _get,
          set,
          update: PracticeDeckValue | { type: "sync"; positions: Position[] },
        ): Promise<void> => {
          if (!("type" in update)) {
            set(inner, update);
            return;
          }
          await Promise.resolve();
          if (mocks.failWrites) throw new Error("write down");
          if (!mocks.mountedDecks.has(file)) {
            mocks.unmountedWrites += 1;
            return;
          }
          set(inner, (current) => ({ ...current!, positions: update.positions }));
        },
      );
    },
    (left, right) => left.file === right.file,
  );
  return { ...actual, deckAtomFamily };
});
vi.mock("@/platform/errors", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/errors")>()),
  warnSafely: mocks.warn,
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/hooks/useProgress", () => ({ useProgress: () => ({ item: null }) }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: new Proxy(actual.tauri, {
      get(target, property, receiver) {
        if (property === "searchPositionsCounts") return mocks.searchPositionsCounts;
        if (property === "collectionForDatabase") return async () => null;
        return Reflect.get(target, property, receiver);
      },
    }),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let host: HTMLDivElement;
let store: ReturnType<typeof createStore>;
let calls: { fens: string[]; resolve: () => void; reject: (error: unknown) => void }[];

/** After 1.e4 the opponent answers e5 in 30 of 100 games; every other position has no games. */
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.unmountedWrites = 0;
  mocks.mountedDecks.clear();
  mocks.failWrites = false;
  resetReferenceStatisticsForTests();
  calls = [];
  mocks.searchPositionsCounts.mockImplementation(
    (_db: unknown, fens: string[]) =>
      new Promise((resolve, reject) => {
        calls.push({
          fens,
          resolve: () =>
            resolve(
              fens.map((fen) => ({
                fen,
                moves: fen.startsWith(AFTER_E4)
                  ? [
                      { move: "e5", white: 30, draw: 0, black: 0 },
                      { move: "c5", white: 70, draw: 0, black: 0 },
                    ]
                  : [],
              })),
            ),
          reject,
        });
      }),
  );
  localStorage.clear();
  store = createStore();
  store.set(referenceDbAtom, { id: { id: "reference" }, kind: "database" });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetReferenceStatisticsForTests();
  localStorage.clear();
});

function game(moves: string[], orientation: "white" | "black"): TreeState {
  const tree = createTreeStore();
  expect(tree.getState().makeMoves({ payload: moves }).success).toBe(true);
  const state = tree.getState();
  return { ...state, headers: { ...state.headers, orientation } };
}

function documentOf(...games: TreeState[]): TimedRunWeightFile["document"] {
  return buildDocument(
    "r1",
    games.map((tree, index) => ({ index, stamp: `s${index}`, parsed: { tree, losses: [] } })),
    null,
  );
}

const line = (): TreeState => game(["e4", "e5", "Nf3"], "white");

function deckOf(
  positions: Position[],
  status: PracticeDeckValue["status"] = "ready",
): PracticeDeckValue {
  return {
    status,
    positions,
    revision: 1,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
  };
}

function setDeck(file: string, value: PracticeDeckValue) {
  void store.set(deckAtomFamily(fileDeckKey(file)), value);
}
const deck = (file: string) => store.get(deckAtomFamily(fileDeckKey(file)));
const weightOf = (file: string, answer: string) =>
  deck(file).positions.find((position) => position.answer === answer)?.weight;

/** This count's warnings, without those of the test environment's missing native side. */
const warnings = () =>
  mocks.warn.mock.calls.map(([text]) => String(text)).filter((text) => text.startsWith("Timed"));

async function settle() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function render(children?: ReactNode) {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={store}>
          <TimedRunWeightsHost />
          {children}
        </Provider>
      </MantineProvider>,
    ),
  );
  // The component's own chunk loads lazily.
  await vi.waitFor(async () => {
    await settle();
    expect(calls.length).toBeGreaterThan(0);
  });
}

function startWeighing(files: readonly TimedRunWeightFile[], launchId = "run") {
  store.set(timedRunWeightsAtom, { launchId, files, weights: null });
}

test("one count over every file weighs the run, then writes each deck", async () => {
  const tree = line();
  const other = game(["e4", "e5", "Bc4"], "white");
  const files = [
    { file: "a", document: documentOf(tree) },
    { file: "b", document: documentOf(other) },
  ];
  setDeck("a", deckOf(buildFromTree(tree.root, "white", [])));
  setDeck("b", deckOf(buildFromTree(other.root, "white", [])));
  startWeighing(files);
  await render();
  expect(calls).toHaveLength(1);
  for (const { root: line } of [tree, other]) {
    expect(calls[0].fens).toContain(getBoardState(line.children[0].children[0].children[0].fen));
  }
  expect(new Set(calls[0].fens).size).toBe(calls[0].fens.length);
  expect(store.get(timedRunWeightsAtom)?.weights).toBeNull();

  calls[0].resolve();
  await settle();
  const weighing = store.get(timedRunWeightsAtom)!;
  expect(weighing).toMatchObject({ launchId: "run", files: [] });
  const afterE5 = getBoardState(tree.root.children[0].children[0].fen);
  expect(weighing.weights?.get("a")?.get(afterE5)).toBe(0.3);
  expect(weightOf("a", "Nf3")).toBe(0.3);
  expect(weightOf("b", "Bc4")).toBe(0.3);
  expect(mocks.unmountedWrites).toBe(0);
  expect(calls).toHaveLength(1);
});

test("the Practice panel of a counted file waits for the same count", async () => {
  const tree = line();
  const document = documentOf(tree, game(["d4", "d5", "c4"], "white"));
  const merged = document.tree!.root;
  setDeck("a", deckOf(buildFromTree(tree.root, "white", [])));
  startWeighing([{ file: "a", document }]);
  let held: unknown = null;
  function Panel() {
    held = useMergedTreeStatistics(merged, "merged:r1");
    return null;
  }
  await render();
  await render(<Panel />);
  expect(calls).toHaveLength(1);
  expect(held).toBeNull();
  calls[0].resolve();
  await settle();
  expect(held).not.toBeNull();
  expect(calls).toHaveLength(1);
});

test("a card rated while the count ran keeps its rating, and a pending deck is waited for", async () => {
  const tree = line();
  const positions = buildFromTree(tree.root, "white", []);
  setDeck("a", deckOf(positions));
  startWeighing([{ file: "a", document: documentOf(tree) }]);
  await render();
  const rated = positions.map((position) => ({
    ...position,
    card: { ...position.card, reps: 4 },
  }));
  setDeck("a", deckOf(rated, "write-pending"));
  calls[0].resolve();
  await settle();
  // The run may already order by the weights; the deck is not touched while it saves a rating.
  expect(store.get(timedRunWeightsAtom)?.weights).not.toBeNull();
  expect(weightOf("a", "Nf3")).toBeUndefined();
  await act(async () => setDeck("a", deckOf(rated)));
  await settle();
  expect(weightOf("a", "Nf3")).toBe(0.3);
  expect(deck("a").positions.every((position) => position.card.reps === 4)).toBe(true);
  expect(store.get(timedRunWeightsAtom)?.files).toEqual([]);
});

test("the merged tree's weight goes onto its own cards; a black game's card keeps its weight", async () => {
  const white = line();
  const black = game(["e4", "e5", "Nf3", "Nc6"], "black");
  const document = documentOf(white, game(["d4", "d5", "c4"], "white"), black);
  setDeck(
    "a",
    deckOf([
      ...buildFromTree(white.root, "white", []),
      ...buildFromTree(black.root, "black", []).map((card) => ({ ...card, weight: 0.7 })),
    ]),
  );
  startWeighing([{ file: "a", document }]);
  await render();
  calls[0].resolve();
  await settle();
  expect(weightOf("a", "Nf3")).toBe(0.3);
  expect(weightOf("a", "e5")).toBe(0.7);
  expect(weightOf("a", "Nc6")).toBe(0.7);
});

test("a failed count is reported once and ends; the next run asks again", async () => {
  const tree = line();
  const files = [{ file: "a", document: documentOf(tree) }];
  setDeck("a", deckOf(buildFromTree(tree.root, "white", [])));
  startWeighing(files);
  await render();
  calls[0].reject(new Error("stats down"));
  await settle();
  expect(mocks.notify).toHaveBeenCalledTimes(1);
  expect(store.get(timedRunWeightsAtom)).toBeNull();
  expect(weightOf("a", "Nf3")).toBeUndefined();

  await act(async () => startWeighing(files, "run-2"));
  await settle();
  expect(calls).toHaveLength(2);
  calls[1].resolve();
  await settle();
  expect(weightOf("a", "Nf3")).toBe(0.3);
});

test("a run started while an earlier one writes takes over, and the earlier one ends nothing", async () => {
  const tree = line();
  const positions = buildFromTree(tree.root, "white", []);
  const files = [{ file: "a", document: documentOf(tree) }];
  setDeck("a", deckOf(positions, "write-pending"));
  startWeighing(files);
  await render();
  calls[0].resolve();
  await settle();
  expect(store.get(timedRunWeightsAtom)).toMatchObject({ launchId: "run", files });

  // The earlier write resumes in the same task the new run starts in, before React cleans it up.
  await act(async () => {
    setDeck("a", deckOf(positions));
    startWeighing(files, "run-2");
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(store.get(timedRunWeightsAtom)?.launchId).toBe("run-2");
  });
  await settle();
  expect(store.get(timedRunWeightsAtom)).toMatchObject({ launchId: "run-2", files: [] });
  expect(weightOf("a", "Nf3")).toBe(0.3);
  expect(calls).toHaveLength(1);
});

test("a superseded run lets go of the deck it waits for", async () => {
  const tree = line();
  const document = documentOf(tree);
  const positions = buildFromTree(tree.root, "white", []);
  setDeck("a", deckOf(positions, "write-pending"));
  setDeck("b", deckOf(positions));
  startWeighing([{ file: "a", document }]);
  await render();
  calls[0].resolve();
  await settle();
  expect(mocks.mountedDecks).toEqual(new Set(["a"]));
  await act(async () => startWeighing([{ file: "b", document }], "run-2"));
  await settle();
  expect(mocks.mountedDecks).toEqual(new Set());
  await act(async () => setDeck("a", deckOf(positions)));
  await settle();
  expect(weightOf("a", "Nf3")).toBeUndefined();
  expect(weightOf("b", "Nf3")).toBe(0.3);
  expect(warnings()).toEqual([]);
});

test("an unexpected write error ends the count with a warning that names the run", async () => {
  const tree = line();
  setDeck("a", deckOf(buildFromTree(tree.root, "white", [])));
  startWeighing([{ file: "a", document: documentOf(tree) }]);
  await render();
  mocks.failWrites = true;
  calls[0].resolve();
  await settle();
  expect(store.get(timedRunWeightsAtom)).toBeNull();
  expect(warnings()).toEqual(["Timed run run weights failed: write down"]);
  expect(mocks.mountedDecks).toEqual(new Set());
});

test("a count without a reference database any more ends", async () => {
  const tree = line();
  setDeck("a", deckOf(buildFromTree(tree.root, "white", [])));
  startWeighing([{ file: "a", document: documentOf(tree) }]);
  await render();
  expect(store.get(timedRunWeightsAtom)).not.toBeNull();
  await act(async () => store.set(referenceDbAtom, null));
  await settle();
  expect(store.get(timedRunWeightsAtom)).toBeNull();
});

test("an unreadable deck is left alone and does not hold up the others", async () => {
  const tree = line();
  const document = documentOf(tree);
  const positions = buildFromTree(tree.root, "white", []);
  setDeck("a", deckOf(positions, "read-failed"));
  setDeck("b", deckOf(positions));
  startWeighing(["a", "b"].map((file) => ({ file, document })));
  await render();
  calls[0].resolve();
  await settle();
  expect(weightOf("a", "Nf3")).toBeUndefined();
  expect(weightOf("b", "Nf3")).toBe(0.3);
});

test("a file needs weights when a card lacks one and it has a merged tree", () => {
  const tree = line();
  const positions = buildFromTree(tree.root, "white", []);
  const weighted = positions.map((position) => ({ ...position, weight: 0.4 }));
  expect(fileNeedsWeights(documentOf(tree), positions)).toBe(true);
  expect(fileNeedsWeights(documentOf(tree), weighted)).toBe(false);
  // A card outside the merged tree never gets a weight, so it asks for none.
  const black = game(["e4", "e5", "Nf3", "Nc6"], "black");
  const mixed = documentOf(tree, game(["d4", "d5", "c4"], "white"), black);
  const blackCards = buildFromTree(black.root, "black", []);
  expect(fileNeedsWeights(mixed, [...weighted, ...blackCards])).toBe(false);
  expect(fileNeedsWeights(buildDocument("r1", [], "games"), positions)).toBe(false);
});
