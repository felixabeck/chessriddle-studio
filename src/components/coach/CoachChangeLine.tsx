import { Badge, Button, Group, Text } from "@mantine/core";
import { useStore } from "jotai";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CoachChangeAction,
  CoachChangeKind,
  CoachChangeRecord,
  NotebookError,
} from "@/bindings";
import { NotebookCommandError, notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { loadTurnDatabases } from "@/utils/coach/lookupDatabases";
import classes from "./CoachPage.module.css";
import {
  isInGameStore,
  isNotebookStoreFatalError,
  type NotebookStoreFatalState,
} from "./coachPageState";
import { formatNotebookErrorMessage } from "./notebookErrorText";
import { PROFILE_FIELDS, useProfileFieldLabel } from "./profileFields";

type UndoState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "undone" }
  | { status: "refused"; reason: "changedInMeantime" | "nothingLeft" }
  | { status: "failed"; code: NotebookError };

function formatChangeAction(
  t: ReturnType<typeof useTranslation>["t"],
  action: CoachChangeAction,
): string {
  switch (action) {
    case "written":
      return t("Coach.Notebook.Changes.Action.Written");
    case "changed":
      return t("Coach.Notebook.Changes.Action.Changed");
    case "archived":
      return t("Coach.Notebook.Changes.Action.Archived");
    case "deleted":
      return t("Coach.Notebook.Changes.Action.Deleted");
    case "focused":
      return t("Coach.Notebook.Changes.Action.Focused");
    case "unfocused":
      return t("Coach.Notebook.Changes.Action.Unfocused");
    case "restored":
      return t("Coach.Notebook.Changes.Action.Restored");
  }
}

/** The kind a change line names beside its title; notes, principles and profile fields need none. */
function formatChangeKind(
  t: ReturnType<typeof useTranslation>["t"],
  kind: CoachChangeKind,
): string | null {
  switch (kind) {
    case "material":
      return t("Coach.Notebook.Changes.Kind.Material");
    case "lesson":
      return t("Coach.Notebook.Kind.Lesson");
    case "gameNote":
      return t("Coach.Notebook.Changes.Kind.GameNote");
    case "gameComment":
      return t("Coach.Notebook.Changes.Kind.GameComment");
    case "plan":
      return t("Coach.Notebook.Changes.Kind.Plan");
    case "task":
      return t("Coach.Notebook.Changes.Kind.Task");
    case "event":
      return t("Coach.Notebook.Changes.Kind.Event");
    case "sessionNote":
      return t("Coach.Notebook.Changes.Kind.SessionNote");
    case "review":
      return t("Coach.Notebook.Changes.Kind.Review");
    case "procedure":
      return t("Coach.Notebook.Kind.Procedure");
    case "mistakeKind":
      return t("Coach.Notebook.Changes.Kind.MistakeKind");
    case "game":
      return t("Coach.Notebook.Changes.Kind.Game");
    case "repertoire":
      return t("Coach.Notebook.Changes.Kind.Repertoire");
    case "puzzleNote":
      return t("Coach.Notebook.Changes.Kind.PuzzleNote");
    case "keptMove":
      return t("Coach.Notebook.Changes.Kind.KeptMove");
    case "folder":
      return t("Library.Folder", { defaultValue: "Folder" });
    case "principle":
    case "note":
    case "coachNote":
    case "profile":
      return null;
  }
}

/** Whether "Open" has something to show: no game, puzzle or kept move (the answer links them), and
 * of a deleted item only its day or list. */
function canOpenChange(change: CoachChangeRecord): boolean {
  if (
    isInGameStore(change.entryKind) ||
    change.entryKind === "puzzleNote" ||
    change.entryKind === "keptMove"
  ) {
    return false;
  }
  if (change.action !== "deleted" || change.undone) return true;
  // The day of a deleted task, date or session and the list of kinds are still there.
  return (
    change.entryKind === "task" ||
    change.entryKind === "event" ||
    change.entryKind === "sessionNote" ||
    change.entryKind === "mistakeKind"
  );
}

type UndoAllState =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; skipped: number; failed: number }
  | { status: "failed"; code: NotebookError };

/**
 * The game sources an undo restores the Coach's changes of games in (area 2): the Library's
 * databases and collections by their stable key, read when the player undoes. When changes of games
 * are among them and the Library cannot be listed, the undo fails as "not restored", so
 * the player can try again, instead of reporting the games as changed in the meantime.
 */
function useUndoSources() {
  const store = useStore();
  return useCallback(
    async (restoresGames: boolean) => {
      const { lookup, reviewSources } = await loadTurnDatabases(store);
      if (restoresGames && lookup.kind === "unavailable") {
        throw new NotebookCommandError("gameNotRestored");
      }
      return reviewSources;
    },
    [store],
  );
}

