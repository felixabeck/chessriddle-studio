import { MantineProvider } from "@mantine/core";
import { INITIAL_FEN } from "chessops/fen";
import { Provider, createStore, getDefaultStore } from "jotai";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { NormalizedGame } from "@/bindings";
import { type AppError, normalizeError } from "@/platform/errors";
import {
  tabsAtom,
  recentFilesAtom,
  hidePreviewMovesAtom,
  invisibleFamily,
  lastOpenedAtom,
  defaultPanelTabAtom,
  tabFamily,
  explorerGamesCollapsedAtom,
  explorerHeaderCollapsedAtom,
  explorerRevealAtom,
  gameListSortsAtom,
} from "@/state/atoms";
import { databaseGameOpenedKey } from "@/state/lastOpened";
import {
  gameSelectionStore,
  gamesRevealStore,
  createDatabaseViewStore,
  MAX_VIEW_TEXT,
  hydratePersistedView,
} from "@/state/store/database";
import { tabStorage } from "@/state/store/tabStorage";
import { defaultTree } from "@/utils/treeReducer";
import { ELO_FILTER_MAX, type SuccessDatabaseInfo } from "@/utils/db";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { dragRangeSlider, rangeSliderThumbs } from "@/tests/rangeSliderDrag";
import { DatabaseViewStateContext } from "./DatabaseViewStateContext";
import GameTable from "./GameTable";
import type { GamePatternIndexState } from "./useGamePatternIndex";
import { resolveDatabaseRoute } from "./databaseRoute";
import { resetViewStore } from "@/tests/databaseTabs";

/** This test's database tab view, kept in memory. */
const VIEW_KEY = "test-view";
/** This test's database tab view; each admitted change is one session-storage write. */
const viewStore = createDatabaseViewStore({
  id: VIEW_KEY,
  save: (view) => {
    try {
      sessionStorage.setItem(VIEW_KEY, JSON.stringify(view));
      return true;
    } catch {
      return false;
    }
  },
});

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  parsePGN: vi.fn(),
  notify: vi.fn(),
  deleteDbGame: vi.fn(),
  getGamePosition: vi.fn(),
  getPlayer: vi.fn<
    (_file: unknown, id: number) => Promise<{ id: number; name: string; elo: number } | null>
  >(async () => null),
  translate: (key: string, options?: any) => options?.defaultValue ?? key,
  nativeWarn: vi.fn(async () => {}),
  deletedGameId: undefined as number | undefined,
  queryError: undefined as Error | AppError | undefined,
  queryData: true,
  queryLoading: false,
  queryValidating: false,
  listMutate: vi.fn(),
  patternStored: undefined as (() => void) | undefined,
  patternState: { kind: "idle" } as GamePatternIndexState,
  cancelPatterns: vi.fn(),
  table: undefined as
    | {
        records: NormalizedGame[];
        rowFactory?: unknown;
        totalRecords?: number;
        columns: {
          accessor: string;
          sortable?: boolean;
          hidden?: boolean;
          render?: (record: any) => unknown;
        }[];
        sortStatus: { columnAccessor: string; direction: "asc" | "desc" };
        onSortStatusChange: (value: { columnAccessor: string; direction: "asc" | "desc" }) => void;
      }
    | undefined,
}));
vi.mock("@/platform/native", () => ({
  platform: () => "linux",
  warn: mocks.nativeWarn,
  error: vi.fn(),
}));
vi.mock("@/platform/tauri", async (original) => {
  const actual = await original<typeof import("@/platform/tauri")>();
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      resolveLinkedGame: vi.fn(async () => null),
      getDbGame: vi.fn(async (_file, gameId: number) => {
        const game = games.find((row) => row.id === gameId);
        return game ? { kind: "found", game } : { kind: "missing" };
      }),
      inferGameOrientation: vi.fn(async () => null),
      deleteDbGame: mocks.deleteDbGame,
      getGamePosition: mocks.getGamePosition,
      getPlayer: mocks.getPlayer,
    },
  };
});
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => mocks.navigate }));
vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({ t: mocks.translate }),
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: mocks.notify } }));
vi.mock("@/i18n", async (original) => ({
  ...(await original<typeof import("@/i18n")>()),
  default: { t: (key: string) => key },
}));
vi.mock("@/utils/chess", async (original) => ({
  ...(await original<typeof import("@/utils/chess")>()),
  parsePGN: mocks.parsePGN,
}));
vi.mock("swr", async (original) => ({
  ...(await original<typeof import("swr")>()),
  default: () => ({
    data: mocks.queryData
      ? {
          data: games.filter((game) => game.id !== mocks.deletedGameId),
          count: games.length - (mocks.deletedGameId === undefined ? 0 : 1),
        }
      : undefined,
    error: mocks.queryError,
    isLoading: mocks.queryLoading,
    isValidating: mocks.queryValidating,
    mutate: mocks.listMutate,
  }),
}));
vi.mock("./useGamePatternIndex", () => ({
  useGamePatternIndex: ({ onStored }: { onStored: () => void }) => {
    mocks.patternStored = onStored;
    return { state: mocks.patternState, cancel: mocks.cancelPatterns };
  },
}));
vi.mock("./SideInput", () => ({ SideInput: () => null }));
vi.mock("./TournamentSearchInput", () => ({
  TournamentSearchInput: ({
    value,
    setValue,
  }: {
    value?: number;
    setValue: (value: number | undefined) => void;
  }) => (
    <button type="button" data-tournament={value ?? ""} onClick={() => setValue(7)}>
      pick tournament
    </button>
  ),
}));
vi.mock("./GamePreview", () => ({ default: ({ pgn }: { pgn: string }) => <div>{pgn}</div> }));
vi.mock("../common/GameInfo", () => ({ default: () => null }));
vi.mock("mantine-datatable", () => ({
  DataTable: (props: any) => {
    mocks.table = props;
    const { records, customRowAttributes, rowClassName, onRowClick, onRowDoubleClick } = props;
    return (
      <table>
        <tbody>
          {records.length === 0 && (
            <tr>
              <td>{props.noRecordsText}</td>
            </tr>
          )}
          {records.map((record: NormalizedGame, index: number) => (
            <tr
              key={record.id}
              className={rowClassName?.(record, index)}
              onClick={(event) => onRowClick({ record, index, event })}
              onDoubleClick={() => onRowDoubleClick?.({ record, index })}
              {...customRowAttributes?.(record, index)}
            >
              <td>
                {record.white}
                <input aria-label="nested filter" />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    );
  },
}));

const file = { id: { id: "captured-database" }, kind: "database" } as const;
const games: NormalizedGame[] = [
  {
    stamp: "a".repeat(64),
    id: 11,
    white: "First",
    white_id: 1,
    black: "A",
    black_id: 2,
    event: "First event",
    event_id: 1,
    site: "?",
    site_id: 1,
    result: "*",
    moves: "1. e4 *",
    fen: INITIAL_FEN,
  },
  {
    id: 22,
    stamp: "b".repeat(64),
    white: "Second",
    white_id: 3,
    black: "B",
    black_id: 4,
    event: "Second event",
    event_id: 2,
    site: "?",
    site_id: 1,
    result: "*",
    moves: "7... d5 *",
    fen: "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq d3 0 7",
  },
];
// The list snapshot an opened game tab carries: the default query without page (a full Elo band
// is no filter, as in the list request), the row's position in the whole result and the count.
function openedFromList(position: number) {
  return {
    query: {
      options: { skipCount: false, sort: "id", direction: "asc" },
      sides: "WhiteBlack",
    },
    position,
    count: games.length,
  };
}
installMatchMediaStub();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
let host: HTMLDivElement;
let root: Root;
let jotai: ReturnType<typeof createStore>;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.queryError = undefined;
  mocks.queryData = true;
  mocks.queryLoading = false;
  mocks.queryValidating = false;
  mocks.patternState = { kind: "idle" };
  mocks.deletedGameId = undefined;
  mocks.getGamePosition.mockReset().mockResolvedValue(null);
  mocks.deleteDbGame.mockReset().mockImplementation(async (_file, id: number) => {
    mocks.deletedGameId = id;
  });
  sessionStorage.clear();
  localStorage.clear();
  // The remembered sorts live in the app's default store, which outlives each test.
  getDefaultStore().set(gameListSortsAtom, []);
  gamesRevealStore.setState({ intents: {} });
  mocks.parsePGN
    .mockReset()
    .mockImplementation(async (_pgn: string, fen?: string) => defaultTree(fen));
  viewStore.getState().setDatabase({ file, title: "Fixture" } as SuccessDatabaseInfo);
  jotai = createStore();
  jotai.set(tabsAtom, []);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  resetViewStore(viewStore);
});
async function render() {
  await act(async () =>
    root.render(
      <MantineProvider env="test">
        <Provider store={jotai}>
          <DatabaseViewStateContext.Provider value={viewStore}>
            <GameTable />
          </DatabaseViewStateContext.Provider>
        </Provider>
      </MantineProvider>,
    ),
  );
}
function openButton() {
  return [...host.querySelectorAll("button")].find((button) => button.textContent === "Open game")!;
}
function row(index: number) {
  return host.querySelectorAll("tr")[index];
}

async function requestDelete() {
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Databases.Game.Delete"]')!.click(),
  );
}

