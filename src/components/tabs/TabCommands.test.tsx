import { defaultTree } from "@/utils/treeReducer";
import { act, useLayoutEffect, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getDefaultStore } from "jotai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { keyMapAtom } from "@/state/keybinds";
import { pressShortcut } from "@/tests/keyboard";
import type { TabTreeStorageStatus } from "@/state/store/tabStorage";
import type { Tab } from "@/state/workspaceTypes";
import { TabCommandsProvider, useTabCommands, type TabCommands } from "./TabCommands";

const fixtures = vi.hoisted(() => ({
  abortGame: vi.fn(),
  closeWorkspaceTab: vi.fn(),
  replaceWorkspaceTab: vi.fn(),
  copyTabEngineSettings: vi.fn(),
  replaceReceipt: true,
  modalProps: null as null | {
    pendingClose: { tabId: string; intent: string } | null;
    onDiscard: () => void;
    onSaved: () => void;
    onCancel: () => void;
  },
  closeTreeStore: vi.fn(),
  createTreeStore: vi.fn<(...args: any[]) => any>(() => ({
    subscribe: fixtures.subscribe,
    getState: () => ({ dirty: fixtures.dirty }),
  })),
  createTab: vi.fn(),
  cloneDurable: vi.fn(),
  readForClone: vi.fn(),
  seed: vi.fn(),
  removeTreeSafely: vi.fn(() => true),
  recordFailedAdmission: vi.fn(),
  readPastedGame: vi.fn(),
  showNotification: vi.fn(),
  getStatus: vi.fn((key: string) => fixtures.treeStatuses.get(key) ?? fixtures.treeStatus),
  treeStatus: { kind: "available" } as TabTreeStorageStatus,
  treeStatuses: new Map<string, TabTreeStorageStatus>(),
  subscribe: vi.fn(() => vi.fn()),
  dirty: false,
  event: "",
  closeReceipt: true,
  commitReceipt: true,
  platform: vi.fn(() => "linux"),
  killEngines: vi.fn(),
  invalidateReportOwner: vi.fn(),
  restoreReportOwner: vi.fn(),
  notifyUnlessCancelled: vi.fn(),
  navigate: vi.fn(),
  pathname: "/",
  href: null as string | null,
  reactiveRouter: false,
  routeListeners: new Set<() => void>(),
  navigateImpl: (options: { to?: string; href?: string; replace?: boolean }) => {
    const result = fixtures.navigate(options);
    if (fixtures.reactiveRouter && typeof options?.to === "string") {
      fixtures.pathname = options.to;
      fixtures.href = options.to;
      for (const listener of fixtures.routeListeners) listener();
    }
    return result instanceof Promise ? result : Promise.resolve();
  },
  tabs: [
    { value: "current", name: "Current", type: "new", gameOrigin: { kind: "none" } },
    { value: "next", name: "Next", type: "new", gameOrigin: { kind: "none" } },
  ] as TabFixture[],
}));

type TabFixture = {
  gameOrigin: Tab["gameOrigin"];
  name: string;
  type: Tab["type"];
  value: string;
  treeKey?: string;
  explorer?: Tab["explorer"];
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
    replaceWorkspaceTabAtom: atom(
      null,
      (get, set, tabId: string, successor: TabFixture, onCommitted?: () => void) => {
        if (!fixtures.replaceReceipt) return false;
        set(
          tabsAtom,
          get(tabsAtom).map((tab) => (tab.value === tabId ? successor : tab)),
        );
        if (get(activeTabAtom) === tabId) set(activeTabAtom, successor.value);
        fixtures.replaceWorkspaceTab(tabId, successor);
        onCommitted?.();
        return true;
      },
    ),
    copyTabEngineSettingsAtom: atom(null, (_get, _set, pair: { from: string; to: string }) =>
      fixtures.copyTabEngineSettings(pair),
    ),
    closingTabsAtom: atom<Set<string>>(new Set<string>()),
    gameIdFamily: atomFamily(() => atom<string | null>(null)),
    gameSessionFamily: atomFamily(() => atom<bigint | null>(null)),
    gameStateFamily: atomFamily(() => atom<"settingUp" | "playing" | "gameOver">("settingUp")),
    pendingGameStartFamily: atomFamily(() => atom<Promise<void> | null>(null)),
    tabsAtom,
  };
});
vi.mock("@/state/keybinds", async (importOriginal) => {
  const { atom } = await vi.importActual<typeof import("jotai")>("jotai");
  const { tabDigitKeys } = await importOriginal<typeof import("@/state/keybinds")>();
  return {
    tabDigitKeys,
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
      cloneDurable: fixtures.cloneDurable,
      readForClone: fixtures.readForClone,
      seed: fixtures.seed,
      removeTreeSafely: fixtures.removeTreeSafely,
      recordFailedAdmission: fixtures.recordFailedAdmission,
      getStatus: fixtures.getStatus,
    },
  };
});
vi.mock("@/utils/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/tabs")>()),
  createTab: fixtures.createTab,
}));
vi.mock("../files/notifyError", () => ({ notifyUnlessCancelled: fixtures.notifyUnlessCancelled }));
vi.mock("../boards/pasteGame", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../boards/pasteGame")>()),
  readPastedGame: fixtures.readPastedGame,
}));
vi.mock("@mantine/notifications", () => ({
  notifications: { show: fixtures.showNotification },
}));
vi.mock("@tanstack/react-router", async () => {
  const { useSyncExternalStore } = await vi.importActual<typeof import("react")>("react");
  const subscribeRoute = (listener: () => void) => {
    fixtures.routeListeners.add(listener);
    return () => {
      fixtures.routeListeners.delete(listener);
    };
  };
  return {
    useNavigate: () => fixtures.navigateImpl,
    useRouterState: ({
      select,
    }: {
      select: (state: { location: { pathname: string; href: string } }) => unknown;
    }) => {
      const pathname = useSyncExternalStore(subscribeRoute, () => fixtures.pathname);
      const href = useSyncExternalStore(subscribeRoute, () => fixtures.href ?? fixtures.pathname);
      return select({ location: { pathname, href } });
    },
  };
});
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@mantine/core", () => ({
  Button: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <button type="button" onClick={onClick}>
      {children}
    </button>
  ),
  Group: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  TextInput: ({ label, ...props }: { label: string }) => <input aria-label={label} {...props} />,
}));
vi.mock("../common/AppModal", () => ({
  default: ({ opened, children }: { opened: boolean; children: ReactNode }) =>
    opened ? <div role="dialog">{children}</div> : null,
}));
vi.mock("./ConfirmChangesModal", () => ({
  default: (props: NonNullable<typeof fixtures.modalProps>) => {
    fixtures.modalProps = props;
    return null;
  },
}));

import { useRouterState } from "@tanstack/react-router";
import {
  activeTabAtom,
  closingTabsAtom,
  gameIdFamily,
  gameSessionFamily,
  gameStateFamily,
  pendingGameStartFamily,
  tabsAtom,
} from "@/state/atoms";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let container: HTMLDivElement;
let root: Root;
let latest: TabCommands | null;
const store = getDefaultStore();

