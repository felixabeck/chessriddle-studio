import { tauri, TauriCommandError } from "@/platform/tauri";
import { pickPgnWorkspace } from "@/utils/files";
import { ChessBaseGuideLink } from "../library/ChessBaseGuideLink";
import i18n from "@/i18n";
import {
  Alert,
  Button,
  Center,
  Loader,
  ScrollArea,
  SimpleGrid,
  Tabs,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { AlertCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle, FileWorkspaceHandle } from "@/bindings";
import type { DatabaseConversionOperation } from "@/state/atoms";
import {
  catalogDatabaseFilename,
  isCombinedCatalogEntry,
  manifestDatabaseInstallCard,
  outdatedCatalogInstall,
  useDefaultDatabases,
  type DatabaseList,
  type ManagedDatabaseInfo,
} from "@/utils/db";
import { capitalize, formatBytes, formatNumber } from "@/utils/format";
import { notifyUnlessCancelled, runUnlessCancelled } from "@/components/files/notifyError";
import { CatalogVerificationError } from "@/utils/signedCatalog";
import AppModal from "../common/AppModal";
import FileInput from "../common/FileInput";
import CatalogDownloadCard, { CATALOG_LIST_MAX_HEIGHT } from "../common/CatalogDownloadCard";
import { DatabaseCredit } from "./DatabaseCredit";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { buildIntoNewDatabase, useLibraryConversion } from "./newDatabase";
import ReferenceDatabaseCard from "./ReferenceDatabaseCard";

interface AddDatabaseFormValues {
  title: string;
  description: string;
  files: FileWorkspaceHandle[];
  filename: string;
}

export async function convertLocalDatabase(
  progressId: string,
  paths: FileWorkspaceHandle[],
  title: string,
  description: string | undefined,
  onCreated: (handle: DatabaseHandle) => void,
  operation?: Pick<DatabaseConversionOperation, "ticket" | "throwIfCancelled">,
  onSecondaryFailure?: (cause: unknown) => void,
): Promise<DatabaseHandle> {
  if (paths.length === 1 && (await tauri.linkedCollectionsSupported())) {
    const collection = (await tauri.listLinkedCollections(null)).find(
      (collection) =>
        collection.status !== "retired" &&
        fileWorkspaceKey(collection.file) === fileWorkspaceKey(paths[0]),
    );
    if (collection) {
      operation?.throwIfCancelled();
      const current = await tauri.rebuildLinkedCollection(collection.id, false);
      operation?.throwIfCancelled();
      if (current.status !== "ready" || !current.database) {
        const t = i18n.t.bind(i18n);
        throw new TauriCommandError({
          tag: "backend-error",
          category: "missing-resource",
          message: t("Collections.Unavailable", {
            defaultValue:
              "The search index is unavailable. Retry, or select the collection's source file again.",
          }),
        });
      }
      onCreated(current.database);
      return current.database;
    }
  }
  return buildIntoNewDatabase(
    `${crypto.randomUUID()}.db3`,
    onCreated,
    (dbPath) =>
      tauri.convertPgn(
        progressId,
        paths,
        dbPath,
        title,
        description ?? null,
        operation?.ticket ?? null,
      ),
    operation,
    onSecondaryFailure,
  );
}

function AddDatabase({
  workspaceFilenames,
  databases,
  deleteDatabase,
  opened,
  setOpened,
  disableLocalConversion,
  reloadDatabases,
}: {
  workspaceFilenames: readonly string[];
  /** Installed databases, to find a copy of an older catalog release. */
  databases: readonly ManagedDatabaseInfo[];
  /** Deletes a database and clears renderer state that names it, like the Library's Delete. */
  deleteDatabase: (file: DatabaseHandle) => Promise<void>;
  opened: boolean;
  setOpened: (opened: boolean) => void;
  disableLocalConversion: boolean;
  reloadDatabases: () => Promise<DatabaseList | undefined>;
}) {
  const { t } = useTranslation();
  const runConversion = useLibraryConversion(reloadDatabases);

  const { defaultDatabases, error, isLoading } = useDefaultDatabases(opened);

  async function convertDB(paths: FileWorkspaceHandle[], title: string, description?: string) {
    if (paths.length === 0) return;
    await runConversion({ title, sourceFileName: "PGN" }, (operation, onSecondaryFailure) =>
      convertLocalDatabase(
        operation.id,
        paths,
        title,
        description,
        operation.setTarget,
        operation,
        onSecondaryFailure,
      ),
    );
  }

  const form = useForm<AddDatabaseFormValues>({
    initialValues: {
      title: "",
      description: "",
      files: [],
      filename: "",
    },

    validate: {
      // Titles are display metadata, not a stable identity.  Handles keep two
      // identically titled databases distinct and native creation reports only
      // an actual filename collision.
      title: (value) => (!value ? t("Common.RequireName") : undefined),
      files: (value) => (value.length === 0 ? t("Common.RequirePath") : undefined),
    },
  });

  return (
    <AppModal
      opened={opened}
      onClose={() => setOpened(false)}
      title={t("Databases.Add.Title")}
      size="80%"
    >
      <Tabs defaultValue="web">
        <Tabs.List>
          <Tabs.Tab value="web">{t("Databases.Add.Web")}</Tabs.Tab>
          <Tabs.Tab value="local">{t("Common.Local")}</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="web" pt="xs">
          {isLoading && (
            <Center>
              <Loader />
            </Center>
          )}
          <ScrollArea.Autosize mah={CATALOG_LIST_MAX_HEIGHT} offsetScrollbars>
            {/* Cards keep their own height: the reference card is much taller than the others. */}
            <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }} style={{ alignItems: "start" }}>
              {defaultDatabases?.map((db) => {
                if (isCombinedCatalogEntry(db)) {
                  return (
                    <ReferenceDatabaseCard
                      key={db.title}
                      entry={db}
                      catalog={defaultDatabases}
                      databases={databases}
                      workspaceFilenames={workspaceFilenames}
                      deleteDatabase={deleteDatabase}
                      reloadDatabases={reloadDatabases}
                    />
                  );
                }
                const card = manifestDatabaseInstallCard(workspaceFilenames, db);
                const outdated = outdatedCatalogInstall(databases, db);
                return (
                  <CatalogDownloadCard
                    item={db}
                    key={card.progressId}
                    kindLabel={t("Board.Tabs.Database")}
                    stats={[
                      { label: t("Common.Size"), value: formatBytes(db.storage_size ?? 0) },
                      { label: t("Databases.Card.Games"), value: formatNumber(db.game_count) },
                      { label: t("Databases.Card.Players"), value: formatNumber(db.player_count) },
                    ]}
                    credit={db.credit && <DatabaseCredit credit={db.credit} />}
                    update={
                      outdated
                        ? {
                            note: t("Databases.Add.OlderReleaseInstalled"),
                            confirmTitle: t("Databases.Add.UpdateTitle", { title: db.title }),
                            confirmMessage: t("Databases.Add.UpdateMessage", {
                              size: formatBytes(db.storage_size ?? 0),
                            }),
                            removeInstalled: async () => {
                              await deleteDatabase(outdated.file);
                              await reloadDatabases().catch((cause: unknown) =>
                                notifyUnlessCancelled(t("Common.Error"), cause, "database"),
                              );
                            },
                          }
                        : undefined
                    }
                    progressId={card.progressId}
                    initInstalled={card.initInstalled}
                    resolveDestination={async () =>
                      tauri.databaseDownloadDestination((await tauri.getDatabaseWorkspace()).root)
                    }
                    leaf={catalogDatabaseFilename(db.title)}
                    onInstalled={reloadDatabases}
                    errorDomain="database"
                  />
                );
              })}
              {error && (
                <Alert icon={<AlertCircle size="1rem" />} title={t("Common.Error")} color="danger">
                  {t(
                    error instanceof CatalogVerificationError
                      ? "Databases.Add.ErrorCatalog"
                      : "Databases.Add.ErrorFetch",
                  )}
                </Alert>
              )}
            </SimpleGrid>
          </ScrollArea.Autosize>
        </Tabs.Panel>
        <Tabs.Panel value="local" pt="xs">
          <form
            onSubmit={form.onSubmit(async (values) => {
              if (disableLocalConversion) return;
              await runUnlessCancelled(
                t("Common.Error"),
                async () => {
                  // The Library row shows the running import (game count, rate,
                  // Cancel); the dialog would only hide it until the import ends.
                  const conversion = convertDB(values.files, values.title, values.description);
                  setOpened(false);
                  await conversion;
                },
                "database",
              );
            })}
          >
            <TextInput label={t("Common.Name")} withAsterisk {...form.getInputProps("title")} />

            <TextInput label={t("Common.Description")} {...form.getInputProps("description")} />

            <FileInput
              label={t("Common.PGNFile")}
              description={t("Databases.Add.ClickToSelectPGN")}
              onClick={() => {
                void runUnlessCancelled(t("Common.Error"), async () => {
                  const selected = await pickPgnWorkspace();
                  if (!selected) return;
                  form.setFieldValue("files", [selected.handle]);
                  const firstFilename = selected.displayName;
                  if (firstFilename) {
                    form.setFieldValue("filename", firstFilename);
                    if (!form.values.title) {
                      form.setFieldValue(
                        "title",
                        capitalize(
                          firstFilename
                            .replaceAll(/[_-]/g, " ")
                            .replace(/\.pgn(\.(zst|bz2))?$/i, ""),
                        ),
                      );
                    }
                  }
                });
              }}
              filename={form.values.filename ?? null}
              error={form.errors.files}
            />
            <ChessBaseGuideLink />

            <Button fullWidth mt="xl" type="submit" disabled={disableLocalConversion}>
              {t("Databases.Add.Convert")}
            </Button>
          </form>
        </Tabs.Panel>
      </Tabs>
    </AppModal>
  );
}

export default AddDatabase;
