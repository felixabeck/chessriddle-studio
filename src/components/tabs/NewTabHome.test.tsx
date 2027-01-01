import { ctrlClick, wheelClick } from "@/tests/pointer";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { MantineProvider } from "@mantine/core";
import i18n from "i18next";
import { Provider, createStore } from "jotai";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { formatNumber } from "@/utils/format";
import { catalogueI18n, shippedCatalogues } from "@/tests/catalogues";
import type { SupportedLocale } from "@/i18n";
import type { CollectionDescriptor, DatabaseInfoResult, NormalizedGame } from "@/bindings";
import type { Entry, FileMetadata } from "@/components/files/file";
import type { DatabaseList } from "@/utils/db";
import type { OwnGame } from "@/components/library/ownGamesFeed";
import type { LibraryRow } from "@/components/library/libraryData";
import { lastOpenedAtom, recentBooksAtom, recentFilesAtom, tabsAtom } from "@/state/atoms";
import { databaseGameOpenedKey } from "@/state/lastOpened";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { chessRiddleTrainingSessions as trainingSessions } from "@/state/chessRiddleTraining";
import { StaleFileGameError } from "@/state/fileStructureChange";
import { coachEnabledAtom } from "@/state/coachAvailability";
import NewTabHome from "./NewTabHome";
import { accessibleText } from "@/tests/accessibleText";

const mocks = vi.hoisted(() => ({
  bookOpen: vi.fn(),
  language: "en-US",
  available: vi.fn(),
  listing: { data: undefined as Entry[] | undefined, isLoading: true, error: undefined as unknown },
  databases: {
    data: undefined as DatabaseList | undefined,
    isLoading: false,
    error: undefined as unknown,
  },
  due: {} as Record<string, { count: number | null; reviews?: number; failed: boolean }>,
  discoveryPending: false,
  decks: new Map(),
  feed: { games: [] as OwnGame[], loading: false, hasMore: false, incompleteCount: 0 },
  feedArgs: vi.fn(),
  showMore: vi.fn(),
  count: vi.fn(),
  readGames: vi.fn(),
  getGame: vi.fn(),
  info: vi.fn(),
  query: vi.fn(),
  openFile: vi.fn(),
  openGame: vi.fn(),
  openDatabase: vi.fn(),
  navigate: vi.fn(),
  notify: vi.fn(),
  importModal: vi.fn(),
}));
vi.mock("@/components/library/useWorkspaceListing", () => ({
  useWorkspaceListing: () => mocks.listing,
}));
vi.mock("@/hooks/useDatabaseList", () => ({
  DATABASE_LIST_KEY: "databases",
  useDatabaseList: () => mocks.databases,
}));
vi.mock("swr", () => ({ useSWRConfig: () => ({ mutate: vi.fn(), cache: new Map() }) }));
vi.mock("@/components/library/useLibraryDueCounts", async (original) => ({
  ...(await original<typeof import("@/components/library/useLibraryDueCounts")>()),
  useLibraryDueCounts: (rows: LibraryRow[]) => {
    const values = rows
      .filter(
        (row) =>
          row.kind === "file" &&
          ("metadata" in row.file ? row.file.metadata.type : row.file.type) === "repertoire",
      )
      .map((file) => ({
        file,
        reviews: 0,
        ...(mocks.due[file.name] ?? { count: 0, failed: false }),
      }));
    return {
      rows: values,
      dueRows: values.filter((row) => row.failed || (row.count ?? 0) > 0),
      total: values.reduce((sum, row) => sum + (row.count ?? 0), 0),
      incomplete: values.some((row) => row.count === null),
      discoveryPending: mocks.discoveryPending,
      decks: mocks.decks,
    };
  },
}));
vi.mock("@/components/panels/practice/TrainOpeningsPopover", () => ({
  default: ({ trigger }: { trigger: unknown }) => trigger,
}));
vi.mock("@/components/library/useOwnGamesFeed", () => ({
  useOwnGamesFeed: (collections: unknown, query: string, active: boolean) => {
    mocks.feedArgs(collections, query, active);
    return { ...mocks.feed, active: active && collections !== undefined, showMore: mocks.showMore };
  },
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    countPgnGames: mocks.count,
    readGames: mocks.readGames,
    getDbGame: mocks.getGame,
    getDbInfo: mocks.info,
    chessriddleTrainingAvailable: mocks.available,
    bookOpen: mocks.bookOpen,
  },
}));
vi.mock("@/utils/db", async (original) => ({
  ...(await original<typeof import("@/utils/db")>()),
  query_games: mocks.query,
}));
vi.mock("@/utils/openFile", () => ({ openFile: mocks.openFile }));
const treeTarget = vi.hoisted(() => ({ dueTrainingTargetOf: vi.fn() }));
vi.mock("@/utils/openTreeTab", () => treeTarget);
vi.mock("@/utils/chess", async (original) => ({
  ...(await original<typeof import("@/utils/chess")>()),
  parsePGN: async (pgn: string) => {
    const { defaultTree } = await import("@/utils/treeReducer");
    const tree = defaultTree();
    tree.headers.event = pgn;
    return tree;
  },
}));
vi.mock("@tanstack/react-virtual", () => ({
  useVirtualizer: ({ count }: { count: number }) => ({
    getTotalSize: () => count * 30,
    measure: () => undefined,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({ index, size: 30, start: index * 30 })),
  }),
}));
vi.mock("@/utils/databaseGame", async (original) => ({
  ...(await original<typeof import("@/utils/databaseGame")>()),
  openDatabaseGame: mocks.openGame,
}));
vi.mock("@/components/databases/openDatabaseTab", () => ({
  // Every open of a database is a new database tab.
  openDatabaseTab: ({ database, navigate }: { database: unknown; navigate: unknown }) =>
    mocks.openDatabase(database, navigate),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("@/state/coachAvailability", async (importOriginal) => {
  const { atom } = await import("jotai");
  return {
    ...(await importOriginal<typeof import("@/state/coachAvailability")>()),
    coachEnabledAtom: atom(false),
  };
});
vi.mock("@/components/files/notifyError", () => ({ notifyUnlessCancelled: mocks.notify }));
vi.mock("react-i18next", () => {
  const t = (key: string, values?: unknown) => (values ? key + JSON.stringify(values) : key);
  return { useTranslation: () => ({ t, i18n: { language: mocks.language } }) };
});
vi.mock("./CreateRepertoireModal", () => ({ default: () => null }));
vi.mock("./ImportModal", () => ({
  default: (props: unknown) => {
    mocks.importModal(props);
    return null;
  },
}));

installMatchMediaStub();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let store: ReturnType<typeof createStore>;
const handle = (id: string) => ({ kind: "fileWorkspace" as const, id: { id } });
const database = { kind: "database" as const, id: { id: "database" } };
const collection: CollectionDescriptor = {
  id: "collection",
  name: "Own games",
  file: handle("own"),
  database,
  status: "ready",
  generation: "generation",
  omitted: 0,
  account: null,
  retiredDatabase: null,
  fetchSinceMs: null,
};
const game = { id: 7, white: "White", black: "Black", moves: "*", linked: null } as NormalizedGame;
function file(name: string, type: "game" | "repertoire" = "game"): FileMetadata {
  return {
    type: "file",
    name,
    handle: handle(name),
    numGames: 1,
    metadata: { type, tags: [] },
    lastModified: 10,
  };
}
async function render() {
  await act(async () =>
    root.render(
      <MantineProvider>
        <Provider store={store}>
          <NewTabHome id="home" />
        </Provider>
      </MantineProvider>,
    ),
  );
}

async function click(label: string) {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) => accessibleText(item) === label,
  )!;
  expect(button).toBeTruthy();
  await act(async () => button.click());
}
async function filter(value: string) {
  await act(async () => host.querySelector<HTMLInputElement>(`input[value="${value}"]`)!.click());
}
async function search(value: string) {
  const input = host.querySelector<HTMLInputElement>('input[placeholder="Home.Library.Search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const rows = () => [...host.querySelectorAll<HTMLButtonElement>("[data-library-row]")];
async function open(name: string) {
  await act(async () =>
    rows()
      .find((row) => row.textContent?.includes(name))!
      .click(),
  );
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  mocks.language = "en-US";
  trainingSessions.remove("home");
  mocks.available.mockReset().mockResolvedValue(false);
  vi.spyOn(i18n, "t").mockImplementation((...args: Parameters<typeof i18n.t>) => String(args[0]));
  localStorage.clear();
  sessionStorage.clear();
  store = createStore();
  store.set(tabsAtom, [{ value: "home", name: "Home", type: "new", gameOrigin: { kind: "none" } }]);
  mocks.listing = { data: undefined, isLoading: true, error: undefined };
  mocks.databases = { data: undefined, isLoading: false, error: undefined };
  mocks.due = {};
  mocks.discoveryPending = false;
  mocks.decks = new Map();
  mocks.feed = { games: [], loading: false, hasMore: false, incompleteCount: 0 };
  mocks.count.mockReset().mockResolvedValue(1);
  mocks.readGames.mockReset().mockResolvedValue(chapterGames());
  mocks.getGame.mockReset().mockResolvedValue({ kind: "found", game });
  mocks.openFile.mockReset().mockResolvedValue("opened");
  mocks.openGame.mockResolvedValue("opened");
  mocks.info.mockResolvedValue({ status: "ready", game_count: 1, title: "Own games" });
  mocks.query.mockResolvedValue({ data: [game] });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  trainingSessions.remove("home");
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test("recents remain visible and open with owner while the workspace listing stays pending", async () => {
  store.set(recentFilesAtom, [
    { name: "Recent", type: "game", handle: handle("recent"), lastOpened: 1 },
  ]);
  await render();
  expect(rows()).toHaveLength(1);
  expect(host.textContent).toContain("Common.Loading");
  await open("Recent");
  expect(mocks.openFile).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Recent" }),
    expect.any(Function),
    { ownerId: "home", store, signal: expect.any(AbortSignal) },
  );
});

test("a never-opened Library file renders its native modification seconds as a recent date", async () => {
  mocks.listing = {
    data: [{ ...file("Unopened"), lastModified: Math.floor(Date.now() / 1000) - 86_400 }],
    isLoading: false,
    error: undefined,
  };
  await render();
  expect(rows()[0].textContent).toContain("yesterday");
  expect(rows()[0].textContent).not.toMatch(/\d+ years ago/);
});

test("recent file dates follow the German interface language", async () => {
  mocks.language = "de-DE";
  store.set(recentFilesAtom, [
    {
      name: "Recent",
      type: "game",
      handle: handle("recent"),
      lastOpened: Date.now() - 86_400_000,
    },
  ]);
  await render();
  expect(rows()[0].textContent).toMatch(/gestern|vor 1 Tag/);
  expect(rows()[0].textContent).not.toContain("a day ago");
});

test("Library listing rows supply the file name for recents and let openFile derive the chapter tab name", async () => {
  mocks.listing = { data: [file("Raw file name.pgn")], isLoading: false, error: undefined };
  await render();
  await open("Raw file name");
  expect(mocks.openFile).toHaveBeenCalledWith(
    expect.objectContaining({ name: "Raw file name.pgn" }),
    expect.any(Function),
    { ownerId: "home", store, signal: expect.any(AbortSignal) },
  );
  expect(mocks.openFile.mock.calls[0][2]).not.toHaveProperty("tabName");
});

test.each(["all", "repertoires", "due"])(
  "repertoire opens with owner from %s and Practice only from Due",
  async (value) => {
    mocks.listing = {
      data: [file("Repertoire", "repertoire")],
      isLoading: false,
      error: undefined,
    };
    mocks.due.Repertoire = { count: 2, failed: false };
    await render();
    await filter(value);
    await open("Repertoire");
    expect(mocks.openFile).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { type: "repertoire", tags: [] } }),
      expect.any(Function),
      {
        ownerId: "home",
        store,
        signal: expect.any(AbortSignal),
        ...(value === "due" ? { panel: "practice" } : {}),
      },
    );
  },
);

