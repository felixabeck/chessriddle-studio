import { MantineProvider } from "@mantine/core";
import { Provider, createStore } from "jotai";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { buildFromTree } from "@/components/files/opening";
import { BoardArrangementContext } from "@/components/tabs/BoardTabLayout";
import {
  activeTabAtom,
  deckAtomFamily,
  notationFocusFamily,
  practiceStartRequestFamily,
  practiceSessionStatsFamily,
  practiceStateFamily,
  tabFamily,
  tabsAtom,
} from "@/state/atoms";
import type { PanelAreaId } from "@/state/boardArrangement";
import { resetPracticeMigrationForTests, fileDeckKey } from "@/state/practiceStorage";
import { resetReferenceStatisticsForTests } from "@/state/referenceStatistics";
import { createTreeStore, type TreeStore } from "@/state/store/tree";
import { WorkspaceTabScope } from "@/state/tabScope";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { defaultTree, getBoardState } from "@/utils/treeReducer";
import { focusTokens } from "@/components/common/notationRows";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { getTabFile } from "@/utils/tabs";
import PracticePanel from "./PracticePanel";
import RepertoireInfo from "./RepertoireInfo";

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
// The tab's file holds no other game: the deck's only source is the tab itself.
vi.mock("./useRepertoireDocument", async () => {
  const { buildDocument } = await import("@/state/repertoireDocument");
  const document = buildDocument("r1", [], null);
  return { useTabRepertoireDocument: () => document };
});
vi.mock("@/utils/sound", () => ({ playSound: vi.fn() }));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notificationShow },
}));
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

let host: HTMLDivElement;
let root: Root;
let tree: TreeStore;
let atoms: ReturnType<typeof createStore>;
let owner: import("@/state/workspaceTypes").Tab;
let showPanels!: (panels: { repertoire: boolean; practice: boolean }) => void;

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  resetPracticeMigrationForTests();
  resetReferenceStatisticsForTests();
  mocks.native.listPracticeDecks.mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
  mocks.native.syncPracticePositions.mockImplementation(
    async (_file, _game, _generation, revision) => revision + 1,
  );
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

function deckResponse(cards: unknown[]) {
  return {
    epoch: "no-map",
    deck: {
      positionsDocument: JSON.stringify({ positions: cards }),
      revision: 1,
      generation: 0,
      migrated: false,
      unappliedReviews: 0,
      orphansAcknowledged: true,
    },
  };
}

function Panels({
  shownAreas,
  windowAreas,
}: {
  shownAreas: ReadonlySet<PanelAreaId>;
  windowAreas: ReadonlySet<PanelAreaId>;
}) {
  const [panels, setPanels] = useState({ repertoire: true, practice: false });
  showPanels = setPanels;
  return (
    <BoardArrangementContext.Provider
      value={{
        shownPanelAreas: shownAreas,
        shownEngineAreas: new Set(),
        windowAreas,
        returnFromWindow: async () => undefined,
        keepNotationHere: () => undefined,
        getAreaTarget: () => undefined,
        arrangingAvailable: false,
        canTakeOut: () => false,
        canTakeOutEngine: () => false,
        returnPanel: () => undefined,
        returnEngine: () => undefined,
        switchEngine: () => undefined,
        registerReturnListener: () => undefined,
        beginDrag: () => undefined,
        consumeSuppressedClick: () => undefined,
        startPlacing: () => undefined,
        tabsHidden: false,
        setTabsHidden: () => undefined,
      }}
    >
      {panels.repertoire && <RepertoireInfo />}
      {panels.practice && <PracticePanel />}
    </BoardArrangementContext.Provider>
  );
}

