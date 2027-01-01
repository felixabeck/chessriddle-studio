import boardTabClasses from "./BoardTab.module.css";
import { openedInBackgroundAtom } from "@/state/openedInBackground";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi, onTestFinished } from "vitest";
import { pressShortcut } from "@/tests/keyboard";
import { MantineProvider } from "@mantine/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { Tab } from "@/state/workspaceTypes";
import type { SuccessDatabaseInfo } from "@/utils/db";
import { installMatchMediaStub } from "@/tests/matchMedia";
import { commitPageTabsAtom } from "@/state/pageTabs";
import { databaseTabStore, recordGameOpenedFrom } from "@/state/store/database";
import { readDatabaseTabs, resetDatabaseTabs } from "@/tests/databaseTabs";
import {
  backgroundReviewStateAtom,
  INITIAL_BACKGROUND_REVIEW_STATE,
} from "@/state/atoms/backgroundReviewState";
import { boardTabId, boardTabPanelId } from "./boardTabDom";
import { installBoardFocusReturn } from "@/utils/boardFocus";
import classes from "./NavigationRow.module.css";
import { buildInAppMenuItems, type InAppMenuEntry } from "@/routes/-appMenu";
import { TabCommandsProvider, useTabCommands } from "./TabCommands";
import NavigationRow from "./NavigationRow";

const fixtures = vi.hoisted(() => ({
  abortGame: vi.fn(),
  closeWorkspaceTab: vi.fn(),
  closeTreeStore: vi.fn(),
  createTreeStore: vi.fn(() => ({
    dispose: fixtures.dispose,
    subscribe: fixtures.subscribe,
    getState: () => ({ dirty: false }),
  })),
  createTab: vi.fn(),
  dispose: vi.fn(),
  subscribe: vi.fn(() => vi.fn()),
  closeReceipt: true,
  commitReceipt: true,
  platform: vi.fn(() => "linux"),
  killEngines: vi.fn(),
  invalidateReportOwner: vi.fn(),
  restoreReportOwner: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
  compact: false,
  overflowing: false,
  tabs: [
    { value: "current", name: "Current", type: "new", gameOrigin: { kind: "none" } },
    { value: "next", name: "Next", type: "new", gameOrigin: { kind: "none" } },
  ] as TabFixture[],
}));

type TabFixture = {
  gameOrigin: Tab["gameOrigin"];
  name: string;
  type: "new" | "play" | "analysis" | "puzzles";
  value: string;
};

vi.mock("@/state/atoms", async () => {
  const { atom } = await vi.importActual<typeof import("jotai")>("jotai");
  const { atomFamily } = await vi.importActual<typeof import("jotai/utils")>("jotai/utils");
  const activeTabAtom = atom<string | null>("current");
  const tabsStateAtom = atom<TabFixture[]>(fixtures.tabs);
  const tabsAtom = atom(
    (get) => get(tabsStateAtom),
    (get, set, update: TabFixture[] | ((tabs: TabFixture[]) => TabFixture[]), active?: string) => {
      if (!fixtures.commitReceipt) return false;
      const tabs = typeof update === "function" ? update(get(tabsStateAtom)) : update;
      set(tabsStateAtom, tabs);
      if (active !== undefined) set(activeTabAtom, active);
      return true;
    },
  );
  return {
    initializeWorkspace: vi.fn(),
    activeTabAtom,
    closeWorkspaceTabAtom: atom(null, (get, set, tabId: string) => {
      if (!fixtures.closeReceipt) return false;
      const tabs = get(tabsAtom).filter((tab) => tab.value !== tabId);
      set(tabsAtom, tabs);
      if (get(activeTabAtom) === tabId) set(activeTabAtom, tabs[0]?.value ?? null);
      fixtures.closeWorkspaceTab(tabId);
      return true;
    }),
    replaceWorkspaceTabAtom: atom(null, () => false),
    copyTabEngineSettingsAtom: atom(null, () => undefined),
    closingTabsAtom: atom<Set<string>>(new Set<string>()),
    fontSizeAtom: atom(100),
    gameIdFamily: atomFamily(() => atom<string | null>(null)),
    gameSessionFamily: atomFamily(() => atom<bigint | null>(null)),
    gameStateFamily: atomFamily(() => atom<"settingUp" | "playing" | "gameOver">("settingUp")),
    pendingGameStartFamily: atomFamily(() => atom<Promise<void> | null>(null)),
    tabsAtom,
  };
});
vi.mock("@/state/keybinds", async (importOriginal) => {
  const { atom } = await vi.importActual<typeof import("jotai")>("jotai");
  return {
    ...(await importOriginal<typeof import("@/state/keybinds")>()),
    firedByNativeMenu: () => false,
    hasCommandModifier: () => true,
    keyMapAtom: atom({
      NEW_TAB: { keys: "mod+t" },
      NEW_ANALYSIS: { keys: "mod+n" },
      CLOSE_TAB: { keys: "mod+w" },
      CYCLE_TABS: { keys: "mod+tab" },
      REVERSE_CYCLE_TABS: { keys: "mod+shift+tab" },
    }),
  };
});
vi.mock("@/platform/native", () => ({
  platform: fixtures.platform,
  warn: vi.fn().mockResolvedValue(undefined),
  getCurrentWebviewWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => undefined,
    minimize: async () => undefined,
    toggleMaximize: async () => undefined,
    close: async () => undefined,
  }),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: { abortGame: fixtures.abortGame, killEngines: fixtures.killEngines },
}));
vi.mock("@/state/store/tree", () => ({
  closeTreeStore: fixtures.closeTreeStore,
  createTreeStore: fixtures.createTreeStore,
  getOrCreateTreeStore: fixtures.createTreeStore,
  invalidateReportOwner: fixtures.invalidateReportOwner,
  restoreReportOwner: fixtures.restoreReportOwner,
}));
vi.mock("@/state/store/tabStorage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/state/store/tabStorage")>();
  return {
    ...actual,
    tabStorage: {
      storageFor: actual.tabStorage.storageFor.bind(actual.tabStorage),
      getStatus: () => ({ kind: "available" }),
    },
  };
});
vi.mock("@/utils/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/tabs")>()),
  createTab: fixtures.createTab,
}));
vi.mock("../files/notifyError", () => ({ notifyUnlessCancelled: fixtures.notifyUnlessCancelled }));
// The database tabs' titles come from the store here, not from a native listing.
vi.mock("@/hooks/useDatabaseList", () => ({ useDatabaseList: () => ({ data: undefined }) }));
vi.mock("@/hooks/useScaledMaxWidth", () => ({
  useScaledMaxWidth: () => fixtures.compact,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string; defaultValue?: string }) =>
      options?.name ? `${key}:${options.name}` : (options?.defaultValue ?? key),
  }),
}));
vi.mock("@hello-pangea/dnd", () => ({
  DragDropContext: ({ children }: { children: ReactNode }) => children,
  Draggable: ({ children }: { children: (provided: Record<string, unknown>) => ReactNode }) =>
    children({ dragHandleProps: {}, draggableProps: {}, innerRef: vi.fn() }),
  Droppable: ({ children }: { children: (provided: Record<string, unknown>) => ReactNode }) =>
    children({ droppableProps: {}, innerRef: vi.fn(), placeholder: null }),
  useMouseSensor: vi.fn(),
  useTouchSensor: vi.fn(),
}));
vi.mock("../common/AppModal", () => ({
  default: ({ opened, children }: { opened: boolean; children: ReactNode }) =>
    opened ? <div role="dialog">{children}</div> : null,
}));
vi.mock("./ConfirmChangesModal", () => ({ default: () => null }));

