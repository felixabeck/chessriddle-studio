import { act, type ChangeEventHandler, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { recordDatabaseWrite } from "@/platform/databaseWrites";
import { normalizeError } from "@/platform/errors";
import { registerCollectionCheck } from "@/state/fileFreshness";
import { createMemoryDatabaseViewStore } from "@/state/store/database";
import { ELO_FILTER_MAX, query_players, type SuccessDatabaseInfo } from "@/utils/db";
import { capabilityKey } from "@/utils/pathCapabilities";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import PlayerTable from "./PlayerTable";
import { INITIAL_WINDOW_ROWS } from "./useWindowedTableRows";
import { resetViewStore } from "@/tests/databaseTabs";

/** This test's database tab view, kept in memory. */
const viewStore = createMemoryDatabaseViewStore("test-view");

const mocks = vi.hoisted(() => ({
  getPlayers: vi.fn(),
  getPlayer: vi.fn(),
  collectionForDatabase: vi.fn(),
  inputs: new Map<string, (value: number | string) => void>(),
  tableProps: undefined as
    | {
        records: import("@/bindings").Player[];
        rowFactory?: unknown;
        onScrollToBottom?: () => void;
      }
    | undefined,
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    getPlayers: mocks.getPlayers,
    getPlayer: mocks.getPlayer,
    collectionForDatabase: mocks.collectionForDatabase,
  },
}));
vi.mock("@/utils/db", async (original) => {
  const actual = await original<typeof import("@/utils/db")>();
  return { ...actual, query_players: vi.fn(actual.query_players) };
});
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/i18n", async (original) => ({
  ...(await original<typeof import("@/i18n")>()),
  default: { t: (key: string) => key },
}));
vi.mock("@mantine/core", () => {
  const Wrapper = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  const Menu = Object.assign(Wrapper, {
    Target: Wrapper,
    Dropdown: Wrapper,
    Item: ({
      children,
      disabled,
      onClick,
    }: {
      children: ReactNode;
      disabled?: boolean;
      onClick?: () => void;
    }) => (
      <button type="button" role="menuitem" disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
  });
  return {
    Box: Wrapper,
    Button: ({
      children,
      onClick,
      disabled,
    }: {
      children: ReactNode;
      onClick?: () => void;
      disabled?: boolean;
    }) => (
      <button type="button" disabled={disabled} onClick={onClick}>
        {children}
      </button>
    ),
    Center: Wrapper,
    Collapse: Wrapper,
    Flex: Wrapper,
    Group: Wrapper,
    Loader: () => null,
    Menu,
    Pagination: () => null,
    Text: Wrapper,
    TextInput: ({
      value,
      onChange,
      "aria-label": ariaLabel,
    }: {
      value?: string;
      onChange: ChangeEventHandler<HTMLInputElement>;
      "aria-label"?: string;
    }) => <input aria-label={ariaLabel} value={value ?? ""} onChange={onChange} />,
    // Controlled like Mantine's: the shown text is the `value` prop, a cleared field reports "".
    NumberInput: ({
      label,
      value,
      onChange,
      onBlur,
      min,
      max,
      allowDecimal,
    }: {
      label: string;
      value: number | string;
      onChange: (value: string | number) => void;
      onBlur?: () => void;
      min?: number;
      max?: number;
      allowDecimal?: boolean;
    }) => {
      mocks.inputs.set(label, onChange);
      return (
        <input
          aria-label={label}
          value={value}
          data-min={min}
          data-max={max}
          data-allow-decimal={String(allowDecimal)}
          onBlur={onBlur}
          onChange={(event) =>
            onChange(event.currentTarget.value === "" ? "" : Number(event.currentTarget.value))
          }
        />
      );
    },
  };
});
vi.mock("mantine-datatable", () => ({
  DataTable: ({
    records,
    columns,
    sortStatus,
    onSortStatusChange,
    noRecordsText,
    rowFactory,
    onScrollToBottom,
  }: {
    records: import("@/bindings").Player[];
    columns: { accessor: string; title: string; sortable?: boolean }[];
    sortStatus: { columnAccessor: string; direction: "asc" | "desc" };
    onSortStatusChange: (value: { columnAccessor: string; direction: "asc" | "desc" }) => void;
    noRecordsText: string;
    rowFactory?: unknown;
    onScrollToBottom?: () => void;
  }) => {
    mocks.tableProps = { records, rowFactory, onScrollToBottom };
    return (
      <table>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.accessor}
                data-sortable={column.sortable || undefined}
                aria-sort={
                  sortStatus.columnAccessor === column.accessor
                    ? sortStatus.direction === "asc"
                      ? "ascending"
                      : "descending"
                    : undefined
                }
                onClick={
                  column.sortable
                    ? () =>
                        onSortStatusChange({
                          columnAccessor: column.accessor,
                          direction:
                            sortStatus.columnAccessor === column.accessor &&
                            sortStatus.direction === "asc"
                              ? "desc"
                              : "asc",
                        })
                    : undefined
                }
              >
                {column.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {records.length === 0 && (
            <tr>
              <td>{noRecordsText}</td>
            </tr>
          )}
          {records.map((record) => (
            <tr key={record.id}>
              <td>{record.game_count}</td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  },
}));
vi.mock("@/components/common/IconAction", () => ({ IconAction: () => null }));
vi.mock("./PlayerCard", () => ({
  default: ({ player }: { player: import("@/bindings").Player }) => (
    <span data-test-card>{player.name}</span>
  ),
}));
vi.mock("./GridLayout", () => ({
  default: ({
    search,
    table,
    preview,
  }: {
    search: ReactNode;
    table: ReactNode;
    preview: ReactNode;
  }) => (
    <div>
      {search}
      {table}
      <div data-test-preview>{preview}</div>
    </div>
  ),
}));

const file = { id: { id: "elo-database" }, kind: "database" } as const;
let root: Root;
let container: HTMLDivElement;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.inputs.clear();
  mocks.getPlayers.mockResolvedValue({ data: [], count: 0 });
  mocks.collectionForDatabase.mockResolvedValue(null);
  viewStore.getState().setDatabase({ file, title: "Elo fixture" } as SuccessDatabaseInfo);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  resetViewStore(viewStore);
  vi.useRealTimers();
});

describe("the selected player", () => {
  const others = Array.from({ length: 25 }, (_, index) => ({
    id: index + 1,
    name: `Schmidt, M ${index}`,
    elo: null,
    game_count: 100 - index,
  }));
  const opponent = { id: 99, name: "Schmidt, M", elo: null, game_count: 12 };
  const preview = () => container.querySelector("[data-test-preview]")!.textContent;

  async function renderSelected(id: number) {
    mocks.getPlayers.mockResolvedValue({ data: others, count: 40 });
    viewStore.getState().setPlayersSelectedPlayer(id, "Schmidt, M");
    await act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PlayerTable />
          </DatabaseViewStateContext.Provider>
        </SWRConfig>,
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(10));
  }

  test("beyond the rows of the search is read by id and shown", async () => {
    mocks.getPlayer.mockResolvedValue(opponent);
    await renderSelected(99);

    expect(mocks.getPlayer).toHaveBeenCalledExactlyOnceWith(file, 99);
    expect(preview()).toBe("Schmidt, M");
  });

  test("among the rows causes no further read", async () => {
    await renderSelected(3);

    expect(preview()).toBe("Schmidt, M 2");
    expect(mocks.getPlayer).not.toHaveBeenCalled();
  });

  test("that no longer exists shows no selection, and a failed read says so", async () => {
    mocks.getPlayer.mockResolvedValue(null);
    await renderSelected(99);
    expect(preview()).toBe("Databases.Player.NoSelection");

    mocks.getPlayer.mockRejectedValue(new Error("C:\\secret\\path diag"));
    await renderSelected(98);
    expect(preview()).toBe("Databases.LoadError.Title");
  });

  test("is not shown from an older answer once a read of him failed", async () => {
    mocks.getPlayer.mockResolvedValue(opponent);
    await renderSelected(99);
    expect(preview()).toBe("Schmidt, M");

    mocks.getPlayer.mockRejectedValue(new Error("disk"));
    await act(async () => recordDatabaseWrite([file]));
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(preview()).toBe("Databases.LoadError.Title");
  });

  test("in a database whose search index cannot be read says so", async () => {
    mocks.collectionForDatabase.mockRejectedValue(new Error("disk"));
    await renderSelected(99);

    expect(preview()).toBe("Collections.Unavailable");
    expect(mocks.getPlayer).not.toHaveBeenCalled();
  });

  test("is not shown any longer once the search index becomes unreadable", async () => {
    mocks.getPlayer.mockResolvedValue(opponent);
    await renderSelected(99);
    expect(preview()).toBe("Schmidt, M");

    const read = vi.fn().mockRejectedValue(new Error("disk"));
    mocks.collectionForDatabase.mockImplementation(read);
    // A further reader of the database has the index checked again for all of them.
    const release = registerCollectionCheck(capabilityKey(file), {
      read,
      rebuild: vi.fn(),
      receive: () => undefined,
    });
    onTestFinished(release);
    await act(async () => vi.advanceTimersByTimeAsync(10));
    expect(read).toHaveBeenCalled();
    expect(preview()).toBe("Collections.Unavailable");
  });
});

test("name search debounces rapid typing until 250 ms after the final change", async () => {
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <DatabaseViewStateContext.Provider value={viewStore}>
          <PlayerTable />
        </DatabaseViewStateContext.Provider>
      </SWRConfig>,
    ),
  );
  expect(query_players).toHaveBeenCalledOnce();
  vi.mocked(query_players).mockClear();
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Common.Search"]')!;
  expect(input).not.toBeNull();
  for (const name of ["c", "ca", "car"]) {
    await act(async () => vi.advanceTimersByTimeAsync(50));
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(input.value).toBe(name);
    expect(viewStore.getState().players.query.name).toBe(name);
    expect(query_players).not.toHaveBeenCalled();
  }
  await act(async () => vi.advanceTimersByTimeAsync(249));
  expect(query_players).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(query_players).toHaveBeenCalledExactlyOnceWith(
    file,
    expect.objectContaining({ name: "car" }),
    { signal: expect.any(AbortSignal) },
  );
});

