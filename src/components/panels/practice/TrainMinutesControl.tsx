import { SegmentedControl } from "@mantine/core";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { PRACTICE_TRAIN_MINUTES, type PracticeTrainMinutes } from "@/state/atoms";

export default function TrainMinutesControl({
  value,
  onChange,
  fullWidth,
  disabled,
  ariaLabel,
}: {
  value: PracticeTrainMinutes;
  onChange: (minutes: PracticeTrainMinutes) => void;
  fullWidth?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
}) {
  const { t } = useTranslation();
  const data = useMemo(
    () =>
      PRACTICE_TRAIN_MINUTES.map((minutes) => ({
        value: String(minutes),
        label: t("Home.TrainOpenings.Minutes", { minutes }),
      })),
    [t],
  );

  return (
    <SegmentedControl
      fullWidth={fullWidth}
      size="xs"
      aria-label={ariaLabel}
      disabled={disabled}
      value={String(value)}
      onChange={(next) => onChange(Number(next) as PracticeTrainMinutes)}
      data={data}
    />
  );
}
