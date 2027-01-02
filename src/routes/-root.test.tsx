import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, expect, test, vi } from "vitest";
import type { FeedbackType } from "@/bindings";
import type { AppMenuCallbacks, InAppMenuEntry } from "./-appMenu";
import { focusedDialogButton, press } from "@/tests/keyboard";

const mocks = vi.hoisted(() => ({
  fileRevision: vi.fn(),
  windowFocus: vi.fn(),
  pgnFileDrag: vi.fn(),
  lastCallbacks: null as AppMenuCallbacks | null,
  closeRequested: null as null | ((event: { preventDefault: () => void }) => unknown),
  lastInAppMenuItems: null as InAppMenuEntry[] | null,
  pathname: "/",
  lastNewAnalysisShortcut: null as string | null,
  lastFeedbackProps: null as {
    opened: boolean;
    initialType?: FeedbackType;
    initialMessage?: string;
    onSent?: () => void;
  } | null,
  outlet: (() => null) as () => ReactNode,
  createTab: vi.fn(),
  newAnalysis: vi.fn(),
  pickPgnFile: vi.fn(),
  requestBoardCommand: vi.fn(),
  showCurrentBoardTabs: vi.fn(),
  ask: vi.fn(),
  useIncomingGameLinks: vi.fn(),
  navigate: vi.fn(),
  showPageTab: vi.fn(),
  firedByNativeMenu: vi.fn((_action: string) => false),
  uninstallBoardFocusReturn: vi.fn(),
  installBoardFocusReturn: vi.fn(),
}));
vi.mock("@/components/boards/boardCommands", () => ({
  requestBoardCommand: mocks.requestBoardCommand,
}));
vi.mock("@/state/boardLayoutKind", () => ({
  showCurrentBoardTabs: mocks.showCurrentBoardTabs,
}));

