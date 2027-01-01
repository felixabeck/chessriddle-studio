import { Box, Center, SegmentedControl, useMantineColorScheme } from "@mantine/core";
import { useContext } from "react";
import { useAtom } from "jotai";
import { type LucideIcon, Monitor, Moon, Sun, SunDim } from "lucide-react";
import { useTranslation } from "react-i18next";
import { themeVariantAtom } from "@/state/atoms";
import { type ThemeChoice, themeChoiceOf, themeChoiceParts } from "@/state/themeChoice";
import { SettingLabelContext } from "./SettingsLayout";
import { themeOptions } from "./settingsOptions";

const THEME_ICONS: Record<ThemeChoice, LucideIcon> = {
  auto: Monitor,
  light: Sun,
  dark: Moon,
  dim: SunDim,
};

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
        data={themeOptions(t).map(({ value: choice, label: name }) => {
          const Icon = THEME_ICONS[choice];
          return {
            value: choice,
            label: (
              <Center>
                <Icon size="1rem" strokeWidth={2} />
                <Box ml={10}>{name}</Box>
              </Center>
            ),
          };
        })}
      />
    </Box>
  );
}
