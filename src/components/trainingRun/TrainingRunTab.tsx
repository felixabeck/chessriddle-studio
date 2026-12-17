import { Portal } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { RetryableLazyPanel } from "@/components/common/PanelErrorBoundary";

// The session player loads only when its tab opens.
const loadTrainingRun = () => import("./TrainingRun");

export default function TrainingRunTab({ id }: { id: string }) {
  const { t } = useTranslation();
  // The view fills the board layout through its own portals; only a failed load shows here.
  return (
    <Portal target="#topRight">
      <RetryableLazyPanel
        key={id}
        load={loadTrainingRun}
        panelProps={{ id }}
        operation="training-session-load"
        logLabel="Training session failed to load"
        loadFailedText={t("TrainingRun.LoadFailed")}
        retryLabel={t("Common.Retry")}
      />
    </Portal>
  );
}