/** 1. e4 e5 2. Nf3 (named "Open game" at 1... e5) and 1. d4 d5 2. c4, cursor at the root. */
async function mount(
  loadDeck: () => Promise<unknown> = async () => deckResponse(cards()),
  shownAreas: ReadonlySet<PanelAreaId> = new Set(),
  empty = false,
  windowAreas: ReadonlySet<PanelAreaId> = new Set(),
) {
  tree = createTreeStore(undefined, defaultTree());
  const play = (moves: string[]) => {
    if (!tree.getState().makeMoves({ payload: moves }).success)
      throw new Error(`the fixture cannot play ${moves.join(" ")}`);
    tree.getState().goToStart();
  };
  if (!empty) {
    play(["e4", "e5", "Nf3"]);
    play(["d4", "d5", "c4"]);
    tree.getState().setPositionName([0, 0], "Open game");
  }
  tree.getState().save("a".repeat(64));
  mocks.native.loadPracticeDeck.mockImplementation(loadDeck);
  atoms = createStore();
  owner = {
    name: "Repertoire",
    value: crypto.randomUUID(),
    type: "analysis",
    gameOrigin: {
      kind: "file",
      gameNumber: 0,
      file: {
        type: "file",
        handle: { id: { id: crypto.randomUUID() }, kind: "fileWorkspace" },
        name: "Repertoire",
        numGames: 1,
        metadata: { type: "repertoire", tags: [] },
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
          <WorkspaceTabScope tabId={owner.value}>
            <TreeStateContext.Provider value={tree}>
              <Panels shownAreas={shownAreas} windowAreas={windowAreas} />
            </TreeStateContext.Provider>
          </WorkspaceTabScope>
        </Provider>
      </MantineProvider>,
    ),
  );
}

function cards() {
  return buildFromTree(tree.getState().root, "white", []);
}

function deckAtom() {
  return deckAtomFamily(fileDeckKey(fileWorkspaceKey(getTabFile(owner)!.handle)));
}

/** A failed write leaves the held deck write-blocked. */
async function blockDeckWrites() {
  mocks.native.syncPracticePositions.mockRejectedValueOnce(new Error("disk full"));
  await act(async () => {
    void atoms.set(deckAtom(), { type: "sync", positions: cards().slice(1) });
  });
  await vi.waitFor(() => expect(atoms.get(deckAtom()).status).toBe("write-blocked"), {
    timeout: 3000,
  });
}

const phase = () => atoms.get(practiceStateFamily(owner.value)).phase;

/** The part, not the whole repertoire, started: its only card is the position after 1. e4 e5. */
function expectOpenGameCard() {
  const e4 = tree.getState().root.children.find((node) => node.san === "e4")!;
  const state = atoms.get(practiceStateFamily(owner.value));
  expect(state.currentFen).toBe(e4.children[0].fen);
  // The session holds that one card; the whole repertoire would add 1. d4 d5's (2. c4).
  expect(atoms.get(practiceSessionStatsFamily(owner.value)).remainingPositionKeys).toEqual([
    getBoardState(e4.children[0].fen),
  ]);
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await Promise.resolve();
  });
}

/** "Train this part" in the named position's menu of the Repertoire panel. */
async function trainOpenGame() {
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>(
        '[data-named-position="Open game"] [aria-label="Common.MoreOptions"]',
      )!
      .click(),
  );
  const item = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
      (element) => element.textContent === "Board.Practice.Build.TrainPart",
    );
    expect(found).toBeDefined();
    return found!;
  });
  await act(async () => item.click());
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("Train this part focuses the part, selects Practice, and Practice starts it once its deck is ready", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  await trainOpenGame();
  expect(atoms.get(tabFamily(owner.value))).toBe("practice");
  expect(atoms.get(notationFocusFamily(owner.value))).toEqual({
    documentId: tree.getState().documentId,
    tokens: ["e4", "e5"],
  });
  expect(atoms.get(practiceStartRequestFamily(owner.value))).not.toBeNull();

  // The strip shows Practice; its deck is still loading.
  await act(async () => showPanels({ repertoire: false, practice: true }));
  expect(atoms.get(practiceStartRequestFamily(owner.value))).toBeNull();
  expect(phase()).toBe("idle");
  await act(async () => load.resolve(deckResponse(cards())));
  await vi.waitFor(() => expect(phase()).not.toBe("idle"));
  expectOpenGameCard();
  notationFocusFamily.remove(owner.value);
});

/**
 * "Train" on `folder` as the Folders view lists it at `path` (by default Main after 1. e4: the line
 * 1... e5 2. Nf3 and its card).
 */
async function trainFolderOfOpenGame(path: number[] = [0], folder = "") {
  await act(async () => showPanels({ repertoire: false, practice: true }));
  await act(async () =>
    atoms.set(practiceStartRequestFamily(owner.value), {
      documentId: tree.getState().documentId,
      tokens: focusTokens(tree.getState().root, path),
      folder,
    }),
  );
  expect(atoms.get(practiceStartRequestFamily(owner.value))).toBeNull();
}

