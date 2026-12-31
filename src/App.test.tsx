import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mocks = vi.hoisted(() => {
  const referenceDbAtom = {};
  const fontSizeAtom = {};
  const pieceSetAtom = {};
  const pieceSizeAtom = {};
  const spellCheckAtom = {};

  return {
    createAppTheme: vi.fn(() => ({})),
    useAtomValue: vi.fn((_atom: object): unknown => undefined),
    checkForAppUpdate: vi.fn((_signal: AbortSignal) => Promise.resolve()),
    updateNotice: vi.fn((): React.ReactNode => null),
    attachConsole: vi.fn(),
    useConversionProgress: vi.fn(),
    useLibrarySyncWrites: vi.fn(),
    useCoachToolHost: vi.fn(),
    useCoachGameChanges: vi.fn(),
    useDatabaseContentValidation: vi.fn(),
    useDocumentLanguage: vi.fn(),
    useSpellCheck: vi.fn(),
    sessionPersistenceNotice: vi.fn((): React.ReactNode => null),
    automaticStockfishNotice: vi.fn((): React.ReactNode => null),
    themeVariantSync: vi.fn((): React.ReactNode => null),
    notifications: vi.fn(
      (_props: { classNames: { root?: string }; styles?: { root?: unknown } }) => null,
    ),
    closeSplashscreen: vi.fn(),
    getDefaultStore: vi.fn(),
    info: vi.fn(),
    preloadReferenceDb: vi.fn(),
    reconcileStartupPathOwners: vi.fn(),
    reconcileEngineAttachments: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    createRouter: vi.fn((_options: { defaultOnCatch?: (error: Error) => void }) => ({
      state: { matches: [{ routeId: "__root__" }, { routeId: "/settings" }] },
    })),
    referenceDbAtom,
    fontSizeAtom,
    pieceSetAtom,
    pieceSizeAtom,
    spellCheckAtom,
  };
});