test.each([
  ["C:\\secret\\path diag", "Databases.LoadError.Title"],
  ["Cancellation", "Databases.Player.NoPlayersFound"],
  ["private database diagnostic", "Databases.LoadError.RootPermission", "permission"],
])(
  "query failure %s renders safe empty-state copy",
  async (message, expected, rootFailure = undefined) => {
    mocks.getPlayers.mockRejectedValue(
      rootFailure
        ? normalizeError({ tag: "backend-error", category: "io", message, rootFailure })
        : new Error(message),
    );
    await act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PlayerTable />
          </DatabaseViewStateContext.Provider>
        </SWRConfig>,
      ),
    );
    expect(mocks.getPlayers).toHaveBeenCalled();
    expect(container.querySelector("tbody")?.textContent).toBe(expected);
    expect(container.textContent).not.toContain(message);
  },
);

test("max Elo preserves numeric zero and an empty max restores the omitted full band", async () => {
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <DatabaseViewStateContext.Provider value={viewStore}>
          <PlayerTable />
        </DatabaseViewStateContext.Provider>
      </SWRConfig>,
    ),
  );
  await act(async () => mocks.inputs.get("Databases.Player.MaxELO")!(0));
  await act(async () => vi.advanceTimersByTimeAsync(250));

  expect(query_players).toHaveBeenLastCalledWith(file, expect.objectContaining({ range: [0, 0] }), {
    signal: expect.any(AbortSignal),
  });
  expect(mocks.getPlayers).toHaveBeenLastCalledWith(
    file,
    expect.objectContaining({ range: [0, 0] }),
    { signal: expect.any(AbortSignal) },
  );

  await act(async () => mocks.inputs.get("Databases.Player.MaxELO")!(""));
  await act(async () => vi.advanceTimersByTimeAsync(250));

  expect(query_players).toHaveBeenLastCalledWith(
    file,
    expect.objectContaining({ range: [0, ELO_FILTER_MAX] }),
    { signal: expect.any(AbortSignal) },
  );
  expect(mocks.getPlayers).toHaveBeenLastCalledWith(
    file,
    expect.objectContaining({ range: undefined }),
    { signal: expect.any(AbortSignal) },
  );
});