import { activeTabAtom, tabsAtom } from "@/state/atoms";
import { pageTabsAtom, readPageTabs } from "@/state/pageTabs";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | undefined;
let host: HTMLDivElement | undefined;
const store = getDefaultStore();

const database: SuccessDatabaseInfo = {
  type: "success",
  file: { id: { id: "database-A" }, kind: "database" },
  filename: "database-A.db3",
  title: "Database A",
  description: "",
  player_count: 0,
  event_count: 0,
  game_count: 0,
  storage_size: "0",
  indexed: false,
};

function following(a: Element, b: Element) {
  return (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

async function renderRow({
  path = "/",
  showWindowControls = true,
  menuActions,
  onSendFeedback = () => undefined,
  showPersonalCoach,
  personalCoachOpened,
  onTogglePersonalCoach,
}: {
  path?: string;
  showWindowControls?: boolean;
  menuActions?: InAppMenuEntry[];
  onSendFeedback?: () => void;
  showPersonalCoach?: boolean;
  personalCoachOpened?: boolean;
  onTogglePersonalCoach?: () => void;
} = {}) {
  function Shell() {
    const { newTab } = useTabCommands();
    const actions =
      menuActions ??
      ([
        { id: "new_tab", label: "Menu.File.NewTab", action: newTab, shortcut: "mod+t" },
        {
          id: "open_file",
          label: "Menu.File.OpenFile",
          action: () => undefined,
          shortcut: "mod+o",
        },
        { kind: "separator" },
        { id: "save", label: "Common.Save", action: () => undefined, shortcut: "mod+s" },
        { id: "save_to", label: "Board.Database.Save", action: () => undefined },
        { kind: "separator" },
        { id: "accounts", label: "SideBar.Accounts", action: () => undefined },
        { id: "engines", label: "SideBar.Engines", action: () => undefined },
        { id: "settings", label: "SideBar.Settings", action: () => undefined },
        { kind: "separator" },
        {
          kind: "submenu",
          id: "view",
          label: "Menu.View",
          options: [
            {
              id: "toggle_fullscreen",
              label: "Menu.View.Fullscreen",
              action: () => undefined,
              shortcut: "F11",
            },
          ],
        },
        {
          kind: "submenu",
          id: "help",
          label: "Menu.Help",
          options: [
            { id: "send_feedback", label: "Menu.Help.SendFeedback", action: () => undefined },
            { id: "about", label: "Menu.Help.About", action: () => undefined },
          ],
        },
        { kind: "separator" },
        { id: "exit", label: "Menu.File.Exit", action: () => undefined },
      ] satisfies InAppMenuEntry[]);
    return (
      <NavigationRow
        menuActions={actions}
        showWindowControls={showWindowControls}
        onSendFeedback={onSendFeedback}
        {...(showPersonalCoach !== undefined ? { showPersonalCoach } : {})}
        {...(personalCoachOpened !== undefined ? { personalCoachOpened } : {})}
        {...(onTogglePersonalCoach !== undefined ? { onTogglePersonalCoach } : {})}
      />
    );
  }
  const rootRoute = createRootRoute({
    component: () => (
      <TabCommandsProvider>
        <Shell />
        <Outlet />
      </TabCommandsProvider>
    ),
  });
  const routePaths = [
    "/",
    "/accounts",
    "/library",
    "/databases",
    "/databases/$databaseId",
    "/database-tabs/$tabId",
    "/databasesX",
    "/engines",
    "/settings",
    "/guide",
    "/coach",
  ];
  const routes = routePaths.map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    await router.load();
  });
  await act(async () =>
    root!.render(
      <MantineProvider>
        <RouterProvider router={router} />
      </MantineProvider>,
    ),
  );
  return router;
}

function libraryLink() {
  return host!.querySelector<HTMLAnchorElement>('a[aria-label="SideBar.Library"]')!;
}

function tabs() {
  return [...host!.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')];
}

beforeEach(() => {
  vi.clearAllMocks();
  fixtures.platform.mockReturnValue("linux");
  fixtures.compact = false;
  fixtures.overflowing = false;
  fixtures.commitReceipt = true;
  fixtures.closeReceipt = true;
  fixtures.createTab.mockResolvedValue("created");
  fixtures.killEngines.mockResolvedValue(undefined);
  fixtures.invalidateReportOwner.mockReturnValue({ previous: {}, invalidated: {} });
  fixtures.tabs = [
    { value: "current", name: "Current", type: "new", gameOrigin: { kind: "none" } },
    { value: "next", name: "Next", type: "new", gameOrigin: { kind: "none" } },
  ];
  store.set(tabsAtom, fixtures.tabs);
  store.set(activeTabAtom, "current");
  store.set(pageTabsAtom, () => []);
  installMatchMediaStub();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe(target: Element) {
        Object.defineProperty(target, "scrollWidth", {
          configurable: true,
          get: () => (fixtures.overflowing ? 400 : 100),
        });
        Object.defineProperty(target, "clientWidth", {
          configurable: true,
          get: () => 100,
        });
        this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = undefined;
  host = undefined;
  resetDatabaseTabs();
  sessionStorage.clear();
  vi.unstubAllGlobals();
});

test("the row keeps menu, Library, tabs, New tab, Feedback and window buttons in order", async () => {
  await renderRow();
  const menu = host!.querySelector('[aria-label="Menu.Application.Menu"]')!;
  const library = libraryLink();
  const tablist = host!.querySelector('[role="tablist"]')!;
  const newTab = host!.querySelector('[aria-label="Tab.NewTab"]')!;
  const gap = host!.querySelector("[data-tauri-drag-region]:not(nav)")!;
  const feedback = host!.querySelector('[aria-label="Navigation.Feedback"]')!;
  const minimize = host!.querySelector('[aria-label="Window.Minimize"]')!;
  expect(host!.querySelector("nav")?.hasAttribute("data-tauri-drag-region")).toBe(true);
  expect(tablist.hasAttribute("data-tauri-drag-region")).toBe(false);
  expect(following(menu, library)).toBe(true);
  expect(following(library, tablist)).toBe(true);
  expect(following(tablist, newTab)).toBe(true);
  expect(following(newTab, gap)).toBe(true);
  expect(following(gap, feedback)).toBe(true);
  expect(following(feedback, minimize)).toBe(true);
  expect(host!.querySelector('[aria-label="Tab.AllTabs"]')).toBeNull();
  expect(host!.querySelector("[data-page-tab]")).toBeNull();
});

test("window buttons are omitted when the app does not draw them", async () => {
  await renderRow({ showWindowControls: false });
  expect(host!.querySelector('[aria-label="Window.Minimize"]')).toBeNull();
  expect(host!.querySelector('[aria-label="Window.Close"]')).toBeNull();
  expect(host!.querySelector('[aria-label="Menu.Application.Menu"]')).not.toBeNull();
});

test("New tab navigates to `/` when triggered away from `/` by the row button, the menu entry and the NEW_TAB hotkey", async () => {
  const router = await renderRow({ path: "/library" });
  expect(router.state.location.pathname).toBe("/library");

  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Tab.NewTab"]')!.click();
  });
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(fixtures.createTab).toHaveBeenCalledOnce();

  await act(async () => {
    await router.navigate({ to: "/library" });
  });
  fixtures.createTab.mockClear();
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!.click();
  });
  const newTabItem = [...document.querySelectorAll('[role="menuitem"]')].find((node) =>
    node.textContent?.includes("Menu.File.NewTab"),
  );
  expect(newTabItem).toBeDefined();
  await act(async () => {
    (newTabItem as HTMLElement).click();
  });
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(fixtures.createTab).toHaveBeenCalledOnce();

  await act(async () => {
    await router.navigate({ to: "/library" });
  });
  fixtures.createTab.mockClear();
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "t", code: "KeyT", ctrlKey: true, bubbles: true }),
    );
  });
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(fixtures.createTab).toHaveBeenCalledOnce();
});

