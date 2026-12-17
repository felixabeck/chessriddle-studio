import { Alert, Button, Group, Text } from "@mantine/core";
import { Check, Pencil, X } from "lucide-react";
import { useCallback, useLayoutEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { normalizeError } from "@/platform/errors";
import IconAction from "@/components/common/IconAction";
import i18n from "@/i18n";
import {
  getCachedTreeStore,
  type ReadTakeBackPoint,
  type TreeStore,
  type TreeStoreState,
} from "@/state/store/tree";
import { getFileFreshness } from "@/state/fileFreshness";
import { documentChanged } from "@/state/store/treeHistory";
import type { Tab } from "@/state/workspaceTypes";
import { saveToFile, type SaveResult } from "@/utils/tabs";
import { formatNumberedMove, numberMoves } from "@/utils/format";
import { getNodeAtPath } from "@/utils/treeReducer";

/**
 * Read and Edit of a repertoire's tree tab (f-20261212-11). The tree store holds the mode and
 * refuses edits in Read (`READ_ACCESS`); this module sets the mode when the board mounts, saves a
 * command made in Read at once and takes it back when that save fails before writing.
 */

type TabActions = {
  getTab: (tabId: string) => Tab | undefined;
  updateTab: Parameters<typeof saveToFile>[0]["updateTab"];
};

/** How the save of a command made in Read ended. */
export type ReadCommandOutcome =
  | { kind: "saved" }
  /** The write was issued and its outcome is unknown; the change stays and the tab is unverified. */
  | { kind: "uncertain" }
  /** Not written, but the tab moved on (another document, Edit, closed): nothing taken back. */
  | { kind: "kept" }
  /** Nothing was written; the change was taken back. `error` is the failure, when there is one. */
  | { kind: "taken-back"; error?: unknown };

/** The outcome of each store's latest Read command save, for a dialog that must await it. */
const outcomes = new WeakMap<TreeStore, Promise<ReadCommandOutcome>>();

/** The outcome of the store's latest command save in Read, or `null` when none was started. */
export function readCommandOutcome(store: TreeStore): Promise<ReadCommandOutcome> | null {
  return outcomes.get(store) ?? null;
}

function takeBackPoint(state: TreeStoreState): ReadTakeBackPoint {
  return {
    documentId: state.documentId,
    root: state.root,
    headers: state.headers,
    position: state.position,
    practicePath: state.practicePath,
    history: state.history,
    dirty: state.dirty,
    readLine: state.readLine,
    readReturn: state.readReturn,
  };
}

/**
 * Saves every command made in Read in `store` at once, whatever the autosave setting. The save
 * runs to its end even when the board unmounts meanwhile (a freshness panel, a tab switch); the
 * subscription itself lives with the board, the only place a command comes from. Returns the
 * unsubscribe.
 */
export function watchReadCommands(store: TreeStore, tabId: string, actions: TabActions) {
  return store.subscribe((state, previous) => {
    if (
      state.editMode !== "read" ||
      !state.dirty ||
      state.readCommandSave !== null ||
      state.documentId !== previous.documentId ||
      !documentChanged(previous, state)
    )
      return;
    const token = state.beginReadCommandSave();
    if (token === null) return;
    const outcome = saveReadCommand(store, tabId, actions, token, takeBackPoint(previous));
    outcomes.set(store, outcome);
  });
}

async function saveReadCommand(
  store: TreeStore,
  tabId: string,
  actions: TabActions,
  token: number,
  before: ReadTakeBackPoint,
): Promise<ReadCommandOutcome> {
  let uncertain = false;
  let result: SaveResult;
  try {
    result = await saveToFile({
      tab: actions.getTab(tabId),
      store,
      getTab: actions.getTab,
      updateTab: actions.updateTab,
      skipIfClean: true,
      onUncertainWrite: () => {
        uncertain = true;
      },
    });
  } catch (error) {
    result = { status: "failed", error: normalizeError(error) };
  }
  if (uncertain || result === "saved" || result === "cancelled" || result === "superseded") {
    store.getState().endReadCommandSave(token);
    // Cancelled (nothing left to write) and superseded (the tab or its tree moved on during the
    // save) confirm no save of this command: kept, never reported as saved.
    return { kind: uncertain ? "uncertain" : result === "saved" ? "saved" : "kept" };
  }
  // Refused or failed before anything was replaced: the change goes. A store the tab no longer
  // owns, another document or a mode change keeps it (the take-back refuses).
  const error = typeof result === "object" ? result.error : undefined;
  const refusal = refusalReason(tabId);
  const takenBack =
    getCachedTreeStore(tabId) === store && store.getState().takeBackReadCommand(token, before);
  store.getState().endReadCommandSave(token);
  if (!takenBack) return { kind: "kept" };
  // A refusal without an error also shows the freshness panel; the notice names its reason.
  const reason = error ?? refusal;
  notifyUnlessCancelled(i18n.t("Repertoire.Mode.TakenBack"), reason);
  return { kind: "taken-back", error: reason };
}

/** Why a tree tab's save refused without an error, from the freshness state the refusal set. */
function refusalReason(tabId: string): Error {
  const freshness = getFileFreshness(tabId);
  if (freshness.state === "unavailable")
    return new Error(i18n.t("FileFreshness.Unavailable", { context: "tree" }));
  if (freshness.conflictReason === "lossy-source")
    return new Error(i18n.t("FileFreshness.LossySource", { context: "chapter" }));
  return new Error(i18n.t("Repertoire.Mode.FileChanged"));
}

/**
 * Sets a repertoire tree tab's mode when its board mounts: Read for a clean tree, Edit for a
 * tree restored with unsaved changes. Any other tab has no mode. Returns the mode.
 */
export function useRepertoireMode(store: TreeStore, treeTab: boolean) {
  const editMode = useStore(store, (s) => s.editMode);
  useLayoutEffect(() => {
    const state = store.getState();
    if (treeTab && state.editMode === null) state.setEditMode(state.dirty ? "edit" : "read");
    else if (!treeTab && state.editMode !== null) state.setEditMode(null);
  }, [store, treeTab, editMode]);
  return treeTab ? editMode : null;
}

/**
 * The notation header's switch of a repertoire's tree tab: "Edit" in Read; "Done" in Edit, which
 * saves when needed and returns to Read only when the tree is saved.
 */
export function RepertoireModeControl({
  store,
  save,
}: {
  store: TreeStore;
  /** The user save of the tab; it reports its own failure. */
  save: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const editMode = useStore(store, (s) => s.editMode);
  const commandSaving = useStore(store, (s) => s.readCommandSave !== null);
  const [saving, setSaving] = useState(false);
  const done = useCallback(async () => {
    if (saving) return;
    if (store.getState().dirty) {
      setSaving(true);
      try {
        await save();
      } finally {
        setSaving(false);
      }
    }
    if (!store.getState().dirty) store.getState().setEditMode("read");
  }, [save, saving, store]);
  if (editMode === null) return null;
  return editMode === "read" ? (
    <Button
      size="compact-xs"
      variant="subtle"
      leftSection={<Pencil size="0.875rem" />}
      disabled={commandSaving}
      data-repertoire-mode="read"
      data-no-drag="true"
      onClick={() => store.getState().setEditMode("edit")}
    >
      {t("Repertoire.Mode.Edit")}
    </Button>
  ) : (
    <Button
      size="compact-xs"
      variant="light"
      leftSection={<Check size="0.875rem" />}
      loading={saving}
      disabled={saving}
      data-repertoire-mode="edit"
      data-no-drag="true"
      onClick={() => void done()}
    >
      {t("Repertoire.Mode.Done")}
    </Button>
  );
}

/** The way back into the repertoire as notation, numbered from the position it left. */
function routeText(state: TreeStoreState, anchor: number[], moves: string[]): string {
  return numberMoves(moves, getNodeAtPath(state.root, anchor).halfMoves)
    .map((move) => formatNumberedMove(move))
    .join(" ");
}

/**
 * The notice of moves played in Read beside the repertoire (row 75). On a trial move it names the
 * line's first move and offers "Add this line"; after the moves reached a position of the
 * repertoire it offers "Add transposition". Either is a command of Read: added, recorded and saved
 * at once. Its close button hides the notice only; the moves stay on the board.
 */
export function ReadMovesNotice({ store }: { store: TreeStore }) {
  const { t } = useTranslation();
  const line = useStore(store, (s) =>
    s.readLine !== null &&
    s.readLine.documentId === s.documentId &&
    s.readLine.ply > 0 &&
    !s.readLine.noticeHidden
      ? s.readLine
      : null,
  );
  const storedOffer = useStore(store, (s) =>
    s.readReturn !== null && s.readReturn.documentId === s.documentId ? s.readReturn : null,
  );
  const offer = line === null ? storedOffer : null;
  const saving = useStore(store, (s) => s.readCommandSave !== null);
  const route = useStore(store, (s) => (offer ? routeText(s, offer.anchor, offer.moves) : ""));
  if (!line && !offer) return null;
  const add = () => {
    const result = store.getState().addReadMoves(line ? "line" : "transposition");
    if (!result.success) notifyUnlessCancelled(t("Common.Error"), result.error);
  };
  const close = () =>
    line ? store.getState().hideReadLineNotice() : store.getState().clearReadReturn();
  return (
    <Alert
      variant="light"
      color={line ? "warning" : "primary"}
      py={6}
      px="sm"
      radius={0}
      data-read-moves={line ? "line" : "transposition"}
      aria-live="polite"
    >
      <Group justify="space-between" gap="xs" wrap="nowrap">
        <Text size="sm">
          {line
            ? t("Repertoire.Mode.MoveNotHeld", { move: line.nodes[0].san })
            : t("Repertoire.Mode.ReachesRepertoire", { moves: route })}
        </Text>
        <Group gap={4} wrap="nowrap">
          <Button size="compact-xs" variant="filled" disabled={saving} onClick={add}>
            {line ? t("Repertoire.Mode.AddThisLine") : t("Repertoire.Mode.AddTransposition")}
          </Button>
          <IconAction label={t("Common.Close")} size="sm" variant="subtle" onClick={close}>
            <X size="0.875rem" />
          </IconAction>
        </Group>
      </Group>
    </Alert>
  );
}