async function confirmDelete() {
  const confirm = [
    ...document.body.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'),
  ].find((button) => button.textContent === "Common.Delete")!;
  await act(async () => confirm.click());
}

function refuseSelectionWrite() {
  const nativeSetItem = Storage.prototype.setItem;
  return vi
    .spyOn(Storage.prototype, "setItem")
    .mockImplementation(function (this: Storage, key, value) {
      if (this === sessionStorage && key === VIEW_KEY) {
        throw new DOMException("Selection could not be saved", "QuotaExceededError");
      }
      nativeSetItem.call(this, key, value);
    });
}

test.each([
  ["Common.StartDate", "startDate"],
  ["Common.EndDate", "endDate"],
] as const)("%s takes only a complete typed date into the games query", async (label, key) => {
  await render();
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Common.MoreOptions"]')!.click(),
  );
  const field = host.querySelector<HTMLInputElement>(`[placeholder="${label}"]`)!;
  const type = (text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  for (const text of ["1972", "24/12/2024"]) {
    await type(text);
    expect(viewStore.getState().games.query[key]).toBeUndefined();
  }
  await type("24.12.2024");
  expect(viewStore.getState().games.query[key]).toBe("2024.12.24");
});

test("the tournament field writes the picked edition into the games query", async () => {
  await render();
  const field = host.querySelector<HTMLButtonElement>("[data-tournament]")!;
  expect(field.dataset.tournament).toBe("");
  await act(async () => field.click());
  expect(viewStore.getState().games.query.tournamentId).toBe(7);
  expect(host.querySelector<HTMLButtonElement>("[data-tournament]")!.dataset.tournament).toBe("7");
});

test("the More options button says when a collapsed filter is set", async () => {
  await render();
  const moreOptions = () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Common.MoreOptions"]') ??
    host.querySelector<HTMLButtonElement>('[aria-label="Databases.Game.MoreOptionsFiltersSet"]');
  expect(moreOptions()!.getAttribute("aria-label")).toBe("Common.MoreOptions");

  const state = viewStore.getState();
  await act(async () => state.setGamesQuery({ ...state.games.query, tournamentId: 3 }));
  expect(moreOptions()!.getAttribute("aria-label")).toBe("Databases.Game.MoreOptionsFiltersSet");

  // Expanded, the filter is in view and the button is the plain toggle again.
  await act(async () => moreOptions()!.click());
  expect(viewStore.getState().games.isFilterExpanded).toBe(true);
  expect(moreOptions()!.getAttribute("aria-label")).toBe("Common.MoreOptions");
});

test.each([
  [{ outcome: "1-0" }],
  [{ startDate: "2020.01.01" }],
  [{ range2: [1000, 3000] as [number, number] }],
])("the More options marker also covers %o", async (filter) => {
  const state = viewStore.getState();
  state.setGamesQuery({ ...state.games.query, ...filter });
  await render();
  expect(host.querySelector('[aria-label="Databases.Game.MoreOptionsFiltersSet"]')).not.toBeNull();
});

