import { ctrlClick, wheelClick } from "@/tests/pointer";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { DATABASE_LIST_KEY } from "@/hooks/useDatabaseList";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type {
  CrossTableGame,
  DatabaseHandle,
  GameListQuery,
  NormalizedGame,
  Event as Tournament,
} from "@/bindings";
import { recordDatabaseWrite } from "@/platform/databaseWrites";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import { INITIAL_WINDOW_ROWS } from "./useWindowedTableRows";

const mocks = vi.hoisted(() => ({
  /** Answers every game of the tournament; `nativePage` cuts the requested page out of it. */
  getTournamentGames: vi.fn(),
  getCrossTableGames: vi.fn(),
  getDbGame: vi.fn(),
  deleteDbGame: vi.fn(),
  editLinkedCollection: vi.fn(),
  notify: vi.fn(),
  createTab: vi.fn(async (_args: { gameOrigin?: { linked?: unknown } }) => "opened"),
  addRecentFile: vi.fn(),
  navigate: vi.fn(),
  generation: null as string | null,
  pending: false,
  unavailable: false,
  scrollTop: 0,
  scrollTo: vi.fn((optionsOrX?: ScrollToOptions | number, y?: number) => {
    mocks.scrollTop = typeof optionsOrX === "number" ? (y ?? 0) : (optionsOrX?.top ?? 0);
  }),
  gamesRowFactory: undefined as unknown,
  gamesHeight: undefined as string | number | undefined,
  showTournamentGames: vi.fn(() => true),
  databaseTab: "tournaments",
  tournamentsTab: "games",
}));
vi.mock("@/platform/native", async (original) => ({
  ...(await original<typeof import("@/platform/native")>()),
  platform: () => "linux",
}));
vi.mock("@/state/linkedCollections", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/linkedCollections")>();
  const { useDatabaseWriteRevision } = await import("@/platform/databaseWrites");
  return {
    ...actual,
    useDatabaseContentRevision: (file: DatabaseHandle | null | undefined) => {
      const writes = useDatabaseWriteRevision(file);
      return {
        revision: mocks.pending ? null : ([mocks.generation, writes] as const),
        unavailable: mocks.unavailable,
      };
    },
  };
});
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      deleteDbGame: mocks.deleteDbGame,
      getTournamentCrossTableGames: mocks.getCrossTableGames,
      getDbGame: mocks.getDbGame,
      editLinkedCollection: mocks.editLinkedCollection,
    },
  };
});
vi.mock("@/utils/db", async (original) => ({
  ...(await original<typeof import("@/utils/db")>()),
  query_games: async (
    database: DatabaseHandle,
    query: GameListQuery,
    options?: { signal?: AbortSignal },
  ) => nativePage(await mocks.getTournamentGames(database, query, options?.signal), query),
}));
vi.mock("@/components/files/notifyError", async (original) => ({
  ...(await original<typeof import("@/components/files/notifyError")>()),
  notifyUnlessCancelled: mocks.notify,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) => {
      if (key === "Databases.List.ShowingOf" && options) {
        return `Showing ${options.shown} of ${options.total}`;
      }
      return key;
    },
    i18n: { language: "en-US" },
  }),
}));
// The cross table has its own tests; here it shows its props and opens its last game.
vi.mock("./TournamentCrossTable", () => ({
  TournamentCrossTable: ({
    games,
    fetching,
    failure,
    resetKey,
    onOpen,
  }: {
    games: readonly CrossTableGame[];
    fetching: boolean;
    failure?: string;
    resetKey: string | number;
    onOpen: (game: CrossTableGame) => void;
  }) => (
    <button type="button" data-testid="cross-table" onClick={() => onOpen(games.at(-1)!)}>
      {JSON.stringify({ games: games.length, fetching, failure, resetKey })}
    </button>
  ),
}));
vi.mock("zustand", async (original) => ({
  ...(await original<typeof import("zustand")>()),
  useStore: (_store: unknown, selector: (state: unknown) => unknown) =>
    selector({
      database: { title: "Club games" },
      activeTab: mocks.databaseTab,
      tournaments: { activeTab: mocks.tournamentsTab },
      setTournamentsActiveTab: vi.fn(),
      showTournamentGames: mocks.showTournamentGames,
    }),
}));
vi.mock("jotai", async (original) => ({
  ...(await original<typeof import("jotai")>()),
  useAtom: () => [[], vi.fn()],
  useSetAtom: () => mocks.addRecentFile,
  useStore: () => ({ get: vi.fn() }),
}));
vi.mock("@/state/atoms", () => ({
  activeTabAtom: {},
  tabsAtom: {},
  addRecentFileAtom: {},
  closingTabsAtom: {},
  initializeWorkspace: vi.fn(),
  reclaimTabLocalState: vi.fn(),
  updateTabById: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("lucide-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("lucide-react")>()),
  ChevronsUpDown: () => null,
  Eye: () => null,
}));
// Keep the table boundary interactive and render the records supplied by TournamentCard.
vi.mock("mantine-datatable", () => ({
  DataTable: <Record extends { id?: number; white?: string }>({
    records,
    columns,
    onSortStatusChange,
    onScrollToBottom,
    scrollViewportRef,
    rowFactory,
    height,
    onRowClick,
    customRowAttributes,
    rowClassName,
    noRecordsText,
  }: {
    records: Record[];
    columns?: { accessor: string; render?: (game: Record) => ReactNode }[];
    onSortStatusChange: (sort: { columnAccessor: string; direction: "asc" | "desc" }) => void;
    onScrollToBottom?: () => void;
    scrollViewportRef?: { current: HTMLDivElement | null };
    rowFactory?: unknown;
    height?: string | number;
    onRowClick?: (row: { record: Record; event: React.MouseEvent }) => void;
    customRowAttributes?: (record: Record) => object;
    rowClassName?: (record: Record) => string;
    noRecordsText?: string;
  }) => {
    mocks.gamesRowFactory = rowFactory;
    mocks.gamesHeight = height;
    return (
      <div
        ref={(node) => {
          if (scrollViewportRef) {
            scrollViewportRef.current = node;
            if (node) {
              Object.defineProperty(node, "scrollTop", {
                configurable: true,
                get: () => mocks.scrollTop,
                set: (value: number) => {
                  mocks.scrollTop = value;
                },
              });
              node.scrollTo = mocks.scrollTo as typeof node.scrollTo;
            }
          }
        }}
      >
        {records.length === 0 && <p data-testid="no-games">{noRecordsText}</p>}
        <table data-testid="games">
          <tbody>
            {records.map((game) => (
              <tr
                key={game.id}
                {...customRowAttributes?.(game)}
                className={rowClassName?.(game)}
                onClick={(event) => onRowClick?.({ record: game, event })}
              >
                <td>{columns?.find((column) => column.accessor === "actions")?.render?.(game)}</td>
                <td>{game.white}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <button type="button" onClick={() => onScrollToBottom?.()}>
          Scroll to bottom
        </button>
        <button
          type="button"
          onClick={() => onSortStatusChange({ columnAccessor: "ply_count", direction: "desc" })}
        >
          Sort plies descending
        </button>
        <button
          type="button"
          onClick={() => onSortStatusChange({ columnAccessor: "round", direction: "asc" })}
        >
          Sort round ascending
        </button>
        <button
          type="button"
          onClick={() => onSortStatusChange({ columnAccessor: "round", direction: "desc" })}
        >
          Sort round descending
        </button>
      </div>
    );
  },
}));
vi.mock("@/components/common/IconAction", () => ({
  IconAction: ({
    label,
    onClick,
    disabled,
  }: {
    label: string;
    onClick?: () => void;
    disabled?: boolean;
  }) => <button type="button" aria-label={label} disabled={disabled} onClick={onClick} />,
}));
vi.mock("@/components/common/ConfirmModal", () => ({
  default: ({
    title,
    opened,
    onClose,
    onConfirm,
  }: {
    title: string;
    opened: boolean;
    onClose: () => void;
    onConfirm: () => Promise<void> | void;
  }) =>
    opened ? (
      <div role="dialog" aria-label={title}>
        <button type="button" onClick={() => void onConfirm()}>
          Confirm delete
        </button>
        <button type="button" onClick={onClose}>
          Cancel delete
        </button>
      </div>
    ) : null,
}));
vi.mock("./EditGameDataModal", () => ({
  EditGameDataModal: ({
    target,
    onClose,
  }: {
    target: { gameId: number } | null;
    onClose: () => void;
  }) =>
    target ? (
      <div data-testid="edit-game-data">
        {target.gameId}
        <button type="button" onClick={onClose}>
          Close edit
        </button>
      </div>
    ) : null,
}));
vi.mock("@/utils/tabs", async (original) => ({
  ...(await original<typeof import("@/utils/tabs")>()),
  createTab: mocks.createTab,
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
    Group: Wrapper,
    Loader: () => null,
    Menu,
    Pagination: ({
      value,
      total,
      onChange,
    }: {
      value: number;
      total: number;
      onChange: (page: number) => void;
    }) => (
      <div>
        <output data-testid="pagination">{`Page ${value} of ${total}`}</output>
        <button type="button" disabled={value >= total} onClick={() => onChange(value + 1)}>
          Next page
        </button>
      </div>
    ),
    Paper: Wrapper,
    Stack: Wrapper,
    Text: ({ children }: { children: ReactNode }) => <span>{children}</span>,
    useMantineTheme: () => ({ primaryColor: "blue" }),
    Tabs: Object.assign(Wrapper, {
      List: Wrapper,
      Tab: Wrapper,
      Panel: Wrapper,
    }),
  };
});

import TournamentCard from "./TournamentCard";

/** The page the native list answers: sorted, equal games by game number, with the whole count. */
function nativePage({ data }: { data: readonly NormalizedGame[] }, { options }: GameListQuery) {
  const { sort, direction, page, pageSize, skipCount } = options!;
  const sign = direction === "asc" ? 1 : -1;
  const sortKey = (game: NormalizedGame) =>
    sort === "plyCount"
      ? (game.ply_count ?? 0)
      : ((sort === "date" ? game.date : game.round) ?? "");
  const rows = [...data].sort((left, right) => {
    const [a, b] = [sortKey(left), sortKey(right)];
    return sign * (a < b ? -1 : a > b ? 1 : 0) || left.id - right.id;
  });
  return {
    data: rows.slice((page! - 1) * pageSize!, page! * pageSize!),
    count: skipCount ? null : rows.length,
  };
}

const tournament = {
  id: 7,
  name: "Candidates",
  start_date: null,
  end_date: null,
  site: null,
  player_count: 0,
  game_count: 0,
  avg_elo: null,
  year: 2024,
} satisfies Tournament;
const file = (id: string): DatabaseHandle => ({ id: { id }, kind: "database" });
let root: Root;
let container: HTMLDivElement;
const cache = new Map();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  cache.clear();
  vi.clearAllMocks();
  mocks.generation = null;
  mocks.pending = false;
  mocks.unavailable = false;
  mocks.scrollTop = 0;
  mocks.databaseTab = "tournaments";
  mocks.tournamentsTab = "games";
  mocks.getCrossTableGames.mockResolvedValue([]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function render(database: DatabaseHandle) {
  await act(async () =>
    root.render(
      <SWRConfig value={{ provider: () => cache }}>
        <DatabaseViewStateContext.Provider value={{} as never}>
          <TournamentCard tournament={tournament} file={database} />
        </DatabaseViewStateContext.Provider>
      </SWRConfig>,
    ),
  );
}

test("file replacement and unmount cancel the exact TournamentCard native request", async () => {
  const signals: AbortSignal[] = [];
  mocks.getTournamentGames.mockImplementation(
    (_file: unknown, _id: unknown, signal: AbortSignal) =>
      new Promise((_resolve, reject) => {
        signals.push(signal);
        signal.addEventListener(
          "abort",
          () => reject(new DOMException("Cancellation", "AbortError")),
          { once: true },
        );
      }),
  );
  await render(file("first"));
  await vi.waitFor(() => expect(signals).toHaveLength(1));
  await render(file("second"));
  await vi.waitFor(() => expect(signals).toHaveLength(2));
  expect(signals[0].aborted).toBe(true);
  expect(signals[1].aborted).toBe(false);
  await act(async () => root.render(null));
  await vi.waitFor(() => expect(signals[1].aborted).toBe(true));
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("Show in game list opens the Games tab on this tournament", async () => {
  mocks.getTournamentGames.mockResolvedValue({ data: [], count: 0 });
  await render(file("db"));
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === "Databases.Tournament.ShowInGameList",
  )!;
  await act(async () => button.click());
  expect(mocks.showTournamentGames).toHaveBeenCalledExactlyOnceWith(tournament.id);
});

test("TournamentCard shows a genuine lookup failure and reads again on Retry", async () => {
  mocks.getTournamentGames.mockRejectedValueOnce(new Error("tournament lookup failed"));
  await render(file("failed"));
  await vi.waitFor(() => expect(failureShown()).toBe(true));
  // In the table as well as in the footer, which offers Retry: no "no games found".
  expect(container.querySelector('[data-testid="no-games"]')?.textContent).toBe(
    "Databases.LoadError.Title",
  );
  expect(mocks.notify).not.toHaveBeenCalled();
  mocks.getTournamentGames.mockResolvedValue({ data: games(3) });
  await click("Common.Retry");
  await vi.waitFor(() => expectPage(1, 25, ids(1, 3), 3));
  expect(failureShown()).toBe(false);
});

test("a hidden card reads nothing, and reads what the write changed once it is shown", async () => {
  mocks.databaseTab = "games";
  mocks.getTournamentGames.mockResolvedValue({ data: games(3) });
  const database = file("hidden");
  await render(database);
  await act(async () => recordDatabaseWrite([database]));
  expect(mocks.getTournamentGames).not.toHaveBeenCalled();
  expect(mocks.getCrossTableGames).not.toHaveBeenCalled();

  mocks.databaseTab = "tournaments";
  await render(database);
  await vi.waitFor(() => expectPage(1, 25, ids(1, 3), 3));
  expect(mocks.getTournamentGames).toHaveBeenCalledOnce();

  // Hidden and shown again without a write: the loaded page is still the current one.
  mocks.databaseTab = "games";
  await render(database);
  mocks.databaseTab = "tournaments";
  await render(database);
  expectPage(1, 25, ids(1, 3), 3);
  expect(mocks.getTournamentGames).toHaveBeenCalledOnce();

  mocks.databaseTab = "games";
  await render(database);
  await act(async () => recordDatabaseWrite([database]));
  expect(mocks.getTournamentGames).toHaveBeenCalledOnce();
  mocks.databaseTab = "tournaments";
  await render(database);
  await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledTimes(2));
});

test("selecting a tournament asks for one page, and another page for that page", async () => {
  await renderGames();
  expect(mocks.getTournamentGames).toHaveBeenCalledExactlyOnceWith(
    file("pagination"),
    {
      tournamentId: tournament.id,
      blanksLast: true,
      options: { sort: "date", direction: "asc", page: 1, pageSize: 25, skipCount: false },
    },
    expect.any(AbortSignal),
  );
  await click("Next page");
  await vi.waitFor(() => expectPage(2, 25, ids(26, 50)));
  expect(mocks.getTournamentGames).toHaveBeenCalledTimes(2);
  expect(mocks.getTournamentGames.mock.lastCall?.[1].options).toMatchObject({
    page: 2,
    pageSize: 25,
  });
});

test("TournamentCard omits the All-mode count line while games are unloaded or failed", async () => {
  // Pending read: no count line in All mode.
  mocks.getTournamentGames.mockReturnValue(new Promise(() => {}));
  await render(file("pending-all"));
  await click("Common.All");
  expect(container.textContent).not.toContain("Showing ");

  // Failed read: shows the failure and omits "Showing 0 of 0".
  mocks.getTournamentGames.mockRejectedValue(new Error("tournament fetch failed"));
  await render(file("failed-all"));
  await vi.waitFor(() => expect(failureShown()).toBe(true));
  expect(container.textContent).not.toContain("Showing ");

  // Successful empty fetch: count is genuinely 0 -> shows "Showing 0 of 0".
  mocks.getTournamentGames.mockResolvedValue({ data: [] });
  await render(file("empty-all"));
  await vi.waitFor(() => expect(container.textContent).toContain("Showing 0 of 0"));
});

test("TournamentCard omits the All-mode count line when a refresh fails over loaded games", async () => {
  const loaded = Array.from({ length: 3 }, (_, index) => ({
    id: index + 1,
    white: "White",
    white_id: 1,
    white_elo: null,
    black: "Black",
    black_id: 2,
    black_elo: null,
    date: "2026-01-01",
    ply_count: index + 1,
    result: "1-0",
    event: "Candidates",
    event_id: tournament.id,
    site: "Test",
    site_id: 1,
    fen: "",
    moves: "",
  }));
  mocks.getTournamentGames.mockResolvedValue({ data: loaded });
  await render(file("stale-all"));
  await click("Common.All");
  await vi.waitFor(() => expect(container.textContent).toContain("Showing 3 of 3"));

  // The rows of before the write are gone with the failed read; the footer must not count them.
  mocks.getTournamentGames.mockRejectedValueOnce(new Error("tournament refresh failed"));
  await act(async () => recordDatabaseWrite([file("stale-all")]));
  await vi.waitFor(() => expect(failureShown()).toBe(true));
  expect(container.textContent).not.toContain("Showing ");
});

test("a linked collection generation change refetches games and a pending lookup does not fetch", async () => {
  const database = file("tournament-generation");
  mocks.pending = true;
  mocks.getTournamentGames.mockResolvedValue({ data: games(1) });
  await render(database);
  expect(mocks.getTournamentGames).not.toHaveBeenCalled();

  mocks.pending = false;
  mocks.generation = "g1";
  mocks.getTournamentGames.mockResolvedValue({ data: [{ ...games(1)[0], white: "Gen One" }] });
  await render(database);
  await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(container.textContent).toContain("Gen One"));

  mocks.generation = "g2";
  mocks.getTournamentGames.mockResolvedValue({ data: [{ ...games(1)[0], white: "Gen Two" }] });
  await render(database);
  await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(container.textContent).toContain("Gen Two"));
  expect(container.textContent).not.toContain("Gen One");
});

test("an unavailable collection does not fetch tournament games", async () => {
  mocks.unavailable = true;
  mocks.generation = "g1";
  mocks.getTournamentGames.mockResolvedValue({ data: games(1) });
  await render(file("unavailable"));
  expect(mocks.getTournamentGames).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Collections.Unavailable");
});

test("a write to the tournament database refetches games and a write to another database does not", async () => {
  mocks.getTournamentGames.mockResolvedValue({ data: games(3) });
  await render(file("tournament-write"));
  await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledOnce());

  await act(async () => {
    recordDatabaseWrite([file("unrelated-tournament-db")]);
  });
  expect(mocks.getTournamentGames).toHaveBeenCalledOnce();

  await act(async () => {
    recordDatabaseWrite([file("tournament-write")]);
  });
  await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledTimes(2));
});

function games(count = 60): NormalizedGame[] {
  return Array.from({ length: count }, (_, index): NormalizedGame => {
    const id = index + 1;
    return {
      id,
      white: `White ${id}`,
      white_id: id,
      black: `Black ${id}`,
      black_id: id + 100,
      date: new Date(Date.UTC(2026, 0, id)).toISOString().slice(0, 10).replaceAll("-", "."),
      ply_count: id,
      result: "1-0",
      event: "Candidates",
      event_id: tournament.id,
      site: "Test",
      site_id: 1,
      fen: "",
      moves: "",
      stamp: `stamp ${id}`,
    };
  }).reverse();
}

const failureShown = () => container.textContent!.includes("Databases.LoadError.Title");

async function click(label: string) {
  const button = Array.from(container.querySelectorAll("button")).find(
    (element) => element.textContent === label,
  );
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

function expectPage(page: number, size: number, ids: number[], total = 60) {
  expect(
    Array.from(
      container.querySelectorAll('[data-testid="games"] tbody tr'),
      (row) => row.textContent,
    ),
  ).toEqual(ids.map((id) => `White ${id}`));
  const totalPages = Math.max(1, Math.ceil(total / size));
  expect(container.querySelector('[data-testid="pagination"]')?.textContent ?? null).toBe(
    total > 0 ? `Page ${page} of ${totalPages}` : null,
  );
}

const ids = (start: number, end: number) =>
  Array.from({ length: end - start + 1 }, (_, index) => start + index);

async function renderGames() {
  mocks.getTournamentGames.mockResolvedValue({ data: games() });
  await render(file("pagination"));
  await vi.waitFor(() => expectPage(1, 25, ids(1, 25)));
}

const crossTableGame = (id: number): CrossTableGame => ({
  id,
  white: `White ${id}`,
  white_id: id,
  white_elo: null,
  black: `Black ${id}`,
  black_id: id + 100,
  black_elo: null,
  date: null,
  round: null,
  result: "1-0",
});

test("the cross table reads every game of the tournament only while it is shown, and opens one", async () => {
  const crossTable = () =>
    container.querySelector<HTMLButtonElement>('[data-testid="cross-table"]')!;
  const shown = () => JSON.parse(crossTable().textContent!);
  const database = file("pagination");
  mocks.getCrossTableGames.mockResolvedValue(ids(1, 60).map(crossTableGame));
  mocks.pending = true;
  await render(database);
  expect(shown()).toEqual({ games: 0, fetching: true, resetKey: tournament.id });
  mocks.pending = false;
  await renderGames();
  expect(mocks.getCrossTableGames).not.toHaveBeenCalled();

  mocks.tournamentsTab = "leaderboard";
  await render(database);
  await vi.waitFor(() =>
    expect(shown()).toEqual({ games: 60, fetching: false, resetKey: tournament.id }),
  );
  expect(mocks.getCrossTableGames).toHaveBeenCalledExactlyOnceWith(database, tournament.id, {
    signal: expect.any(AbortSignal),
  });
  // The games list is hidden now: a write re-reads the cross table alone.
  await act(async () => recordDatabaseWrite([database]));
  await vi.waitFor(() => expect(mocks.getCrossTableGames).toHaveBeenCalledTimes(2));
  expect(mocks.getTournamentGames).toHaveBeenCalledOnce();

  const [stored] = games(60);
  mocks.getDbGame.mockResolvedValue({ kind: "found", game: stored });
  await act(async () => crossTable().click());
  await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalledOnce());
  expect(mocks.getDbGame).toHaveBeenCalledExactlyOnceWith(database, 60, null);
  expect(mocks.createTab.mock.calls[0][0].gameOrigin).toMatchObject({ gameId: 60 });
});

test("a cross-table game that is gone is reported and opens no tab", async () => {
  mocks.tournamentsTab = "leaderboard";
  mocks.getCrossTableGames.mockResolvedValue([crossTableGame(5)]);
  mocks.getDbGame.mockResolvedValue({ kind: "missing" });
  await render(file("cross-gone"));
  const crossTable = container.querySelector<HTMLButtonElement>('[data-testid="cross-table"]')!;
  await vi.waitFor(() => expect(crossTable.textContent).toContain('"games":1'));
  await act(async () => crossTable.click());
  await vi.waitFor(() =>
    expect(mocks.notify).toHaveBeenCalledWith(
      "Common.Error",
      expect.objectContaining({ category: "not-found" }),
    ),
  );
  expect(mocks.createTab).not.toHaveBeenCalled();
});

const crossTableShown = () =>
  JSON.parse(container.querySelector('[data-testid="cross-table"]')!.textContent!);

test("a hidden cross table reads nothing and aborts its read, whichever tab hides it", async () => {
  mocks.tournamentsTab = "leaderboard";
  mocks.databaseTab = "games";
  const database = file("cross-hidden");
  await render(database);
  await act(async () => recordDatabaseWrite([database]));
  expect(mocks.getCrossTableGames).not.toHaveBeenCalled();

  // Its own sub-tab hides it as well.
  mocks.databaseTab = "tournaments";
  mocks.tournamentsTab = "games";
  mocks.getTournamentGames.mockResolvedValue({ data: [] });
  await render(database);
  await act(async () => recordDatabaseWrite([database]));
  expect(mocks.getCrossTableGames).not.toHaveBeenCalled();
  mocks.tournamentsTab = "leaderboard";
  mocks.getTournamentGames.mockClear();

  const signals: AbortSignal[] = [];
  mocks.getCrossTableGames.mockImplementation(
    (_file: unknown, _id: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        signals.push(signal);
        signal.addEventListener("abort", () =>
          reject(new DOMException("Cancellation", "AbortError")),
        );
      }),
  );
  mocks.pending = true;
  await render(database);
  // Shown, but the database's content is not known yet.
  expect(signals).toHaveLength(0);
  mocks.pending = false;
  await render(database);
  await vi.waitFor(() => expect(signals).toHaveLength(1));
  mocks.databaseTab = "games";
  await render(database);
  await vi.waitFor(() => expect(signals[0].aborted).toBe(true));
  expect(crossTableShown().failure).toBeUndefined();
  expect(mocks.getTournamentGames).not.toHaveBeenCalled();
});

