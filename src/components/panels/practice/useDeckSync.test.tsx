import { Provider, createStore, useAtomValue } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildFromTree } from "@/components/files/opening";
import { deckAtomFamily, practiceSegmentGateFamily, tabsAtom } from "@/state/atoms";
import { fileDeckKey, resetPracticeMigrationForTests } from "@/state/practiceStorage";
import { buildDocument } from "@/state/repertoireDocument";
import { createTreeStore } from "@/state/store/tree";
import { defaultTree } from "@/utils/treeReducer";
import {
  deckDueResetKey,
  deckHasPositions,
  SYNC_MESSAGE_DISMISS_MS,
  tabDeckIdentity,
  useDeckSync,
  type UseDeckSyncParams,
  type UseDeckSyncResult,
} from "./useDeckSync";

const mocks = vi.hoisted(() => ({
  native: {
    loadPracticeDeck: vi.fn(),
    syncPracticePositions: vi.fn(),
    listPracticeDecks: vi.fn(),
  },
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

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

/** A file without games on disk: the tab's own tree is the deck's only source. */
const EMPTY_DOCUMENT = buildDocument("r1", [], null);

let host: HTMLDivElement;
let root: Root;
let mounted = false;

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  sessionStorage.clear();
  localStorage.clear();
  resetPracticeMigrationForTests();
  mocks.native.listPracticeDecks.mockResolvedValue({ decks: [], fileDecks: [], anomalies: [] });
  mocks.native.syncPracticePositions.mockImplementation(
    async (_file, _game, _generation, revision) => revision + 1,
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  mounted = true;
});

afterEach(async () => {
  if (mounted) {
    mounted = false;
    await act(async () => root.unmount());
  }
  host.remove();
  vi.useRealTimers();
  sessionStorage.clear();
  localStorage.clear();
});

async function mountSyncedDeck() {
  const initialTree = createTreeStore(undefined, defaultTree());
  initialTree.getState().makeMoves({ payload: ["e4", "e5", "Nf3"] });
  const initialCards = buildFromTree(initialTree.getState().root, "white", []);
  expect(initialCards.length).toBeGreaterThan(0);

  mocks.native.loadPracticeDeck.mockResolvedValue({
    epoch: "no-map",
    deck: {
      positionsDocument: JSON.stringify({ positions: initialCards }),
      revision: 1,
      generation: 0,
      migrated: false,
      unappliedReviews: 0,
      orphansAcknowledged: true,
    },
  });

  // Tree has an extra White reply so syncDeck reports added: 1, removed: 0.
  const updatedTree = createTreeStore(undefined, defaultTree());
  updatedTree.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5"] });

  const atomStore = createStore();
  const tabId = crypto.randomUUID();
  atomStore.set(tabsAtom, []);
  const deckIdentity = { file: `file-${crypto.randomUUID()}`, game: 0 };

  let latest!: UseDeckSyncResult;
  // Another reader of deck A (the Library's due counts in the app) keeps its atom loaded.
  function Keeper() {
    useAtomValue(deckAtomFamily(fileDeckKey(deckIdentity.file)));
    return null;
  }
  // The synced flag of every render, in order.
  const renders: boolean[] = [];
  function Harness(props: UseDeckSyncParams) {
    latest = useDeckSync(props);
    renders.push(latest.syncedWithTreeAndScope);
    return null;
  }

  async function renderTree(
    tree: ReturnType<typeof createTreeStore>,
    options: { treeNotReady?: boolean; identity?: typeof deckIdentity } = {},
  ) {
    await act(async () =>
      root.render(
        <Provider store={atomStore}>
          <Keeper />
          <Harness
            root={tree.getState().root}
            headers={{ ...tree.getState().headers, orientation: "white", start: [] }}
            treeNotReady={options.treeNotReady ?? false}
            deckIdentity={options.identity ?? deckIdentity}
            document={EMPTY_DOCUMENT}
            currentTabId={tabId}
          />
        </Provider>,
      ),
    );
    // Let async deck hydration and the subsequent sync effect settle.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  }

  await renderTree(updatedTree);

  return {
    getLatest: () => latest,
    renderTree,
    renders,
    atomStore,
    tabId,
    deckIdentity,
    initialTree,
    updatedTree,
  };
}

test("syncMessage clears after SYNC_MESSAGE_DISMISS_MS", async () => {
  const { getLatest } = await mountSyncedDeck();
  expect(getLatest().syncMessage).toEqual({ added: 1, removed: 0 });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(SYNC_MESSAGE_DISMISS_MS - 1);
  });
  expect(getLatest().syncMessage).toEqual({ added: 1, removed: 0 });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(getLatest().syncMessage).toBeNull();
});

test("clearSyncMessageTimer cancels the clear timeout without clearing syncMessage", async () => {
  const { getLatest } = await mountSyncedDeck();
  expect(getLatest().syncMessage).toEqual({ added: 1, removed: 0 });

  await act(async () => {
    getLatest().clearSyncMessageTimer();
  });
  expect(getLatest().syncMessage).toEqual({ added: 1, removed: 0 });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(SYNC_MESSAGE_DISMISS_MS * 2);
  });
  expect(getLatest().syncMessage).toEqual({ added: 1, removed: 0 });
});

