import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAtomValue, useSetAtom, useStore as useJotaiStore } from "jotai";
import { notifications } from "@mantine/notifications";
import { useHotkeys } from "react-hotkeys-hook";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import type { AdjacentDirection } from "@/bindings";
import { listedDatabaseTitle } from "@/components/common/useOpenDatabaseGame";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import ConfirmChangesModal from "@/components/tabs/ConfirmChangesModal";
import { DATABASE_LIST_KEY } from "@/hooks/useDatabaseList";
import { errorUnlessCancelled } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import {
  addRecentFileAtom,
  applyPreviewMovesHidden,
  currentTabAtom,
  tabsAtom,
} from "@/state/atoms";
import { setFileFreshness } from "@/state/fileFreshness";
import { beginFileOpen } from "@/state/fileStructureChange";
import { keyMapAtom } from "@/state/keybinds";
import type { TreeStore } from "@/state/store/tree";
import { useOwnerTab } from "@/state/tabScope";
import type { DatabaseGameList, Tab } from "@/state/workspaceTypes";
import { databaseGameRecent, openDatabaseGame } from "@/utils/databaseGame";
import { databaseHandleKey } from "@/utils/db";
import { loadFileGame } from "@/utils/files";
import { backgroundHotkeyOptions } from "@/utils/keyboardOwnership";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import {
  getTabFile,
  isFileBackedTab,
  replaceFileGame,
  replaceTabGame,
  sameOrigin,
  seedDatabaseGame,
  type DatabaseGameOrigin,
  type FileBackedTab,
} from "@/utils/tabs";
import { locateBoardState } from "@/utils/treeReducer";

/**
 * Optional position to land on after loading a target chapter.
 * `boardState` is a `getBoardState` key; `path` is checked first via `locateBoardState` before
 * falling back to the first matching node in the loaded chapter.
 */
export type ChapterLandingTarget = {
  path: readonly number[];
  boardState: string;
};

/**
 * Switches the current file-backed analysis tab to another chapter of its file.
 *
 * `chapter` is the 0-based game index in the file — the same numbering used by
 * `getTabGameNumber`, `loadFileGame` / `tauri.readGames` start index, and
 * `filePositionIndex`'s `chapter` field.
 *
 * When `landing` is provided, the loaded chapter must be present on disk and contain
 * `landing.boardState` (matched via `locateBoardState`). If not, nothing is installed, the open
 * chapter stays untouched, and an error notification is shown.
 */
export type SwitchFileChapter = (chapter: number, landing?: ChapterLandingTarget) => Promise<void>;

/** Steps the current file or database game tab to the next or previous game, in the same tab. */
export type StepGame = (direction: AdjacentDirection) => Promise<void>;

type ChapterSwitchRequest = {
  kind: "file";
  tab: FileBackedTab;
  store: TreeStore;
  fileKey: string;
  chapter: number;
  landing?: ChapterLandingTarget;
  generation: number;
  controller: AbortController;
};

type DatabaseGameTab = Tab & { gameOrigin: DatabaseGameOrigin };

type DatabaseStepRequest = {
  kind: "database";
  tab: DatabaseGameTab;
  store: TreeStore;
  direction: AdjacentDirection;
  generation: number;
  controller: AbortController;
};

type GameSwitchRequest = ChapterSwitchRequest | DatabaseStepRequest;

type ChapterTreeSnapshot = Pick<ReturnType<TreeStore["getState"]>, "root" | "headers" | "dirty">;

const FileChapterSwitchContext = createContext<SwitchFileChapter | null>(null);
const StepGameContext = createContext<StepGame | null>(null);

/** Returns the tab-scoped chapter switcher when inside `GameSwitchProvider`, else `null`. */
export function useFileChapterSwitch(): SwitchFileChapter | null {
  return use(FileChapterSwitchContext);
}

/** Returns the tab-scoped next/previous game step when inside `GameSwitchProvider`, else `null`. */
export function useStepGame(): StepGame | null {
  return use(StepGameContext);
}