test("the cross table keeps its games while a write's re-read runs and shows a failed one", async () => {
  mocks.tournamentsTab = "leaderboard";
  mocks.getCrossTableGames.mockResolvedValue(ids(1, 6).map(crossTableGame));
  const database = file("cross-reread");
  await render(database);
  await vi.waitFor(() => expect(crossTableShown().games).toBe(6));

  let fail!: (cause: Error) => void;
  mocks.getCrossTableGames.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
  await act(async () => recordDatabaseWrite([database]));
  await vi.waitFor(() => expect(mocks.getCrossTableGames).toHaveBeenCalledTimes(2));
  expect(crossTableShown()).toMatchObject({ games: 6, fetching: true });
  await act(async () => fail(new Error("cross table failed")));
  expect(crossTableShown()).toMatchObject({ games: 0, failure: "Databases.LoadError.Title" });
  expect(mocks.notify).not.toHaveBeenCalled();
});

test("another database's cross table never shows the last one's games", async () => {
  mocks.tournamentsTab = "leaderboard";
  mocks.getCrossTableGames.mockResolvedValue(ids(1, 6).map(crossTableGame));
  await render(file("cross-first"));
  await vi.waitFor(() => expect(crossTableShown().games).toBe(6));
  mocks.getCrossTableGames.mockReturnValue(new Promise(() => {}));
  await render(file("cross-other"));
  expect(crossTableShown()).toMatchObject({ games: 0, fetching: true });
});

