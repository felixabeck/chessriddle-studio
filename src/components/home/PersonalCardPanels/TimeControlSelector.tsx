import { Select } from "@mantine/core";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { PlayerTimeControl } from "@/utils/timeControl";
import filterClasses from "./StatisticsFilters.module.css";
import { timeControlOptions } from "./timeControlOptions";

const DEFAULT_TIME_CONTROL: PlayerTimeControl = "rapid";

interface TimeControlSelectorProps {
  onTimeControlChange: (value: PlayerTimeControl) => void;
  website: string | null;
  offerNotStated: boolean;
  /** The category selected first instead of the default. */
  initialTimeControl?: PlayerTimeControl;
}

/**
 * The Ratings panel's time control: one at a time, because the ratings of two time controls are
 * different scales and one curve shows one scale.
 */
const TimeControlSelector = ({
  onTimeControlChange,
  website,
  offerNotStated,
  initialTimeControl,
}: TimeControlSelectorProps) => {
  const { t } = useTranslation();
  const timeControls = useMemo(
    () => timeControlOptions(website, offerNotStated, t),
    [offerNotStated, t, website],
  );
  const [timeControl, setTimeControl] = useState(initialTimeControl ?? DEFAULT_TIME_CONTROL);

  useEffect(() => {
    onTimeControlChange(timeControl);
  }, [onTimeControlChange, timeControl]);

  useEffect(() => {
    if (!timeControls.some((control) => control.value === timeControl)) {
      setTimeControl(DEFAULT_TIME_CONTROL);
    }
  }, [timeControl, timeControls]);

  return (
    <Select
      classNames={{ dropdown: filterClasses.dropdown }}
      pt="lg"
      label={t("Board.Database.TimeControl")}
      value={timeControl}
      onChange={(value) => value && setTimeControl(value as PlayerTimeControl)}
      data={timeControls}
      allowDeselect={false}
    />
  );
};

export default TimeControlSelector;
