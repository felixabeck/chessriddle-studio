import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NormalizedGame } from "@/bindings";
import { lastOpenedAtom } from "@/state/atoms";
import { databaseGameOpenedKey } from "@/state/lastOpened";
import {
  activeDatabaseViewStore,
  gamesRevealStore,
  requestGamesReveal,
} from "@/state/store/database";
import type { SuccessDatabaseInfo } from "@/utils/db";
import type { DatabaseListQueryResult } from "./useDatabaseListQuery";
import { useGamesReveal } from "./useGamesReveal";

const mocks = vi.hoisted(() => ({ getGamePosition: vi.fn(), warn: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: { getGamePosition: mocks.getGamePosition } }));
vi.mock("@/platform/errors", async (original) => ({
  ...(await original<typeof import("@/platform/errors")>()),
  warnSafely: mocks.warn,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const file = { id: { id: "reveal-db" }, kind: "database" } as const;
const database = { type: "success", file, title: "Reveal" } as unknown as SuccessDatabaseInfo;
const game = (id: number) => ({ id }) as NormalizedGame;
const games = (from: number, count: number) =>
  Array.from({ length: count }, (_, index) => game(from + index));

function list(overrides: Partial<DatabaseListQueryResult<NormalizedGame>> = {}) {
  return {
    records: [],
    recordsMode: "paged",
    identity: "list",
    count: null,
    isLoading: false,
    isLoadingMore: false,
    isValidating: false,
    hasMore: false,
    hasData: true,
    error: undefined,
    boundReachedWithMore: false,
    loadMore: vi.fn(),
    retry: vi.fn(),
    scrollViewportRef: { current: null },
    ...overrides,
  } as DatabaseListQueryResult<NormalizedGame>;
}

let host: HTMLDivElement;
let root: Root;
let jotai: ReturnType<typeof createStore>;
const revealRow = vi.fn();

function Probe(props: { list: DatabaseListQueryResult<NormalizedGame>; isActive: boolean }) {
  useGamesReveal({
    file,
    store: activeDatabaseViewStore,
    list: props.list,
    isActive: props.isActive,
    revealRow,
  });
  return null;
}

async function render(props: {
  list: DatabaseListQueryResult<NormalizedGame>;
  isActive?: boolean;
}) {
  await act(async () =>
    root.render(
      <Provider store={jotai}>
        <Probe list={props.list} isActive={props.isActive ?? true} />
      </Provider>,
    ),
  );
}

const page = () => activeDatabaseViewStore.getState().games.query.options?.page;
const selected = () => activeDatabaseViewStore.getState().games.selectedGameId;
const intent = () => gamesRevealStore.getState().intent;

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  activeDatabaseViewStore.getState().setDatabase(database);
  gamesRevealStore.setState({ intent: null });
  jotai = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  activeDatabaseViewStore.getState().clearDatabase();
  gamesRevealStore.setState({ intent: null });
});

test("a paged reveal turns to the game's page under the list's own query, scrolls and selects", async () => {
  const state = activeDatabaseViewStore.getState();
  state.setGamesQuery({
    ...state.games.query,
    options: { ...state.games.query.options!, sort: "date", direction: "desc" },
  });
  mocks.getGamePosition.mockResolvedValue(53);
  await render({ list: list({ records: games(1, 25) }) });
  await act(async () =>
    requestGamesReveal({ database: "reveal-db", target: { kind: "game", id: 900 }, select: true }),
  );
  expect(mocks.getGamePosition).toHaveBeenCalledExactlyOnceWith(
    file,
    900,
    expect.objectContaining({
      range1: undefined,
      range2: undefined,
      options: expect.objectContaining({ sort: "date", direction: "desc" }),
    }),
    { signal: expect.any(AbortSignal) },
  );
  expect(page()).toBe(3);
  expect(intent()).not.toBeNull();
  // Page 3 loads: the 53rd game is its third row.
  await render({ list: list({ records: games(51, 25), identity: "page-3" }) });
  expect(revealRow).toHaveBeenCalledExactlyOnceWith(game(53), 2);
  expect(selected()).toBe(53);
  expect(intent()).toBeNull();
});

test("a paged reveal past a list that shrank ends without a selection", async () => {
  await render({ list: list({ records: games(1, 2) }) });
  await act(async () =>
    requestGamesReveal({
      database: "reveal-db",
      target: { kind: "index", index: 4 },
      select: true,
    }),
  );
  expect(revealRow).not.toHaveBeenCalled();
  expect(selected()).toBeUndefined();
  expect(intent()).toBeNull();
});

test("an All-mode reveal loads chunks down to the row, then scrolls to it", async () => {
  activeDatabaseViewStore.getState().setGamesRecordsPerPage("all");
  const loadMore = vi.fn();
  await render({
    list: list({ recordsMode: "all", records: games(1, 100), hasMore: true, loadMore }),
  });
  await act(async () =>
    requestGamesReveal({
      database: "reveal-db",
      target: { kind: "index", index: 150 },
      select: false,
    }),
  );
  expect(loadMore).toHaveBeenCalledOnce();
  await render({
    list: list({ recordsMode: "all", records: games(1, 100), isLoadingMore: true, loadMore }),
  });
  expect(loadMore).toHaveBeenCalledOnce();
  await render({
    list: list({ recordsMode: "all", records: games(1, 200), hasMore: true, loadMore }),
  });
  expect(revealRow).toHaveBeenCalledExactlyOnceWith(game(151), 150);
  expect(selected()).toBeUndefined();
  expect(intent()).toBeNull();
});

test.each([
  ["an exhausted list", { hasMore: false }, 150],
  ["a failed chunk", { hasMore: true, error: new Error("chunk") }, 150],
  ["the 10,000-row bound", { hasMore: true }, 10_000],
])("%s ends an All-mode reveal with the rows shown", async (_name, state, index) => {
  activeDatabaseViewStore.getState().setGamesRecordsPerPage("all");
  const loadMore = vi.fn();
  await render({ list: list({ recordsMode: "all", records: games(1, 100), loadMore, ...state }) });
  await act(async () =>
    requestGamesReveal({ database: "reveal-db", target: { kind: "index", index }, select: true }),
  );
  expect(loadMore).not.toHaveBeenCalled();
  expect(revealRow).not.toHaveBeenCalled();
  expect(intent()).toBeNull();
});

test("nothing runs while the Games tab is hidden; the reveal waits for it", async () => {
  mocks.getGamePosition.mockResolvedValue(2);
  await render({ list: list({ records: games(1, 25) }), isActive: false });
  await act(async () =>
    requestGamesReveal({ database: "reveal-db", target: { kind: "game", id: 2 }, select: true }),
  );
  expect(mocks.getGamePosition).not.toHaveBeenCalled();
  expect(intent()).not.toBeNull();
  await render({ list: list({ records: games(1, 25) }), isActive: true });
  expect(revealRow).toHaveBeenCalledExactlyOnceWith(game(2), 1);
});

test("a filter change while hidden ends the pending reveal", async () => {
  await render({ list: list({ records: games(1, 25) }), isActive: false });
  await act(async () =>
    requestGamesReveal({ database: "reveal-db", target: { kind: "game", id: 2 }, select: true }),
  );
  await act(async () => activeDatabaseViewStore.getState().showTournamentGames(7));
  expect(intent()).toBeNull();
  await render({ list: list({ records: games(1, 25) }), isActive: true });
  expect(mocks.getGamePosition).not.toHaveBeenCalled();
});

test("a user sort or page turn while the position is asked ends the reveal; a rebuild does not", async () => {
  let answer!: (position: number) => void;
  mocks.getGamePosition.mockImplementation(
    () => new Promise<number>((resolve) => (answer = resolve)),
  );
  await render({ list: list({ records: games(1, 25) }) });
  await act(async () =>
    requestGamesReveal({ database: "reveal-db", target: { kind: "game", id: 60 }, select: true }),
  );
  // A rebuilt database (new generation) keeps the reveal.
  await act(async () =>
    activeDatabaseViewStore.getState().setDatabaseRevision({ ...database, title: "Rebuilt" }),
  );
  expect(intent()).not.toBeNull();
  // A user page turn ends it, and the late answer is dropped.
  const state = activeDatabaseViewStore.getState();
  await act(async () =>
    state.setGamesQuery({
      ...state.games.query,
      options: { ...state.games.query.options!, page: 2 },
    }),
  );
  expect(intent()).toBeNull();
  const signal = mocks.getGamePosition.mock.calls[0][3].signal as AbortSignal;
  expect(signal.aborted).toBe(true);
  await act(async () => answer(60));
  expect(page()).toBe(2);
  expect(revealRow).not.toHaveBeenCalled();
});

test("a replaced reveal drops the earlier position answer", async () => {
  const answers: ((position: number) => void)[] = [];
  mocks.getGamePosition.mockImplementation(
    () => new Promise<number>((resolve) => answers.push(resolve)),
  );
  await render({ list: list({ records: games(1, 25) }) });
  await act(async () =>
    requestGamesReveal({ database: "reveal-db", target: { kind: "game", id: 60 }, select: true }),
  );
  await act(async () =>
    requestGamesReveal({ database: "reveal-db", target: { kind: "game", id: 3 }, select: true }),
  );
  await act(async () => answers[0](60));
  expect(page()).toBe(1);
  await act(async () => answers[1](3));
  expect(revealRow).toHaveBeenCalledExactlyOnceWith(game(3), 2);
  expect(selected()).toBe(3);
});

test("a failed position lookup ends the reveal and is logged", async () => {
  mocks.getGamePosition.mockRejectedValue(new Error("busy"));
  await render({ list: list({ records: games(1, 25) }) });
  await act(async () =>
    requestGamesReveal({ database: "reveal-db", target: { kind: "game", id: 3 }, select: true }),
  );
  expect(intent()).toBeNull();
  expect(mocks.warn).toHaveBeenCalledWith(expect.stringMatching(/reveal-db, game 3: .*busy/));
});

test("returning after a game was opened from the list reveals the last opened game unselected", async () => {
  jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 40)]: 100 });
  gamesRevealStore.setState({ intent: null });
  activeDatabaseViewStore.getState().setGamesSelectedGameId(5);
  mocks.getGamePosition.mockResolvedValue(2);
  await render({ list: list({ records: games(1, 25) }) });
  // The mount with a selection and no mark keeps the selection in view.
  expect(mocks.getGamePosition).toHaveBeenLastCalledWith(file, 5, expect.anything(), {
    signal: expect.any(AbortSignal),
  });
  // A game is opened from the list (its last-opened time is written before the list unmounts),
  // and the user steps to another game in the tab before coming back.
  jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 41)]: 200 });
  await act(async () => root.unmount());
  jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 42)]: 300 });
  root = createRoot(host);
  mocks.getGamePosition.mockClear().mockResolvedValue(9);
  const selectedBefore = selected();
  await render({ list: list({ records: games(1, 25) }) });
  expect(mocks.getGamePosition).toHaveBeenCalledExactlyOnceWith(file, 42, expect.anything(), {
    signal: expect.any(AbortSignal),
  });
  expect(revealRow).toHaveBeenLastCalledWith(game(9), 8);
  expect(selected()).toBe(selectedBefore);

  // The mark is consumed: leaving and coming back without opening a game reveals the selection.
  await act(async () => root.unmount());
  root = createRoot(host);
  mocks.getGamePosition.mockClear();
  activeDatabaseViewStore.getState().setGamesSelectedGameId(7);
  await render({ list: list({ records: games(1, 25) }) });
  expect(mocks.getGamePosition).toHaveBeenCalledExactlyOnceWith(file, 7, expect.anything(), {
    signal: expect.any(AbortSignal),
  });
});

