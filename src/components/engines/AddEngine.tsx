import {
  Alert,
  Box,
  Button,
  Center,
  Group,
  Loader,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  Title,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { AlertCircle, ArrowLeft, FolderOpen } from "lucide-react";
import { useAtom, useStore } from "jotai";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { cancelDownloadJob, useDownloadJob } from "@/hooks/downloadJobs";
import { enginesAtom } from "@/state/atoms";
import AppModal from "../common/AppModal";
import { useDiscardGuard, useFilledDraft } from "../common/useDiscardGuard";
import { wrappingButton } from "../common/wrappingButton";
import {
  type LocalEngine,
  type DefaultEngine,
  type RemoteEngine,
  EngineCatalogVerificationError,
  manifestEngineInstallCard,
  useDefaultEngines,
} from "@/utils/engines";
import { usePlatform } from "@/utils/files";
import CatalogEngineCard from "./CatalogEngineCard";
import { EngineDefaultIcon } from "./EngineDefaultIcon";
import EngineForm from "./EngineForm";
import { createEngineFormValidation } from "./engineFormValidation";
import {
  installCatalogEngineJob,
  usePendingEngineCompletion,
} from "@/state/catalogEngineCompletion";

function AddEngine({
  opened,
  setOpened,
}: {
  opened: boolean;
  setOpened: (opened: boolean) => void;
}) {
  const { t } = useTranslation();

  const [allEngines, setEngines] = useAtom(enginesAtom);
  const engines = (allEngines ?? []).filter((e): e is LocalEngine => e.type === "local");

  const { os } = usePlatform();

  const { defaultEngines, error, isLoading } = useDefaultEngines(os, opened);
  // The catalog page lists every way to add an engine; the file form replaces it until Back.
  const [view, setView] = useState<"catalog" | "file">("catalog");
  // The id of the form whose save is running.
  const [savingForm, setSavingForm] = useState<string | null>(null);

  const form = useForm<LocalEngine>({
    initialValues: {
      type: "local",
      id: crypto.randomUUID(),
      version: "",
      name: "",
      handle: undefined as unknown as LocalEngine["handle"],
      filename: "",
      imageHandle: undefined,
      elo: undefined,
    },

    validate: createEngineFormValidation(engines, t),
  });

  // Leaving the file form unmounts it, which abandons its picked attachments, so its values and
  // errors go too: the next visit starts from an empty form with a fresh id, which
  // also parts it from a save still running for the form left behind.
  const leaveFileForm = () => {
    form.reset();
    form.setFieldValue("id", crypto.randomUUID());
    setView("catalog");
  };

  // Compared with the empty form this mounts with, which is also what `leaveFileForm` leaves. Not
  // `form.isDirty()`: the fresh id alone would make an empty form count as changed.
  const { name, filename, imageHandle, elo } = form.values;
  const { changed } = useFilledDraft(JSON.stringify([name, filename, imageHandle, elo]));
  const { requestClose, requestLeave, question } = useDiscardGuard({
    opened,
    // A running save holds the input and goes on without the form, so leaving discards nothing.
    changed: changed && savingForm !== form.values.id,
    onClose: leaveFileForm,
    testId: "add-engine-discard",
  });

  return (
    <>
      <AppModal
        opened={opened}
        onClose={() => requestLeave(() => setOpened(false))}
        title={t("Engines.Add.Title")}
        size="80%"
      >
        {view === "file" ? (
          <Stack gap="xs">
            <Group>
              <Button
                variant="subtle"
                size="xs"
                leftSection={<ArrowLeft size="1rem" />}
                onClick={requestClose}
              >
                {t("Common.Back")}
              </Button>
            </Group>
            <EngineForm
              submitLabel={t("Common.Add")}
              form={form}
              onSubmit={async (values: LocalEngine) => {
                setSavingForm(values.id);
                try {
                  return await setEngines((prev) => [
                    ...prev,
                    {
                      ...values,
                      id: crypto.randomUUID(),
                    },
                  ]);
                } finally {
                  setSavingForm((current) => (current === values.id ? null : current));
                }
              }}
              onSaved={() => {
                setOpened(false);
                leaveFileForm();
              }}
            />
          </Stack>
        ) : (
          <Stack gap="lg">
            <AddEngineSection
              title={t("Common.Download")}
              description={t("Engines.Add.Download.Desc")}
            >
              {isLoading && (
                <Center>
                  <Loader />
                </Center>
              )}
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
                {defaultEngines?.map((engine) => {
                  const card = manifestEngineInstallCard(engines, engine);
                  return (
                    <EngineCard
                      engine={engine}
                      key={card.progressId ?? engine.path}
                      progressId={card.progressId}
                      initInstalled={card.initInstalled}
                    />
                  );
                })}
                {error && (
                  <Alert
                    icon={<AlertCircle size="1rem" />}
                    title={t("Common.Error")}
                    color="danger"
                  >
                    {t(
                      error instanceof EngineCatalogVerificationError
                        ? "Engines.Add.ErrorCatalog"
                        : "Engines.Add.ErrorFetch",
                    )}
                  </Alert>
                )}
              </SimpleGrid>
            </AddEngineSection>
            <AddEngineSection
              title={t("Engines.Add.Cloud")}
              description={t("Engines.Add.Cloud.Desc")}
            >
              <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
                <CloudCard
                  engine={{
                    id: crypto.randomUUID(),
                    name: "ChessDB",
                    type: "chessdb",
                    url: "https://chessdb.cn",
                  }}
                  note={t("Engines.Add.Cloud.ChessDB.Note")}
                />
                <CloudCard
                  engine={{
                    id: crypto.randomUUID(),
                    name: "Lichess Cloud",
                    type: "lichess",
                    url: "https://lichess.org",
                  }}
                  note={t("Engines.Add.Cloud.Lichess.Note")}
                />
              </SimpleGrid>
            </AddEngineSection>
            <AddEngineSection title={t("Engines.Add.Own")} description={t("Engines.Add.Own.Desc")}>
              <Group>
                <Button
                  variant="default"
                  leftSection={<FolderOpen size="1rem" />}
                  onClick={() => setView("file")}
                  styles={wrappingButton}
                >
                  {t("Engines.Add.FromFile")}
                </Button>
              </Group>
            </AddEngineSection>
          </Stack>
        )}
      </AppModal>
      {question}
    </>
  );
}

function AddEngineSection({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Stack gap="xs" component="section">
      <Box>
        <Title order={4}>{title}</Title>
        <Text size="sm" c="dimmed">
          {description}
        </Text>
      </Box>
      {children}
    </Stack>
  );
}

function CloudCard({ engine, note }: { engine: RemoteEngine; note: string }) {
  const { t } = useTranslation();

  const [engines, setEngines] = useAtom(enginesAtom);
  const admission = useRef(false);
  const alive = useRef(true);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  return (
    <Paper withBorder radius="md" p={0} h="100%" display="flex" key={engine.name}>
      <Group wrap="nowrap" gap={0} align="stretch" flex={1}>
        <Center w="3.25rem" px="xs" style={{ flexShrink: 0 }}>
          <EngineDefaultIcon engine={engine} size="2rem" />
        </Center>
        <Box p="sm" flex={1} miw={0} display="flex" style={{ flexDirection: "column" }}>
          <Text tt="uppercase" c="dimmed" fw={700} size="xs">
            {t("Common.Engine")}
          </Text>
          <Text fw="bold" size="sm">
            {engine.name}
          </Text>
          <Text size="xs" c="dimmed" mb="xs">
            {engine.url}
          </Text>
          <Text size="xs" mb="xs">
            {note}
          </Text>
          <Button
            mt="auto"
            disabled={pending || (engines ?? []).find((e) => e.type === engine.type) !== undefined}
            fullWidth
            onClick={() => {
              if (admission.current) return;
              admission.current = true;
              setPending(true);
              const added: RemoteEngine = {
                ...engine,
                id: crypto.randomUUID(),
                type: engine.type,
                loaded: true,
                settings: [
                  {
                    type: "string",
                    name: "MultiPV",
                    value: "1",
                  },
                ],
              };
              void (async () => {
                try {
                  await setEngines((current) =>
                    current.some((item) => item.type === added.type)
                      ? current
                      : [...current, added],
                  );
                } catch (error) {
                  notifyUnlessCancelled(t("Common.Error"), error);
                } finally {
                  admission.current = false;
                  if (alive.current) setPending(false);
                }
              })();
            }}
          >
            {t("Common.Add")}
          </Button>
        </Box>
      </Group>
    </Paper>
  );
}

function EngineCard({
  engine,
  progressId,
  initInstalled,
}: {
  engine: DefaultEngine;
  progressId: string | null;
  initInstalled: boolean;
}) {
  const { t } = useTranslation();

  const [inProgress, setInProgress] = useState<boolean>(false);
  const hasJob = useDownloadJob(progressId ?? "");
  const [installedThisSession, setInstalledThisSession] = useState(false);
  const store = useStore();
  const pending = usePendingEngineCompletion(progressId);
  const downloadEngine = useCallback(async () => {
    if (!progressId) return;
    setInProgress(true);
    try {
      if (await installCatalogEngineJob(engine, progressId, undefined, store)) {
        setInstalledThisSession(true);
      }
    } finally {
      setInProgress(false);
    }
  }, [engine, progressId, store]);

  return (
    <CatalogEngineCard
      engine={engine}
      layout="add"
      progressId={progressId}
      initInstalled={initInstalled || installedThisSession}
      recovery={
        pending?.completion.outcome.state === "succeeded"
          ? { busy: pending.applying || inProgress, retry: () => void downloadEngine() }
          : undefined
      }
      labels={{
        completed: t("Common.Installed"),
        action: t("Common.Install"),
        inProgress: t("Common.Downloading"),
        finalizing: t("Common.Extracting"),
      }}
      onClick={() => {
        void downloadEngine();
      }}
      onCancel={progressId ? () => cancelDownloadJob(progressId, t("Common.Error")) : undefined}
      inProgress={inProgress || hasJob}
      setInProgress={setInProgress}
    />
  );
}

export default AddEngine;
