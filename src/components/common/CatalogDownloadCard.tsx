import { tauri } from "@/platform/tauri";
import { Box, Button, Divider, Group, Paper, Stack, Text } from "@mantine/core";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PathRef } from "@/bindings";
import { runUnlessCancelled } from "@/components/files/notifyError";
import type { RootFailureDomain } from "@/components/files/listingFailure";
import {
  cancelDownloadJob,
  runDownloadJob,
  runLocalJob,
  useDownloadJob,
} from "@/hooks/downloadJobs";
import ConfirmModal from "./ConfirmModal";
import ProgressButton from "./ProgressButton";

export interface CatalogDownloadItem {
  title: string;
  description: string;
  downloadLink: string;
  sha256: string;
  signature: string;
}

/** An installed copy of an older release that the card may replace with the current one. */
export interface CatalogUpdate {
  /** Shown under the Installed button, e.g. "An older release is installed." */
  note: string;
  confirmTitle: string;
  confirmMessage: string;
  /** Removes the installed copy; the download starts only after it resolved. */
  removeInstalled: () => Promise<void>;
}

/**
 * An install the card runs instead of a download (a catalog database built
 * from other entries): `prepare` checks and describes it for a confirmation,
 * or throws to stop it; `run` performs it.
 */
export interface CatalogInstall {
  prepare: () => Promise<{ title: string; message: string }>;
  run: () => Promise<void>;
  /** Shown under Installed when the installed copy differs; its Update reruns the install. */
  updateNote?: string;
  inProgressLabel: string;
}

/**
 * Maximum height of a catalog dialog's card list: the window height minus the
 * dialog's margins, title and tab row, so every card stays reachable by scrolling
 * the list and the dialog itself never scrolls.
 */
export const CATALOG_LIST_MAX_HEIGHT = "calc(90dvh - 10rem)";

/**
 * Downloads one catalog item to `leaf` in the destination under the item's own
 * job, verifying the catalog digest, and runs `onInstalled` before the job
 * settles. A card for the same `progressId` shows its progress.
 */
export function downloadCatalogItem(
  progressId: string,
  item: CatalogDownloadItem,
  leaf: string,
  resolveDestination: () => Promise<PathRef>,
  onInstalled: () => Promise<unknown>,
): Promise<void> {
  return runDownloadJob(progressId, async (ticket) => {
    const destination = await resolveDestination();
    await tauri.downloadFile(progressId, item.downloadLink, destination, leaf, null, ticket, {
      sha256: item.sha256,
      signature: item.signature,
    });
    await onInstalled();
  });
}

type CardProps = {
  kindLabel: string;
  stats: readonly { label: string; value: string }[];
  /** Attribution the source's licence requires, shown under the description. */
  credit?: ReactNode;
  /** Controls shown under the stats, above the install button. */
  extra?: ReactNode;
  progressId: string;
  initInstalled: boolean;
  errorDomain: RootFailureDomain;
};

type DownloadProps = {
  item: CatalogDownloadItem;
  update?: CatalogUpdate;
  resolveDestination: () => Promise<PathRef>;
  leaf: string;
  onInstalled: () => Promise<unknown>;
  install?: never;
  archive?: never;
};

type InstallProps = {
  item: Pick<CatalogDownloadItem, "title" | "description">;
  install: CatalogInstall;
  update?: never;
  resolveDestination?: never;
  leaf?: never;
  onInstalled?: never;
  archive?: never;
};

/**
 * A signed archive the native side downloads, checks and unpacks into an app-owned directory
 * (the Coach voice's downloads): `run` starts it as the download job of `progressId`, so the card
 * shows its progress and can cancel it.
 */
type ArchiveProps = {
  item: Pick<CatalogDownloadItem, "title" | "description">;
  archive: { run: () => Promise<void> };
  update?: never;
  resolveDestination?: never;
  leaf?: never;
  onInstalled?: never;
  install?: never;
};

/**
 * One signed-catalog entry with its install button. The card owns the download
 * job: it resolves the destination inside the job, downloads `leaf` there with
 * the catalog digest, and runs `onInstalled` before the job settles. With
 * `update`, an installed older release can be replaced after a confirmation:
 * the copy is removed first, then the normal download runs. With `install`, the
 * button confirms and runs that install instead of a download.
 */
