import { Tabs } from "@mantine/core";
import { useTranslation } from "react-i18next";

export enum DateRange {
  SevenDays = "7d",
  ThirtyDays = "30d",
  NinetyDays = "90d",
  OneYear = "1y",
  FiveYears = "5y",
  TenYears = "10y",
  AllTime = "all",
}

/** For online accounts, which collect games every day. */
export const ONLINE_DATE_RANGES: readonly DateRange[] = [
  DateRange.SevenDays,
  DateRange.ThirtyDays,
  DateRange.NinetyDays,
  DateRange.OneYear,
  DateRange.AllTime,
];

/** For official ratings, published once a month, and the tournament games beside them. */
export const OFFICIAL_DATE_RANGES: readonly DateRange[] = [
  DateRange.OneYear,
  DateRange.FiveYears,
  DateRange.TenYears,
  DateRange.AllTime,
];

interface DateRangeTabsProps {
  ranges: readonly DateRange[];
  /** The range shown as chosen; `null` while a period of its own is chosen on the slider. */
  timeRange: DateRange | null;
  onTimeRangeChange: (value: DateRange) => void;
}

const DateRangeTabs = ({ ranges, timeRange, onTimeRangeChange }: DateRangeTabsProps) => {
  const { t } = useTranslation();
  const labels: Record<DateRange, string> = {
    [DateRange.SevenDays]: t("Home.Personal.DateRange.Days", { count: 7 }),
    [DateRange.ThirtyDays]: t("Home.Personal.DateRange.Days", { count: 30 }),
    [DateRange.NinetyDays]: t("Home.Personal.DateRange.Days", { count: 90 }),
    [DateRange.OneYear]: t("Home.Personal.DateRange.OneYear"),
    [DateRange.FiveYears]: t("Home.Personal.DateRange.Years", { count: 5 }),
    [DateRange.TenYears]: t("Home.Personal.DateRange.Years", { count: 10 }),
    [DateRange.AllTime]: t("Home.Personal.DateRange.AllTime"),
  };
  return (
    <Tabs
      value={timeRange}
      onChange={(value) => {
        const range = ranges.find((offered) => offered === value);
        if (range) onTimeRangeChange(range);
      }}
    >
      <Tabs.List
        style={{
          display: "flex",
          justifyContent: "center",
          width: "100%",
        }}
      >
        {ranges.map((range) => (
          <Tabs.Tab key={range} value={range}>
            {labels[range]}
          </Tabs.Tab>
        ))}
      </Tabs.List>
    </Tabs>
  );
};

export default DateRangeTabs;
