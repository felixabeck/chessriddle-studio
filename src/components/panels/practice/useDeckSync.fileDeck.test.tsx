import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { buildFromTree } from "@/components/files/opening";
import { tabsAtom } from "@/state/atoms";
import { resetPracticeMigrationForTests } from "@/state/practiceStorage";
import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import type { Position } from "@/utils/practicePosition";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import type { Tab } from "@/utils/tabs";
import { defaultTree, getBoardState, type TreeState } from "@/utils/treeReducer";
import { TREE_TAB_GAME } from "./fileDeckSources";
import { tabDeckIdentity, useDeckSync, type UseDeckSyncResult } from "./useDeckSync";

const mocks = vi.hoisted(() => ({
  native: {
    loadPracticeDeck: vi.fn(),
    syncPracticePositions: vi.fn(),
    listPracticeDecks: vi.fn(),
  },
  cachedTrees: new Map<string, unknown>(),
}));

vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: new Proxy(actual.tauri, {
      get(target, key, receiver) {
        return key in mocks.native
          ? mocks.native[key as keyof typeof mocks.native]
          : Reflect.get(target, key, receiver);
      },
    }),
  };
});

// The open tabs' trees are cached and their storage is readable.
vi.mock("@/state/store/tabStorage", async (original) => {
  const actual = await original<typeof import("@/state/store/tabStorage")>();
  return {
    ...actual,
    tabStorage: new Proxy(actual.tabStorage, {
      get(target, key, receiver) {
        return key === "getStatus"
          ? () => ({ kind: "available" })
          : Reflect.get(target, key, receiver);
      },
    }),
  };
});

