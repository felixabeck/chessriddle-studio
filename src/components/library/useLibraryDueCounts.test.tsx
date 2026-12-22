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
  readDocument: vi.fn(),
}));
vi.mock("@/state/atoms", async () => {
  const { atom } = await import("jotai");
  mocks.workspace = atom<FileWorkspaceHandle | null>(null);
  return {
    deckAtomFamily: mocks.family,
    fileWorkspaceAtom: mocks.workspace,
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

/** A document of no chapters: nothing is paused, every card counts. */
const PLAIN_DOCUMENT = {
  status: "ready",
  revision: "r1",
  games: [],
  complete: true,
  gameCount: 0,
  bytes: 0,
  color: "white",
  tree: null,
} as const;

beforeEach(() => {
  mocks.readDocument.mockReset().mockResolvedValue(PLAIN_DOCUMENT);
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

test("hydrates twelve repertoires' file decks through four slots, keeps them live, and counts due only", async () => {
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
  expect(latest.total).toBe(12);
  expect(latest.rows[11].count).toBe(1);
  expect(latest.incomplete).toBe(false);
  await act(async () => store.set(decks.get(rows[11].key)!, deck()));
  expect(latest.total).toBe(11);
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

test("pure due projection excludes never-trained positions", () => {
  const row = repertoire(0);
  expect(
    projectLibraryDueCounts(
      [row],
      new Map([[row.key, deck("ready", [position(Date.now() - 1, 0)])]]),
      false,
    ).total,
  ).toBe(0);
});

test("the due line pluralises each count on its own in the real en-US catalogue", async () => {
  const { t } = await catalogueI18n("en-US");
  expect(dueTotalLabel(t, 1, 1)).toBe("1 position due across 1 repertoire");
  expect(dueTotalLabel(t, 6, 1)).toBe("6 positions due across 1 repertoire");
  expect(dueTotalLabel(t, 1, 3)).toBe("1 position due across 3 repertoires");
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

/** A white file of two chapters, the second paused, and its cards. */
async function partlyPaused() {
  const { buildDocument } = await import("@/state/repertoireDocument");
  const { createTreeStore } = await import("@/state/store/tree");
  const { buildFromTree } = await import("@/components/files/opening");
  const trees = [
    { moves: ["e4", "e5", "Nf3"], paused: false },
    { moves: ["d4", "d5", "c4"], paused: true },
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
  const [active, paused] = trees.map((tree) => buildFromTree(tree.root, "white", []).map(due));
  return { document, active, paused };
}

test("a paused chapter's own cards are not counted or handed out; the file says it is partly paused", async () => {
  const { document, active, paused } = await partlyPaused();
  const row = repertoire(0);
  mocks.readDocument.mockResolvedValue(document);
  await render([row]);
  await settle(row.key, deck("ready", [...active, ...paused]));
  expect(latest.rows[0]).toMatchObject({ count: active.length, pauseState: "partly" });
  expect(latest.total).toBe(active.length);
  expect(latest.decks.get(row.key)?.positions).toEqual(active);
});

test("a file's count waits for its document; one that cannot be read counts every card", async () => {
  const { active, paused } = await partlyPaused();
  const row = repertoire(0);
  let release!: (document: unknown) => void;
  mocks.readDocument.mockReturnValue(new Promise((resolve) => (release = resolve)));
  await render([row]);
  await settle(row.key, deck("ready", [...active, ...paused]));
  expect(latest.rows[0].count).toBeNull();
  expect(latest.incomplete).toBe(true);
  expect(latest.discoveryPending).toBe(true);
  await act(async () => release(null));
  expect(latest.rows[0]).toMatchObject({
    count: active.length + paused.length,
    pauseState: "unknown",
  });
  expect(latest.discoveryPending).toBe(false);
});

test("a write of a listed file reads the documents again and counts anew; another file's does not", async () => {
  const { document, active, paused } = await partlyPaused();
  const row = repertoire(0);
  await render([row]);
  await settle(row.key, deck("ready", [...active, ...paused]));
  expect(latest.rows[0]).toMatchObject({
    count: active.length + paused.length,
    pauseState: "none",
  });
  mocks.readDocument.mockResolvedValue(document);
  await act(async () => recordFileWrite(repertoire(1).file.handle));
  expect(mocks.readDocument).toHaveBeenCalledTimes(1);
  await act(async () => recordFileWrite(row.file.handle));
  expect(mocks.readDocument).toHaveBeenCalledTimes(2);
  expect(latest.rows[0]).toMatchObject({ count: active.length, pauseState: "partly" });
});

test("a repertoire without practice cards still says whether it is paused", async () => {
  const { document } = await partlyPaused();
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