test("Search by position opens a board with this database pinned and its search shown", async () => {
  jotai.set(explorerHeaderCollapsedAtom, true);
  jotai.set(explorerGamesCollapsedAtom, true);
  await render();
  await act(async () =>
    host
      .querySelector<HTMLButtonElement>('[aria-label="Databases.Game.SearchByPosition"]')!
      .click(),
  );
  const tabs = jotai.get(tabsAtom);
  expect(tabs).toHaveLength(1);
  expect(tabs[0]).toMatchObject({ type: "analysis", name: "Fixture", explorer: { pinned: file } });
  // Only the new tab shows its header and games; every tab's stored preference is unchanged.
  expect(jotai.get(explorerRevealAtom)).toEqual({ tab: tabs[0].value, header: true, games: true });
  expect(jotai.get(explorerHeaderCollapsedAtom)).toBe(true);
  expect(jotai.get(explorerGamesCollapsedAtom)).toBe(true);
  expect(mocks.navigate).toHaveBeenCalledWith({ to: "/" });
});

test("the Games searches keep visible labels for player and opponent after players are chosen", async () => {
  mocks.getPlayer.mockImplementation(async (_file: unknown, id: number) =>
    id === 1
      ? { id: 1, name: "Carlsen, Magnus", elo: 2850 }
      : id === 2
        ? { id: 2, name: "Caruana, Fabiano", elo: 2800 }
        : null,
  );
  viewStore
    .getState()
    .setGamesQuery({ ...viewStore.getState().games.query, player1: 1, player2: 2 });
  await render();
  await vi.waitFor(() => {
    const labels = [...host.querySelectorAll<HTMLLabelElement>("label")];
    const playerLabel = labels.find((node) => node.textContent === "Board.Database.Local.Player");
    const opponentLabel = labels.find(
      (node) => node.textContent === "Board.Database.Local.Opponent",
    );
    expect(playerLabel).toBeDefined();
    expect(opponentLabel).toBeDefined();
    const playerInput = document.getElementById(playerLabel!.htmlFor) as HTMLInputElement | null;
    const opponentInput = document.getElementById(
      opponentLabel!.htmlFor,
    ) as HTMLInputElement | null;
    expect(playerInput?.value).toBe("Carlsen, Magnus");
    expect(opponentInput?.value).toBe("Caruana, Fabiano");
  });
});

test("each Elo slider of the filter names its player and its two handles", async () => {
  await render();
  const names = ["Player", "Opponent"].map((who) =>
    [
      ...rangeSliderThumbs(
        host.querySelector(`[role="group"][aria-label="Board.Database.Local.${who}"]`)!,
      ),
    ].map((thumb) => thumb.getAttribute("aria-label")),
  );
  const handles = ["Board.Database.Local.Elo.Min", "Board.Database.Local.Elo.Max"];
  expect(names).toEqual([handles, handles]);
  // The heading is no label: no field of its own exists for it to point to.
  expect([...host.querySelectorAll("label")].map((label) => label.textContent)).not.toContain(
    "ELO",
  );
});

test.each([
  ["C:\\secret\\path diag", "Databases.LoadError.Title"],
  ["Cancellation", "Databases.Game.NoGamesFound"],
  ["private database diagnostic", "Databases.LoadError.RootPermission", "permission"],
])(
  "query failure %s renders safe empty-state copy",
  async (message, expected, rootFailure = undefined) => {
    if (message === "Cancellation") mocks.queryData = false;
    mocks.queryError = rootFailure
      ? normalizeError({ tag: "backend-error", category: "io", message, rootFailure })
      : new Error(message);
    await render();
    expect(host.querySelector("tbody")?.textContent).toBe(expected);
    expect(host.textContent).not.toContain(message);
  },
);

test("the pattern preparation shows its progress, Cancel and a failure", async () => {
  const bar = () => host.querySelector('[role="progressbar"]');
  mocks.patternState = { kind: "running", progress: null, cancelPending: false };
  await render();
  // Full and animated until the first figure, then the figure.
  expect(bar()?.getAttribute("aria-valuenow")).toBe("100");
  expect(bar()?.hasAttribute("data-animated")).toBe(true);
  mocks.patternState = { kind: "running", progress: 40, cancelPending: false };
  await render();
  expect(bar()?.getAttribute("aria-valuenow")).toBe("40");
  expect(bar()?.hasAttribute("data-animated")).toBe(false);
  const cancel = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Common.Cancel",
  )!;
  await act(async () => cancel.click());
  expect(mocks.cancelPatterns).toHaveBeenCalledTimes(1);
  mocks.patternState = { kind: "failed" };
  await render();
  expect(bar()).toBeNull();
  expect(host.textContent).toContain("Databases.Patterns.IndexFailed");
});

