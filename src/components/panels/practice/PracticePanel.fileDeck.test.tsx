import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { buildFromTree } from "@/components/files/opening";
import { activeTabAtom, deckAtomFamily, practiceSessionStatsFamily, tabsAtom } from "@/state/atoms";
import { fileDeckKey, resetPracticeMigrationForTests } from "@/state/practiceStorage";
import { buildDocument, type RepertoireDocument } from "@/state/repertoireDocument";
import { resetReferenceStatisticsForTests } from "@/state/referenceStatistics";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import type { Position } from "@/utils/practicePosition";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { defaultTree, getBoardState, type TreeState } from "@/utils/treeReducer";
import PracticePanel from "./PracticePanel";

const mocks = vi.hoisted(() => ({
  native: {
    loadPracticeDeck: vi.fn(),
    recordPracticeReview: vi.fn(),
    syncPracticePositions: vi.fn(),
    resetPracticeDeck: vi.fn(),
    loadPracticeReviews: vi.fn(),
    listPracticeDecks: vi.fn(),
    searchPositionsCounts: vi.fn(),
    collectionForDatabase: vi.fn(async () => null),
  },
  document: null as RepertoireDocument | null,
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
vi.mock("./useRepertoireDocument", () => ({ useTabRepertoireDocument: () => mocks.document }));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en-US" } }),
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

const HANDLE = { id: { id: "fixture-file" }, kind: "fileWorkspace" as const };

let host: HTMLDivElement;
let root: Root;
let atoms: ReturnType<typeof createStore>;
let tabTree: TreeStore;
const TAB = "practice-tab";

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  resetPracticeMigrationForTests();
  resetReferenceStatisticsForTests();
  mocks.native.listPracticeDecks.mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
  mocks.native.syncPracticePositions.mockImplementation(
    async (_file, _deck, _generation, revision) => revision + 1,
  );
  mocks.native.resetPracticeDeck.mockImplementation(
    async (_file, _deck, _generation, revision) => revision + 1,
  );
  mocks.native.loadPracticeReviews.mockResolvedValue({ entries: [], nextCursor: null });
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

function game(moves: string[], orientation?: "white" | "black"): TreeState {
  const store = createTreeStore(undefined, defaultTree());
  expect(store.getState().makeMoves({ payload: moves }).success).toBe(true);
  const state = store.getState();
  return { ...defaultTree(), root: state.root, headers: { ...state.headers, orientation } };
}

function documentOf(games: TreeState[]): RepertoireDocument {
  return buildDocument(
    "r1",
    games.map((tree, index) => ({ index, stamp: `s${index}`, parsed: { tree, losses: [] } })),
    null,
  );
}

const cardsOf = (state: TreeState, color: "white" | "black") =>
  buildFromTree(state.root, color, []);

/** Every card reviewed and due a second ago. */
function due(cards: Position[]): Position[] {
  return cards.map((card) => ({
    ...card,
    card: { ...card.card, reps: 1, due: new Date(Date.now() - 1_000) },
  }));
}

async function mount({
  games,
  gameNumber,
  stored,
}: {
  games: TreeState[];
  gameNumber: number;
  stored: Position[];
}) {
  mocks.document = documentOf(games);
  mocks.native.loadPracticeDeck.mockResolvedValue({
    epoch: "file-epoch",
    deck: {
      positionsDocument: JSON.stringify({ positions: stored }),
      revision: 1,
      generation: 0,
      migrated: false,
      unappliedReviews: 0,
      orphansAcknowledged: true,
    },
  });
  tabTree = createTreeStore(undefined, defaultTree());
  const own = games[gameNumber];
  tabTree.getState().setState({ ...tabTree.getState(), root: own.root, headers: own.headers });
  atoms = createStore();
  const owner = {
    name: "Practice",
    value: TAB,
    type: "analysis" as const,
    gameOrigin: {
      kind: "file" as const,
      gameNumber,
      file: {
        type: "file" as const,
        handle: HANDLE,
        name: "fixture.pgn",
        numGames: games.length,
        metadata: { type: "repertoire" as const, tags: [] },
        lastModified: 1,
      },
    },
  };
  atoms.set(tabsAtom, [owner], owner.value);
  atoms.set(activeTabAtom, owner.value);
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={atoms}>
          <WorkspaceTabScope tabId={TAB}>
            <TreeStateContext.Provider value={tabTree}>
              <PracticePanel />
            </TreeStateContext.Provider>
          </WorkspaceTabScope>
        </Provider>
      </MantineProvider>,
    ),
  );
  await vi.waitFor(() => expect(host.textContent).toContain("Board.Practice.ShowLogs"));
}

function countOf(label: string): string | undefined {
  const tile = [...host.querySelectorAll("[data-practice-counts] > *")].find((node) =>
    node.textContent?.startsWith(label),
  );
  return tile?.textContent?.slice(label.length);
}

async function click(label: string) {
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].findLast((value) =>
    value.textContent?.includes(label),
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

const keys = (cards: readonly { fen: string }[]) => cards.map((card) => getBoardState(card.fen));

const FILE = () => [
  game(["e4", "e5", "Nf3", "Nc6", "Bb5"], "white"),
  game(["d4", "d5", "c4"], "white"),
  game(["c4", "e5", "Nc3"], "white"),
];

test("a game tab's queue and due figure leave out cards only another game asks", async () => {
  const games = FILE();
  const all = due(games.flatMap((tree) => cardsOf(tree, "white")));
  await mount({ games, gameNumber: 1, stored: all });

  expect(countOf("Board.Practice.Due")).toBe("1");
  // The session starts once the deck's pending write has settled.
  await vi.waitFor(
    () =>
      expect(atoms.get(deckAtomFamily(fileDeckKey(fileWorkspaceKey(HANDLE)))).status).toBe("ready"),
    { timeout: 3_000 },
  );
  await click("Board.Practice.StartPractice");
  expect(atoms.get(practiceSessionStatsFamily(TAB)).remainingPositionKeys).toEqual(
    keys(cardsOf(games[1], "white")),
  );
  // The other games' cards are still in the file's deck.
  expect(keys(atoms.get(deckAtomFamily(fileDeckKey(fileWorkspaceKey(HANDLE)))).positions)).toEqual(
    expect.arrayContaining(keys(all)),
  );
});

test("Reset from a game tab starts every game of the file again and says so", async () => {
  const games = FILE();
  const all = due(games.flatMap((tree) => cardsOf(tree, "white")));
  await mount({ games, gameNumber: 1, stored: all });

  await click("Common.Reset");
  expect(document.body.textContent).toContain("Board.Practice.Reset.FileDescription");
  await click("Common.Reset");
  await vi.waitFor(() => expect(mocks.native.resetPracticeDeck).toHaveBeenCalledOnce());
  const [, deck, , , positionsDocument] = mocks.native.resetPracticeDeck.mock.calls[0];
  expect(deck).toEqual({ kind: "file" });
  const written = JSON.parse(positionsDocument).positions as Position[];
  expect(keys(written).sort()).toEqual(keys(all).sort());
  expect(written.every((card) => card.card.reps === 0)).toBe(true);
});

test("Reset waits for the file: it is off while the file's games cannot be read", async () => {
  const games = FILE();
  await mount({ games, gameNumber: 1, stored: due(cardsOf(games[1], "white")) });
  mocks.document = { status: "unavailable", error: { category: "unexpected", message: "gone" } };
  await act(async () =>
    tabTree.getState().setState({ ...tabTree.getState(), root: { ...tabTree.getState().root } }),
  );
  const reset = [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (button) => button.textContent === "Common.Reset",
  );
  expect(reset?.disabled).toBe(true);
});

test("the Logs read the file deck's reviews", async () => {
  const games = FILE();
  await mount({ games, gameNumber: 1, stored: due(cardsOf(games[1], "white")) });

  await click("Board.Practice.ShowLogs");
  await vi.waitFor(() => expect(mocks.native.loadPracticeReviews).toHaveBeenCalled());
  expect(mocks.native.loadPracticeReviews.mock.calls[0][1]).toEqual({ kind: "file" });
});

test("a game without a colour in a black file asks black's moves", async () => {
  const games = [game(["e4", "c5"], "black"), game(["d4", "Nf6"])];
  await mount({ games, gameNumber: 1, stored: due(cardsOf(games[1], "black")) });

  expect(countOf("Board.Practice.Due")).toBe("1");
  // The sync added game 0's card to the file deck; the session starts once it is written.
  await vi.waitFor(
    () =>
      expect(atoms.get(deckAtomFamily(fileDeckKey(fileWorkspaceKey(HANDLE)))).status).toBe("ready"),
    { timeout: 3_000 },
  );
  await click("Board.Practice.StartPractice");
  expect(atoms.get(practiceSessionStatsFamily(TAB)).remainingPositionKeys).toEqual(
    keys(cardsOf(games[1], "black")),
  );
});
