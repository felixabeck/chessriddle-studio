import { createStore, Provider } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { NormalizedGame } from "@/bindings";
import { lastOpenedAtom } from "@/state/atoms";
import { databaseGameOpenedKey } from "@/state/lastOpened";
import {
  createDatabaseViewStore,
  type DatabaseViewStoreApi,
  databaseTabReturnStore,
  gamesRevealStore,
  openedFromList,
  recordGameOpenedFrom,
  releaseOriginBoard,
  requestGamesReveal,
} from "@/state/store/database";
import type { SuccessDatabaseInfo } from "@/utils/db";
import type { Tab } from "@/state/workspaceTypes";
import type { DatabaseListQueryResult } from "./useDatabaseListQuery";
import { returnedDatabaseGame, useGamesReveal } from "./useGamesReveal";
import { resetViewStore } from "@/tests/databaseTabs";

const VIEW = "reveal-view";
/** Whether this test's view store refuses its writes, as a full session store does. */
let refuseWrites = false;
const saves = vi.fn(() => !refuseWrites);
/** This test's database tab view, kept in memory. */
const viewStore = createDatabaseViewStore({ id: VIEW, save: saves });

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

function Probe(props: {
  list: DatabaseListQueryResult<NormalizedGame>;
  isActive: boolean;
  store?: DatabaseViewStoreApi;
}) {
  useGamesReveal({
    file,
    store: props.store ?? viewStore,
    list: props.list,
    isActive: props.isActive,
    revealRow,
  });
  return null;
}

async function render(props: {
  list: DatabaseListQueryResult<NormalizedGame>;
  isActive?: boolean;
  store?: DatabaseViewStoreApi;
}) {
  await act(async () =>
    root.render(
      <Provider store={jotai}>
        <Probe list={props.list} isActive={props.isActive ?? true} store={props.store} />
      </Provider>,
    ),
  );
}

const page = () => viewStore.getState().games.query.options?.page;
const selected = () => viewStore.getState().games.selectedGameId;
const intent = () => gamesRevealStore.getState().intents[VIEW] ?? null;

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  viewStore.getState().setDatabase(database);
  gamesRevealStore.setState({ intents: {} });
  jotai = createStore();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetViewStore(viewStore);
  gamesRevealStore.setState({ intents: {} });
});