test("a second sync before the first timer expires re-arms the dismiss timer", async () => {
  const { getLatest, renderTree } = await mountSyncedDeck();
  expect(getLatest().syncMessage).toEqual({ added: 1, removed: 0 });

  const elapsedBeforeSecondSync = 3_000;
  await act(async () => {
    await vi.advanceTimersByTimeAsync(elapsedBeforeSecondSync);
  });

  // Add two more White replies so the second sync sets a distinct message and re-arms the timer.
  const secondTree = createTreeStore(undefined, defaultTree());
  secondTree
    .getState()
    .makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4", "Nf6", "O-O"] });
  await renderTree(secondTree);
  expect(getLatest().syncMessage).toEqual({ added: 2, removed: 0 });

  // Reaching first sync + SYNC_MESSAGE_DISMISS_MS must not clear the newer message.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(SYNC_MESSAGE_DISMISS_MS - elapsedBeforeSecondSync);
  });
  expect(getLatest().syncMessage).toEqual({ added: 2, removed: 0 });

  // Just before second sync + SYNC_MESSAGE_DISMISS_MS it is still visible.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(elapsedBeforeSecondSync - 1);
  });
  expect(getLatest().syncMessage).toEqual({ added: 2, removed: 0 });

  // At second sync + SYNC_MESSAGE_DISMISS_MS it clears.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(getLatest().syncMessage).toBeNull();
});

test("reports synced with the current tree and scope on the tab gate", async () => {
  const { getLatest, atomStore, tabId } = await mountSyncedDeck();
  expect(getLatest().syncedWithTreeAndScope).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(atomStore.get(practiceSegmentGateFamily(tabId))).toEqual({
    synced: true,
    status: "ready",
  });
});

const keysOf = (positions: readonly { fen: string }[]) => positions.map(({ fen }) => fen).sort();

// Lets the debounced deck write and its queued persistence finish.
async function settleWrites() {
  for (let round = 0; round < 5; round++) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
  }
}