test("a tab carries no aria-controls while its panel is not mounted: unselected tabs on `/` and every tab away from `/`", async () => {
  const router = await renderRow({ path: "/" });
  const onBoards = tabs();
  expect(onBoards).toHaveLength(2);
  const selected = onBoards.find((tab) => tab.getAttribute("aria-selected") === "true")!;
  const unselected = onBoards.filter((tab) => tab.getAttribute("aria-selected") === "false");
  expect(selected.getAttribute("aria-controls")).toBe(boardTabPanelId("current"));
  expect(unselected).toHaveLength(1);
  for (const tab of unselected) expect(tab.hasAttribute("aria-controls")).toBe(false);
  expect(onBoards.filter((tab) => tab.tabIndex === 0)).toHaveLength(1);

  await act(async () => {
    await router.navigate({ to: "/library" });
  });
  const away = tabs();
  expect(away).toHaveLength(2);
  for (const tab of away) {
    expect(tab.getAttribute("aria-selected")).toBe("false");
    expect(tab.hasAttribute("aria-controls")).toBe(false);
  }
  expect(away.filter((tab) => tab.tabIndex === 0)).toHaveLength(1);
});

test("away from `/` the single tab stop is the active tab, not the first tab", async () => {
  store.set(activeTabAtom, "next");
  await renderRow({ path: "/library" });
  const away = tabs();
  expect(away.map((tab) => tab.tabIndex)).toEqual([-1, 0]);
  expect(away[1]!.id).toBe(boardTabId("next"));
});

test("clicking a tab away from `/` selects it and navigates home", async () => {
  const router = await renderRow({ path: "/library" });
  await act(async () => {
    tabs()[1]!.click();
  });
  expect(store.get(activeTabAtom)).toBe("next");
  expect(router.state.location.pathname).toBe("/");
});

test("each tab has its own close control that closes that tab", async () => {
  await renderRow();
  const closeNext = host!.querySelector<HTMLButtonElement>('[aria-label="Tab.CloseNamed:Next"]')!;
  expect(closeNext.tabIndex).toBe(-1);
  await act(async () => {
    closeNext.click();
  });
  await vi.waitFor(() => expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("next"));
});

test("a tab opened in the background is lit until its mark ends, and stays unselected", async () => {
  await renderRow();
  const lit = () =>
    [...host!.querySelectorAll("[data-opened-in-background]")].map((item) =>
      item.querySelector("[data-tab-id]")!.getAttribute("data-tab-id"),
    );
  expect(lit()).toEqual([]);
  const scrolled: (string | null)[] = [];
  const scrollIntoView = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    const tab = this.matches("[data-tab-id]") ? this : this.querySelector("[data-tab-id]");
    scrolled.push(tab?.getAttribute("data-tab-id") ?? null);
  };
  onTestFinished(() => {
    Element.prototype.scrollIntoView = scrollIntoView;
  });
  await act(async () => store.set(openedInBackgroundAtom, new Set(["next"])));
  expect(scrolled.at(-1)).toBe("next");
  expect(lit()).toEqual(["next"]);
  expect(tabs()[1]!.closest(`.${boardTabClasses.openedInBackground}`)).not.toBeNull();
  expect(tabs()[1]!.getAttribute("aria-selected")).toBe("false");
  // Of several lit tabs the last in the strip is brought into view, whatever their order.
  scrolled.length = 0;
  await act(async () => store.set(openedInBackgroundAtom, new Set(["next", "current"])));
  expect(lit()).toEqual(["current", "next"]);
  expect(scrolled.at(-1)).toBe("next");
  await act(async () => store.set(openedInBackgroundAtom, new Set<string>()));
  expect(lit()).toEqual([]);
  expect(scrolled.at(-1)).toBe("current");
});

test("middle click closes a board tab without selecting it", async () => {
  const router = await renderRow({ path: "/library" });
  expect(store.get(activeTabAtom)).toBe("current");
  expect(router.state.location.pathname).toBe("/library");
  await act(async () => {
    tabs()[1]!.dispatchEvent(
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
  });
  await vi.waitFor(() => expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("next"));
  expect(store.get(activeTabAtom)).toBe("current");
  expect(router.state.location.pathname).toBe("/library");
});

test("middle click closes a page tab; Library and a right click do not", async () => {
  const router = await renderRow({ path: "/settings" });
  expect(pageTabOrder()).toEqual(["settings"]);

  const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1 });
  await act(async () => {
    pageTab("SideBar.Settings")!.dispatchEvent(press);
  });
  expect(press.defaultPrevented).toBe(true);

  await act(async () => {
    libraryLink().dispatchEvent(
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
  });
  expect(pageTabOrder()).toEqual(["settings"]);
  expect(router.state.location.pathname).toBe("/settings");

  await act(async () => {
    pageTab("SideBar.Settings")!.dispatchEvent(
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2 }),
    );
  });
  expect(pageTabOrder()).toEqual(["settings"]);
  expect(router.state.location.pathname).toBe("/settings");

  await act(async () => {
    pageTab("SideBar.Settings")!.dispatchEvent(
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
  });
  expect(pageTabOrder()).toEqual([]);
  expect(router.state.location.pathname).toBe("/");
});

test("middle click closes an inactive page tab without showing it", async () => {
  const router = await renderRow({ path: "/settings" });
  await act(async () => {
    await router.navigate({ to: "/" });
  });
  expect(pageTabOrder()).toEqual(["settings"]);
  expect(router.state.location.pathname).toBe("/");
  await act(async () => {
    pageTab("SideBar.Settings")!.dispatchEvent(
      new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }),
    );
  });
  expect(pageTabOrder()).toEqual([]);
  expect(router.state.location.pathname).toBe("/");
});

test("the menu lists the in-app entries in order with shortcuts", async () => {
  await renderRow();
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!.click();
  });
  const items = [...document.querySelectorAll('[role="menuitem"]')].map((node) =>
    (node.textContent ?? "").replace(/\s+/g, " ").trim(),
  );
  expect(items).toEqual([
    "Menu.File.NewTabMod+t",
    "Menu.File.OpenFileMod+o",
    "Common.SaveMod+s",
    "Board.Database.Save",
    "SideBar.Accounts",
    "SideBar.Engines",
    "SideBar.Settings",
    "Menu.View",
    "Menu.Help",
    "Menu.File.Exit",
  ]);
});

