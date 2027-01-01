import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Provider as JotaiProvider, createStore as createJotaiStore } from "jotai";
import { MantineProvider } from "@mantine/core";
import type { AdjacentGame, NormalizedGame } from "@/bindings";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import InfoPanel from "@/components/panels/info/InfoPanel";
import { TabCommandsProvider } from "@/components/tabs/TabCommands";
import { TauriCommandError } from "@/platform/tauri";
import {
  activeTabAtom,
  currentTabAtom,
  hidePreviewMovesAtom,
  tabFamily,
  invisibleFamily,
  lastOpenedAtom,
  recentFilesAtom,
  tabsAtom,
} from "@/state/atoms";
import { removeFileFreshness } from "@/state/fileFreshness";
import { databaseGameOpenedKey } from "@/state/lastOpened";
import { closeTreeStore, createTreeStore, type TreeStore } from "@/state/store/tree";
import { tabStorage } from "@/state/store/tabStorage";
import { WorkspaceTabScope } from "@/state/tabScope";
import { WORKSPACE_STORAGE_KEY } from "@/state/workspace";
import type { DatabaseGameList, Tab } from "@/state/workspaceTypes";
import { press } from "@/tests/keyboard";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { defaultTree } from "@/utils/treeReducer";
import { GameSwitchProvider } from "./FileChapterSwitch";

const mocks = vi.hoisted(() => ({
  collectionForDatabase: vi.fn(async () => null),
  writeDbGame: vi.fn(async () => "c".repeat(64)),
  getAdjacentGame: vi.fn(),
  getDbGame: vi.fn(),
  resolveLinkedGame: vi.fn(),
  lexPgn: vi.fn(),
  readGame: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("react-i18next", async (original) => ({
  ...(await original<typeof import("react-i18next")>()),
  useTranslation: () => ({
    i18n: { language: "en-US" },
    t: (key: string, options?: Record<string, unknown>) =>
      options && "position" in options ? `${key}:${options.position}/${options.total}` : key,
  }),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string; href: string } }) => unknown;
  }) => select({ location: { pathname: "/", href: "/" } }),
}));

vi.mock("@mantine/notifications", () => ({
  notifications: { show: mocks.notify },
}));

vi.mock("@/platform/native", () => ({
  platform: () => "linux",
  error: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  info: vi.fn(),
  debug: vi.fn(),
  trace: vi.fn(),
}));

vi.mock("@/platform/tauri", async () => {
  const actual = await vi.importActual<typeof import("@/platform/tauri")>("@/platform/tauri");
  return {
    ...actual,
    tauri: {
      ...actual.tauri,
      getAdjacentGame: mocks.getAdjacentGame,
      getDbGame: mocks.getDbGame,
      resolveLinkedGame: mocks.resolveLinkedGame,
      inferGameOrientation: vi.fn(async () => null),
      lexPgn: mocks.lexPgn,
      readGame: mocks.readGame,
      collectionForDatabase: mocks.collectionForDatabase,
      writeDbGame: mocks.writeDbGame,
    },
  };
});

vi.mock("@/hooks/useDatabaseList", () => ({
  DATABASE_LIST_KEY: "databases",
  useDatabaseList: () => ({ data: undefined, isLoading: false }),
}));
vi.mock("@/components/panels/info/FileInfo", () => ({ default: () => null }));
vi.mock("@/components/panels/info/FenSearch", () => ({ default: () => null }));
vi.mock("@/components/panels/info/PgnInput", () => ({ default: () => null }));
vi.mock("@/components/common/GameInfo", () => ({ default: () => null }));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
installMatchMediaStub();
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const database = { kind: "database", id: { id: "puzzle-database" } } as const;
const tabId = "44444444-4444-4444-8444-444444444444";
const byDateList: DatabaseGameList = {
  query: { options: { skipCount: false, sort: "date", direction: "desc" }, outcome: "1-0" },
  position: 1,
  count: 3,
};

function game(id: number, extra: Partial<NormalizedGame> = {}): NormalizedGame {
  return {
    id,
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    event: "Puzzles",
    event_id: 1,
    site: "",
    site_id: 1,
    white: `White ${id}`,
    white_id: 1,
    black: `Black ${id}`,
    black_id: 2,
    result: "*",
    moves: "",
    stamp: String(id).repeat(64).slice(0, 64),
    ...extra,
  };
}

function databaseTab(list?: DatabaseGameList, gameId = 10): Tab {
  return {
    name: `White ${gameId} - Black ${gameId}`,
    value: tabId,
    type: "analysis",
    gameOrigin: { kind: "database", database, gameId, ...(list ? { list } : {}) },
  };
}

function adjacent(id: number, position: number | null, byGameNumber = false): AdjacentGame {
  return { game: game(id), position, byGameNumber };
}

