import { Button, Checkbox, Group, SegmentedControl, Stack, Switch, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import AppModal from "@/components/common/AppModal";
import { PRINT_SIZES, type PrintLayout, type PrintSize } from "@/state/printLayout";
import type { PrintSnapshot } from "./PrintDocument";
import { PrintPreview } from "./PrintPreview";

/** One labelled option row: the label on the left, its control on the right. */
function OptionRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Group justify="space-between" wrap="nowrap" gap="sm">
      <Text size="sm">{label}</Text>
      {children}
    </Group>
  );
}

/**
 * The Print step: a preview of the printed pages beside the layout options and whether to include
 * the saved evaluations, then the platform print dialog.
 */
export default function PrintGameModal({
  opened,
  printing,
  includeEvaluations,
  hasEvaluations,
  onIncludeEvaluationsChange,
  layout,
  onLayoutChange,
  preview,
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
  layout: PrintLayout;
  onLayoutChange: (layout: PrintLayout) => void;
  /** What the preview shows: the game now, with the current options. */
  preview: PrintSnapshot;
  onPrint: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const change = (patch: Partial<PrintLayout>) => onLayoutChange({ ...layout, ...patch });
  const sizeLabels: Record<PrintSize, string> = {
    small: t("Print.Size.Small"),
    medium: t("Print.Size.Medium"),
    large: t("Print.Size.Large"),
  };
  const sizes = PRINT_SIZES.map((size) => ({ value: size, label: sizeLabels[size] }));
  return (
    <AppModal
      opened={opened}
      onClose={onClose}
      pending={printing}
      title={t("Print.Title")}
      size="56rem"
    >
      <Stack gap="md">
        <Group align="flex-start" gap="lg" wrap="nowrap">
          <PrintPreview snapshot={preview} />
          <Stack gap="sm" w="17rem" style={{ flex: "none" }}>
            <OptionRow label={t("Print.Columns")}>
              <SegmentedControl
                size="xs"
                aria-label={t("Print.Columns")}
                value={String(layout.columns)}
                onChange={(value) => change({ columns: value === "1" ? 1 : 2 })}
                data={[
                  { value: "1", label: "1" },
                  { value: "2", label: "2" },
                ]}
                disabled={printing}
              />
            </OptionRow>
            <OptionRow label={t("Print.TextSize")}>
              <SegmentedControl
                size="xs"
                aria-label={t("Print.TextSize")}
                value={layout.textSize}
                onChange={(value) => change({ textSize: value as PrintSize })}
                data={sizes}
                disabled={printing}
              />
            </OptionRow>
            <Switch
              label={t("Print.Variations")}
              checked={layout.variations}
              onChange={(event) => change({ variations: event.currentTarget.checked })}
              disabled={printing}
            />
            <Switch
              label={t("Print.Diagrams")}
              description={t("Print.DiagramsHint")}
              checked={layout.diagrams}
              onChange={(event) => change({ diagrams: event.currentTarget.checked })}
              disabled={printing}
            />
            <OptionRow label={t("Print.BoardSize")}>
              <SegmentedControl
                size="xs"
                aria-label={t("Print.BoardSize")}
                value={layout.boardSize}
                onChange={(value) => change({ boardSize: value as PrintSize })}
                data={sizes}
                disabled={printing || !layout.diagrams}
              />
            </OptionRow>
            <Switch
              label={t("Print.PageNumbers")}
              description={t("Print.PageNumbersHint")}
              checked={layout.pageNumbers}
              onChange={(event) => change({ pageNumbers: event.currentTarget.checked })}
              disabled={printing}
            />
            <Checkbox
              label={t("Print.IncludeEvaluations")}
              description={hasEvaluations ? undefined : t("Print.NoEvaluations")}
              checked={hasEvaluations && includeEvaluations}
              disabled={!hasEvaluations || printing}
              onChange={(event) => onIncludeEvaluationsChange(event.currentTarget.checked)}
            />
          </Stack>
        </Group>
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