test("page size 10 displays games 11–20 on the second page", async () => {
  await renderGames();
  await click("10");
  await click("Next page");
  expectPage(2, 10, ids(11, 20));
});

test("page size 50 displays 50 games and the remaining games on page two", async () => {
  await renderGames();
  await click("50");
  expectPage(1, 50, ids(1, 50));
  await click("Next page");
  expectPage(2, 50, ids(51, 60));
});

test("changing page size on a later page resets the paginator and displayed records", async () => {
  await renderGames();
  await click("Next page");
  await click("Next page");
  expectPage(3, 25, ids(51, 60));
  await click("50");
  expectPage(1, 50, ids(1, 50));
  await click("Next page");
  await click("10");
  expectPage(1, 10, ids(1, 10));
});

test("sorting orders the games before selecting the displayed page", async () => {
  await renderGames();
  await click("10");
  await click("Next page");
  await click("Sort plies descending");
  expectPage(2, 10, ids(41, 50).reverse());
});

test("All mode passes bounded height and windowed rows/rowFactory and scrolls to top on mode change", async () => {
  await renderGames();
  expect(mocks.gamesRowFactory).toBeUndefined();
  expect(mocks.gamesHeight).toBeUndefined();
  mocks.scrollTop = 500;

  await click("Common.All");
  await vi.waitFor(() => expect(container.textContent).toContain("Showing 60 of 60"));
  expect(mocks.scrollTop).toBe(0);
  expect(gameRows()[0]?.textContent).toBe("White 1");
  expect(mocks.gamesHeight).toBe("100%");
  expect(mocks.gamesRowFactory).toBeTypeOf("function");
  expect(gameRows()).toHaveLength(INITIAL_WINDOW_ROWS);
  expect(container.textContent).not.toContain("Databases.List.BoundReached");

  mocks.scrollTop = 500;
  await click("25");
  expect(mocks.scrollTop).toBe(0);
  expect(mocks.gamesHeight).toBeUndefined();
  expect(mocks.gamesRowFactory).toBeUndefined();
  expectPage(1, 25, ids(1, 25));
});

