/**
 * The parts the freshness gates of a file's game, a database's game and a repertoire tree share: installing
 * a reloaded tree, the one panel action at a time, "Save as new game" and the panels they show.
 */
import { Alert, Button, Group, Loader, Stack, Text } from "@mantine/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { failureSentence, notifyUnlessCancelled } from "@/components/files/notifyError";
import { normalizeError } from "@/platform/errors";
import { deferTreeView, releaseTreeView } from "@/state/deferredTreeView";
import { getFileFreshness, setFileFreshness, type FileFreshnessEntry } from "@/state/fileFreshness";
import type { TreeStore } from "@/state/store/tree";
import { pickPgnFile } from "@/utils/files";
import {
  appendStoreGame,
  isFileBackedTab,
  matchesFileGameTab,
  sameTabOwner,
  serializeStoreTree,
  useTabActions,
  withFileGameCount,
  type Tab,
} from "@/utils/tabs";
import type { GameHeaders } from "@/utils/treeReducer";
import classes from "./FileFreshnessGate.module.css";

export function useInstallTree(
  store: TreeStore,
  tabId: string,
  onReload: () => void,
  onInstalled?: (previous: GameHeaders, next: GameHeaders) => void,
  /** The tab's file is its document (a repertoire tree tab): a reload never replaces it. */
  sameDocument = false,
) {
  return useCallback(
    (
      tree: Parameters<ReturnType<typeof store.getState>["setState"]>[0],
      revision: string | null,
    ) => {
      deferTreeView(store);
      try {
        const previousHeaders = store.getState().headers;
        // Whichever reload reaches the tab first, the same game keeps the tab's own state.
        store.getState().installStoredGame(tree, { sameDocument });
        onInstalled?.(previousHeaders, store.getState().headers);
        const hooks = globalThis as {
          __verifyAppRecordTreeApplied?: () => void;
          __verifyAppStallFreshnessApply?: () => void;
        };
        hooks.__verifyAppRecordTreeApplied?.();
        hooks.__verifyAppStallFreshnessApply?.();
        // Children render in this commit. Deferred readers keep the retained snapshot or skip
        // a fresh walk, so the board can show the installed position without a tree walk.
        // Release schedules the replacement walk after this commit.
        flushSync(() => {
          onReload();
          setFileFreshness(tabId, "verified", { verifiedRevision: revision });
        });
      } finally {
        releaseTreeView(store);
      }
    },
    [store, tabId, onReload, onInstalled, sameDocument],
  );
}

/**
 * Writes the file's game count to a tab of it. Only a changed count is written: a workspace write
 * gives the tab a new identity, which restarts the check that read the count.
 */
export function useSyncGameCount(tabId: string, fileKey: string) {
  const { getTab, updateTab } = useTabActions();
  return useCallback(
    (numGames: number) => {
      const current = getTab(tabId);
      if (!current || withFileGameCount(current, fileKey, numGames) === current) return;
      updateTab(tabId, (previous) => withFileGameCount(previous, fileKey, numGames));
    },
    [getTab, updateTab, tabId, fileKey],
  );
}

export function isUnavailableFileError(error: ReturnType<typeof normalizeError>) {
  return (
    error.backendCategory === "invalid-input" ||
    error.backendCategory === "missing-resource" ||
    error.backendCategory === "conflict"
  );
}

/**
 * The one action a freshness panel runs at a time (reload or save as a new game): its abort
 * controller, pending state and panel error, released when the gate's identity changes or the
 * view unmounts.
 */
export function useGateAction<Action extends string>(identity: string, store: TreeStore) {
  const viewMountedRef = useRef(true);
  const pendingActionRef = useRef(false);
  const actionControllerRef = useRef<AbortController | null>(null);
  const [pendingAction, setPendingAction] = useState<Action | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);

  useEffect(() => {
    viewMountedRef.current = true;
    return () => {
      viewMountedRef.current = false;
      // The action retains its controller lease until its own finally releases it.
      actionControllerRef.current?.abort();
    };
  }, [identity, store]);

  const runAction = useCallback(
    async (action: Action, run: (signal: AbortSignal) => Promise<boolean>) => {
      if (pendingActionRef.current) return false;
      pendingActionRef.current = true;
      const controller = new AbortController();
      actionControllerRef.current = controller;
      setPendingAction(action);
      setPanelError(null);
      try {
        return await run(controller.signal);
      } finally {
        if (actionControllerRef.current === controller) {
          actionControllerRef.current = null;
          pendingActionRef.current = false;
          if (viewMountedRef.current) setPendingAction(null);
        }
      }
    },
    [],
  );
  return { viewMountedRef, pendingAction, panelError, setPanelError, runAction };
}

/**
 * Keeps a gate's board mounted while the file is checked again (`rechecking`) and no error is
 * shown, instead of giving way to "Checking the file…" for the moment of the check, so a write to
 * the file (a Coach comment, another program) does not flash the whole tab. Returns whether the
 * gate shows its board through the check. A first check, a file that does not answer and a check
 * with an error still show the panel; an edit made meanwhile is caught by `changedDuringCheck`.
 *
 * Also drops the panel error once the tab is verified: it outlives the check that set it, and the
 * next check must not show that old error instead of the board.
 */