test("a mount with a reveal already pending issues no return reveal and consumes the mark", async () => {
  await render({ list: list({ records: games(1, 25) }) });
  jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 41)]: 200 });
  await act(async () => root.unmount());
  // An explicit open queues its own reveal before the list mounts again.
  activeDatabaseViewStore.getState().setDatabase(database);
  const pending = intent();
  root = createRoot(host);
  mocks.getGamePosition.mockResolvedValue(null);
  await render({ list: list({ records: games(1, 25) }) });
  expect(mocks.getGamePosition).toHaveBeenCalledOnce();
  expect(pending?.target).toEqual({ kind: "lastOpened" });
  // The stale mark is gone: the next plain return keeps the selection instead.
  await act(async () => root.unmount());
  root = createRoot(host);
  mocks.getGamePosition.mockClear();
  await render({ list: list({ records: games(1, 25) }) });
  expect(mocks.getGamePosition).not.toHaveBeenCalled();
});

test("a reveal waits while the list re-reads, including the gap after a write drops its rows", async () => {
  await render({ list: list({ records: games(1, 25), isValidating: true }) });
  await act(async () =>
    requestGamesReveal({
      database: "reveal-db",
      target: { kind: "index", index: 3 },
      select: true,
    }),
  );
  expect(revealRow).not.toHaveBeenCalled();
  await render({ list: list({ records: [], hasData: false }) });
  expect(revealRow).not.toHaveBeenCalled();
  expect(intent()).not.toBeNull();
  await render({ list: list({ records: games(1, 25), isLoading: true }) });
  expect(revealRow).not.toHaveBeenCalled();
  await render({ list: list({ records: games(1, 25) }) });
  expect(revealRow).toHaveBeenCalledExactlyOnceWith(game(4), 3);
});