vi.mock("@/platform/native", () => ({
  attachConsole: mocks.attachConsole,
  error: mocks.error,
  info: mocks.info,
  warn: mocks.warn,
}));
vi.mock("@/platform/tauri", () => ({
  tauri: {
    listPracticeDecks: async () => ({ decks: [], fileDecks: [], anomalies: [] }),
    closeSplashscreen: mocks.closeSplashscreen,
    preloadReferenceDb: mocks.preloadReferenceDb,
    reconcileStartupPathOwners: mocks.reconcileStartupPathOwners,
    reconcileEngineAttachments: mocks.reconcileEngineAttachments,
  },
}));
vi.mock("@/state/atoms", () => ({
  fontSizeAtom: mocks.fontSizeAtom,
  pieceSetAtom: mocks.pieceSetAtom,
  pieceSizeAtom: mocks.pieceSizeAtom,
  referenceDbAtom: mocks.referenceDbAtom,
  spellCheckAtom: mocks.spellCheckAtom,
}));
vi.mock("./state/appUpdate", () => ({ checkForAppUpdate: mocks.checkForAppUpdate }));
vi.mock("jotai", async (importOriginal) => ({
  // Module-level atoms (startup path owners read the page tabs key's module) stay real.
  atom: (await importOriginal<typeof import("jotai")>()).atom,
  getDefaultStore: mocks.getDefaultStore,
  useAtomValue: mocks.useAtomValue,
}));
vi.mock("@mantine/core", () => ({
  MantineProvider: ({ children }: { children: React.ReactNode }) => children,
  localStorageColorSchemeManager: vi.fn(() => ({})),
}));
vi.mock("@mantine/notifications", () => ({
  Notifications: mocks.notifications,
}));
vi.mock("@tanstack/react-router", () => ({
  RouterProvider: () => null,
  createRouter: mocks.createRouter,
}));
vi.mock("mantine-contextmenu", () => ({
  ContextMenuProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("react-dnd", () => ({
  DndProvider: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("react-dnd-html5-backend", () => ({ HTML5Backend: {} }));
vi.mock("@/components/ErrorComponent", () => ({ default: () => null }));
vi.mock("@/styles/ThemeVariantSync", () => ({ default: mocks.themeVariantSync }));
vi.mock("@/hooks/useCoachGameChanges", () => ({
  useCoachGameChanges: mocks.useCoachGameChanges,
}));
vi.mock("@/state/coachToolHost", () => ({
  useCoachToolHost: mocks.useCoachToolHost,
}));
vi.mock("@/hooks/useLibrarySyncWrites", () => ({
  useLibrarySyncWrites: mocks.useLibrarySyncWrites,
}));
vi.mock("@/hooks/useConversionProgress", () => ({
  useConversionProgress: mocks.useConversionProgress,
}));

vi.mock("@/hooks/useDatabaseContentValidation", () => ({
  useDatabaseContentValidation: mocks.useDatabaseContentValidation,
}));
vi.mock("@/hooks/useDocumentLanguage", () => ({
  useDocumentLanguage: mocks.useDocumentLanguage,
}));
vi.mock("@/hooks/useSpellCheck", () => ({ useSpellCheck: mocks.useSpellCheck }));
vi.mock("./components/home/SessionPersistenceNotice", () => ({
  SessionPersistenceNotice: mocks.sessionPersistenceNotice,
}));
vi.mock("./components/home/AutomaticStockfishNotice", () => ({
  AutomaticStockfishNotice: mocks.automaticStockfishNotice,
}));
vi.mock("./components/home/UpdateNotice", () => ({ UpdateNotice: mocks.updateNotice }));
vi.mock("./components/home/FixedNoticeStack", () => ({
  fixedNoticeToastRoot: "fixed-notice-toast-root",
  FixedNoticeStack: ({ children }: { children: React.ReactNode }) => (
    <div data-fixed-notice-stack="">{children}</div>
  ),
}));
vi.mock("./components/common/TooltipHost", () => ({
  TooltipHost: () => <div data-tooltip-host="" />,
}));
vi.mock("./routeTree.gen", () => ({ routeTree: {} }));
vi.mock("./styles/theme", () => ({
  appCssVariablesResolver: {},
  createAppTheme: mocks.createAppTheme,
}));

import App, { useAppStartup } from "./App";
import { resetEngineOwnerCoordinatorForTests } from "./state/engineOwnerStorage";
import { resetPathOwnerInitializationForTests } from "./state/pathOwners";
import { resetPracticeInventoryForTests } from "./state/practiceStorage";

let root: Root;
let container: HTMLDivElement;
let storeValues: { referenceDb: string | undefined };
let atomValues: Map<object, unknown>;

function Probe() {
  useAppStartup();
  return null;
}

test("a page crash is written to the native log with the route it happened on", () => {
  mocks.error.mockReset().mockResolvedValue(undefined);
  mocks.createRouter.mock.calls[0]![0].defaultOnCatch!(new Error("boom"));
  expect(mocks.error).toHaveBeenCalledTimes(1);
  expect(mocks.error.mock.calls[0]?.[0]).toContain("Crash on page /settings: boom");
});

beforeEach(() => {
  mocks.checkForAppUpdate.mockReset().mockResolvedValue(undefined);
  mocks.attachConsole.mockReset();
  mocks.closeSplashscreen.mockReset();
  mocks.getDefaultStore.mockReset();
  mocks.info.mockReset();
  mocks.reconcileStartupPathOwners.mockReset().mockResolvedValue(null);
  mocks.reconcileEngineAttachments.mockReset().mockResolvedValue(null);
  resetPathOwnerInitializationForTests();
  resetPracticeInventoryForTests();
  resetEngineOwnerCoordinatorForTests();
  mocks.preloadReferenceDb.mockReset();
  mocks.warn.mockReset().mockResolvedValue(undefined);
  mocks.createAppTheme.mockReset().mockReturnValue({});
  mocks.useConversionProgress.mockReset();
  mocks.useLibrarySyncWrites.mockReset();
  mocks.useCoachToolHost.mockReset();
  mocks.useCoachGameChanges.mockReset();
  mocks.useDatabaseContentValidation.mockReset();
  mocks.useDocumentLanguage.mockReset();
  mocks.useSpellCheck.mockReset();
  mocks.sessionPersistenceNotice.mockClear();
  mocks.automaticStockfishNotice.mockClear();
  mocks.updateNotice.mockClear();
  mocks.notifications.mockClear();
  mocks.themeVariantSync.mockClear();
  mocks.useAtomValue.mockReset();

  storeValues = { referenceDb: undefined };
  mocks.getDefaultStore.mockReturnValue({
    get: (atom: object) => {
      if (atom === mocks.referenceDbAtom) return storeValues.referenceDb;
      return undefined;
    },
  });
  atomValues = new Map<object, unknown>([
    [mocks.fontSizeAtom, 120],
    [mocks.pieceSetAtom, "staunty"],
    [mocks.pieceSizeAtom, 100],
    [mocks.spellCheckAtom, true],
  ]);
  mocks.useAtomValue.mockImplementation((atom: object) => atomValues.get(atom));
  mocks.preloadReferenceDb.mockResolvedValue(undefined);

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.documentElement.style.removeProperty("--piece-size");
});

describe("useAppStartup", () => {
  test("shares path reconciliation across simultaneous and remounted startup callers", async () => {
    let resolveOwners: () => void = () => {};
    mocks.reconcileStartupPathOwners.mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          resolveOwners = () => resolve(null);
        }),
    );

    await act(async () =>
      root.render(
        <>
          <Probe />
          <Probe />
        </>,
      ),
    );
    expect(mocks.reconcileStartupPathOwners).toHaveBeenCalledOnce();
    await act(async () => resolveOwners());
    expect(mocks.reconcileEngineAttachments).toHaveBeenCalledOnce();

    await act(async () => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(<Probe />));
    expect(mocks.reconcileStartupPathOwners).toHaveBeenCalledOnce();
    expect(mocks.reconcileEngineAttachments).toHaveBeenCalledOnce();
  });

  test("reports reconciliation failure and still tears down the splash", async () => {
    mocks.reconcileStartupPathOwners.mockRejectedValue(new Error("registry unavailable"));
    await act(async () => root.render(<Probe />));

    expect(mocks.warn).toHaveBeenCalledWith(expect.stringContaining("registry unavailable"));
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
  });

  test("reports attachment reconciliation failure and still tears down the splash", async () => {
    mocks.reconcileEngineAttachments.mockRejectedValue(
      new Error("attachment registry unavailable"),
    );
    await act(async () => root.render(<Probe />));

    expect(mocks.warn).toHaveBeenCalledWith(
      expect.stringContaining("attachment registry unavailable"),
    );
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
  });

  test("leaves optional startup work untouched when nothing is configured", async () => {
    await act(async () => root.render(<Probe />));

    expect(mocks.preloadReferenceDb).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalledWith(
      expect.stringContaining("Preloading reference database"),
    );
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
  });

  test("preloads the configured reference database", async () => {
    storeValues.referenceDb = "reference.db3";
    await act(async () => root.render(<Probe />));

    expect(mocks.preloadReferenceDb).toHaveBeenCalledWith(
      "reference.db3",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(mocks.info).toHaveBeenCalledWith("Preloading reference database: reference.db3");
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
  });

  test("reports a reference database preload failure without failing startup", async () => {
    storeValues.referenceDb = "reference.db3";
    mocks.preloadReferenceDb.mockRejectedValue(new Error("database missing"));

    await act(async () => root.render(<Probe />));

    expect(mocks.warn).toHaveBeenCalledWith(
      expect.stringContaining("Failed to preload reference database: Error: database missing"),
    );
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
  });

  test("stays silent when the reference preload rejects because startup was cancelled", async () => {
    storeValues.referenceDb = "reference.db3";
    let rejectPreload: (error: Error) => void = () => undefined;
    mocks.preloadReferenceDb.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectPreload = reject;
        }),
    );

    await act(async () => root.render(<Probe />));
    expect(mocks.preloadReferenceDb).toHaveBeenCalledOnce();

    await act(async () => root.unmount());
    await act(async () => {
      rejectPreload(new Error("aborted"));
    });

    expect(mocks.warn).not.toHaveBeenCalledWith(
      expect.stringContaining("Failed to preload reference database"),
    );
    // The window was revealed at mount, before the preload began; cancellation cannot undo it.
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
  });

  test("skips the reference preload when startup was cancelled before it began", async () => {
    storeValues.referenceDb = "reference.db3";

    let resolveOwners: () => void = () => {};
    mocks.reconcileStartupPathOwners.mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          resolveOwners = () => resolve(null);
        }),
    );

    await act(async () => root.render(<Probe />));
    await act(async () => root.unmount());
    await act(async () => resolveOwners());

    expect(mocks.info).not.toHaveBeenCalledWith("React app started successfully");
    expect(mocks.preloadReferenceDb).not.toHaveBeenCalled();
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
  });

  test("reveals the window before the reference database preload settles", async () => {
    storeValues.referenceDb = "reference.db3";
    let resolvePreload: () => void = () => undefined;
    mocks.preloadReferenceDb.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolvePreload = resolve;
        }),
    );

    await act(async () => root.render(<Probe />));

    expect(mocks.preloadReferenceDb).toHaveBeenCalledOnce();
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
    expect(mocks.closeSplashscreen.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.reconcileStartupPathOwners.mock.invocationCallOrder[0],
    );
    expect(mocks.checkForAppUpdate).not.toHaveBeenCalled();

    await act(async () => resolvePreload());

    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
    expect(mocks.checkForAppUpdate).toHaveBeenCalledOnce();
  });

  test("starts no further startup step when unmounted while the reveal is pending", async () => {
    storeValues.referenceDb = "reference.db3";
    let resolveReveal: () => void = () => undefined;
    mocks.closeSplashscreen.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveReveal = resolve;
        }),
    );

    await act(async () => root.render(<Probe />));
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
    await act(async () => root.unmount());
    await act(async () => resolveReveal());

    expect(mocks.reconcileStartupPathOwners).not.toHaveBeenCalled();
    expect(mocks.info).not.toHaveBeenCalledWith("React app started successfully");
    expect(mocks.preloadReferenceDb).not.toHaveBeenCalled();
    expect(mocks.checkForAppUpdate).not.toHaveBeenCalled();
  });

  test("reports a refused window reveal and still runs the rest of startup", async () => {
    storeValues.referenceDb = "reference.db3";
    mocks.closeSplashscreen.mockRejectedValue(new Error("splash window gone"));
    // Degraded IPC: the native logger rejects as well, so the diagnostic must reach the console.
    mocks.warn.mockRejectedValue(new Error("log channel closed"));
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const message = "Failed to reveal the main window: Error: splash window gone";
    try {
      await act(async () => root.render(<Probe />));
      expect(consoleWarn).toHaveBeenCalledWith(
        message,
        expect.objectContaining({ loggerFailure: expect.anything() }),
      );
    } finally {
      consoleWarn.mockRestore();
    }

    expect(mocks.warn).toHaveBeenCalledWith(message);
    expect(mocks.warn).not.toHaveBeenCalledWith(
      expect.stringContaining("Application startup failed"),
    );
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
    expect(mocks.reconcileStartupPathOwners).toHaveBeenCalledOnce();
    expect(mocks.preloadReferenceDb).toHaveBeenCalledOnce();
    expect(mocks.checkForAppUpdate).toHaveBeenCalledOnce();
  });

  test("does not subscribe the renderer to native log records", async () => {
    await act(async () => root.render(<Probe />));

    expect(mocks.attachConsole).not.toHaveBeenCalled();
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
  });
});

