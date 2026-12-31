import { Button, Card, Group, Stack, Text, Title } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useStore } from "jotai";
import { AlertCircle } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { notebookErrorCode } from "@/platform/coach";
import { tauri } from "@/platform/tauri";
import { coachJobUndoAtom, refreshCoachJob } from "@/state/coachJobs";
import classes from "./CoachPage.module.css";
import { formatCalendarDate, type NotebookStoreFatalState } from "./coachPageState";

export function NotebookStoreFatalCard({
  storeFatal,
  onStoreFatalChange,
  onRecovered,
}: {
  storeFatal: NotebookStoreFatalState;
  onStoreFatalChange: (next: NotebookStoreFatalState) => void;
  onRecovered: () => void;
}) {
  const { t, i18n } = useTranslation();
  const atoms = useStore();
  const [restorableBackupDate, setRestorableBackupDate] = useState<string | null>(null);
  const [backupCheckFailed, setBackupCheckFailed] = useState(false);
  const [recoveringAction, setRecoveringAction] = useState<"restore" | "empty" | null>(null);

  const damagedStatusTokenRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      damagedStatusTokenRef.current += 1;
    };
  }, []);

  const refreshDamagedStatus = useCallback(() => {
    const token = ++damagedStatusTokenRef.current;
    void tauri
      .notebookDamagedStatus()
      .then((status) => {
        if (!mountedRef.current || damagedStatusTokenRef.current !== token) return;
        setRestorableBackupDate(status.restorableBackupDate ?? null);
        setBackupCheckFailed(false);
      })
      .catch((error) => {
        if (!mountedRef.current || damagedStatusTokenRef.current !== token) return;
        const code = notebookErrorCode(error);
        if (code === "cancelled") return;
        if (code === "unavailable" || code === "tooNew") {
          onStoreFatalChange(code);
          setRestorableBackupDate(null);
          setBackupCheckFailed(false);
          return;
        }
        setRestorableBackupDate(null);
        setBackupCheckFailed(true);
      });
  }, [onStoreFatalChange]);

  useEffect(() => {
    if (storeFatal !== "damaged") {
      damagedStatusTokenRef.current += 1;
      setRestorableBackupDate(null);
      setBackupCheckFailed(false);
      return;
    }
    refreshDamagedStatus();
    return () => {
      damagedStatusTokenRef.current += 1;
    };
  }, [refreshDamagedStatus, storeFatal]);

  const handleRecover = useCallback(
    async (action: "restore" | "empty") => {
      setRecoveringAction(action);
      try {
        if (action === "restore") {
          await tauri.notebookRestoreBackup();
        } else {
          await tauri.notebookStartEmpty();
        }
        // The notebook holds the Coach's job too: the restored one is paused, an empty one has none.
        atoms.set(coachJobUndoAtom, null);
        void refreshCoachJob(atoms);
        if (!mountedRef.current) return;
        setRestorableBackupDate(null);
        setBackupCheckFailed(false);
        onRecovered();
      } catch (error) {
        if (!mountedRef.current) return;
        const code = notebookErrorCode(error);
        if (code === "cancelled") return;
        if (code === "unavailable" || code === "tooNew") {
          onStoreFatalChange(code);
          setRestorableBackupDate(null);
          setBackupCheckFailed(false);
          return;
        }
        if (action === "restore" && code === "notFound") {
          refreshDamagedStatus();
          notifications.show({
            color: "danger",
            message: t("Coach.Notebook.Recovery.NoUsableBackup"),
          });
          return;
        }
        notifications.show({
          color: "danger",
          message: t("Coach.Notebook.Recovery.Failed"),
        });
      } finally {
        if (mountedRef.current) {
          setRecoveringAction(null);
        }
      }
    },
    [atoms, onRecovered, onStoreFatalChange, refreshDamagedStatus, t],
  );

  const titleKey =
    storeFatal === "damaged"
      ? "Coach.Notebook.StoreState.DamagedTitle"
      : storeFatal === "tooNew"
        ? "Coach.Notebook.StoreState.TooNewTitle"
        : "Coach.Notebook.StoreState.UnavailableTitle";
  const bodyKey =
    storeFatal === "damaged"
      ? "Coach.Notebook.StoreState.DamagedBody"
      : storeFatal === "tooNew"
        ? "Coach.Notebook.StoreState.TooNewBody"
        : "Coach.Notebook.StoreState.UnavailableBody";
  const testId =
    storeFatal === "damaged"
      ? "notebook-store-damaged"
      : storeFatal === "tooNew"
        ? "notebook-store-too-new"
        : "notebook-store-unavailable";

  return (
    <Card
      withBorder
      radius="lg"
      padding="lg"
      className={classes.card}
      role="alert"
      data-testid={testId}
    >
      <Stack gap="sm">
        <Group gap="xs" wrap="nowrap">
          <AlertCircle
            size="1.125rem"
            strokeWidth={2}
            color={
              storeFatal === "unavailable"
                ? "var(--mantine-color-warning-6)"
                : "var(--mantine-color-danger-6)"
            }
            aria-hidden
          />
          <Title order={2} size="h4">
            {t(titleKey)}
          </Title>
        </Group>
        <Text size="sm">{t(bodyKey)}</Text>
        {storeFatal === "damaged" && (
          <>
            <Text size="xs" c="dimmed">
              {t("Coach.Notebook.Recovery.KeptCopyHint")}
            </Text>
            {backupCheckFailed && (
              <Text size="xs" c="dimmed" data-testid="notebook-backup-check-failed">
                {t("Coach.Notebook.Recovery.BackupCheckFailed")}
              </Text>
            )}
            <Group gap="sm" wrap="wrap">
              {restorableBackupDate && (
                <Button
                  size="sm"
                  variant="filled"
                  loading={recoveringAction === "restore"}
                  disabled={recoveringAction !== null}
                  onClick={() => void handleRecover("restore")}
                  data-testid="notebook-recover-restore"
                >
                  {t("Coach.Notebook.Recovery.RestoreBackup", {
                    date: formatCalendarDate(restorableBackupDate, i18n?.language),
                  })}
                </Button>
              )}
              <Button
                size="sm"
                variant={restorableBackupDate ? "default" : "filled"}
                loading={recoveringAction === "empty"}
                disabled={recoveringAction !== null}
                onClick={() => void handleRecover("empty")}
                data-testid="notebook-recover-empty"
              >
                {t("Coach.Notebook.Recovery.StartEmpty")}
              </Button>
            </Group>
          </>
        )}
      </Stack>
    </Card>
  );
}