test("the menu shows the sign a shortcut was recorded with", async () => {
  await renderRow({
    menuActions: [
      { id: "save", label: "Common.Save", shortcut: { keys: "ctrl+slash", label: "-" } },
    ],
  });
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!.click();
  });
  expect(document.querySelector('[role="menuitem"]')?.textContent).toBe("Common.SaveCtrl+-");
});

test("a pointer-opened menu focuses its container, a keyboard-opened one its first item", async () => {
  await renderRow();
  const button = host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!;
  await act(async () => {
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    button.click();
  });
  // A focused item keeps Mantine's highlight (and in WebKit the focus ring) beside the
  // item under the pointer, so a pointer open must leave every item unfocused.
  await vi.waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("menu"));
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
  });
  expect(document.activeElement?.textContent).toContain("Menu.File.NewTab");

  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  // A click without a preceding pointerdown (keyboard Enter/Space, assistive technology)
  // takes the keyboard route, even right after a pointer open.
  await act(async () => {
    button.click();
  });
  await vi.waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("menuitem"));
  expect(document.activeElement?.textContent).toContain("Menu.File.NewTab");
});

test("a closing menu takes the focus back from its entries, not from a control outside", async () => {
  await renderRow();
  const button = host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!;
  const outside = document.createElement("input");
  document.body.append(outside);
  onTestFinished(() => outside.remove());
  const openMenu = async () => {
    await act(async () => button.click());
    await vi.waitFor(() => expect(document.activeElement?.getAttribute("role")).toBe("menuitem"));
  };
  const closeByPressing = async (target: Element, focused: Element) => {
    act(() => {
      target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    });
    // Before any timer: a dialog the choice opens notes the place to return to in this moment.
    expect(document.activeElement).toBe(focused);
    await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
    // Longer than Mantine's own return, 10 ms after the closing.
    await act(() => new Promise((resolve) => setTimeout(resolve, 30)));
  };

  await openMenu();
  await closeByPressing(document.body, button);
  expect(document.activeElement).toBe(button);

  await openMenu();
  outside.focus();
  await closeByPressing(outside, outside);
  expect(document.activeElement).toBe(outside);
});

test("the row leaves focus alone until something has held focus", async () => {
  await renderRow({ path: "/" });
  // Focusing the active tab from code at launch draws the keyboard focus ring on it.
  expect(document.activeElement).toBe(document.body);
  await act(async () => {
    store.set(activeTabAtom, "next");
  });
  expect(document.activeElement).toBe(document.body);
});

test("focus dropped to the body moves to the newly active tab", async () => {
  await renderRow({ path: "/" });
  const first = tabs()[0]!;
  first.focus();
  // A closed tab takes its focused button with it and leaves the body focused.
  first.blur();
  expect(document.activeElement).toBe(document.body);
  await act(async () => {
    store.set(activeTabAtom, "next");
  });
  expect(document.activeElement).toBe(tabs()[1]);
});

/** Drops focus to the body the way closing the focused tab does. */
function dropFocusToBody() {
  const first = tabs()[0]!;
  first.focus();
  first.blur();
  expect(document.activeElement).toBe(document.body);
}

function mountBoardPanel(tabId: string) {
  const panel = document.createElement("div");
  panel.id = boardTabPanelId(tabId);
  const board = document.createElement("div");
  board.tabIndex = -1;
  board.setAttribute("data-board-focus-target", "");
  panel.append(board);
  document.body.append(panel);
  return { panel, board };
}

test("focus dropped to the body moves to the newly active tab's mounted board", async () => {
  await renderRow({ path: "/" });
  const { panel, board } = mountBoardPanel("next");
  try {
    dropFocusToBody();
    await act(async () => {
      store.set(activeTabAtom, "next");
    });
    expect(document.activeElement).toBe(board);
  } finally {
    panel.remove();
  }
});

test("focus dropped to the body stays there while the active analysis or play board mounts", async () => {
  for (const type of ["analysis", "play"] as const) {
    store.set(tabsAtom, [
      { value: "current", name: "Current", type: "new", gameOrigin: { kind: "none" } },
      { value: type, name: "Board", type, gameOrigin: { kind: "none" } },
    ]);
    store.set(activeTabAtom, "current");
    await renderRow({ path: "/" });
    dropFocusToBody();
    await act(async () => {
      store.set(activeTabAtom, type);
    });
    // The board claims focus itself when it mounts (useBoardFocusTarget).
    expect(document.activeElement).toBe(document.body);
    await act(async () => root?.unmount());
    host?.remove();
    root = undefined;
  }
});

test("focus dropped to the body moves to the tab off the boards page and for puzzles", async () => {
  for (const [path, type] of [
    ["/library", "analysis"],
    ["/", "puzzles"],
  ] as const) {
    store.set(tabsAtom, [
      { value: "current", name: "Current", type: "new", gameOrigin: { kind: "none" } },
      { value: "target", name: "Target", type, gameOrigin: { kind: "none" } },
    ]);
    store.set(activeTabAtom, "current");
    await renderRow({ path });
    dropFocusToBody();
    await act(async () => {
      store.set(activeTabAtom, "target");
    });
    expect(document.activeElement).toBe(tabs()[1]);
    await act(async () => root?.unmount());
    host?.remove();
    root = undefined;
  }
});

test("in Tab-key navigation, focus dropped to the body moves to the tab even with a board", async () => {
  const uninstall = installBoardFocusReturn();
  const { panel } = mountBoardPanel("next");
  try {
    await renderRow({ path: "/" });
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    dropFocusToBody();
    await act(async () => {
      store.set(activeTabAtom, "next");
    });
    expect(document.activeElement).toBe(tabs()[1]);
  } finally {
    panel.remove();
    uninstall();
  }
});

test("focus dropped to the body after the row mounts with focus elsewhere moves to the tab", async () => {
  const outside = document.createElement("button");
  document.body.append(outside);
  outside.focus();
  try {
    await renderRow({ path: "/" });
    outside.blur();
    await act(async () => {
      store.set(activeTabAtom, "next");
    });
    expect(document.activeElement).toBe(tabs()[1]);
  } finally {
    outside.remove();
  }
});

test("an active-tab change leaves focus held outside the body alone", async () => {
  await renderRow({ path: "/" });
  const outside = document.createElement("button");
  document.body.append(outside);
  try {
    outside.focus();
    await act(async () => {
      store.set(activeTabAtom, "next");
    });
    expect(document.activeElement).toBe(outside);
  } finally {
    outside.remove();
  }
});

