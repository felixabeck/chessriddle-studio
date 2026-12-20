import { Box, Group, RangeSlider, Text } from "@mantine/core";
import dayjs from "dayjs";
import { useTranslation } from "react-i18next";
import { PLOT_INSET_LEFT, PLOT_INSET_RIGHT } from "./PlotInsetsReporter";

/** A period from one local midnight to another, both days included. */
export type Period = { start: number; end: number };

const DAY_MS = 24 * 60 * 60 * 1000;
/** Arrow-key and drag steps across the whole timeline: a day each, or longer on a long timeline. */
const MAX_STEPS = 240;

interface TimeRangeSliderProps {
  /** The whole timeline, at least one day long. */
  timeline: Period;
  period: Period;
  onPeriodChange: (period: Period) => void;
  formatDate: (date: number) => string;
}

/** The chosen period on an evenly spaced timeline, with its first and last day below the track. */
const TimeRangeSlider = ({
  timeline,
  period,
  onPeriodChange,
  formatDate,
}: TimeRangeSliderProps) => {
  const { t } = useTranslation();
  // Days, not milliseconds: a day with a clock change has 23 or 25 hours.
  const dayOf = (date: number) => Math.round((date - timeline.start) / DAY_MS);
  const dateOf = (day: number) => dayjs(timeline.start).add(Math.round(day), "day").valueOf();
  const days = dayOf(timeline.end);
  return (
    // The track spans the width the chart above draws its curve in.
    <Box pt="xs" pl={`var(${PLOT_INSET_LEFT}, 4rem)`} pr={`var(${PLOT_INSET_RIGHT}, 1rem)`}>
      <RangeSlider
        // The handles' centres reach the ends of the box, which are the ends of the curve.
        px={0}
        label={null}
        thumbFromLabel={t("Common.StartDate")}
        thumbToLabel={t("Common.EndDate")}
        value={[dayOf(period.start), dayOf(period.end)]}
        onChange={([start, end]) => onPeriodChange({ start: dateOf(start), end: dateOf(end) })}
        min={0}
        max={days}
        step={Math.max(1, days / MAX_STEPS)}
        minRange={1}
      />
      <Group justify="space-between" mt="xs" data-period-dates>
        <Text size="sm">{formatDate(period.start)}</Text>
        <Text size="sm">{formatDate(period.end)}</Text>
      </Group>
    </Box>
  );
};

export default TimeRangeSlider;