vi.mock("@/state/store/tree", async (original) => ({
  ...(await original<typeof import("@/state/store/tree")>()),
  getCachedTreeStore: (tab: string) => mocks.cachedTrees.get(tab),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const HANDLE = { id: { id: "fixture-file" }, kind: "fileWorkspace" as const };
const FILE = fileWorkspaceKey(HANDLE);

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  sessionStorage.clear();
  mocks.cachedTrees.clear();
  resetPracticeMigrationForTests();
  mocks.native.listPracticeDecks.mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
  mocks.native.syncPracticePositions.mockImplementation(
    async (_file, _deck, _generation, revision) => revision + 1,
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  sessionStorage.clear();
});

function tree(moves: string[], orientation?: "white" | "black"): TreeState {
  const store = createTreeStore(undefined, defaultTree());
  expect(store.getState().makeMoves({ payload: moves }).success).toBe(true);
  const state = store.getState();
  return { ...defaultTree(), root: state.root, headers: { ...state.headers, orientation } };
}

/** The fixture file: three white games. */
const GAMES = () => [
  tree(["e4", "e5", "Nf3", "Nc6", "Bb5"], "white"),
  tree(["d4", "d5", "c4"], "white"),
  tree(["c4", "e5", "Nc3"], "white"),
];

function documentOf(games: TreeState[], lossy: number[] = []): RepertoireDocument {
  return buildDocument(
    "r1",
    games.map((game, index) => ({
      index,
      stamp: `s${index}`,
      parsed: { tree: game, losses: lossy.includes(index) ? ["x"] : [] },
    })),
    null,
  );
}

function tab(value: string, game: number): Tab {
  return {
    value,
    name: value,
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: game,
      file: {
        type: "file",
        handle: HANDLE,
        name: "fixture.pgn",
        numGames: 3,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 0,
      },
    },
  };
}

/** Another open tab of the file whose tree (possibly unsaved) is `state`. */
function openTab(value: string, game: number, state: TreeState | "unreadable"): Tab {
  mocks.cachedTrees.set(value, {
    getState: () => {
      if (state === "unreadable") throw new Error("tree unavailable");
      return state;
    },
  } as unknown as TreeStore);
  return tab(value, game);
}

const keysOf = (positions: readonly Pick<Position, "fen">[]) =>
  new Set(positions.map((position) => getBoardState(position.fen)));

/** Cards of every game, the deck as stored before the tab opens. */
function storedDeck(positions: Position[]) {
  mocks.native.loadPracticeDeck.mockResolvedValue({
    epoch: "file-epoch",
    deck: {
      positionsDocument: JSON.stringify({ positions }),
      revision: 1,
      generation: 0,
      migrated: false,
      unappliedReviews: 0,
      orphansAcknowledged: true,
    },
  });
}

async function syncTab({
  current,
  game,
  document,
  others = [],
}: {
  current: TreeState;
  game: number;
  document: RepertoireDocument | null;
  others?: Tab[];
}): Promise<UseDeckSyncResult> {
  const atomStore = createStore();
  atomStore.set(tabsAtom, [tab("current", game), ...others]);
  let latest!: UseDeckSyncResult;
  function Harness() {
    latest = useDeckSync({
      root: current.root,
      headers: current.headers,
      treeNotReady: false,
      deckIdentity: { file: FILE, game },
      document,
      currentTabId: "current",
    });
    return null;
  }
  await act(async () =>
    root.render(
      <Provider store={atomStore}>
        <Harness />
      </Provider>,
    ),
  );
  for (let round = 0; round < 5; round++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
  return latest;
}

const cardsOf = (state: TreeState) =>
  buildFromTree(state.root, state.headers.orientation ?? "white", state.headers.start ?? []);

describe("a game tab trains its file's deck", () => {
  test("opening one game's tab drops no card of the other games", async () => {
    const games = GAMES();
    const all = games.flatMap(cardsOf);
    storedDeck(all);
    const result = await syncTab({ current: games[1], game: 1, document: documentOf(games) });
    expect(result.deck.status).toBe("ready");
    expect(keysOf(result.deck.positions)).toEqual(keysOf(all));
    expect(result.syncedWithTreeAndScope).toBe(true);
  });

  test("nothing is synced before the file's document is known", async () => {
    const games = GAMES();
    storedDeck(cardsOf(games[1]));
    const result = await syncTab({ current: games[1], game: 1, document: null });
    expect(result.syncedWithTreeAndScope).toBe(false);
    expect(mocks.native.syncPracticePositions).not.toHaveBeenCalled();
  });

  test("an unsaved edit in another open tab of another game adds its card", async () => {
    const games = GAMES();
    storedDeck(games.flatMap(cardsOf));
    const edited = tree(["c4", "e5", "Nc3", "Nf6", "g3"], "white");
    const result = await syncTab({
      current: games[0],
      game: 0,
      document: documentOf(games),
      others: [openTab("other", 2, edited)],
    });
    expect(keysOf(result.deck.positions)).toEqual(
      keysOf([...games.flatMap(cardsOf), ...cardsOf(edited)]),
    );
  });

  test("a second tab of the same game keeps a card the first tab removed", async () => {
    // The first tab removed 3. c4 and saved; a second tab of that game still holds it.
    const saved = tree(["d4", "d5"], "white");
    const games = [GAMES()[0], saved, GAMES()[2]];
    const withC4 = tree(["d4", "d5", "c4"], "white");
    storedDeck([...games.flatMap(cardsOf), ...cardsOf(withC4)]);
    const result = await syncTab({
      current: saved,
      game: 1,
      document: documentOf(games),
      others: [openTab("second", 1, withC4)],
    });
    expect(keysOf(result.deck.positions)).toEqual(
      keysOf([...games.flatMap(cardsOf), ...cardsOf(withC4)]),
    );
  });

  test("a card in no game's card set but in a tree stays out of scope; one in no tree is removed", async () => {
    const games = GAMES();
    // After 1. e4 Black is to move: a position of game 0's tree that is no card of a white game.
    const blackToMove = games[0].root.children[0];
    const inATree = { fen: blackToMove.fen, answer: "e5", card: cardsOf(games[0])[0].card };
    const elsewhere = tree(["h4", "h5", "g4"], "white");
    storedDeck([...games.flatMap(cardsOf), inATree, ...cardsOf(elsewhere)]);
    const result = await syncTab({ current: games[0], game: 0, document: documentOf(games) });
    const kept = result.deck.positions.find(
      (position) => getBoardState(position.fen) === getBoardState(blackToMove.fen),
    );
    expect(kept?.outOfScope).toBe(true);
    for (const card of cardsOf(elsewhere)) {
      expect(keysOf(result.deck.positions).has(getBoardState(card.fen))).toBe(false);
    }
  });

  test.each([
    { name: "a game is not usable", document: () => documentOf(GAMES(), [2]), unreadable: false },
    {
      name: "the document is unavailable",
      document: (): RepertoireDocument => ({
        status: "unavailable",
        error: { category: "unexpected", message: "x" },
      }),
      unreadable: false,
    },
    {
      name: "an open tab cannot be inspected",
      document: () => documentOf(GAMES()),
      unreadable: true,
    },
  ])("nothing is removed while $name", async ({ document, unreadable }) => {
    const games = GAMES();
    const elsewhere = tree(["h4", "h5", "g4"], "white");
    const stored = [...games.flatMap(cardsOf), ...cardsOf(elsewhere)];
    storedDeck(stored);
    const result = await syncTab({
      current: games[0],
      game: 0,
      document: document(),
      others: unreadable ? [openTab("broken", 1, "unreadable")] : [],
    });
    expect(keysOf(result.deck.positions)).toEqual(keysOf(stored));
  });

  test("while the file cannot be read, a game without its own colour is not synced", async () => {
    storedDeck([]);
    const result = await syncTab({
      // Under white it would hold a card (after 1. d4 Nf6), under black another.
      current: tree(["d4", "Nf6", "c4"]),
      game: 1,
      document: { status: "unavailable", error: { category: "unexpected", message: "gone" } },
    });
    expect(result.syncedWithTreeAndScope).toBe(false);
    expect(mocks.native.syncPracticePositions).not.toHaveBeenCalled();
    expect(result.deck.positions).toEqual([]);
  });

  test("an uncoloured game in a black file asks black's moves", async () => {
    const black = tree(["e4", "c5"], "black");
    const uncoloured = tree(["d4", "Nf6"]);
    storedDeck([]);
    const result = await syncTab({
      current: uncoloured,
      game: 1,
      document: documentOf([black, uncoloured]),
    });
    expect(result.deck.positions.map((position) => position.answer).sort()).toEqual(["Nf6", "c5"]);
  });

  test("a deck syncs once the document arrives, and again when a newer revision of the file does", async () => {
    const games = GAMES();
    storedDeck(cardsOf(games[1]));
    const atomStore = createStore();
    atomStore.set(tabsAtom, [tab("current", 1)]);
    let latest!: UseDeckSyncResult;
    function Harness({ document }: { document: RepertoireDocument | null }) {
      latest = useDeckSync({
        root: games[1].root,
        headers: games[1].headers,
        treeNotReady: false,
        deckIdentity: { file: FILE, game: 1 },
        document,
        currentTabId: "current",
      });
      return null;
    }
    const renderWith = async (document: RepertoireDocument | null) => {
      await act(async () =>
        root.render(
          <Provider store={atomStore}>
            <Harness document={document} />
          </Provider>,
        ),
      );
      for (let round = 0; round < 5; round++) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
      }
    };

    await renderWith(null);
    expect(latest.syncedWithTreeAndScope).toBe(false);
    await renderWith(documentOf(games.slice(0, 2)));
    expect(latest.syncedWithTreeAndScope).toBe(true);
    expect(keysOf(latest.deck.positions)).toEqual(keysOf(games.slice(0, 2).flatMap(cardsOf)));
    // Game 2 was added to the file on disk: the next revision brings its card.
    const r2 = { ...documentOf(games), revision: "r2" };
    await renderWith(r2);
    expect(latest.syncedWithTreeAndScope).toBe(true);
    expect(keysOf(latest.deck.positions)).toEqual(keysOf(games.flatMap(cardsOf)));
  });
});

describe("a repertoire's tree tab trains its file's deck (f-20261212-08)", () => {
  const treeTab = (value: string): Tab =>
    ({
      ...tab(value, 0),
      gameOrigin: {
        kind: "repertoireTree",
        file: (tab(value, 0).gameOrigin as { file: unknown }).file,
      },
    }) as Tab;

  test("a tree tab stands under its file, at no single game", () => {
    expect(tabDeckIdentity(treeTab("tree"))).toEqual({ file: FILE, game: TREE_TAB_GAME });
  });

  /** The merged tree of the fixture's games with one unsaved move after 1. d4 d5 2. c4. */
  function editedTree(document: RepertoireDocument): TreeState {
    if (document.status !== "ready" || !document.tree) throw new Error("fixture has a tree");
    const store = createTreeStore(undefined, {
      ...defaultTree(),
      root: structuredClone(document.tree.root),
      headers: { ...defaultTree().headers, orientation: "white" },
    });
    store.getState().goToMove([1, 0, 0]);
    expect(store.getState().makeMoves({ payload: ["e6", "Nc3"] }).success).toBe(true);
    const state = store.getState();
    return { ...defaultTree(), root: state.root, headers: state.headers };
  }

  test.each([
    [true, "adds the unsaved move's card"],
    [false, "adds nothing beyond the games: a clean tree tab is the games on disk"],
  ])("a tree tab with unsaved changes %s, %s", async (dirty) => {
    const games = GAMES();
    const document = documentOf(games);
    storedDeck(games.flatMap(cardsOf));
    const current = editedTree(document);
    mocks.cachedTrees.set("current", {
      getState: () => ({ ...current, dirty }),
    } as unknown as TreeStore);
    const result = await syncTab({ current, game: TREE_TAB_GAME, document });
    const expected = dirty
      ? [...games.flatMap(cardsOf), ...cardsOf(current)]
      : games.flatMap(cardsOf);
    expect(keysOf(result.deck.positions)).toEqual(keysOf(expected));
  });
});
