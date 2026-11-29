import { useAtom } from "jotai";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { reportSettingsAtom } from "@/state/atoms";
import { isReportMarksMode } from "@/state/reportSettings";
import { reviewMarksOptions } from "./reviewMarksOptions";
import SettingsSelect from "./SettingsSelect";

/**
 * Wide enough for the longest option in every catalogue ("Only in games I have not annotated" and
 * its translations), which the default drop-down width cuts off. The row caps it on narrow windows.
 */
const CONTROL_WIDTH = "24rem";

/** Settings row control for the stored choice the report dialog edits too. */
export default function ReviewMarksSetting() {
  const { t } = useTranslation();
  const [reportSettings, setReportSettings] = useAtom(reportSettingsAtom);
  const data = useMemo(() => reviewMarksOptions(t), [t]);
  return (
    <SettingsSelect
      w={CONTROL_WIDTH}
      maw="100%"
      allowDeselect={false}
      data={data}
      value={reportSettings.marks}
      onChange={(value) => {
        if (isReportMarksMode(value))
          setReportSettings((current) => ({ ...current, marks: value }));
      }}
    />
  );
}