test("a folder's Train starts the cards of the folder's lines once the deck is ready", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  await trainFolderOfOpenGame();
  await act(async () => load.resolve(deckResponse(cards())));
  await vi.waitFor(() => expect(phase()).not.toBe("idle"));
  // The folder's one card below 1. e4, not the whole repertoire (1. d4 d5 2. c4 is not asked).
  expectOpenGameCard();
});

test("the Coach's start of a file's practice starts its due and new cards once the deck is ready", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  await act(async () => showPanels({ repertoire: false, practice: true }));
  await act(async () => atoms.set(practiceStartRequestFamily(owner.value), { whole: true }));
  expect(atoms.get(practiceStartRequestFamily(owner.value))).toBeNull();
  expect(phase()).toBe("idle");
  await act(async () => load.resolve(deckResponse(cards())));
  await vi.waitFor(() => expect(phase()).not.toBe("idle"));
  // Both lines' cards, 1. e4 e5's and 1. d4 d5 2. c4's, not one part.
  const all = cards().map((card) => getBoardState(card.fen));
  expect(all).toHaveLength(2);
  expect(
    [...atoms.get(practiceSessionStatsFamily(owner.value)).remainingPositionKeys].sort(),
  ).toEqual([...all].sort());
});

test("the Coach's start of a file's practice is dropped when the deck's write is blocked, also after a re-read", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  await act(async () => showPanels({ repertoire: false, practice: true }));
  await act(async () => atoms.set(practiceStartRequestFamily(owner.value), { whole: true }));
  mocks.native.syncPracticePositions.mockRejectedValue(new Error("disk full"));
  await act(async () => load.resolve(deckResponse(cards().slice(1))));
  await vi.waitFor(() => expect(atoms.get(deckAtom()).status).toBe("write-blocked"), {
    timeout: 3000,
  });
  // A re-read deck is ready again: the dropped start does not come back.
  mocks.native.syncPracticePositions.mockImplementation(
    async (_file, _game, _generation, revision) => revision + 1,
  );
  mocks.native.loadPracticeDeck.mockImplementation(async () => deckResponse(cards()));
  await act(async () => {
    await atoms.set(deckAtom(), { type: "retry" });
  });
  await vi.waitFor(() => expect(atoms.get(deckAtom()).status).toBe("ready"));
  await flush();
  expect(phase()).toBe("idle");
});

test("a folder's Train is dropped after the document changed or its position left the tree", async () => {
  for (const spoil of ["document", "deleted", "deeper", "other-folder"] as const) {
    const load = deferred<unknown>();
    await mount(() => load.promise);
    if (spoil === "deeper") {
      // 1. e4 also holds 1... c5 2. Nf3, so 1. e4 keeps lines once 1... e5 is gone.
      await act(async () => {
        tree.getState().goToMove([0]);
        tree.getState().makeMoves({ payload: ["c5", "Nf3"] });
        tree.getState().goToStart();
      });
    }
    await trainFolderOfOpenGame(spoil === "deeper" ? [0, 0] : [0]);
    const state = tree.getState();
    if (spoil === "document") {
      await act(async () => tree.setState({ documentId: state.documentId + 1 }));
    } else if (spoil === "deleted") {
      // 1. e4 goes: the index path [0] would now name 1. d4, the move tokens name nothing.
      await act(async () => state.deleteMove([0]));
    } else if (spoil === "deeper") {
      // Listed after 1. e4 e5, and 1... e5 goes: the part of the position still there is not it.
      await act(async () => state.deleteMove([0, 0]));
    } else {
      // Every line below 1. e4 moved to another folder: Main holds nothing there any more.
      await act(async () => state.setFolderMarks([{ path: [0], folder: "Smith" }]));
    }
    const stats = atoms.get(practiceSessionStatsFamily(owner.value));
    await act(async () => load.resolve(deckResponse(cards())));
    await flush();
    expect({ spoil, phase: phase() }).toEqual({ spoil, phase: "idle" });
    // Nothing was started, not even a session over no card.
    expect({ spoil, same: atoms.get(practiceSessionStatsFamily(owner.value)) === stats }).toEqual({
      spoil,
      same: true,
    });
    await act(async () => root.render(null));
  }
});