test("comment and annotator filters commit trimmed text on Enter or blur and clear on no text", async () => {
  await render();
  const field = (label: string) =>
    [...host.querySelectorAll("label")].find((entry) => entry.textContent === label)!
      .control as HTMLInputElement;
  const type = (input: HTMLInputElement, text: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  const query = () => viewStore.getState().games.query;
  const comment = field("Databases.Game.CommentContains");
  const annotator = field("Databases.Game.Annotator");
  expect(comment.maxLength).toBe(MAX_VIEW_TEXT);

  await type(comment, "  minority attack ");
  expect(query().comment).toBeUndefined();
  await act(async () =>
    comment.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
  );
  expect(query().comment).toBe("minority attack");
  expect(comment.value).toBe("minority attack");

  // Leaving a field whose text did not change keeps the query, the selection and the page.
  const committed = query();
  await act(async () => comment.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  await type(annotator, "  ");
  await act(async () => annotator.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(query()).toBe(committed);

  await type(annotator, "Nunn, John");
  await act(async () => annotator.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(query()).toMatchObject({ annotator: "Nunn, John", comment: "minority attack" });

  // Only separators name nobody, but a comma can be searched in a comment.
  await type(annotator, " , ");
  await act(async () => annotator.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(query().annotator).toBeUndefined();
  expect(annotator.value).toBe("");
  await type(comment, ",");
  await act(async () => comment.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(query().comment).toBe(",");
  await type(comment, " ");
  await act(async () => comment.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(query().comment).toBeUndefined();
});

test("an empty list explains a missing annotator only while filtering by annotator", async () => {
  mocks.queryData = false;
  viewStore.getState().setGamesQuery({ ...viewStore.getState().games.query, comment: "plan" });
  await render();
  expect(host.querySelector("tbody")?.textContent).toBe("Databases.Game.NoGamesFound");
  await act(async () =>
    viewStore.getState().setGamesQuery({ ...viewStore.getState().games.query, annotator: "Nunn" }),
  );
  expect(host.querySelector("tbody")?.textContent).toBe("Databases.Game.NoAnnotatorGames");
});

test("stored patterns re-read the list only while it is still reading", async () => {
  await render();
  mocks.listMutate.mockClear();
  await act(async () => mocks.patternStored!());
  // The shown rows already are what the stored values would give.
  expect(mocks.listMutate).not.toHaveBeenCalled();
  mocks.queryLoading = true;
  await render();
  await act(async () => mocks.patternStored!());
  expect(mocks.listMutate).toHaveBeenCalledTimes(1);
  // Also while rows of an earlier answer are shown during a re-read.
  mocks.queryLoading = false;
  mocks.queryValidating = true;
  await render();
  await act(async () => mocks.patternStored!());
  expect(mocks.listMutate).toHaveBeenCalledTimes(2);
});

test("cancellation with cached rows keeps rendering the rows and count while real errors clear them", async () => {
  mocks.queryError = new DOMException("Cancellation", "AbortError");
  mocks.queryLoading = true;
  await render();
  expect(host.querySelectorAll("tbody tr input")).toHaveLength(games.length);
  expect(row(0).textContent).toContain(games[0].white);
  expect(row(1).textContent).toContain(games[1].white);
  expect(host.textContent).not.toContain("Databases.Game.NoGamesFound");
  expect(host.textContent).toContain(`1 - ${games.length} / ${games.length}`);

  mocks.queryError = new Error("disk failed");
  mocks.queryLoading = false;
  await render();
  expect(host.querySelectorAll("tbody tr input")).toHaveLength(0);
  expect(host.querySelector("tbody")?.textContent).toBe("Databases.LoadError.Title");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Databases.LoadError.Title");
});

test("records-per-page menu offers All and switches back to a paged size on page 1", async () => {
  await render();
  const trigger = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "25",
  )!;
  await act(async () => trigger.click());
  const allItem = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "Common.All",
  )!;
  expect(allItem).toBeDefined();
  await act(async () => allItem.click());
  expect(viewStore.getState().games.listMode).toBe("all");
  expect(viewStore.getState().games.query.options?.page).toBe(1);

  const allTrigger = [...host.querySelectorAll("button")].find(
    (button) => button.textContent === "Common.All",
  )!;
  await act(async () => allTrigger.click());
  const size25 = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "25",
  )!;
  await act(async () => size25.click());
  expect(viewStore.getState().games.listMode).toBe("paged");
  expect(viewStore.getState().games.query.options?.pageSize).toBe(25);
  expect(viewStore.getState().games.query.options?.page).toBe(1);
});

test("plies sorting maps the native tag to the row accessor in both directions", async () => {
  await render();
  await act(async () =>
    mocks.table!.onSortStatusChange({ columnAccessor: "ply_count", direction: "asc" }),
  );
  expect(viewStore.getState().games.query.options?.sort).toBe("plyCount");
  expect(mocks.table!.sortStatus).toEqual({ columnAccessor: "ply_count", direction: "asc" });
  await act(async () =>
    mocks.table!.onSortStatusChange({ columnAccessor: "unknown", direction: "desc" }),
  );
  expect(viewStore.getState().games.query.options?.sort).toBe("plyCount");
  await act(async () =>
    mocks.table!.onSortStatusChange({ columnAccessor: "date", direction: "desc" }),
  );
  expect(viewStore.getState().games.query.options?.sort).toBe("date");
  expect(mocks.table!.sortStatus).toEqual({ columnAccessor: "date", direction: "desc" });
});

test("a fresh database opens in game-number order with the # column sorted ascending", async () => {
  viewStore.getState().setDatabase(viewStore.getState().database!);
  await render();
  expect(viewStore.getState().games.query.options).toMatchObject({
    sort: "id",
    direction: "asc",
  });
  expect(mocks.table!.columns[0]).toMatchObject({ accessor: "id", sortable: true });
  expect(mocks.table!.sortStatus).toEqual({ columnAccessor: "id", direction: "asc" });
});

test("the last opened game's row is marked under any sort without being selected", async () => {
  jotai.set(lastOpenedAtom, {
    [databaseGameOpenedKey(file, games[0].id)]: 100,
    [databaseGameOpenedKey(file, games[1].id)]: 200,
  });
  await render();
  await act(async () =>
    mocks.table!.onSortStatusChange({ columnAccessor: "white", direction: "desc" }),
  );
  expect(row(1).className).toContain("lastOpened");
  expect(row(0).className).not.toContain("lastOpened");
  expect(row(1).getAttribute("aria-selected")).toBe("false");
  expect(viewStore.getState().games.selectedGameId).toBeUndefined();
  const marked = document.createElement("div");
  const cell = createRoot(marked);
  await act(async () =>
    cell.render(<>{mocks.table!.columns[0].render!(games[1]) as React.ReactNode}</>),
  );
  expect(marked.querySelector('[aria-label="Databases.Game.LastOpened"]')).not.toBeNull();
  expect(marked.textContent).toBe(String(games[1].id));
  await act(async () => cell.unmount());
  expect(mocks.table!.columns[0].render!(games[0])).toBe(games[0].id);
});

test("an explicit open lands on the page of the last opened game", async () => {
  jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 87)]: 100 });
  mocks.getGamePosition.mockResolvedValue(60);
  await render();
  await vi.waitFor(() => expect(viewStore.getState().games.query.options?.page).toBe(3));
  // The position is asked in the shown list's own order and filters, as the list request sends
  // them: file order, and no Elo band for the default full range.
  expect(mocks.getGamePosition).toHaveBeenCalledExactlyOnceWith(
    file,
    87,
    expect.objectContaining({
      range1: undefined,
      range2: undefined,
      options: expect.objectContaining({ sort: "id", direction: "asc" }),
    }),
    { signal: expect.any(AbortSignal) },
  );
  // A remount without a game opened from the list and without a selection reveals nothing and
  // keeps the user's page.
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  expect(mocks.getGamePosition).toHaveBeenCalledOnce();
  expect(viewStore.getState().games.query.options?.page).toBe(3);
});