vi.mock("@/state/atoms", async () => {
  const { atom } = await import("jotai");
  const analysis = {
    value: "analysis-tab",
    name: "Game",
    type: "analysis",
    gameOrigin: { kind: "none" },
  };
  return {
    nativeBarAtom: atom(false),
    tabsAtom: atom([analysis]),
    currentTabAtom: atom(analysis),
    currentBoardTabsHiddenAtom: atom(false),
    workspaceStartedFresh: () => false,
  };
});
vi.mock("@/state/keybinds", async (importOriginal) => {
  const { atom } = await import("jotai");
  return {
    ...(await importOriginal<typeof import("@/state/keybinds")>()),
    firedByNativeMenu: mocks.firedByNativeMenu,
    nativeMenuAccelerator: (keys: string) => keys,
    keyMapAtom: atom({
      NEW_TAB: { keys: "Ctrl+T" },
      NEW_ANALYSIS: { keys: "Ctrl+N" },
      PHOTO_GAME: { keys: "ctrl+shift+p" },
      OPEN_FILE: { keys: "Ctrl+O" },
      SAVE_FILE: { keys: "Ctrl+S" },
      SAVE_TO_DATABASE: { keys: "Ctrl+Shift+D" },
      PRINT_GAME: { keys: "Ctrl+P" },
      TOGGLE_FOCUS_MODE: { keys: "ctrl+shift+f" },
    }),
  };
});
vi.mock("@/platform/native", () => ({
  Menu: { new: vi.fn(async () => ({})) },
  MenuItem: { new: vi.fn(async () => ({})) },
  PredefinedMenuItem: { new: vi.fn(async () => ({})) },
  Submenu: { new: vi.fn(async () => ({})) },
  ask: mocks.ask,
  exit: vi.fn(),
  error: vi.fn().mockResolvedValue(undefined),
  warn: vi.fn().mockResolvedValue(undefined),
  getCurrentWindow: vi.fn(),
  getCurrentWebviewWindow: vi.fn(() => ({
    destroy: vi.fn(),
    onCloseRequested: async (handler: (event: { preventDefault: () => void }) => unknown) => {
      mocks.closeRequested = handler;
      return () => undefined;
    },
  })),
  platform: vi.fn(() => "linux"),
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    openAppLog: vi.fn(),
    fileRevision: mocks.fileRevision,
  },
  tauriSubscriptions: {
    windowFocus: mocks.windowFocus,
    pgnFileDrag: mocks.pgnFileDrag,
    scoresheetPhotosDropped: async () => () => {},
    secondWindowChanged: async () => () => {},
  },
}));
vi.mock("@/utils/boardFocus", () => ({ installBoardFocusReturn: mocks.installBoardFocusReturn }));
vi.mock("@/secondWindow/SecondWindowHost", () => ({ default: () => null }));
vi.mock("@/components/About", () => ({ default: () => null }));
vi.mock("@/components/library/ChessBaseGuide", () => ({ default: () => null }));
vi.mock("@/components/feedback/LazyFeedbackModal", () => ({
  default: ({
    opened,
    onClose,
    initialType,
    initialMessage,
    onSent,
  }: {
    opened: boolean;
    onClose: () => void;
    initialType?: FeedbackType;
    initialMessage?: string;
    onSent?: () => void;
  }) => {
    mocks.lastFeedbackProps = { opened, initialType, initialMessage, onSent };
    return opened ? (
      <div data-testid="feedback-modal">
        <button type="button" data-testid="feedback-modal-close" onClick={onClose}>
          close
        </button>
      </div>
    ) : null;
  },
}));
vi.mock("@/components/tabs/NavigationRow", () => ({
  default: ({ onSendFeedback }: { onSendFeedback: () => void }) => (
    <button type="button" data-testid="row-feedback" onClick={onSendFeedback}>
      feedback
    </button>
  ),
}));
vi.mock("@/components/WindowResizeHandles", () => ({ WindowResizeHandles: () => null }));
vi.mock("@/components/tabs/QuitConfirmModal", () => ({ default: () => null }));
vi.mock("@/components/tabs/PhotoGameDialog", () => ({
  default: () => <div data-testid="photo-game-dialog" />,
}));
vi.mock("@/components/assistant/PersonalCoachTurnListener", () => ({
  PersonalCoachTurnListener: () => null,
}));
vi.mock("@/state/coachAvailability", async (importOriginal) => {
  const { atom } = await import("jotai");
  return {
    ...(await importOriginal<typeof import("@/state/coachAvailability")>()),
    coachEnabledAtom: atom(false),
  };
});
vi.mock("@/components/settings/FolderSwitchModal", () => ({ FolderSwitchDialogHost: () => null }));
vi.mock("@/components/coach/BackgroundReviewHost", () => ({ BackgroundReviewHost: () => null }));
vi.mock("@/components/coach/CoachRunnersHost", () => ({ default: () => null }));
vi.mock("./coach.lazy", () => ({
  ImportDialogsHost: ({ shown }: { shown: boolean }) => (
    <div data-testid="import-dialogs" data-shown={String(shown)} />
  ),
}));
vi.mock("@/components/panels/practice/TimedRunWeightsHost", () => ({
  default: () => <div data-testid="timed-run-weights" />,
}));
vi.mock("@/components/tabs/useIncomingGameLinks", () => ({
  useIncomingGameLinks: mocks.useIncomingGameLinks,
}));
vi.mock("@/components/tabs/TabCommands", () => ({
  TabCommandsProvider: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="tab-commands-owner">{children}</div>
  ),
  useTabCommands: () => ({
    newTab: mocks.createTab,
    newAnalysis: mocks.newAnalysis,
    tabs: [],
    activeTab: null,
    selectTab: () => undefined,
    showTab: () => undefined,
    closeTab: async () => undefined,
    duplicateTab: () => undefined,
    renameTab: () => undefined,
    reorderTabs: () => undefined,
    pageTabs: [],
    showPageTab: mocks.showPageTab,
    closePageTab: () => undefined,
  }),
}));
vi.mock("@/utils/files", () => ({ pickPgnFile: mocks.pickPgnFile }));
vi.mock("@/utils/openFile", () => ({ openFile: vi.fn() }));
vi.mock("@/utils/tabs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/utils/tabs")>()),
  createTab: mocks.createTab,
}));
vi.mock("@mantine/core", () => {
  function AppShell({
    children,
    header,
    styles,
  }: {
    children: React.ReactNode;
    header?: { collapsed?: boolean };
    styles?: { main?: { paddingTop?: string | number } };
  }) {
    return (
      <div
        data-testid="app-shell"
        data-header-collapsed={String(Boolean(header?.collapsed))}
        data-main-padding-top={String(styles?.main?.paddingTop)}
      >
        {children}
      </div>
    );
  }
  AppShell.Header = ({
    children,
    ref,
    inert,
  }: {
    children: React.ReactNode;
    ref?: React.Ref<HTMLDivElement>;
    inert?: boolean;
  }) => (
    <div data-testid="app-header" ref={ref} inert={inert}>
      {children}
    </div>
  );
  AppShell.Navbar = ({ children }: { children: React.ReactNode }) => <div>{children}</div>;
  AppShell.Main = ({ children }: { children: React.ReactNode }) => <div>{children}</div>;
  return { AppShell };
});
vi.mock("./-appMenu", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./-appMenu")>();
  return {
    ...actual,
    buildInAppMenuItems: (args: Parameters<typeof actual.buildInAppMenuItems>[0]) => {
      mocks.lastCallbacks = args.callbacks;
      mocks.lastNewAnalysisShortcut = (args.newAnalysisShortcut as { keys: string }).keys;
      const items = actual.buildInAppMenuItems(args);
      mocks.lastInAppMenuItems = items;
      return items;
    },
    buildAppMenuTree: (args: Parameters<typeof actual.buildAppMenuTree>[0]) => {
      mocks.lastCallbacks = args.callbacks;
      return actual.buildAppMenuTree(args);
    },
    installAppMenuSurface: vi.fn(async () => ({ decorationsApplied: false })),
  };
});
vi.mock("@mantine/notifications", () => ({ notifications: { show: vi.fn() } }));
vi.mock("@tanstack/react-router", () => ({
  Outlet: () => mocks.outlet(),
  createRootRouteWithContext: () => (options: unknown) => options,
  useNavigate: () => mocks.navigate,
  useRouterState: ({
    select,
  }: {
    select: (state: { location: { pathname: string } }) => unknown;
  }) => select({ location: { pathname: mocks.pathname } }),
}));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { RootLayout, startRootFileFreshnessPoll, useOpenFeedback } from "./__root";
import { installAppMenuSurface, menuWindowPlatform, wantRealMenu } from "./-appMenu";
import { getDefaultStore } from "jotai";
import { getCurrentWindow, MenuItem } from "@/platform/native";
import { currentBoardTabsHiddenAtom, currentTabAtom, nativeBarAtom } from "@/state/atoms";
import { attachRealm } from "@/secondWindow/attach";
import type { Tab } from "@/utils/tabs";
import { coachEnabledAtom } from "@/state/coachAvailability";
import { noteImportOpenAtom } from "@/state/importDialogs";
import { keyMapAtom } from "@/state/keybinds";
import { registerChangedForm } from "@/state/openForms";
import { photoGameDialogAtom } from "@/state/photoGame";
import { isQuitGateInProgress, resetQuitGateForTests, runQuitGate } from "@/state/quitGate";