test("All mode loads further games at the end of the list and keeps them through a write", async () => {
  const database = file("all-chunks");
  mocks.getTournamentGames.mockResolvedValue({ data: games(250) });
  await render(database);
  await click("Common.All");
  await vi.waitFor(() => expect(container.textContent).toContain("Showing 100 of 250"));
  await click("Scroll to bottom");
  await vi.waitFor(() => expect(container.textContent).toContain("Showing 200 of 250"));
  mocks.scrollTop = 5_000;

  // The rows stay until as many are loaded again, so the list never shrinks under the reader.
  const shown = new Set<string | undefined>();
  const observer = new MutationObserver(() =>
    shown.add(/Showing \d+ of \d+/.exec(container.textContent!)?.[0]),
  );
  observer.observe(container, { childList: true, characterData: true, subtree: true });
  mocks.getTournamentGames.mockClear();
  mocks.getTournamentGames.mockResolvedValue({ data: games(249) });
  await act(async () => recordDatabaseWrite([database]));
  await vi.waitFor(() => expect(container.textContent).toContain("Showing 200 of 249"));
  observer.disconnect();
  expect([...shown]).toEqual(["Showing 200 of 249"]);
  expect(mocks.getTournamentGames).toHaveBeenCalledTimes(2);
  expect(mocks.scrollTop).toBe(5_000);
});

