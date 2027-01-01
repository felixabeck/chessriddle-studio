import { libraryButtonProps } from "@/components/library/presentation";
import { Button, Divider, Group, Loader, Progress, Stack, Text } from "@mantine/core";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { formatDecimal, formatNumber } from "@/utils/format";
import { useAtomValue } from "jotai";
import type { DatabaseHandle } from "@/bindings";
import { databaseConversionStateAtom, type DatabaseConversionEntry } from "@/state/atoms";
import { databaseHandleKey, sameDatabaseHandle } from "@/utils/db";
import type { DatabaseLibrary } from "./useDatabaseLibrary";

export function DatabaseLibraryStatus({ library }: { library: DatabaseLibrary }) {
  const { t } = useTranslation();

  return (
    <Stack
      className="wrap-anywhere"
      role="region"
      aria-label={t("Databases.Title")}
      data-library-source="databases"
    >
      {library.failure !== "silent" && (
        <Stack role="alert" c="danger" p={{ base: "xs", sm: "md" }} miw={0}>
          <Text className="wrap-anywhere">{library.loadFailureMessage}</Text>
          {library.needsFolder ? (
            <Button
              miw={0}
              px="xs"
              disabled={library.pickerPending}
              onClick={() => void library.chooseWorkspace()}
              {...libraryButtonProps}
            >
              {t("Databases.ChooseFolder", { defaultValue: "Choose database folder" })}
            </Button>
          ) : (
            <Button
              {...libraryButtonProps}
              onClick={() =>
                void (library.importRefreshFailed
                  ? library.retryImportRefresh()
                  : library.retryLoad())
              }
            >
              {t("Databases.LoadRetry", { defaultValue: "Retry" })}
            </Button>
          )}
        </Stack>
      )}

      {!library.databases && library.failure === "silent" && (
        <Text role="status">
          {t("Library.DatabasesLoading", { defaultValue: "Loading games databases…" })}
        </Text>
      )}
    </Stack>
  );
}

export function DatabaseLibraryProgress({ library }: { library: DatabaseLibrary }) {
  const { t } = useTranslation();

  if (!library.importRefreshFailed && library.conversionState.length === 0) return null;
  return (
    <Stack gap={0} miw={0}>
      {library.importRefreshFailed && (
        <Button variant="default" onClick={() => void library.retryImportRefresh()}>
          {t("Databases.LoadRetry", { defaultValue: "Retry" })}
        </Button>
      )}
      <ConversionProgressRows entries={library.conversionState} />
    </Stack>
  );
}

/**
 * The running imports into one database, shown in that database's open view: the same rows, with
 * progress and Cancel, as the Library shows for them.
 */
export function DatabaseConversionProgress({ database }: { database: DatabaseHandle }) {
  const entries = useAtomValue(databaseConversionStateAtom).filter((entry) =>
    sameDatabaseHandle(entry.targetDatabase, database),
  );
  if (entries.length === 0) return null;
  return (
    <Stack gap={0} miw={0} style={{ flexShrink: 0 }}>
      <ConversionProgressRows entries={entries} />
    </Stack>
  );
}

/** One row per running conversion: what it does, its game count and rate or steps, and Cancel. */
function ConversionProgressRows({ entries }: { entries: DatabaseConversionEntry[] }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      {entries.map((entry) => {
        // A build names the database it builds; a PGN conversion names its source file.
        const name = entry.build
          ? (entry.targetDatabaseTitle ?? entry.id)
          : (entry.sourceFileName ?? entry.targetDatabaseTitle ?? entry.id);
        const heading = entry.build
          ? t("Databases.Reference.BuildingTitle", { title: name })
          : entry.removesDuplicates
            ? `${t("Databases.Settings.RemoveDup")}: ${name}`
            : entry.sourceFileName || entry.targetDatabaseTitle
              ? `${t("Databases.Add.Convert")}: ${name}`
              : t("Databases.Add.Convert");
        const expectedGames = entry.build?.expectedGames ?? 0;
        // The games are committed; the conversion now builds the database's search index.
        const indexing = entry.phase === "searchIndex";
        // A native database is being copied or unpacked before its games are read.
        const preparing = entry.phase === "preparing";
        // Copies of one game are being removed: after a build's games are in, or from a database.
        const removing = entry.removesDuplicates || entry.phase === "cleaning";
        const cleaning = entry.phase === "cleaning" ? entry.cleaning : undefined;
        const cleaningPercent =
          cleaning && cleaning.total > 0
            ? Math.min(100, (cleaning.done / cleaning.total) * 100)
            : 0;
        return (
          <Fragment key={entry.id}>
            <Group
              data-database-drop={
                entry.targetDatabase ? databaseHandleKey(entry.targetDatabase) : undefined
              }
              px="xs"
              py={6}
              gap="xs"
              justify="space-between"
              role="group"
              aria-label={
                entry.build || entry.removesDuplicates
                  ? heading
                  : `${t("Databases.Add.Convert")}: ${name}`
              }
            >
              <Group gap={6} wrap="nowrap" style={{ minWidth: 0, flex: "1 1 12rem" }}>
                <Loader size="xs" />
                <Text size="sm" className="wrap-anywhere">
                  {heading}
                </Text>
              </Group>
              {indexing ? (
                <Text size="xs" c="dimmed" className="wrap-anywhere">
                  {t("Databases.SearchIndex.Building", {
                    defaultValue: "Preparing the search index…",
                  })}
                </Text>
              ) : preparing ? (
                <Text size="xs" c="dimmed" className="wrap-anywhere">
                  {t("Databases.Add.PreparingDatabase")}
                </Text>
              ) : removing ? (
                <Text size="xs" c="dimmed" className="wrap-anywhere">
                  {t("Databases.Reference.RemovingDuplicates", {
                    percent: formatNumber(Math.floor(cleaningPercent), i18n.language),
                  })}
                </Text>
              ) : (
                entry.totalGames > 0 && (
                  <Text size="xs" c="dimmed" className="wrap-anywhere">
                    {expectedGames > 0
                      ? t("Databases.Preparation.GamesOfTotal", {
                          games: formatNumber(entry.totalGames, i18n.language),
                          total: formatNumber(expectedGames, i18n.language),
                        })
                      : t("Files.GameCountSuffix", {
                          number: formatNumber(entry.totalGames, i18n.language),
                        })}
                    {entry.elapsedSeconds > 0
                      ? ` • ${t("Databases.Add.GamesPerSecond", { rate: formatDecimal(entry.totalGames / entry.elapsedSeconds, i18n.language) })}`
                      : ""}
                  </Text>
                )
              )}
              {entry.cancel && !indexing && (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  loading={entry.cancelPending}
                  disabled={entry.cancelPending}
                  aria-label={`${t("Common.Cancel")}: ${name}`}
                  onClick={() => void entry.cancel?.()}
                >
                  {t("Common.Cancel")}
                </Button>
              )}
            </Group>
            {(expectedGames > 0 || cleaning) && (
              <Progress
                size="xs"
                mx="xs"
                mb={6}
                animated={indexing}
                value={
                  indexing
                    ? 100
                    : cleaning
                      ? cleaningPercent
                      : Math.min(100, (entry.totalGames / expectedGames) * 100)
                }
                aria-label={heading}
              />
            )}
            <Divider />
          </Fragment>
        );
      })}
    </>
  );
}