/** The open game as the real serializer reads it; `enterEvent` is the player's edit. */
function openGame() {
  const tree = defaultTree();
  return { ...tree, headers: { ...tree.headers, event: fixtures.event }, dirty: fixtures.dirty };
}

function enterEvent(event: string) {
  fixtures.event = event;
  fixtures.dirty = true;
}

function Probe() {
  latest = useTabCommands();
  return <div data-testid="probe" />;
}

function renderOwner() {
  return act(async () => {
    root.render(
      <TabCommandsProvider>
        <Probe />
      </TabCommandsProvider>,
    );
  });
}

beforeEach(() => {
  fixtures.platform.mockReturnValue("linux");
  vi.clearAllMocks();
  fixtures.commitReceipt = true;
  fixtures.treeStatuses.clear();
  fixtures.tabs = [
    { value: "current", name: "Current", type: "new", gameOrigin: { kind: "none" } },
    { value: "next", name: "Next", type: "new", gameOrigin: { kind: "none" } },
  ];
  fixtures.treeStatus = { kind: "available" };
  fixtures.getStatus.mockImplementation(
    (key) => fixtures.treeStatuses.get(key) ?? fixtures.treeStatus,
  );
  store.set(tabsAtom, fixtures.tabs);
  store.set(activeTabAtom, "current");
  store.set(closingTabsAtom, new Set());
  for (const tabId of ["current", "next"]) {
    store.set(gameIdFamily(tabId), null);
    store.set(gameSessionFamily(tabId), null);
    store.set(pendingGameStartFamily(tabId), null);
  }
  for (const tabId of ["current", "next"]) store.set(gameStateFamily(tabId), "settingUp");
  fixtures.removeTreeSafely.mockReturnValue(true);
  fixtures.seed.mockImplementation(() => undefined);
  fixtures.readPastedGame.mockResolvedValue({ kind: "game", game: pastedGame() });
  fixtures.dirty = false;
  fixtures.event = "";
  fixtures.closeReceipt = true;
  fixtures.replaceReceipt = true;
  fixtures.modalProps = null;
  fixtures.createTab.mockResolvedValue("created");
  fixtures.pathname = "/";
  fixtures.href = null;
  fixtures.reactiveRouter = false;
  fixtures.routeListeners.clear();
  fixtures.navigate.mockReset();
  fixtures.killEngines.mockResolvedValue(undefined);
  fixtures.invalidateReportOwner.mockReturnValue({ previous: {}, invalidated: {} });
  fixtures.abortGame.mockResolvedValue(undefined);
  fixtures.createTreeStore.mockImplementation(() => ({
    subscribe: fixtures.subscribe,
    getState: () => openGame(),
  }));
  latest = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await act(async () => root.unmount());
  fixtures.reactiveRouter = false;
  fixtures.routeListeners.clear();
  container.remove();
});

test("useTabCommands throws outside the owner", async () => {
  let caught: unknown;
  function Broken() {
    try {
      useTabCommands();
    } catch (error) {
      caught = error;
    }
    return null;
  }
  await act(async () => {
    root.render(<Broken />);
  });
  expect(caught).toEqual(
    expect.objectContaining({ message: "useTabCommands used outside a TabCommandsProvider" }),
  );
});

test.each(["/", "/library"] as const)(
  "closing a gated tab from %s shows the tab and stops the close",
  async (pathname) => {
    fixtures.pathname = pathname;
    fixtures.tabs = [
      { value: "current", name: "Current", type: "new", gameOrigin: { kind: "none" } },
      { value: "gated", name: "Gated", type: "analysis", gameOrigin: { kind: "none" } },
    ];
    store.set(tabsAtom, fixtures.tabs);
    fixtures.treeStatuses.set("gated", { kind: "unreadable", rawValue: "broken" });
    await renderOwner();

    await act(async () => {
      await latest!.closeTab("gated");
    });

    expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
    expect(store.get(activeTabAtom)).toBe("gated");
    expect(fixtures.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
  },
);

test.each(["not-read", "unreadable", "unavailable"] as const)(
  "refused close for a %s tree shows the tab",
  async (kind) => {
    fixtures.tabs = [
      { value: "current", name: "Current", type: "new", gameOrigin: { kind: "none" } },
      {
        value: "gated",
        name: "Gated",
        type: "play",
        gameOrigin: { kind: "none" },
      },
    ];
    store.set(tabsAtom, fixtures.tabs);
    fixtures.treeStatuses.set(
      "gated",
      kind === "not-read"
        ? { kind: "not-read" }
        : kind === "unreadable"
          ? { kind: "unreadable", rawValue: "broken" }
          : { kind: "unavailable", error: new Error("refused") },
    );
    await renderOwner();

    await act(async () => {
      await latest!.closeTab("gated");
    });

    expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
    expect(store.get(activeTabAtom)).toBe("gated");
    expect(fixtures.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/" });
  },
);

test("select, duplicate, rename, reorder and new tab are callable without BoardsPage", async () => {
  await renderOwner();

  await act(async () => latest!.selectTab("next"));
  expect(store.get(activeTabAtom)).toBe("next");

  await act(async () => latest!.duplicateTab("current"));
  expect(fixtures.cloneDurable.mock.calls[0]?.[0]).toBe("current");
  expect(store.get(tabsAtom)).toHaveLength(3);

  await act(async () => latest!.renameTab("current"));
  expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  expect(container.querySelector("input")!.value).toBe("Current");

  await act(async () => latest!.reorderTabs(0, 1));
  expect(
    store
      .get(tabsAtom)
      .map((tab) => tab.value)
      .slice(0, 2),
  ).toEqual(["next", "current"]);

  await act(async () => latest!.newTab());
  expect(fixtures.createTab).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" }));
});

test.each(["endgames", "coordinates", "training"] as const)(
  "duplicating a %s tab seeds no tree",
  async (type) => {
    store.set(
      tabsAtom,
      store.get(tabsAtom).map((tab) => (tab.value === "current" ? { ...tab, type } : tab)),
    );
    await renderOwner();
    await act(async () => latest!.duplicateTab("current"));
    expect(store.get(tabsAtom)).toHaveLength(3);
    expect(store.get(tabsAtom)[2]).toMatchObject({ type });
    expect(fixtures.cloneDurable).not.toHaveBeenCalled();
    expect(fixtures.seed).not.toHaveBeenCalled();
  },
);

test("duplicating a repertoire tree tab makes an analysis of its own (f-20261212-08)", async () => {
  const file = {
    type: "file" as const,
    handle: { id: { id: "rep" }, kind: "fileWorkspace" as const },
    name: "rep.pgn",
    numGames: 2,
    metadata: { type: "repertoire" as const, tags: [] },
    lastModified: 1,
  };
  store.set(
    tabsAtom,
    store
      .get(tabsAtom)
      .map((tab) =>
        tab.value === "current" ? { ...tab, gameOrigin: { kind: "repertoireTree", file } } : tab,
      ),
  );
  // An uncertain "Save as new game" left its mark: the copy, backed by no file, drops it.
  fixtures.readForClone.mockReturnValueOnce({
    ...defaultTree(),
    sourceStamp: "stamp",
    appendAttempted: true,
  });
  await renderOwner();
  await act(async () => latest!.duplicateTab("current"));
  expect(store.get(tabsAtom)).toHaveLength(3);
  expect(store.get(tabsAtom)[0].gameOrigin.kind).toBe("repertoireTree");
  expect(store.get(tabsAtom)[2].gameOrigin).toEqual({ kind: "none" });
  expect(fixtures.cloneDurable).not.toHaveBeenCalled();
  expect(fixtures.seed).toHaveBeenCalledWith(
    store.get(tabsAtom)[2].value,
    expect.objectContaining({ sourceStamp: null, appendAttempted: false }),
  );
});

test.each(["new", "endgames", "coordinates", "training"] as const)(
  "closing a %s tab over unreadable storage creates no tree and closes",
  async (type) => {
    fixtures.tabs = [
      { value: "current", name: "Current", type: "analysis", gameOrigin: { kind: "none" } },
      { value: "treeless", name: "Treeless", type, gameOrigin: { kind: "none" } },
    ];
    store.set(tabsAtom, fixtures.tabs);
    fixtures.treeStatuses.set("treeless", { kind: "unreadable", rawValue: "broken" });
    await renderOwner();
    fixtures.createTreeStore.mockClear();

    await act(async () => {
      await latest!.closeTab("treeless");
    });

    expect(fixtures.createTreeStore).not.toHaveBeenCalled();
    expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("treeless");
  },
);

test("selectTab and newTab navigate to the boards page from another route", async () => {
  fixtures.pathname = "/library";
  await renderOwner();
  await act(async () => latest!.selectTab("next"));
  expect(store.get(activeTabAtom)).toBe("next");
  expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" });
  fixtures.navigate.mockClear();
  await act(async () => latest!.newTab());
  await vi.waitFor(() => expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" }));
});

test("CLOSE_TAB closes a board tab, leaves a temporary page, and ignores the Library family", async () => {
  fixtures.pathname = "/";
  await renderOwner();
  pressShortcut("mod+w");
  await vi.waitFor(() => expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("current"));

  fixtures.closeWorkspaceTab.mockClear();
  fixtures.pathname = "/settings";
  await renderOwner();
  pressShortcut("mod+w");
  expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" });

  fixtures.navigate.mockClear();
  fixtures.closeWorkspaceTab.mockClear();
  fixtures.pathname = "/library";
  await renderOwner();
  pressShortcut("mod+w");
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
});

test.each([
  { layout: "Latin", key: "w" },
  { layout: "Russian", key: "ц" },
])("Ctrl with the W key of a $layout keyboard closes the tab", async ({ key }) => {
  fixtures.pathname = "/";
  await renderOwner();
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key, code: "KeyW", ctrlKey: true, bubbles: true }),
    );
  });
  await vi.waitFor(() => expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("current"));
});