test.each([
  { name: "a deleted game", answer: async () => null, logged: [] as RegExp[] },
  {
    name: "a failed lookup",
    answer: async () => {
      throw new Error("busy");
    },
    logged: [/database captured-database, game 87: .*busy/],
  },
])("$name keeps the list on page 1", async ({ answer, logged }) => {
  jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 87)]: 100 });
  mocks.getGamePosition.mockImplementation(answer);
  await render();
  await vi.waitFor(() => expect(mocks.getGamePosition).toHaveBeenCalledOnce());
  await act(async () => {});
  expect(viewStore.getState().games.query.options?.page).toBe(1);
  expect(mocks.nativeWarn.mock.calls.map((call: unknown[]) => call[0])).toEqual(
    logged.map((pattern) => expect.stringMatching(pattern)),
  );
});

test("a sort while the position is in flight cancels the landing", async () => {
  jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 87)]: 100 });
  let answer!: (position: number) => void;
  mocks.getGamePosition.mockImplementation(
    (_file, _id, _query, options: { signal: AbortSignal }) =>
      new Promise<number>((resolve) => {
        answer = resolve;
        expect(options.signal.aborted).toBe(false);
      }),
  );
  await render();
  await vi.waitFor(() => expect(mocks.getGamePosition).toHaveBeenCalledOnce());
  const signal = mocks.getGamePosition.mock.calls[0][3].signal as AbortSignal;
  await act(async () =>
    mocks.table!.onSortStatusChange({ columnAccessor: "white", direction: "asc" }),
  );
  expect(signal.aborted).toBe(true);
  await act(async () => answer(60));
  expect(viewStore.getState().games.query.options).toMatchObject({
    sort: "white",
    page: 1,
  });
});

test("a linked collection's rebuild keeps the page and selection and reveals the selection", async () => {
  jotai.set(lastOpenedAtom, { [databaseGameOpenedKey(file, 87)]: 100 });
  mocks.getGamePosition.mockResolvedValue(60);
  await render();
  await vi.waitFor(() => expect(viewStore.getState().games.query.options?.page).toBe(3));
  await act(async () => viewStore.getState().setGamesSelectedGameId(games[1].id));
  mocks.getGamePosition.mockClear().mockResolvedValue(52);
  await act(async () =>
    viewStore
      .getState()
      .setDatabaseRevision({ file, title: "Fixture rebuilt" } as SuccessDatabaseInfo),
  );
  await vi.waitFor(() =>
    expect(mocks.getGamePosition).toHaveBeenCalledExactlyOnceWith(
      file,
      games[1].id,
      expect.anything(),
      { signal: expect.any(AbortSignal) },
    ),
  );
  expect(viewStore.getState().games.query.options?.page).toBe(3);
  expect(viewStore.getState().database?.title).toBe("Fixture rebuilt");
});

test.each([
  ["id", "id"],
  ["white", "white"],
  ["black", "black"],
  ["result", "result"],
  ["event", "event"],
  ["round", "round"],
  ["site", "site"],
  ["time_control", "timeControl"],
] as const)("%s column sorting requests the native %s sort", async (accessor, sort) => {
  await render();
  expect(mocks.table!.columns.find((column) => column.accessor === accessor)?.sortable).toBe(true);
  for (const direction of ["asc", "desc"] as const) {
    await act(async () => mocks.table!.onSortStatusChange({ columnAccessor: accessor, direction }));
    expect(viewStore.getState().games.query.options?.sort).toBe(sort);
    expect(mocks.table!.sortStatus).toEqual({ columnAccessor: accessor, direction });
  }
});

test("the Time column shows only while a listed game states a time control or it sorts the list", async () => {
  const column = () => mocks.table!.columns.find(({ accessor }) => accessor === "time_control")!;
  games[0].time_control = "?";
  try {
    await render();
    expect(column().hidden).toBe(true);
    await act(async () =>
      mocks.table!.onSortStatusChange({ columnAccessor: "time_control", direction: "asc" }),
    );
    expect(column().hidden).toBe(false);
    await act(async () =>
      mocks.table!.onSortStatusChange({ columnAccessor: "id", direction: "asc" }),
    );
    expect(column().hidden).toBe(true);
    games[1].time_control = "180+2";
    await act(async () =>
      mocks.table!.onSortStatusChange({ columnAccessor: "id", direction: "desc" }),
    );
    expect(column().hidden).toBe(false);
    // The next page has no rows yet: the column stays.
    mocks.queryData = false;
    mocks.queryLoading = true;
    await act(async () =>
      mocks.table!.onSortStatusChange({ columnAccessor: "id", direction: "asc" }),
    );
    expect(mocks.table!.records).toEqual([]);
    expect(column().hidden).toBe(false);
    // A refresh after a write drops the answer before it loads: still no rows, not loading.
    mocks.queryLoading = false;
    await render();
    expect(mocks.table!.records).toEqual([]);
    expect(column().hidden).toBe(false);
  } finally {
    delete games[0].time_control;
    delete games[1].time_control;
  }
});

test("a confirmed deletion selects the game that was above it", async () => {
  await render();
  await act(async () => row(1).click());
  expect(host.textContent).toContain(games[1].moves);
  await requestDelete();
  expect(mocks.deleteDbGame).not.toHaveBeenCalled();
  await confirmDelete();
  await render();
  expect(mocks.deleteDbGame).toHaveBeenCalledExactlyOnceWith(file, games[1].id, games[1].stamp);
  expect(host.querySelectorAll("tbody tr")).toHaveLength(1);
  // Row 1 was deleted: the game above it, in row 0, is selected once the list re-read.
  await vi.waitFor(() => expect(viewStore.getState().games.selectedGameId).toBe(games[0].id));
  await render();
  expect(host.textContent).toContain(games[0].moves);
  expect(openButton().disabled).toBe(false);
});

test.each(["ctrlKey", "shiftKey"])(
  "after a deletion a %s click adds to the game that was above it, not to the deleted one",
  async (modifier) => {
    const third = { ...games[1], id: 33, white: "Third" };
    games.push(third);
    try {
      await render();
      await act(async () => row(1).click());
      await requestDelete();
      await confirmDelete();
      await render();
      await vi.waitFor(() => expect(viewStore.getState().games.selectedGameId).toBe(games[0].id));
      await render();
      await act(async () =>
        row(1).dispatchEvent(new MouseEvent("click", { bubbles: true, [modifier]: true })),
      );
      expect(gameSelectionStore.getState().selections[VIEW_KEY]?.games).toMatchObject({
        kind: "ids",
        ids: [games[0].id, third.id],
      });
    } finally {
      games.pop();
    }
  },
);