test("Due omits the total line when no repertoire has overdue positions", async () => {
  mocks.listing = { data: [file("Done", "repertoire")], isLoading: false, error: undefined };
  await render();
  await filter("due");
  expect(rows()).toHaveLength(0);
  expect(host.textContent).toContain("Home.DuePractice.NothingDue");
  expect(host.textContent).not.toContain("Home.DuePractice.Total");
  expect(host.querySelector('[role="status"]')).toBeNull();
});

test("Due with no rows while a repertoire count is still pending shows Loading", async () => {
  mocks.listing = { data: [file("Pending", "repertoire")], isLoading: false, error: undefined };
  mocks.due.Pending = { count: null, failed: false };
  await render();
  await filter("due");
  expect(rows()).toHaveLength(0);
  expect(host.textContent).toContain("Common.Loading");
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Common.Loading");
  expect(host.textContent).not.toContain("Home.DuePractice.NothingDue");
});

/** What the mocked `t` renders for the due line, with each count pluralised on its own. */
function mockedDueTotal(positions: number, repertoires: number) {
  return (
    "Home.DuePractice.Total" +
    JSON.stringify({
      positions: `Home.DuePractice.Positions${JSON.stringify({ count: positions })}`,
      repertoires: `Home.DuePractice.Repertoires${JSON.stringify({ count: repertoires })}`,
    })
  );
}

test("Due sorts waiting reviews before untrained positions, includes failed decks, and keeps their whole row operable", async () => {
  mocks.listing = {
    data: ["Done", "Failed", "Import", "Two", "Five"].map((name) => file(name, "repertoire")),
    isLoading: false,
    error: undefined,
  };
  mocks.due = {
    Done: { count: 0, failed: false },
    Failed: { count: null, failed: true },
    Import: { count: 1044, reviews: 0, failed: false },
    Two: { count: 2, reviews: 2, failed: false },
    Five: { count: 5, reviews: 2, failed: false },
  };
  await render();
  await filter("due");
  expect(rows().map((row) => row.querySelector("p")?.textContent)).toEqual([
    "Five",
    "Two",
    "Import",
    "Failed",
  ]);
  expect(host.textContent).toContain(mockedDueTotal(1051, 3));
  expect(rows()[2].textContent).toContain(`${formatNumber(1044, mocks.language)} Home.Library.Due`);
  expect(host.textContent).toContain("Home.DuePractice.Incomplete");
  expect(rows().every((row) => row.tagName === "BUTTON" && !row.disabled)).toBe(true);
  await open("Failed");
  expect(mocks.openFile.mock.calls[0][2].panel).toBe("practice");
});

test.each(["listing", "unreadable", "metadata", "database-listing", "unread-database"])(
  "Due treats %s discovery failure as incomplete with both empty and partial results",
  async (failure) => {
    const entries: Entry[] =
      failure === "unreadable"
        ? [{ type: "unreadable", name: "Unreadable", category: "permission", key: "unreadable" }]
        : failure === "metadata"
          ? [{ ...file("Unreadable", "repertoire"), readError: "permission" }]
          : [];
    mocks.listing = {
      data: entries,
      isLoading: false,
      error: failure === "listing" ? new Error("Workspace listing failed") : undefined,
    };
    mocks.databases.error =
      failure === "database-listing" ? new Error("Database listing failed") : undefined;
    mocks.databases.data = {
      databases: [],
      unread:
        failure === "unread-database"
          ? [
              {
                filename: "Unreadable.db3",
                error: "Permission denied",
                kind: "database" as const,
                parent: null,
              },
            ]
          : [],
      folders: [],
      workspaceFilenames: failure === "unread-database" ? ["Unreadable.db3"] : [],
      root: { kind: "databaseRoot", id: { id: "root" } },
    };
    await render();
    await filter("due");
    expect(rows()).toHaveLength(0);
    expect(host.textContent).toContain("Home.Library.LoadFailed");
    expect(host.textContent).not.toContain("Home.DuePractice.NothingDue");

    mocks.listing.data = [...entries, file("Known", "repertoire")];
    mocks.due.Known = { count: 3, failed: false };
    await render();
    expect(rows()).toHaveLength(1);
    const total = [...host.querySelectorAll("p")].find((item) =>
      item.textContent?.includes("Home.DuePractice.Total"),
    );
    expect(total?.textContent).toContain(mockedDueTotal(3, 1));
    expect(total?.textContent).toContain("Home.DuePractice.Incomplete");
  },
);

