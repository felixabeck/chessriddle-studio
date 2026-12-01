import AppModal from "@/components/common/AppModal";
import ConfirmModal, { confirmationErrorMessage } from "@/components/common/ConfirmModal";
import { databaseCopyDestination } from "@/components/databases/databaseVersionHistory";
import { wrappingButton } from "@/components/common/wrappingButton";
import { libraryButtonProps, libraryDangerButtonProps } from "@/components/library/presentation";
import { formatVersionTime, versionNameStamp } from "@/components/library/versionTime";
import { tauri } from "@/platform/tauri";
import { ensureFileWorkspace } from "@/utils/files";
import { formatBytes, formatNumber } from "@/utils/format";
import { Button, Group, Stack, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
  CopyDestination,
  FileVersion,
  RemovedFileVersions,
  VersionHistoryOverview,
} from "@/bindings";

function stripExtension(name: string, extension: string): string {
  return name.toLowerCase().endsWith(extension) ? name.slice(0, -extension.length) : name;
}

/** Settings → Folders: space used by versions, "Delete all versions", and the versions of files
 * that no longer exist (restore as copy into the current Library or Databases folder, or delete). */
export function VersionHistorySetting() {
  const { t, i18n } = useTranslation();
  const [overview, setOverview] = useState<VersionHistoryOverview | null>(null);
  const [error, setError] = useState("");
  const [removedOpen, setRemovedOpen] = useState(false);
  const [deleteAllOpen, setDeleteAllOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<RemovedFileVersions | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      setOverview(await tauri.versionHistoryOverview());
    } catch (cause) {
      setError(confirmationErrorMessage(cause, t));
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  async function copyDestination(
    entry: RemovedFileVersions,
    version: FileVersion,
  ): Promise<CopyDestination | null> {
    const date = versionNameStamp(version.createdAt);
    if (entry.kind === "pgn") {
      const workspace = await ensureFileWorkspace();
      if (!workspace) return null;
      return {
        kind: "file",
        workspace,
        parent: workspace,
        name: t("VersionHistory.CopyName", {
          defaultValue: "{{name}} (version {{date}})",
          name: stripExtension(entry.displayName, ".pgn"),
          date,
        }),
        metadata: { type: "game", tags: [] },
      };
    }
    const root = (await tauri.getDatabaseWorkspace()).root;
    return databaseCopyDestination(
      root,
      { parent: null },
      stripExtension(entry.displayName, ".db3"),
      version,
      t,
    );
  }

  async function restoreCopy(entry: RemovedFileVersions, version: FileVersion) {
    if (busy) return;
    setBusy(true);
    try {
      const destination = await copyDestination(entry, version);
      if (!destination) {
        notifications.show({
          color: "danger",
          title: t("VersionHistory.CopyFailed", { defaultValue: "The copy could not be created" }),
          message: t("VersionHistory.NoLibraryFolder", {
            defaultValue: "Choose a Library folder first. The copy is created there.",
          }),
        });
        return;
      }
      await tauri.restoreVersionAsCopy(
        { kind: "removed", bucket: entry.bucket },
        version.id,
        destination,
      );
      notifications.show({
        color: "success",
        title: t("VersionHistory.Copied.Title", { defaultValue: "Copy created" }),
        message: t("VersionHistory.Copied.Message", {
          defaultValue: "The version from {{date}} is now a separate file in the Library.",
          date: formatVersionTime(version.createdAt, i18n.language),
        }),
      });
    } catch (cause) {
      notifications.show({
        color: "danger",
        title: t("VersionHistory.CopyFailed", { defaultValue: "The copy could not be created" }),
        message: confirmationErrorMessage(cause, t),
      });
    } finally {
      setBusy(false);
    }
  }

  const removed = overview?.removed ?? [];

  return (
    <Stack gap="xs" align="flex-end">
      {error ? (
        <Text c="danger" size="sm">
          {error}
        </Text>
      ) : (
        <Text size="sm" c="dimmed" ta="right">
          {overview
            ? t("VersionHistory.Usage", {
                defaultValue: "Files: {{files}} · Databases: {{databases}}",
                files: formatBytes(overview.pgnBytes),
                databases: formatBytes(overview.databaseBytes),
              })
            : "…"}
        </Text>
      )}
      {/* Full width so the buttons wrap inside the row instead of overflowing it at 320px. */}
      <Group gap="xs" justify="flex-end" w="100%">
        <Button
          size="xs"
          variant="default"
          styles={wrappingButton}
          disabled={removed.length === 0}
          onClick={() => setRemovedOpen(true)}
        >
          {t("VersionHistory.RemovedFiles", {
            defaultValue: "Versions of removed files ({{number}})",
            number: formatNumber(removed.length),
          })}
        </Button>
        <Button
          size="xs"
          {...libraryDangerButtonProps}
          disabled={!overview || overview.pgnBytes + overview.databaseBytes === 0}
          onClick={() => setDeleteAllOpen(true)}
        >
          {t("VersionHistory.DeleteAll", { defaultValue: "Delete all versions" })}
        </Button>
      </Group>

      <AppModal
        opened={removedOpen}
        onClose={() => setRemovedOpen(false)}
        pending={busy}
        size="lg"
        title={t("VersionHistory.RemovedFiles.Title", {
          defaultValue: "Versions of removed files",
        })}
      >
        <Stack gap="md">
          {removed.length === 0 && (
            <Text c="dimmed">
              {t("VersionHistory.RemovedFiles.Empty", {
                defaultValue: "No versions of removed files are left.",
              })}
            </Text>
          )}
          {removed.map((entry) => (
            <Stack key={entry.bucket} gap={4}>
              <Group justify="space-between" wrap="wrap">
                <Text fw={600} className="wrap-anywhere">
                  {entry.displayName}
                </Text>
                <Button
                  size="xs"
                  {...libraryDangerButtonProps}
                  disabled={busy}
                  onClick={() => setDeleteTarget(entry)}
                >
                  {t("Common.Delete")}
                </Button>
              </Group>
              {entry.versions.map((version) => (
                <Group key={version.id} justify="space-between" wrap="wrap" gap="xs">
                  <Text size="sm">
                    {formatVersionTime(version.createdAt, i18n.language)} ·{" "}
                    {t("VersionHistory.Details", {
                      defaultValue: "Games: {{games}} · {{size}}",
                      games: formatNumber(version.gameCount),
                      size: formatBytes(version.size),
                    })}
                  </Text>
                  <Button
                    size="xs"
                    {...libraryButtonProps}
                    disabled={busy}
                    onClick={() => void restoreCopy(entry, version)}
                  >
                    {t("VersionHistory.RestoreAsCopy", { defaultValue: "Restore as copy" })}
                  </Button>
                </Group>
              ))}
            </Stack>
          ))}
        </Stack>
      </AppModal>

      <ConfirmModal
        opened={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title={t("VersionHistory.DeleteRemoved.Title", { defaultValue: "Delete these versions?" })}
        description={t("VersionHistory.DeleteRemoved.Desc", {
          defaultValue: "All versions of {{name}} are deleted. This cannot be undone.",
          name: deleteTarget?.displayName ?? "",
        })}
        confirmLabel={t("Common.Delete")}
        onConfirm={async () => {
          if (!deleteTarget) return;
          await tauri.deleteRemovedVersions(deleteTarget.bucket);
          setDeleteTarget(null);
          await load();
        }}
      />
      <ConfirmModal
        opened={deleteAllOpen}
        onClose={() => setDeleteAllOpen(false)}
        title={t("VersionHistory.DeleteAll.Title", { defaultValue: "Delete all versions?" })}
        description={t("VersionHistory.DeleteAll.Desc", {
          defaultValue:
            "Studio deletes every saved version of your files and databases. The files themselves stay. This cannot be undone.",
        })}
        confirmLabel={t("VersionHistory.DeleteAll", { defaultValue: "Delete all versions" })}
        onConfirm={async () => {
          await tauri.deleteAllVersions();
          setDeleteAllOpen(false);
          await load();
        }}
      />
    </Stack>
  );
}

export default VersionHistorySetting;