test("tab commands act from a text field, which stores its text first; Alt with a digit types", async () => {
  await renderOwner();
  const input = document.createElement("input");
  const left = vi.fn();
  input.addEventListener("blur", left);
  container.append(input);
  const pressInField = async (keys: string) => {
    left.mockClear();
    input.focus();
    let event!: KeyboardEvent;
    await act(async () => {
      event = pressShortcut(keys, input);
    });
    return event.defaultPrevented;
  };

  expect(await pressInField("alt+2")).toBe(false);
  expect(store.get(activeTabAtom)).toBe("current");
  expect(left).not.toHaveBeenCalled();

  for (const [keys, active] of [
    ["ctrl+2", "next"],
    ["ctrl+1", "current"],
    ["ctrl+9", "next"],
    ["mod+tab", "current"],
    ["mod+shift+tab", "next"],
  ] as const) {
    expect({ keys, prevented: await pressInField(keys) }).toEqual({ keys, prevented: true });
    expect({ keys, active: store.get(activeTabAtom) }).toEqual({ keys, active });
    expect(left).toHaveBeenCalledOnce();
  }

  expect(await pressInField("mod+t")).toBe(true);
  expect(left).toHaveBeenCalledOnce();
  expect(fixtures.createTab.mock.lastCall![0].tab.type).toBe("new");
  expect(await pressInField("mod+n")).toBe(true);
  expect(left).toHaveBeenCalledOnce();
  expect(fixtures.createTab.mock.lastCall![0].tab.type).toBe("analysis");
  expect(await pressInField("mod+w")).toBe(true);
  expect(left).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("next"));
});

test("a held cycle shortcut keeps cycling, a held Close tab closes one tab", async () => {
  await renderOwner();
  const hold = (key: string) =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key, ctrlKey: true, repeat: true, bubbles: true }),
      );
    });
  await hold("Tab");
  expect(store.get(activeTabAtom)).toBe("next");
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Tab",
        ctrlKey: true,
        shiftKey: true,
        repeat: true,
        bubbles: true,
      }),
    );
  });
  expect(store.get(activeTabAtom)).toBe("current");
  await hold("w");
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
});

test("Close tab on the Library, which stays open, leaves the cursor in its search", async () => {
  fixtures.pathname = "/library";
  await renderOwner();
  const input = document.createElement("input");
  container.append(input);
  input.focus();
  await act(async () => void pressShortcut("mod+w", input));
  expect(document.activeElement).toBe(input);
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
});

test("select and cycle do nothing when there is no tab", async () => {
  fixtures.createTab.mockReturnValue(new Promise(() => undefined));
  store.set(tabsAtom, []);
  store.set(activeTabAtom, null);
  await renderOwner();

  await act(async () => {
    latest!.selectTab("missing");
    pressShortcut("alt+1");
    pressShortcut("ctrl+9");
    pressShortcut("mod+tab");
    pressShortcut("mod+shift+tab");
  });

  expect(store.get(tabsAtom)).toEqual([]);
  expect(store.get(activeTabAtom)).toBeNull();
});

test("on macOS Cmd+W closes a temporary item, the active tab on `/`, and nothing on Library", async () => {
  fixtures.platform.mockReturnValue("macos");
  fixtures.pathname = "/settings";
  await renderOwner();
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true, cancelable: true }),
    );
  });
  expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" });
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();

  fixtures.navigate.mockClear();
  fixtures.pathname = "/";
  await renderOwner();
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ц", code: "KeyW", metaKey: true, bubbles: true }),
    );
  });
  await vi.waitFor(() => expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("current"));

  fixtures.closeWorkspaceTab.mockClear();
  fixtures.navigate.mockClear();
  fixtures.pathname = "/library";
  await renderOwner();
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "w", metaKey: true, bubbles: true, cancelable: true }),
    );
  });
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
  expect(fixtures.navigate).not.toHaveBeenCalled();
});

test("on macOS with Close tab on another key Cmd+W closes nothing and the new key closes", async () => {
  fixtures.platform.mockReturnValue("macos");
  const keyMap = store.get(keyMapAtom);
  store.set(keyMapAtom, { ...keyMap, CLOSE_TAB: { ...keyMap.CLOSE_TAB, keys: "meta+j" } });
  try {
    await renderOwner();
    await act(async () => void pressShortcut("meta+w"));
    expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
    await act(async () => void pressShortcut("meta+j"));
    await vi.waitFor(() => expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("current"));
  } finally {
    store.set(keyMapAtom, keyMap);
  }
});