test("changing sort in TournamentCard resets the game list scroll viewport to the top", async () => {
  await renderGames();
  await click("Common.All");
  mocks.scrollTop = 500;
  mocks.scrollTo.mockClear();

  await click("Sort plies descending");
  expect(mocks.scrollTop).toBe(0);
  expect(container.querySelector('[data-testid="games"] tbody tr')?.textContent).toBe("White 60");
});

test.each([
  { button: "Sort plies descending", sort: "plyCount", direction: "desc" },
  { button: "Sort round ascending", sort: "round", direction: "asc" },
  { button: "Sort round descending", sort: "round", direction: "desc" },
])(
  "$button asks the native list for that order with blanks last",
  async ({ button, sort, direction }) => {
    await renderGames();
    await click(button);
    await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledTimes(2));
    expect(mocks.getTournamentGames.mock.lastCall?.[1]).toMatchObject({
      blanksLast: true,
      options: { sort, direction, page: 1 },
    });
  },
);

test.each([
  { count: 40, page: 2, displayed: ids(26, 40) },
  { count: 0, page: 1, displayed: [] },
])(
  "a result count of $count clamps the page and displayed records",
  async ({ count, page, displayed }) => {
    await renderGames();
    await click("Next page");
    await click("Next page");
    expectPage(3, 25, ids(51, 60));
    mocks.getTournamentGames.mockResolvedValue({ data: games(count) });
    await act(async () => recordDatabaseWrite([file("pagination")]));
    await vi.waitFor(() => expectPage(page, 25, displayed, count));
  },
);