test("arrow keys activate tabs on `/` and only move focus away from `/`", async () => {
  const router = await renderRow({ path: "/" });
  const first = tabs()[0]!;
  first.focus();
  await act(async () => {
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(store.get(activeTabAtom)).toBe("next");
  expect(tabs()[1]!.getAttribute("aria-selected")).toBe("true");

  await act(async () => {
    await router.navigate({ to: "/library" });
  });
  store.set(activeTabAtom, "current");
  await act(async () => {
    await router.navigate({ to: "/library" });
  });
  const awayFirst = tabs()[0]!;
  awayFirst.focus();
  await act(async () => {
    awayFirst.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(store.get(activeTabAtom)).toBe("current");
  expect(document.activeElement).toBe(tabs()[1]);
  await act(async () => {
    tabs()[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  expect(store.get(activeTabAtom)).toBe("next");
  expect(router.state.location.pathname).toBe("/");
});

test("choosing an all-tabs entry selects that tab and navigates to `/`", async () => {
  fixtures.overflowing = true;
  const router = await renderRow({ path: "/library" });
  const allTabs = host!.querySelector<HTMLButtonElement>('[aria-label="Tab.AllTabs"]')!;
  await act(async () => {
    allTabs.click();
  });
  await vi.waitFor(() => {
    const names = [...document.querySelectorAll('[role="menuitem"]')].map((node) =>
      (node.textContent ?? "").trim(),
    );
    expect(names).toEqual(expect.arrayContaining(["Current", "Next"]));
  });
  const next = [...document.querySelectorAll('[role="menuitem"]')].find((node) =>
    (node.textContent ?? "").includes("Next"),
  );
  await act(async () => {
    (next as HTMLElement).click();
  });
  expect(store.get(activeTabAtom)).toBe("next");
  expect(router.state.location.pathname).toBe("/");
});

test("Home and End move focus to the first and last tab and activate on `/`", async () => {
  const router = await renderRow({ path: "/" });
  tabs()[1]!.focus();
  await act(async () => {
    tabs()[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
  });
  expect(document.activeElement).toBe(tabs()[0]);
  expect(store.get(activeTabAtom)).toBe("current");

  await act(async () => {
    tabs()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
  });
  expect(document.activeElement).toBe(tabs()[1]);
  expect(store.get(activeTabAtom)).toBe("next");

  await act(async () => {
    await router.navigate({ to: "/library" });
  });
  store.set(activeTabAtom, "current");
  await act(async () => {
    await router.navigate({ to: "/library" });
  });
  tabs()[0]!.focus();
  await act(async () => {
    tabs()[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
  });
  expect(document.activeElement).toBe(tabs()[1]);
  expect(store.get(activeTabAtom)).toBe("current");
});

test("ContextMenu on a focused tab opens the tab menu", async () => {
  await renderRow();
  const first = tabs()[0]!;
  first.focus();
  await act(async () => {
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "ContextMenu", bubbles: true }));
  });
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent),
  ).toEqual(expect.arrayContaining(["Duplicate tab", "Rename tab", "Close tab"]));
});

test("F2 opens rename and Shift+F10 opens the tab menu under the tab", async () => {
  await renderRow();
  const first = tabs()[0]!;
  first.focus();
  await act(async () => {
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "F2", bubbles: true }));
  });
  expect(host!.querySelector('[role="dialog"]')).not.toBeNull();

  await act(async () => {
    first.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true }),
    );
  });
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent),
  ).toEqual(expect.arrayContaining(["Duplicate tab", "Rename tab", "Close tab"]));
});

function pageTab(label: string) {
  return host!.querySelector<HTMLButtonElement>(`[data-page-tab] [aria-label="${label}"]`);
}

function pageTabOrder() {
  return [...host!.querySelectorAll<HTMLElement>("[data-page-tab]")].map(
    (node) => node.dataset.pageTab,
  );
}

test("the settings page tab appears on settings and its X returns to `/`", async () => {
  const router = await renderRow({ path: "/settings" });
  const item = [...host!.querySelectorAll("[aria-current='page']")].find((node) =>
    node.textContent?.includes("SideBar.Settings"),
  );
  expect(item).toBeDefined();
  const close = host!.querySelector<HTMLButtonElement>(
    '[aria-label="Tab.CloseNamed:SideBar.Settings"]',
  )!;
  await act(async () => {
    close.click();
  });
  expect(router.state.location.pathname).toBe("/");
});

test("a page tab stays open across board switches until its X closes it", async () => {
  const router = await renderRow({ path: "/accounts" });
  expect(pageTabOrder()).toEqual(["accounts"]);
  expect(pageTab("SideBar.Accounts")!.getAttribute("aria-current")).toBe("page");

  await act(async () => {
    tabs()[1].click();
  });
  expect(router.state.location.pathname).toBe("/");
  expect(store.get(activeTabAtom)).toBe("next");
  expect(pageTabOrder()).toEqual(["accounts"]);
  expect(pageTab("SideBar.Accounts")!.hasAttribute("aria-current")).toBe(false);

  await act(async () => {
    pageTab("SideBar.Accounts")!.click();
  });
  expect(router.state.location.pathname).toBe("/accounts");
  expect(pageTab("SideBar.Accounts")!.getAttribute("aria-current")).toBe("page");

  await act(async () => {
    await router.navigate({ to: "/" });
  });
  await act(async () => {
    host!
      .querySelector<HTMLButtonElement>('[aria-label="Tab.CloseNamed:SideBar.Accounts"]')!
      .click();
  });
  expect(pageTabOrder()).toEqual([]);
  expect(router.state.location.pathname).toBe("/");
});

test("page tabs sit between Library and the board tabs in the order they were opened", async () => {
  const router = await renderRow({ path: "/engines" });
  await act(async () => {
    await router.navigate({ to: "/accounts" });
  });
  await act(async () => {
    await router.navigate({ to: "/engines" });
  });
  expect(pageTabOrder()).toEqual(["engines", "accounts"]);
  const pages = [...host!.querySelectorAll("[data-page-tab]")];
  expect(following(libraryLink(), pages[0])).toBe(true);
  expect(following(pages[1], host!.querySelector('[role="tablist"]')!)).toBe(true);
});

test("closing the shown page tab keeps the other page tabs open", async () => {
  const router = await renderRow({ path: "/accounts" });
  await act(async () => {
    await router.navigate({ to: "/settings" });
  });
  await act(async () => {
    host!
      .querySelector<HTMLButtonElement>('[aria-label="Tab.CloseNamed:SideBar.Settings"]')!
      .click();
  });
  expect(router.state.location.pathname).toBe("/");
  expect(pageTabOrder()).toEqual(["accounts"]);
});

test("a page tab returns to where the page was left", async () => {
  const router = await renderRow({ path: "/engines?selected=2" });
  await act(async () => {
    await router.navigate({ to: "/" });
  });
  await act(async () => {
    pageTab("SideBar.Engines")!.click();
  });
  expect(router.state.location.pathname).toBe("/engines");
  expect(router.state.location.searchStr).toBe("?selected=2");
});

test("opening a page writes its tab to the session", async () => {
  await renderRow({ path: "/accounts" });
  expect(readPageTabs(sessionStorage)).toEqual(["accounts"]);
});

test("CLOSE_TAB on a page tab returns home and does nothing on Library", async () => {
  const router = await renderRow({ path: "/settings" });
  await act(async () => {
    pressShortcut("mod+w");
  });
  expect(router.state.location.pathname).toBe("/");
  expect(pageTabOrder()).toEqual([]);
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();

  await act(async () => {
    await router.navigate({ to: "/library" });
  });
  await act(async () => {
    pressShortcut("mod+w");
  });
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
  expect(router.state.location.pathname).toBe("/library");
});