test("player feed search debounces rapid typing until 250 ms after the final change", async () => {
  vi.useFakeTimers();
  mocks.listing = {
    data: [file("Sicilian", "repertoire"), file("French", "repertoire")],
    isLoading: false,
    error: undefined,
  };
  await render();
  for (const query of ["S", "Si", "Sic"]) {
    await act(async () => vi.advanceTimersByTimeAsync(50));
    await search(query);
    expect(
      host.querySelector<HTMLInputElement>('input[placeholder="Home.Library.Search"]')!.value,
    ).toBe(query);
    expect(rows()).toHaveLength(1);
    expect(new Set(mocks.feedArgs.mock.calls.map(([, search]) => search))).toEqual(new Set([""]));
  }
  await act(async () => vi.advanceTimersByTimeAsync(249));
  expect(new Set(mocks.feedArgs.mock.calls.map(([, search]) => search))).toEqual(new Set([""]));
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(mocks.feedArgs).toHaveBeenLastCalledWith(undefined, "Sic", true);
  const queries = mocks.feedArgs.mock.calls.map(([, search]) => search);
  expect(queries).not.toContain("S");
  expect(queries).not.toContain("Si");
});

test("search finds a Library file absent from recents and activates player search only where required", async () => {
  mocks.listing = {
    data: [file("Sicilian", "repertoire"), file("French", "repertoire")],
    isLoading: false,
    error: undefined,
  };
  await render();
  await search("Sicilian");
  expect(rows()).toHaveLength(1);
  await vi.waitFor(() =>
    expect(mocks.feedArgs).toHaveBeenLastCalledWith(undefined, "Sicilian", true),
  );
  await open("Sicilian");
  await filter("repertoires");
  expect(mocks.feedArgs).toHaveBeenLastCalledWith(undefined, "Sicilian", false);
});

test.each(["resolves", "rejects", "resolves missing"])(
  "a second recent game retires the first recent fetch that %s",
  async (settlement) => {
    store.set(
      recentFilesAtom,
      [7, 8].map((gameId) => ({
        kind: "database" as const,
        database,
        gameId,
        name: `Recent ${gameId}`,
        lastOpened: gameId,
      })),
    );
    mocks.getGame.mockImplementation(async (_database, gameId) => ({
      kind: "found",
      game: { ...game, id: gameId },
    }));
    await render();
    const recents = store.get(recentFilesAtom);
    let finish!: (result: { kind: "found"; game: NormalizedGame } | { kind: "missing" }) => void;
    let fail!: (cause: unknown) => void;
    mocks.getGame.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    await open("Recent 7");
    const signal = mocks.getGame.mock.lastCall![3]?.signal;
    await open("Recent 8");
    await act(async () => {
      if (settlement === "rejects") fail(new Error("Retired read failed"));
      else if (settlement === "resolves missing") finish({ kind: "missing" });
      else finish({ kind: "found", game });
    });
    expect(mocks.openGame).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ game: expect.objectContaining({ id: 8 }) }),
    );
    expect(mocks.navigate).toHaveBeenCalledOnce();
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(true);
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(store.get(recentFilesAtom)).toEqual(recents);
  },
);

test("choosing a collection retires an in-flight recent open", async () => {
  store.set(recentFilesAtom, [
    { kind: "database", database, gameId: 7, name: "Recent 7", lastOpened: 1 },
  ]);
  mocks.databases.data = {
    collections: [collection],
    databases: [],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { kind: "databaseRoot", id: { id: "root" } },
  };
  const collectionGame = { ...game, id: 8 };
  mocks.query.mockResolvedValue({ data: [collectionGame] });
  await render();
  let finish!: (result: { kind: "found"; game: NormalizedGame }) => void;
  mocks.getGame.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await open("Recent 7");
  const signal = mocks.getGame.mock.lastCall![3]?.signal;
  await open("Own games");
  await act(async () => finish({ kind: "found", game }));
  expect(mocks.openGame).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ game: collectionGame }),
  );
  expect(mocks.navigate).toHaveBeenCalledOnce();
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(signal.aborted).toBe(true);
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("changing the filter retires an in-flight collection open", async () => {
  mocks.databases.data = {
    collections: [collection],
    databases: [],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { kind: "databaseRoot", id: { id: "root" } },
  };
  let finish!: (metadata: { status: "ready"; game_count: number; title: string }) => void;
  mocks.info.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await open("Own games");
  await filter("repertoires");
  await act(async () => finish({ status: "ready", game_count: 1, title: "Own games" }));
  expect(mocks.openGame).not.toHaveBeenCalled();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test.each(["collection", "own game", "recent game"])(
  "changing the filter retires a pending %s tab creation",
  async (kind) => {
    mocks.databases.data = {
      collections: [collection],
      databases: [],
      unread: [],
      folders: [],
      workspaceFilenames: [],
      root: { kind: "databaseRoot", id: { id: "root" } },
    };
    mocks.feed.games = [{ collection, game }];
    if (kind === "recent game") {
      store.set(recentFilesAtom, [
        { kind: "database", database, gameId: game.id, name: "Recent", lastOpened: 1 },
      ]);
    }
    let finish!: (id: null) => void;
    mocks.openGame.mockImplementationOnce(
      () =>
        new Promise<null>((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    if (kind === "own game") await filter("games");
    await open(
      kind === "collection" ? "Own games" : kind === "own game" ? "White - Black" : "Recent",
    );
    expect(mocks.openGame).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ game, ownerId: "home", store, signal: expect.any(AbortSignal) }),
    );
    const signal = mocks.openGame.mock.lastCall![0].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    await filter("repertoires");
    expect(signal.aborted).toBe(true);
    await act(async () => finish(null));
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  },
);

test("choosing a file retires an in-flight collection open", async () => {
  mocks.databases.data = {
    collections: [collection],
    databases: [],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { kind: "databaseRoot", id: { id: "root" } },
  };
  mocks.listing = {
    data: [file("Repertoire", "repertoire")],
    isLoading: false,
    error: undefined,
  };
  let finish!: (metadata: { status: "ready"; game_count: number; title: string }) => void;
  mocks.info.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render();
  await open("Own games");
  await open("Repertoire");
  await act(async () => finish({ status: "ready", game_count: 1, title: "Own games" }));
  expect(mocks.openFile).toHaveBeenCalledOnce();
  expect(mocks.openGame).not.toHaveBeenCalled();
  expect(mocks.navigate).toHaveBeenCalledOnce();
});

test.each([1, 4])("a collection of %s games opens a game or its table", async (count) => {
  mocks.databases.data = {
    collections: [collection],
    databases: [],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { kind: "databaseRoot", id: { id: "root" } },
  };
  mocks.info.mockResolvedValue({ status: "ready", game_count: count, title: "Own games" });
  await render();
  await open("Own games");
  const opener = count === 1 ? mocks.openGame : mocks.openDatabase;
  const expected =
    count === 1 ? { ownerId: "home", store, game, database } : { file: database, collection };
  expect(opener.mock.calls[0][0]).toEqual(expect.objectContaining(expected));
  expect(mocks.openGame).toHaveBeenCalledTimes(count === 1 ? 1 : 0);
  expect(mocks.openDatabase).toHaveBeenCalledTimes(count === 1 ? 0 : 1);
});

test.each(["Meine Partien.pgn", "Meine Partien.PGN", "Meine Partien"])(
  "collection %s omits the PGN extension from rows and opened-game recent titles",
  async (name) => {
    const ownCollection = { ...collection, name };
    mocks.databases.data = {
      collections: [ownCollection],
      databases: [],
      unread: [],
      folders: [],
      workspaceFilenames: [],
      root: { kind: "databaseRoot", id: { id: "root" } },
    };
    mocks.feed.games = [{ collection: ownCollection, game }];
    await render();
    expect(rows()[0].querySelector("p")?.textContent).toBe("Meine Partien");
    await open("Meine Partien");
    expect(mocks.openGame).toHaveBeenCalledWith(
      expect.objectContaining({ game, database, databaseTitle: "Meine Partien" }),
    );

    mocks.openGame.mockClear();
    await filter("games");
    expect([...rows()[0].querySelectorAll("p")].map((text) => text.textContent)).toEqual([
      "White - Black",
      "Meine Partien",
    ]);
    await open("White - Black");
    expect(mocks.openGame).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ game, database, databaseTitle: "Meine Partien" }),
    );
    expect(ownCollection.name).toBe(name);
  },
);

