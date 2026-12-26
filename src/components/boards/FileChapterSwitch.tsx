import { use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useAtom, useAtomValue, useSetAtom, useStore as useJotaiStore } from "jotai";
import { notifications } from "@mantine/notifications";
import { useHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import type { AdjacentDirection } from "@/bindings";
import {
  ChapterReturnContext,
  FileChapterSwitchContext,
  FollowTranspositionContext,
  StepGameContext,
  type ChapterLandingTarget,
  type FollowTransposition,
  type StepGame,
  type SwitchFileChapter,
} from "@/components/boards/gameSwitchContext";
import { listedDatabaseTitle } from "@/components/common/useOpenDatabaseGame";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import ConfirmModal from "@/components/common/ConfirmModal";
import ConfirmChangesModal from "@/components/tabs/ConfirmChangesModal";
import { DATABASE_LIST_KEY } from "@/hooks/useDatabaseList";
import { errorUnlessCancelled } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
  addRecentFileAtom,
  applyPreviewMovesHidden,
  type ChapterReturn,
  chapterReturnsFamily,
  currentTabAtom,
  MAX_CHAPTER_RETURNS,
  tabsAtom,
} from "@/state/atoms";
import { setFileFreshness } from "@/state/fileFreshness";
import { beginFileOpen, fileStructureVersion } from "@/state/fileStructureChange";
import { keyMapAtom } from "@/state/keybinds";
import type { TreeStore } from "@/state/store/tree";
import { useOwnerTab, useTabAtom } from "@/state/tabScope";
import type { DatabaseGameList, Tab } from "@/state/workspaceTypes";
import { databaseGameRecent, openDatabaseGame } from "@/utils/databaseGame";
import { databaseHandleKey } from "@/utils/db";
import { getFileGameName, loadFileGame } from "@/utils/files";
import { backgroundHotkeyOptions } from "@/utils/keyboardOwnership";
import { openFile } from "@/utils/openFile";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import {
  getTabFile,
  isFileBackedTab,
  isRepertoireTab,
  replaceFileGame,
  replaceTabGame,
  sameOrigin,
  seedDatabaseGame,
  type DatabaseGameOrigin,
  type FileBackedTab,
} from "@/utils/tabs";
import {
  getBoardState,
  getNodeAtPath,
  locateBoardState,
  type TreeNode,
  type TreeState,
} from "@/utils/treeReducer";

type ChapterSwitchOptions = {
  landing?: ChapterLandingTarget;
  /** The way back this switch takes: it lands on the trail instead of `landing`. */
  back?: ChapterReturn;
  onCommitted?: () => void;
  /** The chapter, or the position in it, is gone; the notice is already shown. */
  onMissing?: () => void;
};

type ChapterSwitchRequest = ChapterSwitchOptions & {
  kind: "file";
  tab: FileBackedTab;
  store: TreeStore;
  fileKey: string;
  chapter: number;
  generation: number;
  controller: AbortController;
  /** The player agreed that the running report ends with the switch. */
  stopsReport?: true;
};

type DatabaseGameTab = Tab & { gameOrigin: DatabaseGameOrigin };

type DatabaseStepRequest = {
  kind: "database";
  tab: DatabaseGameTab;
  store: TreeStore;
  direction: AdjacentDirection;
  generation: number;
  controller: AbortController;
  /** The player agreed that the running report ends with the switch. */
  stopsReport?: true;
};

type GameSwitchRequest = ChapterSwitchRequest | DatabaseStepRequest;

type ChapterTreeSnapshot = Pick<ReturnType<TreeStore["getState"]>, "root" | "headers" | "dirty">;

/** Whether the switch would end a report that still runs in the tab, unasked. */
function endsRunningReport(request: GameSwitchRequest): boolean {
  return !request.stopsReport && request.store.getState().report.inProgress;
}

function isDatabaseGameTab(tab?: Tab | null): tab is DatabaseGameTab {
  return tab?.gameOrigin.kind === "database";
}

/** The position at `path` and each one before it, up to the start. */
function positionTrail(root: TreeNode, path: readonly number[]): ChapterReturn["trail"] {
  return Array.from({ length: path.length + 1 }, (_, back) => {
    const part = path.slice(0, path.length - back);
    return { path: part, boardState: getBoardState(getNodeAtPath(root, part).fen) };
  });
}

