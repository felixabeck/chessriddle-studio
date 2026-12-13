import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { buildFromTree } from "@/components/files/opening";
import {
  activeTabAtom,
  deckAtomFamily,
  notationFocusFamily,
  referenceDbAtom,
  tabsAtom,
} from "@/state/atoms";
import { resetPracticeMigrationForTests, fileDeckKey } from "@/state/practiceStorage";
import { resetReferenceStatisticsForTests } from "@/state/referenceStatistics";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { defaultTree, getBoardState } from "@/utils/treeReducer";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabFile } from "@/utils/tabs";
import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import PracticePanel from "./PracticePanel";

const mocks = vi.hoisted(() => ({
  native: {
    loadPracticeDeck: vi.fn(),
    recordPracticeReview: vi.fn(),
    syncPracticePositions: vi.fn(),
    loadPracticeReviews: vi.fn(),
    listPracticeDecks: vi.fn(),
    searchPositionsCounts: vi.fn(),
    collectionForDatabase: vi.fn(async () => null),
  },
  notificationShow: vi.fn(),
  document: null as RepertoireDocument | null,
}));

// The file on disk holds the tab's game: the weights read its merged tree.
vi.mock("./useRepertoireDocument", () => ({ useTabRepertoireDocument: () => mocks.document }));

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
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationShow },
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: "en-US" },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);

const database = { id: { id: "reference" }, kind: "database" as const };

let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;
let atoms: ReturnType<typeof createStore>;
let owner: import("@/state/workspaceTypes").Tab;

function italianBoards() {
  const store = createTreeStore(undefined, defaultTree());
  expect(store.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  const root = store.getState().root;
  return {
    e4: getBoardState(root.children[0].fen),
    e5: getBoardState(root.children[0].children[0].fen),
  };
}

function distinctiveOpenings(fen: string, e5Games: number) {
  const boards = italianBoards();
  if (fen === boards.e4) {
    return [
      { move: "e5", white: e5Games, draw: 0, black: 0 },
      { move: "c5", white: 100 - e5Games, draw: 0, black: 0 },
    ];
  }
  if (fen === boards.e5) {
    return [
      { move: "Nf3", white: 80, draw: 0, black: 0 },
      { move: "Bc4", white: 20, draw: 0, black: 0 },
    ];
  }
  return [];
}

beforeEach(() => {
  otherGames = [];
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  resetPracticeMigrationForTests();
  resetReferenceStatisticsForTests();
  mocks.native.listPracticeDecks.mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
  mocks.native.syncPracticePositions.mockImplementation(
    async (_file, _game, _generation, revision) => revision + 1,
  );
  mocks.native.collectionForDatabase.mockResolvedValue(null);
  mocks.native.searchPositionsCounts.mockImplementation(async (_db, fens: string[]) =>
    fens.map((fen) => ({ fen, moves: [] })),
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  sessionStorage.clear();
  localStorage.clear();
});

/** Games on disk beside the tab's own (game 0), for the merged tree. */
let otherGames: string[][] = [];

async function mountPanel(start: number[] = []) {
  tree = createTreeStore(undefined, defaultTree());
  expect(tree.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] }).success).toBe(true);
  mocks.document = buildDocument(
    "r1",
    [
      {
        index: 0,
        stamp: "s0",
        parsed: {
          tree: {
            ...tree.getState(),
            headers: { ...tree.getState().headers, orientation: "white" },
          },
          losses: [],
        },
      },
      ...otherGames.map((moves, offset) => {
        const other = createTreeStore(undefined, defaultTree());
        expect(other.getState().makeMoves({ payload: moves }).success).toBe(true);
        const state = other.getState();
        return {
          index: offset + 1,
          stamp: `s${offset + 1}`,
          parsed: {
            tree: { ...state, headers: { ...state.headers, orientation: "white" as const } },
            losses: [],
          },
        };
      }),
    ],
    null,
  );
  tree.getState().setStart(start);
  tree.getState().save("a".repeat(64));
  const cards = buildFromTree(tree.getState().root, "white", start);
  mocks.native.loadPracticeDeck.mockResolvedValue({
    epoch: "no-map",
    deck: {
      positionsDocument: JSON.stringify({ positions: cards }),
      revision: 1,
      generation: 0,
      migrated: false,
      unappliedReviews: 0,
      orphansAcknowledged: true,
    },
  });
  atoms = createStore();
  owner = {
    name: "Practice",
    value: crypto.randomUUID(),
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 0,
      file: {
        type: "file",
        handle: { id: { id: crypto.randomUUID() }, kind: "fileWorkspace" },
        name: "Practice",
        numGames: 1,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
      },
    },
  };
  atoms.set(tabsAtom, [owner], owner.value);
  atoms.set(activeTabAtom, owner.value);
  atoms.set(referenceDbAtom, database);
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={atoms}>
          <WorkspaceTabScope tabId={owner.value}>
            <TreeStateContext.Provider value={tree}>
              <PracticePanel />
            </TreeStateContext.Provider>
          </WorkspaceTabScope>
        </Provider>
      </MantineProvider>,
    ),
  );
  return cards;
}

async function mountPanelAgain() {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={atoms}>
          <WorkspaceTabScope tabId={owner.value}>
            <TreeStateContext.Provider value={tree}>
              <PracticePanel />
            </TreeStateContext.Provider>
          </WorkspaceTabScope>
        </Provider>
      </MantineProvider>,
    ),
  );
}

