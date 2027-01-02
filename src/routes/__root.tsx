import { AppShell } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import {
  createRootRouteWithContext,
  Outlet,
  useNavigate,
  useRouterState,
} from "@tanstack/react-router";
import { Menu, MenuItem, PredefinedMenuItem, Submenu } from "@/platform/native";
import { exit, getCurrentWebviewWindow, getCurrentWindow, platform } from "@/platform/native";
import { logFailureSafely, warnSafely } from "@/platform/errors";
import { tauri, tauriSubscriptions } from "@/platform/tauri";
import { useAtom, useAtomValue, useSetAtom, useStore as useJotaiStore } from "jotai";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCommandShortcut } from "@/hooks/useCommandShortcut";
import { useHotkeys } from "@/hooks/useHotkeys";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import AboutModal from "@/components/About";
import ChessBaseGuide from "@/components/library/ChessBaseGuide";
import LazyFeedbackModal from "@/components/feedback/LazyFeedbackModal";
import {
  OpenFeedbackContext,
  useOpenFeedback,
  type FeedbackDraft,
} from "@/components/feedback/openFeedbackContext";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { WindowResizeHandles } from "@/components/WindowResizeHandles";
import NavigationRow from "@/components/tabs/NavigationRow";
import { TabCommandsProvider, useTabCommands } from "@/components/tabs/TabCommands";
import { isCoachPath } from "@/components/tabs/boardTabDom";
import { useAccountStartSync } from "@/hooks/useAccountStartSync";
import { useIncomingGameLinks } from "@/components/tabs/useIncomingGameLinks";
import { useOsPgnDrop } from "@/components/library/osPgnDrop";
import { usePhotoDropRouter } from "@/components/coach/photoDropRouting";
import QuitConfirmModal from "@/components/tabs/QuitConfirmModal";
import PhotoGameDialog from "@/components/tabs/PhotoGameDialog";
import { openPhotoGameDialogAtom } from "@/state/photoGame";
import { requestBoardCommand } from "@/components/boards/boardCommands";
import { showCurrentBoardTabs } from "@/state/boardLayoutKind";
import { currentBoardTabsHiddenAtom, currentTabAtom, nativeBarAtom, tabsAtom } from "@/state/atoms";
import TimedRunWeightsHost from "@/components/panels/practice/TimedRunWeightsHost";
import { BackgroundReviewHost } from "@/components/coach/BackgroundReviewHost";
import { focusModeAtom } from "@/state/focusMode";
import { anyImportOpenAtom } from "@/state/importDialogs";
import { useHeaderReveal } from "@/hooks/useHeaderReveal";
import {
  coachUsableAtom,
  coachEnabledAtom,
  refreshCoachUsableAtom,
} from "@/state/coachAvailability";
import { useShellCoachDock } from "@/state/dockMode";
import { openDocuments } from "@/secondWindow/realm";
import { useMoveToSecondWindow } from "@/secondWindow/useMoveToSecondWindow";
import { CoachDock } from "@/components/assistant/CoachDock";
import { PersonalCoachTurnListener } from "@/components/assistant/PersonalCoachTurnListener";
import { SavedConversationsHost } from "@/components/assistant/SavedConversationsHost";
import {
  cancelQuitGate,
  isQuitGateInProgress,
  quitWithoutSaving,
  registerQuitCloseListener,
  runQuitGate,
  saveAndQuit,
  type BlockingTab,
  type QuitGateHost,
} from "@/state/quitGate";
import { askChangedForm } from "@/state/openForms";
import { startFileRevisionPoll } from "@/state/fileFreshness";
import {
  firedByNativeMenu,
  fullscreenShortcut,
  hasCommandModifier,
  keyMapAtom,
  nativeMenuAccelerator,
} from "@/state/keybinds";
import { leaveFocusedField } from "@/utils/textField";
import { pickPgnFile } from "@/utils/files";
import { openFile } from "@/utils/openFile";
import { pickBookForTab } from "@/utils/openBook";
import { installBoardFocusReturn } from "@/utils/boardFocus";
import { createQuitTabSaver } from "@/state/quitSave";
import { destroyMainWindow } from "@/state/quitWindow";
import type { WorkspaceSessionMirror } from "@/state/workspaceSession";
import { createTab, runTabCreation, type Tab } from "@/utils/tabs";
import {
  assembleNativeMenuResources,
  bindAppMenuCallbacks,
  buildAppMenuTree,
  buildInAppMenuItems,
  installAppMenuSurface,
  menuWindowPlatform,
  openPgnFromMenu,
  renderResizeHandles,
  runNativeMenuAction,
  wantNativeDecorations,
  wantRealMenu,
  type AppMenuCallbacks,
  type MenuGroup,
  type MenuHandle,
  type NativeMenuResource,
} from "./-appMenu";

