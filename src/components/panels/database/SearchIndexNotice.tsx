import { Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { ProgressItem } from "@/bindings";
import { useProgress } from "@/hooks/useProgress";

/** Whether a running search is building its database's search index before it can search. */
export function isBuildingSearchIndex(item: ProgressItem | null) {
  return item !== null && !item.finished && item.phase === "searchIndex";
}

/** The sentence shown while a search waits for its database's search index (f-20261209-05). */
export function useSearchIndexText() {
  const { t } = useTranslation();
  return t("Databases.SearchIndex.Preparing", {
    defaultValue:
      "Preparing the search index for this database. This happens after an update or a change to the database and can take a minute for a large database.",
  });
}

/** Says why a search waits while it builds the search index; renders nothing otherwise. */
function SearchIndexNotice({ progressId }: { progressId: string | null }) {
  const { item } = useProgress(progressId);
  const text = useSearchIndexText();
  if (!isBuildingSearchIndex(item)) return null;
  return (
    <Text role="status" aria-live="polite" size="sm" c="dimmed" className="wrap-anywhere">
      {text}
    </Text>
  );
}

export default SearchIndexNotice;