beforeEach(() => {
  mocks.fileRevision.mockReset().mockResolvedValue("dev:ino:revision");
  mocks.windowFocus.mockReset().mockResolvedValue(vi.fn());
  mocks.pgnFileDrag.mockReset().mockResolvedValue(vi.fn());
  mocks.lastCallbacks = null;
  mocks.lastInAppMenuItems = null;
  mocks.pathname = "/";
  mocks.lastFeedbackProps = null;
  mocks.outlet = () => null;
  mocks.createTab.mockReset().mockResolvedValue("created");
  mocks.pickPgnFile.mockReset().mockResolvedValue(null);
  mocks.ask.mockReset().mockResolvedValue(false);
  mocks.navigate.mockReset().mockResolvedValue(undefined);
  mocks.showPageTab.mockReset().mockResolvedValue(undefined);
  mocks.firedByNativeMenu.mockReset().mockReturnValue(false);
  mocks.uninstallBoardFocusReturn.mockReset();
  mocks.installBoardFocusReturn.mockReset().mockReturnValue(mocks.uninstallBoardFocusReturn);
});

test.each([{ name: "OPEN_FILE", key: "o", action: mocks.pickPgnFile }])(
  "$name yields to a focused dialog button and works after dismissal",
  async ({ key, action }) => {
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    await act(async () => root.render(<RootLayout />));
    const { dialog, button } = focusedDialogButton();
    dialog.setAttribute("role", "dialog");
    try {
      expect(document.activeElement).toBe(button);
      await act(async () => {
        expect(press(key, { target: button, ctrlKey: true }).defaultPrevented).toBe(false);
      });
      expect(action).not.toHaveBeenCalled();
      dialog.remove();

      await act(async () => {
        press(key, { ctrlKey: true });
      });
      expect(action).toHaveBeenCalledOnce();
    } finally {
      dialog.remove();
      await act(async () => root.unmount());
      host.remove();
    }
  },
);

test("Open file and Game from photo act from a text field and a rich-text editor", async () => {
  const store = getDefaultStore();
  store.set(photoGameDialogAtom, null);
  const host = document.createElement("div");
  const input = document.createElement("input");
  const editor = document.createElement("div");
  // jsdom does not implement isContentEditable, which useHotkeys reads.
  Object.defineProperty(editor, "isContentEditable", { value: true });
  document.body.append(host, input, editor);
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  try {
    await act(async () => store.set(coachEnabledAtom as never, true as never));
    for (const target of [input, editor]) {
      mocks.pickPgnFile.mockClear();
      await act(async () => {
        expect(press("o", { target, ctrlKey: true }).defaultPrevented).toBe(true);
      });
      expect(mocks.pickPgnFile).toHaveBeenCalledOnce();

      store.set(photoGameDialogAtom, null);
      await act(async () => {
        press("p", { target, ctrlKey: true, shiftKey: true });
      });
      expect(store.get(photoGameDialogAtom)).toEqual({ origin: null });
    }
  } finally {
    store.set(photoGameDialogAtom, null);
    await act(async () => {
      store.set(coachEnabledAtom as never, false as never);
      root.unmount();
    });
    input.remove();
    editor.remove();
    host.remove();
  }
});