test("a page turn the session store refuses ends the reveal instead of retrying", async () => {
  mocks.getGamePosition.mockResolvedValue(60);
  await render({ list: list({ records: games(1, 25) }) });
  const refuse = vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage) {
      if (this === sessionStorage) throw new DOMException("full", "QuotaExceededError");
    });
  try {
    await act(async () =>
      requestGamesReveal({ database: "reveal-db", target: { kind: "game", id: 60 }, select: true }),
    );
    expect(intent()).toBeNull();
    const attempts = refuse.mock.calls.length;
    await render({ list: list({ records: games(1, 25), identity: "again" }) });
    expect(refuse.mock.calls.length).toBe(attempts);
  } finally {
    refuse.mockRestore();
  }
  expect(page()).toBe(1);
});

test("an All-mode chunk that ends without rows is not requested again", async () => {
  activeDatabaseViewStore.getState().setGamesRecordsPerPage("all");
  const loadMore = vi.fn();
  const shown = list({ recordsMode: "all", records: games(1, 100), hasMore: true, loadMore });
  await render({ list: shown });
  await act(async () =>
    requestGamesReveal({
      database: "reveal-db",
      target: { kind: "index", index: 150 },
      select: true,
    }),
  );
  expect(loadMore).toHaveBeenCalledOnce();
  // The chunk was cancelled: no new rows, no error, more still available.
  await render({ list: { ...shown, identity: "after-cancelled-chunk" } });
  expect(loadMore).toHaveBeenCalledOnce();
  expect(intent()).toBeNull();
});