test("overflowing tabs reveal the all-tabs button", async () => {
  fixtures.overflowing = true;
  await renderRow();
  const allTabs = host!.querySelector<HTMLButtonElement>('[aria-label="Tab.AllTabs"]')!;
  expect(allTabs).not.toBeNull();
  await act(async () => {
    allTabs.click();
  });
  await vi.waitFor(() => {
    const names = [...document.querySelectorAll('[role="menuitem"]')].map((node) =>
      (node.textContent ?? "").trim(),
    );
    expect(names).toEqual(expect.arrayContaining(["Current", "Next"]));
  });
});

test("compact mode keeps Library and Feedback names for assistive tech", async () => {
  fixtures.compact = true;
  await renderRow();
  expect(host!.querySelector("nav")!.classList.contains(classes.compact)).toBe(true);
  expect(libraryLink().getAttribute("aria-label")).toBe("SideBar.Library");
  expect(host!.querySelector('[aria-label="Navigation.Feedback"]')).not.toBeNull();
});

test("opens feedback without navigating", async () => {
  const onSendFeedback = vi.fn();
  const router = await renderRow({ path: "/library", onSendFeedback });
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Navigation.Feedback"]')!.click();
  });
  expect(onSendFeedback).toHaveBeenCalledTimes(1);
  expect(router.state.location.pathname).toBe("/library");
});

const TAB_A = "8b0c8f0e-5f3a-4f0e-9d3e-aaaaaaaaaaaa";
const TAB_B = "8b0c8f0e-5f3a-4f0e-9d3e-bbbbbbbbbbbb";

/** Opens database tabs showing `database`, in order. */
function seedDatabaseTabs(...ids: string[]) {
  getDefaultStore().set(
    commitPageTabsAtom,
    (value) => ({
      ...value,
      databases: ids.map((id) => ({ id, database: database.file })),
    }),
    "failOpen",
  );
  for (const id of ids) databaseTabStore(id)!.getState().hydrateDatabase(database);
}

function databaseTab(id: string) {
  return host!.querySelector<HTMLElement>(`[data-database-tab="${id}"]`);
}

test("the Library link always leads to the Library, also while a database tab is shown", async () => {
  seedDatabaseTabs(TAB_A);
  const router = await renderRow({ path: "/library" });
  await act(async () => {
    await router.navigate({ to: "/database-tabs/$tabId", params: { tabId: TAB_A } });
  });
  expect(libraryLink().getAttribute("href")).toBe("/library");
  expect(libraryLink().getAttribute("aria-current")).toBeNull();
  expect(databaseTab(TAB_A)!.querySelector("a")!.getAttribute("aria-current")).toBe("page");
});

test("marks the Library and old database routes current, never a database tab", async () => {
  seedDatabaseTabs(TAB_A);
  const router = await renderRow();
  for (const [to, current] of [
    ["/databases", true],
    ["/library", true],
    [`/database-tabs/${TAB_A}`, false],
    ["/settings", false],
    ["/databasesX", false],
  ] as const) {
    await act(async () => {
      await router.navigate({ to: to as string });
    });
    expect(libraryLink().getAttribute("href")).toBe("/library");
    expect(libraryLink().getAttribute("aria-current")).toBe(current ? "page" : null);
    expect(libraryLink().classList.contains(classes.current)).toBe(current);
  }
});

test("each database tab is its own closable tab, labelled with the database and what it shows", async () => {
  seedDatabaseTabs(TAB_A, TAB_B);
  await renderRow({ path: "/library" });
  expect(databaseTab(TAB_A)).not.toBeNull();
  expect(databaseTab(TAB_B)).not.toBeNull();
  const label = (id: string) => databaseTab(id)!.querySelector("a")!.getAttribute("aria-label");
  expect(label(TAB_A)).toBe(database.title);
  await act(async () => {
    const view = databaseTabStore(TAB_B)!.getState();
    view.setActiveTab("players");
    databaseTabStore(TAB_B)!.getState().setPlayersSelectedPlayer(7, "Carlsen, Magnus");
  });
  expect(label(TAB_B)).toBe(`${database.title} · Carlsen, Magnus`);
  expect(label(TAB_A)).toBe(database.title);
  await act(async () => {
    databaseTabStore(TAB_B)!.getState().setActiveTab("tournaments");
    databaseTabStore(TAB_B)!.getState().setTournamentsSelectedTournament(3, "Tata Steel 2024");
  });
  expect(label(TAB_B)).toBe(`${database.title} · Tata Steel 2024`);
  await act(async () => databaseTabStore(TAB_B)!.getState().setActiveTab("games"));
  expect(label(TAB_B)).toBe(database.title);
});

test("closing a shown database tab returns to where the user came from, not to itself", async () => {
  seedDatabaseTabs(TAB_A, TAB_B);
  const router = await renderRow({ path: "/" });
  await act(async () => {
    await router.navigate({ to: "/database-tabs/$tabId", params: { tabId: TAB_A } });
  });
  await act(async () => {
    await router.navigate({ to: "/database-tabs/$tabId", params: { tabId: TAB_B } });
  });
  await act(async () => {
    databaseTab(TAB_B)!
      .querySelector<HTMLButtonElement>('button[aria-label^="Tab.CloseNamed"]')!
      .click();
  });
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  expect(readDatabaseTabs().map((record) => record.id)).toEqual([TAB_A]);
  expect(databaseTabStore(TAB_B)).toBeNull();
});

test("closing the last board tab falls back to the latest shown open database tab, however often another was shown", async () => {
  seedDatabaseTabs(TAB_A, TAB_B);
  const router = await renderRow({ path: "/" });
  const show = async (to: string) =>
    act(async () => {
      await router.navigate({ to });
    });
  await show(`/database-tabs/${TAB_B}`);
  for (let round = 0; round < 25; round++) {
    await show("/");
    await show(`/database-tabs/${TAB_A}`);
  }
  await act(async () => {
    databaseTab(TAB_A)!
      .querySelector<HTMLButtonElement>('button[aria-label^="Tab.CloseNamed"]')!
      .click();
  });
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/"));
  for (const name of ["Current", "Next"]) {
    const close = host!.querySelector<HTMLButtonElement>(`[aria-label="Tab.CloseNamed:${name}"]`);
    await act(async () => close?.click());
  }
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/database-tabs/${TAB_B}`));
});

test("closing the last board tab returns to the database tab last shown, even after Coach", async () => {
  seedDatabaseTabs(TAB_A);
  const router = await renderRow({ path: "/coach" });
  for (const to of [`/database-tabs/${TAB_A}`, "/coach", "/"]) {
    await act(async () => {
      await router.navigate({ to });
    });
  }
  for (const name of ["Current", "Next"]) {
    const close = host!.querySelector<HTMLButtonElement>(`[aria-label="Tab.CloseNamed:${name}"]`);
    await act(async () => close?.click());
  }
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/database-tabs/${TAB_A}`));
});

