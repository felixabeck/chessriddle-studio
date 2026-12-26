import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { WorkspaceEntry, WorkspaceListing } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { buildFromTree } from "@/components/files/opening";
import {
  activeTabAtom,
  deckAtomFamily,
  fileWorkspaceAtom,
  practiceMoveControllerFamily,
  practiceSessionStatsFamily,
  practiceStateFamily,
  tabsAtom,
} from "@/state/atoms";
import { removeFileFreshness, setFileFreshness } from "@/state/fileFreshness";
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
    listFileWorkspace: vi.fn(),
  },
  document: null as RepertoireDocument | null,
  /** The checked revision the panel last asked the document at. */
  documentRevision: undefined as unknown,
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
vi.mock("./useRepertoireDocument", () => ({
  useTabRepertoireDocument: (...args: unknown[]) => {
    mocks.documentRevision = args[3];
    return mocks.document;
  },
}));
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name === undefined ? key : `${key}:${options.name}`,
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
  removeFileFreshness(TAB);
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
  open = games[gameNumber],
}: {
  games: TreeState[];
  gameNumber: number;
  stored: Position[];
  /** The tab's own tree; the game on disk by default. */
  open?: TreeState;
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
  tabTree.getState().setState({ ...tabTree.getState(), root: open.root, headers: open.headers });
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

/** Starts practice once the deck's pending write has settled and the panel shows it. */
async function startPractice() {
  await vi.waitFor(
    () =>
      expect(atoms.get(deckAtomFamily(fileDeckKey(fileWorkspaceKey(HANDLE)))).status).toBe("ready"),
    { timeout: 3_000 },
  );
  // The deck settles outside act: without this flush the click could meet the panel before it.
  await act(async () => {});
  await click("Board.Practice.StartPractice");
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
  await startPractice();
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

test("the Reset question names the folder of a file another Library file shares its name with", async () => {
  const entry = {
    handle: HANDLE,
    kind: "file",
    name: "fixture.pgn",
    children: [],
    metadata: { type: "repertoire", tags: [] },
    readError: null,
    gameCount: 1,
    lastModified: 1n,
  } satisfies WorkspaceEntry;
  const handle = (id: string) => ({ id: { id }, kind: "fileWorkspace" as const });
  mocks.native.listFileWorkspace.mockResolvedValue({
    entries: [
      {
        ...entry,
        handle: handle("white"),
        kind: "directory",
        name: "White",
        children: [entry],
        metadata: null,
        gameCount: null,
      },
      { ...entry, handle: handle("other") },
    ],
    unread: [],
  } satisfies WorkspaceListing);
  const games = FILE();
  await mount({
    games,
    gameNumber: 1,
    stored: due(games.flatMap((tree) => cardsOf(tree, "white"))),
  });
  // Listings are cached by workspace across tests.
  await act(async () => atoms.set(fileWorkspaceAtom, handle(crypto.randomUUID())));

  await click("Common.Reset");
  // The listing answers outside act.
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain(
      "Board.Practice.Reset.FileDescription:White / fixture.pgn",
    ),
  );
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
  await startPractice();
  expect(atoms.get(practiceSessionStatsFamily(TAB)).remainingPositionKeys).toEqual(
    keys(cardsOf(games[1], "black")),
  );
});

/** Black chapters after 1. e4, one per list of `replies`. */
const defences = (...replies: string[][]) =>
  replies.map((moves) => {
    const tree = structuredClone(game(["e4", moves[0]], "black"));
    const [afterE4] = tree.root.children;
    for (const move of moves.slice(1)) {
      afterE4.children.push(...game(["e4", move], "black").root.children[0].children);
    }
    return tree;
  });

/** Answers `san` after 1. e4 in the tab of the second chapter, whose card is well known and due. */
async function answerInSecondChapter(san: string, games: TreeState[], open = games[1]) {
  await mount({ games, gameNumber: 1, stored: due(cardsOf(open, "black")), open });
  mocks.native.recordPracticeReview.mockImplementation(
    async (_file, _deck, _epoch, write) => write.revision + 1,
  );
  await startPractice();
  await vi.waitFor(() => expect(atoms.get(practiceStateFamily(TAB)).phase).toBe("waiting"), {
    timeout: 3_000,
  });
  return submit(san);
}

async function submit(san: string) {
  await act(async () => atoms.get(practiceMoveControllerFamily(TAB))!.submitMove(san));
  return {
    phase: atoms.get(practiceStateFamily(TAB)).phase,
    wrong: atoms.get(practiceSessionStatsFamily(TAB)).incorrect,
    ratings: mocks.native.recordPracticeReview.mock.calls.map(
      ([, , , write]) => JSON.parse(write.entry).rating,
    ),
  };
}

const HINTED = { phase: "waiting", wrong: 0, ratings: [] };
/** 1 is Again. */
const FAILED = { phase: "retry", wrong: 1, ratings: [1] };

test("a reply only another chapter holds gets the hint and no rating", async () => {
  expect(await answerInSecondChapter("c5", defences(["c5"], ["e6"]))).toEqual(HINTED);
  expect(host.textContent).toContain("Board.Practice.Alternative");
});

test("a paused chapter's reply is a repertoire move too", async () => {
  const games = defences(["c5"], ["e6"]);
  games[0].headers.other = { Training: "paused" };
  expect(await answerInSecondChapter("c5", games)).toEqual(HINTED);
});

test("the file's chapters as they are now decide, not as they were when practice started", async () => {
  expect(await answerInSecondChapter("c5", defences(["c5"], ["e6"]))).toEqual(HINTED);
  mocks.document = documentOf(defences(["d5"], ["e6"]));
  await act(async () =>
    tabTree.getState().setState({ ...tabTree.getState(), root: { ...tabTree.getState().root } }),
  );
  expect(await submit("d5")).toEqual(HINTED);
  expect(await submit("c5")).toEqual(FAILED);
});

test("a change of another chapter on disk asks for the document again", async () => {
  await mount({ games: defences(["c5"], ["e6"]), gameNumber: 1, stored: [] });
  await act(async () => setFileFreshness(TAB, "verified", { verifiedRevision: "r2" }));
  expect(mocks.documentRevision).toBe("r2");
});

test("a move no chapter holds is wrong and rates the card Again", async () => {
  expect(await answerInSecondChapter("d5", defences(["c5"], ["e6"]))).toEqual(FAILED);
  expect(host.textContent).not.toContain("Board.Practice.Alternative");
});

test("a reply another chapter holds only as a mistake is one", async () => {
  const games = defences(["c5"], ["e6"]);
  games[0].root.children[0].children[0].nags = [2];
  expect(await answerInSecondChapter("c5", games)).toEqual(FAILED);
  expect(host.textContent).toContain("Board.Practice.MistakeMove");
});

test("a reply deleted in the tab is wrong while the chapter on disk still holds it", async () => {
  const [open] = defences(["e6"]);
  expect(await answerInSecondChapter("d5", defences(["c5"], ["e6", "d5"]), open)).toEqual(FAILED);
});
