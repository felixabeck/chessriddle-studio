import { tauri, TauriCommandError } from "@/platform/tauri";
import { pickImportWorkspace } from "@/utils/files";
import { ChessBaseGuideLink } from "../library/ChessBaseGuideLink";
import { pendingDatabaseImportAtom } from "../library/chessBaseGuideState";
import i18n from "@/i18n";
import {
  Alert,
  Button,
  Center,
  Loader,
  PasswordInput,
  ScrollArea,
  SimpleGrid,
  Tabs,
  TextInput,
} from "@mantine/core";
import { useForm } from "@mantine/form";
import { useAtom, useStore } from "jotai";
import { useEffect, useState } from "react";
import { AlertCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useSWRConfig } from "swr";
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
import { notifySkippedGames } from "./databaseMutation";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { deleteForReplacement, publishCatalogCopy } from "./databaseReplacement";
import { buildIntoNewDatabase, useLibraryConversion } from "./newDatabase";
import ReferenceDatabaseCard from "./ReferenceDatabaseCard";

/** The extension a picked import file's name loses when it becomes the database's title. */
const IMPORT_EXTENSION = /\.(pgn(\.(zst|bz2))?|cbh|2cbh|cbv|cbz|si4|si5)$/i;

/** A password-protected ChessBase archive, which needs its password to be imported. */
const PROTECTED_ARCHIVE = /\.cbz$/i;

/** The title a picked or dropped file suggests: its name without the import extension. */
function importTitle(filename: string): string {
  return capitalize(filename.replaceAll(/[_-]/g, " ").replace(IMPORT_EXTENSION, ""));
}

interface AddDatabaseFormValues {
  title: string;
  /** The title the picked file's name suggested: the next pick replaces it, a typed title stays. */
  suggestedTitle: string;
  description: string;
  files: FileWorkspaceHandle[];
  filename: string;
  password: string;
}