test("Game from photo follows AI features, the keymap and dialog keyboard ownership", async () => {
  const store = getDefaultStore();
  const keyMap = store.get(keyMapAtom);
  store.set(photoGameDialogAtom, null);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const ids = () =>
    (mocks.lastInAppMenuItems ?? []).flatMap((entry) =>
      entry.kind === "separator"
        ? []
        : entry.kind === "submenu"
          ? entry.options.map((option) => option.id)
          : [entry.id],
    );
  const entry = () =>
    (mocks.lastInAppMenuItems ?? []).find(
      (item) => !("kind" in item) && item.id === "game_from_photo",
    ) as { shortcut?: unknown; label: string } | undefined;
  await act(async () => root.render(<RootLayout />));
  try {
    // The dialog every entry opens is mounted once at the root.
    expect(host.querySelectorAll('[data-testid="photo-game-dialog"]')).toHaveLength(1);
    // AI features off: no entry, and the shortcut does nothing.
    expect(ids()).not.toContain("game_from_photo");
    press("p", { ctrlKey: true, shiftKey: true });
    expect(store.get(photoGameDialogAtom)).toBeNull();

    await act(async () => store.set(coachEnabledAtom as never, true as never));
    expect(ids().indexOf("game_from_photo")).toBe(ids().indexOf("new_analysis") + 1);
    expect(entry()?.shortcut).toEqual({ keys: "ctrl+shift+p" });

    // A focused dialog owns the key: neither handled nor prevented.
    const { dialog, button } = focusedDialogButton();
    try {
      expect(press("p", { target: button, ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(
        false,
      );
      expect(store.get(photoGameDialogAtom)).toBeNull();
    } finally {
      dialog.remove();
    }

    press("p", { ctrlKey: true, shiftKey: true });
    expect(store.get(photoGameDialogAtom)).toEqual({ origin: null });

    store.set(photoGameDialogAtom, null);
    mocks.lastCallbacks?.openPhotoGame();
    expect(store.get(photoGameDialogAtom)).toEqual({ origin: null });

    // A rebind in Settings reaches the menu entry.
    await act(async () =>
      store.set(
        keyMapAtom as never,
        { ...keyMap, PHOTO_GAME: { keys: "alt+slash", label: "-" } } as never,
      ),
    );
    expect(entry()?.shortcut).toEqual({ keys: "alt+slash", label: "-" });
  } finally {
    store.set(keyMapAtom as never, keyMap as never);
    store.set(coachEnabledAtom as never, false as never);
    store.set(photoGameDialogAtom, null);
    await act(async () => root.unmount());
    host.remove();
  }
});

test("where the native menu fires Game from photo itself, the renderer shortcut stays off", async () => {
  const store = getDefaultStore();
  store.set(photoGameDialogAtom, null);
  store.set(coachEnabledAtom as never, true as never);
  mocks.firedByNativeMenu.mockImplementation((action: string) => action === "PHOTO_GAME");
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  try {
    press("p", { ctrlKey: true, shiftKey: true });
    expect(store.get(photoGameDialogAtom)).toBeNull();
  } finally {
    store.set(coachEnabledAtom as never, false as never);
    await act(async () => root.unmount());
    host.remove();
  }
});

test("an open Coach import stays mounted on every page and is shown on the Coach page only", async () => {
  const store = getDefaultStore();
  mocks.pathname = "/coach/";
  const host = document.createElement("div");
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const shown = () =>
    host.querySelector('[data-testid="import-dialogs"]')?.getAttribute("data-shown") ?? null;
  await act(async () => root.render(<RootLayout />));
  try {
    // Without the Coach an open flag mounts nothing; with it, nothing is mounted until one is open.
    await act(async () => store.set(noteImportOpenAtom, true));
    await act(async () => {});
    expect(shown()).toBeNull();
    await act(async () => store.set(noteImportOpenAtom, false));
    await act(async () => store.set(coachEnabledAtom as never, true as never));
    expect(shown()).toBeNull();
    await act(async () => store.set(noteImportOpenAtom, true));
    await vi.waitFor(() => expect(shown()).toBe("true"));
    const mounted = host.querySelector('[data-testid="import-dialogs"]');
    mocks.pathname = "/";
    // Any render of the layout reads the mocked path again.
    await act(async () => store.set(nativeBarAtom, true));
    expect(shown()).toBe("false");
    expect(host.querySelector('[data-testid="import-dialogs"]')).toBe(mounted);
  } finally {
    store.set(nativeBarAtom, false);
    store.set(noteImportOpenAtom, false);
    store.set(coachEnabledAtom as never, false as never);
    await act(async () => root.unmount());
  }
});

test("the root layout owns the one listener for dropped PGN files", async () => {
  const unlisten = vi.fn();
  mocks.pgnFileDrag.mockResolvedValue(unlisten);
  const root = createRoot(document.createElement("div"));
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  expect(mocks.pgnFileDrag).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  expect(unlisten).toHaveBeenCalledOnce();
});

test("the root poll follows current file tabs, listens for focus, and stops its resources", async () => {
  vi.useFakeTimers();
  const handle = { id: { id: "root-poll-file" }, kind: "fileWorkspace" as const };
  const tab = {
    value: "root-poll-tab",
    gameOrigin: { kind: "file", file: { handle }, gameNumber: 0 },
  } as Tab;
  const getTabs = vi.fn(() => [tab]);
  const unsubscribe = vi.fn();
  let onFocus: (() => void) | undefined;
  mocks.windowFocus.mockImplementation(async (callback: () => void) => {
    onFocus = callback;
    return unsubscribe;
  });

  const stop = startRootFileFreshnessPoll(getTabs);
  await Promise.resolve();
  onFocus?.();
  await Promise.resolve();
  await Promise.resolve();

  expect(mocks.fileRevision).toHaveBeenCalledWith(handle, {
    signal: expect.any(AbortSignal),
  });
  expect(getTabs).toHaveBeenCalled();
  expect(mocks.windowFocus).toHaveBeenCalledOnce();

  stop();
  expect(unsubscribe).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(mocks.fileRevision).toHaveBeenCalledOnce();
  vi.useRealTimers();
});

test("the root shell is the one owner of incoming game links", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.useIncomingGameLinks.mockClear();
  await act(async () => {
    root.render(<RootLayout />);
  });
  // Mounted below the router and the tab owner, on every render of the shell.
  expect(mocks.useIncomingGameLinks).toHaveBeenCalled();
  // The count of a timed run outlives the boards page, so the shell mounts it.
  expect(host.querySelectorAll("[data-testid='timed-run-weights']")).toHaveLength(1);
  expect(host.querySelector("[data-testid='tab-commands-owner']")).not.toBeNull();
  await act(async () => root.unmount());
  host.remove();
});

test("the root installs the board focus return once and removes it on unmount", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  await act(async () => root.render(<RootLayout />));
  expect(mocks.installBoardFocusReturn).toHaveBeenCalledOnce();
  expect(mocks.uninstallBoardFocusReturn).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  expect(mocks.uninstallBoardFocusReturn).toHaveBeenCalledOnce();
  host.remove();
});

test("the row feedback button opens the same dialog", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => {
    root.render(<RootLayout />);
  });
  expect(host.querySelector("[data-testid='tab-commands-owner']")).not.toBeNull();
  expect(host.querySelector("[data-testid='feedback-modal']")).toBeNull();
  await act(async () => {
    host.querySelector<HTMLButtonElement>("[data-testid='row-feedback']")?.click();
  });
  expect(host.querySelector("[data-testid='feedback-modal']")).not.toBeNull();
  expect(mocks.lastFeedbackProps).toEqual({
    opened: true,
    initialType: undefined,
    initialMessage: undefined,
  });
  await act(async () => root.unmount());
  host.remove();
});