test("Games puts reference databases first, then own games, and opens each by kind", async () => {
  mocks.listing.isLoading = false;
  mocks.databases.data = {
    collections: [collection],
    databases: [
      {
        type: "success",
        file: database,
        title: "Reference",
        game_count: 10,
        player_count: 2,
        event_count: 1,
        storage_size: "0",
        filename: "reference.db3",
        description: "",
        indexed: true,
      },
    ],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { kind: "databaseRoot", id: { id: "root" } },
  };
  mocks.feed.games = [{ collection, game }];
  mocks.feed.hasMore = true;
  await render();
  await filter("games");
  expect(rows().map((row) => row.dataset.kind)).toEqual(["database", "game"]);
  await open("Reference");
  expect(mocks.openDatabase).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Reference" }),
    mocks.navigate,
  );
  await open("White - Black");
  expect(mocks.openGame).toHaveBeenCalledWith(
    expect.objectContaining({ game, ownerId: "home", store }),
  );
  await click("Home.Library.ShowMore");
  expect(mocks.showMore).toHaveBeenCalledOnce();
});

test.each([
  "Databases.LoadError.Permission",
  "Databases.LoadError.Admission",
  "Databases.UpgradeFailed.DiskFull",
])("opening a failed database retains its %s guidance", async (key) => {
  const message = i18n.t(key);
  mocks.databases.data = {
    databases: [
      { type: "error", file: database, filename: "Failed.db3", error: message, indexed: false },
    ],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { kind: "databaseRoot", id: { id: "root" } },
  };
  await render();
  await open("Failed");
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    "Home.Library.OpenFailed",
    expect.objectContaining({ message }),
  );
  expect(mocks.openDatabase).not.toHaveBeenCalled();
});

test.each<{ metadata: DatabaseInfoResult; message: string }>([
  { metadata: { status: "busy", filename: "own.db3" }, message: "Databases.Busy.Description" },
  {
    metadata: { status: "upgrading", filename: "own.db3", title: null },
    message: "Databases.Upgrading.Description",
  },
  {
    metadata: {
      status: "upgrade-failed",
      filename: "own.db3",
      reason: "disk-full",
      message: "Upgrade failed",
    },
    message: "Databases.UpgradeFailed.DiskFull",
  },
  {
    metadata: {
      status: "upgrade-failed",
      filename: "own.db3",
      reason: "other",
      message: "Upgrade could not finish",
    },
    message: "Upgrade could not finish",
  },
])(
  "opening a collection retains the $metadata.status metadata reason: $message",
  async ({ metadata, message }) => {
    mocks.databases.data = {
      collections: [collection],
      databases: [],
      unread: [],
      folders: [],
      workspaceFilenames: [],
      root: { kind: "databaseRoot", id: { id: "root" } },
    };
    mocks.info.mockResolvedValue(metadata);
    await render();
    await open("Own games");
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
      "Home.Library.OpenFailed",
      expect.objectContaining({ message }),
    );
    expect(mocks.openGame).not.toHaveBeenCalled();
    expect(mocks.openDatabase).not.toHaveBeenCalled();
  },
);

test.each(["2026.11.08", "2026.??.??"])(
  "an own-game row shows its recorded PGN date %s instead of its last-opened time",
  async (date) => {
    mocks.feed.games = [{ collection, game: { ...game, date } }];
    store.set(lastOpenedAtom, {
      [databaseGameOpenedKey(database, game.id)]: Date.now() - 86_400_000,
    });
    await render();
    await filter("games");
    expect([...rows()[0].querySelectorAll("p")].map((text) => text.textContent)).toEqual([
      "White - Black",
      "Own games",
      date,
    ]);
    expect(rows()[0].textContent).not.toContain("ago");
  },
);

test.each(["????.??.??", "", null, undefined])(
  "an own-game row with unknown date %s has no date, relative time or time tooltip target",
  async (date) => {
    mocks.feed.games = [{ collection, game: { ...game, ...(date === undefined ? {} : { date }) } }];
    store.set(lastOpenedAtom, {
      [databaseGameOpenedKey(database, game.id)]: Date.now() - 86_400_000,
    });
    await render();
    await filter("games");
    const row = rows()[0];
    expect(row.textContent).toBe("White - BlackOwn games");
    expect(row.children).toHaveLength(2);
    expect(document.querySelector(".mantine-Tooltip-tooltip")).toBeNull();
  },
);

test("a recent game's secondary collection title omits a stored PGN extension", async () => {
  store.set(recentFilesAtom, [
    {
      kind: "database",
      database,
      databaseTitle: "Meine Partien.pgn",
      gameId: game.id,
      name: "White - Black",
      lastOpened: 1,
    },
  ]);
  mocks.getGame.mockResolvedValue({ kind: "found", game });
  await render();
  expect(rows()).toHaveLength(1);
  expect(rows()[0].querySelectorAll("p")[1].textContent).toBe("Meine Partien");
});

test("a recent game keeps its relative last-opened time despite a known recorded game date", async () => {
  store.set(recentFilesAtom, [
    {
      kind: "database",
      database,
      gameId: game.id,
      name: "White - Black",
      lastOpened: Date.now() - 86_400_000,
    },
  ]);
  mocks.getGame.mockResolvedValue({ kind: "found", game: { ...game, date: "2026.10.01" } });
  await render();
  expect(rows()[0].textContent).toContain("yesterday");
  expect(rows()[0].textContent).not.toContain("2026.10.01");
});

test("All sorts recent games by their recorded opening and deduplicates appended search matches", async () => {
  store.set(recentFilesAtom, [
    { kind: "database", database, gameId: 7, name: "White - Black", lastOpened: 1 },
  ]);
  store.set(lastOpenedAtom, { [databaseGameOpenedKey(database, 7)]: 100 });
  mocks.getGame.mockResolvedValue({ kind: "found", game });
  mocks.databases.data = {
    collections: [collection],
    databases: [],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { kind: "databaseRoot", id: { id: "root" } },
  };
  mocks.feed.games = [{ collection, game }];
  await render();
  expect(rows()[0].textContent).toContain("White - Black");
  await search("White");
  expect(rows()).toHaveLength(1);
});

test("unusable collections explain their disabled state while failed decks stay enabled", async () => {
  mocks.databases.data = {
    collections: [{ ...collection, status: "unavailable", database: null }],
    databases: [],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { kind: "databaseRoot", id: { id: "root" } },
  };
  await render();
  expect(rows()[0].disabled).toBe(true);
  expect(rows()[0].textContent).toContain("Home.Library.CollectionUnavailable");
});

test("empty, no-workspace, partial failure and platform file-game notices offer the Library", async () => {
  mocks.listing = { data: [], isLoading: false, error: new Error("listing") };
  mocks.feed.incompleteCount = 2;
  await render();
  await filter("games");
  for (const key of ["Empty", "NoWorkspace", "LoadFailed", "GamesIncomplete", "GameFiles"])
    expect(host.textContent).toContain("Home.Library." + key);
  expect(host.textContent).toContain('Home.Library.GamesIncomplete{"count":2}');
  await click("Home.Library.OpenLibrary");
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/library" });
});

