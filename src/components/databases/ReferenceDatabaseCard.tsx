import { Checkbox, Stack } from "@mantine/core";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "jotai";
import { useSWRConfig } from "swr";
import type { TFunction } from "i18next";
import type { DatabaseHandle } from "@/bindings";
import { tauri } from "@/platform/tauri";
import { notifyUnlessCancelled } from "@/components/files/notifyError";
import { isDownloadJobRunning } from "@/hooks/downloadJobs";
import { publishDatabaseList } from "@/hooks/useDatabaseList";
import {
  catalogDatabaseFilename,
  catalogLeafOccupied,
  combinedDatabaseProgressId,
  combinedSourceEntries,
  combinedUpdateNeeded,
  defaultDatabaseProgressId,
  expectedCatalogSources,
  installedCatalogCopy,
  type CombinedDatabaseInfo,
  type DatabaseCatalogEntry,
  type DatabaseList,
  type ManagedDatabaseInfo,
} from "@/utils/db";
import { formatBytes, formatNumber } from "@/utils/format";
import CatalogDownloadCard, { downloadCatalogItem } from "../common/CatalogDownloadCard";
import { deleteForReplacement, publishCatalogCopy } from "./databaseReplacement";
import { buildIntoNewDatabase, useLibraryConversion } from "./newDatabase";
import { CombinedDatabaseCredit } from "./DatabaseCredit";
import {
  MissingSourceError,
  planReferenceInstall,
  runReferenceInstall,
  type SourceBlock,
} from "./referenceDatabase";

function blockMessage(t: TFunction, block: SourceBlock): string {
  switch (block.reason) {
    case "folder":
      return t("Databases.Reference.BlockedFolder", { title: block.title });
    case "unreadable":
      return t("Databases.Reference.BlockedUnreadable", { title: block.title });
    case "busy":
      return t("Databases.Reference.BlockedBusy", { title: block.title });
    case "preparing":
      return t("Databases.Reference.BlockedPreparing", { title: block.title });
  }
}

/**
 * The card of a catalog database Studio builds on the user's computer from
 * other catalog entries (decided 2026-12-05: never hosted as one file). One
 * click downloads or reuses the sources and builds the database in the Library.
 */