/**
 * Where the way back lands: the position left, or the nearest one before it when that one was
 * discarded. Without the position itself only a chapter of the same name counts as the one left.
 */
function locateReturn(
  tree: TreeState,
  { trail, leftName }: ChapterReturn,
  loadedName: string,
): number[] | null {
  for (const [back, { path, boardState }] of trail.entries()) {
    if (back > 0 && loadedName !== leftName) return null;
    const located = locateBoardState(tree.root, path, boardState);
    if (located) return located.position;
  }
  return null;
}

/**
 * The list the tab steps through after landing on `adjacent`: the neighbour's position in the
 * snapshot's order, unpositioned when that position is no longer known, or game-number order with
 * the same filters when the list order no longer applies. A tab without a list keeps none.
 */
function steppedList(
  list: DatabaseGameList | undefined,
  adjacent: { position: number | null; byGameNumber: boolean },
): DatabaseGameList | undefined {
  if (!list) return undefined;
  if (adjacent.byGameNumber) {
    return {
      query: {
        ...list.query,
        options: {
          skipCount: list.query.options?.skipCount ?? false,
          sort: "id",
          direction: "asc",
        },
      },
    };
  }
  if (adjacent.position === null || list.count === undefined) return { query: list.query };
  return { query: list.query, position: adjacent.position, count: list.count };
}

/**
 * Tracks the mounted file-backed tab's identity (`tabId`, `fileKey`, `store`) and proves that an
 * async callback still belongs to the active workspace owner for that file.
 */
export function useFileTabOwner(store: TreeStore) {
  const [currentTab] = useOwnerTab();
  const jotaiStore = useJotaiStore();
  const tabFile = getTabFile(currentTab);
  const tabId = currentTab?.value;
  const fileKey = tabFile ? fileWorkspaceKey(tabFile.handle) : null;
  const currentIdentityRef = useRef({ tabId, fileKey, store });
  currentIdentityRef.current = { tabId, fileKey, store };

  const isCurrentOwner = useCallback(
    (ownerId: string, ownerFileKey: string, ownerStore: TreeStore) => {
      const identity = currentIdentityRef.current;
      if (
        identity.tabId !== ownerId ||
        identity.fileKey !== ownerFileKey ||
        identity.store !== ownerStore
      ) {
        return false;
      }
      // currentTabAtom selects from tabsAtom, so the active tab also proves workspace membership.
      const active = jotaiStore.get(currentTabAtom);
      const activeFile = getTabFile(active);
      return (
        active?.value === ownerId &&
        !!activeFile &&
        fileWorkspaceKey(activeFile.handle) === ownerFileKey
      );
    },
    [jotaiStore],
  );

  return { currentTab, tabFile, tabId, fileKey, isCurrentOwner };
}

/**
 * Tab-scoped owner of game switching and its unsaved-changes confirmation, for a file-backed tab
 * (another chapter of its file) and a database game tab (the next or previous game of the list it
 * was opened from). Mounted outside the side-panel `Tabs`, so switching and the NEXT_GAME /
 * PREVIOUS_GAME hotkeys work regardless of which side panel is active.
 */
