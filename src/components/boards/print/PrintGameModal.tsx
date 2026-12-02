import { Button, Checkbox, Group, Stack } from "@mantine/core";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";

/** The Print step: whether to include the saved evaluations, then the platform print dialog. */
export default function PrintGameModal({
  opened,
  printing,
  includeEvaluations,
  hasEvaluations,
  onIncludeEvaluationsChange,
  onPrint,
  onClose,
}: {
  opened: boolean;
  /** A print is being prepared or handed to the platform; the dialog cannot be dismissed. */
  printing: boolean;
  includeEvaluations: boolean;
  /** Whether any move of the game carries a saved evaluation. */
  hasEvaluations: boolean;
  onIncludeEvaluationsChange: (include: boolean) => void;
  onPrint: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      pending={printing}
      title={t("Print.Title")}
      size="sm"
    >
      <Stack gap="md">
        <Checkbox
          label={t("Print.IncludeEvaluations")}
          description={hasEvaluations ? undefined : t("Print.NoEvaluations")}
          checked={hasEvaluations && includeEvaluations}
          disabled={!hasEvaluations || printing}
          onChange={(event) => onIncludeEvaluationsChange(event.currentTarget.checked)}
        />
        <Group justify="flex-end" gap="sm">
          <Button variant="default" onClick={onClose} disabled={printing}>
            {t("Common.Cancel")}
          </Button>
          <Button onClick={onPrint} loading={printing} data-autofocus>
            {t("Print.Print")}
          </Button>
        </Group>
      </Stack>
    </AppModal>
  );
}
