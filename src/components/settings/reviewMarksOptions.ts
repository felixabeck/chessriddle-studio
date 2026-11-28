import type { ReportMarksMode } from "@/state/reportSettings";

type Translator = (key: string) => string;

/**
 * The three choices, in the order Settings and the report dialog both list them. Kept apart from
 * the Settings control so the report dialog does not pull the Settings page into the board route.
 */
export function reviewMarksOptions(t: Translator): { value: ReportMarksMode; label: string }[] {
    return [
        { value: "unmarked", label: t("Settings.ReviewMarks.Unmarked") },
        { value: "all", label: t("Settings.ReviewMarks.All") },
        { value: "none", label: t("Settings.ReviewMarks.None") },
    ];
}