test("cycleTabs and selectTabAt from /library navigate home and select the right tab", async () => {
  fixtures.pathname = "/library";
  await renderOwner();

  await act(async () => pressShortcut("mod+tab"));
  expect(store.get(activeTabAtom)).toBe("next");
  expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" });

  fixtures.navigate.mockClear();
  store.set(activeTabAtom, "current");
  await act(async () => pressShortcut("alt+2"));
  expect(store.get(activeTabAtom)).toBe("next");
  expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" });
});

test("cycleTabs does nothing when tabs are present but none matches the active tab", async () => {
  store.set(activeTabAtom, "missing");
  await renderOwner();
  fixtures.navigate.mockClear();

  await act(async () => pressShortcut("mod+tab"));

  expect(store.get(activeTabAtom)).toBe("missing");
  expect(fixtures.navigate).not.toHaveBeenCalled();
});

test("close of a healthy tab still tears the tab down", async () => {
  await renderOwner();
  await act(async () => {
    await latest!.closeTab("current");
  });
  expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("current");
  expect(fixtures.navigate).not.toHaveBeenCalled();
});

function BoardProbe({ renders }: { renders: Array<string | null> }) {
  const { activeTab } = useTabCommands();
  useLayoutEffect(() => {
    renders.push(activeTab);
  });
  return <div data-testid="board-probe" data-active-tab={activeTab ?? ""} />;
}

function ReactiveBoardRoute({ renders }: { renders: Array<string | null> }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  return pathname === "/" ? <BoardProbe renders={renders} /> : null;
}

const offBoardActivationCases = [
  { name: 'selectTab("B")', activate: () => latest!.selectTab("B") },
  { name: "numbered hotkey alt+2", activate: () => pressShortcut("alt+2") },
  { name: "forward cycle hotkey", activate: () => pressShortcut("mod+tab") },
  { name: "reverse cycle hotkey", activate: () => pressShortcut("mod+shift+tab") },
  { name: 'showTab("B")', activate: () => latest!.showTab("B") },
] as const;

test.each(offBoardActivationCases)(
  "activating tab B from /library via $name renders B on the first board render",
  async ({ activate }) => {
    fixtures.reactiveRouter = true;
    fixtures.pathname = "/library";
    fixtures.tabs = [
      { value: "A", name: "Tab A", type: "new", gameOrigin: { kind: "none" } },
      { value: "B", name: "Tab B", type: "new", gameOrigin: { kind: "none" } },
    ];
    store.set(tabsAtom, fixtures.tabs);
    store.set(activeTabAtom, "A");

    const boardRenders: Array<string | null> = [];
    await act(async () => {
      root.render(
        <TabCommandsProvider>
          <Probe />
          <ReactiveBoardRoute renders={boardRenders} />
        </TabCommandsProvider>,
      );
    });
    expect(boardRenders).toEqual([]);

    await act(async () => {
      activate();
    });

    expect(boardRenders).toEqual(["B"]);
    expect(store.get(activeTabAtom)).toBe("B");
    expect(latest!.activeTab).toBe("B");
  },
);

test("showPageTab restores last href, returns a Promise, falls back on rejection, and resets on closePageTab", async () => {
  const { settingsScroll, settingsScrollKeyId } = await import("@/state/settingsNavigation");
  settingsScroll.clear();
  sessionStorage.clear();
  localStorage.clear();

  // Visit /settings?category=sound so pageTabHrefRef records it.
  fixtures.pathname = "/settings";
  fixtures.href = "/settings?category=sound";
  await renderOwner();

  const genBeforeClose = settingsScroll.generation();
  settingsScroll.record(
    settingsScrollKeyId({ mode: "category", category: "sound" }),
    220,
    genBeforeClose,
  );

  // Already on Settings: showPageTab resolves without navigating.
  await act(async () => {
    const result = latest!.showPageTab("settings");
    expect(result).toBeInstanceOf(Promise);
    await result;
  });
  expect(fixtures.navigate).not.toHaveBeenCalled();

  // Switch away to Library, then return via showPageTab("settings") -> restores last href.
  fixtures.pathname = "/library";
  fixtures.href = "/library";
  await renderOwner();
  await act(async () => {
    await latest!.showPageTab("settings");
  });
  expect(fixtures.navigate).toHaveBeenCalledExactlyOnceWith({ href: "/settings?category=sound" });

  // No web-storage write of Settings last location (category/q/scroll).
  expect(JSON.stringify(Object.entries(sessionStorage))).not.toContain("category=sound");
  expect(JSON.stringify(Object.entries(localStorage))).not.toContain("category=sound");

  // If navigating to the saved href rejects, fall back to /settings.
  fixtures.navigate.mockReset();
  fixtures.navigate.mockRejectedValueOnce(new Error("stale href")).mockResolvedValueOnce(undefined);
  await act(async () => {
    await latest!.showPageTab("settings");
  });
  expect(fixtures.navigate.mock.calls).toEqual([
    [{ href: "/settings?category=sound" }],
    [{ to: "/settings" }],
  ]);

  // If both last-href and the /settings fallback reject, showPageTab rejects with the fallback error.
  fixtures.pathname = "/settings";
  fixtures.href = "/settings?category=sound";
  await renderOwner();
  fixtures.pathname = "/library";
  fixtures.href = "/library";
  await renderOwner();
  fixtures.navigate.mockReset();
  const fallbackError = new Error("fallback failed");
  fixtures.navigate
    .mockRejectedValueOnce(new Error("stale href"))
    .mockRejectedValueOnce(fallbackError);
  await expect(latest!.showPageTab("settings")).rejects.toBe(fallbackError);
  expect(fixtures.navigate.mock.calls).toEqual([
    [{ href: "/settings?category=sound" }],
    [{ to: "/settings" }],
  ]);

  // If last-href rejects and the /settings fallback is deferred, showPageTab waits for the fallback to settle.
  fixtures.pathname = "/settings";
  fixtures.href = "/settings?category=sound";
  await renderOwner();
  fixtures.pathname = "/library";
  fixtures.href = "/library";
  await renderOwner();
  fixtures.navigate.mockReset();
  let resolveFallback!: () => void;
  const fallbackPromise = new Promise<void>((resolve) => {
    resolveFallback = resolve;
  });
  fixtures.navigate
    .mockRejectedValueOnce(new Error("stale href"))
    .mockReturnValueOnce(fallbackPromise);
  let settled = false;
  const pendingFallback = latest!.showPageTab("settings").then(() => {
    settled = true;
  });
  await vi.waitFor(() =>
    expect(fixtures.navigate.mock.calls).toEqual([
      [{ href: "/settings?category=sound" }],
      [{ to: "/settings" }],
    ]),
  );
  await Promise.resolve();
  expect(settled).toBe(false);
  resolveFallback();
  await pendingFallback;
  expect(settled).toBe(true);

  // Re-record a last href, then closePageTab("settings") clears href, clears scroll, and bumps generation.
  fixtures.pathname = "/settings";
  fixtures.href = "/settings?category=sound";
  await renderOwner();
  fixtures.pathname = "/library";
  fixtures.href = "/library";
  await renderOwner();
  fixtures.navigate.mockReset();

  await act(async () => {
    latest!.closePageTab("settings");
  });
  expect(settingsScroll.generation()).toBeGreaterThan(genBeforeClose);
  expect(
    settingsScroll.read(settingsScrollKeyId({ mode: "category", category: "sound" })),
  ).toBeUndefined();
  // Stale generation write after close is ignored.
  settingsScroll.record(
    settingsScrollKeyId({ mode: "category", category: "board" }),
    180,
    genBeforeClose,
  );
  expect(
    settingsScroll.read(settingsScrollKeyId({ mode: "category", category: "board" })),
  ).toBeUndefined();

  await act(async () => {
    await latest!.showPageTab("settings");
  });
  expect(fixtures.navigate).toHaveBeenCalledExactlyOnceWith({ to: "/settings" });
});