test("a refused selection clear keeps the deleted preview empty after remount and allows reselection", async () => {
  await render();
  await act(async () => row(0).click());
  await requestDelete();
  const write = refuseSelectionWrite();
  try {
    await confirmDelete();
    await render();
    // The clear and the reveal's selection of the new first game are both refused.
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(mocks.deleteDbGame).toHaveBeenCalledExactlyOnceWith(file, games[0].id, games[0].stamp);
    expect(viewStore.getState().games.selectedGameId).toBe(games[0].id);
    expect(host.textContent).toContain("Databases.Game.NoSelection");
    expect(host.textContent).not.toContain(games[1].moves);
    expect(host.querySelector('tr[aria-selected="true"]')).toBeNull();
    expect(row(0).className).toBe("");
    expect(openButton().disabled).toBe(true);
    expect(
      host.querySelector<HTMLButtonElement>('[aria-label="Databases.Game.Delete"]')!.disabled,
    ).toBe(true);
    await act(async () => root.render(null));
    await render();
    expect(host.textContent).toContain("Databases.Game.NoSelection");
    expect(host.querySelector('tr[aria-selected="true"]')).toBeNull();
    expect(openButton().disabled).toBe(true);
  } finally {
    write.mockRestore();
  }
  await act(async () => row(0).click());
  expect(host.textContent).toContain(games[1].moves);
  expect(row(0).getAttribute("aria-selected")).toBe("true");
  expect(openButton().disabled).toBe(false);
});

test.each(["ArrowUp", "ArrowDown"])(
  "%s handles a deleted game ID absent from the current page",
  async (key) => {
    await render();
    await act(async () => row(1).click());
    await requestDelete();
    const write = refuseSelectionWrite();
    try {
      await confirmDelete();
    } finally {
      write.mockRestore();
    }
    await render();
    await act(async () =>
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })),
    );
    expect(viewStore.getState().games.selectedGameId).toBe(
      key === "ArrowDown" ? games[0].id : games[1].id,
    );
    expect(openButton().disabled).toBe(key === "ArrowUp");
    expect(row(0).getAttribute("aria-selected")).toBe(String(key === "ArrowDown"));
  },
);

test("a refused deletion is reported with the name of the open database", async () => {
  mocks.deleteDbGame.mockRejectedValueOnce(new Error("disk full"));
  await render();
  await act(async () => row(0).click());
  await requestDelete();
  await confirmDelete();
  expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ title: "Fixture", message: "disk full" }),
  );
});

test("a pending deletion does not clear the replacement database selection", async () => {
  let resolveDelete!: () => void;
  mocks.deleteDbGame.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        resolveDelete = resolve;
      }),
  );
  await render();
  await act(async () => row(0).click());
  await requestDelete();
  await confirmDelete();
  const replacementFile = { id: { id: "replacement-database" }, kind: "database" } as const;
  await act(async () => {
    viewStore
      .getState()
      .setDatabase({ file: replacementFile, title: "Replacement" } as SuccessDatabaseInfo);
    viewStore.getState().setGamesSelectedGameId(games[1].id);
  });
  await act(async () => resolveDelete());
  expect(mocks.deleteDbGame).toHaveBeenCalledExactlyOnceWith(file, games[0].id, games[0].stamp);
  expect(viewStore.getState().games.selectedGameId).toBe(games[1].id);
  expect(host.textContent).toContain(games[1].moves);
  expect(row(1).getAttribute("aria-selected")).toBe("true");
  expect(openButton().disabled).toBe(false);
});

test("deletion completing after unmount leaves no preview even when the clear is refused", async () => {
  let resolveDelete!: () => void;
  const native = new Promise<void>((resolve) => {
    resolveDelete = resolve;
  });
  mocks.deleteDbGame.mockImplementationOnce(async (_file, id: number) => {
    await native;
    mocks.deletedGameId = id;
  });
  await render();
  await act(async () => row(0).click());
  await requestDelete();
  await confirmDelete();
  await act(async () => root.render(null));
  const write = refuseSelectionWrite();
  try {
    await act(async () => resolveDelete());
    expect(write).toHaveBeenCalledOnce();
    expect(viewStore.getState().games.selectedGameId).toBe(games[0].id);
  } finally {
    write.mockRestore();
  }
  await render();
  expect(host.textContent).toContain("Databases.Game.NoSelection");
  expect(host.querySelector('tr[aria-selected="true"]')).toBeNull();
  expect(openButton().disabled).toBe(true);
});

