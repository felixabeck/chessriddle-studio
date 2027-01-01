import { Select } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { PlayerTimeControl } from "@/utils/timeControl";
import filterClasses from "./StatisticsFilters.module.css";

/**
 * The Ratings panel's time control: one at a time, because the ratings of two time controls are
 * different scales and one curve shows one scale.
 */
const TimeControlSelector = ({
  options,
  timeControl,
  onTimeControlChange,
}: {
  options: { value: PlayerTimeControl; label: string }[];
  timeControl: PlayerTimeControl | null;
  onTimeControlChange: (value: PlayerTimeControl) => void;
}) => {
  const { t } = useTranslation();
  return (
    <Select
      classNames={{ dropdown: filterClasses.dropdown }}
      pt="lg"
      label={t("Board.Database.TimeControl")}
      value={timeControl}
      onChange={(value) => value && onTimeControlChange(value as PlayerTimeControl)}
      data={options}
      allowDeselect={false}
    />
  );
};

export default TimeControlSelector;
