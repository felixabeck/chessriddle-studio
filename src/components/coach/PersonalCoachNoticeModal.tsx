import { useTranslation } from "react-i18next";
import { AiNoticeModal } from "@/components/panels/coach/AiNoticeModal";

/**
 * First-use disclosure dialog for turning on the personal coach for a connection (C1).
 * Names every kind of data sent to the provider and states that the Coach writes undoable notes.
 */
export function PersonalCoachNoticeModal({
  provider,
  onCancel,
  onAccept,
}: {
  provider: string;
  onCancel: () => void;
  onAccept: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AiNoticeModal
      title={t("PersonalCoach.Notice.Title")}
      body={t("PersonalCoach.Notice.Body", { provider })}
      acceptLabel={t("PersonalCoach.Notice.Accept")}
      onCancel={onCancel}
      onAccept={onAccept}
    />
  );
}