test("a paged reveal turns to the game's page under the list's own query, scrolls and selects", async () => {
  const state = viewStore.getState();
  state.setGamesQuery({
    ...state.games.query,
    options: { ...state.games.query.options!, sort: "date", direction: "desc" },
  });
  mocks.getGamePosition.mockResolvedValue(53);
  await render({ list: list({ records: games(1, 25) }) });
  await act(async () =>
    requestGamesReveal({
      tabId: VIEW,
      database: "reveal-db",
      target: { kind: "game", id: 900 },
      select: true,
    }),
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
      tabId: VIEW,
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
  viewStore.getState().setGamesRecordsPerPage("all");
  const loadMore = vi.fn();
  await render({
    list: list({ recordsMode: "all", records: games(1, 100), hasMore: true, loadMore }),
  });
  await act(async () =>
    requestGamesReveal({
      tabId: VIEW,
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
  viewStore.getState().setGamesRecordsPerPage("all");
  const loadMore = vi.fn();
  await render({ list: list({ recordsMode: "all", records: games(1, 100), loadMore, ...state }) });
  await act(async () =>
    requestGamesReveal({
      tabId: VIEW,
      database: "reveal-db",
      target: { kind: "index", index },
      select: true,
    }),
  );
  expect(loadMore).not.toHaveBeenCalled();
  expect(revealRow).not.toHaveBeenCalled();
  expect(intent()).toBeNull();
});

test("nothing runs while the Games tab is hidden; the reveal waits for it", async () => {
  mocks.getGamePosition.mockResolvedValue(2);
  await render({ list: list({ records: games(1, 25) }), isActive: false });
  await act(async () =>
    requestGamesReveal({
      tabId: VIEW,
      database: "reveal-db",
      target: { kind: "game", id: 2 },
      select: true,
    }),
  );
  expect(mocks.getGamePosition).not.toHaveBeenCalled();
  expect(intent()).not.toBeNull();
  await render({ list: list({ records: games(1, 25) }), isActive: true });
  expect(revealRow).toHaveBeenCalledExactlyOnceWith(game(2), 1);
});

test("a filter change while hidden ends the pending reveal", async () => {
  await render({ list: list({ records: games(1, 25) }), isActive: false });
  await act(async () =>
    requestGamesReveal({
      tabId: VIEW,
      database: "reveal-db",
      target: { kind: "game", id: 2 },
      select: true,
    }),
  );
  await act(async () => viewStore.getState().showTournamentGames(7));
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
    requestGamesReveal({
      tabId: VIEW,
      database: "reveal-db",
      target: { kind: "game", id: 60 },
      select: true,
    }),
  );
  // A rebuilt database (new generation) keeps the reveal.
  await act(async () =>
    viewStore.getState().setDatabaseRevision({ ...database, title: "Rebuilt" }),
  );
  expect(intent()).not.toBeNull();
  // A user page turn ends it, and the late answer is dropped.
  const state = viewStore.getState();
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
    requestGamesReveal({
      tabId: VIEW,
      database: "reveal-db",
      target: { kind: "game", id: 60 },
      select: true,
    }),
  );
  await act(async () =>
    requestGamesReveal({
      tabId: VIEW,
      database: "reveal-db",
      target: { kind: "game", id: 3 },
      select: true,
    }),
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
    requestGamesReveal({
      tabId: VIEW,
      database: "reveal-db",
      target: { kind: "game", id: 3 },
      select: true,
    }),
  );
  expect(intent()).toBeNull();
  expect(mocks.warn).toHaveBeenCalledWith(expect.stringMatching(/reveal-db, game 3: .*busy/));
});

test("returning after a game was opened from the list reveals the last opened game unselected", async () => {
  jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 40)]: 100 });
  gamesRevealStore.setState({ intents: {} });
  viewStore.getState().setGamesSelectedGameId(5);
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
  viewStore.getState().setGamesSelectedGameId(7);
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
  viewStore.getState().setDatabase(database);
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
      tabId: VIEW,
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
  refuseWrites = true;
  saves.mockClear();
  try {
    await act(async () =>
      requestGamesReveal({
        tabId: VIEW,
        database: "reveal-db",
        target: { kind: "game", id: 60 },
        select: true,
      }),
    );
    expect(intent()).toBeNull();
    const attempts = saves.mock.calls.length;
    expect(attempts).toBeGreaterThan(0);
    await render({ list: list({ records: games(1, 25), identity: "again" }) });
    expect(saves.mock.calls.length).toBe(attempts);
  } finally {
    refuseWrites = false;
  }
  expect(page()).toBe(1);
});