test.each([1500.5, -50, 5000])(
  "an Elo bound draft of %s is not sent to the query",
  async (draft) => {
    await act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <PlayerTable />
          </DatabaseViewStateContext.Provider>
        </SWRConfig>,
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(250));
    const before = vi.mocked(query_players).mock.calls.length;
    await act(async () => mocks.inputs.get("Databases.Player.MinELO")!(draft));
    await act(async () => mocks.inputs.get("Databases.Player.MaxELO")!(draft));
    await act(async () => vi.advanceTimersByTimeAsync(250));

    expect(vi.mocked(query_players).mock.calls.length).toBe(before);
  },
);

test("headers omit ID and sortable Games requests both directions with native player counts", async () => {
  mocks.getPlayers.mockResolvedValue({
    data: [{ id: 1, name: "Player", elo: 2200, game_count: 1234 }],
    count: 1,
  });
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <DatabaseViewStateContext.Provider value={viewStore}>
          <PlayerTable />
        </DatabaseViewStateContext.Provider>
      </SWRConfig>,
    ),
  );
  expect(container.querySelector("tbody")?.textContent).toBe("1234");
  expect(Array.from(container.querySelectorAll("th"), (header) => header.textContent)).toEqual([
    "Common.Name",
    "Board.Database.Local.Elo",
    "Board.Database.Games",
  ]);
  const gamesHeader = Array.from(container.querySelectorAll("th")).find(
    (header) => header.textContent === "Board.Database.Games",
  )!;
  expect(gamesHeader.dataset.sortable).toBe("true");
  // The list opens sorted by games, most first; a click turns the order round and back. The
  // way back is the first page's cached request, so each direction was asked for at least once.
  for (const direction of ["asc", "desc"] as const) {
    await act(async () => gamesHeader.click());
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(query_players).toHaveBeenCalledWith(
      file,
      expect.objectContaining({
        options: expect.objectContaining({ sort: "games", direction, page: 1 }),
      }),
      { signal: expect.any(AbortSignal) },
    );
    expect(mocks.getPlayers).toHaveBeenCalledWith(
      file,
      expect.objectContaining({
        options: expect.objectContaining({ sort: "games", direction, page: 1 }),
      }),
      { signal: expect.any(AbortSignal) },
    );
    expect(gamesHeader.getAttribute("aria-sort")).toBe(
      direction === "asc" ? "ascending" : "descending",
    );
  }
});