export default function ReferenceDatabaseCard({
  entry,
  catalog,
  databases,
  workspaceFilenames,
  deleteDatabase,
  reloadDatabases,
}: {
  entry: CombinedDatabaseInfo;
  catalog: readonly DatabaseCatalogEntry[];
  databases: readonly ManagedDatabaseInfo[];
  workspaceFilenames: readonly string[];
  deleteDatabase: (file: DatabaseHandle) => Promise<void>;
  reloadDatabases: () => Promise<DatabaseList | undefined>;
}) {
  const { t, i18n } = useTranslation();
  const { mutate } = useSWRConfig();
  const store = useStore();
  const runConversion = useLibraryConversion(reloadDatabases);
  // The install's own Library reads: unlike reloadDatabases, the Library's refresh while a source
  // is being prepared does not cancel them, which would stop the install without a word.
  const reloadLibrary = () => publishDatabaseList(mutate);
  const { required, optional } = combinedSourceEntries(catalog, entry);
  const installed = installedCatalogCopy(databases, entry);
  // The optional sources the installed copy was built from, as a stable key.
  const recordedOptional = optional
    .filter((source) => installed?.catalog_sources?.[source.title] !== undefined)
    .map((source) => source.title)
    .join("\n");
  const [selected, setSelected] = useState<string[]>(() =>
    recordedOptional ? recordedOptional.split("\n") : [],
  );
  // The checkboxes start, and restart whenever the Library reports another installed copy, with
  // the sources that copy was built from; the list may arrive after the dialog opened.
  useEffect(() => {
    setSelected(recordedOptional ? recordedOptional.split("\n") : []);
  }, [recordedOptional]);
  const [removeSources, setRemoveSources] = useState(false);
  const expected = useMemo(
    () => expectedCatalogSources(catalog, entry, selected),
    [catalog, entry, selected],
  );
  // Other sources come first: that update rebuilds the copy with the current merge rule as well.
  let updateNote: string | undefined;
  if (combinedUpdateNeeded(installed, expected)) updateNote = t("Databases.Reference.Outdated");
  else if (installed?.merge_outdated) updateNote = t("Databases.Reference.OlderBuild");
  const leaf = catalogDatabaseFilename(entry.title);
  const chosen = [...required, ...optional.filter((source) => selected.includes(source.title))];

  async function build(
    base: DatabaseHandle,
    sources: DatabaseHandle[],
    catalogSources: Record<string, string>,
    expectedGames: number,
  ) {
    // The target's `build` field labels the Library row with this reference database's title
    // and shows progress out of `expectedGames`. `sourceFileName` is required by the shared
    // conversion runner but is not displayed for this kind of row.
    return runConversion(
      { title: entry.title, sourceFileName: required[0].title, build: { expectedGames } },
      (operation, onSecondaryFailure) =>
        buildIntoNewDatabase(
          leaf,
          operation.setTarget,
          (target) =>
            tauri.mergeDatabases(
              operation.id,
              target,
              {
                base,
                sources,
                title: entry.title,
                description: entry.description,
                catalog_sources: catalogSources,
              },
              operation.ticket ?? null,
            ),
          operation,
          onSecondaryFailure,
        ),
    );
  }

  function plan() {
    const result = planReferenceInstall(
      catalog,
      entry,
      selected,
      databases,
      workspaceFilenames,
      (source) => isDownloadJobRunning(defaultDatabaseProgressId(source.downloadLink)),
    );
    if (result.blocked) throw new Error(blockMessage(t, result.blocked));
    return result;
  }

  return (
    <CatalogDownloadCard
      item={entry}
      kindLabel={t("Board.Tabs.Database")}
      stats={[
        {
          label: t("Common.Size"),
          value: formatBytes(
            chosen.reduce((sum, source) => sum + source.storage_size, 0),
            i18n.language,
          ),
        },
        {
          label: t("Databases.Reference.GamesWithDuplicates"),
          value: formatNumber(
            chosen.reduce((sum, source) => sum + source.game_count, 0),
            i18n.language,
          ),
        },
      ]}
      credit={
        <CombinedDatabaseCredit
          credits={chosen.flatMap((source) =>
            source.credit ? [{ title: source.title, credit: source.credit }] : [],
          )}
        />
      }
      extra={
        <Stack gap="xs" data-testid="reference-database-options">
          {optional.map((source) => (
            <Checkbox
              key={source.title}
              size="xs"
              label={t("Databases.Reference.Optional", { title: source.title })}
              checked={selected.includes(source.title)}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                setSelected((previous) =>
                  checked
                    ? [...previous, source.title]
                    : previous.filter((title) => title !== source.title),
                );
              }}
            />
          ))}
          <Checkbox
            size="xs"
            label={t("Databases.Reference.RemoveSources")}
            checked={removeSources}
            onChange={(event) => setRemoveSources(event.currentTarget.checked)}
          />
        </Stack>
      }
      progressId={combinedDatabaseProgressId(entry.title)}
      initInstalled={catalogLeafOccupied(workspaceFilenames, entry)}
      errorDomain="database"
      install={{
        inProgressLabel: t("Databases.Reference.Building"),
        updateNote,
        prepare: async () => {
          const result = plan();
          const titles = (action: string) =>
            result.steps
              .filter((step) => step.action === action)
              .map((step) => step.entry.title)
              .join(", ");
          const lines = [
            t("Databases.Reference.ConfirmSources", {
              sources: chosen.map((source) => source.title).join(", "),
            }),
            titles("download") &&
              t("Databases.Reference.ConfirmDownloads", { titles: titles("download") }),
            titles("replace") &&
              t("Databases.Reference.ConfirmReplace", { titles: titles("replace") }),
            installed && t("Databases.Reference.ConfirmRebuild", { title: entry.title }),
            t("Databases.Reference.ConfirmSpace", {
              size: formatBytes(result.requiredBytes, i18n.language),
            }),
          ];
          return {
            title: t("Databases.Reference.ConfirmTitle", { title: entry.title }),
            message: lines.filter(Boolean).join(" "),
            irreversible:
              removeSources ||
              installed !== null ||
              result.steps.some((step) => step.action === "replace"),
          };
        },
        run: async () => {
          // Checked again: the Library may have changed while the confirmation was open.
          const result = plan();
          try {
            await runReferenceInstall(
              result.steps,
              result.catalogSources,
              { installed: installed?.file ?? null, removeSources },
              {
                deleteDatabase,
                deleteForReplacement: (file) => deleteForReplacement(file, deleteDatabase, store),
                download: (source, carryTo) =>
                  downloadCatalogItem(
                    defaultDatabaseProgressId(source.downloadLink),
                    source,
                    catalogDatabaseFilename(source.title),
                    async () =>
                      tauri.databaseDownloadDestination((await tauri.getDatabaseWorkspace()).root),
                    () => publishCatalogCopy(mutate, source, carryTo),
                  ),
                reload: async () => (await reloadLibrary())?.databases ?? [],
                build,
                wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
                onRemoveFailure: (title, cause) =>
                  notifyUnlessCancelled(
                    t("Databases.Reference.RemoveFailed", { title }),
                    cause,
                    "database",
                  ),
              },
            );
          } catch (cause) {
            if (cause instanceof MissingSourceError) {
              throw new Error(t("Databases.Reference.SourceMissing", { title: cause.title }));
            }
            throw cause;
          }
        },
      }}
    />
  );
}
