import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createEmptyCard } from "ts-fsrs";
import { createTreeStore } from "@/state/store/tree";
import { defaultTree, getBoardState, type TreeNode } from "@/utils/treeReducer";
import type { TreeStatistics } from "@/utils/repertoire";
import { buildFromTree } from "@/components/files/opening";
import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { useDeckWeights, type UseDeckWeightsParams } from "./useDeckWeights";
import type { PracticeDeckValue } from "@/state/practiceStorage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

function readyDeck(positions: PracticeDeckValue["positions"]): PracticeDeckValue {
  return {
    epoch: "no-map",
    positions,
    revision: 1,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: true,
    status: "ready",
  };
}

function opponentE5Stats(root: TreeNode, e5Games = 30, otherGames = 70): TreeStatistics {
  return new Map([
    [
      getBoardState(root.children[0].fen),
      {
        moves: [
          { move: "e5", white: e5Games, draw: 0, black: 0 },
          { move: "c5", white: otherGames, draw: 0, black: 0 },
        ],
        total: e5Games + otherGames,
      },
    ],
  ]);
}

function treeOf(moves: string[], orientation?: "white" | "black") {
  const store = createTreeStore();
  expect(store.getState().makeMoves({ payload: moves }).success).toBe(true);
  const state = store.getState();
  return { root: state.root, headers: { ...state.headers, orientation } };
}

/** A ready document of the given games (all usable). */
function documentOf(...games: ReturnType<typeof treeOf>[]): RepertoireDocument {
  return buildDocument(
    "r1",
    games.map((tree, index) => ({
      index,
      stamp: `s${index}`,
      parsed: { tree: { ...defaultTree(), ...tree }, losses: [] },
    })),
    null,
  );
}

function mergedRoot(document: RepertoireDocument): TreeNode {
  if (document.status !== "ready" || !document.tree) throw new Error("no merged tree");
  return document.tree.root;
}

async function renderWeights(params: UseDeckWeightsParams) {
  function Harness({ value }: { value: UseDeckWeightsParams }) {
    useDeckWeights(value);
    return null;
  }
  await act(async () => {
    root.render(<Harness value={params} />);
  });
  return {
    rerender: async (value: UseDeckWeightsParams) => {
      await act(async () => {
        root.render(<Harness value={value} />);
      });
    },
  };
}

test("weights are written from the merged tree when the deck is ready and statistics are held", async () => {
  const document = documentOf(treeOf(["e4", "e5", "Nf3"], "white"));
  const positions = buildFromTree(mergedRoot(document), "white", []);
  const setDeck = vi.fn((update) =>
    typeof update === "function" ? update(readyDeck(positions)) : update,
  );
  await renderWeights({
    document,
    deck: readyDeck(positions),
    setDeck,
    statistics: opponentE5Stats(mergedRoot(document)),
  });
  expect(setDeck).toHaveBeenCalledOnce();
  const next = setDeck.mock.calls[0][0](readyDeck(positions));
  expect(next.positions[0].weight).toBe(0.3);
});

test("nothing is written when no stored weight changed", async () => {
  const document = documentOf(treeOf(["e4", "e5", "Nf3"], "white"));
  const positions = buildFromTree(mergedRoot(document), "white", []).map((position) => ({
    ...position,
    weight: 0.3,
  }));
  const setDeck = vi.fn();
  await renderWeights({
    document,
    deck: readyDeck(positions),
    setDeck,
    statistics: opponentE5Stats(mergedRoot(document)),
  });
  expect(setDeck).not.toHaveBeenCalled();
});

test("nothing is written when the deck is not ready", async () => {
  const document = documentOf(treeOf(["e4", "e5", "Nf3"], "white"));
  const positions = buildFromTree(mergedRoot(document), "white", []);
  const setDeck = vi.fn();
  await renderWeights({
    document,
    deck: { ...readyDeck(positions), status: "loading" },
    setDeck,
    statistics: opponentE5Stats(mergedRoot(document)),
  });
  expect(setDeck).not.toHaveBeenCalled();
});

test("nothing is written before the merged tree's statistics are held", async () => {
  const document = documentOf(treeOf(["e4", "e5", "Nf3"], "white"));
  const setDeck = vi.fn();
  await renderWeights({
    document,
    deck: readyDeck(buildFromTree(mergedRoot(document), "white", [])),
    setDeck,
    statistics: null,
  });
  expect(setDeck).not.toHaveBeenCalled();
});

test.each([
  { name: "is not read yet", document: null },
  {
    name: "is unavailable",
    document: { status: "unavailable", error: { message: "x" } } as RepertoireDocument,
  },
  {
    name: "has no merged tree",
    document: buildDocument("r1", [], "games"),
  },
])("nothing is written when the document $name", async ({ document }) => {
  const tree = treeOf(["e4", "e5", "Nf3"], "white");
  const setDeck = vi.fn();
  await renderWeights({
    document,
    deck: readyDeck(buildFromTree(tree.root, "white", [])),
    setDeck,
    statistics: opponentE5Stats(tree.root),
  });
  expect(setDeck).not.toHaveBeenCalled();
});

test("out-of-scope cards keep their stored weight", async () => {
  const document = documentOf(treeOf(["e4", "e5", "Nf3"], "white"));
  const [inScope] = buildFromTree(mergedRoot(document), "white", []);
  const outOfScope = {
    fen: defaultTree().root.fen,
    answer: "e4",
    card: createEmptyCard(),
    outOfScope: true as const,
    weight: 0.4,
  };
  const setDeck = vi.fn((update) =>
    typeof update === "function" ? update(readyDeck([inScope, outOfScope])) : update,
  );
  await renderWeights({
    document,
    deck: readyDeck([inScope, outOfScope]),
    setDeck,
    statistics: opponentE5Stats(mergedRoot(document)),
  });
  const next = setDeck.mock.calls[0][0](readyDeck([inScope, outOfScope]));
  expect(next.positions[0].weight).toBe(0.3);
  expect(next.positions[1].weight).toBe(0.4);
  expect(next.positions[1].outOfScope).toBe(true);
});

test("in a white file, a black game sharing the first moves keeps its cards' stored weights", async () => {
  const whiteGame = treeOf(["e4", "e5", "Nf3"], "white");
  const blackGame = treeOf(["e4", "e5", "Nf3", "Nc6"], "black");
  const document = documentOf(whiteGame, treeOf(["d4", "d5", "c4"], "white"), blackGame);
  expect(document.status === "ready" && document.color).toBe("white");
  const whiteCards = buildFromTree(mergedRoot(document), "white", []);
  const blackCards = buildFromTree(blackGame.root, "black", []).map((card) => ({
    ...card,
    weight: 0.7,
  }));
  const deck = readyDeck([...whiteCards, ...blackCards]);
  const setDeck = vi.fn((update) => (typeof update === "function" ? update(deck) : update));
  await renderWeights({
    document,
    deck,
    setDeck,
    statistics: opponentE5Stats(mergedRoot(document)),
  });
  const next = setDeck.mock.calls[0][0](deck);
  const byAnswer = new Map(
    next.positions.map((position: PracticeDeckValue["positions"][number]) => [
      position.answer,
      position.weight,
    ]),
  );
  // The white card after 1. e4 e5 gets the merged tree's reach; Black's cards keep theirs.
  expect(byAnswer.get("Nf3")).toBe(0.3);
  for (const card of blackCards) expect(byAnswer.get(card.answer)).toBe(0.7);
});