const locator = {
  collection: "22222222-2222-4222-8222-222222222222",
  generation: "source-generation",
  ordinal: 4,
  stamp: "a".repeat(64),
};

function tournamentGame(linked?: NormalizedGame["linked"]): NormalizedGame {
  return {
    stamp: "b".repeat(64),
    id: 11,
    white: "White 11",
    white_id: 11,
    black: "Black 111",
    black_id: 111,
    date: "2026-01-11",
    ply_count: 11,
    result: "1-0",
    event: "Candidates",
    event_id: tournament.id,
    site: "Test",
    site_id: 1,
    fen: "",
    moves: "1. e4 e5 1-0",
    ...(linked ? { linked } : {}),
  };
}

async function openTournamentGame(game: NormalizedGame) {
  const database = file("tournament-open");
  mocks.getTournamentGames.mockResolvedValue({ data: [game] });
  // Recent records the title the database listing holds for this handle.
  cache.set(DATABASE_LIST_KEY, {
    data: { databases: [{ type: "success", file: database, title: "Candidates database" }] },
  });
  await render(database);
  await vi.waitFor(() =>
    expect(container.querySelector('[aria-label="Common.Open"]')).not.toBeNull(),
  );
  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Common.Open"]')!.click(),
  );
  await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalled());
  return database;
}

test("opening a linked tournament game carries the qualified locator through the shared seed", async () => {
  const game = tournamentGame(locator);
  const database = await openTournamentGame(game);
  expect(mocks.addRecentFile).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      kind: "database",
      database,
      gameId: game.id,
      databaseTitle: "Candidates database",
      linked: expect.objectContaining({ locator }),
    }),
  );
  expect(mocks.createTab).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      tab: { name: "White 11 - Black 111", type: "analysis" },
      pgn: game.moves,
      headers: game,
      gameOrigin: {
        kind: "database",
        database,
        gameId: game.id,
        linked: locator,
      },
    }),
  );
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
});

test("opening a standalone tournament game keeps an ordinary database origin", async () => {
  const game = tournamentGame();
  const database = await openTournamentGame(game);
  expect(mocks.createTab).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      tab: { name: "White 11 - Black 111", type: "analysis" },
      pgn: game.moves,
      headers: game,
      gameOrigin: expect.objectContaining({
        kind: "database",
        database,
        gameId: game.id,
      }),
    }),
  );
  expect(mocks.createTab.mock.calls[0]?.[0].gameOrigin?.linked ?? null).toBeNull();
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
});

test("a pending tournament open ignores a second Open click", async () => {
  mocks.createTab.mockReturnValueOnce(new Promise(() => {}));
  mocks.getTournamentGames.mockResolvedValue({ data: games(2) });
  await render(file("tournament-open-lock"));
  await vi.waitFor(() =>
    expect(container.querySelectorAll('[aria-label="Common.Open"]')).toHaveLength(2),
  );
  const [first, second] = container.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Common.Open"]',
  );
  await act(async () => {
    first.click();
    second.click();
  });
  expect(mocks.createTab).toHaveBeenCalledTimes(1);
});