function deckIdentity() {
  return fileDeckKey(fileWorkspaceKey(getTabFile(owner)!.handle));
}

test("Practice writes weights from one batch over the merged tree, whatever the tab's Start", async () => {
  mocks.native.searchPositionsCounts.mockImplementation(async (_db, fens: string[]) =>
    fens.map((fen) => ({ fen, moves: distinctiveOpenings(fen, 30) })),
  );
  await mountPanel([0, 0]);
  await vi.waitFor(() => expect(mocks.native.searchPositionsCounts).toHaveBeenCalledOnce());
  const fens = mocks.native.searchPositionsCounts.mock.calls[0][1] as string[];
  expect(fens).toEqual(
    expect.arrayContaining([
      getBoardState(tree.getState().root.fen),
      getBoardState(tree.getState().root.children[0].fen),
      getBoardState(tree.getState().root.children[0].children[0].fen),
    ]),
  );
  await vi.waitFor(() => {
    const deck = atoms.get(deckAtomFamily(deckIdentity()));
    expect(deck.positions.some((position) => position.weight === 0.3)).toBe(true);
  });
  expect(mocks.native.searchPositionsCounts).toHaveBeenCalledOnce();
});

test("a narrowed Start keeps the merged tree's in-flight request and writes weights from its reply", async () => {
  const pending: { signal: AbortSignal; resolve: (e5Games: number) => void }[] = [];
  mocks.native.searchPositionsCounts.mockImplementation(
    async (_db, fens: string[], _operation: string, { signal }: { signal: AbortSignal }) => {
      const e5Games = await new Promise<number>((resolve) => {
        pending.push({ signal, resolve });
      });
      return fens.map((fen) => ({ fen, moves: distinctiveOpenings(fen, e5Games) }));
    },
  );
  await mountPanel([]);
  await vi.waitFor(() => expect(pending).toHaveLength(1));
  const first = pending[0];
  await act(async () => {
    tree.getState().setStart([0, 0]);
    tree.getState().save("b".repeat(64));
  });
  // Statistics belong to positions, not to a Start: the scan of the whole tree goes on.
  expect(first.signal.aborted).toBe(false);
  expect(
    atoms.get(deckAtomFamily(deckIdentity())).positions.every((position) => !position.weight),
  ).toBe(true);
  await act(async () => first.resolve(30));
  await vi.waitFor(() => {
    const deck = atoms.get(deckAtomFamily(deckIdentity()));
    expect(deck.positions.some((position) => position.weight === 0.3)).toBe(true);
  });
  expect(pending).toHaveLength(1);
});

test("a notation focus leaves the coverage request and the reach weights unchanged", async () => {
  mocks.native.searchPositionsCounts.mockImplementation(async (_db, fens: string[]) =>
    fens.map((fen) => ({ fen, moves: distinctiveOpenings(fen, 30) })),
  );
  await mountPanel([]);
  await vi.waitFor(() => expect(mocks.native.searchPositionsCounts).toHaveBeenCalledOnce());
  await vi.waitFor(() => {
    const deck = atoms.get(deckAtomFamily(deckIdentity()));
    expect(deck.positions.some((position) => position.weight === 0.3)).toBe(true);
  });
  const requested = mocks.native.searchPositionsCounts.mock.calls[0][1];
  const weights = atoms
    .get(deckAtomFamily(deckIdentity()))
    .positions.map((position) => [position.fen, position.weight]);

  await act(async () => {
    tree.getState().goToMove([0, 0]);
    atoms.set(notationFocusFamily(owner.value), {
      documentId: tree.getState().documentId,
      tokens: ["e4", "e5"],
    });
  });
  await act(async () => {
    tree.getState().goToMove([0, 0, 0]);
  });

  expect(mocks.native.searchPositionsCounts).toHaveBeenCalledOnce();
  expect(mocks.native.searchPositionsCounts.mock.calls[0][1]).toEqual(requested);
  expect(
    atoms
      .get(deckAtomFamily(deckIdentity()))
      .positions.map((position) => [position.fen, position.weight]),
  ).toEqual(weights);
  notationFocusFamily.remove(owner.value);
});

test("the weights' request holds the positions of every game of the file, not only the tab's", async () => {
  otherGames = [["d4", "d5", "c4"]];
  await mountPanel([]);
  await vi.waitFor(() => expect(mocks.native.searchPositionsCounts).toHaveBeenCalledOnce());
  const other = createTreeStore(undefined, defaultTree());
  expect(other.getState().makeMoves({ payload: ["d4", "d5"] }).success).toBe(true);
  const fens = mocks.native.searchPositionsCounts.mock.calls[0][1] as string[];
  expect(fens).toEqual(
    expect.arrayContaining([
      getBoardState(other.getState().root.children[0].fen),
      getBoardState(other.getState().root.children[0].children[0].fen),
    ]),
  );
});

test("without a merged tree no statistics are asked for the weights", async () => {
  await mountPanel([]);
  mocks.native.searchPositionsCounts.mockClear();
  await act(async () => root.unmount());
  root = createRoot(host);
  // Nothing is held any more: a merged tree would be asked for again.
  resetReferenceStatisticsForTests();
  mocks.document = buildDocument("r1", [], "games");
  await mountPanelAgain();
  await act(async () => {});
  expect(mocks.native.searchPositionsCounts).not.toHaveBeenCalled();
});