test("the Help-menu feedback action opens the dialog", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => {
    root.render(<RootLayout />);
  });
  expect(host.querySelector("[data-testid='feedback-modal']")).toBeNull();
  expect(mocks.lastCallbacks).not.toBeNull();
  await act(async () => {
    mocks.lastCallbacks?.sendFeedback();
  });
  expect(host.querySelector("[data-testid='feedback-modal']")).not.toBeNull();
  expect(mocks.lastFeedbackProps).toEqual({
    opened: true,
    initialType: undefined,
    initialMessage: undefined,
  });
  await act(async () => {
    host.querySelector<HTMLButtonElement>("[data-testid='feedback-modal-close']")?.click();
  });
  expect(host.querySelector("[data-testid='feedback-modal']")).toBeNull();
  await act(async () => root.unmount());
  host.remove();
});

test("useOpenFeedback opens the dialog prefilled and reopening without a draft opens it empty", async () => {
  const onSent = vi.fn();
  function FeedbackTrigger() {
    const openFeedback = useOpenFeedback();
    return (
      <div>
        <button
          type="button"
          data-testid="open-prefilled-feedback"
          onClick={() =>
            openFeedback({
              type: "suggestion",
              message: "Please link directly to Settings.",
              onSent,
            })
          }
        >
          prefilled
        </button>
        <button type="button" data-testid="open-empty-feedback" onClick={() => openFeedback()}>
          empty
        </button>
      </div>
    );
  }
  mocks.outlet = () => <FeedbackTrigger />;

  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => {
    root.render(<RootLayout />);
  });

  try {
    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid='open-prefilled-feedback']")?.click();
    });
    expect(mocks.lastFeedbackProps).toEqual({
      opened: true,
      initialType: "suggestion",
      initialMessage: "Please link directly to Settings.",
      onSent,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid='feedback-modal-close']")?.click();
    });
    expect(host.querySelector("[data-testid='feedback-modal']")).toBeNull();

    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid='row-feedback']")?.click();
    });
    expect(mocks.lastFeedbackProps).toEqual({
      opened: true,
      initialType: undefined,
      initialMessage: undefined,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid='feedback-modal-close']")?.click();
    });
    await act(async () => {
      mocks.lastCallbacks?.sendFeedback();
    });
    expect(mocks.lastFeedbackProps).toEqual({
      opened: true,
      initialType: undefined,
      initialMessage: undefined,
    });

    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid='feedback-modal-close']")?.click();
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>("[data-testid='open-empty-feedback']")?.click();
    });
    expect(mocks.lastFeedbackProps).toEqual({
      opened: true,
      initialType: undefined,
      initialMessage: undefined,
    });
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("useOpenFeedback throws outside OpenFeedbackContext", async () => {
  function OrphanConsumer() {
    useOpenFeedback();
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  try {
    await expect(act(async () => root.render(<OrphanConsumer />))).rejects.toThrow(
      "useOpenFeedback used outside RootLayout",
    );
  } finally {
    errorSpy.mockRestore();
    await act(async () => root.unmount());
    host.remove();
  }
});

test("the root binds no Save hotkey; Ctrl+S belongs to the board alone", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  try {
    mocks.requestBoardCommand.mockClear();
    await act(async () => {
      press("s", { ctrlKey: true });
    });
    expect(mocks.requestBoardCommand).not.toHaveBeenCalled();

    // The File menu entry does request the save of the active analysis tab.
    await act(async () => {
      await mocks.lastCallbacks?.saveGame();
    });
    expect(mocks.requestBoardCommand).toHaveBeenCalledWith(expect.anything(), "save");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("the root binds no Print hotkey, and File → Print… asks the active board to print", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  try {
    expect(mocks.lastCallbacks).not.toBeNull();
    mocks.requestBoardCommand.mockClear();
    await act(async () => {
      press("p", { ctrlKey: true });
    });
    expect(mocks.requestBoardCommand).not.toHaveBeenCalled();

    await act(async () => {
      await mocks.lastCallbacks?.printGame();
    });
    expect(mocks.requestBoardCommand).toHaveBeenCalledExactlyOnceWith(expect.anything(), "print");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

const bindsRendererF11 = menuWindowPlatform(String(import.meta.env.VITE_PLATFORM)) !== "other";

async function renderWithWindow(isNative: boolean) {
  const fullscreen = { value: false };
  const appWindow = {
    isFullscreen: vi.fn(async () => fullscreen.value),
    setFullscreen: vi.fn(async (next: boolean) => {
      fullscreen.value = next;
    }),
  };
  vi.mocked(getCurrentWindow).mockReturnValue(appWindow as never);
  getDefaultStore().set(nativeBarAtom, isNative);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  return {
    appWindow,
    async unmount() {
      await act(async () => root.unmount());
      host.remove();
      getDefaultStore().set(nativeBarAtom, false);
    },
  };
}

test.runIf(bindsRendererF11)(
  "F11 toggles full screen from the page, a text field, a rich-text editor and a dialog",
  async () => {
    const { appWindow, unmount } = await renderWithWindow(false);
    const input = document.createElement("input");
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    // jsdom does not implement isContentEditable, which useHotkeys reads.
    Object.defineProperty(editor, "isContentEditable", { value: true });
    document.body.append(input, editor);
    const targets: { name: string; focus: () => HTMLElement | undefined }[] = [
      { name: "page", focus: () => undefined },
      { name: "input", focus: () => (input.focus(), input) },
      { name: "contenteditable", focus: () => (editor.focus(), editor) },
      { name: "dialog", focus: () => focusedDialogButton().button },
    ];
    try {
      let expected = false;
      for (const { name, focus } of targets) {
        const target = focus();
        let keydown: KeyboardEvent | undefined;
        await act(async () => {
          keydown = press("F11", target ? { target } : {});
        });
        expected = !expected;
        await vi.waitFor(() =>
          expect({ name, lastCall: appWindow.setFullscreen.mock.lastCall }).toEqual({
            name,
            lastCall: [expected],
          }),
        );
        expect({ name, prevented: keydown?.defaultPrevented }).toEqual({ name, prevented: true });
      }
      expect(appWindow.setFullscreen).toHaveBeenCalledTimes(targets.length);
    } finally {
      document.querySelectorAll('[aria-modal="true"]').forEach((dialog) => dialog.remove());
      input.remove();
      editor.remove();
      await unmount();
    }
  },
);

test.runIf(bindsRendererF11)("holding F11 toggles full screen once", async () => {
  const { appWindow, unmount } = await renderWithWindow(false);
  try {
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F11", code: "F11", bubbles: true }),
      );
      for (let i = 0; i < 3; i++) {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "F11", code: "F11", repeat: true, bubbles: true }),
        );
      }
      document.dispatchEvent(
        new KeyboardEvent("keyup", { key: "F11", code: "F11", bubbles: true }),
      );
    });
    await vi.waitFor(() => expect(appWindow.setFullscreen).toHaveBeenCalledWith(true));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(appWindow.setFullscreen).toHaveBeenCalledTimes(1);
  } finally {
    await unmount();
  }
});

