import { createStore, Provider } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, Player } from "@/bindings";
import { recordDatabaseWrite } from "@/platform/databaseWrites";
import { ownGamesIdentityAtom, sessionsAtom } from "@/state/atoms";
import {
  lookUpOwnSources,
  ownNameSearchToken,
  ownTournamentsView,
  useOwnTournamentSources,
} from "./useOwnTournamentSources";

const mocks = vi.hoisted(() => ({
  query_players: vi.fn(),
  listing: undefined as unknown,
  listingError: undefined as unknown,
}));
vi.mock("@/utils/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/db")>()),
  query_players: mocks.query_players,
}));
vi.mock("@/hooks/useDatabaseList", () => ({
  useDatabaseList: () => ({ data: mocks.listing, error: mocks.listingError }),
}));
vi.mock("@/hooks/useNativeRequestOwner", () => ({
  useNativeRequestOwner: (key: unknown) =>
    key === null
      ? null
      : {
          run: <T,>(request: (signal: AbortSignal) => Promise<T>) =>
            request(new AbortController().signal),
        },
}));

const fileA = { id: { id: "a" }, kind: "database" } as unknown as DatabaseHandle;
const fileB = { id: { id: "b" }, kind: "database" } as unknown as DatabaseHandle;
const signal = new AbortController().signal;

function players(...entries: [number, string][]): { data: Player[]; count: null } {
  return {
    data: entries.map(([id, name]) => ({ id, name, elo: null, game_count: 1 }) as Player),
    count: null,
  };
}

beforeEach(() => {
  mocks.query_players.mockReset();
});

describe("own player lookup", () => {
  test("searches by the longest word of each own name", () => {
    expect(ownNameSearchToken("felix beck")).toBe("felix");
    expect(ownNameSearchToken("Beck, Maximilian")).toBe("Maximilian");
    expect(ownNameSearchToken("  ")).toBe("");
  });

  test("matches spellings through normalizeOwnName and collapses duplicate ids", async () => {
    mocks.query_players.mockImplementation(async () =>
      players([3, "Beck, Felix"], [4, "Felix Beckmann"], [5, "FELIX  BECK"], [3, "Beck, Felix"]),
    );
    const result = await lookUpOwnSources(
      [{ file: fileA, title: "My games", writable: true }],
      new Set(["felix beck"]),
      signal,
    );
    expect(result.failed).toEqual([]);
    expect(result.sources).toEqual([
      { file: fileA, playerIds: [3, 5], databaseTitle: "My games", writable: true },
    ]);
    expect(mocks.query_players).toHaveBeenCalledWith(
      fileA,
      expect.objectContaining({
        name: "felix",
        options: expect.objectContaining({ pageSize: 1000, page: 1 }),
      }),
      { signal },
    );
  });

  test("passes every matching id on, also above the native cap", async () => {
    const many = Array.from(
      { length: 300 },
      (_, index) => [index + 1, "Felix Beck"] as [number, string],
    );
    mocks.query_players.mockResolvedValue(players(...many));
    const result = await lookUpOwnSources(
      [{ file: fileA, title: "My games", writable: true }],
      new Set(["felix beck"]),
      signal,
    );
    expect(result.sources[0].playerIds).toHaveLength(300);
    expect(result.sources[0].playerIds).toEqual(many.map(([id]) => id));
  });

  test("one failing database is reported while the others resolve", async () => {
    const busy = new Error("database is locked");
    mocks.query_players.mockImplementation(async (file: DatabaseHandle) => {
      if (file === fileA) throw busy;
      return players([9, "Felix Beck"]);
    });
    const result = await lookUpOwnSources(
      [
        { file: fileA, title: "Locked", writable: true },
        { file: fileB, title: "Open", writable: false },
      ],
      new Set(["felix beck"]),
      signal,
    );
    expect(result.failed).toEqual([{ file: fileA, title: "Locked", error: busy }]);
    expect(result.sources.map((source) => source.databaseTitle)).toEqual(["Open"]);
    // A linked collection keeps its source for tournaments but is marked as not writable.
    expect(result.sources[0].writable).toBe(false);
  });

  test("a database without an own player is dropped", async () => {
    mocks.query_players.mockResolvedValue(players([1, "Someone Else"]));
    const result = await lookUpOwnSources(
      [{ file: fileA, title: "Other", writable: true }],
      new Set(["felix beck"]),
      signal,
    );
    expect(result).toEqual({ sources: [], failed: [] });
  });

  test("a cancelled lookup ends the whole lookup instead of reporting a failure", async () => {
    mocks.query_players.mockRejectedValue(new Error("Cancellation"));
    await expect(
      lookUpOwnSources(
        [{ file: fileA, title: "My games", writable: true }],
        new Set(["felix beck"]),
        signal,
      ),
    ).rejects.toThrow("Cancellation");
  });
});