const gameRows = () =>
  Array.from(container.querySelectorAll<HTMLTableRowElement>('[data-testid="games"] tbody tr'));
const editTarget = () =>
  container.querySelector('[data-testid="edit-game-data"]')?.firstChild?.textContent ?? null;

function key(target: EventTarget, name: string) {
  const event = new KeyboardEvent("keydown", {
    key: name,
    code: name,
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

async function renderThreeGames(data: NormalizedGame[] = games(3)) {
  mocks.getTournamentGames.mockResolvedValue({ data });
  await render(file("tournament-rows"));
  await vi.waitFor(() => expect(gameRows()).toHaveLength(data.length));
}

test("a row click selects the game, and Enter or a double-click on a row opens it", async () => {
  await renderThreeGames();
  await act(async () => gameRows()[1].click());
  expect(gameRows().map((row) => row.getAttribute("aria-selected"))).toEqual([
    "false",
    "true",
    "false",
  ]);

  key(gameRows()[1], "Enter");
  await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalledOnce());
  expect(mocks.createTab.mock.calls[0]?.[0]).toMatchObject({ headers: { id: 2 } });
});

test("Ctrl+click opens a row in the background once, and a row's Edit button only edits", async () => {
  await renderThreeGames();
  const [, edit] = gameRows()[1].querySelectorAll("button");
  await ctrlClick(edit);
  // An open would reach `createTab` only after its lookups.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
  expect(mocks.createTab).not.toHaveBeenCalled();
  await wheelClick(gameRows()[1]);
  await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalledTimes(1));
  await ctrlClick(gameRows()[1]);
  await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalledTimes(2));
  const [open] = gameRows()[1].querySelectorAll("button");
  await ctrlClick(open);
  await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalledTimes(3));
  for (const [args] of mocks.createTab.mock.calls)
    expect(args).toMatchObject({ headers: { id: 2 }, background: true });
});

test("a double-click on a tournament game row opens that game", async () => {
  await renderThreeGames();
  await act(async () => {
    gameRows()[2].dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  await vi.waitFor(() => expect(mocks.createTab).toHaveBeenCalledOnce());
  expect(mocks.createTab.mock.calls[0]?.[0]).toMatchObject({ headers: { id: 3 } });
});

test("arrow keys on a focused row step through the games, move focus, and mark the key handled", async () => {
  await renderThreeGames();
  act(() => gameRows()[0].focus());

  const down = key(gameRows()[0], "ArrowDown");
  expect(down.defaultPrevented).toBe(true);
  expect(gameRows()[1].getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(gameRows()[1]);

  key(gameRows()[1], "ArrowDown");
  expect(gameRows()[2].getAttribute("aria-selected")).toBe("true");
  // At the last row the selection stays, and the key is still handled here so the tournament
  // list on the left does not step instead.
  const edge = key(gameRows()[2], "ArrowDown");
  expect(edge.defaultPrevented).toBe(true);
  expect(gameRows()[2].getAttribute("aria-selected")).toBe("true");

  key(gameRows()[2], "ArrowUp");
  expect(gameRows()[1].getAttribute("aria-selected")).toBe("true");
});

test("the pencil and F2 open Edit game data for the selected game while its list is on screen", async () => {
  await renderThreeGames();
  // No selection: F2 does nothing.
  key(document.body, "F2");
  expect(editTarget()).toBeNull();

  const pencils = container.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Databases.Game.EditData"]',
  );
  await act(async () => pencils[2].click());
  expect(editTarget()).toBe("3");
  await click("Close edit");
  expect(editTarget()).toBeNull();

  // F2 pressed on the focused row reaches the hotkey: the row's own key handler leaves it alone.
  await act(async () => gameRows()[0].click());
  act(() => gameRows()[0].focus());
  const f2 = key(gameRows()[0], "F2");
  expect(f2.defaultPrevented).toBe(true);
  expect(editTarget()).toBe("1");
  await click("Close edit");

  // Cross table sub-tab, or another database tab: the hidden list ignores F2.
  mocks.tournamentsTab = "leaderboard";
  await render(file("tournament-rows"));
  key(document.body, "F2");
  expect(editTarget()).toBeNull();
  mocks.tournamentsTab = "games";
  mocks.databaseTab = "games";
  await render(file("tournament-rows"));
  key(document.body, "F2");
  expect(editTarget()).toBeNull();
});

test("a linked tournament game cannot be edited from the pencil or F2", async () => {
  await renderThreeGames([tournamentGame(locator)]);
  const pencil = container.querySelector<HTMLButtonElement>(
    '[aria-label="Databases.Game.EditLinkedDisabled"]',
  );
  expect(pencil?.disabled).toBe(true);
  await act(async () => gameRows()[0].click());
  key(document.body, "F2");
  expect(editTarget()).toBeNull();
});

test("in All mode an arrow step past the rendered window scrolls the next game into view", async () => {
  await renderGames();
  await click("Common.All");
  expect(gameRows()).toHaveLength(INITIAL_WINDOW_ROWS);
  const last = gameRows()[INITIAL_WINDOW_ROWS - 1];
  act(() => last.focus());
  mocks.scrollTo.mockClear();

  // Only the step's scrollToIndex scrolls on this key (jsdom gives the viewport no size, so the
  // offset itself is not meaningful here).
  key(last, "ArrowDown");
  expect(mocks.scrollTo).toHaveBeenCalled();
});

function selectedRowText() {
  return container.querySelector('[data-testid="games"] tr[aria-selected="true"]')?.textContent;
}

async function deleteRow(id: number) {
  const row = container.querySelector(`[data-tournament-game-id="${id}"]`)!;
  const button = row.querySelector<HTMLButtonElement>('[aria-label="Databases.Game.Delete"]')!;
  await act(async () => button.click());
  await click("Confirm delete");
}

/** The native delete removes the game and, as the command facade does, records the write. */
function deleteFromNative(all: NormalizedGame[]) {
  let current = all;
  mocks.getTournamentGames.mockImplementation(async () => ({ data: current }));
  mocks.deleteDbGame.mockImplementation(async (database: DatabaseHandle, id: number) => {
    current = current.filter((game) => game.id !== id);
    recordDatabaseWrite([database]);
  });
}

test.each([
  { deleted: 30, selected: 29, page: 2 },
  { deleted: 26, selected: 25, page: 1 },
  { deleted: 1, selected: 2, page: 1 },
])(
  "deleting game $deleted selects game $selected and shows page $page",
  async ({ deleted, selected, page }) => {
    deleteFromNative(games());
    await render(file("pagination"));
    await vi.waitFor(() => expectPage(1, 25, ids(1, 25)));
    if (deleted > 25) await click("Next page");
    await deleteRow(deleted);
    expect(mocks.deleteDbGame).toHaveBeenCalledExactlyOnceWith(
      file("pagination"),
      deleted,
      `stamp ${deleted}`,
    );
    const remaining = ids(1, 60).filter((id) => id !== deleted);
    await vi.waitFor(() => expect(selectedRowText()).toContain(`White ${selected}`));
    expectPage(page, 25, remaining.slice((page - 1) * 25, page * 25), 59);
  },
);

test("a write's re-read keeps the page and its rows on screen until the new games arrive", async () => {
  mocks.getTournamentGames.mockResolvedValue({ data: games() });
  await render(file("pagination"));
  await vi.waitFor(() => expectPage(1, 25, ids(1, 25)));
  await click("Next page");
  expectPage(2, 25, ids(26, 50));
  let answer!: (value: { data: NormalizedGame[] }) => void;
  mocks.getTournamentGames.mockClear();
  mocks.getTournamentGames.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  // An edit of game data records a write to the database.
  await act(async () => recordDatabaseWrite([file("pagination")]));
  await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledOnce());
  expectPage(2, 25, ids(26, 50));
  await act(async () => answer({ data: games() }));
  expectPage(2, 25, ids(26, 50));
});

test("deleting a linked game re-reads the card at once", async () => {
  const locator = {
    collection: "33333333-3333-4333-8333-333333333333",
    generation: "g1",
    ordinal: 2,
    stamp: "b".repeat(64),
  };
  const linked = games(3).map((game) => (game.id === 2 ? { ...game, linked: locator } : game));
  mocks.getTournamentGames.mockResolvedValue({ data: linked });
  mocks.editLinkedCollection.mockResolvedValue(true);
  await render(file("linked"));
  await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledOnce());
  await deleteRow(2);
  expect(mocks.editLinkedCollection).toHaveBeenCalledExactlyOnceWith(
    locator.collection,
    locator.generation,
    { kind: "delete", games: [locator] },
  );
  expect(mocks.deleteDbGame).not.toHaveBeenCalled();
  await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledTimes(2));
});

