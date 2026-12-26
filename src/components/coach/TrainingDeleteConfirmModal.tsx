import { Button, Group, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppModal } from "@/components/common/AppModal";
import { notebookErrorCode } from "@/platform/coach";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { formatTrainingErrorMessage, type TrainingFullKind } from "./trainingErrors";

/**
 * Shared single-confirmation delete modal for Training views (materials, session notes, reviews,
 * tasks, dates). Owns deleting state, mounted guard, cancellation ignore, store-fatal routing
 * after clearing the target, and error notification formatting. `alternative` adds a second
 * delete button (a task's "this and the following repeats", a weekly date's "only this week");
 * `confirmLabel` then names what the first button deletes.
 */
export function TrainingDeleteConfirmModal<T>({
  target,
  onClearTarget,
  title,
  confirmMessage,
  dialogTestId,
  confirmTestId,
  confirmLabel,
  onDelete,
  onDeleted,
  onStoreFatal,
  alternative,
  fullKind,
}: {
  target: T | null;
  onClearTarget: () => void;
  title: string;
  confirmMessage: string;
  dialogTestId: string;
  confirmTestId: string;
  confirmLabel?: string;
  onDelete: (item: T) => Promise<unknown>;
  onDeleted: () => void;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
  alternative?: {
    label: string;
    testId: string;
    onDelete: (item: T) => Promise<unknown>;
  } | null;
  fullKind?: TrainingFullKind;
}) {
  const { t } = useTranslation();
  const [deleting, setDeleting] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const handleConfirm = async (remove: (item: T) => Promise<unknown>) => {
    if (target === null) return;
    setDeleting(true);
    try {
      await remove(target);
      if (!mountedRef.current) return;
      onClearTarget();
      onDeleted();
    } catch (error) {
      if (!mountedRef.current) return;
      const code = notebookErrorCode(error);
      if (code === "cancelled") return;
      if (isNotebookStoreFatalError(code)) {
        onClearTarget();
        onStoreFatal(code);
        return;
      }
      const message = formatTrainingErrorMessage(t, code, fullKind);
      notifications.show({
        color: "danger",
        message,
      });
    } finally {
      if (mountedRef.current) {
        setDeleting(false);
      }
    }
  };

  return (
    <AppModal
      opened={target !== null}
      onClose={onClearTarget}
      pending={deleting}
      title={title}
      size={alternative ? "md" : "sm"}
      centered
    >
      <Stack gap="md" data-testid={dialogTestId}>
        <Text size="sm">{confirmMessage}</Text>
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClearTarget} disabled={deleting}>
            {t("Common.Cancel")}
          </Button>
          {alternative && (
            <Button
              color="danger"
              variant="light"
              disabled={deleting}
              onClick={() => void handleConfirm(alternative.onDelete)}
              data-testid={alternative.testId}
            >
              {alternative.label}
            </Button>
          )}
          <Button
            color="danger"
            loading={deleting}
            onClick={() => void handleConfirm(onDelete)}
            data-testid={confirmTestId}
          >
            {confirmLabel ?? t("Common.Delete")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