test("closing the last board tab without a database tab returns to Coach when it came last", async () => {
  const router = await renderRow({ path: "/library" });
  for (const to of ["/coach", "/settings", "/"]) {
    await act(async () => {
      await router.navigate({ to });
    });
  }
  for (const name of ["Current", "Next"]) {
    const close = host!.querySelector<HTMLButtonElement>(`[aria-label="Tab.CloseNamed:${name}"]`);
    await act(async () => close?.click());
  }
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/coach"));
});

test("closing the last board returns to the database tab its game came from, even after another was shown", async () => {
  seedDatabaseTabs(TAB_A, TAB_B);
  const router = await renderRow({ path: "/" });
  recordGameOpenedFrom(TAB_A, "next");
  await act(async () => {
    await router.navigate({ to: "/database-tabs/$tabId", params: { tabId: TAB_B } });
  });
  await act(async () => {
    await router.navigate({ to: "/" });
  });
  for (const name of ["Current", "Next"]) {
    const close = host!.querySelector<HTMLButtonElement>(`[aria-label="Tab.CloseNamed:${name}"]`);
    await act(async () => close?.click());
  }
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/database-tabs/${TAB_A}`));
});

test("a last board without an origin falls back to the latest shown tab, not an earlier board's origin", async () => {
  seedDatabaseTabs(TAB_A, TAB_B);
  const router = await renderRow({ path: "/" });
  recordGameOpenedFrom(TAB_A, "current");
  await act(async () =>
    host!.querySelector<HTMLButtonElement>('[aria-label="Tab.CloseNamed:Current"]')!.click(),
  );
  await act(async () => {
    await router.navigate({ to: "/database-tabs/$tabId", params: { tabId: TAB_B } });
  });
  await act(async () => {
    await router.navigate({ to: "/" });
  });
  await act(async () =>
    host!.querySelector<HTMLButtonElement>('[aria-label="Tab.CloseNamed:Next"]')!.click(),
  );
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/database-tabs/${TAB_B}`));
});

test("CLOSE_TAB on a shown database tab closes it, not a board tab", async () => {
  seedDatabaseTabs(TAB_A);
  const router = await renderRow({ path: "/library" });
  await act(async () => {
    await router.navigate({ to: "/database-tabs/$tabId", params: { tabId: TAB_A } });
  });
  await act(async () => {
    pressShortcut("mod+w");
  });
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/library"));
  expect(readDatabaseTabs()).toEqual([]);
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
});

test("the guide page tab shows with its label and closing it returns to the previous place", async () => {
  const router = await renderRow({ path: "/library" });
  await act(async () => {
    await router.navigate({ to: "/guide" });
  });
  expect(pageTabOrder()).toEqual(["guide"]);
  const guideButton = pageTab("Guide.Title")!;
  expect(guideButton).not.toBeNull();
  expect(guideButton.getAttribute("aria-current")).toBe("page");
  expect(guideButton.querySelector("svg.lucide-info")).not.toBeNull();
  expect(readPageTabs(sessionStorage)).toEqual(["guide"]);

  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Tab.CloseNamed:Guide.Title"]')!.click();
  });
  expect(router.state.location.pathname).toBe("/library");
  expect(pageTabOrder()).toEqual([]);
  expect(readPageTabs(sessionStorage)).toEqual([]);
});

function menuItem(label: string) {
  return document.querySelector<HTMLElement>(`[role="menuitem"][aria-label="${label}"]`)!;
}

test("a submenu opens from the keyboard, returns with the left arrow, and closes the menu on choosing", async () => {
  const about = vi.fn();
  await renderRow({
    menuActions: [
      { id: "new_tab", label: "New Tab" },
      {
        kind: "submenu",
        id: "help",
        label: "Help",
        options: [
          { id: "guide", label: "Guide" },
          { id: "about", label: "About", action: about },
        ],
      },
    ],
  });
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!.click();
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(menuItem("New Tab")));
  expect(menuItem("Guide")).toBeNull();
  expect(menuItem("Help").getAttribute("aria-haspopup")).toBe("menu");

  const press = (key: string) =>
    act(async () => {
      document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    });
  await press("ArrowDown");
  expect(document.activeElement).toBe(menuItem("Help"));
  // Enter and Space reach a button as a click without a pointer.
  await act(async () => menuItem("Help").click());
  await vi.waitFor(() => expect(document.activeElement).toBe(menuItem("Guide")));
  expect(menuItem("Help").getAttribute("aria-expanded")).toBe("true");

  await press("ArrowLeft");
  await vi.waitFor(() => expect(document.activeElement).toBe(menuItem("Help")));
  await vi.waitFor(() => expect(menuItem("Guide")).toBeNull());

  await press("ArrowRight");
  await vi.waitFor(() => expect(document.activeElement).toBe(menuItem("Guide")));
  await press("ArrowDown");
  expect(document.activeElement).toBe(menuItem("About"));
  await act(async () => menuItem("About").click());
  expect(about).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
});

test("a disabled menu entry is greyed out, skipped by the arrow keys and does nothing", async () => {
  const save = vi.fn();
  await renderRow({
    menuActions: [
      { id: "new_tab", label: "New Tab" },
      { id: "save", label: "Save", disabled: true, action: save },
      { id: "about", label: "About" },
    ],
  });
  const button = host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!;
  button.focus();
  await act(async () => button.click());
  await vi.waitFor(() => expect(document.activeElement).toBe(menuItem("New Tab")));
  expect(menuItem("Save").matches(":disabled")).toBe(true);
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
  });
  expect(document.activeElement).toBe(menuItem("About"));
  await act(async () => menuItem("Save").click());
  expect(save).not.toHaveBeenCalled();
});