test("a delete refused after the card was left is reported with the database's name", async () => {
  deleteFromNative(games());
  const native = Promise.withResolvers<void>();
  mocks.deleteDbGame.mockReturnValueOnce(native.promise);
  await render(file("left-delete"));
  await deleteRow(10);
  await act(async () => root.render(null));
  const refusal = new Error("disk full");
  await act(async () => native.reject(refusal));
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith("Club games", refusal, "database");
});

test("a failed re-read after a delete drops the pending reselect", async () => {
  deleteFromNative(games());
  await render(file("pagination"));
  await vi.waitFor(() => expectPage(1, 25, ids(1, 25)));
  mocks.getTournamentGames.mockRejectedValueOnce(new Error("re-read failed"));
  await deleteRow(10);
  await vi.waitFor(() => expect(failureShown()).toBe(true));
  // A later successful read does not select the game above the deleted one after all.
  await act(async () => recordDatabaseWrite([file("pagination")]));
  await vi.waitFor(() => expect(mocks.getTournamentGames).toHaveBeenCalledTimes(3));
  await vi.waitFor(() => expectPage(1, 25, [...ids(1, 9), ...ids(11, 26)], 59));
  expect(selectedRowText()).toBeUndefined();
});

test("in All mode a delete keeps the loaded games and selects the game above", async () => {
  deleteFromNative(games(250));
  await render(file("all-delete"));
  await click("Common.All");
  await click("Scroll to bottom");
  await vi.waitFor(() => expect(container.textContent).toContain("Showing 200 of 250"));
  await deleteRow(INITIAL_WINDOW_ROWS);
  await vi.waitFor(() => expect(container.textContent).toContain("Showing 200 of 249"));
  expect(selectedRowText()).toContain(`White ${INITIAL_WINDOW_ROWS - 1}`);
});

test("in All mode a cancelled chunk of a write's re-read is not asked for again in a loop", async () => {
  const database = file("all-cancelled");
  mocks.getTournamentGames.mockResolvedValue({ data: games(250) });
  await render(database);
  await click("Common.All");
  await click("Scroll to bottom");
  await vi.waitFor(() => expect(container.textContent).toContain("Showing 200 of 250"));

  let chunks = 0;
  mocks.getTournamentGames.mockImplementation(async (_file: unknown, query: GameListQuery) => {
    if (query.options!.page === 1) return { data: games(250) };
    chunks += 1;
    // Bounded, so that a loop fails the assertion instead of hanging the run.
    if (chunks < 20) throw new DOMException("Cancellation", "AbortError");
    return { data: games(250) };
  });
  await act(async () => recordDatabaseWrite([database]));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(chunks).toBe(1);
  // The rows stay, and reaching the end of the list asks again.
  expect(container.textContent).toContain("Showing 200 of 250");
  await click("Scroll to bottom");
  expect(chunks).toBe(2);
});
