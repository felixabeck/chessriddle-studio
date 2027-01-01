import { Stack, Text } from "@mantine/core";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { TreeStateContext } from "@/components/common/TreeStateContext";
import { RepertoireGamesView } from "@/components/panels/practice/RepertoireGamesView";
import { normalizeError, type AppError } from "@/platform/errors";
import { failureSentence } from "@/components/files/notifyError";
import {
  changedDuringCheck,
  getFileFreshness,
  registerFileConflictSave,
  requestFileReconcile,
  setFileFreshness,
  useFileFreshness,
} from "@/state/fileFreshness";
import {
  acquireRepertoireDocument,
  documentStamp,
  type RepertoireDocument,
  type RepertoireDocumentLease,
} from "@/state/repertoireDocument";
import { treeTabState } from "@/utils/treeTabState";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { compareRepertoireTrees } from "@/utils/repertoireTreeSave";
import { isTreeTab, sameTabOwner, useTabActions, type TreeTab } from "@/utils/tabs";
import { getBoardState, pathAcrossTrees } from "@/utils/treeReducer";
import classes from "./FileFreshnessGate.module.css";
import {
  GateFrame,
  GateRecovery,
  GateWaiting,
  isUnavailableFileError,
  useKeepBoardWhileRechecking,
  useGateAction,
  useInstallTree,
  useSaveAsNewGame,
} from "./fileGateShared";

type ReadyDocument = Extract<RepertoireDocument, { status: "ready" }>;

/** Why a repertoire file gives no tree, as its tree tab says it. */
function noTreeMessage(
  noTree: NonNullable<Extract<RepertoireDocument, { status: "ready" }>["noTree"]>,
  t: ReturnType<typeof useTranslation>["t"],
): string {
  if (noTree.reason === "starts") return t("Repertoire.Tree.NoTreeStarts");
  return t("Repertoire.Tree.NoTreeBound");
}

/**
 * The gate of a repertoire's tree tab (f-20261212-08, C5): fresh while the file's games are the
 * ones the tree was built from (the document's stamp). After a change on disk a clean tab shows
 * the new tree, keeping its place by move sequence; a tab with unsaved changes enters the conflict
 * state; a file without a tree says why and shows its games.
 */