function isDatabaseGameTab(tab?: Tab | null): tab is DatabaseGameTab {
  return tab?.gameOrigin.kind === "database";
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

  const [chapterConfirmation, setChapterConfirmation] = useState<GameSwitchRequest | null>(null);

  const chapterAbortRef = useRef<AbortController | null>(null);
  const chapterGenerationRef = useRef(0);
  const currentOwnerRef = useRef({ currentTab, fileKey, store });
  currentOwnerRef.current = { currentTab, fileKey, store };

  useEffect(() => {
    setChapterConfirmation(null);
    return () => {
      chapterGenerationRef.current += 1;
      chapterAbortRef.current?.abort();
      chapterAbortRef.current = null;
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

  const isCurrentChapterRequest = useCallback(
    (request: GameSwitchRequest) =>
      request.generation === chapterGenerationRef.current &&
      !request.controller.signal.aborted &&
      (request.kind === "file"
        ? isCurrentOwner(request.tab.value, request.fileKey, request.store)
        : isCurrentDatabaseOwner(request.tab, request.store)),
    [isCurrentOwner, isCurrentDatabaseOwner],
  );

  const loadChapter = useCallback(
    async (request: ChapterSwitchRequest, discardSnapshot?: ChapterTreeSnapshot) => {
      if (!isCurrentChapterRequest(request)) return;
      const { tab, store: ownerStore, chapter, landing, controller } = request;
      chapterAbortRef.current = controller;
      const initialTree = discardSnapshot ?? ownerStore.getState();
      if (!discardSnapshot && initialTree.dirty) {
        setChapterConfirmation(request);
        return;
      }

      let endOpen: (() => void) | undefined;
      try {
        endOpen = beginFileOpen(request.fileKey);
        const loaded = await loadFileGame(tab.gameOrigin.file.handle, chapter, controller.signal);
        if (!isCurrentChapterRequest(request)) {
          return;
        }
        const currentTree = ownerStore.getState();
        if (
          (!discardSnapshot && currentTree.dirty) ||
          currentTree.root !== initialTree.root ||
          currentTree.headers !== initialTree.headers
        ) {
          setChapterConfirmation(request);
          return;
        }
        let treeToInstall = loaded.tree;
        if (landing) {
          const located = loaded.present
            ? locateBoardState(loaded.tree.root, landing.path, landing.boardState)
            : null;
          if (!located) {
            notifications.show({
              color: "danger",
              title: t("Common.Error"),
              message: t("Notation.TranspositionMissingInChapter"),
            });
            return;
          }
          treeToInstall = { ...loaded.tree, position: located.position };
        }
        const result = replaceFileGame({
          store: jotaiStore,
          owner: tab,
          treeStore: ownerStore,
          snapshot: initialTree,
          tree: treeToInstall,
          page: chapter,
          isCurrent: () => isCurrentChapterRequest(request),
        });
        if (result.kind !== "committed") return;
        // The tree was just read from disk, so the gate need not read it a second time.
        if (!loaded.present && chapter < tab.gameOrigin.file.numGames) {
          setFileFreshness(tab.value, "unavailable");
        } else {
          setFileFreshness(tab.value, "verified", { verifiedRevision: loaded.revision });
        }
      } catch (error) {
        if (!isCurrentChapterRequest(request)) {
          return;
        }
        if (errorUnlessCancelled(error) === null) return;
        if (landing) {
          try {
            const count = await tauri.countPgnGames(tab.gameOrigin.file.handle, {
              signal: controller.signal,
            });
            if (!isCurrentChapterRequest(request)) {
              return;
            }
            if (chapter >= count) {
              notifications.show({
                color: "danger",
                title: t("Common.Error"),
                message: t("Notation.TranspositionMissingInChapter"),
              });
              return;
            }
          } catch {
            if (!isCurrentChapterRequest(request)) {
              return;
            }
          }
        }
        notifyUnlessCancelled(t("Common.Error"), error);
      } finally {
        endOpen?.();
        if (chapterAbortRef.current === controller) chapterAbortRef.current = null;
      }
    },
    [isCurrentChapterRequest, jotaiStore, t],
  );

  const switchChapter = useCallback<SwitchFileChapter>(
    (chapter, landing) => {
      const {
        currentTab: tab,
        fileKey: currentFileKey,
        store: currentStore,
      } = currentOwnerRef.current;
      if (!isFileBackedTab(tab) || currentFileKey === null) return Promise.resolve();
      chapterAbortRef.current?.abort();
      const request: ChapterSwitchRequest = {
        kind: "file",
        tab,
        store: currentStore,
        fileKey: currentFileKey,
        chapter,
        landing,
        generation: ++chapterGenerationRef.current,
        controller: new AbortController(),
      };
      setChapterConfirmation(null);
      return loadChapter(request);
    },
    [loadChapter],
  );

  const loadDatabaseStep = useCallback(
    async (request: DatabaseStepRequest, discardSnapshot?: ChapterTreeSnapshot) => {
      if (!isCurrentChapterRequest(request)) return;
      const { tab, store: ownerStore, direction, controller } = request;
      const origin = tab.gameOrigin;
      chapterAbortRef.current = controller;
      const initialTree = discardSnapshot ?? ownerStore.getState();
      if (!discardSnapshot && initialTree.dirty) {
        setChapterConfirmation(request);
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
        if (!isCurrentChapterRequest(request)) return;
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
        if (!isCurrentChapterRequest(request)) return;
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
          setChapterConfirmation(request);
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
          isCurrent: () => isCurrentChapterRequest(request),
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
        if (!isCurrentChapterRequest(request)) return;
        if (errorUnlessCancelled(error) === null) return;
        notifyUnlessCancelled(t("Common.Error"), error, "database");
      } finally {
        if (chapterAbortRef.current === controller) chapterAbortRef.current = null;
      }
    },
    [isCurrentChapterRequest, jotaiStore, t, cache, setTabs, addRecentFile],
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
      chapterAbortRef.current?.abort();
      const request: DatabaseStepRequest = {
        kind: "database",
        tab,
        store: currentStore,
        direction,
        generation: ++chapterGenerationRef.current,
        controller: new AbortController(),
      };
      setChapterConfirmation(null);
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

  function continueChapterConfirmation(discard: boolean) {
    if (!chapterConfirmation || !isCurrentChapterRequest(chapterConfirmation)) return;
    const snapshot = discard ? chapterConfirmation.store.getState() : undefined;
    // The generation check also prevents a captured callback from dismissing a newer request.
    setChapterConfirmation(null);
    if (chapterConfirmation.kind === "file") void loadChapter(chapterConfirmation, snapshot);
    else void loadDatabaseStep(chapterConfirmation, snapshot);
  }

  return (
    <FileChapterSwitchContext.Provider value={switchChapter}>
      <StepGameContext.Provider value={stepGame}>
        <ConfirmChangesModal
          pendingClose={
            chapterConfirmation
              ? { tabId: chapterConfirmation.tab.value, store: chapterConfirmation.store }
              : null
          }
          tab={chapterConfirmation?.tab}
          onCancel={() => {
            if (!chapterConfirmation || !isCurrentChapterRequest(chapterConfirmation)) return;
            setChapterConfirmation(null);
            chapterConfirmation.controller.abort();
          }}
          onDiscard={() => continueChapterConfirmation(true)}
          onSaved={() => continueChapterConfirmation(false)}
        />
        {children}
      </StepGameContext.Provider>
    </FileChapterSwitchContext.Provider>
  );
}
