import { act } from "react";
import { recordFileWrite } from "@/platform/fileWrites";
import { createRoot, type Root } from "react-dom/client";
import { atom, createStore, Provider, type PrimitiveAtom } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createEmptyCard } from "ts-fsrs";
import type { FileWorkspaceHandle } from "@/bindings";
import type { PracticeDeckValue } from "@/state/practiceStorage";
import type { LibraryRow } from "./libraryData";
import { catalogueI18n, shippedCatalogues } from "@/tests/catalogues";
import type { SupportedLocale } from "@/i18n";
import {
  duePracticeChapterOf,
  dueTotalLabel,
  LIBRARY_DECK_CONCURRENCY,
  projectLibraryDueCounts,
  useLibraryDueCounts,
} from "./useLibraryDueCounts";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

type DeckParam = { file: string; deck: "file" };

const mocks = vi.hoisted(() => ({
  dueTrainingTargetOf: vi.fn(),
  family: vi.fn(),
  workspace: null as unknown as PrimitiveAtom<FileWorkspaceHandle | null>,
  newPerSession: null as unknown as PrimitiveAtom<number>,
  readDocument: vi.fn(),
}));
vi.mock("@/state/atoms", async () => {
  const { atom } = await import("jotai");
  mocks.workspace = atom<FileWorkspaceHandle | null>(null);
  mocks.newPerSession = atom(10);
  return {
    deckAtomFamily: mocks.family,
    fileWorkspaceAtom: mocks.workspace,
    practiceNewPerSessionAtom: mocks.newPerSession,
  };
});
vi.mock("@/state/repertoireDocument", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/repertoireDocument")>()),
  currentRepertoireDocument: (handle: FileWorkspaceHandle) => mocks.readDocument(handle),
}));
vi.mock("@/utils/openTreeTab", () => ({ dueTrainingTargetOf: mocks.dueTrainingTargetOf }));
// The fixtures play their moves on a tree store, which would play a sound.
vi.mock("@/utils/moveSound", () => ({ playMoveSound: vi.fn() }));
vi.mock("@/state/practiceStorage", () => ({
  fileDeckKey: (file: string) => ({ file, deck: "file" }),
}));

let root: Root;
let host: HTMLDivElement;
let store: ReturnType<typeof createStore>;
let latest: ReturnType<typeof useLibraryDueCounts>;
let decks: Map<string, PrimitiveAtom<PracticeDeckValue>>;
let mounted: Set<string>;
let pending: Set<string>;
let peak: number;

function deck(
  status: PracticeDeckValue["status"] = "ready",
  positions: PracticeDeckValue["positions"] = [],
): PracticeDeckValue {
  return {
    status,
    positions,
    revision: 0,
    generation: 0,
    unappliedReviews: 0,
    orphansAcknowledged: false,
  };
}
function repertoire(index: number): Extract<LibraryRow, { kind: "file" }> {
  const key = `file-${index}`;
  return {
    kind: "file",
    key,
    name: key,
    modified: 0,
    file: {
      type: "file",
      handle: { kind: "fileWorkspace", id: { id: key } },
      name: key,
      metadata: { type: "repertoire", tags: [] },
      lastModified: 0,
      numGames: 1,
    },
  };
}
function position(due: number, reps: number) {
  return { fen: "", answer: "", card: { ...createEmptyCard(new Date(due)), reps } };
}
function Consumer({ rows }: { rows: LibraryRow[] }) {
  latest = useLibraryDueCounts(rows);
  return <span>{latest.total}</span>;
}
async function render(rows: LibraryRow[]) {
  await act(async () =>
    root.render(
      <Provider store={store}>
        <Consumer rows={rows} />
      </Provider>,
    ),
  );
}
async function settle(file: string, value: PracticeDeckValue) {
  pending.delete(file);
  await act(async () => store.set(decks.get(file)!, value));
}

/** A document that cannot be read: every card of the stored deck counts. */
const UNREAD_DOCUMENT = {
  status: "unavailable",
  error: { category: "unexpected", message: "unreadable" },
} as const;