test.each(["count", "open"])(
  "prunes a missing recent on %s failure and keeps newer entries",
  async (stage) => {
    const recent = { name: "Gone", handle: handle("gone"), type: "game" as const, lastOpened: 1 };
    store.set(recentFilesAtom, [recent]);
    await render();
    const failure = { tag: "backend-error", category: "missing-resource", message: "File moved" };
    (stage === "count" ? mocks.count : mocks.openFile).mockRejectedValueOnce(failure);
    await open("Gone");
    expect(store.get(recentFilesAtom)).toEqual([]);
    expect(mocks.notify).toHaveBeenCalledOnce();
  },
);

const replaced = {
  tag: "backend-error",
  category: "conflict",
  message: "path authority is unavailable because its object changed",
};

test("a recent replaced at its path is pruned on mount while a busy or deleted sibling follows its own rule", async () => {
  store.set(recentFilesAtom, [
    { name: "Replaced", handle: handle("replaced"), type: "game", lastOpened: 3 },
    { name: "Busy", handle: handle("busy"), type: "game", lastOpened: 2 },
    { name: "Gone", handle: handle("gone"), type: "game", lastOpened: 1 },
  ]);
  mocks.count.mockImplementation(async (file: { id: { id: string } }) => {
    if (file.id.id === "replaced") throw replaced;
    if (file.id.id === "gone")
      throw { tag: "backend-error", category: "missing-resource", message: "File moved" };
    throw { tag: "backend-error", category: "io", message: "busy" };
  });
  await render();
  expect(store.get(recentFilesAtom).map((recent) => recent.name)).toEqual(["Busy"]);
  expect(rows()).toHaveLength(1);
});

test("clicking a recent whose count reports it replaced prunes the row; an open conflict or count I/O failure keeps it", async () => {
  const recent = {
    name: "Replaced",
    handle: handle("replaced"),
    type: "game" as const,
    lastOpened: 1,
  };
  store.set(recentFilesAtom, [recent]);
  await render();
  mocks.openFile.mockRejectedValueOnce(replaced);
  await open("Replaced");
  expect(store.get(recentFilesAtom)).toEqual([recent]);
  mocks.count.mockRejectedValueOnce({ tag: "backend-error", category: "io", message: "busy" });
  await open("Replaced");
  expect(store.get(recentFilesAtom)).toEqual([recent]);
  mocks.count.mockRejectedValueOnce(replaced);
  await open("Replaced");
  expect(store.get(recentFilesAtom)).toEqual([]);
  expect(mocks.navigate).not.toHaveBeenCalled();
  expect(mocks.notify).toHaveBeenCalledTimes(3);
});