test.each([
  { selected: undefined, key: "ArrowDown", expected: 11 },
  { selected: 99, key: "ArrowDown", expected: 11 },
  { selected: undefined, key: "ArrowUp", expected: undefined },
  { selected: 99, key: "ArrowUp", expected: 99 },
  { selected: 11, key: "ArrowUp", expected: 11 },
  { selected: 22, key: "ArrowDown", expected: 22 },
  { selected: 11, key: "ArrowDown", expected: 22 },
  { selected: 22, key: "ArrowUp", expected: 11 },
])("$key navigates record IDs from $selected to $expected", async ({ selected, key, expected }) => {
  viewStore.getState().setGamesSelectedGameId(selected);
  await render();
  await act(async () =>
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })),
  );
  expect(viewStore.getState().games.selectedGameId).toBe(expected);
});
async function doubleClick(index: number) {
  await act(async () => {
    row(index).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
}

test.each([
  {},
  { isFilterExpanded: false },
  { isFilterExpanded: false, query: null },
  { isFilterExpanded: false, query: "query" },
  { isFilterExpanded: false, query: { sides: "Any", options: null } },
])("renders a ready hydrated database with malformed games %j", async (storedGames) => {
  const freshDatabase: SuccessDatabaseInfo = {
    type: "success",
    file,
    title: "Fresh listing metadata",
    description: "",
    filename: "fixture.db3",
    player_count: 4,
    event_count: 2,
    game_count: 2,
    storage_size: "0",
    indexed: true,
  };
  // Exercise the actual stored-view hydration. A matching identity makes the route ready, so
  // route synchronization cannot hide unsafe panel hydration.
  viewStore.setState({ ...hydratePersistedView({ games: storedGames }), database: freshDatabase });
  expect(
    resolveDatabaseRoute([freshDatabase], "captured-database", viewStore.getState().database),
  ).toEqual({
    status: "ready",
    database: freshDatabase,
  });
  await render();
  expect(host.querySelectorAll("tr")).toHaveLength(games.length);
  expect(viewStore.getState().games).toEqual(viewStore.getInitialState().games);
  expect(openButton().disabled).toBe(true);
});

test("single click previews, labelled button admits the selected content and database identity", async () => {
  const seed = vi.spyOn(tabStorage, "seed");
  await render();
  expect(openButton().disabled).toBe(true);
  await act(async () => row(1).click());
  expect(jotai.get(tabsAtom)).toHaveLength(0);
  expect(row(1).getAttribute("aria-selected")).toBe("true");
  expect(host.textContent).toContain(games[1].moves);
  await act(async () => openButton().click());
  expect(jotai.get(recentFilesAtom)).toEqual([
    expect.objectContaining({ kind: "database", database: file, gameId: 22, name: "Second - B" }),
  ]);
  expect(mocks.parsePGN).toHaveBeenCalledWith(games[1].moves, games[1].fen, undefined);
  expect(seed).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({ headers: games[1] }),
  );
  expect(jotai.get(tabsAtom)).toEqual([
    expect.objectContaining({
      name: "Second - B",
      gameOrigin: { kind: "database", database: file, gameId: 22, list: openedFromList(1) },
    }),
  ]);
  const stored = tabStorage.read<ReturnType<typeof defaultTree>>(jotai.get(tabsAtom)[0].value);
  expect(stored?.state.headers).toMatchObject({
    id: games[1].id,
    fen: games[1].fen,
    event: games[1].event,
    site: games[1].site,
    white: games[1].white,
    black: games[1].black,
    result: games[1].result,
  });
  expect(stored?.state.root.fen).toBe(games[1].fen);
  expect(stored?.state.root.halfMoves).toBe(13);
  expect(mocks.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
});

test.each([true, false])(
  "opening from the game list starts hidden only when the preview preference is on (preference: %s)",
  async (preference) => {
    jotai.set(hidePreviewMovesAtom, preference);
    await render();
    await act(async () => row(1).click());
    await act(async () => openButton().click());
    const id = jotai.get(tabsAtom)[0].value;
    expect(jotai.get(invisibleFamily(id))).toBe(preference);
  },
);

test.each([
  { preference: true, defaultPanel: "database", panel: "info" },
  { preference: false, defaultPanel: "database", panel: "database" },
  { preference: true, defaultPanel: "report", panel: "info" },
  { preference: false, defaultPanel: "report", panel: "report" },
  { preference: true, defaultPanel: "analysis", panel: "analysis" },
] as const)(
  "a game opened with hidden moves never starts on the Database or Report panel ($preference, $defaultPanel)",
  async ({ preference, defaultPanel, panel }) => {
    // A board's panel starts from the setting in the app's default store.
    const appStore = getDefaultStore();
    const previous = appStore.get(defaultPanelTabAtom);
    appStore.set(defaultPanelTabAtom, defaultPanel);
    try {
      jotai.set(hidePreviewMovesAtom, preference);
      await render();
      await act(async () => row(1).click());
      await act(async () => openButton().click());
      const id = jotai.get(tabsAtom)[0].value;
      expect(jotai.get(tabFamily(id))).toBe(panel);
      expect(appStore.get(defaultPanelTabAtom)).toBe(defaultPanel);
    } finally {
      appStore.set(defaultPanelTabAtom, previous);
    }
  },
);

test("linked explorer opening admits the original file tree and persists its native locator", async () => {
  const { tauri } = await import("@/platform/tauri");
  const locator = {
    collection: "22222222-2222-4222-8222-222222222222",
    generation: "live-source",
    ordinal: 3,
    stamp: "a".repeat(64),
  };
  const original = '[Event "Original PGN"]\n[Custom "preserved"]\n\n1. e4 $1 (1. d4 d5) e5 *';
  games[0].linked = locator;
  const source = { id: { id: "source-pgn" }, kind: "fileWorkspace" as const };
  vi.mocked(tauri.resolveLinkedGame).mockResolvedValueOnce({
    locator,
    file: source,
    name: "Source PGN",
    ordinal: 3,
    numGames: 8,
    purpose: "game",
    game: { pgn: original, stamp: locator.stamp, revision: locator.generation, present: true },
  });
  const parsed = defaultTree();
  parsed.headers.event = "Original PGN";
  parsed.headers.other = { Custom: "preserved" };
  mocks.parsePGN.mockResolvedValueOnce(parsed);
  await render();
  await doubleClick(0);
  expect(mocks.parsePGN).toHaveBeenCalledExactlyOnceWith(original);
  expect(tauri.resolveLinkedGame).toHaveBeenCalledExactlyOnceWith(file, games[0].id, locator);
  const admitted = jotai.get(tabsAtom)[0];
  expect(admitted.gameOrigin).toMatchObject({
    kind: "file",
    gameNumber: 3,
    file: { handle: source, numGames: 8 },
  });
  expect(tabStorage.read(admitted.treeKey ?? admitted.value)?.state).toMatchObject({
    sourceStamp: locator.stamp,
    linkedSource: locator,
    headers: { event: "Original PGN", other: { Custom: "preserved" } },
  });
  delete games[0].linked;
});

test("a failed generation admission withholds previously cached explorer rows", async () => {
  mocks.queryError = new Error("The collection changed on disk");
  await render();
  expect(host.querySelectorAll("tbody tr input")).toHaveLength(0);
  expect(host.querySelector("tbody")?.textContent).toBe("Databases.LoadError.Title");
  expect(mocks.parsePGN).not.toHaveBeenCalled();
});

test("direct non-first double-click captures its target and all gestures share admission", async () => {
  let settle!: (tree: ReturnType<typeof defaultTree>) => void;
  mocks.parsePGN.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = resolve;
      }),
  );
  await render();
  await doubleClick(1);
  await act(async () => {
    row(0).click();
    row(0).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    openButton().click();
    row(1).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
  });
  expect(mocks.parsePGN).toHaveBeenCalledTimes(1);
  expect(jotai.get(tabsAtom)).toHaveLength(0);
  await act(async () => settle(defaultTree(games[1].fen)));
  expect(jotai.get(tabsAtom)).toHaveLength(1);
  expect(jotai.get(tabsAtom)[0].gameOrigin).toEqual({
    kind: "database",
    database: file,
    gameId: 22,
    list: openedFromList(1),
  });
});