test("closing the Guide tab forgets its topic and its offsets, and leaves Settings' alone", async () => {
  const { guideScroll } = await import("@/state/scrollMemory");
  const { settingsScroll, settingsScrollKeyId } = await import("@/state/settingsNavigation");
  const sound = settingsScrollKeyId({ mode: "category", category: "sound" });
  guideScroll.record("puzzles", 300, guideScroll.generation());
  settingsScroll.record(sound, 120, settingsScroll.generation());
  fixtures.pathname = "/guide";
  fixtures.href = "/guide?topic=puzzles";
  await renderOwner();
  fixtures.pathname = "/library";
  fixtures.href = "/library";
  await renderOwner();

  await act(async () => latest!.showPageTab("guide"));
  expect(fixtures.navigate).toHaveBeenLastCalledWith({ href: "/guide?topic=puzzles" });

  await act(async () => latest!.closePageTab("guide"));
  expect(guideScroll.read("puzzles")).toBeUndefined();
  expect(settingsScroll.read(sound)).toBe(120);
  await act(async () => latest!.showPageTab("guide"));
  expect(fixtures.navigate).toHaveBeenLastCalledWith({ to: "/guide" });
  settingsScroll.clear();
});

function seedAnalysisTabs() {
  fixtures.tabs = [
    {
      value: "current",
      name: "Sicilian",
      type: "analysis",
      gameOrigin: { kind: "file", file: { path: "/x.pgn" } as never, gameNumber: 0 },
      explorer: { firstSource: "lch_master" },
    },
    { value: "next", name: "Next", type: "new", gameOrigin: { kind: "none" } },
  ];
  store.set(tabsAtom, fixtures.tabs);
}

test("New analysis replaces the shown analysis board in place with an empty, unlinked one", async () => {
  seedAnalysisTabs();
  await renderOwner();

  await act(async () => latest!.newAnalysis());

  await vi.waitFor(() => expect(fixtures.replaceWorkspaceTab).toHaveBeenCalledOnce());
  const [replaced, successor] = fixtures.replaceWorkspaceTab.mock.calls[0] as [string, TabFixture];
  expect(replaced).toBe("current");
  expect(successor).toEqual({
    name: "Home.Card.AnalysisBoard.Title",
    value: expect.any(String),
    type: "analysis",
    gameOrigin: { kind: "none" },
    explorer: { firstSource: "lch_master" },
  });
  expect(successor.value).not.toBe("current");
  expect(fixtures.killEngines).toHaveBeenCalledWith("current");
  expect(fixtures.copyTabEngineSettings).toHaveBeenCalledWith({
    from: "current",
    to: successor.value,
  });
  expect(fixtures.closeTreeStore).toHaveBeenCalledWith("current");
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual([successor.value, "next"]);
  expect(store.get(activeTabAtom)).toBe(successor.value);
  expect(fixtures.createTab).not.toHaveBeenCalled();
});

test("New analysis asks first when unsaved work would be lost, then discards on request", async () => {
  seedAnalysisTabs();
  fixtures.dirty = true;
  await renderOwner();

  await act(async () => latest!.newAnalysis());

  expect(fixtures.modalProps?.pendingClose).toEqual(
    expect.objectContaining({ tabId: "current", intent: "newAnalysis" }),
  );
  expect(fixtures.killEngines).not.toHaveBeenCalled();
  expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();

  await act(async () => fixtures.modalProps!.onDiscard());

  await vi.waitFor(() => expect(fixtures.replaceWorkspaceTab).toHaveBeenCalledOnce());
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
});

test("New analysis continues with the replacement after Save in its confirmation", async () => {
  seedAnalysisTabs();
  fixtures.dirty = true;
  await renderOwner();

  await act(async () => latest!.newAnalysis());
  await act(async () => fixtures.modalProps!.onSaved());

  await vi.waitFor(() => expect(fixtures.replaceWorkspaceTab).toHaveBeenCalledOnce());
  expect(fixtures.replaceWorkspaceTab.mock.calls[0]?.[0]).toBe("current");
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
});

test("the NEW_ANALYSIS shortcut replaces the shown analysis board", async () => {
  seedAnalysisTabs();
  await renderOwner();

  const event = new KeyboardEvent("keydown", {
    key: "n",
    code: "KeyN",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    document.body.dispatchEvent(event);
  });

  // The webview's own Ctrl+N must not run as well.
  expect(event.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(fixtures.replaceWorkspaceTab).toHaveBeenCalledOnce());
  expect(fixtures.createTab).not.toHaveBeenCalled();
});

test("a dirty close still closes after its confirmation", async () => {
  seedAnalysisTabs();
  fixtures.dirty = true;
  await renderOwner();

  await act(async () => {
    await latest!.closeTab("current");
  });
  expect(fixtures.modalProps?.pendingClose).toEqual(
    expect.objectContaining({ tabId: "current", intent: "close" }),
  );

  await act(async () => fixtures.modalProps!.onSaved());

  await vi.waitFor(() => expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("current"));
  expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
});

test("a refused replacement keeps the old board and restores its report owner", async () => {
  seedAnalysisTabs();
  fixtures.replaceReceipt = false;
  await renderOwner();

  await act(async () => latest!.newAnalysis());

  await vi.waitFor(() => expect(fixtures.restoreReportOwner).toHaveBeenCalledOnce());
  expect(fixtures.closeTreeStore).not.toHaveBeenCalled();
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["current", "next"]);
});

test.each([
  ["a tab that is not an analysis board", "/", false],
  ["an analysis board behind another page", "/library", true],
] as const)(
  "New analysis from %s opens a new analysis board tab",
  async (_label, path, analysis) => {
    if (analysis) seedAnalysisTabs();
    fixtures.pathname = path;
    await renderOwner();

    await act(async () => latest!.newAnalysis());

    expect(fixtures.createTab).toHaveBeenCalledWith(
      expect.objectContaining({
        tab: { name: "Home.Card.AnalysisBoard.Title", type: "analysis" },
      }),
    );
    await vi.waitFor(() => expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" }));
    expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
    expect(fixtures.killEngines).not.toHaveBeenCalled();
  },
);

test("close-tab shortcut on /coach closes no board tab", async () => {
  seedAnalysisTabs();
  fixtures.pathname = "/coach";
  await renderOwner();

  const event = new KeyboardEvent("keydown", {
    key: "w",
    code: "KeyW",
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    document.body.dispatchEvent(event);
  });

  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["current", "next"]);
});