test.runIf(bindsRendererF11)(
  "F11 still toggles full screen with native decorations on Linux and Windows",
  async () => {
    const { appWindow, unmount } = await renderWithWindow(true);
    try {
      await act(async () => {
        expect(press("F11").defaultPrevented).toBe(true);
      });
      await vi.waitFor(() => expect(appWindow.setFullscreen).toHaveBeenCalledWith(true));
    } finally {
      await unmount();
    }
  },
);

test.runIf(!bindsRendererF11)("F11 is left to the native menu's accelerator on macOS", async () => {
  const { appWindow, unmount } = await renderWithWindow(true);
  try {
    await act(async () => {
      expect(press("F11").defaultPrevented).toBe(false);
    });
    expect(appWindow.setFullscreen).not.toHaveBeenCalled();
  } finally {
    await unmount();
  }
});

test.runIf(bindsRendererF11)(
  "F11 reports a fullscreen error through the same callback as the menu entry",
  async () => {
    const { appWindow, unmount } = await renderWithWindow(false);
    const { notifications } = await import("@mantine/notifications");
    vi.mocked(appWindow.setFullscreen).mockRejectedValueOnce(new Error("fullscreen failed"));
    try {
      await act(async () => {
        expect(press("F11").defaultPrevented).toBe(true);
      });
      await vi.waitFor(() =>
        expect(notifications.show).toHaveBeenCalledWith(
          expect.objectContaining({ color: "danger" }),
        ),
      );
    } finally {
      await unmount();
    }
  },
);

test("the root asks for a native menu only on macOS", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  try {
    expect(vi.mocked(installAppMenuSurface)).toHaveBeenCalled();
    const windowPlatform = menuWindowPlatform(String(import.meta.env.VITE_PLATFORM));
    expect(vi.mocked(installAppMenuSurface).mock.calls.at(-1)?.[0]).toEqual(
      expect.objectContaining({
        wantRealMenu: wantRealMenu(windowPlatform),
      }),
    );
    expect(wantRealMenu("linux")).toBe(false);
    expect(wantRealMenu("win32")).toBe(false);
    expect(wantRealMenu("other")).toBe(true);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

test("the File-menu New Analysis Board entry runs the tab command with the configured shortcut", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  mocks.newAnalysis.mockClear();
  await act(async () => {
    root.render(<RootLayout />);
  });
  expect(mocks.lastNewAnalysisShortcut).toBe("Ctrl+N");
  await act(async () => {
    mocks.lastCallbacks?.newAnalysis();
  });
  expect(mocks.newAnalysis).toHaveBeenCalledOnce();
  await act(async () => root.unmount());
  host.remove();
});

test("RootShell menu openers route Settings, Accounts, Engines, and Guide through showPageTab", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root: Root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => {
    root.render(<RootLayout />);
  });
  expect(mocks.lastCallbacks).not.toBeNull();
  await act(async () => {
    await mocks.lastCallbacks?.openSettings();
    await mocks.lastCallbacks?.openAccounts();
    await mocks.lastCallbacks?.openEngines();
    await mocks.lastCallbacks?.openGuide();
  });
  expect(mocks.showPageTab.mock.calls).toEqual([
    ["settings"],
    ["accounts"],
    ["engines"],
    ["guide"],
  ]);
  expect(mocks.navigate).not.toHaveBeenCalled();
  await act(async () => root.unmount());
  host.remove();
});

function pointerAt(clientY: number) {
  act(() => {
    document.dispatchEvent(new MouseEvent("pointermove", { clientY, bubbles: true }));
  });
}

test("focus mode hides the header, gives its height to the content and starts off", async () => {
  const { unmount } = await renderWithWindow(false);
  const shell = () => document.querySelector<HTMLElement>('[data-testid="app-shell"]')!;
  const header = () => document.querySelector<HTMLElement>('[data-testid="app-header"]')!;
  try {
    expect(shell().dataset.headerCollapsed).toBe("false");
    expect(shell().dataset.mainPaddingTop).toBe("2.625rem");
    expect(header().hasAttribute("inert")).toBe(false);

    let keydown: KeyboardEvent | undefined;
    await act(async () => {
      keydown = press("F", { ctrlKey: true, shiftKey: true });
    });
    expect(keydown?.defaultPrevented).toBe(true);
    expect(shell().dataset.headerCollapsed).toBe("true");
    expect(shell().dataset.mainPaddingTop).toBe("0");
    expect(header().hasAttribute("inert")).toBe(true);

    await act(async () => {
      mocks.lastCallbacks?.toggleFocusMode();
    });
    expect(shell().dataset.headerCollapsed).toBe("false");
    expect(shell().dataset.mainPaddingTop).toBe("2.625rem");
    expect(header().hasAttribute("inert")).toBe(false);
  } finally {
    await unmount();
  }
});

