import { Button, Group, Progress, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useStore } from "jotai";
import { useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import type { FolderStatus, FolderSwitchGrant, FolderSwitchMode } from "@/bindings";
import { useProgress } from "@/hooks/useProgress";
import { normalizeError } from "@/platform/errors";
import { failureSentence } from "@/components/files/notifyError";
import { tauri } from "@/platform/tauri";
import { fileWorkspaceAtom } from "@/state/atoms";
import AppModal from "../common/AppModal";
import {
  folderSwitchFailureMessage,
  getPendingFolderSwitch,
  setPendingFolderSwitch,
  subscribePendingFolderSwitch,
} from "./folderSwitch";

/** At this progress native code commits the move: from then on it cannot be stopped. */
const COMMIT_PROGRESS = 100;

function FolderSwitchModal({
  opened,
  grant,
  displayName,
  itemCount,
  onDone,
}: {
  opened: boolean;
  grant: FolderSwitchGrant | null;
  displayName: string;
  itemCount: number;
  onDone: (status: FolderStatus | null) => void;
}) {
  const { t } = useTranslation();
  const store = useStore();
  const [pendingMode, setPendingMode] = useState<FolderSwitchMode | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [stopping, setStopping] = useState(false);

  const pending = pendingMode !== null;
  const { progress, isActive: moving } = useProgress(pendingMode === "move" ? grant?.id.id : null);
  const stoppable = moving && progress < COMMIT_PROGRESS;
  const movingText =
    progress < COMMIT_PROGRESS
      ? t("Settings.Directories.SwitchDialog.Moving", { percent: Math.floor(progress) })
      : t("Settings.Directories.SwitchDialog.Finishing");

  async function handleCancel() {
    if (pending) return;
    const currentGrant = grant;
    setErrorMessage(null);
    onDone(null);
    if (currentGrant) {
      try {
        await tauri.cancelFolderSwitch(currentGrant);
      } catch {
        // Best-effort grant cleanup on cancel.
      }
    }
  }

  // The dialog stays until `applyFolderSwitch` answers: native code first removes the copies.
  async function handleStop() {
    if (!stoppable || stopping || !grant) return;
    setStopping(true);
    try {
      await tauri.cancelFolderSwitch(grant);
    } catch (error) {
      setStopping(false);
      setErrorMessage(failureSentence(error, t) ?? null);
    }
  }

  async function handleApply(mode: FolderSwitchMode) {
    if (pending || !grant) return;
    setPendingMode(mode);
    setErrorMessage(null);
    try {
      const status = await tauri.applyFolderSwitch(grant, mode, store.get(fileWorkspaceAtom));
      if (mode === "move") {
        if (status.rootFailure === "interrupted-move") {
          notifications.show({
            color: "danger",
            title: t("Common.Error"),
            message: folderSwitchFailureMessage({ reason: "interrupted-move" }, t),
          });
        } else {
          notifications.show({
            color: "success",
            title: t("Settings.Directories.MoveSuccessTitle"),
            message: t("Settings.Directories.MoveSuccessMessage", {
              folder: status.displayName,
            }),
          });
        }
      }
      onDone(status);
    } catch (error) {
      const normalized = normalizeError(error);
      if (normalized.category === "cancelled") {
        notifications.show({
          title: t("Settings.Directories.MoveStoppedTitle"),
          message: t("Settings.Directories.MoveStoppedMessage"),
        });
        onDone(null);
        // The move is over. This only drops its grant, as closing the dialog does.
        void tauri.cancelFolderSwitch(grant).catch(() => undefined);
        return;
      }
      setErrorMessage(failureSentence(normalized, t) ?? null);
    } finally {
      setPendingMode(null);
      setStopping(false);
    }
  }

  return (
    <AppModal
      withCloseButton={false}
      opened={opened}
      onClose={() => void handleCancel()}
      pending={pending}
      title={t("Settings.Directories.SwitchDialog.Title")}
    >
      <Stack>
        <Text>
          {t("Settings.Directories.SwitchDialog.Body", {
            count: itemCount,
            folder: displayName,
          })}
        </Text>
        {moving && (
          <div>
            <Text role="status" size="sm">
              {movingText}
            </Text>
            <Progress
              value={progress}
              animated={!stoppable}
              size="sm"
              mt="xs"
              aria-label={movingText}
            />
          </div>
        )}
        {errorMessage && (
          <Text c="danger" role="alert">
            {errorMessage}
          </Text>
        )}
        <Group justify="right">
          <Button
            variant="default"
            onClick={() => void (pending ? handleStop() : handleCancel())}
            loading={stopping && stoppable}
            disabled={pending && !stoppable}
          >
            {t("Common.Cancel")}
          </Button>
          <Button
            variant="default"
            onClick={() => void handleApply("useOnly")}
            loading={pendingMode === "useOnly"}
            disabled={pending && pendingMode !== "useOnly"}
          >
            {t("Settings.Directories.SwitchDialog.UseOnly")}
          </Button>
          <Button
            onClick={() => void handleApply("move")}
            loading={pendingMode === "move"}
            disabled={pending && pendingMode !== "move"}
          >
            {t("Settings.Directories.SwitchDialog.Move")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}

export function FolderSwitchDialogHost() {
  const pending = useSyncExternalStore(
    subscribePendingFolderSwitch,
    getPendingFolderSwitch,
    getPendingFolderSwitch,
  );

  return (
    <FolderSwitchModal
      opened={pending !== null}
      grant={pending?.grant ?? null}
      displayName={pending?.displayName ?? ""}
      itemCount={pending?.itemCount ?? 0}
      onDone={(status) => {
        const resolve = pending?.resolve;
        setPendingFolderSwitch(null);
        resolve?.(status);
      }}
    />
  );
}