test("closing a page tab opened from /coach returns to /coach", async () => {
  fixtures.reactiveRouter = true;
  fixtures.pathname = "/coach";
  await renderOwner();

  await act(async () => {
    fixtures.pathname = "/settings";
    for (const listener of fixtures.routeListeners) listener();
  });

  await act(async () => {
    latest!.closePageTab("settings");
  });

  expect(fixtures.navigate).toHaveBeenLastCalledWith({ to: "/coach" });
});

test.each([
  ["Coach", ["/coach"], "/coach"],
  ["a Coach conversation", ["/coach/conversation-1"], "/coach"],
  ["the Library", ["/coach", "/library"], "/library"],
  ["Coach after the Library", ["/library", "/coach"], "/coach"],
  ["Coach past a page tab shown after it", ["/coach", "/settings"], "/coach"],
  ["the Library from a database list", ["/coach", "/databases/database-A"], "/library"],
  ["the Library when only boards and pages were shown", ["/settings"], "/library"],
] as const)(
  "closing the last board tab returns to %s, the last shown",
  async (_name, visited, expected) => {
    fixtures.reactiveRouter = true;
    fixtures.pathname = visited[0];
    store.set(tabsAtom, [fixtures.tabs[0]!]);
    await renderOwner();
    for (const path of [...visited.slice(1), "/"]) {
      await act(async () => {
        fixtures.pathname = path;
        for (const listener of fixtures.routeListeners) listener();
      });
    }
    fixtures.navigate.mockClear();

    await act(async () => {
      await latest!.closeTab("current");
    });

    expect(store.get(tabsAtom)).toEqual([]);
    expect(fixtures.navigate).toHaveBeenCalledExactlyOnceWith({ to: expected, replace: true });
  },
);

// --- Paste PGN or FEN -------------------------------------------------------------------------

/** Holds the engine stop, so that a test can act on the board while its tab waits to close. */
function holdEngineStop() {
  const stop = deferred<undefined>();
  fixtures.killEngines.mockReturnValueOnce(stop.promise);
  return () => act(async () => stop.resolve(undefined));
}

function expectBoardKept() {
  expect(fixtures.closeWorkspaceTab).not.toHaveBeenCalled();
  expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
  expect(fixtures.closeTreeStore).not.toHaveBeenCalled();
  expect(fixtures.restoreReportOwner).toHaveBeenCalledOnce();
  expect(store.get(closingTabsAtom).size).toBe(0);
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["current", "next"]);
}

test.each([
  ["close", () => latest!.closeTab("current"), "closeWorkspaceTab"],
  ["newAnalysis", () => latest!.newAnalysis(), "replaceWorkspaceTab"],
] as const)(
  "%s asks about what was entered while the engine was stopping (f-20270102-20)",
  async (intent, run, commit) => {
    seedAnalysisTabs();
    await renderOwner();
    const release = holdEngineStop();

    await act(async () => void run());
    await vi.waitFor(() => expect(fixtures.killEngines).toHaveBeenCalledOnce());
    expect(fixtures.modalProps?.pendingClose).toBeNull();
    enterEvent("Entered during the wait");
    await release();

    expectBoardKept();
    expect(fixtures.modalProps?.pendingClose).toEqual(
      expect.objectContaining({ tabId: "current", intent }),
    );

    await act(async () => fixtures.modalProps!.onDiscard());
    await vi.waitFor(() => expect(fixtures[commit]).toHaveBeenCalledOnce());
  },
);

test("a paste asks about what was entered meanwhile, leaves no staged game, then goes on", async () => {
  seedAnalysisTabs();
  await renderOwner();
  const release = holdEngineStop();

  await act(async () => latest!.pasteGame());
  await vi.waitFor(() => expect(fixtures.killEngines).toHaveBeenCalledOnce());
  enterEvent("Entered during the wait");
  await release();

  expectBoardKept();
  const stagedId = fixtures.seed.mock.calls[0]?.[0];
  expect(fixtures.removeTreeSafely).toHaveBeenCalledExactlyOnceWith(stagedId);
  expect(fixtures.modalProps?.pendingClose).toEqual(
    expect.objectContaining({ tabId: "current", intent: "paste", pasted: pastedGame() }),
  );

  await act(async () => fixtures.modalProps!.onDiscard());
  await vi.waitFor(() => expect(fixtures.replaceWorkspaceTab).toHaveBeenCalledOnce());
  const successor = fixtures.replaceWorkspaceTab.mock.calls[0]?.[1] as TabFixture;
  expect(successor.name).toBe("Carlsen - Nakamura");
});

/** Discards "Entered before", enters `event` while the engine stops, and lets the close go on. */
async function discardThenEnter(event: string) {
  seedAnalysisTabs();
  enterEvent("Entered before");
  await renderOwner();
  await act(async () => latest!.closeTab("current"));
  const release = holdEngineStop();

  await act(async () => fixtures.modalProps!.onDiscard());
  await vi.waitFor(() => expect(fixtures.killEngines).toHaveBeenCalledOnce());
  enterEvent(event);
  await release();
}

test("after Discard, a further change during the wait is asked about again", async () => {
  await discardThenEnter("Entered after Discard");

  expectBoardKept();
  expect(fixtures.modalProps?.pendingClose).toEqual(
    expect.objectContaining({ tabId: "current", intent: "close" }),
  );
});

test("after Discard, no further change during the wait closes the tab", async () => {
  await discardThenEnter("Entered before");

  expect(fixtures.closeWorkspaceTab).toHaveBeenCalledExactlyOnceWith("current");
  expect(fixtures.modalProps?.pendingClose).toBeNull();
});

test("a change saved during the wait is not asked about after Discard", async () => {
  seedAnalysisTabs();
  enterEvent("Entered before");
  await renderOwner();
  await act(async () => latest!.closeTab("current"));
  const release = holdEngineStop();

  await act(async () => fixtures.modalProps!.onDiscard());
  await vi.waitFor(() => expect(fixtures.killEngines).toHaveBeenCalledOnce());
  enterEvent("Entered and saved");
  fixtures.dirty = false;
  await release();

  expect(fixtures.closeWorkspaceTab).toHaveBeenCalledExactlyOnceWith("current");
});

/** A clock field with the cursor in it; the game gets its text only when the field is told to. */
function typeIntoClockField() {
  const field = document.createElement("input");
  field.addEventListener("studio-commit-field", () => enterEvent("Typed clock"));
  container.append(field);
  field.focus();
}

test("a wheel click on the shown tab stores the text still in its field, then asks (f-20270102-67)", async () => {
  seedAnalysisTabs();
  await renderOwner();
  typeIntoClockField();

  await act(async () => void latest!.closeTab("current"));

  expect(fixtures.killEngines).not.toHaveBeenCalled();
  expect(fixtures.modalProps?.pendingClose).toEqual(
    expect.objectContaining({ tabId: "current", intent: "close" }),
  );
});

test("text typed into a field while the engine was stopping is asked about too", async () => {
  seedAnalysisTabs();
  await renderOwner();
  const release = holdEngineStop();

  await act(async () => void latest!.closeTab("current"));
  await vi.waitFor(() => expect(fixtures.killEngines).toHaveBeenCalledOnce());
  typeIntoClockField();
  await release();

  expectBoardKept();
  expect(fixtures.modalProps?.pendingClose).toEqual(expect.objectContaining({ tabId: "current" }));
});

