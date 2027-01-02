import { Button, Stack, Text } from "@mantine/core";
import {
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { normalizeError } from "@/platform/errors";
import { failureSentence, notifyUnlessCancelled } from "@/components/files/notifyError";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import type { TreeStore } from "@/state/store/tree";
import { getFileGameName, loadFileGame, readFileGame, sameGameIdentity } from "@/utils/files";
import { parsePGN } from "@/utils/chess";
import type { GameHeaders } from "@/utils/treeReducer";
import { tauri } from "@/platform/tauri";
import { databaseGameToTree } from "@/utils/databaseGameTree";
import { databaseHandleKey } from "@/utils/db";
import {
  AddGameContext,
  appendBlankGame,
  getAddGameLease,
  subscribeAddGame,
  isDraftGameOrigin,
  isFileBackedTab,
  isRepertoireTab,
  isTreeTab,
  matchesFileGameTab,
  serializeStoreTree,
  sameTabOwner,
  saveToDatabase,
  useTabActions,
  type FileBackedTab,
} from "@/utils/tabs";
import type { Tab } from "@/utils/tabs";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import {
  changedDuringCheck,
  getFileFreshness,
  registerFileConflictSave,
  requestFileReconcile,
  setFileFreshness,
  useFileFreshness,
} from "@/state/fileFreshness";
import {
  GateFrame,
  GateRecovery,
  GateWaiting,
  isUnavailableFileError,
  useMarkConflictUnsaved,
  useKeepBoardWhileRechecking,
  useGateAction,
  useInstallTree,
  useSaveAsNewGame,
  useSyncGameCount,
} from "./fileGateShared";

// A repertoire's tree tab loads its gate with the repertoire document, outside the entry bundle.
const TreeTabGate = lazy(() => import("./TreeTabGate"));
import { useCollectionCurrency } from "@/state/linkedCollections";
import { useDatabaseList } from "@/hooks/useDatabaseList";
import { wrappingButton } from "@/components/common/wrappingButton";

function useAddGameLease(store: TreeStore) {
  return useSyncExternalStore(
    useCallback((listener) => subscribeAddGame(store, listener), [store]),
    useCallback(() => getAddGameLease(store), [store]),
  );
}

type Props = {
  tab: Tab;
  closeTab: (tabId: string) => void;
  children: React.ReactNode;
};

export default function FileFreshnessGate({ tab, closeTab, children }: Props) {
  // Drafts have no stored game to poll or recover. Resolve their target only on explicit save.
  if (isDraftGameOrigin(tab.gameOrigin)) return <>{children}</>;
  if (tab.gameOrigin.kind === "database")
    return (
      <DatabaseOriginGate tab={tab} closeTab={closeTab}>
        {children}
      </DatabaseOriginGate>
    );
  if (isTreeTab(tab))
    return (
      <Suspense fallback={null}>
        <TreeTabGate tab={tab} closeTab={closeTab}>
          {children}
        </TreeTabGate>
      </Suspense>
    );
  if (!isFileBackedTab(tab)) return <>{children}</>;
  return (
    <LinkedFileOriginGate tab={tab} closeTab={closeTab}>
      {children}
    </LinkedFileOriginGate>
  );
}

function DatabaseOriginGate({ tab, closeTab, children }: Props) {
  const currency = useCollectionCurrency(
    tab.gameOrigin.kind === "database" ? tab.gameOrigin.database : null,
  );
  if (!currency.collection)
    return (
      <DatabaseConflictGate tab={tab} closeTab={closeTab}>
        {children}
      </DatabaseConflictGate>
    );
  return (
    <RetiredOriginRecovery
      tab={tab}
      preservedOriginal={currency.collection.status === "preservedOriginal"}
    />
  );
}

function DatabaseConflictGate({ tab, closeTab, children }: Props) {
  const { t } = useTranslation();
  const store = useContext(TreeStateContext)!;
  const { getTab, updateTab } = useTabActions();
  const freshness = useFileFreshness(tab.value);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [reloadCount, setReloadCount] = useState(0);
  const onReload = useCallback(() => setReloadCount((count) => count + 1), []);
  const installTree = useInstallTree(store, tab.value, onReload);
  const flight = useRef<AbortController | null>(null);
  const origin = tab.gameOrigin;
  const databaseKey = origin.kind === "database" ? databaseHandleKey(origin.database) : null;
  const gameId = origin.kind === "database" ? origin.gameId : null;
  const identity = { tab, store, databaseKey, gameId };
  const identityRef = useRef(identity);
  identityRef.current = identity;

  useEffect(() => {
    setPending(false);
    return () => {
      flight.current?.abort();
      flight.current = null;
    };
  }, [tab.value, databaseKey, gameId, store]);

  const isCurrent = useCallback(
    (signal: AbortSignal) => {
      const current = getTab(tab.value);
      const latest = identityRef.current;
      return (
        !signal.aborted &&
        latest.store === store &&
        latest.tab.value === tab.value &&
        latest.databaseKey === databaseKey &&
        latest.gameId === gameId &&
        sameTabOwner(current, tab) &&
        current.gameOrigin.kind === "database" &&
        databaseHandleKey(current.gameOrigin.database) === databaseKey &&
        current.gameOrigin.gameId === gameId
      );
    },
    [getTab, tab, store, databaseKey, gameId],
  );

  const runAction = useCallback(async (run: (signal: AbortSignal) => Promise<boolean>) => {
    if (flight.current) return false;
    const controller = new AbortController();
    flight.current = controller;
    setPending(true);
    setPanelError(null);
    try {
      return await run(controller.signal);
    } finally {
      if (flight.current === controller) {
        flight.current = null;
        if (!controller.signal.aborted) setPending(false);
      }
    }
  }, []);

  const reload = () =>
    runAction(async (signal) => {
      if (origin.kind !== "database" || !isCurrent(signal)) return false;
      try {
        const result = await tauri.getDbGame(origin.database, origin.gameId, null, { signal });
        if (!isCurrent(signal)) return false;
        if (result.kind === "missing") {
          setFileFreshness(tab.value, "unavailable");
          return false;
        }
        const tree = await databaseGameToTree(result.game, origin.database, { signal });
        if (!isCurrent(signal)) return false;
        installTree(tree, null);
        return true;
      } catch (error) {
        if (isCurrent(signal)) setPanelError(failureSentence(error, t) ?? null);
        return false;
      }
    });

  const saveAsNew = useCallback(
    (throwOnFailure = false) =>
      runAction(async (signal) => {
        if (origin.kind !== "database" || !isCurrent(signal)) return false;
        const result = await saveToDatabase({
          tab,
          store,
          database: origin.database,
          getTab,
          updateTab,
        });
        if (typeof result === "object" && result.status === "failed") {
          if (!isCurrent(signal)) return false;
          setPanelError(failureSentence(result.error, t) ?? null);
          if (throwOnFailure) throw result.error;
        }
        return result === "saved" && !store.getState().dirty;
      }),
    [runAction, origin, isCurrent, tab, store, getTab, updateTab, t],
  );

  useEffect(
    () => registerFileConflictSave(tab.value, () => saveAsNew(true)),
    [tab.value, saveAsNew],
  );

  const conflict = freshness.state === "conflict";
  useMarkConflictUnsaved(store, conflict);
  const recovery = (conflict || freshness.state === "unavailable") && (
    <GateRecovery
      conflict={conflict}
      subject="database"
      appendAttempted={false}
      errorMessage={panelError ?? freshness.errorMessage}
      disabled={pending}
      onReload={() => void reload()}
      onSaveAsNew={() => void saveAsNew()}
      onClose={() => closeTab(tab.value)}
    />
  );
  return (
    <GateFrame
      state={freshness.state}
      reloadCount={reloadCount}
      tabId={tab.value}
      bar={conflict && recovery}
    >
      {recovery && !conflict ? recovery : children}
    </GateFrame>
  );
}

function LinkedFileOriginGate({ tab, closeTab, children }: Props & { tab: FileBackedTab }) {
  const tree = useContext(TreeStateContext)!;
  const linked = useStore(tree, (state) => state.linkedSource);
  const { data } = useDatabaseList(!!linked);
  const descriptor = data?.collections?.find((collection) => collection.id === linked?.collection);
  const currency = useCollectionCurrency(descriptor?.database, descriptor);
  if (
    descriptor?.status === "preservedOriginal" ||
    currency.collection?.status === "preservedOriginal"
  )
    return <RetiredOriginRecovery tab={tab} preservedOriginal />;
  return (
    <FileBackedGate tab={tab} closeTab={closeTab}>
      {children}
    </FileBackedGate>
  );
}

function RetiredOriginRecovery({
  tab,
  preservedOriginal = false,
}: {
  tab: Tab;
  preservedOriginal?: boolean;
}) {
  const { t } = useTranslation();
  const tree = useContext(TreeStateContext)!;
  const { updateTab } = useTabActions();
  return (
    <Stack role="alert" p="md">
      <Text className="wrap-anywhere">
        {preservedOriginal
          ? t("Collections.PreservedOriginal")
          : t("Collections.RetiredTab", {
              defaultValue:
                "This database now indexes a PGN collection. Save this game as a new file to preserve your edits.",
            })}
      </Text>
      <Button
        styles={wrappingButton}
        onClick={() => {
          if (updateTab(tab.value, (current) => ({ ...current, gameOrigin: { kind: "none" } })))
            tree.getState().setLinkedSource(null);
        }}
      >
        {t("Collections.KeepEdits", { defaultValue: "Keep these edits as a new game" })}
      </Button>
    </Stack>
  );
}

function FileBackedGate({
  tab,
  closeTab,
  children,
}: Props & {
  tab: FileBackedTab;
}) {
  const { t } = useTranslation();
  const tabId = tab.value;
  const origin = tab.gameOrigin;
  const handle = origin.file.handle;
  const repertoire = isRepertoireTab(tab);
  const fileKey = fileWorkspaceKey(handle);
  const gameNumber = origin.gameNumber;
  const store = useContext(TreeStateContext)!;
  const { workspace, getTab, updateTab } = useTabActions();
  const freshness = useFileFreshness(tabId);
  const addGameLease = useAddGameLease(store);
  const addingGame =
    !!addGameLease &&
    sameTabOwner(tab, addGameLease.owner) &&
    matchesFileGameTab(tab, addGameLease.owner.gameOrigin);
  const sourceStamp = useStore(store, (state) => state.sourceStamp);
  const appendAttempted = useStore(store, (state) => state.appendAttempted);
  const [retryCount, setRetryCount] = useState(0);
  const [reloadCount, setReloadCount] = useState(0);
  const { viewMountedRef, pendingAction, panelError, setPanelError, runAction } = useGateAction<
    "reload" | "append"
  >(`${tabId}|${fileKey}|${gameNumber}`, store);
  const freshnessErrorMessageRef = useRef(freshness.errorMessage);
  freshnessErrorMessageRef.current = freshness.errorMessage;
  const actionIdentity = { tabId, fileKey, gameNumber, store };
  const actionIdentityRef = useRef(actionIdentity);
  actionIdentityRef.current = actionIdentity;

  const onReload = useCallback(() => setReloadCount((count) => count + 1), []);
  // A derived title follows the installed game, as a page switch renames the tab; a manual
  // name (one that differs from the outgoing game's derived title) is kept.
  const followTitle = useCallback(
    (previous: GameHeaders, next: GameHeaders) => {
      updateTab(tabId, (current) => {
        if (!isFileBackedTab(current) || !matchesFileGameTab(current, origin)) return current;
        const file = current.gameOrigin.file;
        const name = getFileGameName(next, file);
        const followsOutgoing = current.name === getFileGameName(previous, file);
        return followsOutgoing && current.name !== name ? { ...current, name } : current;
      });
    },
    [updateTab, tabId, origin],
  );
  const installDiskTree = useInstallTree(store, tabId, onReload, followTitle);
  const syncGameCount = useSyncGameCount(tabId, fileKey);

  const actionIsCurrent = useCallback(
    (signal: AbortSignal) => {
      if (signal.aborted) return false;
      const currentTab = getTab(tabId);
      return (
        actionIdentityRef.current.tabId === tabId &&
        actionIdentityRef.current.fileKey === fileKey &&
        actionIdentityRef.current.gameNumber === gameNumber &&
        actionIdentityRef.current.store === store &&
        matchesFileGameTab(currentTab, tab.gameOrigin) &&
        sameTabOwner(currentTab, tab)
      );
    },
    [getTab, tabId, fileKey, gameNumber, store, tab],
  );

  useEffect(() => {
    if (addingGame || freshness.state !== "unverified") return;
    const capturedEpoch = freshness.epoch;
    const capturedStamp = store.getState().sourceStamp;
    setPanelError(freshnessErrorMessageRef.current);
    return requestFileReconcile(tabId, async (signal) => {
      const isObsolete = () =>
        !actionIsCurrent(signal) || getFileFreshness(tabId).epoch !== capturedEpoch;
      let gameRead = false;
      try {
        const current = await readFileGame(handle, gameNumber, signal);
        gameRead = true;
        const linkedSource = current.linked ?? null;
        if (isObsolete()) return;
        // Games may have been added or removed elsewhere (another tab, the Coach, a program). A
        // tab whose game is gone keeps its count: Reload tells by it that the game was there.
        if (current.present) {
          const numGames = await tauri.countPgnGames(handle, { signal });
          if (isObsolete()) return;
          syncGameCount(numGames);
        }
        const latestTree = store.getState();
        if (
          linkedSource &&
          latestTree.dirty &&
          (!latestTree.linkedSource || latestTree.linkedSource.generation !== current.revision)
        ) {
          setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
          return;
        }
        if (latestTree.appendAttempted) {
          setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
          return;
        }
        if (latestTree.sourceStamp === null) {
          if (!current.present || current.pgn.trim() !== serializeStoreTree(store).trim()) {
            setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
            return;
          }
          // The file holds exactly the tree, so the tree has no unsaved change: an uncertain
          // write did land. (A Read repertoire has no autosave that would end `dirty` later.)
          store.getState().save(current.stamp, current.revision);
          setFileFreshness(tabId, "verified", { verifiedRevision: current.revision });
          return;
        }
        if (!current.present && current.stamp !== capturedStamp) {
          setFileFreshness(tabId, "unavailable");
          setPanelError(
            t("FileFreshness.GameNoLongerInFile", { context: repertoire ? "chapter" : undefined }),
          );
          return;
        }
        if (current.stamp === latestTree.sourceStamp) {
          store.getState().setLinkedSource(linkedSource);
          setFileFreshness(tabId, "verified", { verifiedRevision: current.revision });
          return;
        }
        if (changedDuringCheck(latestTree, capturedStamp)) {
          setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
          return;
        }
        const tree = { ...(await parsePGN(current.pgn, undefined, { signal })), linkedSource };
        if (isObsolete()) return;
        const beforeReplace = store.getState();
        if (changedDuringCheck(beforeReplace, capturedStamp)) {
          setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
          return;
        }
        if (!sameGameIdentity(beforeReplace.headers, tree.headers)) {
          const message = t("FileFreshness.GameReplaced", {
            context: repertoire ? "chapter" : undefined,
          });
          setFileFreshness(tabId, "unavailable", { gameReplaced: true, errorMessage: message });
          setPanelError(message);
          return;
        }
        tree.sourceStamp = current.stamp;
        installDiskTree(tree, current.revision);
      } catch (error) {
        if (isObsolete()) return;
        const normalized = normalizeError(error);
        if (isUnavailableFileError(normalized)) {
          setFileFreshness(tabId, "unavailable");
          // Only the game's own read can say that its number is gone.
          if (gameRead) setPanelError(failureSentence(normalized, t) ?? null);
          else if (normalized.backendCategory === "invalid-input") {
            setPanelError(
              t("FileFreshness.GameNoLongerInFile", {
                context: repertoire ? "chapter" : undefined,
              }),
            );
          }
          return;
        }
        setPanelError(failureSentence(normalized, t) ?? null);
      }
    });
  }, [
    freshness.state,
    freshness.epoch,
    addingGame,
    retryCount,
    tabId,
    gameNumber,
    store,
    handle,
    sourceStamp,
    actionIsCurrent,
    installDiskTree,
    syncGameCount,
    setPanelError,
    repertoire,
    t,
  ]);

  const appendGame = useCallback(
    (captured: Tab | undefined) =>
      appendBlankGame({
        captured,
        store,
        workspace,
        getTab,
        updateTab,
        uncertainMessage: t("FileFreshness.AddGameMayHaveBeenAdded", {
          context: repertoire ? "chapter" : undefined,
        }),
        changedMessage: t("FileFreshness.AddGameChanged", {
          context: repertoire ? "chapter" : undefined,
        }),
        onError: (error) => {
          if (viewMountedRef.current) notifyUnlessCancelled(t("Common.Error"), error);
        },
      }),
    [workspace, getTab, updateTab, store, repertoire, t, viewMountedRef],
  );

  const reloadFromDisk = useCallback(async (): Promise<boolean> => {
    return runAction("reload", async (signal) => {
      try {
        const loaded = await loadFileGame(handle, gameNumber, signal);
        if (!actionIsCurrent(signal)) return false;
        if (!loaded.present && gameNumber < origin.file.numGames) {
          setFileFreshness(tabId, "unavailable");
          setPanelError(
            t("FileFreshness.GameNoLongerInFile", { context: repertoire ? "chapter" : undefined }),
          );
          return false;
        }
        if (loaded.present) {
          const numGames = await tauri.countPgnGames(handle, { signal });
          if (!actionIsCurrent(signal)) return false;
          syncGameCount(numGames);
        }
        installDiskTree(loaded.tree, loaded.revision);
        setPanelError(null);
        return true;
      } catch (error) {
        if (actionIsCurrent(signal)) {
          const normalized = normalizeError(error);
          if (isUnavailableFileError(normalized)) {
            setFileFreshness(tabId, "unavailable");
          }
          setPanelError(failureSentence(normalized, t) ?? null);
        }
        return false;
      }
    });
  }, [
    runAction,
    actionIsCurrent,
    handle,
    gameNumber,
    origin.file.numGames,
    tabId,
    installDiskTree,
    syncGameCount,
    setPanelError,
    repertoire,
    t,
  ]);

  const appendAsNewGame = useSaveAsNewGame({
    tab,
    store,
    appendAttempted,
    runAction,
    actionIsCurrent,
    viewMountedRef,
    setPanelError,
  });

  useEffect(
    () => registerFileConflictSave(tabId, () => appendAsNewGame(true)),
    [tabId, appendAsNewGame],
  );

  const keepBoard = useKeepBoardWhileRechecking(freshness, panelError, setPanelError);
  const state = addingGame ? "appending" : freshness.state;
  const errorMessage = panelError ?? freshness.errorMessage;
  const conflict = state === "conflict";
  useMarkConflictUnsaved(store, conflict);
  const recovery = (conflict || state === "unavailable") && (
    <GateRecovery
      conflict={conflict}
      lossySource={freshness.conflictReason === "lossy-source"}
      gameReplaced={freshness.gameReplaced}
      subject={repertoire ? "chapter" : undefined}
      appendAttempted={appendAttempted}
      errorMessage={errorMessage}
      disabled={pendingAction !== null}
      onReload={() => void reloadFromDisk()}
      onSaveAsNew={() => void appendAsNewGame()}
      onClose={() => closeTab(tabId)}
    />
  );
  const wrapper = (content: React.ReactNode) => (
    <GateFrame state={state} reloadCount={reloadCount} tabId={tabId} bar={conflict && recovery}>
      {content}
    </GateFrame>
  );

  if (state === "verified" || conflict || (state === "unverified" && keepBoard))
    return wrapper(
      <AddGameContext.Provider value={appendGame}>{children}</AddGameContext.Provider>,
    );
  if (state === "appending" || state === "unverified" || state === "overdue") {
    return wrapper(
      <GateWaiting
        state={state}
        errorMessage={errorMessage}
        onRetry={() => setRetryCount((count) => count + 1)}
        subject={repertoire ? "chapter" : undefined}
      />,
    );
  }
  return wrapper(recovery);
}
