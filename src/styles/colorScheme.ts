import { localStorageColorSchemeManager, type MantineColorScheme } from "@mantine/core";

/** The colour scheme until the player chooses one. */
export const DEFAULT_COLOR_SCHEME: MantineColorScheme = "dark";

/** Where Mantine keeps the chosen colour scheme; it is no atom of the app's. */
export const colorSchemeManager = localStorageColorSchemeManager({ key: "mantine-color-scheme" });

/** The colour scheme as it is stored now. */
export function storedColorScheme(): MantineColorScheme {
    return colorSchemeManager.get(DEFAULT_COLOR_SCHEME);
}