beforeEach(() => {
  mocks.readDocument.mockReset().mockResolvedValue(UNREAD_DOCUMENT);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-09T12:00:00Z"));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  store = createStore();
  decks = new Map();
  mounted = new Set();
  pending = new Set();
  peak = 0;
  mocks.family.mockReset();
  mocks.family.mockImplementation(({ file }: DeckParam) => {
    let value = decks.get(file);
    if (!value) {
      value = atom(deck("loading"));
      value.onMount = () => {
        mounted.add(file);
        pending.add(file);
        peak = Math.max(peak, pending.size);
        return () => {
          mounted.delete(file);
          pending.delete(file);
        };
      };
      decks.set(file, value);
    }
    return value;
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

test("hydrates twelve repertoires' file decks through four slots, keeps them live, and counts reviews and new cards", async () => {
  const rows = Array.from({ length: 12 }, (_, index) => repertoire(index));
  await render(rows);
  expect(pending.size).toBe(LIBRARY_DECK_CONCURRENCY);
  expect(mocks.family).toHaveBeenCalledWith({ file: "file-0", deck: "file" });
  for (let index = 0; index < 12; index++) {
    expect(decks.has(rows[index].key)).toBe(true);
    await settle(
      rows[index].key,
      deck("ready", [position(Date.now() - 1000, 0), position(Date.now() - 1000, 2)]),
    );
    expect(pending.size).toBeLessThanOrEqual(4);
  }
  expect(peak).toBe(4);
  expect(mounted.size).toBe(12);
  expect(latest.total).toBe(24);
  expect(latest.rows[11]).toMatchObject({ count: 2, reviews: 1 });
  expect(latest.incomplete).toBe(false);
  await act(async () => store.set(decks.get(rows[11].key)!, deck()));
  expect(latest.total).toBe(22);
  await render([]);
  expect(mounted.size).toBe(0);
});

test("a failed file shows its problem in Due beside the files that count", async () => {
  const failed = repertoire(0);
  const working = repertoire(1);
  await render([failed, working]);
  await settle(failed.key, deck("read-failed"));
  await settle(working.key, deck("ready", [position(Date.now() - 1000, 2)]));
  expect(latest.dueRows.map((entry) => [entry.file.key, entry.failed, entry.count])).toEqual([
    [failed.key, true, null],
    [working.key, false, 1],
  ]);
  expect(latest.total).toBe(1);
  expect(latest.incomplete).toBe(true);
});

test("each file's count appears when its own deck is ready, the others still loading", async () => {
  const rows = [repertoire(0), repertoire(1)];
  await render(rows);
  await settle(rows[1].key, deck("ready", [position(Date.now() - 1000, 2)]));
  expect(latest.rows.map((row) => row.count)).toEqual([null, 1]);
  expect(latest.discoveryPending).toBe(true);
});

test("reports the earliest future boundary from a zero-due deck and refreshes when it crosses", async () => {
  const first = repertoire(0);
  const second = repertoire(1);
  await render([first, second]);
  const earliest = Date.now() + 1000;
  await settle(first.key, deck("ready", [position(earliest, 2)]));
  await settle(second.key, deck("ready", [position(earliest + 1000, 2)]));
  expect(latest.total).toBe(0);
  expect(latest.nextDue?.getTime()).toBe(earliest);
  await act(async () => vi.advanceTimersByTime(1002));
  expect(latest.total).toBe(1);
  expect(latest.nextDue?.getTime()).toBe(earliest + 1000);
});

test("unmount releases live subscriptions and prevents queued hydrations and old deliveries", async () => {
  await render(Array.from({ length: 12 }, (_, index) => repertoire(index)));
  const old = decks.get("file-0")!;
  await render([repertoire(99)]);
  expect(mounted).toEqual(new Set(["file-99"]));
  await act(async () => store.set(old, deck("ready", [position(Date.now() - 1, 2)])));
  expect(latest.rows.map((row) => row.file.key)).toEqual(["file-99"]);
  await act(async () => root.render(null));
  expect(mounted.size).toBe(0);
  expect(decks.has("file-4")).toBe(false);
});

test("a workspace change starts the run over and shows nothing of the earlier one", async () => {
  const row = repertoire(0);
  await render([row]);
  await settle(row.key, deck("ready", [position(Date.now() - 1000, 2)]));
  expect(latest.total).toBe(1);
  mocks.family.mockClear();
  // The new workspace lists another file; the earlier file's deck changing is not counted.
  await act(async () =>
    store.set(mocks.workspace, { kind: "fileWorkspace", id: { id: "other-workspace" } }),
  );
  await render([repertoire(1)]);
  expect(mocks.family).toHaveBeenCalledWith({ file: "file-1", deck: "file" });
  await act(async () =>
    store.set(decks.get(row.key)!, deck("ready", [position(Date.now() - 1, 2)])),
  );
  expect(latest.rows.map((entry) => [entry.file.key, entry.count])).toEqual([["file-1", null]]);
  expect(latest.total).toBe(0);
});

test("a workspace change alone starts the run over", async () => {
  const row = repertoire(0);
  await render([row]);
  expect(latest.discoveryPending).toBe(true);
  mocks.family.mockClear();
  await act(async () =>
    store.set(mocks.workspace, { kind: "fileWorkspace", id: { id: "other-workspace" } }),
  );
  // Same rows, another workspace: the earlier run is aborted and a new one subscribes again.
  expect(mocks.family).toHaveBeenCalledWith({ file: row.key, deck: "file" });
});

test("never-trained positions count until the player only reviews, in the live count too", async () => {
  const row = repertoire(0);
  const cards = deck("ready", [
    position(Date.now() - 1, 0),
    position(Date.now() - 1, 2),
    position(Date.now() + 86_400_000, 2),
  ]);
  const count = (introduceNew: boolean) =>
    projectLibraryDueCounts([row], new Map([[row.key, cards]]), false, introduceNew).rows[0];
  expect(count(true)).toMatchObject({ count: 2, reviews: 1 });
  expect(count(false)).toMatchObject({ count: 1, reviews: 1 });
  await render([row]);
  await settle(row.key, cards);
  expect(latest.total).toBe(2);
  await act(async () => store.set(mocks.newPerSession, 0));
  expect(latest.total).toBe(1);
});

test("the due line pluralises each count on its own in the real en-US catalogue", async () => {
  const { t } = await catalogueI18n("en-US");
  expect(dueTotalLabel(t, 1, 1)).toBe("1 position to train across 1 repertoire");
  expect(dueTotalLabel(t, 6, 1)).toBe("6 positions to train across 1 repertoire");
  expect(dueTotalLabel(t, 1, 3)).toBe("1 position to train across 3 repertoires");
});

test.each(shippedCatalogues())(
  "the due line resolves every plural form in $locale",
  async ({ locale }) => {
    const { t } = await catalogueI18n(locale as SupportedLocale);
    for (const count of [0, 1, 2, 5, 22, 1.5]) {
      const label = dueTotalLabel(t, count, count);
      expect(label).not.toMatch(/Home\.DuePractice|\{\{/);
      expect(label.split(String(count)).length - 1).toBe(2);
    }
  },
);

const practiceFile = {
  type: "file",
  name: "Caro",
  handle: { id: { id: "caro" }, kind: "fileWorkspace" },
  numGames: 2,
  metadata: { type: "repertoire", tags: [] },
  lastModified: 0,
} as const satisfies import("@/components/files/file").FileMetadata;

test("due practice opens the chapter its due cards name", async () => {
  const positions = [{ fen: "start", answer: "e4", card: createEmptyCard() }];
  mocks.dueTrainingTargetOf.mockResolvedValueOnce(1);
  expect(await duePracticeChapterOf(practiceFile, deck("ready", positions))).toBe(1);
  expect(mocks.dueTrainingTargetOf).toHaveBeenCalledExactlyOnceWith(practiceFile, positions);
});

test("due practice opens the tree tab when the cards name it or cannot be placed", async () => {
  mocks.dueTrainingTargetOf.mockResolvedValueOnce("tree");
  expect(await duePracticeChapterOf(practiceFile, deck("write-pending"))).toBeUndefined();
  // A document that cannot be read leaves the choice to the tree tab, whose gate says why.
  mocks.dueTrainingTargetOf.mockRejectedValueOnce(new Error("unreadable"));
  expect(await duePracticeChapterOf(practiceFile, deck("ready"))).toBeUndefined();
});

test("a deck that is not counted opens the tree tab without reading the document", async () => {
  mocks.dueTrainingTargetOf.mockClear();
  expect(await duePracticeChapterOf(practiceFile, undefined)).toBeUndefined();
  for (const status of ["loading", "read-failed", "write-blocked"] as const)
    expect(await duePracticeChapterOf(practiceFile, deck(status))).toBeUndefined();
  expect(mocks.dueTrainingTargetOf).not.toHaveBeenCalled();
});

/** A white file of two chapters, the second paused on request, and each chapter's due cards. */
async function twoChapters({ secondPaused }: { secondPaused: boolean }) {
  const { buildDocument } = await import("@/state/repertoireDocument");
  const { createTreeStore } = await import("@/state/store/tree");
  const { buildFromTree } = await import("@/components/files/opening");
  const trees = [
    { moves: ["e4", "e5", "Nf3"], paused: false },
    { moves: ["d4", "d5", "c4"], paused: secondPaused },
  ].map(({ moves, paused }) => {
    const builder = createTreeStore();
    builder.getState().makeMoves({ payload: moves });
    const state = builder.getState();
    return {
      ...state,
      headers: {
        ...state.headers,
        orientation: "white" as const,
        other: (paused ? { Training: "paused" } : {}) as Record<string, string>,
      },
    };
  });
  const document = buildDocument(
    "r1",
    trees.map((tree, index) => ({ index, stamp: `s${index}`, parsed: { tree, losses: [] } })),
    null,
  );
  const due = (card: ReturnType<typeof buildFromTree>[number]) => ({
    ...card,
    card: { ...createEmptyCard(new Date(Date.now() - 1000)), reps: 2 },
  });
  const [first, second] = trees.map((tree) => buildFromTree(tree.root, "white", []).map(due));
  return { document, first, second };
}

test("a paused chapter's own cards are not counted or handed out; the file says it is partly paused", async () => {
  const { document, first, second } = await twoChapters({ secondPaused: true });
  const row = repertoire(0);
  mocks.readDocument.mockResolvedValue(document);
  await render([row]);
  await settle(row.key, deck("ready", [...first, ...second]));
  expect(latest.rows[0]).toMatchObject({ count: first.length, pauseState: "partly" });
  expect(latest.total).toBe(first.length);
  expect(latest.decks.get(row.key)?.positions).toEqual(first);
});

test("cards of a chapter the file no longer holds are not counted, new lines are handed out, and a file in step keeps its count", async () => {
  const { buildDocument } = await import("@/state/repertoireDocument");
  const { document, first, second } = await twoChapters({ secondPaused: false });
  const only = (index: number) =>
    buildDocument(
      "r2",
      [{ index: 0, stamp: "s", parsed: { tree: document.games[index].tree!, losses: [] } }],
      null,
    );
  const [inStep, deleted, added, untrained, replaced] = [0, 1, 2, 3, 4].map(repertoire);
  mocks.readDocument.mockImplementation(async (handle: FileWorkspaceHandle) => {
    if (handle.id.id === deleted.key) return only(0);
    return handle.id.id === replaced.key ? only(1) : document;
  });
  await render([inStep, deleted, added, untrained, replaced]);
  const stored = deck("ready", [...first, ...second]);
  await settle(inStep.key, stored);
  await settle(deleted.key, stored);
  await settle(added.key, deck("ready", first));
  await settle(untrained.key, deck("ready", []));
  // A chapter replaced by another with as many cards.
  expect(first).toHaveLength(second.length);
  await settle(replaced.key, deck("ready", first));
  const all = first.length + second.length;
  expect(latest.rows.map(({ count, reviews }) => [count, reviews])).toEqual([
    [all, all],
    [first.length, first.length],
    [all, first.length],
    [all, 0],
    [second.length, 0],
  ]);
  // Cards the deck does not hold yet are never trained: they count, and a run is offered them.
  const offered = (row: { key: string }) =>
    latest.decks.get(row.key)?.positions.map(({ fen, card }) => [fen, card.reps > 0]);
  const trained = first.map(({ fen }) => [fen, true]);
  const isNew = (cards: typeof first) => cards.map(({ fen }) => [fen, false]);
  expect(offered(added)).toEqual([...trained, ...isNew(second)]);
  expect(offered(untrained)).toEqual(isNew([...first, ...second]));
  expect(offered(replaced)).toEqual(isNew(second));
  // The stored deck keeps the deleted chapter's schedules.
  expect(store.get(decks.get(deleted.key)!)).toBe(stored);
});

test("a file's count waits for its document; one that cannot be read counts every card", async () => {
  const { first, second } = await twoChapters({ secondPaused: true });
  const row = repertoire(0);
  let release!: (document: unknown) => void;
  mocks.readDocument.mockReturnValue(new Promise((resolve) => (release = resolve)));
  await render([row]);
  await settle(row.key, deck("ready", [...first, ...second]));
  expect(latest.rows[0].count).toBeNull();
  expect(latest.incomplete).toBe(true);
  expect(latest.discoveryPending).toBe(true);
  await act(async () => release(null));
  expect(latest.rows[0]).toMatchObject({
    count: first.length + second.length,
    pauseState: "unknown",
  });
  expect(latest.discoveryPending).toBe(false);
});

test("a write of a listed file reads the documents again and counts anew; another file's does not", async () => {
  const { document, first, second } = await twoChapters({ secondPaused: true });
  const row = repertoire(0);
  mocks.readDocument.mockResolvedValue((await twoChapters({ secondPaused: false })).document);
  await render([row]);
  await settle(row.key, deck("ready", [...first, ...second]));
  expect(latest.rows[0]).toMatchObject({
    count: first.length + second.length,
    pauseState: "none",
  });
  mocks.readDocument.mockResolvedValue(document);
  await act(async () => recordFileWrite(repertoire(1).file.handle));
  expect(mocks.readDocument).toHaveBeenCalledTimes(1);
  await act(async () => recordFileWrite(row.file.handle));
  expect(mocks.readDocument).toHaveBeenCalledTimes(2);
  expect(latest.rows[0]).toMatchObject({ count: first.length, pauseState: "partly" });
});

test("a repertoire without practice cards still says whether it is paused", async () => {
  const { document } = await twoChapters({ secondPaused: true });
  const wholly = {
    ...document,
    games: document.games.map((game) => ({ ...game, trainingPaused: true })),
  };
  const row = repertoire(0);
  mocks.readDocument.mockResolvedValue(wholly);
  await render([row]);
  await settle(row.key, deck("ready", []));
  expect(latest.rows[0]).toMatchObject({ count: 0, pauseState: "all" });
  expect(mocks.readDocument).toHaveBeenCalledOnce();
});