/**
 * "Undo all" under an answer (Coach write access, area 1): undoes every change of the answer's
 * turn that can still be undone, says how many could not, and lets the host reload the lists.
 * Shown only while two or more of the answer's changes can be undone. Games are restored one by
 * one before the notebook's own changes (area 2), so a failed undo may have undone some: the
 * host reloads the lists either way.
 */
export function CoachUndoAll({
  turnId,
  changes,
  onUndone,
}: {
  turnId: string;
  changes: readonly CoachChangeRecord[];
  onUndone: () => void;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<UndoAllState>({ status: "idle" });
  const mountedRef = useRef(true);
  const requestTokenRef = useRef(0);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestTokenRef.current += 1;
    };
  }, []);
  useEffect(() => {
    requestTokenRef.current += 1;
    setState({ status: "idle" });
  }, [turnId]);
  const undoable = changes.filter((change) => change.canUndo && !change.undone).length;
  const undoSources = useUndoSources();

  const handleUndoAll = useCallback(async () => {
    const token = ++requestTokenRef.current;
    setState({ status: "running" });
    try {
      const restoresGames = changes.some(
        (change) => isInGameStore(change.entryKind) && change.canUndo && !change.undone,
      );
      const result = await tauri.notebookUndoCoachTurn(turnId, await undoSources(restoresGames));
      // The host's lists follow the undo even when this line is gone or shows another turn by now.
      onUndone();
      if (!mountedRef.current || requestTokenRef.current !== token) return;
      setState({ status: "done", skipped: result.skipped, failed: result.failed });
    } catch (error) {
      onUndone();
      if (!mountedRef.current || requestTokenRef.current !== token) return;
      const code = notebookErrorCode(error);
      setState(code === "cancelled" ? { status: "idle" } : { status: "failed", code });
    }
  }, [changes, onUndone, turnId, undoSources]);

  const skippedNote = state.status === "done" && state.skipped > 0;
  const failedNote = state.status === "done" && state.failed > 0;
  if (undoable < 2 && !skippedNote && !failedNote && state.status !== "failed") return null;
  return (
    <Group gap="xs" align="center" wrap="wrap" data-testid="coach-changes-undo-all">
      {undoable >= 2 && (
        <Button
          size="xs"
          variant="default"
          disabled={state.status === "running"}
          loading={state.status === "running"}
          onClick={() => void handleUndoAll()}
          data-testid="coach-changes-undo-all-button"
        >
          {t("Coach.Notebook.Changes.Action.UndoAll")}
        </Button>
      )}
      {skippedNote && (
        <Text size="xs" c="dimmed" data-testid="coach-changes-undo-all-skipped">
          {t("Coach.Notebook.Changes.UndoAllSkipped", { skipped: state.skipped })}
        </Text>
      )}
      {failedNote && (
        <Text size="xs" c="danger" data-testid="coach-changes-undo-all-games-failed">
          {t("Coach.Notebook.Changes.UndoAllGamesFailed", { failed: state.failed })}
        </Text>
      )}
      {state.status === "failed" && (
        <Text size="xs" c="danger" data-testid="coach-changes-undo-all-failed">
          {formatNotebookErrorMessage(t, state.code)}
        </Text>
      )}
    </Group>
  );
}

export type CoachChangeLineProps = {
  change: CoachChangeRecord;
  /** Formatted timestamp shown beside the line (used by Recent changes). */
  timestamp?: string;
  /** Optional "Open" action handler (wired by the personal Coach panel). */
  onOpen?: (change: CoachChangeRecord) => void;
  /** Called after undo succeeds so the host can reload entries and change lists. */
  onUndone?: (change: CoachChangeRecord) => void;
  /** Called if undo encounters a fatal store error (`unavailable` | `damaged` | `tooNew`). */
  onStoreFatal?: (state: NotebookStoreFatalState) => void;
};

/**
 * Shared single-line view of a Coach notebook change with its undo state machine (C6, C7).
 * Used in Recent changes on the Profile section (with timestamp) and under personal-coach
 * answers (with "Open").
 */
