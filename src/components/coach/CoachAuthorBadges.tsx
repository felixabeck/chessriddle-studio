import { Badge } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { NotebookEntryWriter } from "@/bindings";

/**
 * The marks of what the Coach wrote (step 21; area 1 for game notes): "Written by Coach" on an
 * item the Coach wrote, "Changed by Coach" on an item of the player's the Coach changed and the
 * player has not saved over since. `testIdPrefix` and `id` name the badges for tests.
 */
export function CoachAuthorBadges({
  writer,
  coachChanged,
  testIdPrefix,
  id,
}: {
  writer: NotebookEntryWriter;
  coachChanged: boolean;
  testIdPrefix: string;
  id: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      {writer === "coach" && (
        <Badge
          size="sm"
          variant="light"
          color="primary"
          data-testid={`${testIdPrefix}-coach-badge-${id}`}
        >
          {t("Coach.Notebook.Badge.WrittenByCoach")}
        </Badge>
      )}
      {coachChanged && (
        <Badge
          size="sm"
          variant="light"
          color="primary"
          data-testid={`${testIdPrefix}-coach-changed-badge-${id}`}
        >
          {t("Coach.Notebook.Badge.ChangedByCoach")}
        </Badge>
      )}
    </>
  );
}