export function GameSwitchProvider({ children }: { children: ReactNode }) {
  const store = use(TreeStateContext)!;
  const jotaiStore = useJotaiStore();
  const setTabs = useSetAtom(tabsAtom);
  const addRecentFile = useSetAtom(addRecentFileAtom);
  const keyMap = useAtomValue(keyMapAtom);
  const { cache } = useSWRConfig();
  const { t } = useTranslation();
  const { currentTab, tabId, fileKey, isCurrentOwner } = useFileTabOwner(store);
  const databaseKey = isDatabaseGameTab(currentTab)
    ? databaseHandleKey(currentTab.gameOrigin.database)
    : null;

  const [chapterReturns, setChapterReturns] = useAtom(useTabAtom(chapterReturnsFamily));

  const [switchConfirmation, setSwitchConfirmation] = useState<GameSwitchRequest | null>(null);
  const [reportConfirmation, setReportConfirmation] = useState<GameSwitchRequest | null>(null);

  const switchAbortRef = useRef<AbortController | null>(null);
  const switchGenerationRef = useRef(0);
  const currentOwnerRef = useRef({ currentTab, fileKey, store });
  currentOwnerRef.current = { currentTab, fileKey, store };

  useEffect(() => {
    setSwitchConfirmation(null);
    setReportConfirmation(null);
    return () => {
      switchGenerationRef.current += 1;
      switchAbortRef.current?.abort();
      switchAbortRef.current = null;
    };
  }, [tabId, fileKey, databaseKey, store]);

  const isCurrentDatabaseOwner = useCallback(
    (owner: DatabaseGameTab, ownerStore: TreeStore) => {
      const identity = currentOwnerRef.current;
      if (identity.currentTab?.value !== owner.value || identity.store !== ownerStore) return false;
      // currentTabAtom selects from tabsAtom, so the active tab also proves workspace membership.
      const active = jotaiStore.get(currentTabAtom);
      return (
        active?.value === owner.value &&
        isDatabaseGameTab(active) &&
        sameOrigin(active.gameOrigin, owner.gameOrigin)
      );
    },
    [jotaiStore],
  );

  const isCurrentSwitchRequest = useCallback(
    (request: GameSwitchRequest) =>
      request.generation === switchGenerationRef.current &&
      !request.controller.signal.aborted &&
      (request.kind === "file"
        ? isCurrentOwner(request.tab.value, request.fileKey, request.store)
        : isCurrentDatabaseOwner(request.tab, request.store)),
    [isCurrentOwner, isCurrentDatabaseOwner],
  );

  const loadChapter = useCallback(
    async (request: ChapterSwitchRequest, discardSnapshot?: ChapterTreeSnapshot) => {
      if (!isCurrentSwitchRequest(request)) return;
      const { tab, store: ownerStore, chapter, landing, back, controller } = request;
      switchAbortRef.current = controller;
      if (endsRunningReport(request)) {
        setReportConfirmation(request);
        return;
      }
      const initialTree = discardSnapshot ?? ownerStore.getState();
      if (!discardSnapshot && initialTree.dirty) {
        setSwitchConfirmation(request);
        return;
      }

      const refuseMissing = () => {
        notifications.show({
          color: "danger",
          title: t("Common.Error"),
          message: t("Notation.TranspositionMissingInChapter"),
        });
        request.onMissing?.();
      };

      let endOpen: (() => void) | undefined;
      try {
        endOpen = beginFileOpen(request.fileKey);
        const loaded = await loadFileGame(tab.gameOrigin.file.handle, chapter, controller.signal);
        if (!isCurrentSwitchRequest(request)) {
          return;
        }
        const currentTree = ownerStore.getState();
        if (
          (!discardSnapshot && currentTree.dirty) ||
          currentTree.root !== initialTree.root ||
          currentTree.headers !== initialTree.headers
        ) {
          setSwitchConfirmation(request);
          return;
        }
        let treeToInstall = loaded.tree;
        if (landing || back) {
          let position: number[] | null = null;
          if (loaded.present && back) {
            const loadedName = getFileGameName(loaded.tree.headers, tab.gameOrigin.file);
            position = locateReturn(loaded.tree, back, loadedName);
          } else if (loaded.present && landing) {
            const { path, boardState } = landing;
            position = locateBoardState(loaded.tree.root, path, boardState)?.position ?? null;
          }
          if (!position) {
            refuseMissing();
            return;
          }
          treeToInstall = { ...loaded.tree, position };
        }
        const result = replaceFileGame({
          store: jotaiStore,
          owner: tab,
          treeStore: ownerStore,
          snapshot: initialTree,
          tree: treeToInstall,
          page: chapter,
          isCurrent: () => isCurrentSwitchRequest(request),
        });
        if (result.kind !== "committed") return;
        request.onCommitted?.();
        // The tree was just read from disk, so the gate need not read it a second time.
        if (!loaded.present && chapter < tab.gameOrigin.file.numGames) {
          setFileFreshness(tab.value, "unavailable");
        } else {
          setFileFreshness(tab.value, "verified", { verifiedRevision: loaded.revision });
        }
      } catch (error) {
        if (!isCurrentSwitchRequest(request)) {
          return;
        }
        if (errorUnlessCancelled(error) === null) return;
        if (landing || back) {
          try {
            const count = await tauri.countPgnGames(tab.gameOrigin.file.handle, {
              signal: controller.signal,
            });
            if (!isCurrentSwitchRequest(request)) {
              return;
            }
            if (chapter >= count) {
              refuseMissing();
              return;
            }
          } catch {
            if (!isCurrentSwitchRequest(request)) {
              return;
            }
          }
        }
        notifyUnlessCancelled(t("Common.Error"), error);
      } finally {
        endOpen?.();
        if (switchAbortRef.current === controller) switchAbortRef.current = null;
      }
    },
    [isCurrentSwitchRequest, jotaiStore, t],
  );

  const requestChapter = useCallback(
    (chapter: number, options: ChapterSwitchOptions): Promise<void> => {
      const {
        currentTab: tab,
        fileKey: currentFileKey,
        store: currentStore,
      } = currentOwnerRef.current;
      if (!isFileBackedTab(tab) || currentFileKey === null) return Promise.resolve();
      switchAbortRef.current?.abort();
      const request: ChapterSwitchRequest = {
        ...options,
        kind: "file",
        tab,
        store: currentStore,
        fileKey: currentFileKey,
        chapter,
        generation: ++switchGenerationRef.current,
        controller: new AbortController(),
      };
      setSwitchConfirmation(null);
      setReportConfirmation(null);
      return loadChapter(request);
    },
    [loadChapter],
  );

  const switchChapter = useCallback<SwitchFileChapter>(
    (chapter, landing) => requestChapter(chapter, { landing }),
    [requestChapter],
  );

  const openGameTab = useCallback(
    async (tab: FileBackedTab, chapter: number, landing: ChapterLandingTarget) => {
      switchAbortRef.current?.abort();
      const controller = new AbortController();
      switchAbortRef.current = controller;
      setSwitchConfirmation(null);
      try {
        // Loaded at the click: the module brings Coach code the board does not need otherwise.
        const { activateOrOpenTab } = await import("@/components/coach/openReviewedGame");
        if (controller.signal.aborted) return;
        const result = await activateOrOpenTab({
          store: jotaiStore,
          origin: { ...tab.gameOrigin, gameNumber: chapter },
          landing: { path: [...landing.path], boardState: landing.boardState },
          open: () =>
            openFile(tab.gameOrigin.file, setTabs, {
              gameNumber: chapter,
              store: jotaiStore,
              signal: controller.signal,
            }),
          // The click came from a board, so the board page is already shown.
          navigateToBoard: () => {},
          signal: controller.signal,
        });
        if (result.status === "failed") notifyUnlessCancelled(t("Common.Error"), result.error);
      } catch (error) {
        if (!controller.signal.aborted) notifyUnlessCancelled(t("Common.Error"), error);
      } finally {
        if (switchAbortRef.current === controller) switchAbortRef.current = null;
      }
    },
    [jotaiStore, setTabs, t],
  );

  const followTransposition = useCallback<FollowTransposition>(
    (chapter, landing) => {
      const {
        currentTab: tab,
        fileKey: currentFileKey,
        store: treeStore,
      } = currentOwnerRef.current;
      if (!isFileBackedTab(tab) || currentFileKey === null) return Promise.resolve();
      if (!isRepertoireTab(tab)) return openGameTab(tab, chapter, landing);
      const { root, headers, position } = treeStore.getState();
      const left: ChapterReturn = {
        fileKey: currentFileKey,
        structure: fileStructureVersion(currentFileKey),
        arrivedChapter: chapter,
        leftChapter: tab.gameOrigin.gameNumber,
        leftName: getFileGameName(headers, tab.gameOrigin.file),
        trail: positionTrail(root, position),
      };
      return requestChapter(chapter, {
        landing,
        onCommitted: () =>
          setChapterReturns((returns) => [...returns, left].slice(-MAX_CHAPTER_RETURNS)),
      });
    },
    [openGameTab, requestChapter, setChapterReturns],
  );

  const lastReturn = chapterReturns.at(-1);
  const shownReturn =
    lastReturn &&
    isFileBackedTab(currentTab) &&
    lastReturn.fileKey === fileKey &&
    lastReturn.arrivedChapter === currentTab.gameOrigin.gameNumber &&
    lastReturn.structure === fileStructureVersion(lastReturn.fileKey)
      ? lastReturn
      : null;
  const chapterReturn = useMemo(() => {
    if (!shownReturn) return null;
    const forget = () =>
      setChapterReturns((returns) => returns.filter((entry) => entry !== shownReturn));
    return {
      name: shownReturn.leftName,
      goBack: () => {
        // The chapters may have been renumbered since this was drawn.
        if (shownReturn.structure !== fileStructureVersion(shownReturn.fileKey)) {
          forget();
          return;
        }
        void requestChapter(shownReturn.leftChapter, {
          back: shownReturn,
          onCommitted: forget,
          onMissing: forget,
        });
      },
      dismiss: forget,
    };
  }, [requestChapter, setChapterReturns, shownReturn]);

  const loadDatabaseStep = useCallback(
    async (request: DatabaseStepRequest, discardSnapshot?: ChapterTreeSnapshot) => {
      if (!isCurrentSwitchRequest(request)) return;
      const { tab, store: ownerStore, direction, controller } = request;
      const origin = tab.gameOrigin;
      switchAbortRef.current = controller;
      if (endsRunningReport(request)) {
        setReportConfirmation(request);
        return;
      }
      const initialTree = discardSnapshot ?? ownerStore.getState();
      if (!discardSnapshot && initialTree.dirty) {
        setSwitchConfirmation(request);
        return;
      }

      try {
        const adjacent = await tauri.getAdjacentGame(
          origin.database,
          {
            query: origin.list?.query ?? {},
            gameId: origin.gameId,
            position: origin.list?.position ?? null,
            count: origin.list?.count ?? null,
            direction,
          },
          { signal: controller.signal },
        );
        if (!isCurrentSwitchRequest(request)) return;
        if (adjacent === null) {
          notifications.show({
            message:
              direction === "next"
                ? t("Board.GameNavigation.LastGame")
                : t("Board.GameNavigation.FirstGame"),
          });
          return;
        }
        const databaseTitle = listedDatabaseTitle(
          cache.get(DATABASE_LIST_KEY)?.data,
          origin.database,
        );
        const seeded = await seedDatabaseGame({
          origin: {
            kind: "database",
            database: origin.database,
            gameId: adjacent.game.id,
            linked: adjacent.game.linked ?? undefined,
          },
          game: adjacent.game,
          signal: controller.signal,
        });
        if (!isCurrentSwitchRequest(request)) return;
        if (seeded.origin.kind !== "database") {
          // A row that indexes a linked file game opens as that file's game, in its own tab.
          await openDatabaseGame({
            game: seeded.game,
            database: origin.database,
            databaseTitle,
            setTabs,
            addRecentFile,
            store: jotaiStore,
            signal: controller.signal,
            fromPreview: true,
          });
          return;
        }
        const currentTree = ownerStore.getState();
        if (
          (!discardSnapshot && currentTree.dirty) ||
          currentTree.root !== initialTree.root ||
          currentTree.headers !== initialTree.headers
        ) {
          setSwitchConfirmation(request);
          return;
        }
        const list = steppedList(origin.list, adjacent);
        const result = replaceTabGame({
          store: jotaiStore,
          owner: tab,
          treeStore: ownerStore,
          snapshot: initialTree,
          tree: seeded.tree,
          successor: () => ({
            name: seeded.name,
            gameOrigin: { ...seeded.origin, ...(list ? { list } : {}) },
          }),
          isCurrent: () => isCurrentSwitchRequest(request),
        });
        if (result.kind !== "committed") return;
        // The tree was just read from the database, so the gate need not read it a second time.
        setFileFreshness(tab.value, "verified", { verifiedRevision: null });
        applyPreviewMovesHidden(jotaiStore, tab.value);
        addRecentFile(
          databaseGameRecent({
            game: seeded.game,
            database: origin.database,
            name: seeded.name,
            databaseTitle,
          }),
        );
      } catch (error) {
        if (!isCurrentSwitchRequest(request)) return;
        if (errorUnlessCancelled(error) === null) return;
        notifyUnlessCancelled(t("Common.Error"), error, "database");
      } finally {
        if (switchAbortRef.current === controller) switchAbortRef.current = null;
      }
    },
    [isCurrentSwitchRequest, jotaiStore, t, cache, setTabs, addRecentFile],
  );

  const stepGame = useCallback<StepGame>(
    (direction) => {
      const { currentTab: tab, store: currentStore } = currentOwnerRef.current;
      if (isFileBackedTab(tab)) {
        const { gameNumber, file } = tab.gameOrigin;
        if (direction === "next") {
          if (!file.numGames) return Promise.resolve();
          const nextPage = Math.min(gameNumber + 1, file.numGames - 1);
          return nextPage === gameNumber ? Promise.resolve() : switchChapter(nextPage);
        }
        const previousPage = Math.max(0, gameNumber - 1);
        return previousPage === gameNumber ? Promise.resolve() : switchChapter(previousPage);
      }
      if (!isDatabaseGameTab(tab)) return Promise.resolve();
      switchAbortRef.current?.abort();
      const request: DatabaseStepRequest = {
        kind: "database",
        tab,
        store: currentStore,
        direction,
        generation: ++switchGenerationRef.current,
        controller: new AbortController(),
      };
      setSwitchConfirmation(null);
      setReportConfirmation(null);
      return loadDatabaseStep(request);
    },
    [loadDatabaseStep, switchChapter],
  );

  const steppable = isFileBackedTab(currentTab) || isDatabaseGameTab(currentTab);
  useHotkeys(keyMap.NEXT_GAME.keys, () => void stepGame("next"), {
    ...backgroundHotkeyOptions,
    enabled: steppable,
  });
  useHotkeys(keyMap.PREVIOUS_GAME.keys, () => void stepGame("previous"), {
    ...backgroundHotkeyOptions,
    enabled: steppable,
  });

  function continueSwitchConfirmation(discard: boolean) {
    if (!switchConfirmation || !isCurrentSwitchRequest(switchConfirmation)) return;
    const snapshot = discard ? switchConfirmation.store.getState() : undefined;
    // The generation check also prevents a captured callback from dismissing a newer request.
    setSwitchConfirmation(null);
    if (switchConfirmation.kind === "file") void loadChapter(switchConfirmation, snapshot);
    else void loadDatabaseStep(switchConfirmation, snapshot);
  }

  function continueReportConfirmation() {
    if (!reportConfirmation || !isCurrentSwitchRequest(reportConfirmation)) return;
    // The report runs on until the other game is installed; its own run then stops the engine.
    if (reportConfirmation.kind === "file")
      void loadChapter({ ...reportConfirmation, stopsReport: true });
    else void loadDatabaseStep({ ...reportConfirmation, stopsReport: true });
  }

  return (
    <FileChapterSwitchContext.Provider value={switchChapter}>
      <FollowTranspositionContext.Provider value={followTransposition}>
        <ChapterReturnContext.Provider value={chapterReturn}>
          <StepGameContext.Provider value={stepGame}>
            <ConfirmModal
              title={t("Board.GameNavigation.ReportRunning")}
              description={t("Board.GameNavigation.ReportRunning.Desc")}
              confirmLabel={t("Board.GameNavigation.ReportRunning.Confirm")}
              irreversible={false}
              opened={reportConfirmation !== null}
              onClose={() => setReportConfirmation(null)}
              onConfirm={continueReportConfirmation}
            />
            <ConfirmChangesModal
              pendingClose={
                switchConfirmation
                  ? {
                      tabId: switchConfirmation.tab.value,
                      store: switchConfirmation.store,
                      intent: "switchGame",
                    }
                  : null
              }
              tab={switchConfirmation?.tab}
              onCancel={() => {
                if (!switchConfirmation || !isCurrentSwitchRequest(switchConfirmation)) return;
                setSwitchConfirmation(null);
                switchConfirmation.controller.abort();
              }}
              onDiscard={() => continueSwitchConfirmation(true)}
              onSaved={() => continueSwitchConfirmation(false)}
            />
            {children}
          </StepGameContext.Provider>
        </ChapterReturnContext.Provider>
      </FollowTranspositionContext.Provider>
    </FileChapterSwitchContext.Provider>
  );
}