test("a tree that is not ready reads not synced from its first render and writes no deck", async () => {
  const { getLatest, renderTree, renders, atomStore, tabId, updatedTree } = await mountSyncedDeck();
  expect(getLatest().syncedWithTreeAndScope).toBe(true);
  await settleWrites();
  const writes = mocks.native.syncPracticePositions.mock.calls.length;
  const nextTree = createTreeStore(undefined, defaultTree());
  nextTree.getState().makeMoves({ payload: ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6", "Ba4"] });

  const before = renders.length;
  // The edit's own render: the hook still gets the synced tree, now marked not ready because the
  // store has moved on. Its first render already reads not synced, before any effect.
  await renderTree(updatedTree, { treeNotReady: true });
  expect(renders[before]).toBe(false);
  // The settled tree then arrives while still not ready (a deferred install).
  await renderTree(nextTree, { treeNotReady: true });
  expect(atomStore.get(practiceSegmentGateFamily(tabId))).toMatchObject({ synced: false });
  await settleWrites();
  expect(mocks.native.syncPracticePositions.mock.calls.length).toBe(writes);

  await renderTree(nextTree);
  await settleWrites();
  expect(getLatest().syncedWithTreeAndScope).toBe(true);
  expect(keysOf(getLatest().deck.positions)).toEqual(
    expect.arrayContaining(keysOf(buildFromTree(nextTree.getState().root, "white", []))),
  );
  expect(mocks.native.syncPracticePositions.mock.calls.length).toBeGreaterThan(writes);
  expect(atomStore.get(practiceSegmentGateFamily(tabId))).toEqual({
    synced: true,
    status: "ready",
  });
});

test("successive edits leave the deck synced with the last tree", async () => {
  const { getLatest, renderTree } = await mountSyncedDeck();
  const trees = [
    ["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"],
    ["e4", "e5", "Nf3", "Nc6", "Bc4"],
    ["e4", "e5", "Nf3", "Nc6", "Bc4", "Bc5", "c3"],
  ].map((moves) => {
    const tree = createTreeStore(undefined, defaultTree());
    tree.getState().makeMoves({ payload: moves });
    return tree;
  });
  for (const tree of trees) await renderTree(tree);
  await settleWrites();
  const last = trees.at(-1)!.getState().root;
  expect(getLatest().deck.status).toBe("ready");
  expect(keysOf(getLatest().deck.positions)).toEqual(keysOf(buildFromTree(last, "white", [])));
  const written = mocks.native.syncPracticePositions.mock.calls.at(-1)!;
  const document = JSON.parse(String(written[4])) as { positions: { fen: string }[] };
  expect(keysOf(document.positions)).toEqual(keysOf(buildFromTree(last, "white", [])));
});

test("returning to an already-loaded deck of the same tree and scope diffs it", async () => {
  const { getLatest, renderTree, deckIdentity, initialTree, updatedTree } = await mountSyncedDeck();
  // Deck A goes back to the initial tree's cards; deck B is then synced with the updated tree,
  // and the tab returns to deck A with that same tree and scope.
  await renderTree(initialTree);
  await settleWrites();
  const updatedKeys = keysOf(buildFromTree(updatedTree.getState().root, "white", []));
  expect(keysOf(getLatest().deck.positions)).not.toEqual(expect.arrayContaining(updatedKeys));
  const other = { file: `file-${crypto.randomUUID()}`, game: 0 };
  await renderTree(updatedTree, { identity: other });
  await settleWrites();
  expect(getLatest().syncedWithTreeAndScope).toBe(true);
  // Deck A's atom still holds the initial tree's cards: the same tree and scope must not pass for
  // synced with it.
  await renderTree(updatedTree, { identity: deckIdentity });
  await settleWrites();
  expect(keysOf(getLatest().deck.positions)).toEqual(expect.arrayContaining(updatedKeys));
});

test.each([
  ["ready", true],
  ["write-pending", true],
  ["write-blocked", true],
  ["loading", false],
  ["read-failed", false],
] as const)("a %s deck's positions are readable: %s", (status, readable) => {
  // A loading or unreadable deck holds no cards to count: its due figures are absent, not zero.
  expect(
    deckHasPositions({
      positions: [],
      revision: 0,
      generation: 0,
      unappliedReviews: 0,
      orphansAcknowledged: true,
      status,
    }),
  ).toBe(readable);
});

test("a tab's deck is its file's workspace key and game number; a board without a file has none", () => {
  const file = {
    type: "file" as const,
    handle: { id: { id: "deck-file" }, kind: "fileWorkspace" as const },
    name: "Repertoire.pgn",
    numGames: 3,
    metadata: { type: "repertoire" as const, tags: [] },
    lastModified: 0,
  };
  const tab = {
    name: "Repertoire",
    value: "deck-tab",
    type: "analysis" as const,
    gameOrigin: { kind: "file" as const, file, gameNumber: 2 },
  };
  const identity = tabDeckIdentity(tab);
  expect(identity.game).toBe(2);
  expect(identity.file).not.toBe("");
  expect(tabDeckIdentity({ ...tab, gameOrigin: { kind: "none" } })).toEqual({ file: "", game: 0 });
  // Another tab on the same deck re-arms the due timer.
  expect(deckDueResetKey(identity, tab)).not.toBe(
    deckDueResetKey(identity, { ...tab, value: "other" }),
  );
});
