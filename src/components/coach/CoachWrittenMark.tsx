import { useTranslation } from "react-i18next";
import { AiChatIcon } from "@/components/common/iconCatalog";
import classes from "./CoachPage.module.css";

/**
 * The small Coach icon on what the Coach wrote and the player has not changed since (area 3):
 * a review answer or rating, a task, a date or a logged session. The same muted blue-grey as the
 * Coach's comments and variations in a game.
 */
export function CoachWrittenMark({ testId }: { testId?: string }) {
  const { t } = useTranslation();
  return (
    <span
      className={classes.coachWrittenMark}
      role="img"
      data-tooltip={t("Coach.Notebook.Badge.WrittenByCoach")}
      aria-label={t("Coach.Notebook.Badge.WrittenByCoach")}
      data-testid={testId}
    >
      <AiChatIcon aria-hidden />
    </span>
  );
}
