import { MantineProvider } from "@mantine/core";
import { getDefaultStore } from "jotai";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { commitPageTabsAtom, PAGE_TABS_STORAGE_KEY } from "@/state/pageTabs";
import { databaseTabStore, resetDatabaseTabStoresForTests } from "@/state/store/database";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { installResizeObserverStub } from "@/tests/resizeObserver";
import type { DatabaseList, SuccessDatabaseInfo } from "@/utils/db";
import DatabaseView from "./DatabaseView";

const TAB = "8b0c8f0e-5f3a-4f0e-9d3e-111111111111";

const mocks = vi.hoisted(() => ({
  data: undefined as DatabaseList | undefined,
  report: vi.fn(),
  navigate: vi.fn(),
  requestKeys: vi.fn(),
  mutate: vi.fn(),
}));
vi.mock("@/platform/native", () => ({ platform: () => "linux", warn: vi.fn(), error: vi.fn() }));
vi.mock("@/state/persistError", () => ({ reportPersistError: mocks.report }));
vi.mock("@/hooks/useDatabaseList", () => ({
  useDatabaseList: () => ({ data: mocks.data, mutate: mocks.mutate }),
}));
vi.mock("@/state/linkedCollections", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/state/linkedCollections")>()),
  useCollectionCurrency: () => ({ collection: { status: "ready" } }),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@tanstack/react-router", () => ({
  useParams: () => ({ tabId: TAB }),
  useNavigate: () => mocks.navigate,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("swr", async (original) => ({
  ...(await original<typeof import("swr")>()),
  default: (key: unknown) => {
    // Observe the real GameTable request key without starting a native query.
    mocks.requestKeys(key);
    return { data: { data: [], count: 0 }, isLoading: false };
  },
}));
vi.mock("./GridLayout", () => ({
  default: ({ table }: { table: ReactNode }) => <div data-game-table>{table}</div>,
}));
vi.mock("mantine-datatable", () => ({ DataTable: () => <div>games table</div> }));
vi.mock("./GameCard", () => ({ default: () => null }));
vi.mock("./PlayerTable", () => ({ default: () => <div data-player-table>players table</div> }));
vi.mock("./TournamentTable", () => ({
  default: () => <div data-tournament-table>tournaments table</div>,
}));

installMatchMediaStub();
installResizeObserverStub();
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const fresh: SuccessDatabaseInfo = {
  type: "success",
  file: { id: { id: "db-1" }, kind: "database" },
  filename: "selected.db3",
  title: "Fresh database",
  description: "",
  player_count: 0,
  event_count: 0,
  game_count: 0,
  storage_size: "0",
  indexed: false,
  collection: {
    id: "collection",
    name: "Games",
    file: { id: { id: "collection-file" }, kind: "fileWorkspace" },
    database: { id: { id: "db-1" }, kind: "database" },
    account: null,
    status: "ready",
    generation: "next-generation",
    omitted: 0,
    retiredDatabase: null,
    fetchSinceMs: null,
  },
};

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  resetDatabaseTabStoresForTests();
  getDefaultStore().set(commitPageTabsAtom, () => ({ pages: [], databases: [] }), "refuse");
  mocks.data = {
    databases: [fresh],
    unread: [],
    folders: [],
    workspaceFilenames: [],
    root: { id: { id: "root" }, kind: "databaseRoot" },
  };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root.unmount());
  host.remove();
  resetDatabaseTabStoresForTests();
  sessionStorage.clear();
});

async function render() {
  await act(async () =>
    root.render(
      <MantineProvider>
        <DatabaseView />
      </MantineProvider>,
    ),
  );
}

function openTab(view?: unknown) {
  getDefaultStore().set(
    commitPageTabsAtom,
    () => ({
      pages: [],
      databases: [{ id: TAB, database: fresh.file, ...(view ? { view } : {}) }],
    }),
    "refuse",
  );
  return databaseTabStore(TAB)!;
}

test("a refused view write of a shown tab is not published and is reported once", async () => {
  const store = openTab();
  await render();
  expect(store.getState().database).toEqual(fresh);
  const before = store.getState();
  const seeded = sessionStorage.getItem(PAGE_TABS_STORAGE_KEY);
  const nativeSetItem = Storage.prototype.setItem;
  const refused = vi.fn(() => {
    throw new DOMException("quota", "QuotaExceededError");
  });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    if (this === sessionStorage && key === PAGE_TABS_STORAGE_KEY) return refused();
    return nativeSetItem.call(this, key, value);
  });
  let admitted: boolean | undefined;
  await act(async () => {
    admitted = store.getState().setActiveTab("players");
  });
  expect(admitted).toBe(false);
  expect(refused).toHaveBeenCalledOnce();
  expect(mocks.report).toHaveBeenCalledOnce();
  expect(store.getState()).toBe(before);
  expect(sessionStorage.getItem(PAGE_TABS_STORAGE_KEY)).toBe(seeded);
});

test("a restored tab meets the listing without a write and keeps its stored view", async () => {
  const store = openTab({
    activeTab: "players",
    games: {
      isFilterExpanded: false,
      listMode: "paged",
      selectedGameId: 7,
      query: {
        options: { skipCount: false, page: 3, pageSize: 25, sort: "id", direction: "asc" },
        player1: 42,
        sides: "WhiteBlack",
      },
    },
  });
  const writes = vi.spyOn(Storage.prototype, "setItem");
  await render();
  expect(store.getState().database).toEqual(fresh);
  expect(store.getState().activeTab).toBe("players");
  expect(store.getState().games.selectedGameId).toBe(7);
  expect(store.getState().games.query.options?.page).toBe(3);
  expect(store.getState().games.query.player1).toBe(42);
  expect(writes.mock.calls.filter(([key]) => key === PAGE_TABS_STORAGE_KEY)).toHaveLength(0);
});
