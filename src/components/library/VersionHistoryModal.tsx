import AppModal from "@/components/common/AppModal";
import { confirmationErrorMessage } from "@/components/common/ConfirmModal";
import { refreshReplacedDatabases } from "@/components/databases/databaseTabGames";
import { libraryButtonProps } from "@/components/library/presentation";
import { normalizeError } from "@/platform/errors";
import { recordFileWrite } from "@/platform/fileWrites";
import { tauri } from "@/platform/tauri";
import { formatBytes, formatNumber } from "@/utils/format";
import { Badge, Button, Group, Loader, Stack, Switch, Text } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatVersionTime } from "./versionTime";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import type { CopyDestination, FileVersion, VersionList, VersionSource } from "@/bindings";

type PendingAction =
  | { kind: "restore"; version: FileVersion }
  | { kind: "restoreAnyway"; version: FileVersion }
  | null;

export function VersionHistoryModal({
  opened,
  onClose,
  source,
  name,
  repertoire = false,
  copyDestination,
  onChanged,
}: {
  opened: boolean;
  onClose: () => void;
  /** A live PGN file or database; removed files use the Settings section instead. */
  source: Extract<VersionSource, { kind: "file" } | { kind: "database" }>;
  /** The file's display name. */
  name: string;
  /** A repertoire's games are called chapters. */
  repertoire?: boolean;
  /** Where "Restore as copy" puts the copy of `version`. */
  copyDestination: (version: FileVersion) => CopyDestination;
  /** Runs after a restore or copy changed the Library. */
  onChanged: () => void | Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const { cache, mutate } = useSWRConfig();
  const isDatabase = source.kind === "database";
  const [list, setList] = useState<VersionList | null>(null);
  const [loadError, setLoadError] = useState("");
  const [pending, setPending] = useState<PendingAction>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const generation = useRef(0);
  // Callers build `source` inline; the list reloads only when it names another file.
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const sourceKey = JSON.stringify(source);

  const load = useCallback(async () => {
    const current = ++generation.current;
    setLoadError("");
    try {
      const next = await tauri.listVersions(sourceRef.current);
      if (generation.current === current) setList(next);
    } catch (error) {
      if (generation.current === current) setLoadError(confirmationErrorMessage(error, t));
    }
  }, [t]);

  useEffect(() => {
    if (!opened) return;
    setList(null);
    setPending(null);
    setActionError("");
    void load();
    return () => {
      generation.current += 1;
    };
  }, [opened, load, sourceKey]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setActionError("");
    try {
      await action();
    } catch (error) {
      setActionError(confirmationErrorMessage(error, t));
    } finally {
      setBusy(false);
    }
  }

  // The listing first: the restored file can hold fewer games than its views still count.
  const refreshRestored = async () => {
    try {
      if (source.kind === "database") {
        await refreshReplacedDatabases({
          databases: [source.file],
          refresh: async () => onChanged(),
          cache,
          mutate,
        });
      } else await onChanged();
    } finally {
      if (source.kind === "file") recordFileWrite(source.file);
    }
  };

  const restore = (version: FileVersion, skipSafetyVersion: boolean) =>
    run(async () => {
      try {
        if (source.kind === "file") {
          await tauri.restoreFileVersion(source.file, version.id);
        } else {
          const outcome = await tauri.restoreDatabaseVersion(
            source.file,
            version.id,
            skipSafetyVersion,
          );
          if (outcome === "safetyVersionFailed") {
            setPending({ kind: "restoreAnyway", version });
            return;
          }
        }
      } catch (error) {
        // The restore went through but was not confirmed on disk: show the restored state and
        // the warning instead of offering the same restore again.
        if (normalizeError(error).category === "applied-despite-error") {
          setPending(null);
          try {
            await refreshRestored();
          } catch {
            // A refresh failure must not replace the restore's outcome.
          }
          await load();
        }
        throw error;
      }
      setPending(null);
      notifications.show({
        color: "success",
        title: t("VersionHistory.Restored.Title", { defaultValue: "Version restored" }),
        message: t("VersionHistory.Restored.Message", {
          defaultValue: "{{name}} is back to its state from {{date}}.",
          name,
          date: formatVersionTime(version.createdAt, i18n.language),
        }),
      });
      await refreshRestored();
      await load();
    });

  const copy = (version: FileVersion) =>
    run(async () => {
      await tauri.restoreVersionAsCopy(source, version.id, copyDestination(version));
      notifications.show({
        color: "success",
        title: t("VersionHistory.Copied.Title", { defaultValue: "Copy created" }),
        message: t("VersionHistory.Copied.Message", {
          defaultValue: "The version from {{date}} is now a separate file in the Library.",
          date: formatVersionTime(version.createdAt, i18n.language),
        }),
      });
      await onChanged();
    });

  const setEnabled = (enabled: boolean) =>
    run(async () => {
      if (source.kind !== "database") return;
      await tauri.setDatabaseVersionHistory(source.file, enabled);
      await load();
    });

  const confirming = pending !== null;

  return (
    <AppModal
      opened={opened}
      onClose={() => (confirming ? setPending(null) : onClose())}
      pending={busy}
      size="lg"
      title={t("VersionHistory.Title", { defaultValue: "Version history" })}
    >
      <Stack gap="sm">
        <Text fw={600} className="wrap-anywhere">
          {name}
        </Text>
        {isDatabase ? (
          <Switch
            checked={list?.enabled ?? false}
            disabled={list === null || busy}
            onChange={(event) => void setEnabled(event.currentTarget.checked)}
            label={t("VersionHistory.DatabaseSwitch", { defaultValue: "Keep version history" })}
            description={t("VersionHistory.DatabaseSwitch.Desc", {
              defaultValue:
                "Studio saves a version before the first change in each hour and keeps the newest 5. On a large database, that change waits until the copy is made.",
            })}
          />
        ) : (
          <Text size="sm" c="dimmed">
            {t("VersionHistory.FileDesc", {
              defaultValue:
                "Studio saves a version before the first change in each hour and keeps the newest 30.",
            })}
          </Text>
        )}

        {pending ? (
          <Stack gap="sm">
            <Text>
              {pending.kind === "restore"
                ? t("VersionHistory.ConfirmRestore", {
                    defaultValue:
                      "Restore the version from {{date}}? Studio first saves the current state as a version, so you can undo this.",
                    date: formatVersionTime(pending.version.createdAt, i18n.language),
                  })
                : t("VersionHistory.ConfirmRestoreAnyway", {
                    defaultValue:
                      "Studio could not save the current state as a version. The database may be damaged. Restore the version from {{date}} anyway? The current state is then lost.",
                    date: formatVersionTime(pending.version.createdAt, i18n.language),
                  })}
            </Text>
            {pending.kind === "restore" && pending.version.hasPractice && (
              <Text size="sm" c="dimmed">
                {t("VersionHistory.ConfirmRestore.Practice", {
                  defaultValue: "Practice progress goes back to that state too.",
                })}
              </Text>
            )}
            <Group justify="flex-end">
              <Button variant="default" disabled={busy} onClick={() => setPending(null)}>
                {t("Common.Cancel")}
              </Button>
              <Button
                {...libraryButtonProps}
                loading={busy}
                onClick={() => void restore(pending.version, pending.kind === "restoreAnyway")}
              >
                {pending.kind === "restore"
                  ? t("VersionHistory.Restore", { defaultValue: "Restore" })
                  : t("VersionHistory.RestoreAnyway", { defaultValue: "Restore anyway" })}
              </Button>
            </Group>
          </Stack>
        ) : loadError ? (
          <Group justify="space-between">
            <Text c="danger">{loadError}</Text>
            <Button variant="default" onClick={() => void load()}>
              {t("Common.Retry", { defaultValue: "Retry" })}
            </Button>
          </Group>
        ) : list === null ? (
          <Group justify="center" p="md">
            <Loader size="sm" />
          </Group>
        ) : list.versions.length === 0 ? (
          <Text c="dimmed">
            {isDatabase && !list.enabled
              ? t("VersionHistory.EmptyOff", {
                  defaultValue: "Version history is off for this database.",
                })
              : t("VersionHistory.Empty", {
                  defaultValue:
                    "No versions yet. Studio saves the first one the next time this file changes.",
                })}
          </Text>
        ) : (
          <Stack gap="xs" role="list">
            {list.versions.map((version) => (
              <Group
                key={version.id}
                role="listitem"
                justify="space-between"
                wrap="wrap"
                gap="xs"
                py={4}
                style={{ borderBottom: "1px solid var(--cf-border)" }}
              >
                <Stack gap={2} miw={0}>
                  <Group gap="xs" wrap="wrap">
                    <Text fw={600}>{formatVersionTime(version.createdAt, i18n.language)}</Text>
                    {version.reason === "beforeRestore" && (
                      <Badge variant="light" color="gray">
                        {t("VersionHistory.BeforeRestore", { defaultValue: "Before a restore" })}
                      </Badge>
                    )}
                  </Group>
                  <Text size="sm" c="dimmed">
                    {t("VersionHistory.Details", {
                      defaultValue: "Games: {{games}} · {{size}}",
                      games: formatNumber(version.gameCount),
                      size: formatBytes(version.size),
                      context: repertoire ? "chapter" : undefined,
                    })}
                    {version.hasPractice
                      ? ` · ${t("VersionHistory.WithPractice", { defaultValue: "with practice progress" })}`
                      : ""}
                  </Text>
                </Stack>
                <Group gap="xs">
                  <Button
                    size="xs"
                    {...libraryButtonProps}
                    disabled={busy}
                    onClick={() => setPending({ kind: "restore", version })}
                  >
                    {t("VersionHistory.Restore", { defaultValue: "Restore" })}
                  </Button>
                  <Button
                    size="xs"
                    variant="default"
                    disabled={busy}
                    onClick={() => void copy(version)}
                  >
                    {t("VersionHistory.RestoreAsCopy", { defaultValue: "Restore as copy" })}
                  </Button>
                </Group>
              </Group>
            ))}
          </Stack>
        )}
        {actionError && <Text c="danger">{actionError}</Text>}
      </Stack>
    </AppModal>
  );
}

export default VersionHistoryModal;
