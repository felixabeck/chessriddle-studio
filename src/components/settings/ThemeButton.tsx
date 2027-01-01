import { Box, Center, SegmentedControl, useMantineColorScheme } from "@mantine/core";
import { useContext } from "react";
import { useAtom } from "jotai";
import { Monitor, Moon, Sun, SunDim } from "lucide-react";
import { useTranslation } from "react-i18next";
import { themeVariantAtom } from "@/state/atoms";
import { type ThemeChoice, themeChoiceOf, themeChoiceParts } from "@/state/themeChoice";
import { SettingLabelContext } from "./SettingsLayout";

export default function ThemeButton() {
  const { t } = useTranslation();
  const label = useContext(SettingLabelContext);

  const { colorScheme, setColorScheme } = useMantineColorScheme();
  const [variant, setVariant] = useAtom(themeVariantAtom);
  const value = themeChoiceOf(colorScheme, variant);

  return (
    <Box style={{ overflowX: "auto", maxWidth: "100%" }}>
      <SegmentedControl
        aria-label={label}
        style={{ display: "flex", width: "max-content", marginInline: "auto" }}
        value={value}
        onChange={(next) => {
          const parts = themeChoiceParts(next as ThemeChoice);
          setColorScheme(parts.scheme);
          if (parts.variant) setVariant(parts.variant);
        }}
        data={[
          {
            value: "auto",
            label: (
              <Center>
                <Monitor size="1rem" strokeWidth={2} />
                <Box ml={10}>{t("Settings.Appearance.Theme.Auto")}</Box>
              </Center>
            ),
          },
          {
            value: "light",
            label: (
              <Center>
                <Sun size="1rem" strokeWidth={2} />
                <Box ml={10}>{t("Settings.Appearance.Theme.Light")}</Box>
              </Center>
            ),
          },
          {
            value: "dark",
            label: (
              <Center>
                <Moon size="1rem" strokeWidth={2} />
                <Box ml={10}>{t("Settings.Appearance.Theme.Dark")}</Box>
              </Center>
            ),
          },
          {
            value: "dim",
            label: (
              <Center>
                <SunDim size="1rem" strokeWidth={2} />
                <Box ml={10}>{t("Settings.Appearance.Theme.Dim")}</Box>
              </Center>
            ),
          },
        ]}
      />
    </Box>
  );
}
