import { Button, Group, TextInput } from "@mantine/core";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { getDefaultStore, useAtom, useAtomValue, useSetAtom, useStore } from "jotai";
import {
  createContext,
  startTransition,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { tauri } from "@/platform/tauri";
import {
  activeTabAtom,
  closeWorkspaceTabAtom,
  closingTabsAtom,
  copyTabEngineSettingsAtom,
  gameIdFamily,
  gameSessionFamily,
  gameStateFamily,
  pendingGameStartFamily,
  replaceWorkspaceTabAtom,
  tabsAtom,
} from "@/state/atoms";
import { firedByNativeMenu, keyMapAtom, tabDigitKeys } from "@/state/keybinds";
import { pageTabsAtom, type PageTab } from "@/state/pageTabs";
import { restorePuzzleSession } from "@/state/puzzleSession";
import { guideScroll } from "@/state/scrollMemory";
import { settingsScroll } from "@/state/settingsNavigation";
import { tabStorage } from "@/state/store/tabStorage";
import { isTreelessTrainer, tabOwnsTree } from "@/state/workspaceTypes";
import {
  closeTreeStore,
  getOrCreateTreeStore,
  invalidateReportOwner,
  restoreReportOwner,
  type TreeStore,
} from "@/state/store/tree";
import { backgroundHotkeyOptions } from "@/utils/keyboardOwnership";
import { leaveFocusedField } from "@/utils/textField";
import { useCommandShortcut } from "@/hooks/useCommandShortcut";
import { commitFocusedField } from "@/hooks/useFocusedFieldCommit";
import { useHotkeys } from "@/hooks/useHotkeys";
import { pressedKey } from "@/utils/hotkeys";
import {
  isBoardsPath,
  isCoachPath,
  isLibraryFamilyPath,
  databaseTabIdFromPath,
  pageTabOf,
  returnTargetFromPath,
  type StartTarget,
  startTargetFromPath,
  type ReturnTarget,
} from "./boardTabDom";
import {
  asksBeforeDiscardingChanges,
  commitNewTab,
  commitStagedTab,
  createTab,
  genID,
  getTabTreeKey,
  isTreeTab,
  rollbackStagedTab,
  runTabCreation,
  sameTabOwner,
  serializeStoreTree,
  stageTab,
  type StagedTab,
  type Tab,
} from "@/utils/tabs";
import { defaultTree } from "@/utils/treeReducer";
import { notifications } from "@mantine/notifications";
import { isGameInProgress, readPastedGame, type PastedGame } from "../boards/pasteGame";
import { abortExactTabGame } from "../boards/gameSession";
import AppModal from "../common/AppModal";
import { notifyUnlessCancelled } from "../files/notifyError";
import ConfirmChangesModal from "./ConfirmChangesModal";
import { closeDatabaseTab, databaseTabTarget } from "@/components/databases/openDatabaseTab";
import { databaseTabsAtom } from "@/state/pageTabs";
import { releaseOriginBoard } from "@/state/store/database";

export type TabCommands = {
  tabs: Tab[];
  activeTab: string | null;
  selectTab: (tabId: string) => void;
  showTab: (tabId: string) => void;
  closeTab: (tabId: string | null, discard?: boolean) => Promise<void>;
  /**
   * Replaces the shown analysis board with an empty one in the same place, asking first when
   * unsaved work would be lost; anywhere else it opens a new analysis board tab.
   */
  newAnalysis: () => void;
  /**
   * Pastes a PGN or FEN from the clipboard: into the shown analysis board in its place (asking
   * first when unsaved work would be lost), otherwise into a new analysis board tab. Refused while
   * the shown play board has a game in progress.
   */
  pasteGame: () => void;
  duplicateTab: (tabId: string) => void;
  renameTab: (tabId: string) => void;
  reorderTabs: (fromIndex: number, toIndex: number) => void;
  newTab: () => void;
  pageTabs: PageTab[];
  showPageTab: (page: PageTab) => Promise<void>;
  closePageTab: (page: PageTab) => void;
};

/**
 * What ends a tab's owner: closing it, replacing it with an empty analysis board, or replacing it
 * with an analysis board holding a pasted game.
 */
export type RetireIntent = "close" | "newAnalysis" | "paste";
type PendingRetire = {
  tabId: string;
  store: TreeStore;
  intent: RetireIntent;
  /** The pasted game that replaces the tab (intent "paste"). */
  pasted?: PastedGame;
};

/** Tree storage states in which a tab's tree cannot be replaced without losing unread bytes. */
const UNREPLACEABLE_STORAGE = ["not-read", "unreadable", "unavailable"];

const TabCommandsContext = createContext<TabCommands | null>(null);

export function useTabCommands(): TabCommands {
  const commands = useContext(TabCommandsContext);
  if (!commands) throw new Error("useTabCommands used outside a TabCommandsProvider");
  return commands;
}

export function TabCommandsProvider({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const href = useRouterState({ select: (state) => state.location.href });
  const returnTargetRef = useRef<ReturnTarget>({ to: "/" });
  // The Library or Coach last shown in this run: where closing the last board tab returns when no
  // database tab stands in for it. Boards never overwrite it.
  const startTargetRef = useRef<StartTarget>({ to: "/library" });
  // Where each open page tab was last shown (e.g. the selected engine), for this run only.
  const pageTabHrefRef = useRef<Partial<Record<PageTab, string>>>({});
  const [storedPageTabs, setPageTabs] = useAtom(pageTabsAtom);
  // The shown page is listed from the first render on; the effect below only records it.
  const shownPage = pageTabOf(pathname);
  const pageTabs = useMemo(
    () =>
      shownPage && !storedPageTabs.includes(shownPage)
        ? [...storedPageTabs, shownPage]
        : storedPageTabs,
    [storedPageTabs, shownPage],
  );

  const [tabs, setTabs] = useAtom(tabsAtom);
  const [activeTab, setActiveTab] = useAtom(activeTabAtom);
  const closeWorkspaceTab = useSetAtom(closeWorkspaceTabAtom);
  const replaceWorkspaceTab = useSetAtom(replaceWorkspaceTabAtom);
  const copyTabEngineSettings = useSetAtom(copyTabEngineSettingsAtom);
  const [pendingClose, setPendingClose] = useState<PendingRetire | null>(null);
  const [renameTarget, setRenameTarget] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  // Urgent off "/" so the navigation's first board render already shows the chosen tab;
  // kept in startTransition on "/" so a mounted board view is not swapped synchronously
  // (decision recorded for f-20261126-18; cf. d-20261126-26).
  const handleSetActiveTab = useCallback(
    (value: string | null | ((previous: string | null) => string | null)) => {
      if (!isBoardsPath(pathname)) {
        return setActiveTab(value);
      }
      let saved = false;
      startTransition(() => {
        saved = setActiveTab(value);
      });
      return saved;
    },
    [pathname, setActiveTab],
  );

  const showTab = useCallback(
    (tabId: string) => {
      handleSetActiveTab(tabId);
      void navigate({ to: "/" });
    },
    [handleSetActiveTab, navigate],
  );

  useEffect(() => {
    if (isBoardsPath(pathname) || isLibraryFamilyPath(pathname) || isCoachPath(pathname)) {
      returnTargetRef.current = returnTargetFromPath(pathname);
    }
    const start = startTargetFromPath(pathname);
    if (start) startTargetRef.current = start;
  }, [pathname]);

  // The database tab last shown, and the one a just-closed board tab's game came from: where
  // closing the last board tab returns to (today's "back to the open database", per tab).
  const databaseTabs = useAtomValue(databaseTabsAtom);
  // Shown database tabs, most recent last, at most one entry per open tab.
  const shownDatabaseTabsRef = useRef<string[]>([]);
  const returnToDatabaseTabRef = useRef<string | null>(null);
  const shownDatabaseTab = databaseTabIdFromPath(pathname);
  useEffect(() => {
    const open = new Set(databaseTabs.map((record) => record.id));
    const history = shownDatabaseTabsRef.current.filter(
      (id) => id !== shownDatabaseTab && open.has(id),
    );
    if (shownDatabaseTab !== null && open.has(shownDatabaseTab)) history.push(shownDatabaseTab);
    shownDatabaseTabsRef.current = history;
  }, [databaseTabs, shownDatabaseTab]);

  // A shown database tab that is gone (closed by its ×, Ctrl/Cmd+W, a deleted database) is left
  // for the last board, Library or Coach location, like a closed page tab.
  const shownDatabaseTabOpen =
    shownDatabaseTab !== null && databaseTabs.some((record) => record.id === shownDatabaseTab);
  useEffect(() => {
    if (shownDatabaseTab !== null && !shownDatabaseTabOpen)
      void navigate({ ...returnTargetRef.current, replace: true });
  }, [navigate, shownDatabaseTab, shownDatabaseTabOpen]);

  const goToBoards = useCallback(() => {
    if (!isBoardsPath(pathname)) void navigate({ to: "/" });
  }, [navigate, pathname]);

  // Every way onto a page (menu, in-page links, deep links) opens its tab. Keyed on the
  // route only, so closing the shown page's tab is not undone before the navigation lands.
  useEffect(() => {
    const page = pageTabOf(pathname);
    if (!page) return;
    setPageTabs((open) => (open.includes(page) ? open : [...open, page]));
  }, [pathname, setPageTabs]);

  useEffect(() => {
    const page = pageTabOf(pathname);
    if (page) pageTabHrefRef.current[page] = href;
  }, [href, pathname]);

  const showPageTab = useCallback(
    async (page: PageTab): Promise<void> => {
      if (pageTabOf(pathname) === page) return;
      const last = pageTabHrefRef.current[page];
      if (last) {
        try {
          await navigate({ href: last });
          return;
        } catch {
          delete pageTabHrefRef.current[page];
        }
      }
      await navigate({ to: `/${page}` });
    },
    [navigate, pathname],
  );

  const closePageTab = useCallback(
    (page: PageTab) => {
      delete pageTabHrefRef.current[page];
      if (page === "settings") settingsScroll.clear();
      if (page === "guide") guideScroll.clear();
      setPageTabs((open) => open.filter((candidate) => candidate !== page));
      if (pageTabOf(pathname) === page) void navigate(returnTargetRef.current);
    },
    [navigate, pathname, setPageTabs],
  );

  // Opens a tab after the others and shows the boards page.
  const openFreshTab = useCallback(
    (tab: { name: string; type: "new" | "analysis" }) => {
      void runTabCreation({
        create: () => createTab({ tab, setTabs }),
        onSuccess: async () => {
          await navigate({ to: "/" });
        },
        onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
      });
    },
    [navigate, setTabs, t],
  );

  const newTab = useCallback(() => {
    leaveFocusedField();
    openFreshTab({ name: t("Tab.NewTab"), type: "new" });
  }, [openFreshTab, t]);

  // Closing the last board tab leaves none open. The board view has nothing to show then, so the
  // database tab its game came from stands in for it, else the database tab last shown, else the
  // Library or Coach last shown (the Library before either was); a new tab opens only on
  // request. The store is read instead of this render's `tabs`: any writer that changes the tabs
  // at a lower priority than the urgent navigation to "/" lets that render see the tab still
  // missing, and it must not be sent away from the board view. Tab admission itself publishes
  // urgently (`stageAndCommitTab`).
  const workspaceStore = useStore();
  const noBoardTabs = tabs.length === 0;
  useEffect(() => {
    if (!noBoardTabs || !isBoardsPath(pathname)) return;
    if (workspaceStore.get(tabsAtom).length > 0) return;
    const open = workspaceStore.get(databaseTabsAtom);
    const target = [
      returnToDatabaseTabRef.current,
      ...[...shownDatabaseTabsRef.current].reverse(),
    ].find((id) => id !== null && open.some((record) => record.id === id));
    void navigate(
      target
        ? { ...databaseTabTarget(target), replace: true }
        : { ...startTargetRef.current, replace: true },
    );
  }, [navigate, noBoardTabs, pathname, workspaceStore]);

  // A fresh identity, so no result still on its way to the old board can land on the new one. The
  // tab keeps its place and its database-panel sources; its engines keep their analysis settings.
  // A pasted game arrives already staged under the successor's id; a refused commit removes it.
  const replaceWithAnalysisBoard = useCallback(
    (replaced: Tab, pasted?: { staged: StagedTab; name: string }) => {
      const current = workspaceStore.get(tabsAtom);
      const successor: Tab = {
        name: pasted?.name ?? t("Home.Card.AnalysisBoard.Title"),
        value:
          pasted?.staged.id ?? genID(current.flatMap((tab) => [tab.value, getTabTreeKey(tab)])),
        type: "analysis",
        gameOrigin: { kind: "none" },
        ...(replaced.explorer ? { explorer: replaced.explorer } : {}),
      };
      const commit = () =>
        replaceWorkspaceTab(replaced.value, successor, () =>
          copyTabEngineSettings({ from: replaced.value, to: successor.value }),
        );
      if (!pasted) return commit();
      return commitStagedTab(pasted.staged, commit).kind === "committed";
    },
    [copyTabEngineSettings, replaceWorkspaceTab, t, workspaceStore],
  );

  // Names the games left on the clipboard and says when moves of a variation were left out, once the
  // pasted (first) game is on a board.
  const announcePasteNotes = useCallback(
    (game: PastedGame) => {
      if (game.gameCount > 1) {
        notifications.show({ message: t("Board.Paste.FirstOfMany", { count: game.gameCount }) });
      }
      if (game.shortened) {
        notifications.show({ message: t("Board.Paste.VariationShortened") });
      }
    },
    [t],
  );

  // Closing a tab and replacing it with an analysis board (empty or holding a pasted game) end its
  // owner the same way: engines
  // killed, a running game aborted, the report owner invalidated, then the workspace commit.
  const retireTab = useCallback(
    async (value: string | null, discard: boolean, intent: RetireIntent, pasted?: PastedGame) => {
      if (value !== null) {
        const retiredTab = tabs.find((tab) => tab.value === value);
        if (!retiredTab) return;
        const jotaiStore = getDefaultStore();
        if (jotaiStore.get(closingTabsAtom).has(value)) return;
        // A tab without a tree (New Tab, Endgames) has no stored tree to guard and none to create.
        const ownsTree = tabOwnsTree(retiredTab);
        const store = ownsTree
          ? getOrCreateTreeStore(value, undefined, getTabTreeKey(retiredTab))
          : null;
        if (
          ownsTree &&
          UNREPLACEABLE_STORAGE.includes(tabStorage.getStatus(getTabTreeKey(retiredTab)).kind)
        ) {
          showTab(value);
          return;
        }
        // A wheel click leaves the cursor in its field, whose text is part of the game asked about.
        const storeTypedText = () => {
          if (jotaiStore.get(activeTabAtom) === value) commitFocusedField();
        };
        storeTypedText();
        // An origin-less analysis tree is the user's unsaved work (the modal's Save routes origin "none" to append-to-picked-file); play and puzzle trees mark themselves dirty on every move and keep closing directly.
        const guarded = asksBeforeDiscardingChanges(retiredTab) ? store : null;
        if (guarded?.getState().dirty && !discard) {
          setPendingClose({ tabId: value, store: guarded, intent, pasted });
          return;
        }
        // `discard` (also set after a save) covers the game as it is now, not what is entered during
        // the waits.
        const discardedPgn = guarded && discard ? serializeStoreTree(guarded) : null;
        jotaiStore.set(closingTabsAtom, (previous: Set<string>) => new Set(previous).add(value));
        const reportInvalidation = invalidateReportOwner(value);
        const ownerGameIdAtom = gameIdFamily(value);
        const ownerSessionAtom = gameSessionFamily(value);
        const ownerStateAtom = gameStateFamily(value);
        const ownerPendingStartAtom = pendingGameStartFamily(value);
        let staged: StagedTab | null = null;
        try {
          // A pasted game is stored before anything is torn down: a refusal costs nothing.
          if (intent === "paste" && pasted) {
            const stage = stageTab({
              seed: (id) => tabStorage.seed(id, pasted.tree),
              existingTabIds: jotaiStore
                .get(tabsAtom)
                .flatMap((tab) => [tab.value, getTabTreeKey(tab)]),
            });
            if (stage.kind === "refused") {
              restoreReportOwner(value, reportInvalidation);
              return;
            }
            staged = stage;
          }
          await jotaiStore.get(ownerPendingStartAtom);
          await tauri.killEngines(value);
          await abortExactTabGame(
            value,
            () => jotaiStore.get(ownerGameIdAtom),
            () => jotaiStore.get(ownerSessionAtom),
            (gameId, expectedSession) => tauri.abortGame(gameId, expectedSession),
            (gameId, session) => {
              if (
                jotaiStore.get(ownerGameIdAtom) === gameId &&
                jotaiStore.get(ownerSessionAtom) === session
              ) {
                jotaiStore.set(ownerGameIdAtom, null);
                jotaiStore.set(ownerSessionAtom, null);
                jotaiStore.set(ownerStateAtom, "gameOver");
              }
            },
          );
          // The board stays editable during the waits above: what was entered since is asked about too.
          // A question already open for another tab is left alone; this tab then just stays open.
          storeTypedText();
          if (guarded?.getState().dirty && serializeStoreTree(guarded) !== discardedPgn) {
            if (staged) rollbackStagedTab(staged);
            restoreReportOwner(value, reportInvalidation);
            setPendingClose((open) => open ?? { tabId: value, store: guarded, intent, pasted });
            return;
          }
          let retired = false;
          const pastedTab = staged && pasted ? { staged, name: pasted.name } : undefined;
          // From here the staged tree belongs to the commit: a refusal removes it, and a thrown
          // commit may already have admitted the tab, so it is never rolled back below.
          staged = null;
          startTransition(() => {
            retired =
              intent === "close"
                ? closeWorkspaceTab(value)
                : replaceWithAnalysisBoard(retiredTab, pastedTab);
            if (retired) closeTreeStore(value);
          });
          if (!retired) {
            restoreReportOwner(value, reportInvalidation);
            return;
          }
          // A game opened from a database tab's list returns there, marked. Only this board's
          // origin counts: a board without one must not inherit an earlier board's.
          const origin = retiredTab.gameOrigin;
          returnToDatabaseTabRef.current = releaseOriginBoard(
            value,
            origin.kind === "database" ? origin.gameId : undefined,
          );
          if (pasted) announcePasteNotes(pasted);
        } catch (error) {
          if (staged) rollbackStagedTab(staged);
          restoreReportOwner(value, reportInvalidation);
          notifyUnlessCancelled(t("Common.Error"), error);
          return;
        } finally {
          jotaiStore.set(closingTabsAtom, (previous: Set<string>) => {
            const next = new Set(previous);
            next.delete(value);
            return next;
          });
        }
      }
    },
    [announcePasteNotes, closeWorkspaceTab, replaceWithAnalysisBoard, showTab, t, tabs],
  );

  const closeTab = useCallback(
    (value: string | null, discard = false) => retireTab(value, discard, "close"),
    [retireTab],
  );

  const newAnalysis = useCallback(() => {
    leaveFocusedField();
    const shown = tabs.find((tab) => tab.value === activeTab);
    if (shown?.type === "analysis" && isBoardsPath(pathname)) {
      void retireTab(shown.value, false, "newAnalysis");
      return;
    }
    openFreshTab({ name: t("Home.Card.AnalysisBoard.Title"), type: "analysis" });
  }, [activeTab, openFreshTab, pathname, retireTab, t, tabs]);

  // One paste at a time, app-wide. The board, route and tab are read again after the clipboard
  // read: the paste replaces the board it was started from only if that board is still shown.
  const pasteInFlightRef = useRef(false);
  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);
  const shownBoardTab = useCallback((): Tab | undefined => {
    if (!isBoardsPath(pathnameRef.current)) return undefined;
    const shownId = workspaceStore.get(activeTabAtom);
    return workspaceStore.get(tabsAtom).find((tab) => tab.value === shownId);
  }, [workspaceStore]);
  const refuseGameInProgress = useCallback(() => {
    notifications.show({ message: t("Board.Paste.GameInProgress"), color: "danger" });
  }, [t]);

  const deliverPastedGame = useCallback(
    async (started: Tab | undefined, game: PastedGame) => {
      const shown = shownBoardTab();
      if (shown && isGameInProgress(shown)) {
        refuseGameInProgress();
        return;
      }
      const jotaiStore = getDefaultStore();
      const replaceable =
        started?.type === "analysis" &&
        sameTabOwner(shown, started) &&
        !jotaiStore.get(closingTabsAtom).has(started.value) &&
        !UNREPLACEABLE_STORAGE.includes(tabStorage.getStatus(getTabTreeKey(started)).kind);
      if (replaceable) {
        await retireTab(started.value, false, "paste", game);
        return;
      }
      await runTabCreation({
        create: () =>
          createTab({
            tab: { name: game.name, type: "analysis" },
            setTabs,
            initialTree: game.tree,
          }),
        onSuccess: async () => {
          announcePasteNotes(game);
          await navigate({ to: "/" });
        },
        onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
      });
    },
    [announcePasteNotes, navigate, refuseGameInProgress, retireTab, setTabs, shownBoardTab, t],
  );

  const pasteGame = useCallback(() => {
    if (pasteInFlightRef.current) return;
    const started = shownBoardTab();
    if (started && isGameInProgress(started)) {
      refuseGameInProgress();
      return;
    }
    pasteInFlightRef.current = true;
    void (async () => {
      try {
        const read = await readPastedGame(t);
        if (read.kind === "refused") {
          notifications.show({ message: read.message, color: "danger" });
          return;
        }
        await deliverPastedGame(started, read.game);
      } catch (error) {
        notifyUnlessCancelled(t("Common.Error"), error);
      } finally {
        pasteInFlightRef.current = false;
      }
    })();
  }, [deliverPastedGame, refuseGameInProgress, shownBoardTab, t]);

  const selectTab = useCallback(
    (tabId: string) => {
      if (!tabs.some((tab) => tab.value === tabId)) return;
      handleSetActiveTab(tabId);
      goToBoards();
    },
    [goToBoards, handleSetActiveTab, tabs],
  );

  const selectTabAt = useCallback(
    (index: number) => {
      if (tabs.length === 0) return;
      leaveFocusedField();
      handleSetActiveTab(tabs[Math.min(index, tabs.length - 1)].value);
      goToBoards();
    },
    [goToBoards, handleSetActiveTab, tabs],
  );

  const cycleTabs = useCallback(
    (reverse = false) => {
      const index = tabs.findIndex((tab) => tab.value === activeTab);
      if (index === -1) return;
      selectTabAt((index + (reverse ? tabs.length - 1 : 1)) % tabs.length);
    },
    [activeTab, selectTabAt, tabs],
  );

  const duplicateTab = useCallback(
    (value: string) => {
      const tab = tabs.find((candidate) => candidate.value === value);
      if (!tab) return;
      void runTabCreation({
        create: () =>
          commitNewTab({
            // A file has one tree tab; its copy is an analysis of its own.
            tab: isTreeTab(tab) ? { ...tab, gameOrigin: { kind: "none" } } : { ...tab },
            setTabs,
            seed: (id) => {
              // A treeless trainer's duplicate starts empty.
              if (isTreelessTrainer(tab)) return;
              if (tab.type === "puzzles") {
                const tree =
                  tabStorage.readForClone(getTabTreeKey(tab), tab.treeKey !== undefined) ??
                  defaultTree();
                tabStorage.seed(id, {
                  ...tree,
                  puzzleSession: restorePuzzleSession(tab.value, tree),
                });
              } else if (isTreeTab(tab)) {
                // The copy is backed by no file: the tree tab's record of its file stays behind.
                const tree = tabStorage.readForClone(getTabTreeKey(tab), tab.treeKey !== undefined);
                if (tree)
                  tabStorage.seed(id, { ...tree, sourceStamp: null, appendAttempted: false });
              } else {
                tabStorage.cloneDurable(getTabTreeKey(tab), id, tab.treeKey !== undefined);
              }
            },
            existingTabIds: tabs.flatMap((candidate) => [
              candidate.value,
              getTabTreeKey(candidate),
            ]),
          }),
        onError: (error) => notifyUnlessCancelled(t("Common.Error"), error),
      });
    },
    [setTabs, t, tabs],
  );

  const renameTab = useCallback(
    (tabId: string) => {
      const tab = tabs.find((candidate) => candidate.value === tabId);
      if (!tab) return;
      setRenameValue(t(tab.name, { defaultValue: tab.name }));
      setRenameTarget(tabId);
    },
    [t, tabs],
  );

  const saveRename = () => {
    if (!renameTarget) return;
    if (!tabs.some((tab) => tab.value === renameTarget)) {
      setRenameTarget(null);
      return;
    }
    if (!renameValue.trim()) return;
    setTabs((previous) =>
      previous.map((tab) =>
        tab.value === renameTarget ? { ...tab, name: renameValue.trim() } : tab,
      ),
    );
    setRenameTarget(null);
  };

  const reorderTabs = useCallback(
    (fromIndex: number, toIndex: number) => {
      setTabs((prev) => {
        const result = Array.from(prev);
        const [removed] = result.splice(fromIndex, 1);
        result.splice(toIndex, 0, removed);
        return result;
      });
    },
    [setTabs],
  );

  const closeActiveOrPage = useCallback(() => {
    const page = pageTabOf(pathname);
    const databaseTab = databaseTabIdFromPath(pathname);
    // The Library and Coach pages stay, and so does the cursor in their fields.
    if (!page && databaseTab === null && (isLibraryFamilyPath(pathname) || isCoachPath(pathname)))
      return;
    leaveFocusedField();
    if (page) {
      closePageTab(page);
      return;
    }
    if (databaseTab !== null) {
      closeDatabaseTab(databaseTab);
      return;
    }
    void closeTab(activeTab);
  }, [activeTab, closePageTab, closeTab, pathname]);

  const keyMap = useAtomValue(keyMapAtom);
  useCommandShortcut(
    keyMap.NEW_TAB.keys,
    () => newTab(),
    !firedByNativeMenu("NEW_TAB", keyMap.NEW_TAB.keys),
  );
  useCommandShortcut(
    keyMap.NEW_ANALYSIS.keys,
    () => newAnalysis(),
    !firedByNativeMenu("NEW_ANALYSIS", keyMap.NEW_ANALYSIS.keys),
  );
  useCommandShortcut(keyMap.CLOSE_TAB.keys, closeActiveOrPage);
  useCommandShortcut(keyMap.CYCLE_TABS.keys, () => cycleTabs(), true, { repeat: true });
  useCommandShortcut(keyMap.REVERSE_CYCLE_TABS.keys, () => cycleTabs(true), true, {
    repeat: true,
  });
  const selectTabByDigit = (event: KeyboardEvent) => {
    const digit = Number(pressedKey(event));
    // `selectTabAt` stops at the last tab, which 9 always means.
    selectTabAt(digit === 9 ? Infinity : digit - 1);
  };
  useCommandShortcut(tabDigitKeys("ctrl").join(","), selectTabByDigit);
  // Not from a text field: Option with a digit types a character on macOS, and Alt with the keypad
  // digits types one on Windows.
  useHotkeys(tabDigitKeys("alt").join(","), selectTabByDigit, {
    ...backgroundHotkeyOptions,
    preventDefault: true,
  });

  const commands = useMemo<TabCommands>(
    () => ({
      tabs,
      activeTab,
      selectTab,
      showTab,
      closeTab,
      newAnalysis,
      pasteGame,
      duplicateTab,
      renameTab,
      reorderTabs,
      newTab,
      pageTabs,
      showPageTab,
      closePageTab,
    }),
    [
      activeTab,
      closePageTab,
      closeTab,
      duplicateTab,
      newAnalysis,
      newTab,
      pasteGame,
      showPageTab,
      pageTabs,
      renameTab,
      reorderTabs,
      selectTab,
      showTab,
      tabs,
    ],
  );

  return (
    <TabCommandsContext.Provider value={commands}>
      {children}
      <AppModal
        opened={renameTarget !== null}
        onClose={() => setRenameTarget(null)}
        title={t("Tab.Rename", { defaultValue: "Rename tab" })}
      >
        <TextInput
          data-autofocus
          label={t("Tab.Rename", { defaultValue: "Rename tab" })}
          value={renameValue}
          onChange={(event) => setRenameValue(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) saveRename();
          }}
        />
        <Group justify="end" mt="md">
          <Button variant="default" onClick={() => setRenameTarget(null)}>
            {t("Common.Cancel")}
          </Button>
          <Button onClick={saveRename}>{t("Common.Save")}</Button>
        </Group>
      </AppModal>
      <ConfirmChangesModal
        pendingClose={pendingClose}
        tab={tabs.find((tab) => tab.value === pendingClose?.tabId)}
        onCancel={() => {
          setPendingClose(null);
        }}
        onDiscard={() => {
          setPendingClose(null);
          if (pendingClose)
            void retireTab(pendingClose.tabId, true, pendingClose.intent, pendingClose.pasted);
        }}
        onSaved={() => {
          setPendingClose(null);
          if (pendingClose)
            void retireTab(pendingClose.tabId, true, pendingClose.intent, pendingClose.pasted);
        }}
      />
    </TabCommandsContext.Provider>
  );
}
