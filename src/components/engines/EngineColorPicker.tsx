import { ColorSwatch, Group, Radio } from "@mantine/core";
import type { TFunction } from "i18next";
import { Check } from "lucide-react";
import { useAtomValue } from "jotai";
import { useTranslation } from "react-i18next";
import { enginesAtom } from "@/state/atoms";
import type { Engine } from "@/utils/engines";
import {
  ENGINE_COLORS,
  type EngineColor,
  engineColorSchema,
  engineColorVar,
  resolveEngineColors,
} from "@/utils/engineColors";

function colorName(color: EngineColor, t: TFunction): string {
  switch (color) {
    case "blue":
      return t("Settings.Drawing.Blue");
    case "green":
      return t("Settings.Drawing.Green");
    case "yellow":
      return t("Settings.Drawing.Yellow");
    case "cyan":
      return t("Settings.Drawing.Cyan");
    case "pink":
      return t("Engines.Settings.ColorPink");
    case "orange":
      return t("Settings.Drawing.Orange");
  }
}

/** Picks the colour of an engine's stripe and of its arrows on the board. */
export function EngineColorPicker({
  engine,
  onChange,
}: {
  engine: Engine;
  onChange: (color: EngineColor) => void;
}) {
  const { t } = useTranslation();
  const engines = useAtomValue(enginesAtom);
  const value = engine.color ?? resolveEngineColors(engines ?? []).get(engine.id);

  return (
    <Radio.Group
      label={t("Settings.Drawing.Color")}
      description={t("Engines.Settings.ColorDescription")}
      value={value ?? null}
      onChange={(next) => onChange(engineColorSchema.parse(next))}
    >
      <Group gap="xs" mt="xs">
        {ENGINE_COLORS.map((color) => (
          <Radio.Card
            key={color}
            value={color}
            w="auto"
            p={4}
            radius="xl"
            aria-label={colorName(color, t)}
            data-tooltip={colorName(color, t)}
          >
            <ColorSwatch component="span" color={engineColorVar(color)} size="1.5rem">
              {value === color && <Check size="1rem" color="black" aria-hidden />}
            </ColorSwatch>
          </Radio.Card>
        ))}
      </Group>
    </Radio.Group>
  );
}