export function CoachChangeLine({
  change,
  timestamp,
  onOpen,
  onUndone,
  onStoreFatal,
}: CoachChangeLineProps) {
  const { t } = useTranslation();
  const profileLabel = useProfileFieldLabel();
  // A profile change names its field (step 18, A); the stored title is the English label.
  const profileField =
    change.entryKind === "profile"
      ? PROFILE_FIELDS.find((field) => field === change.entryId)
      : undefined;
  const [undoState, setUndoState] = useState<UndoState>({ status: "idle" });
  const mountedRef = useRef(true);
  const requestTokenRef = useRef(0);
  const undoSources = useUndoSources();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestTokenRef.current += 1;
    };
  }, []);

  useEffect(() => {
    requestTokenRef.current += 1;
    setUndoState({ status: "idle" });
  }, [change.id]);
  // A record read again may be possible to undo now, for example after a newer change was undone, so
  // an earlier refusal or failure is over. An undo that is still running keeps its answer.
  useEffect(() => {
    setUndoState((current) =>
      current.status === "refused" || current.status === "failed" ? { status: "idle" } : current,
    );
  }, [change]);

  const handleUndo = useCallback(async () => {
    const token = ++requestTokenRef.current;
    setUndoState({ status: "running" });
    try {
      await tauri.notebookUndoCoachChange(
        change.id,
        await undoSources(isInGameStore(change.entryKind)),
      );
      // The host's lists follow the undo even when this line is gone by now.
      onUndone?.(change);
      if (!mountedRef.current || requestTokenRef.current !== token) return;
      setUndoState({ status: "undone" });
    } catch (error) {
      if (!mountedRef.current || requestTokenRef.current !== token) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") {
        setUndoState({ status: "idle" });
        return;
      }
      if (code === "invalidInput") {
        setUndoState({ status: "refused", reason: "changedInMeantime" });
        return;
      }
      if (code === "notFound") {
        setUndoState({ status: "refused", reason: "nothingLeft" });
        return;
      }
      if (isNotebookStoreFatalError(code)) {
        onStoreFatal?.(code);
      }
      setUndoState({ status: "failed", code });
    }
  }, [change, onStoreFatal, onUndone, undoSources]);

  const isUndone = change.undone || undoState.status === "undone";
  const isRunning = undoState.status === "running";
  const showUndoButton = !isUndone && change.canUndo && undoState.status !== "refused";

  const kindLabel = formatChangeKind(t, change.entryKind);
  let statusText: string | null = null;
  let statusColor: "dimmed" | "danger" = "dimmed";
  if (isUndone) {
    statusText = t("Coach.Notebook.Changes.Undone");
  } else if (undoState.status === "refused") {
    statusText =
      undoState.reason === "changedInMeantime"
        ? t("Coach.Notebook.Changes.RefusedChanged")
        : t("Coach.Notebook.Changes.RefusedNotFound");
  } else if (undoState.status === "failed") {
    statusText = formatNotebookErrorMessage(t, undoState.code);
    statusColor = "danger";
  }

  return (
    <div className={classes.coachChangeLine} data-testid={`coach-change-line-${change.id}`}>
      <div className={classes.coachChangeLineMain}>
        <Group gap="xs" align="center" wrap="wrap" className={classes.coachChangeLineSummary}>
          <Badge size="sm" variant="light" color="gray">
            {formatChangeAction(t, change.action)}
          </Badge>
          {kindLabel && (
            <Text size="sm" c="dimmed" data-testid={`coach-change-kind-${change.id}`}>
              {kindLabel}
            </Text>
          )}
          <Text size="sm" fw={500} className={classes.coachChangeLineTitle}>
            {profileField ? profileLabel(profileField) : change.entryTitle}
          </Text>
          {timestamp && (
            <Text size="xs" c="dimmed" className={classes.tabular}>
              {timestamp}
            </Text>
          )}
        </Group>

        <Group gap="xs" align="center" wrap="nowrap" className={classes.coachChangeLineActions}>
          {/* A changed game is opened from the answer's game links. */}
          {onOpen && canOpenChange(change) && (
            <Button
              size="xs"
              variant="subtle"
              onClick={() => onOpen(change)}
              data-testid={`coach-change-open-${change.id}`}
            >
              {t("Coach.Notebook.Changes.Action.Open")}
            </Button>
          )}
          {showUndoButton && (
            <Button
              size="xs"
              variant="default"
              disabled={isRunning}
              loading={isRunning}
              onClick={() => void handleUndo()}
              data-testid={`coach-change-undo-${change.id}`}
            >
              {t("Coach.Notebook.Changes.Action.Undo")}
            </Button>
          )}
        </Group>
      </div>

      {statusText && (
        <Text size="xs" c={statusColor} data-testid={`coach-change-status-${change.id}`}>
          {statusText}
        </Text>
      )}
    </div>
  );
}

/** An answer with more changes than this, such as a sorted collection, starts folded. */
const MAX_UNFOLDED_CHANGES = 8;

/** The changes of one answer; a long list is folded behind their number. */
export function CoachChangeList({
  changes,
  onOpen,
  onUndone,
}: {
  changes: readonly CoachChangeRecord[];
  onOpen: (change: CoachChangeRecord) => void;
  onUndone: () => void;
}) {
  const { t } = useTranslation();
  const [unfolded, setUnfolded] = useState(false);
  const long = changes.length > MAX_UNFOLDED_CHANGES;
  return (
    <>
      {long && (
        <Button
          size="xs"
          variant="subtle"
          aria-expanded={unfolded}
          onClick={() => setUnfolded((shown) => !shown)}
          data-testid="coach-changes-toggle"
        >
          {unfolded
            ? t("PersonalCoach.Changes.Hide")
            : t("PersonalCoach.Changes.Show", { number: changes.length })}
        </Button>
      )}
      {(!long || unfolded) &&
        changes.map((change) => (
          <CoachChangeLine key={change.id} change={change} onOpen={onOpen} onUndone={onUndone} />
        ))}
    </>
  );
}
