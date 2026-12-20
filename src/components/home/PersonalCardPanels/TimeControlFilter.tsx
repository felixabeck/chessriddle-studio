import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import SettingsMultiSelect from "@/components/settings/SettingsMultiSelect";
import filterClasses from "./StatisticsFilters.module.css";
import type { useTimeControlFilter } from "./useTimeControlFilter";

type Layout = Pick<
  ComponentProps<typeof SettingsMultiSelect>,
  "pt" | "size" | "className" | "styles" | "comboboxProps"
>;

/**
 * The Time control filter of a player's card: any combination. It is laid out for the Overview
 * and Openings panels' filter row unless told otherwise.
 */
export default function TimeControlFilter({
  options,
  selected,
  setSelected,
  ...layout
}: ReturnType<typeof useTimeControlFilter> & Layout) {
  const { t } = useTranslation();
  return (
    <SettingsMultiSelect
      pt="lg"
      label={t("Board.Database.TimeControl")}
      allLabel={t("Board.Database.Local.Result.Any")}
      options={options}
      value={selected}
      onChange={setSelected}
      dropdownClassName={filterClasses.dropdown}
      {...layout}
    />
  );
}