test("a folder's Train reads the cards in the tab's colour", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  await act(async () =>
    tree.setState({ headers: { ...tree.getState().headers, orientation: "black" } }),
  );
  await trainFolderOfOpenGame();
  await act(async () =>
    load.resolve(deckResponse(buildFromTree(tree.getState().root, "black", []))),
  );
  await vi.waitFor(() => expect(phase()).not.toBe("idle"));
  // As Black the line 1. e4 e5 2. Nf3 holds Black's card after 1. e4, not White's after 1... e5.
  const e4 = tree.getState().root.children.find((node) => node.san === "e4")!;
  expect(atoms.get(practiceSessionStatsFamily(owner.value)).remainingPositionKeys).toEqual([
    getBoardState(e4.fen),
  ]);
});

test("a folder's Train reads the named folder's cards when Practice starts", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  // From the start, a folder named on 1. e4 holds 1... e5 2. Nf3 only: not 1. d4 d5 2. c4.
  await act(async () => tree.getState().setFolderMarks([{ path: [0], folder: "Smith" }]));
  await trainFolderOfOpenGame([], "Smith");
  await act(async () => load.resolve(deckResponse(cards())));
  await vi.waitFor(() => expect(phase()).not.toBe("idle"));
  expectOpenGameCard();
});

test("a folder's Train reads its cards under the tab's Start: a folder outside Start trains nothing", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  // 1. e3 e6 2. e4 e5 reaches the position after 1. e4 e5 (the card inside Start) by another move
  // order, outside Start; its folder holds no card position under that Start.
  await act(async () => {
    const state = tree.getState();
    state.makeMoves({ payload: ["e3", "e6", "e4", "e5", "Nf3"] });
    state.goToStart();
    state.setFolderMarks([{ path: [2], folder: "Out" }]);
  });
  await trainFolderOfOpenGame([], "Out");
  // Start is set after the request: Practice reads it when it starts.
  await act(async () => tree.getState().setStart([0, 0]));
  const stats = atoms.get(practiceSessionStatsFamily(owner.value));
  await act(async () => load.resolve(deckResponse(cards())));
  // Past the deck sync's debounce, so a start would have happened by now.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 700));
  });
  await flush();
  expect(phase()).toBe("idle");
  expect(atoms.get(practiceSessionStatsFamily(owner.value))).toBe(stats);
});

test("the start is dropped when another focus is set, after a chapter switch, or on an unreadable deck", async () => {
  for (const spoil of ["focus", "chapter", "read-failed"] as const) {
    const load = deferred<unknown>();
    await mount(() => load.promise);
    await trainOpenGame();
    await act(async () => showPanels({ repertoire: false, practice: true }));
    if (spoil === "focus") {
      await act(async () =>
        atoms.set(notationFocusFamily(owner.value), {
          documentId: tree.getState().documentId,
          tokens: ["d4"],
        }),
      );
      await act(async () => load.resolve(deckResponse(cards())));
    } else if (spoil === "chapter") {
      await act(async () => tree.setState({ documentId: tree.getState().documentId + 1 }));
      await act(async () => load.resolve(deckResponse(cards())));
    } else {
      await act(async () => load.reject(new Error("deck unreadable")));
    }
    await flush();
    expect(phase()).toBe("idle");
    notationFocusFamily.remove(owner.value);
    await act(async () => root.render(null));
  }
});

test("the start is dropped when Practice is left before its deck is ready", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  await trainOpenGame();
  await act(async () => showPanels({ repertoire: false, practice: true }));
  await act(async () => showPanels({ repertoire: true, practice: false }));
  await act(async () => load.resolve(deckResponse(cards())));
  await act(async () => showPanels({ repertoire: false, practice: true }));
  await flush();
  expect(phase()).toBe("idle");
  notationFocusFamily.remove(owner.value);
});

test("the right part starts after the named move was promoted before the deck was ready", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  await trainOpenGame();
  await act(async () => showPanels({ repertoire: false, practice: true }));
  await act(async () => tree.getState().promoteVariation([1]));
  await act(async () => load.resolve(deckResponse(cards())));
  await vi.waitFor(() => expect(phase()).not.toBe("idle"));
  // The promoted tree still starts the Open game: its card is 1... e5's reply.
  expect(tree.getState().root.children.map((node) => node.san)).toEqual(["d4", "e4"]);
  expectOpenGameCard();
  notationFocusFamily.remove(owner.value);
});

