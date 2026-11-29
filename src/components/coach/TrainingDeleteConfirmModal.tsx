import { Button, Group, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AppModal } from "@/components/common/AppModal";
import { notebookErrorCode } from "@/platform/coach";
import { isNotebookStoreFatalError, type NotebookStoreFatalState } from "./coachPageState";
import { formatTrainingErrorMessage, type TrainingFullKind } from "./trainingErrors";

/**
 * Shared single-confirmation delete modal for Training views (materials, session notes).
 * Owns deleting state, mounted guard, cancellation ignore, store-fatal routing after
 * clearing the target, and error notification formatting.
 */
export function TrainingDeleteConfirmModal<T>({
  target,
  onClearTarget,
  title,
  confirmMessage,
  fullKind,
  dialogTestId,
  confirmTestId,
  onDelete,
  onDeleted,
  onStoreFatal,
}: {
  target: T | null;
  onClearTarget: () => void;
  title: string;
  confirmMessage: string;
  fullKind: TrainingFullKind;
  dialogTestId: string;
  confirmTestId: string;
  onDelete: (item: T) => Promise<unknown>;
  onDeleted: () => void;
  onStoreFatal: (fatal: NotebookStoreFatalState) => void;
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

  const handleConfirm = async () => {
    if (target === null) return;
    setDeleting(true);
    try {
      await onDelete(target);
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
      size="sm"
      centered
    >
      <Stack gap="md" data-testid={dialogTestId}>
        <Text size="sm">{confirmMessage}</Text>
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClearTarget} disabled={deleting}>
            {t("Common.Cancel")}
          </Button>
          <Button
            color="danger"
            loading={deleting}
            onClick={() => void handleConfirm()}
            data-testid={confirmTestId}
          >
            {t("Common.Delete")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
