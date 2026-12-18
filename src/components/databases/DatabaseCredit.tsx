import { Divider, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import ExternalLink from "@/components/common/ExternalLink";
import {
  catalogEntryForInstalledDatabase,
  combinedInstalledCredits,
  installedCatalogCredit,
  isCombinedCatalogEntry,
  useDefaultDatabases,
  type DatabaseCredit as Credit,
  type ManagedDatabaseInfo,
} from "@/utils/db";

/** `YYYY-MM` as the localized month and year, e.g. "June 2025". */
export function formatCreditRelease(release: string, locale: string): string {
  const [year, month] = release.split("-").map(Number);
  return new Intl.DateTimeFormat(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(Date.UTC(year, month - 1, 1));
}

function websiteLabel(url: string): string {
  return new URL(url).hostname.replace(/^www\./, "");
}

/**
 * The attribution a catalog database's licence asks for: author, source
 * website, licence with its deed (or the author's permission, while the author
 * names no licence), and which release Studio's copy was made from.
 */
export function DatabaseCredit({ credit }: { credit: Credit }) {
  const { t, i18n } = useTranslation();
  const converter = credit.convertedBy;

  return (
    <Stack gap={2} data-testid="database-credit">
      <Text size="xs" c="dimmed">
        {t("Databases.Credit.Author", { author: credit.author })}
        {" · "}
        <ExternalLink href={credit.website} inherit>
          {websiteLabel(credit.website)}
        </ExternalLink>
      </Text>
      <Text size="xs" c="dimmed">
        {credit.license ? (
          <>
            {t("Databases.Credit.License")}{" "}
            <ExternalLink href={credit.license.url} inherit>
              {credit.license.name}
            </ExternalLink>
          </>
        ) : (
          t("Databases.Credit.Permission")
        )}
      </Text>
      {(credit.release || converter) && (
        <Text size="xs" c="dimmed">
          {credit.release && converter
            ? credit.cleaned
              ? t("Databases.Credit.ReleaseConvertedCleaned", {
                  release: formatCreditRelease(credit.release, i18n.language),
                  converter,
                })
              : t("Databases.Credit.ReleaseConverted", {
                  release: formatCreditRelease(credit.release, i18n.language),
                  converter,
                })
            : credit.release
              ? t("Databases.Credit.Release", {
                  release: formatCreditRelease(credit.release, i18n.language),
                })
              : credit.cleaned
                ? t("Databases.Credit.ConvertedCleaned", { converter })
                : t("Databases.Credit.Converted", { converter })}
        </Text>
      )}
    </Stack>
  );
}

/**
 * The credits of a database Studio builds from other catalog databases: each
 * source's credit under its title, then the line saying where it was built.
 */
export function CombinedDatabaseCredit({
  credits,
}: {
  credits: readonly { title: string; credit: Credit }[];
}) {
  const { t } = useTranslation();
  return (
    <Stack gap={6} data-testid="combined-database-credit">
      {credits.map(({ title, credit }) => (
        <Stack key={title} gap={0}>
          <Text size="xs" fw={600} c="dimmed">
            {title}
          </Text>
          <DatabaseCredit credit={credit} />
        </Stack>
      ))}
      <Text size="xs" c="dimmed">
        {t("Databases.Credit.BuiltLocally")}
      </Text>
    </Stack>
  );
}

/**
 * The credit of the catalog entry an installed database was downloaded from;
 * nothing for databases the user imported or a catalog that fails verification.
 * A copy of another release than the catalog offers keeps author, website and
 * licence only.
 */
export function InstalledDatabaseCredit({
  database,
}: {
  database: Pick<ManagedDatabaseInfo, "filename" | "collection"> & {
    catalog_release?: string | null;
    catalog_sources?: Partial<Record<string, string>> | null;
  };
}) {
  const { t } = useTranslation();
  const { defaultDatabases } = useDefaultDatabases(!database.collection);
  const entry = defaultDatabases
    ? catalogEntryForInstalledDatabase(defaultDatabases, database)
    : undefined;
  if (entry && defaultDatabases && isCombinedCatalogEntry(entry)) {
    return (
      <>
        <Divider variant="dashed" label={t("Databases.Credit.Source")} />
        <CombinedDatabaseCredit
          credits={combinedInstalledCredits(defaultDatabases, entry, database.catalog_sources)}
        />
      </>
    );
  }
  const catalogCredit = entry && !isCombinedCatalogEntry(entry) ? entry.credit : undefined;
  if (!catalogCredit) return null;
  const credit = installedCatalogCredit(catalogCredit, database.catalog_release);
  return (
    <>
      <Divider variant="dashed" label={t("Databases.Credit.Source")} />
      <DatabaseCredit credit={credit} />
    </>
  );
}