test("a list mounted behind another tab issues no return reveal", async () => {
  activeDatabaseViewStore.getState().setGamesSelectedGameId(5);
  gamesRevealStore.setState({ intent: null });
  await render({ list: list({ records: games(1, 25) }), isActive: false });
  await render({ list: list({ records: games(1, 25) }), isActive: true });
  expect(intent()).toBeNull();
  expect(mocks.getGamePosition).not.toHaveBeenCalled();
});

test("a reveal that ended while its chunk loaded does not stop the next one at the same length", async () => {
  activeDatabaseViewStore.getState().setGamesRecordsPerPage("all");
  const loadMore = vi.fn();
  const shown = list({ recordsMode: "all", records: games(1, 100), hasMore: true, loadMore });
  await render({ list: shown });
  await act(async () =>
    requestGamesReveal({
      database: "reveal-db",
      target: { kind: "index", index: 150 },
      select: true,
    }),
  );
  expect(loadMore).toHaveBeenCalledOnce();
  // A newer reveal replaces it before its chunk lands; at the same row count it asks again
  // instead of taking the earlier request for its own failed one.
  await act(async () =>
    requestGamesReveal({
      database: "reveal-db",
      target: { kind: "index", index: 120 },
      select: true,
    }),
  );
  expect(loadMore).toHaveBeenCalledTimes(2);
  expect(intent()).not.toBeNull();
});