test.each([
  ["Databases.Player.MinELO", "0"],
  ["Databases.Player.MaxELO", String(ELO_FILTER_MAX)],
])("%s holds a rejected or cleared draft, and blur shows the bound again", async (label, bound) => {
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <DatabaseViewStateContext.Provider value={viewStore}>
          <PlayerTable />
        </DatabaseViewStateContext.Provider>
      </SWRConfig>,
    ),
  );
  const field = () => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        field(),
        text,
      );
      field().dispatchEvent(new Event("input", { bubbles: true }));
    });
  // No range stored yet: the field shows the omitted bound.
  expect(field().value).toBe(bound);
  // The input clamps to the native query's whole-number range on blur.
  expect(field().dataset).toMatchObject({
    min: "0",
    max: String(ELO_FILTER_MAX),
    allowDecimal: "false",
  });
  // An out-of-range draft stays on screen unstored (Mantine clamps it on blur; the mock does not).
  await type("5000");
  expect(field().value).toBe("5000");
  // An emptied field drops the bound, keeps the empty draft, and shows the bound after blur.
  await type("");
  expect(field().value).toBe("");
  await act(async () => {
    field().focus();
    field().blur();
  });
  expect(field().value).toBe(bound);
});

test("switching to All issues one first-chunk request and switching back returns to paged page 1", async () => {
  viewStore.getState().setPlayersQuery({
    ...viewStore.getState().players.query,
    options: {
      ...viewStore.getState().players.query.options,
      page: 2,
      pageSize: 50,
    },
  });
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <DatabaseViewStateContext.Provider value={viewStore}>
          <PlayerTable />
        </DatabaseViewStateContext.Provider>
      </SWRConfig>,
    ),
  );
  vi.mocked(query_players).mockClear();

  const allItem = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "Common.All",
  )!;
  await act(async () => allItem.click());
  expect(query_players).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(250));

  expect(viewStore.getState().players.listMode).toBe("all");
  expect(query_players).toHaveBeenCalledTimes(1);
  expect(query_players).toHaveBeenLastCalledWith(
    file,
    expect.objectContaining({
      options: expect.objectContaining({ page: 1, pageSize: 100, skipCount: false }),
    }),
    { signal: expect.any(AbortSignal) },
  );

  vi.mocked(query_players).mockClear();
  const size25 = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "25",
  )!;
  await act(async () => size25.click());
  expect(query_players).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(viewStore.getState().players.listMode).toBe("paged");
  expect(viewStore.getState().players.query.options.page).toBe(1);
  expect(viewStore.getState().players.query.options.pageSize).toBe(25);
  expect(query_players).toHaveBeenCalledTimes(1);
  expect(query_players).toHaveBeenLastCalledWith(
    file,
    expect.objectContaining({
      options: expect.objectContaining({ page: 1, pageSize: 25, skipCount: false }),
    }),
    { signal: expect.any(AbortSignal) },
  );
});