export default function CatalogDownloadCard(
  props: CardProps & (DownloadProps | InstallProps | ArchiveProps),
) {
  const { item, kindLabel, stats, credit, extra, update, progressId, initInstalled, errorDomain } =
    props;
  const install = props.install;
  const { t } = useTranslation();
  const [inProgress, setInProgress] = useState<boolean>(false);
  // Held while the confirmation is open: removing the copy reloads the list, which drops `update`.
  const [confirming, setConfirming] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => Promise<void>;
  } | null>(null);
  const hasJob = useDownloadJob(progressId);

  /** Runs the card's action under its job: the catalog download, or the install. */
  async function runAction() {
    setInProgress(true);
    try {
      await runUnlessCancelled(
        t("Common.Error"),
        () =>
          props.install
            ? runLocalJob(progressId, props.install.run)
            : props.archive
              ? props.archive.run()
              : downloadCatalogItem(
                  progressId,
                  props.item,
                  props.leaf,
                  props.resolveDestination,
                  props.onInstalled,
                ),
        errorDomain,
      );
    } finally {
      setInProgress(false);
    }
  }

  /** Checks the install and asks for confirmation; a failed check is reported instead. */
  function confirmInstall(current: CatalogInstall) {
    void runUnlessCancelled(
      t("Common.Error"),
      async () => {
        const { title, message } = await current.prepare();
        setConfirming({
          title,
          message,
          confirmLabel: t("Common.Install"),
          onConfirm: async () => {},
        });
      },
      errorDomain,
    );
  }

  const updatePrompt = install
    ? install.updateNote && { note: install.updateNote, open: () => confirmInstall(install) }
    : update && {
        note: update.note,
        open: () =>
          setConfirming({
            title: update.confirmTitle,
            message: update.confirmMessage,
            confirmLabel: t("Common.Update"),
            onConfirm: update.removeInstalled,
          }),
      };

  return (
    <Paper withBorder radius="md" p={0}>
      <Group wrap="nowrap" gap={0} grow>
        <Box p="md" flex={1}>
          <Text tt="uppercase" c="dimmed" fw={700} size="xs">
            {kindLabel}
          </Text>
          <Text fw="bold" mb="xs">
            {item.title}
          </Text>

          <Text size="xs" c="dimmed">
            {item.description}
          </Text>
          {credit && <Box mb="xs">{credit}</Box>}
          <Divider />
          <Group wrap="nowrap" grow my="md">
            {stats.map((stat) => (
              <Stack key={stat.label} gap={0} align="center">
                <Text tt="uppercase" c="dimmed" fw={700} size="xs">
                  {stat.label}
                </Text>
                <Text size="xs">{stat.value}</Text>
              </Stack>
            ))}
          </Group>
          {extra && <Box mb="md">{extra}</Box>}
          <ProgressButton
            id={progressId}
            initInstalled={initInstalled}
            labels={{
              completed: t("Common.Installed"),
              action: t("Common.Install"),
              inProgress: install?.inProgressLabel ?? t("Common.Downloading"),
              finalizing: t("Common.Extracting"),
            }}
            onClick={() => {
              if (install) confirmInstall(install);
              else void runAction();
            }}
            // A built install runs as a local job without a native download of its own: its downloads
            // cancel on their source cards, its build in the Library.
            onCancel={install ? undefined : () => cancelDownloadJob(progressId, t("Common.Error"))}
            clearOnCancel={false}
            inProgress={inProgress || hasJob}
            setInProgress={setInProgress}
          />
          {updatePrompt && initInstalled && !inProgress && !hasJob && (
            <Group justify="space-between" wrap="nowrap" mt="xs" gap="xs">
              <Text size="xs" c="dimmed">
                {updatePrompt.note}
              </Text>
              {/* A long note wraps; it never squeezes the button. */}
              <Button size="compact-xs" variant="light" flex="none" onClick={updatePrompt.open}>
                {t("Common.Update")}
              </Button>
            </Group>
          )}
          {confirming && (
            <ConfirmModal
              title={confirming.title}
              description={confirming.message}
              confirmLabel={confirming.confirmLabel}
              opened
              onClose={() => setConfirming(null)}
              onConfirm={async () => {
                await confirming.onConfirm();
                setConfirming(null);
                // Not awaited: the modal closes and the card shows the running action.
                void runAction();
              }}
            />
          )}
        </Box>
      </Group>
    </Paper>
  );
}