test("transient validation failures retain recents and refused opening does not navigate", async () => {
  store.set(recentFilesAtom, [
    { name: "Keep", handle: handle("keep"), type: "game", lastOpened: 1 },
  ]);
  mocks.count.mockRejectedValueOnce(new Error("busy"));
  await render();
  expect(rows()).toHaveLength(1);
  mocks.openFile.mockResolvedValueOnce(null);
  await open("Keep");
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test.each([
  [true, "Home.Card.ImportGame.Desc"],
  [false, "Home.Card.ImportGame.DescNoPhoto"],
])("with AI features %s the Import Game card describes %s", async (coachEnabled, description) => {
  store.set(coachEnabledAtom as never, coachEnabled as never);
  await render();
  const importAction = [...host.querySelectorAll<HTMLElement>("[data-home-action]")].find(
    (action) => accessibleText(action) === "Home.Card.ImportGame.Button",
  )!;
  await act(async () => {
    importAction.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    importAction.dispatchEvent(new MouseEvent("mouseenter", { bubbles: true }));
  });
  await vi.waitFor(() =>
    expect(document.querySelector(".mantine-Tooltip-tooltip")?.textContent).toBe(description),
  );
});

test("the English catalogue names the photo only in the Import Game description used with AI features", () => {
  const english = shippedCatalogues().find((entry) => entry.locale === "en-US")!.translation;
  expect(english["Home.Card.ImportGame.Desc"]).toMatch(/photo/i);
  expect(english["Home.Card.ImportGame.DescNoPhoto"]).not.toMatch(/photo/i);
});

test("compact actions replace their own tab and pass import ownership", async () => {
  await render();
  expect(host.querySelectorAll("[data-home-action]")).toHaveLength(9);
  expect(
    [...host.querySelectorAll("[data-home-action]")].map((action) => ({
      emoji: action.querySelector('[aria-hidden="true"]')?.textContent,
      label: accessibleText(action),
    })),
  ).toEqual([
    { emoji: "🤺", label: "Home.Card.PlayChess.Button" },
    { emoji: "🔍", label: "Home.Card.AnalysisBoard.Title" },
    { emoji: "🧩", label: "Home.Card.Puzzle.Title" },
    { emoji: "⏳", label: "Home.Card.Endgames.Title" },
    { emoji: "📍", label: "Coordinates.Title" },
    { emoji: "🏋️", label: "Home.Card.TrainOpenings.Title" },
    { emoji: "📖", label: "Home.Card.NewRepertoire.Title" },
    { emoji: "📕", label: "Home.Card.OpenBook.Button" },
    { emoji: "📥", label: "Home.Card.ImportGame.Button" },
  ]);
  const title = host.querySelector("[data-home-title]")!;
  expect(title.querySelector('[aria-hidden="true"]')?.textContent).toBe("🗃️");
  expect(accessibleText(title)).toBe("Library.Title");
  const filters = [
    ...host.querySelectorAll<HTMLLabelElement>(
      "[data-home-library] .mantine-SegmentedControl-label",
    ),
  ];
  expect(
    filters.map((label) => ({
      emoji: label.querySelector('[aria-hidden="true"]')?.textContent,
      label: accessibleText(label),
    })),
  ).toEqual([
    { emoji: "🗂️", label: "Home.Library.All" },
    { emoji: "📖", label: "Home.Library.Repertoires" },
    { emoji: "♟️", label: "Home.Library.Games" },
    { emoji: "🔄", label: "Home.Library.Due" },
  ]);
  for (const [label, type] of [
    ["Home.Card.PlayChess.Button", "play"],
    ["Home.Card.AnalysisBoard.Title", "analysis"],
    ["Home.Card.Puzzle.Title", "puzzles"],
    ["Home.Card.Endgames.Title", "endgames"],
    ["Coordinates.Title", "coordinates"],
  ]) {
    await act(async () =>
      store.set(tabsAtom, [
        { value: "other", name: "Other", type: "analysis", gameOrigin: { kind: "none" } },
        { value: "home", name: "Home", type: "new", gameOrigin: { kind: "none" } },
      ]),
    );
    await click(label);
    expect(store.get(tabsAtom).map((tab) => tab.type)).toEqual(["analysis", type]);
  }
  await click("Home.Card.NewRepertoire.Title");
  await click("Home.Card.ImportGame.Button");
  expect(mocks.importModal).toHaveBeenCalledWith(
    expect.objectContaining({ ownerId: "home", openModal: true }),
  );
});

test.each([true, false, "failed"] as const)(
  "Puzzles opens one puzzle tab when availability is %s",
  async (available) => {
    if (available === "failed") mocks.available.mockRejectedValue("server");
    else mocks.available.mockResolvedValue(available);
    await render();
    expect(host.querySelectorAll("[data-home-action]")).toHaveLength(9);
    await click("Home.Card.Puzzle.Title");
    expect(store.get(tabsAtom)[0]).toMatchObject({ type: "puzzles", name: "Home.PuzzleTraining" });
    expect(store.get(tabsAtom)[0].puzzleSource).toBe(
      available === false ? undefined : "chessriddle",
    );
    expect(mocks.available).toHaveBeenCalledOnce();
  },
);

test.each([true, false])(
  "Puzzles awaits the pending availability read resolving %s",
  async (available) => {
    let finish!: (value: boolean) => void;
    mocks.available.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    await click("Home.Card.Puzzle.Title");
    expect(store.get(tabsAtom)[0].type).toBe("new");
    expect(mocks.available).toHaveBeenCalledOnce();
    await act(async () => finish(available));
    expect(store.get(tabsAtom)[0]).toMatchObject({ type: "puzzles", name: "Home.PuzzleTraining" });
    expect(store.get(tabsAtom)[0].puzzleSource).toBe(available ? "chessriddle" : undefined);
  },
);

test.each(["another action", "a retired home owner"])(
  "a late puzzle opening cannot replace %s",
  async (replacement) => {
    let finish!: (value: boolean) => void;
    mocks.available.mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    await render();
    await click("Home.Card.Puzzle.Title");
    expect(store.get(tabsAtom)[0].type).toBe("new");
    if (replacement === "another action") await click("Home.Card.AnalysisBoard.Title");
    else await act(async () => root.render(null));
    await act(async () => finish(true));
    expect(store.get(tabsAtom)[0].type).toBe(replacement === "another action" ? "analysis" : "new");
  },
);

test("the partial games notice is singular for one collection in en-US", async () => {
  const instance = await catalogueI18n("en-US");
  expect(instance.t("Home.Library.GamesIncomplete", { count: 1 })).toMatch(
    /^Games from 1 collection could/,
  );
});

test.each(shippedCatalogues())(
  "every new Home key resolves in $locale without fallback",
  async ({ locale, translation }) => {
    const instance = await catalogueI18n(locale as SupportedLocale);
    const english = shippedCatalogues().find((entry) => entry.locale === "en-US")!.translation;
    const homeKeys = [
      "Home.Library.All",
      "Home.Library.Repertoires",
      "Home.Library.Games",
      "Home.Library.Due",
      "Home.Library.Search",
      "Home.Library.NoWorkspace",
      "Home.Library.LoadFailed",
      "Home.Library.GameFiles",
      "Home.Library.CollectionUnavailable",
      "Home.Library.Empty",
      "Home.Library.ShowMore",
      "Home.Library.OpenLibrary",
      "Home.Library.OpenFailed",
    ];
    for (const key of homeKeys) {
      expect(instance.exists(key)).toBe(true);
      expect(instance.t(key).trim()).not.toBe("");
      expect(instance.t(key)).not.toBe(key);
    }
    const translatedKeys = homeKeys.filter(
      (key) =>
        !locale.startsWith("en-") &&
        !(["de-DE", "nl-NL"].includes(locale) && key === "Home.Library.Repertoires"),
    );
    for (const key of translatedKeys) expect(translation[key]).not.toBe(english[key]);
    for (const count of [1, 2, 5, 22]) {
      const incomplete = instance.t("Home.Library.GamesIncomplete", { count });
      expect(incomplete).not.toMatch(/Home\.Library|\{\{/);
      expect(incomplete).toContain(String(count));
    }
  },
);

function chapterGames(revision = "original") {
  return ["First chapter", "Second chapter"].map((pgn, index) => ({
    pgn,
    present: true,
    stamp: `${revision}-${index}`,
    revision,
    omission: null,
  }));
}

async function expandChapters() {
  mocks.listing = { data: [file("Chapters.pgn")], isLoading: false, error: undefined };
  mocks.count.mockResolvedValue(2);
  await render();
  await open("Chapters");
  expect(rows()[0].getAttribute("aria-expanded")).toBe("true");
  expect(mocks.openFile).not.toHaveBeenCalled();
  expect(host.querySelectorAll('[data-line-index] [role="button"]')).toHaveLength(2);
}

async function activateChapter(index = 1, gesture: "click" | "keyboard" = "click") {
  const chapter = host.querySelectorAll<HTMLElement>('[data-line-index] [role="button"]')[index];
  expect(chapter).toBeTruthy();
  await act(async () => {
    if (gesture === "click") chapter.click();
    else chapter.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

test("a rejected Library count notifies and leaves its row collapsed", async () => {
  mocks.listing = { data: [file("Chapters.pgn")], isLoading: false, error: undefined };
  await render();
  const error = new Error("Count failed");
  mocks.count.mockRejectedValueOnce(error);
  await open("Chapters");
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("Common.Error", error);
  expect(rows()[0].getAttribute("aria-expanded")).toBe("false");
  expect(host.querySelector('[role="list"]')).toBeNull();
  expect(mocks.openFile).not.toHaveBeenCalled();
});

test.each(["collapse", "filter", "search", "other row", "unmount"])(
  "a late count cannot expand after %s and its request is aborted",
  async (action) => {
    mocks.listing = {
      data: [file("Chapters.pgn"), file("Other.pgn")],
      isLoading: false,
      error: undefined,
    };
    await render();
    let finish!: (count: number) => void;
    mocks.count.mockImplementationOnce(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        }),
    );
    await open("Chapters");
    const signal = mocks.count.mock.lastCall![1].signal as AbortSignal;
    if (action === "collapse") await open("Chapters");
    if (action === "filter") await filter("repertoires");
    if (action === "search") await search("Other");
    if (action === "other row") await open("Other");
    if (action === "unmount") await act(async () => root.render(null));
    expect(signal.aborted).toBe(true);
    await act(async () => finish(2));
    expect(host.querySelector('[role="list"]')).toBeNull();
    expect(host.querySelector('[aria-expanded="true"]')).toBeNull();
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(mocks.openFile).toHaveBeenCalledTimes(action === "other row" ? 1 : 0);
  },
);

test.each([0, 1])(
  "a file with %s games opens directly without a tab-name override",
  async (count) => {
    mocks.listing = { data: [file("Direct.pgn")], isLoading: false, error: undefined };
    mocks.count.mockResolvedValue(count);
    await render();
    await open("Direct");
    expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "Direct.pgn", numGames: count }),
      expect.any(Function),
      { ownerId: "home", store, signal: expect.any(AbortSignal) },
    );
    expect(rows()[0].getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector('[role="list"]')).toBeNull();
  },
);

test.each(["resolves", "rejects", "rejects as missing"])(
  "changing the filter retires a pending single-game file open that %s",
  async (settlement) => {
    mocks.listing = { data: [file("Direct.pgn")], isLoading: false, error: undefined };
    store.set(recentFilesAtom, [
      { name: "Direct.pgn", type: "game", handle: handle("Direct.pgn"), lastOpened: 1 },
    ]);
    let finish!: (id: null) => void;
    let fail!: (cause: unknown) => void;
    mocks.openFile.mockImplementationOnce(
      () =>
        new Promise<null>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    await render();
    const recents = store.get(recentFilesAtom);
    await open("Direct");
    expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "Direct.pgn", numGames: 1 }),
      expect.any(Function),
      { ownerId: "home", store, signal: expect.any(AbortSignal) },
    );
    const signal = mocks.openFile.mock.lastCall![2].signal as AbortSignal;
    expect(signal.aborted).toBe(false);
    await filter("repertoires");
    expect(signal.aborted).toBe(true);
    await act(async () => {
      if (settlement === "rejects") fail(new Error("Retired file read failed"));
      else if (settlement === "rejects as missing")
        fail({ category: "not-found", message: "Retired file is missing" });
      else finish(null);
    });
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
    expect(store.get(recentFilesAtom)).toEqual(recents);
  },
);

test.each(["click", "keyboard"] as const)(
  "chapter %s activation passes its index and displayed identity",
  async (gesture) => {
    await expandChapters();
    expect(
      [...host.querySelectorAll('[data-line-index] [role="button"]')].every(
        (row) => row.getAttribute("aria-current") === null,
      ),
    ).toBe(true);
    expect(host.querySelector('button[aria-label="Files.RemoveGame"]')).toBeNull();
    await activateChapter(1, gesture);
    expect(mocks.openFile).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ name: "Chapters.pgn", numGames: 2 }),
      expect.any(Function),
      {
        ownerId: "home",
        store,
        signal: expect.any(AbortSignal),
        gameNumber: 1,
        expected: { stamp: "original-1", revision: "original" },
      },
    );
    expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
  },
);