export function useKeepBoardWhileRechecking(
  freshness: FileFreshnessEntry,
  panelError: string | null,
  setPanelError: (error: string | null) => void,
): boolean {
  const verified = freshness.state === "verified";
  useEffect(() => {
    if (verified) setPanelError(null);
  }, [verified, setPanelError]);
  return (
    freshness.state === "unverified" &&
    freshness.rechecking &&
    panelError === null &&
    freshness.errorMessage === null
  );
}

/**
 * A game tab in conflict holds the player's own version, whatever `dirty` said before: a restored
 * tree without a stamp or with an uncertain append enters the conflict clean. Marking it unsaved
 * makes every way out that replaces the tree (another chapter, Add game, Paste) ask first. A
 * repertoire's tree tab needs none: its clean tree is a version the file held, open in Read.
 *
 * Runs on entering the state only: a reload clears `dirty` before it leaves the conflict.
 */
export function useMarkConflictUnsaved(store: TreeStore, conflict: boolean): void {
  useEffect(() => {
    if (conflict && !store.getState().dirty) store.setState({ dirty: true });
  }, [store, conflict]);
}

/**
 * "Save as new game" of a freshness panel: the tab's tree appended to a file the player picks,
 * the tab then showing that game. With `throwOnFailure` (the quit gate's save) a failure throws.
 */
export function useSaveAsNewGame({
  tab,
  store,
  appendAttempted,
  runAction,
  actionIsCurrent,
  viewMountedRef,
  setPanelError,
}: {
  tab: Tab;
  store: TreeStore;
  appendAttempted: boolean;
  runAction: (action: "append", run: (signal: AbortSignal) => Promise<boolean>) => Promise<boolean>;
  actionIsCurrent: (signal: AbortSignal) => boolean;
  viewMountedRef: React.RefObject<boolean>;
  setPanelError: (message: string | null) => void;
}) {
  const { t } = useTranslation();
  const { getTab, updateTab } = useTabActions();
  const tabId = tab.value;
  // The gate's current store: an action begun under another store (an owner change) no longer
  // completes here.
  const storeRef = useRef(store);
  storeRef.current = store;
  return useCallback(
    async (throwOnFailure = false): Promise<boolean> => {
      if (appendAttempted) return false;
      return runAction("append", async (signal) => {
        let admittedOwner: Tab | undefined;
        const ownsCompletion = () =>
          admittedOwner
            ? viewMountedRef.current &&
              storeRef.current === store &&
              sameTabOwner(getTab(tabId), admittedOwner) &&
              isFileBackedTab(admittedOwner) &&
              matchesFileGameTab(getTab(tabId), admittedOwner.gameOrigin)
            : actionIsCurrent(signal);
        try {
          const selected = await pickPgnFile();
          if (!selected || !actionIsCurrent(signal)) return false;

          const result = await appendStoreGame({
            tab,
            store,
            selected,
            pgn: serializeStoreTree(store),
            isCurrent: () => actionIsCurrent(signal),
            updateTab,
            getTab,
            prepareMessage: t("FileFreshness.CouldNotPrepareAppend"),
            onAdmitted: (successor) => {
              admittedOwner = successor;
            },
          });
          if (result === "uncertain") {
            setPanelError(t("FileFreshness.AppendMayHaveBeenAdded"));
          }
          return result === "saved" && !store.getState().dirty;
        } catch (error) {
          if (!ownsCompletion()) return false;
          const normalized = normalizeError(error);
          if (normalized.backendCategory === "stale-game") {
            setPanelError(t("FileFreshness.AppendChanged"));
          } else {
            // The failure concerns the file the player picked: the tab's own file stays as it is.
            setPanelError(failureSentence(normalized, t) ?? null);
          }
          if (throwOnFailure) throw normalized;
          if (getFileFreshness(tabId).state === "verified") {
            notifyUnlessCancelled(t("Common.Error"), normalized);
          }
          return false;
        }
      });
    },
    [
      appendAttempted,
      runAction,
      actionIsCurrent,
      store,
      tabId,
      tab,
      t,
      updateTab,
      getTab,
      viewMountedRef,
      setPanelError,
    ],
  );
}

/**
 * The gate's outer element, naming its state for the e2e and real-app checks. `bar` stands above
 * the content, which keeps its place so that a bar coming or going never remounts the board.
 */
export function GateFrame({
  state,
  reloadCount,
  tabId,
  bar,
  children,
}: {
  state: string;
  reloadCount: number;
  tabId: string;
  bar?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div
      className={classes.gate}
      data-file-freshness={`${state}:${reloadCount}`}
      data-tab-id={tabId}
    >
      {bar}
      <div className={classes.content}>{children}</div>
    </div>
  );
}

/**
 * What a gated tab shows when it is no plain game. Texts about the tab name the chapter or the
 * repertoire; texts about one stored game say chapter for either (`subject ? "chapter"`). Each `t`
 * call spells its contexts out: the catalogue extractor reads literals only and deletes the
 * variants of a bare `context: subject`.
 */
