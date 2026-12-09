import { useTranslation } from "react-i18next";
import type { ProfileField } from "@/bindings";

/** Every field, the background first, in the order the store keeps them. */
export const PROFILE_FIELDS: readonly ProfileField[] = [
    "background",
    "style",
    "mentalGame",
    "timeManagement",
    "strengths",
    "weaknesses",
    "other",
];

/** The translated label of a profile field, on the Profile section and in the Coach's change lines. */
export function useProfileFieldLabel() {
    const { t } = useTranslation();
    return (field: ProfileField): string => {
        switch (field) {
            case "style":
                return t("Coach.Profile.Field.Style");
            case "mentalGame":
                return t("Coach.Profile.Field.MentalGame");
            case "timeManagement":
                return t("Coach.Profile.Field.TimeManagement");
            case "strengths":
                return t("Coach.Profile.Field.Strengths");
            case "weaknesses":
                return t("Coach.Profile.Field.Weaknesses");
            case "other":
                return t("Coach.Profile.Field.Other");
            case "background":
                return t("Coach.Profile.Field.Background");
        }
    };
}