test.each([
  { target: "tree" as const, expected: undefined },
  { target: 1, expected: 1 },
  // An unreadable document opens the tree, whose gate says why.
  { target: new Error("unreadable"), expected: undefined },
])(
  "a repertoire of several games opens without a picker; its Due row trains where its due cards are ($target)",
  async ({ target, expected }) => {
    mocks.listing = {
      data: [file("Chapters.pgn", "repertoire")],
      isLoading: false,
      error: undefined,
    };
    mocks.count.mockResolvedValue(3);
    await render();
    // Outside Due the repertoire opens its tree tab: no game number, no picker.
    await open("Chapters");
    expect(host.querySelector('[role="list"]')).toBeNull();
    expect(mocks.openFile.mock.lastCall![2]).not.toHaveProperty("gameNumber");

    mocks.due["Chapters.pgn"] = { count: 3, failed: false };
    const positions = [{ fen: "due-card" }];
    mocks.decks = new Map([
      [fileWorkspaceKey(handle("Chapters.pgn")), { status: "ready", positions }],
    ]);
    if (target instanceof Error) treeTarget.dueTrainingTargetOf.mockRejectedValue(target);
    else treeTarget.dueTrainingTargetOf.mockResolvedValue(target);
    await filter("due");
    await open("Chapters");
    await vi.waitFor(() => expect(treeTarget.dueTrainingTargetOf).toHaveBeenCalled());
    expect(treeTarget.dueTrainingTargetOf).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Chapters.pgn", numGames: 3 }),
      positions,
    );
    await vi.waitFor(() => expect(mocks.openFile).toHaveBeenCalledTimes(2));
    expect(mocks.openFile.mock.lastCall![2]).toMatchObject({ panel: "practice" });
    expect(mocks.openFile.mock.lastCall![2].gameNumber).toBe(expected);
    expect(host.querySelector('[role="list"]')).toBeNull();
  },
);

test.each([new Error("Read failed"), new Error("Parse failed"), new StaleFileGameError()])(
  "a rejected chapter activation keeps the picker expanded: %s",
  async (error) => {
    await expandChapters();
    mocks.openFile.mockRejectedValueOnce(error);
    await activateChapter();
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("Common.Error", error);
    expect(rows()[0].getAttribute("aria-expanded")).toBe("true");
    expect(host.querySelector('[role="list"]')).not.toBeNull();
    expect(mocks.navigate).not.toHaveBeenCalled();
  },
);

test("a stale refusal recounts removed chapters and retry uses the refreshed identity", async () => {
  mocks.listing = { data: [file("Chapters.pgn")], isLoading: false, error: undefined };
  mocks.count.mockResolvedValueOnce(3);
  mocks.readGames.mockResolvedValueOnce([
    ...chapterGames(),
    { ...chapterGames()[0], pgn: "Third chapter", stamp: "original-2" },
  ]);
  await render();
  await open("Chapters");
  expect(host.querySelectorAll('[data-line-index] [role="button"]')).toHaveLength(3);
  const signal = mocks.count.mock.lastCall![1].signal as AbortSignal;
  mocks.count.mockResolvedValueOnce(2);
  mocks.readGames.mockResolvedValue(chapterGames("refreshed"));
  mocks.openFile.mockRejectedValueOnce(new StaleFileGameError());
  const reads = mocks.readGames.mock.calls.length;
  await activateChapter();
  expect(mocks.count).toHaveBeenLastCalledWith(handle("Chapters.pgn"), { signal });
  expect(mocks.readGames.mock.calls.length).toBeGreaterThan(reads);
  expect(mocks.readGames.mock.lastCall!.slice(1, 3)).toEqual([0, 1]);
  expect(host.querySelectorAll('[data-line-index] [role="button"]')).toHaveLength(2);
  expect(rows()[0].getAttribute("aria-expanded")).toBe("true");
  await activateChapter();
  expect(mocks.openFile).toHaveBeenCalledTimes(2);
  expect(mocks.openFile.mock.lastCall![0]).toMatchObject({ numGames: 2 });
  expect(mocks.openFile.mock.lastCall![2]).toMatchObject({
    gameNumber: 1,
    expected: { stamp: "refreshed-1", revision: "refreshed" },
  });
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
});

test.each([0, 1])(
  "a stale recount of %s keeps the picker open without auto-opening",
  async (count) => {
    await expandChapters();
    mocks.count.mockResolvedValueOnce(count);
    mocks.readGames.mockResolvedValue(chapterGames("refreshed").slice(0, count));
    mocks.openFile.mockRejectedValueOnce(new StaleFileGameError());
    await activateChapter();
    expect(host.querySelectorAll('[data-line-index] [role="button"]')).toHaveLength(count);
    expect(rows()[0].getAttribute("aria-expanded")).toBe("true");
    expect(mocks.openFile).toHaveBeenCalledOnce();
    expect(mocks.navigate).not.toHaveBeenCalled();
  },
);

test("a failed stale recount notifies and preserves the current picker", async () => {
  await expandChapters();
  const error = new Error("Recount failed");
  mocks.count.mockRejectedValueOnce(error);
  mocks.openFile.mockRejectedValueOnce(new StaleFileGameError());
  const reads = mocks.readGames.mock.calls.length;
  await activateChapter();
  expect(mocks.notify).toHaveBeenLastCalledWith("Common.Error", error);
  expect(mocks.readGames).toHaveBeenCalledTimes(reads);
  expect(rows()[0].getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelectorAll('[data-line-index] [role="button"]')).toHaveLength(2);
  await activateChapter();
  expect(mocks.openFile.mock.lastCall![2].expected).toEqual({
    stamp: "original-1",
    revision: "original",
  });
});

test("a stale recount cannot publish into a newer picker request", async () => {
  await expandChapters();
  let finish!: (count: number) => void;
  mocks.count.mockImplementationOnce(
    () =>
      new Promise<number>((resolve) => {
        finish = resolve;
      }),
  );
  mocks.openFile.mockRejectedValueOnce(new StaleFileGameError());
  await activateChapter();
  const signal = mocks.count.mock.lastCall![1].signal as AbortSignal;
  await open("Chapters");
  await open("Chapters");
  const reads = mocks.readGames.mock.calls.length;
  expect(signal.aborted).toBe(true);
  await act(async () => finish(0));
  expect(mocks.readGames).toHaveBeenCalledTimes(reads);
  expect(rows()[0].getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelectorAll('[data-line-index] [role="button"]')).toHaveLength(2);
});

test("repeated chapter gestures during a pending open create exactly one tab", async () => {
  await expandChapters();
  let finish!: () => void;
  mocks.openFile.mockImplementationOnce(
    (_file, setTabs) =>
      new Promise<string>((resolve) => {
        finish = () => {
          setTabs([
            {
              value: "opened",
              name: "Second chapter",
              type: "analysis",
              gameOrigin: { kind: "none" },
            },
          ]);
          resolve("opened");
        };
      }),
  );
  await activateChapter();
  await activateChapter(0);
  await activateChapter(1, "keyboard");
  await act(async () =>
    host
      .querySelector('[data-line-index] [role="button"]')!
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
  );
  expect(mocks.openFile).toHaveBeenCalledOnce();
  await act(async () => finish());
  expect(store.get(tabsAtom)).toEqual([
    expect.objectContaining({ type: "analysis", name: "Second chapter" }),
  ]);
  expect(mocks.navigate).toHaveBeenCalledOnce();
});

test("Open book turns this tab into an analysis tab with the picked book on its first page", async () => {
  const handle = { id: { id: "book-cap" }, kind: "pdfBook" as const };
  mocks.bookOpen.mockResolvedValue({ handle, title: "Endgame manual", pageRatios: [0.7, 0.7] });
  await render();
  await click("Home.Card.OpenBook.Button");
  await act(async () => {});
  expect(store.get(tabsAtom)[0]).toMatchObject({
    type: "analysis",
    name: "Endgame manual",
    book: { handle, page: 1, view: { fit: "page", zoom: 1 } },
  });
});

