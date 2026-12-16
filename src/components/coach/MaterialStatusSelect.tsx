import { Select, type SelectProps } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { TrainingMaterialStatus } from "@/bindings";
import { MATERIAL_STATUSES } from "@/utils/coach/materialGroups";

/** The player's words for a material's status. */
export function useMaterialStatusLabel(): (status: TrainingMaterialStatus) => string {
  const { t } = useTranslation();
  return (status) => {
    switch (status) {
      case "active":
        return t("Coach.Training.MaterialStatus.Active");
      case "library":
        return t("Coach.Training.MaterialStatus.Library");
      case "completed":
        return t("Coach.Training.MaterialStatus.Completed");
    }
  };
}

const NO_STATUS = "none";

/** Sets or clears a material's status; used on its card and in its dialog. */
export function MaterialStatusSelect({
  value,
  onChange,
  ...props
}: Omit<SelectProps, "value" | "onChange" | "data"> & {
  value: TrainingMaterialStatus | null;
  onChange: (status: TrainingMaterialStatus | null) => void;
}) {
  const { t } = useTranslation();
  const statusLabel = useMaterialStatusLabel();
  return (
    <Select
      data={[
        ...MATERIAL_STATUSES.map((status) => ({ value: status, label: statusLabel(status) })),
        { value: NO_STATUS, label: t("Coach.Training.MaterialStatus.None") },
      ]}
      value={value ?? NO_STATUS}
      onChange={(next) => onChange(MATERIAL_STATUSES.find((status) => status === next) ?? null)}
      allowDeselect={false}
      {...props}
    />
  );
}