describe("Personal card view", () => {
  const fallback = "Load failed";

  test("loading, none, ready and failures", () => {
    expect(ownTournamentsView({ data: undefined, error: undefined }, fallback)).toEqual({
      kind: "loading",
    });
    expect(
      ownTournamentsView({ data: { sources: [], failed: [] }, error: undefined }, fallback),
    ).toEqual({ kind: "none" });
    const source = { file: fileA, playerIds: [1], databaseTitle: "My games" };
    expect(
      ownTournamentsView(
        {
          data: {
            sources: [source],
            failed: [{ file: fileB, title: "Locked", error: new Error("x") }],
          },
          error: undefined,
        },
        fallback,
      ),
    ).toEqual({ kind: "ready", sources: [source], notices: ["Locked: Load failed"] });
    expect(ownTournamentsView({ data: undefined, error: new Error("x") }, fallback)).toEqual({
      kind: "failed",
      notices: ["Load failed"],
    });
    // Failures without any own player stay visible instead of reading as "no tournaments".
    expect(
      ownTournamentsView(
        {
          data: { sources: [], failed: [{ file: fileB, title: "Locked", error: new Error("x") }] },
          error: undefined,
        },
        fallback,
      ),
    ).toEqual({ kind: "ready", sources: [], notices: ["Locked: Load failed"] });
  });
});