test("an All-mode chunk that ends without rows is not requested again", async () => {
  viewStore.getState().setGamesRecordsPerPage("all");
  const loadMore = vi.fn();
  const shown = list({ recordsMode: "all", records: games(1, 100), hasMore: true, loadMore });
  await render({ list: shown });
  await act(async () =>
    requestGamesReveal({
      tabId: VIEW,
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
  viewStore.getState().setGamesSelectedGameId(5);
  gamesRevealStore.setState({ intents: {} });
  await render({ list: list({ records: games(1, 25) }), isActive: false });
  await render({ list: list({ records: games(1, 25) }), isActive: true });
  expect(intent()).toBeNull();
  expect(mocks.getGamePosition).not.toHaveBeenCalled();
});

test("a reveal that ended while its chunk loaded does not stop the next one at the same length", async () => {
  viewStore.getState().setGamesRecordsPerPage("all");
  const loadMore = vi.fn();
  const shown = list({ recordsMode: "all", records: games(1, 100), hasMore: true, loadMore });
  await render({ list: shown });
  await act(async () =>
    requestGamesReveal({
      tabId: VIEW,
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
      tabId: VIEW,
      database: "reveal-db",
      target: { kind: "index", index: 120 },
      select: true,
    }),
  );
  expect(loadMore).toHaveBeenCalledTimes(2);
  expect(intent()).not.toBeNull();
});

describe("per database tab return", () => {
  const VIEW_B = "reveal-view-b";
  const other = createDatabaseViewStore({ id: VIEW_B, save: () => true });
  const board = (value: string, gameId: number) =>
    ({ value, gameOrigin: { kind: "database", database: file, gameId } }) as unknown as Tab;

  beforeEach(() => {
    other.getState().setDatabase(database);
    databaseTabReturnStore.setState({ returns: {} });
    openedFromList.clear();
  });

  async function remount(store?: DatabaseViewStoreApi) {
    await act(async () => root.unmount());
    root = createRoot(host);
    await render({ list: list({ records: games(1, 25) }), store });
  }

  test("two tabs of one database each return to the game they opened", async () => {
    mocks.getGamePosition.mockResolvedValue(1);
    // Tab A opens game 41 into board X; X closes showing game 43 (stepped from 41).
    await render({ list: list({ records: games(1, 25) }) });
    jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 41)]: 100 });
    recordGameOpenedFrom(VIEW, "board-x");
    // Tab B opens game 50 into board Y; Y closes showing it.
    await remount(other);
    jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 50)]: 200 });
    recordGameOpenedFrom(VIEW_B, "board-y");
    await act(async () => root.unmount());
    root = createRoot(host);
    expect(releaseOriginBoard("board-x", 43)).toBe(VIEW);
    expect(releaseOriginBoard("board-y", 50)).toBe(VIEW_B);

    mocks.getGamePosition.mockClear();
    gamesRevealStore.setState({ intents: {} });
    await render({ list: list({ records: games(1, 25) }) });
    expect(mocks.getGamePosition).toHaveBeenCalledExactlyOnceWith(file, 43, expect.anything(), {
      signal: expect.any(AbortSignal),
    });
    mocks.getGamePosition.mockClear();
    await remount(other);
    expect(mocks.getGamePosition).toHaveBeenCalledExactlyOnceWith(file, 50, expect.anything(), {
      signal: expect.any(AbortSignal),
    });
  });

  test("the latest open origin board decides and follows its steps; closing it first leaves the earlier one", () => {
    recordGameOpenedFrom(VIEW, "board-x");
    recordGameOpenedFrom(VIEW, "board-y");
    const returns = () => databaseTabReturnStore.getState().returns;
    expect(
      returnedDatabaseGame(VIEW, file, [board("board-x", 1), board("board-y", 2)], returns()),
    ).toBe(2);
    releaseOriginBoard("board-y", 2);
    expect(returnedDatabaseGame(VIEW, file, [board("board-x", 3)], returns())).toBe(3);
    releaseOriginBoard("board-x", 3);
    expect(returnedDatabaseGame(VIEW, file, [], returns())).toBe(3);
    // A board now showing another database's game marks nothing.
    recordGameOpenedFrom(VIEW, "board-z");
    const elsewhere = {
      value: "board-z",
      gameOrigin: {
        kind: "database",
        database: { id: { id: "other" }, kind: "database" },
        gameId: 9,
      },
    } as unknown as Tab;
    expect(returnedDatabaseGame(VIEW, file, [elsewhere], returns())).toBeUndefined();
  });

  test("after a retarget no id of the former database is revealed, though its origin board is open", async () => {
    mocks.getGamePosition.mockResolvedValue(1);
    await render({ list: list({ records: games(1, 25) }) });
    jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 41)]: 100 });
    recordGameOpenedFrom(VIEW, "board-x");
    await act(async () => root.unmount());
    root = createRoot(host);
    viewStore.getState().retargetDatabase(file);
    viewStore.getState().hydrateDatabase(database);
    expect(databaseTabReturnStore.getState().returns[VIEW]).toBeUndefined();
    mocks.getGamePosition.mockClear();
    await render({ list: list({ records: games(1, 25) }) });
    expect(mocks.getGamePosition).not.toHaveBeenCalled();
  });
});
