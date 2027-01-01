import { type MantineThemeOverride, MantineThemeProvider, useMantineTheme } from "@mantine/core";
import { useAtomValue } from "jotai";
import { type ReactNode, useMemo } from "react";
import { secondWindowViewAtom } from "@/state/secondWindow";

/**
 * Around what the second window shows: its menus, hints and dialogs open in that window. A dialog
 * of a panel there has a second scope inside the panel's.
 */
export default function SecondWindowScope({ children }: { children: ReactNode }) {
  const portalRoot = useAtomValue(secondWindowViewAtom)?.portalRoot;
  const inherited: unknown = useMantineTheme().components.Portal?.defaultProps?.target;
  const theme = useMemo<MantineThemeOverride>(
    // Mantine would merge the same element with itself, property by property, into a plain object.
    () =>
      inherited === portalRoot
        ? {}
        : { components: { Portal: { defaultProps: { target: portalRoot } } } },
    [inherited, portalRoot],
  );
  return (
    <MantineThemeProvider inherit theme={theme}>
      {children}
    </MantineThemeProvider>
  );
}