test("closing a background tab leaves the half-typed text of the shown one alone", async () => {
  seedAnalysisTabs();
  await renderOwner();
  typeIntoClockField();

  await act(async () => void latest!.closeTab("next"));

  await vi.waitFor(() => expect(fixtures.closeWorkspaceTab).toHaveBeenCalledWith("next"));
  expect(fixtures.event).toBe("");
});

test("a play board still closes directly when it changed during the wait", async () => {
  seedPlayTab("gameOver");
  await renderOwner();
  const release = holdEngineStop();

  await act(async () => void latest!.closeTab("current"));
  await vi.waitFor(() => expect(fixtures.killEngines).toHaveBeenCalledOnce());
  enterEvent("Engine reply");
  await release();

  expect(fixtures.closeWorkspaceTab).toHaveBeenCalledExactlyOnceWith("current");
  expect(fixtures.modalProps?.pendingClose).toBeNull();
});

test("a question open for another tab is not replaced; the changed tab stays open", async () => {
  seedAnalysisTabs();
  store.set(tabsAtom, [
    fixtures.tabs[0]!,
    { value: "next", name: "Next", type: "analysis", gameOrigin: { kind: "none" } },
  ]);
  await renderOwner();
  const release = holdEngineStop();

  await act(async () => void latest!.closeTab("current"));
  await vi.waitFor(() => expect(fixtures.killEngines).toHaveBeenCalledOnce());
  enterEvent("Entered during the wait");
  await act(async () => void latest!.closeTab("next"));
  await release();

  expectBoardKept();
  expect(fixtures.modalProps?.pendingClose).toEqual(expect.objectContaining({ tabId: "next" }));
});

function pastedGame(gameCount = 1, shortened = false) {
  return {
    tree: { root: { fen: "pasted" } } as never,
    name: "Carlsen - Nakamura",
    gameCount,
    shortened,
  };
}

function seedPlayTab(state: "settingUp" | "playing" | "gameOver", pendingStart = false) {
  fixtures.tabs = [
    { value: "current", name: "Game", type: "play", gameOrigin: { kind: "none" } },
    { value: "next", name: "Next", type: "new", gameOrigin: { kind: "none" } },
  ];
  store.set(tabsAtom, fixtures.tabs);
  store.set(gameStateFamily("current"), state);
  store.set(pendingGameStartFamily("current"), pendingStart ? new Promise<void>(() => {}) : null);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test("Paste replaces the shown analysis board with the pasted game, stored before teardown", async () => {
  seedAnalysisTabs();
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() => expect(fixtures.replaceWorkspaceTab).toHaveBeenCalledOnce());
  const [replaced, successor] = fixtures.replaceWorkspaceTab.mock.calls[0] as [string, TabFixture];
  expect(replaced).toBe("current");
  expect(successor).toEqual({
    name: "Carlsen - Nakamura",
    value: expect.any(String),
    type: "analysis",
    gameOrigin: { kind: "none" },
    explorer: { firstSource: "lch_master" },
  });
  expect(fixtures.seed).toHaveBeenCalledExactlyOnceWith(successor.value, {
    root: { fen: "pasted" },
  });
  expect(fixtures.seed.mock.invocationCallOrder[0]).toBeLessThan(
    fixtures.killEngines.mock.invocationCallOrder[0]!,
  );
  expect(fixtures.copyTabEngineSettings).toHaveBeenCalledWith({
    from: "current",
    to: successor.value,
  });
  expect(store.get(activeTabAtom)).toBe(successor.value);
  expect(fixtures.createTab).not.toHaveBeenCalled();
  expect(fixtures.showNotification).not.toHaveBeenCalled();
});

test("Paste of several games names the count only after the game is on the board", async () => {
  seedAnalysisTabs();
  fixtures.readPastedGame.mockResolvedValue({ kind: "game", game: pastedGame(4) });
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() =>
    expect(fixtures.showNotification).toHaveBeenCalledExactlyOnceWith({
      message: "Board.Paste.FirstOfMany",
    }),
  );
  expect(fixtures.showNotification.mock.invocationCallOrder[0]).toBeGreaterThan(
    fixtures.replaceWorkspaceTab.mock.invocationCallOrder[0]!,
  );
});

test("Paste says when moves of a variation were left out", async () => {
  seedAnalysisTabs();
  fixtures.readPastedGame.mockResolvedValue({ kind: "game", game: pastedGame(1, true) });
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() =>
    expect(fixtures.showNotification).toHaveBeenCalledExactlyOnceWith({
      message: "Board.Paste.VariationShortened",
    }),
  );
});

test("Paste asks first on unsaved work; Discard and Save both deliver the pasted game", async () => {
  for (const choice of ["onDiscard", "onSaved"] as const) {
    vi.clearAllMocks();
    fixtures.readPastedGame.mockResolvedValue({ kind: "game", game: pastedGame(2) });
    seedAnalysisTabs();
    store.set(activeTabAtom, "current");
    fixtures.dirty = true;
    await renderOwner();

    await act(async () => latest!.pasteGame());
    await vi.waitFor(() =>
      expect(fixtures.modalProps?.pendingClose).toEqual(
        expect.objectContaining({ tabId: "current", intent: "paste", pasted: pastedGame(2) }),
      ),
    );
    expect(fixtures.seed).not.toHaveBeenCalled();
    expect(fixtures.killEngines).not.toHaveBeenCalled();
    expect(fixtures.showNotification).not.toHaveBeenCalled();

    await act(async () => fixtures.modalProps![choice]());

    await vi.waitFor(() => expect(fixtures.replaceWorkspaceTab).toHaveBeenCalledOnce());
    const successor = fixtures.replaceWorkspaceTab.mock.calls[0]?.[1] as TabFixture;
    expect(successor.name).toBe("Carlsen - Nakamura");
    expect(fixtures.seed).toHaveBeenCalledWith(successor.value, { root: { fen: "pasted" } });
    expect(fixtures.showNotification).toHaveBeenCalledOnce();
  }
});

test("Cancel in the unsaved-changes dialog ends the paste with nothing stored or torn down", async () => {
  seedAnalysisTabs();
  fixtures.dirty = true;
  fixtures.readPastedGame.mockResolvedValue({ kind: "game", game: pastedGame(3) });
  await renderOwner();

  await act(async () => latest!.pasteGame());
  await vi.waitFor(() => expect(fixtures.modalProps?.pendingClose).not.toBeNull());
  await act(async () => fixtures.modalProps!.onCancel());

  expect(fixtures.seed).not.toHaveBeenCalled();
  expect(fixtures.killEngines).not.toHaveBeenCalled();
  expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
  expect(fixtures.showNotification).not.toHaveBeenCalled();
});

test("a refused stage tears nothing down and keeps the old board", async () => {
  seedAnalysisTabs();
  fixtures.seed.mockImplementation(() => {
    throw new DOMException("full", "QuotaExceededError");
  });
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() => expect(fixtures.restoreReportOwner).toHaveBeenCalledOnce());
  expect(fixtures.killEngines).not.toHaveBeenCalled();
  expect(fixtures.abortGame).not.toHaveBeenCalled();
  expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["current", "next"]);
  expect(store.get(closingTabsAtom).size).toBe(0);
});