test("in focus mode the top edge reveals the header until the pointer moves below it", async () => {
  const { unmount } = await renderWithWindow(false);
  const shell = () => document.querySelector<HTMLElement>('[data-testid="app-shell"]')!;
  const header = () => document.querySelector<HTMLElement>('[data-testid="app-header"]')!;
  try {
    pointerAt(0);
    expect(shell().dataset.headerCollapsed).toBe("false");

    await act(async () => {
      mocks.lastCallbacks?.toggleFocusMode();
    });
    expect(shell().dataset.headerCollapsed).toBe("true");

    pointerAt(2);
    expect(shell().dataset.headerCollapsed).toBe("false");
    expect(header().hasAttribute("inert")).toBe(false);
    // The content keeps the full height; the revealed header lies over it.
    expect(shell().dataset.mainPaddingTop).toBe("0");

    // A menu opened from the header keeps it shown.
    const opened = document.createElement("button");
    opened.setAttribute("aria-expanded", "true");
    header().append(opened);
    pointerAt(400);
    expect(shell().dataset.headerCollapsed).toBe("false");
    opened.remove();

    pointerAt(400);
    expect(shell().dataset.headerCollapsed).toBe("true");
    expect(header().hasAttribute("inert")).toBe(true);

    // Leaving and re-entering focus mode never starts with a stale reveal.
    pointerAt(1);
    await act(async () => {
      mocks.lastCallbacks?.toggleFocusMode();
    });
    await act(async () => {
      mocks.lastCallbacks?.toggleFocusMode();
    });
    expect(shell().dataset.headerCollapsed).toBe("true");
  } finally {
    await act(async () => {
      const { focusModeAtom } = await import("@/state/focusMode");
      getDefaultStore().set(focusModeAtom, false);
    });
    await unmount();
  }
});

async function withFocusModeKeys(keys: string) {
  const { keyMapAtom } = await import("@/state/keybinds");
  const store = getDefaultStore();
  const previous = store.get(keyMapAtom);
  store.set(keyMapAtom, { ...previous, TOGGLE_FOCUS_MODE: { keys } } as never);
  return () => store.set(keyMapAtom, previous);
}

async function resetFocusMode() {
  const { focusModeAtom } = await import("@/state/focusMode");
  await act(async () => getDefaultStore().set(focusModeAtom, false));
}

const headerCollapsed = () =>
  document.querySelector<HTMLElement>('[data-testid="app-shell"]')!.dataset.headerCollapsed;