// What the Coach has running in the background; it stays out of the start.
const CoachRunnersHost = lazy(() => import("@/components/coach/CoachRunnersHost"));

// Mounted only while an import is open. Only the Coach page opens one, so the dialogs come from
// that page's chunk; a chunk of their own would split the page's shared code.
const ImportDialogsHost = lazy(async () => ({
  default: (await import("./coach.lazy")).ImportDialogsHost,
}));

// Rarely needed. A folder switch asked for before it has loaded waits in `folderSwitch.ts`.
const FolderSwitchDialogHost = lazy(async () => ({
  default: (await import("@/components/settings/FolderSwitchModal")).FolderSwitchDialogHost,
}));

// Its layout library must not weigh on the start, which rarely has a second window.
const SecondWindowHost = lazy(() => import("@/secondWindow/SecondWindowHost"));

async function createMenu(menuActions: MenuGroup[]): Promise<MenuHandle> {
  const menu = await assembleNativeMenuResources<NativeMenuResource>(menuActions, {
    separator: () => PredefinedMenuItem.new({ item: "Separator" }),
    predefined: (option) =>
      PredefinedMenuItem.new({
        text: option.label,
        item: option.item,
      }),
    submenu: (label, items) =>
      Submenu.new({
        text: label,
        items: items as never,
      }),
    item: ({ id, label, shortcut, disabled, action }) =>
      MenuItem.new({
        id,
        text: label,
        accelerator:
          shortcut &&
          nativeMenuAccelerator(typeof shortcut === "string" ? shortcut : shortcut.keys),
        enabled: !disabled,
        action,
      }),
    menu: (items) => Menu.new({ items: items as never }),
  });
  return menu as unknown as MenuHandle;
}

export { OpenFeedbackContext, useOpenFeedback, type FeedbackDraft };

export const Route = createRootRouteWithContext<Record<string, never>>()({
  component: RootLayout,
});

export function startRootFileFreshnessPoll(getTabs: () => readonly Tab[]): () => void {
  return startFileRevisionPoll({
    getTabs,
    fileRevision: (handle, options) => tauri.fileRevision(handle, options),
    subscribeFocus: (callback) => tauriSubscriptions.windowFocus(callback),
  });
}

export function RootLayout() {
  return (
    <TabCommandsProvider>
      <RootShell />
    </TabCommandsProvider>
  );
}