test("a recent book stands in the list with its page and opens there; its filter exists only with books", async () => {
  const opened = { kind: "pdfBook" as const, id: { id: "book" } };
  await render();
  expect(host.textContent).not.toContain("Home.Library.Books");
  const entry = {
    handle: opened,
    title: "Endgame manual",
    page: 214,
    pageCount: 671,
    view: { fit: "width" as const, zoom: 1.5 },
    lastOpened: Date.now(),
  };
  await act(async () => store.set(recentBooksAtom, [entry]));
  const row = () => host.querySelector<HTMLButtonElement>('[data-kind="book"]')!;
  expect(row().textContent).toContain("Endgame manual");
  expect(row().textContent).toContain('Home.Library.BookPage{"page":214,"total":671}');
  // The search finds it by its title, and only by that.
  const search = host.querySelector<HTMLInputElement>('input[aria-label="Home.Library.Search"]')!;
  const searchFor = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, text);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await searchFor("pawn");
  expect(row()).toBeNull();
  await searchFor("manual");
  expect(row()).not.toBeNull();
  await searchFor("");
  const filter = host.querySelector<HTMLInputElement>('input[type="radio"][value="books"]')!;
  await act(async () => filter.click());
  expect(host.querySelectorAll("[data-library-row]")).toHaveLength(1);
  await act(async () => row().click());
  expect(store.get(tabsAtom)[0]).toMatchObject({
    name: "Endgame manual",
    type: "analysis",
    book: { handle: opened, page: 214, view: { fit: "width", zoom: 1.5 } },
  });
  expect(mocks.bookOpen).not.toHaveBeenCalled();
});

test("a book picked again goes on at the page and in the view it was left in", async () => {
  const handle = { id: { id: "book-cap" }, kind: "pdfBook" as const };
  const left = { page: 9, view: { fit: "width" as const, zoom: 2 } };
  store.set(recentBooksAtom, [
    { handle, title: "Endgame manual", pageCount: 20, lastOpened: 1, ...left },
  ]);
  mocks.bookOpen.mockResolvedValue({ handle, title: "Endgame manual", pageRatios: [0.7] });
  await render();
  await click("Home.Card.OpenBook.Button");
  await act(async () => {});
  expect(store.get(tabsAtom)[0]).toMatchObject({ book: { handle, ...left } });
});

test("a wheel click opens a recent game or file beside the New Tab page, never practice", async () => {
  store.set(recentFilesAtom, [
    { kind: "database", database, gameId: game.id, name: "Recent game", lastOpened: 2 },
    { name: "Recent file", type: "game", handle: handle("recent"), lastOpened: 1 },
  ]);
  mocks.listing = { data: [file("Repertoire", "repertoire")], isLoading: false, error: undefined };
  mocks.due.Repertoire = { count: 2, failed: false };
  await render();
  const row = (name: string) => rows().find((item) => item.textContent?.includes(name))!;
  await wheelClick(row("Recent game"));
  await vi.waitFor(() => expect(mocks.openGame).toHaveBeenCalledOnce());
  expect(mocks.openGame.mock.calls[0][0]).toMatchObject({ game, background: true });
  expect(mocks.openGame.mock.calls[0][0]).not.toHaveProperty("ownerId");
  await ctrlClick(row("Recent file"));
  await vi.waitFor(() => expect(mocks.openFile).toHaveBeenCalledOnce());
  expect(mocks.openFile.mock.calls[0][2]).toEqual({ store, background: true });

  await filter("due");
  await wheelClick(row("Repertoire"));
  expect(mocks.openFile).toHaveBeenCalledOnce();
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test("a wheel click on a file of several games asks which one, and opens the choice behind", async () => {
  store.set(recentFilesAtom, [
    { name: "Several", type: "game", handle: handle("several"), lastOpened: 1 },
  ]);
  mocks.count.mockResolvedValue(2);
  await render();
  await wheelClick(rows()[0]);
  const chapter = await vi.waitFor(() => {
    const found = host.querySelector<HTMLElement>('[data-line-index="1"] [role="button"]');
    expect(found?.textContent).not.toContain("...");
    return found!;
  });
  expect(mocks.openFile).not.toHaveBeenCalled();
  await ctrlClick(chapter);
  expect(mocks.openFile.mock.calls[0][2]).toMatchObject({ gameNumber: 1, background: true });
  expect(mocks.openFile.mock.calls[0][2]).not.toHaveProperty("ownerId");
  expect(mocks.navigate).not.toHaveBeenCalled();
});

test("a wheel click on a replaced recent file takes it off the list", async () => {
  store.set(recentFilesAtom, [
    { name: "Replaced", type: "game", handle: handle("replaced"), lastOpened: 1 },
  ]);
  await render();
  // The open itself can report a conflict on a file that is still there.
  mocks.openFile.mockRejectedValueOnce(replaced);
  await wheelClick(rows()[0]);
  expect(store.get(recentFilesAtom)).toHaveLength(1);
  mocks.count.mockRejectedValueOnce(replaced);
  await wheelClick(rows()[0]);
  expect(store.get(recentFilesAtom)).toEqual([]);
  expect(mocks.notify).toHaveBeenCalledTimes(2);
});

test("a wheel click on a file that is gone when it opens takes it off the list", async () => {
  store.set(recentFilesAtom, [
    { name: "Gone", type: "game", handle: handle("gone"), lastOpened: 1 },
  ]);
  await render();
  mocks.openFile.mockRejectedValueOnce({ category: "not-found", message: "gone" });
  await wheelClick(rows()[0]);
  expect(store.get(recentFilesAtom)).toEqual([]);
});

test("a background open of a changed game lists the file's games again", async () => {
  store.set(recentFilesAtom, [
    { name: "Several", type: "game", handle: handle("several"), lastOpened: 1 },
  ]);
  mocks.count.mockResolvedValue(2);
  await render();
  await open("Several");
  const chapter = await vi.waitFor(() => {
    const found = host.querySelector<HTMLElement>('[data-line-index="1"] [role="button"]');
    expect(found?.textContent).not.toContain("...");
    return found!;
  });
  mocks.readGames.mockClear();
  mocks.openFile.mockRejectedValueOnce(new StaleFileGameError());
  await wheelClick(chapter);
  await vi.waitFor(() => expect(mocks.readGames).toHaveBeenCalled());
  expect(mocks.notify).toHaveBeenCalledOnce();
});

test("a background open that fails is told also after its list of games is gone", async () => {
  const recent = { name: "Several", type: "game" as const, handle: handle("several") };
  store.set(recentFilesAtom, [{ ...recent, lastOpened: 1 }]);
  mocks.count.mockResolvedValue(2);
  let fail!: (cause: unknown) => void;
  mocks.openFile.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
  await render();
  await open("Several");
  const chapter = await vi.waitFor(() => {
    const found = host.querySelector<HTMLElement>('[data-line-index="1"] [role="button"]');
    expect(found?.textContent).not.toContain("...");
    return found!;
  });
  await wheelClick(chapter);
  await filter("repertoires");
  await act(async () => fail(replaced));
  expect(mocks.notify).toHaveBeenCalledOnce();
  expect(store.get(recentFilesAtom)).toHaveLength(1);
});

test("a wheel click opens one of the player's own games beside the page", async () => {
  mocks.feed.games = [{ collection, game }];
  await render();
  await filter("games");
  await wheelClick(rows().find((item) => item.textContent?.includes("White - Black"))!);
  await vi.waitFor(() => expect(mocks.openGame).toHaveBeenCalledOnce());
  expect(mocks.openGame.mock.calls[0][0]).toMatchObject({ game, background: true });
  expect(mocks.openGame.mock.calls[0][0]).not.toHaveProperty("ownerId");
});