function modalButton(label: string) {
  const button = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
    (element) => element.textContent?.trim() === label,
  );
  if (!button) throw new Error(`Missing modal button ${label}`);
  return button;
}

async function settle() {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

describe("GameSwitchProvider database steps", () => {
  let container: HTMLDivElement;
  let root: Root;
  let treeStore: TreeStore;
  let jotaiStore: ReturnType<typeof createJotaiStore>;

  function setup(tab: Tab) {
    sessionStorage.setItem(
      WORKSPACE_STORAGE_KEY,
      JSON.stringify({ version: 1, tabs: [tab], activeTab: tabId }),
    );
    const initial = defaultTree();
    initial.headers = { ...initial.headers, white: "White 10", black: "Black 10" };
    initial.sourceStamp = "a".repeat(64);
    closeTreeStore(tabId);
    tabStorage.seed(tabId, initial);
    treeStore = createTreeStore(tabId, initial);
    jotaiStore.set(tabsAtom, [tab]);
    jotaiStore.set(activeTabAtom, tabId);
  }

  function render(children: React.ReactNode = <div data-testid="analysis-panel" />) {
    return (
      <MantineProvider env="test">
        <JotaiProvider store={jotaiStore}>
          <TabCommandsProvider>
            <TreeStateContext.Provider value={treeStore}>
              <WorkspaceTabScope tabId={tabId}>
                <GameSwitchProvider>{children}</GameSwitchProvider>
              </WorkspaceTabScope>
            </TreeStateContext.Provider>
          </TabCommandsProvider>
        </JotaiProvider>
      </MantineProvider>
    );
  }

  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    jotaiStore = createJotaiStore();
    mocks.getAdjacentGame.mockReset();
    mocks.getDbGame
      .mockReset()
      .mockImplementation(async (_file, id: number) => ({ kind: "found", game: game(id) }));
    mocks.resolveLinkedGame.mockReset().mockResolvedValue(null);
    mocks.lexPgn.mockReset().mockResolvedValue([{ type: "Outcome", value: "*" }]);
    mocks.readGame.mockReset();
    mocks.notify.mockReset();
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    closeTreeStore(tabId);
    removeFileFreshness(tabId);
    tabStorage.flush();
  });

  test("a step asks first while a report runs, and replaces the game once agreed", async () => {
    setup(databaseTab(byDateList));
    mocks.getAdjacentGame.mockResolvedValueOnce(adjacent(11, 2));
    await act(async () => root.render(render()));
    await act(async () => treeStore.getState().setReportInProgress(true));
    press("PageDown");
    await settle();
    expect(mocks.getAdjacentGame).not.toHaveBeenCalled();
    const confirm = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Board.GameNavigation.ReportRunning.Confirm",
    )!;
    await act(async () => confirm.click());
    await settle();
    expect(treeStore.getState().headers).toMatchObject({ white: "White 11" });
  });

  test("PageDown from a non-Info panel replaces the game in the same tab and records it", async () => {
    setup(databaseTab(byDateList));
    jotaiStore.set(hidePreviewMovesAtom, true);
    mocks.getAdjacentGame.mockResolvedValueOnce(adjacent(11, 2));
    await act(async () => root.render(render()));
    expect(container.querySelector('[data-testid="analysis-panel"]')).not.toBeNull();
    expect(jotaiStore.get(invisibleFamily(tabId))).toBe(false);

    press("PageDown");
    await settle();

    expect(mocks.getAdjacentGame).toHaveBeenCalledExactlyOnceWith(
      database,
      {
        query: byDateList.query,
        gameId: 10,
        position: 1,
        count: 3,
        direction: "next",
      },
      { signal: expect.any(AbortSignal) },
    );
    const tabs = jotaiStore.get(tabsAtom);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toMatchObject({
      value: tabId,
      name: "White 11 - Black 11",
      gameOrigin: {
        kind: "database",
        database,
        gameId: 11,
        list: { query: byDateList.query, position: 2, count: 3 },
      },
    });
    expect(treeStore.getState().headers).toMatchObject({ white: "White 11", black: "Black 11" });
    expect(treeStore.getState().sourceStamp).toBe(game(11).stamp);
    // Hidden moves come back for the new game, and the database remembers it as last opened.
    expect(jotaiStore.get(invisibleFamily(tabId))).toBe(true);
    expect(jotaiStore.get(lastOpenedAtom)).toHaveProperty(databaseGameOpenedKey(database, 11));
    expect(jotaiStore.get(recentFilesAtom)[0]).toMatchObject({
      kind: "database",
      database,
      gameId: 11,
      name: "White 11 - Black 11",
    });
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  test("PageUp steps back through a tab without a list in game-number order", async () => {
    setup(databaseTab());
    mocks.getAdjacentGame.mockResolvedValueOnce(adjacent(9, null, true));
    await act(async () => root.render(render()));

    press("PageUp");
    await settle();

    expect(mocks.getAdjacentGame).toHaveBeenCalledExactlyOnceWith(
      database,
      { query: {}, gameId: 10, position: null, count: null, direction: "previous" },
      { signal: expect.any(AbortSignal) },
    );
    const origin = jotaiStore.get(currentTabAtom)?.gameOrigin;
    expect(origin).toMatchObject({ kind: "database", gameId: 9 });
    expect(origin && "list" in origin).toBe(false);
  });

  test("a neighbour found by game number switches the list to game-number order without a position", async () => {
    setup(databaseTab(byDateList));
    mocks.getAdjacentGame.mockResolvedValueOnce(adjacent(14, null, true));
    await act(async () => root.render(render()));

    press("PageDown");
    await settle();

    const origin = jotaiStore.get(currentTabAtom)?.gameOrigin;
    expect(origin).toMatchObject({ kind: "database", gameId: 14 });
    expect(origin?.kind === "database" && origin.list).toEqual({
      query: { options: { skipCount: false, sort: "id", direction: "asc" }, outcome: "1-0" },
    });
  });

  test.each([
    { key: "PageDown", notice: "Board.GameNavigation.LastGame" },
    { key: "PageUp", notice: "Board.GameNavigation.FirstGame" },
  ])("$key at the end of the list shows a notice and keeps the game", async ({ key, notice }) => {
    const tab = databaseTab(byDateList);
    setup(tab);
    mocks.getAdjacentGame.mockResolvedValueOnce(null);
    await act(async () => root.render(render()));
    const before = treeStore.getState();

    press(key);
    await settle();

    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith({ message: notice });
    expect(jotaiStore.get(currentTabAtom)).toEqual(tab);
    expect(treeStore.getState().root).toBe(before.root);
    expect(mocks.getDbGame).not.toHaveBeenCalled();
  });

  test("a failed lookup leaves the tab, its unsaved tree and the last-opened record untouched", async () => {
    const tab = databaseTab(byDateList);
    setup(tab);
    mocks.getAdjacentGame.mockRejectedValue(
      new TauriCommandError({ category: "io", message: "database is locked" }),
    );
    await act(async () => root.render(render()));
    await act(async () => treeStore.getState().setComment("my calculation"));
    const before = treeStore.getState();

    // Discard confirms, but nothing changes until the replacement commits.
    press("PageDown");
    await settle();
    await act(async () => modalButton("Tab.ContinueWithoutSaving").click());
    await settle();

    expect(mocks.notify).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ color: "danger", title: "Common.Error" }),
    );
    expect(jotaiStore.get(currentTabAtom)).toEqual(tab);
    expect(treeStore.getState().root).toBe(before.root);
    expect(treeStore.getState().dirty).toBe(true);
    expect(jotaiStore.get(lastOpenedAtom)).toEqual({});
    expect(jotaiStore.get(recentFilesAtom)).toEqual([]);

    // The tab is still dirty, so a retry asks again.
    press("PageDown");
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(mocks.getAdjacentGame).toHaveBeenCalledOnce();
  });

  test("a dirty tree asks first and Cancel keeps the game", async () => {
    const tab = databaseTab(byDateList);
    setup(tab);
    await act(async () => root.render(render()));
    await act(async () => treeStore.getState().setComment("unsaved idea"));

    press("PageDown");
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(mocks.getAdjacentGame).not.toHaveBeenCalled();

    await act(async () => {
      modalButton("Tab.ContinueWithoutSaving").dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(mocks.getAdjacentGame).not.toHaveBeenCalled();
    expect(jotaiStore.get(currentTabAtom)).toEqual(tab);
    expect(treeStore.getState().dirty).toBe(true);
  });

  test.each([
    { change: "live engine score", asks: false },
    { change: "comment", asks: true },
  ])("a $change while the next game is read asks before the step: $asks", async (row) => {
    setup(databaseTab(byDateList));
    mocks.getAdjacentGame.mockResolvedValueOnce(adjacent(11, 2));
    let finish!: () => void;
    mocks.getDbGame.mockImplementation(
      (_file, id: number) =>
        new Promise((resolve) => (finish = () => resolve({ kind: "found", game: game(id) }))),
    );
    await act(async () => root.render(render()));

    press("PageDown");
    await settle();
    expect(mocks.getDbGame).toHaveBeenCalledOnce();
    await act(async () => {
      if (row.asks) treeStore.getState().setComment("an idea");
      else treeStore.getState().setEngineScore({ value: { type: "cp", value: 30 }, wdl: null });
    });
    finish();
    await settle();

    expect(document.body.querySelector('[role="dialog"]') !== null).toBe(row.asks);
    expect(treeStore.getState().headers.white).toBe(row.asks ? "White 10" : "White 11");
  });

  test("a dirty tree saved in the confirmation is written, then the step goes ahead", async () => {
    setup(databaseTab(byDateList));
    mocks.getAdjacentGame.mockResolvedValueOnce(adjacent(11, 2));
    await act(async () => root.render(render()));
    await act(async () => treeStore.getState().setComment("worth keeping"));

    press("PageDown");
    await settle();
    await act(async () => modalButton("Tab.SaveAndContinue").click());
    await settle();

    expect(mocks.writeDbGame).toHaveBeenCalledOnce();
    expect(mocks.writeDbGame.mock.calls[0].slice(0, 2)).toEqual([database, 10]);
    expect(mocks.getAdjacentGame).toHaveBeenCalledOnce();
    expect(jotaiStore.get(tabsAtom)[0].gameOrigin).toMatchObject({ gameId: 11 });
    expect(treeStore.getState().dirty).toBe(false);
  });

  test("a step with hidden moves moves a Database panel to Info", async () => {
    setup(databaseTab(byDateList));
    jotaiStore.set(hidePreviewMovesAtom, true);
    jotaiStore.set(tabFamily(tabId), "database");
    mocks.getAdjacentGame.mockResolvedValueOnce(adjacent(11, 2));
    await act(async () => root.render(render()));

    press("PageDown");
    await settle();

    expect(jotaiStore.get(tabsAtom)[0].gameOrigin).toMatchObject({ gameId: 11 });
    expect(jotaiStore.get(tabFamily(tabId))).toBe("info");
  });

  test("a neighbour that indexes a linked file game opens in a new tab", async () => {
    const tab = databaseTab(byDateList);
    setup(tab);
    const locator = {
      collection: "22222222-2222-4222-8222-222222222222",
      generation: "live",
      ordinal: 4,
      stamp: "c".repeat(64),
    };
    mocks.getAdjacentGame.mockResolvedValueOnce({
      game: game(11, { linked: locator }),
      position: 2,
      byGameNumber: false,
    });
    mocks.getDbGame.mockImplementation(async (_file, id: number) => ({
      kind: "found",
      game: game(id, { linked: locator }),
    }));
    mocks.resolveLinkedGame.mockResolvedValue({
      locator,
      file: { id: { id: "source-pgn" }, kind: "fileWorkspace" },
      name: "Source.pgn",
      ordinal: 4,
      numGames: 9,
      purpose: "game",
      game: { pgn: "*", stamp: locator.stamp, revision: "live", present: true },
    });
    await act(async () => root.render(render()));
    const before = treeStore.getState();

    press("PageDown");
    await settle();

    const tabs = jotaiStore.get(tabsAtom);
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toEqual(tab);
    expect(tabs[1]?.gameOrigin).toMatchObject({ kind: "file", gameNumber: 4 });
    expect(treeStore.getState().root).toBe(before.root);
  });

  test("Info panel shows the place in the list and disables the step past either edge", async () => {
    setup(databaseTab({ ...byDateList, position: 0 }));
    await act(async () => root.render(render(<InfoPanel />)));
    const previous = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Board.GameNavigation.Previous"]')!;
    const next = () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Board.GameNavigation.Next"]')!;
    const place = () => container.querySelector('[data-testid="database-game-place"]')?.textContent;

    expect(place()).toBe("Board.GameNavigation.Position:1/3");
    expect(previous().disabled).toBe(true);
    expect(next().disabled).toBe(false);

    mocks.getAdjacentGame
      .mockResolvedValueOnce(adjacent(11, 1))
      .mockResolvedValueOnce(adjacent(12, 2));
    await act(async () => next().click());
    await settle();
    expect(place()).toBe("Board.GameNavigation.Position:2/3");
    expect(previous().disabled).toBe(false);
    expect(next().disabled).toBe(false);

    await act(async () => next().click());
    await settle();
    expect(place()).toBe("Board.GameNavigation.Position:3/3");
    expect(previous().disabled).toBe(false);
    expect(next().disabled).toBe(true);
  });

  test("Info panel shows the game number and keeps both steps enabled without a position", async () => {
    setup(databaseTab({ query: byDateList.query }));
    await act(async () => root.render(render(<InfoPanel />)));
    expect(container.querySelector('[data-testid="database-game-place"]')?.textContent).toBe("#10");
    for (const label of ["Board.GameNavigation.Previous", "Board.GameNavigation.Next"]) {
      expect(container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.disabled).toBe(
        false,
      );
    }
  });
});
