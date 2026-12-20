import { useTranslation } from "react-i18next";
import SettingsMultiSelect from "@/components/settings/SettingsMultiSelect";
import filterClasses from "./StatisticsFilters.module.css";
import type { useTimeControlFilter } from "./useTimeControlFilter";

/** The Time control filter of the Overview and Openings panels: any combination. */
export default function TimeControlFilter({
  options,
  selected,
  setSelected,
}: ReturnType<typeof useTimeControlFilter>) {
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
    />
  );
}