test("a failed teardown removes the staged game and keeps the old board", async () => {
  seedAnalysisTabs();
  fixtures.killEngines.mockRejectedValue(new Error("engine refused"));
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() => expect(fixtures.notifyUnlessCancelled).toHaveBeenCalled());
  const stagedId = fixtures.seed.mock.calls[0]?.[0];
  expect(fixtures.removeTreeSafely).toHaveBeenCalledExactlyOnceWith(stagedId);
  expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["current", "next"]);
});

test("a refused replacement removes the staged game and keeps the old board", async () => {
  seedAnalysisTabs();
  fixtures.replaceReceipt = false;
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() => expect(fixtures.restoreReportOwner).toHaveBeenCalledOnce());
  const stagedId = fixtures.seed.mock.calls[0]?.[0];
  expect(fixtures.removeTreeSafely).toHaveBeenCalledExactlyOnceWith(stagedId);
  expect(store.get(tabsAtom).map((tab) => tab.value)).toEqual(["current", "next"]);
  expect(fixtures.showNotification).not.toHaveBeenCalled();
});

test.each([
  ["running", "playing", false],
  ["starting", "settingUp", true],
] as const)(
  "Paste from a play board with a %s game is refused before the clipboard is read",
  async (_label, state, pendingStart) => {
    seedPlayTab(state, pendingStart);
    await renderOwner();

    await act(async () => latest!.pasteGame());

    expect(fixtures.readPastedGame).not.toHaveBeenCalled();
    expect(fixtures.showNotification).toHaveBeenCalledExactlyOnceWith({
      message: "Board.Paste.GameInProgress",
      color: "danger",
    });
    expect(fixtures.createTab).not.toHaveBeenCalled();
    expect(store.get(activeTabAtom)).toBe("current");
  },
);

test.each(["settingUp", "gameOver"] as const)(
  "Paste from a play board with no game in progress (%s) opens a new analysis board",
  async (state) => {
    seedPlayTab(state);
    await renderOwner();

    await act(async () => latest!.pasteGame());

    await vi.waitFor(() =>
      expect(fixtures.createTab).toHaveBeenCalledWith(
        expect.objectContaining({
          tab: { name: "Carlsen - Nakamura", type: "analysis" },
          initialTree: { root: { fen: "pasted" } },
        }),
      ),
    );
    await vi.waitFor(() => expect(fixtures.navigate).toHaveBeenCalledWith({ to: "/" }));
    expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
    expect(fixtures.killEngines).not.toHaveBeenCalled();
  },
);

test("Paste of several games into a new board names the count only after the board opened", async () => {
  seedPlayTab("gameOver");
  fixtures.readPastedGame.mockResolvedValue({ kind: "game", game: pastedGame(3) });
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() =>
    expect(fixtures.showNotification).toHaveBeenCalledExactlyOnceWith({
      message: "Board.Paste.FirstOfMany",
    }),
  );
  expect(fixtures.showNotification.mock.invocationCallOrder[0]).toBeGreaterThan(
    fixtures.createTab.mock.invocationCallOrder[0]!,
  );
});

test("a refused new board names no count", async () => {
  seedPlayTab("gameOver");
  fixtures.createTab.mockResolvedValue(null);
  fixtures.readPastedGame.mockResolvedValue({ kind: "game", game: pastedGame(3) });
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() => expect(fixtures.createTab).toHaveBeenCalledOnce());
  expect(fixtures.showNotification).not.toHaveBeenCalled();
});

test("a board that got a game in progress during the read drops the paste without switching", async () => {
  seedPlayTab("settingUp");
  const read = deferred<unknown>();
  fixtures.readPastedGame.mockReturnValue(read.promise);
  await renderOwner();

  await act(async () => latest!.pasteGame());
  store.set(gameStateFamily("current"), "playing");
  await act(async () => read.resolve({ kind: "game", game: pastedGame() }));

  await vi.waitFor(() =>
    expect(fixtures.showNotification).toHaveBeenCalledWith({
      message: "Board.Paste.GameInProgress",
      color: "danger",
    }),
  );
  expect(fixtures.createTab).not.toHaveBeenCalled();
  expect(store.get(activeTabAtom)).toBe("current");
});

test.each([
  [
    "the route left the boards",
    () => {
      fixtures.pathname = "/library";
      for (const listener of fixtures.routeListeners) listener();
    },
  ],
  ["another tab was shown", () => store.set(activeTabAtom, "next")],
  [
    "the board switched to another chapter",
    () =>
      store.set(
        tabsAtom,
        store
          .get(tabsAtom)
          .map((tab) => (tab.value === "current" ? { ...tab, treeKey: "chapter-2" } : tab)),
      ),
  ],
  ["the board is closing", () => store.set(closingTabsAtom, new Set(["current"]))],
] as const)(
  "when %s during the read, the paste opens a new board instead of replacing",
  async (_label, change) => {
    seedAnalysisTabs();
    const read = deferred<unknown>();
    fixtures.readPastedGame.mockReturnValue(read.promise);
    await renderOwner();

    await act(async () => latest!.pasteGame());
    await act(async () => change());
    await act(async () => read.resolve({ kind: "game", game: pastedGame() }));

    await vi.waitFor(() => expect(fixtures.createTab).toHaveBeenCalledOnce());
    expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
    expect(fixtures.killEngines).not.toHaveBeenCalled();
  },
);

test("Paste into an analysis board whose stored tree is unreadable opens a new board", async () => {
  seedAnalysisTabs();
  fixtures.treeStatuses.set("current", { kind: "unreadable", rawValue: "broken" });
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() => expect(fixtures.createTab).toHaveBeenCalledOnce());
  expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
});

test("a clipboard without a usable game shows its message and changes nothing", async () => {
  seedAnalysisTabs();
  fixtures.readPastedGame.mockResolvedValue({ kind: "refused", message: "Board.Paste.NotChess" });
  await renderOwner();

  await act(async () => latest!.pasteGame());

  await vi.waitFor(() =>
    expect(fixtures.showNotification).toHaveBeenCalledExactlyOnceWith({
      message: "Board.Paste.NotChess",
      color: "danger",
    }),
  );
  expect(fixtures.replaceWorkspaceTab).not.toHaveBeenCalled();
  expect(fixtures.createTab).not.toHaveBeenCalled();
});

test("one paste runs at a time, and a failed one releases the next", async () => {
  seedAnalysisTabs();
  const read = deferred<unknown>();
  fixtures.readPastedGame.mockReturnValueOnce(read.promise);
  await renderOwner();

  await act(async () => latest!.pasteGame());
  await act(async () => latest!.pasteGame());
  expect(fixtures.readPastedGame).toHaveBeenCalledOnce();

  fixtures.readPastedGame.mockRejectedValueOnce(new Error("boundary"));
  await act(async () => read.resolve({ kind: "refused", message: "Board.Paste.Empty" }));
  await act(async () => latest!.pasteGame());
  await vi.waitFor(() => expect(fixtures.notifyUnlessCancelled).toHaveBeenCalled());

  await act(async () => latest!.pasteGame());
  expect(fixtures.readPastedGame).toHaveBeenCalledTimes(3);
});