test("row Enter opens its own game and ignores repeated keys and nested inputs", async () => {
  await render();
  expect(row(1).tabIndex).toBe(0);
  await act(async () => {
    row(1).dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", repeat: true, bubbles: true }),
    );
    row(1)
      .querySelector("input")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(mocks.parsePGN).not.toHaveBeenCalled();
  await act(async () => {
    row(1).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(jotai.get(tabsAtom)[0].gameOrigin).toEqual({
    kind: "database",
    database: file,
    gameId: 22,
    list: openedFromList(1),
  });
});

test("refused storage admission and rejected parsing stay on the source and allow retry", async () => {
  await render();
  const seed = vi.spyOn(tabStorage, "seed").mockImplementationOnce(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  await doubleClick(1);
  expect(jotai.get(tabsAtom)).toHaveLength(0);
  expect(mocks.navigate).not.toHaveBeenCalled();
  seed.mockRestore();
  mocks.parsePGN.mockRejectedValueOnce(new Error("parse refused"));
  await doubleClick(1);
  expect(mocks.notify).toHaveBeenCalledWith(expect.objectContaining({ message: "parse refused" }));
  expect(mocks.navigate).not.toHaveBeenCalled();
  await doubleClick(1);
  expect(jotai.get(tabsAtom)).toHaveLength(1);
  expect(mocks.navigate).toHaveBeenCalledOnce();
});

test.each(["button", "double-click", "Enter"])(
  "a game deleted since listing reports its missing row through %s and allows retry",
  async (gesture) => {
    const { tauri } = await import("@/platform/tauri");
    const { initializeI18n } = await import("@/i18n");
    await initializeI18n();
    vi.mocked(tauri.getDbGame).mockResolvedValueOnce({ kind: "missing" });
    const seed = vi.spyOn(tabStorage, "seed");
    await render();
    if (gesture === "button") await act(async () => row(1).click());
    await act(async () => {
      if (gesture === "button") openButton().click();
      else if (gesture === "double-click") {
        row(1).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      } else {
        row(1).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      }
    });
    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        message: "This game no longer exists in the database.",
        color: "danger",
      }),
    );
    expect(jotai.get(tabsAtom)).toEqual([]);
    expect(jotai.get(recentFilesAtom)).toEqual([]);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.parsePGN).not.toHaveBeenCalled();
    expect(seed).not.toHaveBeenCalled();
    await doubleClick(1);
    expect(jotai.get(tabsAtom)).toHaveLength(1);
    expect(mocks.navigate).toHaveBeenCalledOnce();
  },
);

test.each([
  { who: "Player", field: "range1" as const, otherField: "range2" as const },
  { who: "Opponent", field: "range2" as const, otherField: "range1" as const },
])(
  "dragging the ELO slider of the $who updates thumb live and commits $field on release",
  async ({ who, field, otherField }) => {
    await render();
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[aria-label="Common.MoreOptions"]')!.click();
    });

    const slider = host.querySelector<HTMLElement>(
      `[role="group"][aria-label="Board.Database.Local.${who}"] .mantine-RangeSlider-root`,
    )!;

    await dragRangeSlider(
      slider,
      { from: 290, to: 200 },
      {
        beforeRelease: () => {
          expect(rangeSliderThumbs(slider)[1].getAttribute("aria-valuenow")).toBe("2000");
          expect(viewStore.getState().games.query[field]).toEqual([0, ELO_FILTER_MAX]);
        },
      },
    );

    expect(viewStore.getState().games.query[field]).toEqual([0, 2000]);
    expect(viewStore.getState().games.query[otherField]).toEqual([0, ELO_FILTER_MAX]);
  },
);

test("uses row windowing only in All mode and ignores arrow keys when Games tab is hidden", async () => {
  await render();
  expect(mocks.table?.rowFactory).toBeUndefined();

  await act(async () => {
    viewStore.getState().setGamesRecordsPerPage("all");
  });
  expect(mocks.table?.rowFactory).toBeTypeOf("function");

  await act(async () => {
    viewStore.getState().setGamesRecordsPerPage(25);
  });
  expect(mocks.table?.rowFactory).toBeUndefined();

  viewStore.getState().setActiveTab("players");
  viewStore.getState().setGamesSelectedGameId(undefined);
  await render();
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  expect(viewStore.getState().games.selectedGameId).toBeUndefined();
});

test("F2 opens Edit game data for a selected local game, ignores linked games, filters, defaultPrevented, and hidden tab", async () => {
  await render();

  // No selection -> F2 does nothing
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // Select local game -> F2 while typing in a filter input does nothing
  await act(async () => row(0).click());
  const playerLabel = [...host.querySelectorAll<HTMLLabelElement>("label")].find(
    (node) => node.textContent === "Board.Database.Local.Player",
  )!;
  const filterInput = (document.getElementById(playerLabel.htmlFor) as HTMLInputElement)!;
  filterInput.focus();
  await act(async () => {
    filterInput.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  filterInput.blur();

  // defaultPrevented F2 (e.g. tab rename) does nothing
  const prevented = new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true });
  prevented.preventDefault();
  await act(async () => {
    document.body.dispatchEvent(prevented);
  });
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();

  // Hidden Games tab -> F2 does nothing
  viewStore.getState().setActiveTab("players");
  await render();
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  viewStore.getState().setActiveTab("games");
  await render();

  // Linked game -> F2 does nothing
  games[0].linked = {
    collection: "22222222-2222-4222-8222-222222222222",
    generation: "live-source",
    ordinal: 1,
    stamp: "a".repeat(64),
  };
  await render();
  await act(async () => {
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  delete games[0].linked;
  await render();

  // Another aria-modal dialog open -> F2 does nothing
  const otherDialog = document.createElement("div");
  otherDialog.setAttribute("role", "dialog");
  otherDialog.setAttribute("aria-modal", "true");
  document.body.append(otherDialog);
  try {
    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true }),
      );
    });
    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  } finally {
    otherDialog.remove();
  }

  // Local selected game -> cancelable F2 on the focused row opens Edit game data modal
  // (exercises useHotkeys' own preventDefault before invoking the callback).
  row(0).focus();
  const f2 = new KeyboardEvent("keydown", { key: "F2", bubbles: true, cancelable: true });
  await act(async () => {
    row(0).dispatchEvent(f2);
  });
  expect(f2.defaultPrevented).toBe(true);
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(
    "Databases.Game.EditData",
  );
});