function RootShell() {
  const isNative = useAtomValue(nativeBarAtom);
  const coachEnabled = useAtomValue(coachEnabledAtom);
  const importOpen = useAtomValue(anyImportOpenAtom);
  const coachUsable = useAtomValue(coachUsableAtom);
  const refreshCoachUsable = useSetAtom(refreshCoachUsableAtom);
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const {
    onAnalysisTab: showBoardLayouts,
    dockVisible,
    showPersonalCoach,
    togglePersonalCoach,
    closeDock,
  } = useShellCoachDock(pathname);
  const showBoardTabsItem = useAtomValue(currentBoardTabsHiddenAtom);
  // By the tab alone, whatever page is shown: Save and Print on Library or Settings go to its board.
  const analysisTabActive = useAtomValue(currentTabAtom)?.type === "analysis";

  useEffect(() => {
    if (coachEnabled) void refreshCoachUsable();
  }, [coachEnabled, refreshCoachUsable]);
  const jotaiStore = useJotaiStore();
  const moveToSecondWindow = useMoveToSecondWindow();
  const openPhotoGameDialog = useSetAtom(openPhotoGameDialogAtom);
  // From the menu or shortcut there is no collection to save into: the game starts unsaved.
  const openPhotoGame = useCallback(
    () => openPhotoGameDialog({ origin: null }),
    [openPhotoGameDialog],
  );
  const { newTab, newAnalysis, showPageTab } = useTabCommands();
  useIncomingGameLinks();
  useAccountStartSync();
  useOsPgnDrop();
  usePhotoDropRouter();

  const [, setTabs] = useAtom(tabsAtom);
  const sessionMirrorRef = useRef<WorkspaceSessionMirror | null>(null);

  useEffect(() => {
    let disposed = false;
    let activeMirror: WorkspaceSessionMirror | null = null;
    void import("@/state/workspaceSession")
      .then(
        ({ flushWorkspaceSessionNotices, getWorkspaceSessionMirror, nativeWorkspaceSession }) => {
          if (disposed) return;
          flushWorkspaceSessionNotices((message, color) => notifications.show({ color, message }));
          const mirror = getWorkspaceSessionMirror(() => ({
            native: nativeWorkspaceSession,
            jotaiStore,
            notify: (message) => notifications.show({ color: "red", message }),
          }));
          activeMirror = mirror;
          sessionMirrorRef.current = mirror;
          mirror.start();
          return import("@/state/unsavedGames").then(
            ({ nativeUnsavedGames, restoreUnsavedGames }) =>
              restoreUnsavedGames({
                native: nativeUnsavedGames,
                jotaiStore,
                setTabs: (...args) => jotaiStore.set(tabsAtom, ...args),
                notify: (message) => notifications.show({ message }),
                sessionMirror: mirror,
              }),
          );
        },
      )
      .catch((error: unknown) =>
        warnSafely(
          `Workspace session startup stopped: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    return () => {
      disposed = true;
      activeMirror?.stop();
    };
  }, [jotaiStore]);

  const { t } = useTranslation();
  const windowPlatform = menuWindowPlatform(String(import.meta.env.VITE_PLATFORM));
  const decorationsAppliedRef = useRef(false);
  const [decorationsApplied, setDecorationsApplied] = useState(false);
  const installGeneration = useRef(0);

  const notifyMenuError = useCallback(
    (error: unknown) => {
      notifyUnlessCancelled(t("Common.Error"), error);
    },
    [t],
  );

  const runMenu = useCallback(
    (command: () => Promise<unknown>, successMessage?: string) =>
      runNativeMenuAction(command, notifyMenuError, successMessage, (message) => {
        notifications.show({ message });
      }),
    [notifyMenuError],
  );

  const openNewFile = useCallback(
    () =>
      openPgnFromMenu({
        pickPgnFile,
        navigate,
        openFile: (file) => openFile(file, setTabs),
      }),
    [navigate, setTabs],
  );

  const openBook = useCallback(async () => {
    const picked = await pickBookForTab(jotaiStore).catch((error: unknown) =>
      notifyUnlessCancelled(t("Common.Error"), error, undefined, t("Book.Unreadable")),
    );
    if (!picked) return;
    const { name, book } = picked;
    await runTabCreation({
      create: () => createTab({ tab: { name, type: "analysis", book }, setTabs }),
      onSuccess: async () => {
        await navigate({ to: "/" });
      },
      onError: (error) => notifyMenuError(error),
    });
  }, [jotaiStore, navigate, notifyMenuError, setTabs, t]);

  const openCoach = useCallback(() => navigate({ to: "/coach" }), [navigate]);
  const openSettings = useCallback(() => showPageTab("settings"), [showPageTab]);
  const openAccounts = useCallback(() => showPageTab("accounts"), [showPageTab]);
  const openEngines = useCallback(() => showPageTab("engines"), [showPageTab]);
  const openGuide = useCallback(() => showPageTab("guide"), [showPageTab]);

  // The board consumes the request once it is mounted, so show the workspace first. No root
  // hotkey: Ctrl+S and Ctrl+P stay bound in the board alone, so one key press never acts twice.
  const requestBoardFileCommand = useCallback(
    async (kind: "save" | "saveTo" | "print") => {
      if (jotaiStore.get(currentTabAtom)?.type !== "analysis") return;
      await navigate({ to: "/" });
      requestBoardCommand(jotaiStore, kind);
    },
    [jotaiStore, navigate],
  );

  const toggleFullscreen = useCallback(async () => {
    const currentWindow = getCurrentWindow();
    const isFullscreen = await currentWindow.isFullscreen();
    await currentWindow.setFullscreen(!isFullscreen);
  }, []);

  const [focusMode, setFocusMode] = useAtom(focusModeAtom);
  const toggleFocusMode = useCallback(() => setFocusMode((on) => !on), [setFocusMode]);
  const headerRef = useRef<HTMLElement | null>(null);
  const headerRevealed = useHeaderReveal(focusMode, headerRef);
  const headerHidden = focusMode && !headerRevealed;

  const [keyMap] = useAtom(keyMapAtom);
  const [aboutOpened, setAboutOpened] = useState(false);
  const [feedbackState, setFeedbackState] = useState<{
    opened: boolean;
    draft?: FeedbackDraft;
  }>({ opened: false });

  const openFeedback = useCallback((draft?: FeedbackDraft) => {
    setFeedbackState({ opened: true, draft });
  }, []);

  const closeFeedback = useCallback(() => {
    setFeedbackState({ opened: false });
  }, []);
  const [quitDialog, setQuitDialog] = useState<{
    failClosed: boolean;
    tabs: BlockingTab[];
  } | null>(null);
  const isMacOS = platform() === "macos";
  const quitHostRef = useRef<QuitGateHost | null>(null);

  useEffect(() => startRootFileFreshnessPoll(() => jotaiStore.get(tabsAtom)), [jotaiStore]);
  // After pointer clicks elsewhere, keyboard focus returns to the shown board for the move keys.
  useEffect(() => installBoardFocusReturn(), []);

  const notifyQuitError = useCallback(
    (error: unknown) => {
      notifyUnlessCancelled(t("Common.Error"), error);
    },
    [t],
  );

  quitHostRef.current = {
    getTabs: () => jotaiStore.get(tabsAtom),
    openDialog: (state) => {
      setQuitDialog(state);
      return true;
    },
    destroyWindow: destroyMainWindow,
    exitProcess: (code) => exit(code),
    saveTab: createQuitTabSaver(jotaiStore, () => void navigate({ to: "/" })),
    recovery: {
      drain: () => sessionMirrorRef.current?.drain() ?? Promise.resolve({ finished: false }),
      isConfirmed: (tabId) => sessionMirrorRef.current?.isConfirmed(tabId) ?? false,
    },
    notify: notifyQuitError,
    log: (message) =>
      logFailureSafely(
        message,
        { operation: "window-destroy", primaryFailure: { category: "unexpected", message } },
        "window-destroy",
      ),
    warn: warnSafely,
  };

  const requestQuit = useCallback(() => {
    const request = (): Promise<void> => {
      const current = quitHostRef.current;
      if (!current || isQuitGateInProgress()) return Promise.resolve();
      // The system's title bar, Alt+F4, the taskbar and the macOS menu leave the cursor in its field,
      // and many fields store their text only when it goes. That text can be what makes a form
      // changed, so it is applied before the forms are asked.
      flushSync(() => {
        for (const open of openDocuments()) leaveFocusedField(open);
      });
      // Changed forms ask one after the other, before the gate starts: "Keep editing" ends the quit.
      if (askChangedForm(() => void request())) return Promise.resolve();
      return runQuitGate(current);
    };
    return request();
  }, []);

  useEffect(() => {
    const appWindow = getCurrentWebviewWindow();
    return registerQuitCloseListener({
      subscribe: (handler) => appWindow.onCloseRequested(handler),
      onCloseRequested: () => requestQuit(),
      notify: notifyQuitError,
      warn: warnSafely,
      failureMessage: t("Common.QuitListenerFailed"),
    });
  }, [notifyQuitError, requestQuit, t]);

  const menuCallbacks: AppMenuCallbacks = useMemo(
    () =>
      bindAppMenuCallbacks({
        runMenu,
        about: () => setAboutOpened(true),
        sendFeedback: () => openFeedback(),
        openGuide,
        askCoach: showPersonalCoach,
        createNewTab: newTab,
        newAnalysis,
        openPhotoGame,
        openNewFile,
        openBook,
        saveGame: () => requestBoardFileCommand("save"),
        saveGameTo: () => requestBoardFileCommand("saveTo"),
        printGame: () => requestBoardFileCommand("print"),
        openCoach,
        openAccounts,
        openEngines,
        openSettings,
        exit: () => requestQuit(),
        toggleFullscreen,
        toggleFocusMode,
        saveLayoutAs: () => {
          requestBoardCommand(jotaiStore, "saveLayoutAs");
        },
        manageLayouts: () => {
          requestBoardCommand(jotaiStore, "manageLayouts");
        },
        showTabs: () => showCurrentBoardTabs(jotaiStore),
      }),
    [
      jotaiStore,
      newAnalysis,
      newTab,
      openAccounts,
      showPersonalCoach,
      openCoach,
      openEngines,
      openFeedback,
      openGuide,
      openNewFile,
      openBook,
      openPhotoGame,
      openSettings,
      requestQuit,
      requestBoardFileCommand,
      runMenu,
      toggleFocusMode,
      toggleFullscreen,
    ],
  );

  useCommandShortcut(
    keyMap.OPEN_FILE.keys,
    () => void menuCallbacks.openNewFile(),
    !firedByNativeMenu("OPEN_FILE", keyMap.OPEN_FILE.keys),
  );
  useCommandShortcut(
    keyMap.PHOTO_GAME.keys,
    () => menuCallbacks.openPhotoGame(),
    coachEnabled && !firedByNativeMenu("PHOTO_GAME", keyMap.PHOTO_GAME.keys),
  );

  // A window command like F11, and a held key toggles once. It also acts from a text field or
  // editor, unless the user bound it to a key that could be typing.
  const focusModeKeysAreCommand = hasCommandModifier(keyMap.TOGGLE_FOCUS_MODE.keys);
  useHotkeys(
    keyMap.TOGGLE_FOCUS_MODE.keys,
    (event) => {
      if (event.repeat) return;
      toggleFocusMode();
    },
    {
      enabled: !firedByNativeMenu("TOGGLE_FOCUS_MODE", keyMap.TOGGLE_FOCUS_MODE.keys),
      enableOnFormTags: focusModeKeysAreCommand,
      enableOnContentEditable: focusModeKeysAreCommand,
      preventDefault: true,
    },
  );

  const focusModeMenu = useMemo(
    () => ({ on: focusMode, shortcut: keyMap.TOGGLE_FOCUS_MODE }),
    [focusMode, keyMap.TOGGLE_FOCUS_MODE],
  );
  const menuArgs = useMemo(
    () => ({
      t,
      isMacOS,
      showCoach: coachUsable,
      showPhotoGame: coachEnabled,
      showBoardLayouts,
      showBoardTabsItem,
      analysisTabActive,
      newTabShortcut: keyMap.NEW_TAB,
      newAnalysisShortcut: keyMap.NEW_ANALYSIS,
      photoGameShortcut: keyMap.PHOTO_GAME,
      openFileShortcut: keyMap.OPEN_FILE,
      saveShortcut: keyMap.SAVE_FILE,
      saveToShortcut: keyMap.SAVE_TO_DATABASE,
      printShortcut: keyMap.PRINT_GAME,
      focusMode: focusModeMenu,
      callbacks: menuCallbacks,
    }),
    [
      coachUsable,
      coachEnabled,
      focusModeMenu,
      analysisTabActive,
      isMacOS,
      keyMap.NEW_ANALYSIS,
      keyMap.NEW_TAB,
      keyMap.PHOTO_GAME,
      keyMap.OPEN_FILE,
      keyMap.SAVE_FILE,
      keyMap.SAVE_TO_DATABASE,
      keyMap.PRINT_GAME,
      menuCallbacks,
      showBoardLayouts,
      showBoardTabsItem,
      t,
    ],
  );
  const nativeMenuActions = useMemo(
    () => (isMacOS ? buildAppMenuTree(menuArgs) : []),
    [isMacOS, menuArgs],
  );
  const inAppMenuActions = useMemo(() => buildInAppMenuItems(menuArgs), [menuArgs]);

  // The native macOS menu fires its own accelerator; binding F11 there too would toggle twice.
  // A window command, so it works from any field or dialog; a held key toggles once.
  useHotkeys(
    fullscreenShortcut(isMacOS),
    (event) => {
      if (event.repeat) return;
      void menuCallbacks.toggleFullscreen();
    },
    {
      enabled: windowPlatform !== "other",
      enableOnFormTags: true,
      enableOnContentEditable: true,
      preventDefault: true,
    },
  );
  const showWindowControls = windowPlatform !== "other" && !isNative && !decorationsApplied;

  useEffect(() => {
    const myGen = ++installGeneration.current;
    void installAppMenuSurface({
      groups: nativeMenuActions,
      wantRealMenu: wantRealMenu(windowPlatform),
      wantDecorations: wantNativeDecorations(isNative, windowPlatform),
      previousDecorationsApplied: decorationsAppliedRef.current,
      isCurrent: () => installGeneration.current === myGen,
      createMenu,
      setDecorations: (on) => getCurrentWindow().setDecorations(on),
      closeMenu: async (menu) => {
        if (typeof menu.close === "function") await menu.close();
      },
      notify: notifyMenuError,
    }).then((result) => {
      if (installGeneration.current !== myGen) return;
      decorationsAppliedRef.current = result.decorationsApplied;
      setDecorationsApplied(result.decorationsApplied);
    });
    return () => {
      installGeneration.current += 1;
    };
  }, [isNative, nativeMenuActions, notifyMenuError, windowPlatform]);

  return (
    <OpenFeedbackContext.Provider value={openFeedback}>
      <AppShell
        padding={0}
        header={{ height: "2.625rem", collapsed: headerHidden }}
        styles={{
          main: {
            height: "100vh",
            minHeight: 0,
            // In focus mode the content keeps the header's height; a revealed header overlays it.
            paddingTop: focusMode ? 0 : "2.625rem",
            paddingBottom: 0,
            overflow: "hidden",
            userSelect: "none",
            background: "var(--cf-background)",
          },
          header: {
            background: "var(--cf-surface-inset)",
            borderBottom: "none",
            minWidth: 0,
            padding: 0,
          },
        }}
      >
        {coachEnabled && <PersonalCoachTurnListener />}
        {coachEnabled && <SavedConversationsHost />}
        <BackgroundReviewHost jotaiStore={jotaiStore} />
        {coachEnabled && (
          <Suspense fallback={null}>
            <CoachRunnersHost />
          </Suspense>
        )}
        {coachEnabled && importOpen && (
          <Suspense fallback={null}>
            <ImportDialogsHost
              shown={isCoachPath(pathname)}
              onShow={() => void navigate({ to: "/coach" })}
            />
          </Suspense>
        )}
        <TimedRunWeightsHost />
        <AboutModal opened={aboutOpened} setOpened={setAboutOpened} />
        <ChessBaseGuide />
        <LazyFeedbackModal
          opened={feedbackState.opened}
          initialType={feedbackState.draft?.type}
          initialMessage={feedbackState.draft?.message}
          onSent={feedbackState.draft?.onSent}
          onClose={closeFeedback}
        />
        <QuitConfirmModal
          opened={quitDialog !== null}
          failClosed={quitDialog?.failClosed ?? false}
          tabs={quitDialog?.tabs ?? []}
          onCancel={() => {
            setQuitDialog(null);
            cancelQuitGate();
          }}
          onQuitWithoutSaving={() => {
            void quitWithoutSaving();
          }}
          onSaveAndQuit={saveAndQuit}
        />
        <Suspense fallback={null}>
          <FolderSwitchDialogHost />
        </Suspense>
        <Suspense fallback={null}>
          <SecondWindowHost
            coachWithoutBoard={coachUsable && !showBoardLayouts}
            openSettings={openSettings}
          />
        </Suspense>
        <PhotoGameDialog />
        <AppShell.Header ref={headerRef} inert={headerHidden}>
          <NavigationRow
            menuActions={inAppMenuActions}
            showWindowControls={showWindowControls}
            onSendFeedback={menuCallbacks.sendFeedback}
            showPersonalCoach={coachUsable}
            personalCoachOpened={dockVisible}
            onTogglePersonalCoach={togglePersonalCoach}
          />
        </AppShell.Header>
        {renderResizeHandles(windowPlatform, showWindowControls) && <WindowResizeHandles />}
        <AppShell.Main>
          <div style={{ display: "flex", height: "100%", minHeight: 0, position: "relative" }}>
            <div style={{ flex: "1 1 0", minWidth: 0, height: "100%", overflow: "auto" }}>
              <Outlet />
            </div>
            <CoachDock
              opened={dockVisible}
              onClose={closeDock}
              onMoveCoach={() => moveToSecondWindow("coach")}
              openSettings={openSettings}
            />
          </div>
        </AppShell.Main>
      </AppShell>
    </OpenFeedbackContext.Provider>
  );
}