describe("startup update check", () => {
  test("runs after the rest of startup with a signal that an unmount aborts", async () => {
    await act(async () => root.render(<Probe />));

    expect(mocks.checkForAppUpdate).toHaveBeenCalledOnce();
    const [signal] = mocks.checkForAppUpdate.mock.calls[0]!;
    expect(signal.aborted).toBe(false);
    await act(async () => root.unmount());
    expect(signal.aborted).toBe(true);
  });

  test("skips the check when startup was cancelled", async () => {
    let resolveOwners: () => void = () => {};
    mocks.reconcileStartupPathOwners.mockImplementation(
      () =>
        new Promise<null>((resolve) => {
          resolveOwners = () => resolve(null);
        }),
    );

    await act(async () => root.render(<Probe />));
    await act(async () => root.unmount());
    await act(async () => resolveOwners());

    expect(mocks.checkForAppUpdate).not.toHaveBeenCalled();
  });
});

describe("App", () => {
  test("installs native context menu suppression and removes it on unmount", async () => {
    await act(async () => root.render(<App />));
    const plain = document.createElement("div");
    const input = document.createElement("input");
    container.append(plain, input);
    const dispatch = (element: Element) => {
      const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(dispatch(plain)).toBe(true);
    expect(dispatch(input)).toBe(false);
    await act(async () => root.render(null));
    // Keep the same plain element attached so the event still reaches window after unmount.
    container.append(plain);
    expect(dispatch(plain)).toBe(false);
  });

  test("keeps running without the update notice when that cannot be loaded", async () => {
    vi.resetModules();
    vi.doMock("./components/home/UpdateNotice", () => {
      throw new Error("chunk missing");
    });
    try {
      const { default: FreshApp } = await import("./App");
      await act(async () => root.render(<FreshApp />));
      await vi.waitFor(() =>
        expect(mocks.warn).toHaveBeenCalledWith(
          expect.stringContaining("Update notice could not be loaded"),
        ),
      );
      expect(container.querySelectorAll("[data-fixed-notice-stack]")).toHaveLength(1);
    } finally {
      vi.doMock("./components/home/UpdateNotice", () => ({ UpdateNotice: mocks.updateNotice }));
      vi.resetModules();
    }
  });

  test("applies the persisted font size and theme settings", async () => {
    await act(async () => root.render(<App />));

    expect(document.documentElement.style.fontSize).toBe("120%");
    expect(document.documentElement.style.getPropertyValue("--piece-size")).toBe("100%");
    expect(mocks.createAppTheme).toHaveBeenCalledExactlyOnceWith({
      spellCheck: true,
      fontSize: 120,
    });
    expect(mocks.closeSplashscreen).toHaveBeenCalledOnce();
    // The Dim variant's attribute and stylesheet come from ThemeVariantSync inside the provider.
    expect(mocks.themeVariantSync).toHaveBeenCalled();
  });

  test("applies the persisted piece size on the document root", async () => {
    await act(async () => root.render(<App />));
    expect(document.documentElement.style.getPropertyValue("--piece-size")).toBe("100%");

    atomValues.set(mocks.pieceSizeAtom, 70);
    await act(async () => root.render(<App />));
    expect(document.documentElement.style.getPropertyValue("--piece-size")).toBe("70%");
  });

  test("rebuilds the theme when the mounted app's font scale changes", async () => {
    await act(async () => root.render(<App />));
    await act(async () => root.render(<App />));
    expect(mocks.createAppTheme).toHaveBeenCalledTimes(1);

    atomValues.set(mocks.fontSizeAtom, 200);
    await act(async () => root.render(<App />));

    expect(document.documentElement.style.fontSize).toBe("200%");
    expect(mocks.createAppTheme).toHaveBeenCalledTimes(2);
    expect(mocks.createAppTheme).toHaveBeenLastCalledWith({
      spellCheck: true,
      fontSize: 200,
    });
  });

  /** `convert_progress` was lost once because a listener was deleted from this composition file
   * and nothing noticed (`.claude/rules/ipc-events.md`). Coverage cannot see that: a deleted hook
   * call leaves no uncovered line behind. These assertions are what does. */
  test("keeps the renderer-side subscriptions wired", async () => {
    await act(async () => root.render(<App />));

    expect(mocks.useConversionProgress).toHaveBeenCalled();
    expect(mocks.useLibrarySyncWrites).toHaveBeenCalled();
    expect(mocks.useCoachToolHost).toHaveBeenCalled();
    expect(mocks.useCoachGameChanges).toHaveBeenCalled();
    expect(mocks.sessionPersistenceNotice).toHaveBeenCalled();
    expect(mocks.automaticStockfishNotice).toHaveBeenCalled();
    expect(mocks.useDatabaseContentValidation).toHaveBeenCalled();
    expect(mocks.useDocumentLanguage).toHaveBeenCalled();
    expect(mocks.useSpellCheck).toHaveBeenCalled();
    expect(container.querySelectorAll("[data-tooltip-host]")).toHaveLength(1);
  });

  /** f-20261119-12: both app-wide notices once hand-placed themselves in the toast corner and
   * drew over each other. They share one stack, and the toast column is lifted above it. */
  test("renders every notice in one stack and lifts the toast column above it", async () => {
    mocks.sessionPersistenceNotice.mockImplementationOnce(() => (
      <div role="alert">persistence</div>
    ));
    mocks.automaticStockfishNotice.mockImplementationOnce(() => <div role="status">stockfish</div>);
    mocks.updateNotice.mockImplementationOnce(() => <div data-update="">update</div>);

    await act(async () => root.render(<App />));

    const stacks = container.querySelectorAll("[data-fixed-notice-stack]");
    expect(stacks).toHaveLength(1);
    expect(stacks[0].querySelector('[role="alert"]')?.textContent).toBe("persistence");
    expect(stacks[0].querySelector('[role="status"]')?.textContent).toBe("stockfish");
    expect(stacks[0].querySelector("[data-update]")?.textContent).toBe("update");
    const toastProps = mocks.notifications.mock.lastCall![0];
    expect(toastProps.classNames.root).toBe("fixed-notice-toast-root");
    // An inline root max-height would override the class's stack-aware one.
    expect(toastProps.styles?.root).toBeUndefined();
  });
});
