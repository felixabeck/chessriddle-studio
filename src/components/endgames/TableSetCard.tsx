import { Alert, Group, Loader, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import useSWRImmutable from "swr/immutable";
import { tauri } from "@/platform/tauri";
import { formatBytes } from "@/utils/format";
import { CatalogVerificationError } from "@/utils/signedCatalog";
import CatalogDownloadCard from "@/components/common/CatalogDownloadCard";
import { getTableSetCatalog, tableSetFileName, tableSetProgressId } from "./tableSetCatalog";

/**
 * The download card of a table set a family needs and that is not installed: the signed
 * catalog's entry, downloaded once into the app-owned endgame-tables directory.
 */
export default function TableSetCard({
  tableSet,
  onInstalled,
}: {
  tableSet: string;
  onInstalled: () => Promise<unknown>;
}) {
  const { t, i18n } = useTranslation();
  const { data: catalog, error } = useSWRImmutable("endgame_table_sets", getTableSetCatalog);
  const entry = catalog?.find((candidate) => candidate.id === tableSet);

  if (error || (catalog && !entry)) {
    return (
      <Alert color="warning" role="alert" data-endgame-table-set-error>
        {t(
          error instanceof CatalogVerificationError
            ? "Endgames.TableSet.CatalogUnverified"
            : "Endgames.TableSet.CatalogUnavailable",
        )}
      </Alert>
    );
  }
  if (!entry) {
    return (
      <Group role="status" gap="xs">
        <Loader size="sm" />
        <Text>{t("Endgames.Loading")}</Text>
      </Group>
    );
  }
  return (
    <div data-endgame-table-set={tableSet} ref={reveal}>
      <CatalogDownloadCard
        item={{
          title: t("Endgames.TableSet.Title"),
          description: t("Endgames.TableSet.Description"),
          downloadLink: entry.downloadLink,
          sha256: entry.sha256,
          signature: entry.signature,
        }}
        kindLabel={t("Endgames.TableSet.Kind")}
        stats={[{ label: t("Common.Size"), value: formatBytes(entry.size, i18n.language) }]}
        credit={
          <Text size="xs" c="dimmed">
            {t("Endgames.TableSet.Credit")}
          </Text>
        }
        progressId={tableSetProgressId(entry.id)}
        initInstalled={false}
        resolveDestination={() => tauri.issueEndgameTableDownloadDestination()}
        leaf={tableSetFileName(entry.id)}
        onInstalled={onInstalled}
        errorDomain="tableSet"
      />
    </div>
  );
}

/** The card is the one thing to act on: on a short window it scrolls into the panel's view. */
function reveal(node: HTMLDivElement | null) {
  node?.scrollIntoView?.({ block: "nearest" });
}