test("with the Repertoire panel holding the deck, Practice syncs once and re-reads a write-blocked deck at mount", async () => {
  await mount(async () => deckResponse(cards()), new Set(["repertoire"]));
  await vi.waitFor(() => expect(atoms.get(deckAtom()).status).toBe("ready"));
  expect(mocks.native.loadPracticeDeck).toHaveBeenCalledTimes(1);

  // Practice beside the pulled-out panel: no second hydration.
  await act(async () => showPanels({ repertoire: true, practice: true }));
  await flush();
  expect(mocks.native.loadPracticeDeck).toHaveBeenCalledTimes(1);
  await act(async () => showPanels({ repertoire: true, practice: false }));

  // A deck blocked while Practice was away is re-read when Practice mounts, and the start waits
  // for that re-read.
  await blockDeckWrites();
  await trainOpenGame();
  await act(async () => showPanels({ repertoire: true, practice: true }));
  await vi.waitFor(() => expect(mocks.native.loadPracticeDeck).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(phase()).not.toBe("idle"));
  notationFocusFamily.remove(owner.value);
});

test("the start is dropped when the mount's re-read of a write-blocked deck fails", async () => {
  await mount(async () => deckResponse(cards()), new Set(["repertoire"]));
  await vi.waitFor(() => expect(atoms.get(deckAtom()).status).toBe("ready"));
  await blockDeckWrites();
  mocks.native.loadPracticeDeck.mockRejectedValue(new Error("still blocked"));
  await trainOpenGame();
  await act(async () => showPanels({ repertoire: true, practice: true }));
  await vi.waitFor(() => expect(atoms.get(deckAtom()).status).toBe("read-failed"));
  await flush();
  expect(phase()).toBe("idle");
  notationFocusFamily.remove(owner.value);
});

test("the empty deck's button goes to the Repertoire panel and is absent while that panel is its own area", async () => {
  await mount(async () => deckResponse([]), new Set(), true);
  await act(async () => showPanels({ repertoire: false, practice: true }));
  const button = await vi.waitFor(() => {
    const found = [...host.querySelectorAll("button")].find(
      (element) => element.textContent === "Board.Practice.GoToRepertoire",
    );
    expect(found).toBeDefined();
    return found!;
  });
  atoms.set(tabFamily(owner.value), "practice");
  await act(async () => button.click());
  expect(atoms.get(tabFamily(owner.value))).toBe("repertoire");

  await act(async () => root.render(null));
  for (const [onBoard, inWindow] of [
    [["repertoire"], []],
    [[], ["repertoire"]],
  ] as const) {
    await act(async () => root.render(null));
    await mount(async () => deckResponse([]), new Set(onBoard), true, new Set(inWindow));
    await act(async () => showPanels({ repertoire: true, practice: true }));
    await vi.waitFor(() =>
      expect(host.textContent).toContain("Board.Practice.NoPositionForTrain1"),
    );
    expect(host.textContent).not.toContain("Board.Practice.GoToRepertoire");
  }
});

test("a start waiting for its deck is dropped when the deck's write is blocked, and stays dropped after a re-read", async () => {
  const load = deferred<unknown>();
  await mount(() => load.promise);
  await trainOpenGame();
  await act(async () => showPanels({ repertoire: false, practice: true }));
  // The loaded deck lacks a card, so Practice writes before it can start; the write fails.
  mocks.native.syncPracticePositions.mockRejectedValue(new Error("disk full"));
  await act(async () => load.resolve(deckResponse(cards().slice(1))));
  await vi.waitFor(() => expect(atoms.get(deckAtom()).status).toBe("write-blocked"), {
    timeout: 3000,
  });
  // Retry reads the deck again and it is synced: the dropped start does not come back.
  mocks.native.syncPracticePositions.mockImplementation(
    async (_file, _game, _generation, revision) => revision + 1,
  );
  mocks.native.loadPracticeDeck.mockImplementation(async () => deckResponse(cards()));
  await act(async () => {
    await atoms.set(deckAtom(), { type: "retry" });
  });
  await vi.waitFor(() => expect(atoms.get(deckAtom()).status).toBe("ready"));
  await flush();
  expect(phase()).toBe("idle");
  notationFocusFamily.remove(owner.value);
});

test("the Repertoire panel alone never writes the deck, also after an edit", async () => {
  // The held deck lacks a card: only the Practice panel would write it.
  await mount(async () => deckResponse(cards().slice(1)));
  await vi.waitFor(() => expect(atoms.get(deckAtom()).status).toBe("ready"));
  await act(async () => {
    tree.getState().goToMove([1, 0, 0]);
    expect(tree.getState().makeMoves({ payload: ["Nc6"] }).success).toBe(true);
  });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await flush();
  expect(mocks.native.syncPracticePositions).not.toHaveBeenCalled();
});