test("Escape in a submenu closes the menu and gives the focus back to its button", async () => {
  await renderRow({
    menuActions: [
      {
        kind: "submenu",
        id: "help",
        label: "Help",
        options: [{ id: "guide", label: "Guide" }],
      },
    ],
  });
  const button = host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!;
  button.focus();
  await act(async () => button.click());
  await vi.waitFor(() => expect(document.activeElement).toBe(menuItem("Help")));
  await act(async () => menuItem("Help").click());
  await vi.waitFor(() => expect(document.activeElement).toBe(menuItem("Guide")));

  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  // Without waiting for a timer: none has to bring the focus back.
  expect(document.activeElement).toBe(button);
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

test("a tap opens a submenu even when no hover came first", async () => {
  await renderRow();
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!.click();
  });
  await vi.waitFor(() => expect(menuItem("Menu.Help")).not.toBeNull());
  await act(async () => {
    menuItem("Menu.Help").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  await vi.waitFor(() => expect(menuItem("Menu.Help.About")).not.toBeNull());
});

test("a click on a submenu that hover already opened keeps the focus out of its list", async () => {
  await renderRow();
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!.click();
  });
  await vi.waitFor(() => expect(document.activeElement).toBe(menuItem("Menu.File.NewTab")));
  await act(async () => {
    menuItem("Menu.Help").dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
  await vi.waitFor(() => expect(menuItem("Menu.Help").getAttribute("aria-expanded")).toBe("true"));
  await act(async () => {
    menuItem("Menu.Help").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  // Mantine moves the focus into a list 16 ms after the right arrow opened it.
  await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(document.activeElement).toBe(menuItem("Menu.File.NewTab"));
});

test("every in-app menu item has a muted 14px aria-hidden icon and keeps its accessible name", async () => {
  const actions = buildInAppMenuItems({
    t: (key) => key,
    isMacOS: false,
    showCoach: true,
    showBoardLayouts: true,
    showBoardTabsItem: true,
    showPhotoGame: true,
    newTabShortcut: "Ctrl+T",
    newAnalysisShortcut: "Ctrl+N",
    photoGameShortcut: "Ctrl+Shift+P",
    openFileShortcut: "Ctrl+O",
    saveShortcut: "Ctrl+S",
    printShortcut: "Ctrl+P",
    focusMode: { on: false, shortcut: "Ctrl+Shift+F" },
    callbacks: {
      about: () => undefined,
      sendFeedback: () => undefined,
      openGuide: () => undefined,
      askCoach: () => undefined,
      createNewTab: () => undefined,
      newAnalysis: () => undefined,
      openPhotoGame: () => undefined,
      openBook: () => undefined,
      openNewFile: () => undefined,
      saveGame: () => undefined,
      printGame: () => undefined,
      saveGameTo: () => undefined,
      openCoach: () => undefined,
      openAccounts: () => undefined,
      openEngines: () => undefined,
      openSettings: () => undefined,
      exit: () => undefined,
      toggleFullscreen: () => undefined,
      toggleFocusMode: () => undefined,
      saveLayoutAs: () => undefined,
      manageLayouts: () => undefined,
      showTabs: () => undefined,
    },
  });

  // In document order: an open submenu's list sits right after its entry.
  const itemActions = actions.flatMap((entry) =>
    entry.kind === "separator"
      ? []
      : entry.kind === "submenu"
        ? [entry, ...entry.options]
        : [entry],
  );
  for (const action of itemActions) {
    expect(action.id).toBeTruthy();
  }

  await renderRow({ menuActions: actions });
  await act(async () => {
    host!.querySelector<HTMLButtonElement>('[aria-label="Menu.Application.Menu"]')!.click();
  });
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
  await act(async () => {
    for (const label of ["Menu.View", "Menu.Help"]) menuItem(label).click();
  });
  await vi.waitFor(() => {
    expect(document.querySelectorAll('[role="menuitem"]')).toHaveLength(itemActions.length);
  });

  const rendered = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
  expect(rendered.map((node) => node.getAttribute("aria-label"))).toEqual(
    itemActions.map((action) => action.label),
  );
  const expectedIcons: Record<string, string> = {
    new_tab: "lucide-plus",
    new_analysis: "lucide-square-plus",
    game_from_photo: "lucide-camera",
    open_file: "lucide-folder-open",
    open_book: "lucide-book-open-text",
    save: "lucide-save",
    save_to: "lucide-database",
    print: "lucide-printer",
    accounts: "lucide-user",
    engines: "lucide-brain",
    settings: "lucide-settings",
    toggle_fullscreen: "lucide-maximize",
    toggle_focus_mode: "lucide-panel-top-close",
    save_layout_as: "lucide-bookmark-plus",
    manage_layouts: "lucide-layout-grid",
    show_tabs: "lucide-panel-top",
    view: "lucide-app-window",
    help: "lucide-circle-question-mark",
    guide: "lucide-info",
    ask_coach: "lucide-messages-square",
    send_feedback: "lucide-message-square-plus",
    about: "lucide-castle",
    exit: "lucide-log-out",
  };
  expect(itemActions.map((action) => action.id).sort()).toEqual(Object.keys(expectedIcons).sort());
  rendered.forEach((menuItem, index) => {
    const id = itemActions[index].id!;
    expect({
      id,
      icon: menuItem.querySelector("svg")?.classList.contains(expectedIcons[id]),
    }).toEqual({
      id,
      icon: true,
    });
  });
  for (const menuItem of rendered) {
    const icon = menuItem.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon!.getAttribute("aria-hidden")).toBe("true");
    expect(icon!.getAttribute("width")).toBe("0.875rem");
    expect(icon!.getAttribute("height")).toBe("0.875rem");
    expect(icon!.getAttribute("stroke")).toBe("var(--mantine-color-dimmed)");
  }
});

test("pinned Coach link shows quiet activity mark only while background reviewer is reviewing", async () => {
  const defaultStore = getDefaultStore();
  defaultStore.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
  await renderRow({ path: "/" });

  expect(host!.querySelector('[data-testid="coach-review-activity-mark"]')).toBeNull();

  await act(async () => {
    defaultStore.set(backgroundReviewStateAtom, {
      ...INITIAL_BACKGROUND_REVIEW_STATE,
      phase: "reviewing",
    });
  });

  expect(host!.querySelector('[data-testid="coach-review-activity-mark"]')).not.toBeNull();

  await act(async () => {
    defaultStore.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
  });

  expect(host!.querySelector('[data-testid="coach-review-activity-mark"]')).toBeNull();
});

test("Ask the Coach button reflects showPersonalCoach and personalCoachOpened state (C6, C10)", async () => {
  const onTogglePersonalCoach = vi.fn();

  // Closed state: visible with aria-pressed="false" and no data-active.
  await renderRow({
    path: "/coach",
    showPersonalCoach: true,
    personalCoachOpened: false,
    onTogglePersonalCoach,
  });

  const closedBtn = host!.querySelector<HTMLButtonElement>(
    'button[aria-label="Navigation.AskCoach"]',
  );
  expect(closedBtn).not.toBeNull();
  expect(closedBtn!.getAttribute("aria-pressed")).toBe("false");
  expect(closedBtn!.hasAttribute("data-active")).toBe(false);

  await act(async () => {
    closedBtn!.click();
  });
  expect(onTogglePersonalCoach).toHaveBeenCalledTimes(1);

  // Opened state: aria-pressed="true" and data-active="true".
  await renderRow({
    path: "/coach",
    showPersonalCoach: true,
    personalCoachOpened: true,
    onTogglePersonalCoach,
  });

  const openBtn = host!.querySelector<HTMLButtonElement>(
    'button[aria-label="Navigation.AskCoach"]',
  );
  expect(openBtn).not.toBeNull();
  expect(openBtn!.getAttribute("aria-pressed")).toBe("true");
  expect(openBtn!.getAttribute("data-active")).toBe("true");

  // Absent when showPersonalCoach is false.
  await renderRow({
    path: "/coach",
    showPersonalCoach: false,
    personalCoachOpened: true,
    onTogglePersonalCoach,
  });

  expect(host!.querySelector('button[aria-label="Navigation.AskCoach"]')).toBeNull();
});

test("header renders identically with showPersonalCoach false vs personal-coach props omitted (C10)", async () => {
  const normalizeMantineIds = (html: string) => html.replace(/mantine-[a-z0-9]+/g, "mantine-id");

  await renderRow({ path: "/coach" });
  const htmlWithoutProps = normalizeMantineIds(host!.innerHTML);

  await renderRow({
    path: "/coach",
    showPersonalCoach: false,
    personalCoachOpened: false,
    onTogglePersonalCoach: vi.fn(),
  });
  const htmlWithFalse = normalizeMantineIds(host!.innerHTML);

  expect(htmlWithFalse).toBe(htmlWithoutProps);
  expect(host!.querySelector('button[aria-label="Navigation.AskCoach"]')).toBeNull();
});