export async function convertLocalDatabase(
  progressId: string,
  paths: FileWorkspaceHandle[],
  title: string,
  description: string | undefined,
  onCreated: (handle: DatabaseHandle) => void,
  operation?: Pick<DatabaseConversionOperation, "ticket" | "throwIfCancelled">,
  onSecondaryFailure?: (cause: unknown) => void,
  archivePassword: string | null = null,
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
  let skippedGames = 0;
  const database = await buildIntoNewDatabase(
    `${crypto.randomUUID()}.db3`,
    onCreated,
    async (dbPath) => {
      const summary = await tauri.convertPgn(
        progressId,
        paths,
        dbPath,
        title,
        description ?? null,
        operation?.ticket ?? null,
        archivePassword,
      );
      skippedGames = summary.skipped_games;
    },
    operation,
    onSecondaryFailure,
  );
  notifySkippedGames(skippedGames);
  return database;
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
  const { t, i18n } = useTranslation();
  const { mutate } = useSWRConfig();
  const store = useStore();
  const runConversion = useLibraryConversion(reloadDatabases);

  const { defaultDatabases, error, isLoading } = useDefaultDatabases(opened);

  async function convertDB(
    paths: FileWorkspaceHandle[],
    title: string,
    filename: string,
    password: string | null,
    description?: string,
  ) {
    if (paths.length === 0) return;
    await runConversion(
      { title, sourceFileName: filename || "PGN" },
      (operation, onSecondaryFailure) =>
        convertLocalDatabase(
          operation.id,
          paths,
          title,
          description,
          operation.setTarget,
          operation,
          onSecondaryFailure,
          password,
        ),
    );
  }

  const form = useForm<AddDatabaseFormValues>({
    initialValues: {
      title: "",
      suggestedTitle: "",
      description: "",
      files: [],
      filename: "",
      password: "",
    },

    validate: {
      // Titles are display metadata, not a stable identity.  Handles keep two
      // identically titled databases distinct and native creation reports only
      // an actual filename collision.
      title: (value) => (!value ? t("Common.RequireName") : undefined),
      files: (value) => (value.length === 0 ? t("Common.RequirePath") : undefined),
      password: (value, values) =>
        PROTECTED_ARCHIVE.test(values.filename) && !value
          ? t("Databases.Add.ArchivePasswordRequired")
          : undefined,
    },
  });
  const [tab, setTab] = useState<string | null>("web");

  /** Puts a picked or dropped file into the form, its name suggesting the title. */
  function chooseFile(handle: FileWorkspaceHandle, filename: string) {
    form.setFieldValue("files", [handle]);
    form.setFieldValue("filename", filename);
    form.setFieldValue("password", "");
    // `getValues` reads the form as it is now: after a `reset` in the same tick, `form.values`
    // still holds the previous render's title.
    const { title, suggestedTitle } = form.getValues();
    if (filename && (!title || title === suggestedTitle)) {
      const suggestion = importTitle(filename);
      form.setFieldValue("title", suggestion);
      form.setFieldValue("suggestedTitle", suggestion);
    }
  }

  // A database file (ChessBase or SCID) dropped on the window opens this dialog on Local, filled in.
  const [pendingImport, setPendingImport] = useAtom(pendingDatabaseImportAtom);
  useEffect(() => {
    if (!pendingImport) return;
    setPendingImport(null);
    form.reset();
    chooseFile(pendingImport.handle, pendingImport.displayName);
    setTab("local");
    setOpened(true);
    // `form` and `chooseFile` change every render; the drop is the only trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingImport]);

  return (
    <AppModal
      opened={opened}
      onClose={() => setOpened(false)}
      title={t("Databases.Add.Title")}
      size="80%"
    >
      <Tabs value={tab} onChange={setTab}>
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
                      {
                        label: t("Common.Size"),
                        value: formatBytes(db.storage_size ?? 0, i18n.language),
                      },
                      {
                        label: t("Databases.Card.Games"),
                        value: formatNumber(db.game_count, i18n.language),
                      },
                      {
                        label: t("Databases.Card.Players"),
                        value: formatNumber(db.player_count, i18n.language),
                      },
                    ]}
                    credit={db.credit && <DatabaseCredit credit={db.credit} />}
                    update={
                      outdated
                        ? {
                            note: t("Databases.Add.OlderReleaseInstalled"),
                            confirmTitle: t("Databases.Add.UpdateTitle", { title: db.title }),
                            confirmMessage: t("Databases.Add.UpdateMessage", {
                              size: formatBytes(db.storage_size ?? 0, i18n.language),
                            }),
                            beginReplacement: async () => {
                              const carryTo = await deleteForReplacement(
                                outdated.file,
                                deleteDatabase,
                                store,
                              );
                              await reloadDatabases().catch((cause: unknown) =>
                                notifyUnlessCancelled(t("Common.Error"), cause, "database"),
                              );
                              // Not reloadDatabases: the Library's own refresh would cancel it,
                              // and the new copy would not get the old one's star and filters.
                              return () => publishCatalogCopy(mutate, db, carryTo);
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
                  const conversion = convertDB(
                    values.files,
                    values.title,
                    values.filename,
                    PROTECTED_ARCHIVE.test(values.filename) ? values.password : null,
                    values.description,
                  );
                  setOpened(false);
                  // The next import starts empty; a failed one can be sent again, unless the form
                  // was filled for another file meanwhile.
                  form.reset();
                  try {
                    await conversion;
                  } catch (cause) {
                    if (!form.isDirty()) form.setValues(values);
                    throw cause;
                  }
                },
                "database",
              );
            })}
          >
            <TextInput label={t("Common.Name")} withAsterisk {...form.getInputProps("title")} />

            <TextInput label={t("Common.Description")} {...form.getInputProps("description")} />

            <FileInput
              label={t("Databases.Add.ImportFile")}
              description={t("Databases.Add.ClickToSelectImport")}
              onClick={() => {
                void runUnlessCancelled(t("Common.Error"), async () => {
                  const selected = await pickImportWorkspace();
                  if (!selected) return;
                  chooseFile(selected.handle, selected.displayName);
                });
              }}
              filename={form.values.filename ?? null}
              error={form.errors.files}
            />
            {PROTECTED_ARCHIVE.test(form.values.filename) && (
              <PasswordInput
                mt="xs"
                label={t("Databases.Add.ArchivePassword")}
                description={t("Databases.Add.ArchivePasswordDescription")}
                withAsterisk
                autoComplete="off"
                {...form.getInputProps("password")}
              />
            )}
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
