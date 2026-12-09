import { Progress, Text } from "@mantine/core";
import { useProgress } from "@/hooks/useProgress";
import { isBuildingSearchIndex, useSearchIndexText } from "./SearchIndexNotice";

/**
 * A running search's status line and bar, mounted only while that search runs. Until the search
 * reports a percentage, the bar fills and animates instead. While the search builds its
 * database's search index, the line says so instead of `label`.
 */
function DatabaseLoader({ progressId, label }: { progressId: string; label: string }) {
  const { progress, isActive, item } = useProgress(progressId);
  const indexText = useSearchIndexText();
  const indexing = isBuildingSearchIndex(item);
  const reported = isActive && !indexing && progress > 0;
  const text = indexing ? indexText : label;

  return (
    <>
      <Text role="status" aria-live="polite" size="sm" className="wrap-anywhere">
        {text}
        {reported ? ` ${Math.round(progress)}%` : ""}
      </Text>
      <Progress
        animated={!reported}
        value={reported ? progress : 100}
        size="xs"
        mt="xs"
        aria-label={text}
      />
    </>
  );
}

export default DatabaseLoader;