export default function TreeTabGate({
  tab,
  closeTab,
  children,
}: {
  tab: TreeTab;
  closeTab: (tabId: string) => void;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const tabId = tab.value;
  const file = tab.gameOrigin.file;
  const handle = file.handle;
  const fileKey = fileWorkspaceKey(handle);
  const store = useContext(TreeStateContext)!;
  const { getTab, updateTab } = useTabActions();
  const freshness = useFileFreshness(tabId);
  const sourceStamp = useStore(store, (state) => state.sourceStamp);
  const appendAttempted = useStore(store, (state) => state.appendAttempted);
  const [retryCount, setRetryCount] = useState(0);
  const [reloadCount, setReloadCount] = useState(0);
  const { viewMountedRef, pendingAction, panelError, setPanelError, runAction } = useGateAction<
    "reload" | "append"
  >(`${tabId}|${fileKey}`, store);
  const onReload = useCallback(() => setReloadCount((count) => count + 1), []);
  const installTree = useInstallTree(store, tabId, onReload, undefined, true);
  // The file's document is held while the tab is mounted, so a rebuild parses only changed games.
  const leaseRef = useRef<RepertoireDocumentLease | null>(null);
  useEffect(() => {
    const lease = acquireRepertoireDocument(handle);
    leaseRef.current = lease;
    return () => {
      if (leaseRef.current === lease) leaseRef.current = null;
      lease.release();
    };
  }, [handle, fileKey]);

  const actionIsCurrent = useCallback(
    (signal: AbortSignal) => {
      if (signal.aborted) return false;
      const current = getTab(tabId);
      return (
        sameTabOwner(current, tab) &&
        isTreeTab(current) &&
        fileWorkspaceKey(current.gameOrigin.file.handle) === fileKey &&
        leaseRef.current !== null
      );
    },
    [getTab, tabId, tab, fileKey],
  );

  /** The tab's game count follows the file's, whatever the document says next. */
  const syncGameCount = useCallback(
    (document: ReadyDocument) =>
      updateTab(tabId, (current) =>
        isTreeTab(current) && current.gameOrigin.file.numGames !== document.gameCount
          ? {
              ...current,
              gameOrigin: {
                ...current.gameOrigin,
                file: { ...current.gameOrigin.file, numGames: document.gameCount },
              },
            }
          : current,
      ),
    [updateTab, tabId],
  );

  /**
   * Installs the tree of `document`, keeping the cursor on the same moves where they remain; a
   * file without a tree installs an empty tree and shows why with the file's games. A check passes
   * the stamp it began from (`capturedStamp`): the board stays mounted through it, so an edit made
   * while the tree is built is a conflict rather than installed over. The player's Reload over a
   * conflict omits it and installs the file's version as asked.
   */
  const install = useCallback(
    async (document: ReadyDocument, signal: AbortSignal, capturedStamp?: string | null) => {
      const tree = await treeTabState(document, file);
      if (!actionIsCurrent(signal)) return false;
      const before = store.getState();
      if (capturedStamp !== undefined && changedDuringCheck(before, capturedStamp)) {
        setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
        return false;
      }
      tree.position =
        getBoardState(before.root.fen) === getBoardState(tree.root.fen)
          ? pathAcrossTrees(before.root, before.position, tree.root)
          : [];
      installTree(tree, document.revision);
      if (!document.tree) {
        setFileFreshness(tabId, "verified", {
          verifiedRevision: document.revision,
          treeless: true,
          errorMessage: document.noTree ? noTreeMessage(document.noTree, t) : null,
        });
      }
      return true;
    },
    [file, actionIsCurrent, store, installTree, tabId, t],
  );

  /** A document that could not be read: unavailable when the file is gone, else a retry. */
  const reportUnreadable = useCallback(
    (error: AppError) => {
      if (isUnavailableFileError(error)) {
        setFileFreshness(tabId, "unavailable", { errorMessage: failureSentence(error, t) ?? null });
      } else {
        setPanelError(failureSentence(error, t) ?? null);
      }
    },
    [tabId, setPanelError, t],
  );

  useEffect(() => {
    if (freshness.state !== "unverified") return;
    const capturedEpoch = freshness.epoch;
    const capturedStamp = store.getState().sourceStamp;
    // A retry starts from the check, not from the last attempt's error.
    setPanelError(null);
    return requestFileReconcile(tabId, async (signal) => {
      const isObsolete = () =>
        !actionIsCurrent(signal) || getFileFreshness(tabId).epoch !== capturedEpoch;
      try {
        const document = await leaseRef.current!.refresh();
        if (isObsolete()) return;
        if (document.status !== "ready") {
          reportUnreadable(document.error);
          return;
        }
        const stamp = await documentStamp(document);
        if (isObsolete()) return;
        syncGameCount(document);
        const latest = store.getState();
        if (latest.appendAttempted) {
          // "Save as new game" may have written the tree elsewhere: the player decides.
          setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
          return;
        }
        if (document.tree && stamp !== null && latest.sourceStamp === stamp) {
          setFileFreshness(tabId, "verified", { verifiedRevision: document.revision });
          return;
        }
        if (latest.sourceStamp === null && latest.dirty) {
          // An uncertain write: verified when the file now holds exactly the tab's tree.
          if (
            document.tree &&
            stamp !== null &&
            compareRepertoireTrees(document.tree.root, latest.root) === "equal"
          ) {
            store.getState().save(stamp, document.revision);
            setFileFreshness(tabId, "verified", { verifiedRevision: document.revision });
          } else {
            setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
          }
          return;
        }
        if (changedDuringCheck(latest, capturedStamp)) {
          setFileFreshness(tabId, "conflict", { conflictReason: "changed" });
          return;
        }
        await install(document, signal, capturedStamp);
      } catch (error) {
        if (isObsolete()) return;
        reportUnreadable(normalizeError(error));
      }
    });
  }, [
    freshness.state,
    freshness.epoch,
    retryCount,
    tabId,
    store,
    sourceStamp,
    actionIsCurrent,
    install,
    syncGameCount,
    reportUnreadable,
    setPanelError,
  ]);

  const reloadFromDisk = useCallback(
    (): Promise<boolean> =>
      runAction("reload", async (signal) => {
        try {
          const document = await leaseRef.current!.refresh();
          if (!actionIsCurrent(signal)) return false;
          if (document.status !== "ready") {
            setPanelError(failureSentence(document.error, t) ?? null);
            return false;
          }
          syncGameCount(document);
          return await install(document, signal);
        } catch (error) {
          if (actionIsCurrent(signal)) setPanelError(failureSentence(error, t) ?? null);
          return false;
        }
      }),
    [runAction, actionIsCurrent, install, syncGameCount, setPanelError, t],
  );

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
  const state = freshness.state;
  const errorMessage = panelError ?? freshness.errorMessage;
  const conflict = state === "conflict";
  const recovery = (conflict || state === "unavailable") && (
    <GateRecovery
      conflict={conflict}
      subject="tree"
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

  if (state === "verified" && freshness.treeless) {
    return wrapper(
      <TreelessGames file={file} tabId={tabId} message={freshness.errorMessage} lease={leaseRef} />,
    );
  }
  if (state === "verified" || conflict || (state === "unverified" && keepBoard))
    return wrapper(children);
  if (state === "unverified" || state === "overdue") {
    return wrapper(
      <GateWaiting
        state={state}
        errorMessage={errorMessage}
        onRetry={() => setRetryCount((count) => count + 1)}
        subject="tree"
      />,
    );
  }
  return wrapper(recovery);
}

/** A repertoire file without a tree: why, and its games (the document gives the outside reasons). */
function TreelessGames({
  file,
  tabId,
  message,
  lease,
}: {
  file: TreeTab["gameOrigin"]["file"];
  tabId: string;
  message: string | null;
  lease: React.RefObject<RepertoireDocumentLease | null>;
}) {
  const [document, setDocument] = useState<RepertoireDocument | null>(null);
  useEffect(() => {
    let live = true;
    void lease.current?.document().then(
      (read) => {
        if (live) setDocument(read);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [lease]);
  return (
    <Stack className={classes.panel} h="100%" gap="sm" p="sm" data-tree-unavailable>
      {message && <Text>{message}</Text>}
      <RepertoireGamesView file={file} document={document} tabId={tabId} />
    </Stack>
  );
}