test("held-records mode: switching from All to 25 keeps accumulated rows windowed during the debounce window", async () => {
  const makePlayers = (startId: number, length: number) =>
    Array.from({ length }, (_, index) => ({
      id: startId + index,
      name: `Player ${startId + index}`,
      elo: 2400,
      game_count: 10,
    }));
  mocks.getPlayers.mockImplementation(async (_file, query) => {
    const page = query.options?.page ?? 1;
    const size = query.options?.pageSize ?? 25;
    return {
      data: makePlayers((page - 1) * size + 1, size),
      count: query.options?.skipCount ? null : 300,
    };
  });

  viewStore.getState().setPlayersRecordsPerPage("all");
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <DatabaseViewStateContext.Provider value={viewStore}>
          <PlayerTable />
        </DatabaseViewStateContext.Provider>
      </SWRConfig>,
    ),
  );

  // Load a second 100-row chunk so 200 rows are held in memory.
  await act(async () => {
    mocks.tableProps?.onScrollToBottom?.();
  });
  expect(mocks.tableProps?.rowFactory).toBeTypeOf("function");
  expect(container.querySelectorAll("tbody tr")).toHaveLength(INITIAL_WINDOW_ROWS);

  // Switch to 25: store listMode flips immediately, but during the 250ms debounce window the held
  // 200 rows must stay windowed (bounded to INITIAL_WINDOW_ROWS, never unwindowed to 200).
  const size25 = [...container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "25",
  )!;
  await act(async () => size25.click());
  expect(viewStore.getState().players.listMode).toBe("paged");
  expect(mocks.tableProps?.rowFactory).toBeTypeOf("function");
  expect(container.querySelectorAll("tbody tr")).toHaveLength(INITIAL_WINDOW_ROWS);

  // Once debounce settles, paged mode renders all 25 rows without windowing.
  await act(async () => vi.advanceTimersByTimeAsync(250));
  expect(mocks.tableProps?.rowFactory).toBeUndefined();
  expect(container.querySelectorAll("tbody tr")).toHaveLength(25);
});

test("ignores arrow keys when Players tab is hidden", async () => {
  mocks.getPlayers.mockResolvedValue({
    data: [{ id: 1, name: "Player 1", elo: 2400, game_count: 10 }],
    count: 1,
  });
  viewStore.getState().setActiveTab("games");
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <DatabaseViewStateContext.Provider value={viewStore}>
          <PlayerTable />
        </DatabaseViewStateContext.Provider>
      </SWRConfig>,
    ),
  );
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  expect(viewStore.getState().players.selectedPlayer).toBeUndefined();
});
