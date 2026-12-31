import { formatBytes, formatNumber } from "@/utils/format";
import { useTranslation } from "react-i18next";
import type { FileVersion } from "@/bindings";

/** What one version holds, as every list of versions says it. */
export function VersionDetails({
  version,
  repertoire,
}: {
  version: FileVersion;
  /** A repertoire's games are called chapters. */
  repertoire: boolean;
}) {
  const { t } = useTranslation();
  return (
    <>
      {t("VersionHistory.Details", {
        defaultValue: "Games: {{games}} · {{size}}",
        games: formatNumber(version.gameCount),
        size: formatBytes(version.size),
        context: repertoire ? "chapter" : undefined,
      })}
      {version.hasPractice
        ? ` · ${t("VersionHistory.WithPractice", { defaultValue: "with practice progress" })}`
        : ""}
    </>
  );
}