type GateSubject = "chapter" | "tree";

/** While the file is checked, does not answer, or a game is being added. */
export function GateWaiting({
  state,
  errorMessage,
  onRetry,
  subject,
}: {
  state: "appending" | "unverified" | "overdue";
  errorMessage: string | null;
  onRetry: () => void;
  /** What the tab shows when it is no plain game: a repertoire's chapter, or its whole tree. */
  subject?: GateSubject;
}) {
  const { t } = useTranslation();
  return (
    <Stack align="center" justify="center" h="100%" gap="sm">
      {state === "appending" ? (
        <>
          <Loader />
          <Text>
            {t("FileFreshness.AddingGame", {
              context: subject ? "chapter" : undefined,
            })}
          </Text>
        </>
      ) : state === "overdue" ? (
        <Text>
          {t("FileFreshness.FileNotResponding", {
            context: subject === "chapter" ? "chapter" : subject === "tree" ? "tree" : undefined,
          })}
        </Text>
      ) : errorMessage ? (
        <>
          <Text>{errorMessage}</Text>
          <Button color="gold" onClick={onRetry}>
            {t("FileFreshness.Retry")}
          </Button>
        </>
      ) : (
        <>
          <Loader />
          <Text>{t("FileFreshness.CheckingFile")}</Text>
        </>
      )}
    </Stack>
  );
}

/**
 * The way out of a conflict or a missing game: reload, save as a new game, or close. In a conflict
 * it is a bar above the board, which keeps showing the player's version; without a stored game it
 * is the whole panel.
 */
export function GateRecovery({
  conflict,
  lossySource = false,
  gameReplaced = false,
  appendAttempted,
  errorMessage,
  disabled,
  onReload,
  onSaveAsNew,
  onClose,
  subject,
}: {
  conflict: boolean;
  lossySource?: boolean;
  gameReplaced?: boolean;
  appendAttempted: boolean;
  errorMessage: string | null;
  disabled: boolean;
  onReload: () => void;
  onSaveAsNew: () => void;
  onClose: () => void;
  /** What the tab shows when it is no plain game of a file. */
  subject?: GateSubject | "database";
}) {
  const { t } = useTranslation();
  const database = subject === "database";
  const message = (
    <>
      <Text size={conflict ? "sm" : undefined}>
        {database
          ? conflict
            ? t("FileFreshness.ChangedInDatabase")
            : t("FileFreshness.GameNoLongerInDatabase")
          : conflict
            ? lossySource
              ? t("FileFreshness.LossySource", {
                  defaultValue:
                    "The game in the file contains moves or comments ChessRiddle Studio cannot keep. Saving over it would delete them. You can save your version as a new game.",
                  context: subject ? "chapter" : undefined,
                })
              : t("FileFreshness.Changed", {
                  context:
                    subject === "chapter" ? "chapter" : subject === "tree" ? "tree" : undefined,
                })
            : t("FileFreshness.Unavailable", {
                context:
                  subject === "chapter" ? "chapter" : subject === "tree" ? "tree" : undefined,
              })}
      </Text>
      {appendAttempted && <Text c="dimmed">{t("FileFreshness.AppendMayHaveBeenAdded")}</Text>}
      {errorMessage && <Text className={classes.error}>{errorMessage}</Text>}
    </>
  );
  const reloadLabel = database
    ? t("FileFreshness.ReloadFromDatabase")
    : t("FileFreshness.ReloadFromDisk");
  if (conflict)
    return (
      <Alert variant="light" color="warning" radius={0} py="xs" px="md" className={classes.bar}>
        <Group justify="space-between" gap="sm">
          <Stack gap={2} className={classes.barText}>
            {message}
          </Stack>
          <Group gap="xs">
            <Button size="xs" variant="default" onClick={onReload} disabled={disabled}>
              {reloadLabel}
            </Button>
            <Button
              size="xs"
              color="gold"
              onClick={onSaveAsNew}
              disabled={disabled || appendAttempted}
            >
              {t("FileFreshness.SaveAsNewGame")}
            </Button>
          </Group>
        </Group>
      </Alert>
    );
  return (
    <Stack className={classes.panel} align="center" justify="center" h="100%" gap="sm">
      {message}
      <Group>
        {appendAttempted && (
          <Button color="gold" onClick={onReload} disabled={disabled}>
            {reloadLabel}
          </Button>
        )}
        {!appendAttempted && gameReplaced && (
          <Button color="gold" onClick={onReload} disabled={disabled}>
            {t("FileFreshness.OpenReplacingGame", {
              context: subject ? "chapter" : undefined,
            })}
          </Button>
        )}
        <Button color="gold" onClick={onSaveAsNew} disabled={disabled || appendAttempted}>
          {t("FileFreshness.SaveAsNewGame")}
        </Button>
        <Button variant="default" onClick={onClose} disabled={disabled}>
          {t("Tab.Close")}
        </Button>
      </Group>
    </Stack>
  );
}