describe("useOwnTournamentSources", () => {
  let host: HTMLDivElement;
  let root: Root;
  const seen: unknown[] = [];

  function Probe() {
    seen.push(useOwnTournamentSources().data);
    return null;
  }

  const errors: unknown[] = [];

  function ErrorProbe() {
    errors.push(useOwnTournamentSources().error);
    return null;
  }

  async function mount(store: ReturnType<typeof createStore>) {
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <Provider store={store}>
            <Probe />
            <ErrorProbe />
          </Provider>
        </SWRConfig>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  function ownStore() {
    const store = createStore();
    store.set(sessionsAtom, []);
    store.set(ownGamesIdentityAtom, {
      names: ["Felix Beck"],
      sources: [{ kind: "database", fileName: "mine.db3" }],
      excluded: [],
    });
    return store;
  }

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    seen.length = 0;
    errors.length = 0;
    mocks.listingError = undefined;
    mocks.listing = {
      databases: [
        { type: "success", file: fileA, filename: "mine.db3", title: "Mine", collection: null },
      ],
      unread: [],
      collections: undefined,
    };
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  test("a marked linked collection is looked up but marked as not writable", async () => {
    mocks.listing = {
      databases: [
        { type: "success", file: fileA, filename: "mine.db3", title: "Mine", collection: null },
      ],
      unread: [],
      collections: [
        {
          id: "col-1",
          name: "Linked",
          file: { id: { id: "linked.pgn" }, kind: "workspaceFile" },
          database: fileB,
          account: null,
          status: "ready",
          generation: "1",
          omitted: 0,
          retiredDatabase: null,
          fetchSinceMs: null,
        },
      ],
    };
    const store = createStore();
    store.set(sessionsAtom, []);
    store.set(ownGamesIdentityAtom, {
      names: ["Felix Beck"],
      sources: [
        { kind: "database", fileName: "mine.db3" },
        { kind: "collection", id: "col-1" },
      ],
      excluded: [],
    });
    mocks.query_players.mockResolvedValue(players([1, "Beck, Felix"]));
    await mount(store);
    const data = seen.at(-1) as { sources: { file: DatabaseHandle; writable?: boolean }[] };
    expect(data.sources.map((source) => [source.file, source.writable])).toEqual(
      expect.arrayContaining([
        [fileA, true],
        [fileB, false],
      ]),
    );
  });

  test("a changed identity looks the databases up again under its own key", async () => {
    const store = createStore();
    store.set(sessionsAtom, []);
    store.set(ownGamesIdentityAtom, {
      names: ["Felix Beck"],
      sources: [{ kind: "database", fileName: "mine.db3" }],
      excluded: [],
    });
    mocks.query_players.mockImplementation(async (_file: DatabaseHandle, query: { name: string }) =>
      // Effective own names arrive normalized, so the search word is lower case.
      query.name === "felix" ? players([1, "Beck, Felix"]) : players([2, "Anna Beck"]),
    );
    const render = () =>
      act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <Provider store={store}>
              <Probe />
            </Provider>
          </SWRConfig>,
        );
      });
    await render();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(seen.at(-1)).toEqual({
      sources: [{ file: fileA, playerIds: [1], databaseTitle: "Mine", writable: true }],
      failed: [],
    });

    await act(async () =>
      store.set(ownGamesIdentityAtom, {
        names: ["Anna Beck"],
        sources: [{ kind: "database", fileName: "mine.db3" }],
        excluded: [],
      }),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(seen.at(-1)).toEqual({
      sources: [{ file: fileA, playerIds: [2], databaseTitle: "Mine", writable: true }],
      failed: [],
    });
  });

  describe("with one cache for the whole session", () => {
    const own = (id: number, file = fileA, writable = true) => ({
      sources: [{ file, playerIds: [id], databaseTitle: "Mine", writable }],
      failed: [],
    });
    let cache: Map<string, object>;
    let store: ReturnType<typeof createStore>;

    beforeEach(() => {
      cache = new Map();
      store = ownStore();
    });

    async function render(page: ReactNode) {
      await act(async () => {
        root.render(
          <SWRConfig value={{ provider: () => cache }}>
            <Provider store={store}>{page}</Provider>
          </SWRConfig>,
        );
      });
      await settle();
    }
    const show = () => render(<Probe />);
    /** Unmounts the hook; the session's cache stays. */
    const leave = () => render(null);

    const settle = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

    test("games added to an own database are looked up, and a write elsewhere starts nothing", async () => {
      mocks.query_players.mockResolvedValue(players());
      await show();
      expect(seen.at(-1)).toEqual({ sources: [], failed: [] });
      expect(mocks.query_players).toHaveBeenCalledOnce();

      mocks.query_players.mockResolvedValue(players([1, "Beck, Felix"]));
      await act(async () => recordDatabaseWrite([fileB]));
      await settle();
      expect(mocks.query_players).toHaveBeenCalledOnce();

      await act(async () => recordDatabaseWrite([fileA]));
      await settle();
      expect(mocks.query_players).toHaveBeenCalledTimes(2);
      expect(seen.at(-1)).toEqual(own(1));
    });

    test("the sources found before stay while a written database is looked up again", async () => {
      mocks.query_players.mockResolvedValue(players([1, "Beck, Felix"]));
      await show();
      let answer!: (found: ReturnType<typeof players>) => void;
      mocks.query_players.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      seen.length = 0;
      await act(async () => recordDatabaseWrite([fileA]));
      await settle();
      expect(mocks.query_players).toHaveBeenCalledTimes(2);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.every((data) => JSON.stringify(data) === JSON.stringify(own(1)))).toBe(true);

      await act(async () => answer(players([1, "Beck, Felix"], [2, "Felix Beck"])));
      await settle();
      expect(seen.at(-1)).toMatchObject({ sources: [{ playerIds: [1, 2] }] });
    });

    test("a linked collection is looked up again when its generation changes", async () => {
      const listingAt = (generation: string) => ({
        databases: [],
        unread: [],
        collections: [
          {
            id: "col-1",
            name: "Mine",
            database: fileB,
            account: null,
            status: "ready",
            generation,
          },
        ],
      });
      store.set(ownGamesIdentityAtom, {
        names: ["Felix Beck"],
        sources: [{ kind: "collection", id: "col-1" }],
        excluded: [],
      });
      mocks.listing = listingAt("1");
      mocks.query_players.mockResolvedValue(players([4, "Felix Beck"]));
      await show();
      expect(seen.at(-1)).toEqual(own(4, fileB, false));

      mocks.listing = listingAt("1");
      await show();
      expect(mocks.query_players).toHaveBeenCalledOnce();

      let answer!: (found: ReturnType<typeof players>) => void;
      mocks.query_players.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      mocks.listing = listingAt("2");
      await show();
      expect(mocks.query_players).toHaveBeenCalledTimes(2);
      // The sources found before stay until the new answer arrives.
      expect(seen.at(-1)).toEqual(own(4, fileB, false));
      await act(async () => answer(players([5, "Felix Beck"])));
      await settle();
      expect(seen.at(-1)).toEqual(own(5, fileB, false));
    });

    test("a failed database is read again on the next mount, a complete answer is kept", async () => {
      mocks.query_players.mockRejectedValue(new Error("database is locked"));
      await show();
      expect(seen.at(-1)).toMatchObject({ sources: [], failed: [{ title: "Mine" }] });
      expect(mocks.query_players).toHaveBeenCalledOnce();

      mocks.query_players.mockResolvedValue(players([1, "Beck, Felix"]));
      await leave();
      await show();
      expect(mocks.query_players).toHaveBeenCalledTimes(2);
      expect(seen.at(-1)).toEqual(own(1));

      await leave();
      await show();
      expect(mocks.query_players).toHaveBeenCalledTimes(2);
    });
  });

  test("a cancelled lookup is neither data nor an error", async () => {
    mocks.query_players.mockRejectedValue(new Error("Cancellation"));
    await mount(ownStore());
    expect(seen.at(-1)).toBeUndefined();
    expect(errors.at(-1)).toBeUndefined();
  });

  test("a failed listing revalidation keeps the sources already found", async () => {
    mocks.query_players.mockResolvedValue(players([1, "Beck, Felix"]));
    mocks.listingError = new Error("listing refresh failed");
    await mount(ownStore());
    expect(seen.at(-1)).toEqual({
      sources: [{ file: fileA, playerIds: [1], databaseTitle: "Mine", writable: true }],
      failed: [],
    });
    expect(errors.at(-1)).toBeUndefined();
  });

  test("a failed listing without any lookup result is the hook's error", async () => {
    mocks.listing = undefined;
    const failure = new Error("listing failed");
    mocks.listingError = failure;
    await mount(ownStore());
    expect(seen.at(-1)).toBeUndefined();
    expect(errors.at(-1)).toBe(failure);
  });

  test("without own names nothing is looked up", async () => {
    const store = createStore();
    store.set(sessionsAtom, []);
    store.set(ownGamesIdentityAtom, { names: [], sources: [], excluded: [] });
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <Provider store={store}>
            <Probe />
          </Provider>
        </SWRConfig>,
      );
    });
    expect(seen.at(-1)).toEqual({ sources: [], failed: [] });
    expect(mocks.query_players).not.toHaveBeenCalled();
  });
});
