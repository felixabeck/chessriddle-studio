import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createStore, Provider } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PracticeDeckInventory } from "@/bindings";
import { fileWorkspaceAtom } from "@/state/atoms";
import {
  PRACTICE_FILE_DECK_ABSENT_EPOCH,
  resetPracticeMigrationForTests,
} from "@/state/practiceStorage";
import {
  PRACTICE_FILE_DECK_DUE_ON_2026_04_01,
  PRACTICE_FILE_DECK_SOURCES,
} from "@/state/tests/practiceFileDeckFixture";
import type { LibraryRow } from "./libraryData";
import { useLibraryDueCounts } from "./useLibraryDueCounts";

const native = vi.hoisted(() => ({
  list: vi.fn(),
  load: vi.fn(),
  create: vi.fn(),
}));

vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: new Proxy(actual.tauri, {
      get(target, key, receiver) {
        if (key === "listPracticeDecks") return native.list;
        if (key === "loadPracticeDeck") return native.load;
        if (key === "createPracticeFileDeck") return native.create;
        return Reflect.get(target, key, receiver);
      },
    }),
  };
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const NEVER_OPENED = "never-opened";
const DAMAGED = "damaged";

function row(key: string): Extract<LibraryRow, { kind: "file" }> {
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
      numGames: 3,
    },
  };
}

function load(positions: readonly unknown[], epoch: string) {
  return {
    epoch,
    deck: {
      positionsDocument: JSON.stringify({ positions }),
      revision: 1,
      generation: 0,
      migrated: false,
      unappliedReviews: 0,
      orphansAcknowledged: true,
    },
  };
}

let root: Root;
let host: HTMLDivElement;
let latest: ReturnType<typeof useLibraryDueCounts>;

function Consumer({ rows }: { rows: LibraryRow[] }) {
  latest = useLibraryDueCounts(rows);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-04-01T12:00:00Z"));
  resetPracticeMigrationForTests();
  for (const mock of Object.values(native)) mock.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  // The never-opened file has only its three per-game decks; the other's map is damaged.
  const inventory: PracticeDeckInventory = {
    decks: [0, 1, 2].map((game) => ({ fileId: NEVER_OPENED, game })),
    fileDecks: [],
    anomalies: [
      {
        kind: "DamagedDeck",
        leaf: "map.json",
        fileId: DAMAGED,
        game: null,
        epoch: null,
        fileDeck: false,
      },
    ],
  };
  native.list.mockResolvedValue(inventory);
  let created: string | null = null;
  native.create.mockImplementation(
    async (_file: string, _epoch: string | null, _sources: unknown, document: string) => {
      created = document;
      return { status: "created", epoch: "file-epoch" };
    },
  );
  native.load.mockImplementation(
    async (_file: string, deck: { kind: "game"; ordinal: number } | { kind: "file" }) => {
      if (deck.kind === "game") return load(PRACTICE_FILE_DECK_SOURCES[deck.ordinal], "no-map");
      return created
        ? load(JSON.parse(created).positions, "file-epoch")
        : { epoch: PRACTICE_FILE_DECK_ABSENT_EPOCH, deck: null };
    },
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

test("Home counts a never-opened repertoire's file deck; a damaged file shows its problem beside it", async () => {
  await act(async () =>
    root.render(
      <Provider store={createStore()}>
        <Consumer rows={[row(NEVER_OPENED), row(DAMAGED)]} />
      </Provider>,
    ),
  );
  await vi.waitFor(() => expect(latest.discoveryPending).toBe(false));

  const counted = latest.rows.find((entry) => entry.file.key === NEVER_OPENED)!;
  expect(counted.count).toBe(PRACTICE_FILE_DECK_DUE_ON_2026_04_01);
  expect(native.create).toHaveBeenCalledOnce();
  const failed = latest.rows.find((entry) => entry.file.key === DAMAGED)!;
  expect(failed).toMatchObject({ failed: true, count: null });
  expect(latest.dueRows.map((entry) => entry.file.key)).toEqual([NEVER_OPENED, DAMAGED]);
  expect(latest.total).toBe(PRACTICE_FILE_DECK_DUE_ON_2026_04_01);
});

test("a file deck read that settles after a workspace change is not counted in the new workspace", async () => {
  const store = createStore();
  let releaseEarlier!: () => void;
  const earlier = new Promise<void>((resolve) => {
    releaseEarlier = resolve;
  });
  const answer = native.load.getMockImplementation()!;
  native.load.mockImplementation(async (file: string, deck: { kind: string }) => {
    // The earlier workspace's file deck is still being read when the workspace changes.
    if (file === NEVER_OPENED && deck.kind === "file") await earlier;
    return answer(file, deck);
  });
  const first = { kind: "fileWorkspace" as const, id: { id: "first-workspace" } };
  const second = { kind: "fileWorkspace" as const, id: { id: "second-workspace" } };
  store.set(fileWorkspaceAtom, first);
  await act(async () =>
    root.render(
      <Provider store={store}>
        <Consumer rows={[row(NEVER_OPENED)]} />
      </Provider>,
    ),
  );
  await vi.waitFor(() => expect(native.create).toHaveBeenCalledOnce());
  expect(latest.discoveryPending).toBe(true);

  await act(async () => {
    store.set(fileWorkspaceAtom, second);
    root.render(
      <Provider store={store}>
        <Consumer rows={[row(DAMAGED)]} />
      </Provider>,
    );
  });
  await act(async () => releaseEarlier());
  await vi.waitFor(() => expect(latest.discoveryPending).toBe(false));

  expect(latest.rows.map((entry) => entry.file.key)).toEqual([DAMAGED]);
  expect(latest.total).toBe(0);
  expect(latest.dueRows.map((entry) => entry.file.key)).toEqual([DAMAGED]);
});
