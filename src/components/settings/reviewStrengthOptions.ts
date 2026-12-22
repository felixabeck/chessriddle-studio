import type { BackgroundReviewStrength } from "@/state/backgroundReviewSettings";

/** The choices for the strength of automatic reviews: Settings and the Coach page offer the same. */
export function reviewStrengthOptions(
    t: (key: string) => string,
): { value: BackgroundReviewStrength; label: string }[] {
    return [
        { value: "quick", label: t("Settings.BackgroundReview.Strength.Quick") },
        { value: "own", label: t("Settings.BackgroundReview.Strength.Own") },
    ];
}
