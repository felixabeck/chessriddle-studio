import { type MantineThemeOverride, MantineThemeProvider } from "@mantine/core";
import { useAtomValue } from "jotai";
import { type ReactNode, useMemo } from "react";
import { secondWindowViewAtom } from "@/state/secondWindow";

/** Around what the second window shows: its menus, hints and dialogs open in that window. */
export default function SecondWindowScope({ children }: { children: ReactNode }) {
  const portalRoot = useAtomValue(secondWindowViewAtom)?.portalRoot;
  const theme = useMemo<MantineThemeOverride>(
    () => ({ components: { Portal: { defaultProps: { target: portalRoot } } } }),
    [portalRoot],
  );
  return (
    <MantineThemeProvider inherit theme={theme}>
      {children}
    </MantineThemeProvider>
  );
}
