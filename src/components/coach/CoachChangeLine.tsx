import { Badge, Button, Group, Text } from "@mantine/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CoachChangeAction, CoachChangeRecord, NotebookError } from "@/bindings";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import classes from "./CoachPage.module.css";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { formatNotebookErrorMessage } from "./NotebookEntryDialog";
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
  }
}

export type CoachChangeLineProps = {
  change: CoachChangeRecord;
  /** Formatted timestamp shown beside the line (used by the Notebook's change list). */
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
 * Used in the Coach's notes on the Profile section (with timestamp) and under personal-coach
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
  }, [change.id, change.canUndo, change.undone]);

  const handleUndo = useCallback(async () => {
    const token = ++requestTokenRef.current;
    setUndoState({ status: "running" });
    try {
      await tauri.notebookUndoCoachChange(change.id);
      if (!mountedRef.current || requestTokenRef.current !== token) return;
      setUndoState({ status: "undone" });
      onUndone?.(change);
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
  }, [change, onStoreFatal, onUndone]);

  const isUndone = change.undone || undoState.status === "undone";
  const isRunning = undoState.status === "running";
  const showUndoButton = !isUndone && change.canUndo && undoState.status !== "refused";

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
          {(change.entryKind === "material" || change.entryKind === "lesson") && (
            <Text size="sm" c="dimmed" data-testid={`coach-change-kind-${change.id}`}>
              {change.entryKind === "material"
                ? t("Coach.Notebook.Changes.Kind.Material")
                : t("Coach.Notebook.Kind.Lesson")}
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
          {onOpen && (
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