test("the focus-mode shortcut toggles once when held and also from a text field", async () => {
  const { unmount } = await renderWithWindow(false);
  const input = document.createElement("input");
  document.body.append(input);
  try {
    await act(async () => {
      const options = { key: "F", code: "KeyF", ctrlKey: true, shiftKey: true, bubbles: true };
      document.dispatchEvent(new KeyboardEvent("keydown", options));
      for (let i = 0; i < 3; i++) {
        document.dispatchEvent(new KeyboardEvent("keydown", { ...options, repeat: true }));
      }
      document.dispatchEvent(new KeyboardEvent("keyup", options));
    });
    expect(headerCollapsed()).toBe("true");

    input.focus();
    await act(async () => {
      expect(press("F", { target: input, ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(
        true,
      );
    });
    expect(headerCollapsed()).toBe("false");
  } finally {
    input.remove();
    await resetFocusMode();
    await unmount();
  }
});

test("a focus-mode binding without Ctrl, Cmd or Alt never acts while typing", async () => {
  const restore = await withFocusModeKeys("h");
  const { unmount } = await renderWithWindow(false);
  const input = document.createElement("input");
  document.body.append(input);
  try {
    input.focus();
    await act(async () => {
      expect(press("h", { target: input }).defaultPrevented).toBe(false);
    });
    expect(headerCollapsed()).toBe("false");

    input.blur();
    await act(async () => {
      press("h");
    });
    expect(headerCollapsed()).toBe("true");
  } finally {
    input.remove();
    await resetFocusMode();
    await unmount();
    restore();
  }
});

test("the focus-mode shortcut is left to the native menu when that menu carries it", async () => {
  mocks.firedByNativeMenu.mockImplementation((action: string) => action === "TOGGLE_FOCUS_MODE");
  const { unmount } = await renderWithWindow(false);
  try {
    await act(async () => {
      expect(press("F", { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(false);
    });
    expect(headerCollapsed()).toBe("false");
  } finally {
    await resetFocusMode();
    await unmount();
  }
});

test("View layout entries appear only on the boards route with an analysis tab, and are absent off-route or on non-analysis tabs", async () => {
  const store = getDefaultStore();
  const analysisTab = {
    value: "analysis-tab",
    name: "Game",
    type: "analysis" as const,
    gameOrigin: { kind: "none" as const },
  };
  const playTab = {
    value: "play-tab",
    name: "Play",
    type: "play" as const,
    gameOrigin: { kind: "none" as const },
  };
  const menuIds = () =>
    (mocks.lastInAppMenuItems ?? []).flatMap((entry) =>
      entry.kind === "separator"
        ? []
        : entry.kind === "submenu"
          ? entry.options.map((option) => option.id)
          : [entry.id],
    );

  // On `/` with an analysis tab: both entries are present and trigger board commands.
  mocks.pathname = "/";
  store.set(currentTabAtom, analysisTab as never);
  const first = await renderWithWindow(false);
  try {
    expect(menuIds()).toContain("save_layout_as");
    expect(menuIds()).toContain("manage_layouts");

    mocks.requestBoardCommand.mockClear();
    mocks.lastCallbacks?.saveLayoutAs?.();
    mocks.lastCallbacks?.manageLayouts?.();
    expect(mocks.requestBoardCommand).toHaveBeenNthCalledWith(1, expect.anything(), "saveLayoutAs");
    expect(mocks.requestBoardCommand).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      "manageLayouts",
    );
  } finally {
    await first.unmount();
  }

  // Off the boards route while currentTabAtom is still an analysis tab: both entries are absent.
  mocks.pathname = "/settings";
  store.set(currentTabAtom, analysisTab as never);
  const offRoute = await renderWithWindow(false);
  try {
    expect(menuIds()).not.toContain("save_layout_as");
    expect(menuIds()).not.toContain("manage_layouts");
  } finally {
    await offRoute.unmount();
  }

  // On `/` with a non-analysis tab: both entries are absent.
  mocks.pathname = "/";
  store.set(currentTabAtom, playTab as never);
  const nonAnalysis = await renderWithWindow(false);
  try {
    expect(menuIds()).not.toContain("save_layout_as");
    expect(menuIds()).not.toContain("manage_layouts");
  } finally {
    store.set(currentTabAtom, analysisTab as never);
    await nonAnalysis.unmount();
  }

  // "Show the tabs" appears only while the active board's strip is hidden and shows them again.
  mocks.pathname = "/";
  const tabsShown = await renderWithWindow(false);
  try {
    expect(menuIds()).not.toContain("show_tabs");
  } finally {
    await tabsShown.unmount();
  }
  store.set(currentBoardTabsHiddenAtom as never, true as never);
  const tabsHidden = await renderWithWindow(false);
  try {
    expect(menuIds()).toContain("show_tabs");
    mocks.showCurrentBoardTabs.mockClear();
    mocks.lastCallbacks?.showTabs?.();
    expect(mocks.showCurrentBoardTabs).toHaveBeenCalledOnce();
  } finally {
    store.set(currentBoardTabsHiddenAtom as never, false as never);
    await tabsHidden.unmount();
  }
});

test.each([
  { type: "analysis", pathname: "/", disabled: [] },
  { type: "analysis", pathname: "/settings", disabled: [] },
  { type: "play", pathname: "/", disabled: ["save", "save_to", "print"] },
  { type: "new", pathname: "/", disabled: ["save", "save_to", "print"] },
])(
  "on $pathname with a $type tab the menu disables: $disabled",
  async ({ type, pathname, disabled }) => {
    const store = getDefaultStore();
    const before = store.get(currentTabAtom);
    mocks.pathname = pathname;
    store.set(currentTabAtom, { ...before, type } as never);
    const shell = await renderWithWindow(false);
    try {
      const entries = (mocks.lastInAppMenuItems ?? []).filter((entry) => entry.kind === undefined);
      expect(entries.filter((entry) => entry.disabled).map((entry) => entry.id)).toEqual(disabled);
      expect(entries.find((entry) => entry.id === "save_to")?.shortcut).toEqual({
        keys: "Ctrl+Shift+D",
      });
    } finally {
      store.set(currentTabAtom, before as never);
      await shell.unmount();
    }
  },
);

test("a disabled entry reaches the native menu as not enabled", async () => {
  const shell = await renderWithWindow(false);
  try {
    const createMenu = vi.mocked(installAppMenuSurface).mock.lastCall?.[0].createMenu;
    vi.mocked(MenuItem.new).mockClear();
    await createMenu?.([
      {
        label: "File",
        options: [
          { id: "save", label: "Save", disabled: true },
          { id: "open_file", label: "Open" },
        ],
      },
    ]);
    expect(
      vi.mocked(MenuItem.new).mock.calls.map(([options]) => [options?.id, options?.enabled]),
    ).toEqual([
      ["save", false],
      ["open_file", true],
    ]);
  } finally {
    await shell.unmount();
  }
});

test("a close request takes the cursor out of the field in every window, so its text is stored", async () => {
  const host = document.createElement("div");
  const field = document.createElement("textarea");
  const frame = document.createElement("iframe");
  document.body.append(host, field, frame);
  const second = frame.contentWindow!;
  const secondField = second.document.createElement("input");
  second.document.body.append(secondField);
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  const detach = attachRealm(second);
  try {
    const left = vi.fn();
    field.addEventListener("blur", () => left("main"));
    secondField.addEventListener("blur", () => left("second"));
    secondField.focus();
    field.focus();
    await act(async () => void mocks.closeRequested!({ preventDefault: vi.fn() }));
    expect(left.mock.calls).toEqual([["main"], ["second"]]);
  } finally {
    detach();
    await act(async () => root.unmount());
    for (const element of [host, field, frame]) element.remove();
  }
});

test("a close request asks a changed form, and no form while a quit is already running", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  await act(async () => root.render(<RootLayout />));
  const ask = vi.fn();
  const unregister = registerChangedForm(ask);
  const close = () => act(async () => void mocks.closeRequested!({ preventDefault: vi.fn() }));
  try {
    await close();
    expect(ask).toHaveBeenCalledOnce();
    expect(isQuitGateInProgress()).toBe(false);

    void runQuitGate({
      getTabs: () => [],
      openDialog: () => true,
      destroyWindow: () => new Promise(() => {}),
      exitProcess: vi.fn(),
      saveTab: vi.fn(),
      notify: vi.fn(),
      log: vi.fn(),
      warn: vi.fn(),
    });
    expect(isQuitGateInProgress()).toBe(true);
    await close();
    expect(ask).toHaveBeenCalledOnce();
  } finally {
    resetQuitGateForTests();
    unregister();
    await act(async () => root.unmount());
  }
});
