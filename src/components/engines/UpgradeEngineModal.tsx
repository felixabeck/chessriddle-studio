import { Alert, Button, Center, Loader, ScrollArea, SimpleGrid, Stack } from "@mantine/core";
import { AlertCircle, FolderOpen } from "lucide-react";
import { useStore } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
import AppModal from "@/components/common/AppModal";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { cancelDownloadJob, useDownloadJob, useRunningDownloadJob } from "@/hooks/downloadJobs";
import {
  installCatalogEngineJob,
  usePendingEngineCompletion,
} from "@/state/catalogEngineCompletion";
import { changeEngineProgram } from "@/state/engineProgramChange";
import { tauri } from "@/platform/tauri";
import {
  EngineCapabilityQueryError,
  EngineCatalogVerificationError,
  useDefaultEngines,
  type DefaultEngine,
  type LocalEngine,
} from "@/utils/engines";
import { usePlatform } from "@/utils/files";
import { capabilityKey } from "@/utils/pathCapabilities";
import CatalogEngineCard from "./CatalogEngineCard";

function upgradeProgressId(engineId: string, downloadLink: string) {
  return `engine-upgrade:${engineId}:${downloadLink}`;
}

/** "Change engine program": a build from the catalog, or a program file of the user's own. */
export default function UpgradeEngineModal({
  engine,
  opened,
  setOpened,
}: {
  engine: LocalEngine;
  opened: boolean;
  setOpened: (opened: boolean) => void;
}) {
  const { t } = useTranslation();
  const { os } = usePlatform();
  const { defaultEngines, error, isLoading } = useDefaultEngines(os, opened);
  const store = useStore();
  const pending = usePendingEngineCompletion(null, engine.id);
  const progressIds =
    defaultEngines?.flatMap((c) =>
      c.downloadLink ? [upgradeProgressId(engine.id, c.downloadLink)] : [],
    ) ?? [];
  const runningId = useRunningDownloadJob(progressIds);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [upgradedLink, setUpgradedLink] = useState<string | null>(null);
  const active = useRef<string | null>(null);
  const { mutate } = useSWRConfig();
  // The file choice this dialog waits for. Closing the dialog abandons it, whenever it answers.
  const choice = useRef<symbol | null>(null);
  const [choosing, setChoosing] = useState(false);
  useEffect(
    () => () => {
      choice.current = null;
    },
    [],
  );

  async function cancel(progressId: string | null) {
    if (pending?.completion.outcome.state === "succeeded") return;
    if (progressId) return cancelDownloadJob(progressId, t("Common.Error"));
    return undefined;
  }

  function abandonChoice() {
    choice.current = null;
    setChoosing(false);
  }

  async function chooseFile() {
    if (choice.current || active.current || runningId !== null || pending) return;
    const own = Symbol("engine program choice");
    choice.current = own;
    setChoosing(true);
    let changing = false;
    try {
      const handle = await tauri.issueEngineBinary();
      if (choice.current !== own) return;
      const config = await tauri.getEngineConfig(handle);
      if (choice.current !== own) return;
      // The same file can be picked again, for example after its drive was reconnected. What was
      // read about it before no longer holds, whatever becomes of the change.
      const key = capabilityKey(handle);
      await mutate(["engine-config", key], config, { revalidate: false });
      await mutate(["file-exists", key], true, { revalidate: false });
      if (choice.current !== own) return;
      changing = true;
      setUpgradedLink(null);
      if (!(await changeEngineProgram(engine.id, { handle, config }, store))) return;
      if (choice.current === own) setOpened(false);
    } catch (error) {
      // An abandoned choice stays silent only while it has changed nothing.
      if (changing || choice.current === own)
        notifyUnlessCancelled(t("Common.Error"), error, "engine");
    } finally {
      if (choice.current === own) abandonChoice();
    }
  }

  async function upgrade(catalog: DefaultEngine, progressId: string) {
    if (active.current || choice.current) return;
    if (runningId !== null && runningId !== progressId) return;
    active.current = progressId;
    setActiveId(progressId);
    try {
      if (await installCatalogEngineJob(catalog, progressId, engine, store)) {
        setUpgradedLink(catalog.downloadLink ?? null);
      }
    } finally {
      active.current = null;
      setActiveId(null);
    }
  }

  return (
    <AppModal
      opened={opened}
      onClose={() => {
        abandonChoice();
        void cancel(active.current ?? runningId)?.catch(() => undefined);
        setOpened(false);
      }}
      title={t("Engines.Upgrade.Title")}
      size="80%"
    >
      <Stack>
        <Button
          variant="default"
          leftSection={<FolderOpen size="1rem" />}
          loading={choosing}
          disabled={activeId !== null || runningId !== null || pending !== undefined}
          onClick={() => void chooseFile()}
        >
          {t("Engines.Program.ChooseFile")}
        </Button>
        {isLoading && (
          <Center>
            <Loader />
          </Center>
        )}
        {error ? (
          <Alert icon={<AlertCircle size="1rem" />} title={t("Common.Error")} color="danger">
            {t(
              error instanceof EngineCatalogVerificationError
                ? "Engines.Upgrade.ErrorCatalog"
                : error instanceof EngineCapabilityQueryError
                  ? "Engines.Upgrade.ErrorCapabilities"
                  : "Engines.Upgrade.ErrorLoad",
            )}
          </Alert>
        ) : (
          <ScrollArea.Autosize mah={720} offsetScrollbars>
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              {defaultEngines?.map((catalog) => {
                if (!catalog.downloadLink) return null;
                const id = upgradeProgressId(engine.id, catalog.downloadLink);
                return (
                  <UpgradeCard
                    key={id}
                    catalog={catalog}
                    id={id}
                    current={catalog.downloadLink === (upgradedLink ?? engine.downloadLink)}
                    busy={
                      choosing ||
                      activeId !== null ||
                      (runningId !== null && runningId !== id) ||
                      Boolean(pending && pending.completion.request.progressId !== id)
                    }
                    active={activeId === id}
                    committing={
                      pending?.completion.outcome.state === "succeeded" &&
                      pending.completion.request.progressId === id
                    }
                    recovery={
                      pending?.completion.outcome.state === "succeeded" &&
                      pending.completion.request.progressId === id
                        ? {
                            busy: pending.applying || activeId !== null,
                            retry: () => void upgrade(catalog, id),
                          }
                        : undefined
                    }
                    upgrade={() => {
                      void upgrade(catalog, id);
                    }}
                    cancel={cancel}
                  />
                );
              })}
            </SimpleGrid>
          </ScrollArea.Autosize>
        )}
      </Stack>
    </AppModal>
  );
}

function UpgradeCard({
  catalog,
  id,
  current,
  busy,
  active,
  committing,
  upgrade,
  cancel,
  recovery,
}: {
  catalog: DefaultEngine;
  id: string;
  current: boolean;
  busy: boolean;
  active: boolean;
  committing: boolean;
  upgrade: () => void;
  cancel: (progressId: string | null) => Promise<void | { clearedGeneration: bigint | null }>;
  recovery?: { busy: boolean; retry: () => void };
}) {
  const { t } = useTranslation();
  const hasJob = useDownloadJob(id);
  return (
    <CatalogEngineCard
      engine={catalog}
      layout="upgrade"
      progressId={id}
      initInstalled={current && !committing}
      recovery={recovery}
      labels={{
        completed: t("Engines.Upgrade.Current"),
        action: t("Common.Install"),
        inProgress: t(committing ? "Common.Extracting" : "Common.Downloading"),
        finalizing: t("Common.Extracting"),
      }}
      onClick={upgrade}
      onCancel={
        committing
          ? undefined
          : active || hasJob
            ? () => cancel(id)
            : () => cancelDownloadJob(id, t("Common.Error"))
      }
      inProgress={active || hasJob}
      setInProgress={() => undefined}
      disabled={busy}
    />
  );
}
