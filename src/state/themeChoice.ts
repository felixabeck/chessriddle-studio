import type { MantineColorScheme } from "@mantine/core";
import { isDimActive, type ThemeVariant } from "@/state/atoms";

/** The one theme choice of Settings; Dim is stored as the dark scheme with a variant. */
export const THEME_CHOICES = ["auto", "light", "dark", "dim"] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

/** The choice a stored colour scheme and variant stand for. */
export function themeChoiceOf(scheme: MantineColorScheme, variant: ThemeVariant): ThemeChoice {
    return isDimActive(scheme, variant) ? "dim" : scheme;
}

/**
 * What a choice stores. Auto and Light name no variant: the stored one is kept on purpose and has
 * no effect outside Dark, as in ChessRiddle web.
 */
export function themeChoiceParts(choice: ThemeChoice): {
    scheme: MantineColorScheme;
    variant?: ThemeVariant;
} {
    switch (choice) {
        case "dim":
            return { scheme: "dark", variant: "dim" };
        case "dark":
            return { scheme: "dark", variant: "default" };
        default:
            return { scheme: choice };
    }
}
