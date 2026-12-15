import { Divider, Group, SegmentedControl, Slider, Text } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { EngineOption } from "@/bindings";
import {
  engineStrengthRange,
  readEngineStrength,
  withEngineStrength,
  type EngineStrength,
} from "@/components/engines/engineStrength";
import { useEngineConfig } from "@/components/engines/useEngineConfig";
import type { LocalEngine } from "@/utils/engines";

const ELO_STEP = 10;

/**
 * Full strength or a target rating for an engine opponent, through the standard UCI strength
 * options. An engine that always plays at a rating shows only the rating, one without a rating
 * option shows nothing.
 */
export function EngineStrengthInput({
  engine,
  settings,
  updateSettings,
}: {
  engine: LocalEngine;
  /** The option values this game starts the engine with. */
  settings: readonly EngineOption[];
  /** Applies a change to the player's current option values, not to the rendered ones. */
  updateSettings: (update: (prev: readonly EngineOption[]) => EngineOption[]) => void;
}) {
  const { t } = useTranslation();
  const { data: config } = useEngineConfig(engine);
  // The rating last chosen on the slider. It stays shown while the player's settings are saved,
  // so quick key presses build on it instead of on the value stored before them. The parent keys
  // this component by engine, and switching the limit clears it.
  const [chosenElo, setChosenElo] = useState<number | null>(null);
  const range = engineStrengthRange(config);
  if (!range) return null;
  const strength = readEngineStrength(settings, range);
  const shownElo = chosenElo ?? strength.elo;
  const write = (change: (current: EngineStrength) => EngineStrength) =>
    updateSettings((prev) =>
      withEngineStrength(prev, range, change(readEngineStrength(prev, range))),
    );

  return (
    <>
      <Divider variant="dashed" label={t("Board.Opponent.Strength")} />
      {range.limitName !== null && (
        <SegmentedControl
          aria-label={t("Board.Opponent.Strength")}
          data={[
            { value: "full", label: t("Board.Opponent.FullStrength") },
            { value: "limited", label: t("Board.Opponent.LimitedStrength") },
          ]}
          value={strength.limited ? "limited" : "full"}
          onChange={(value) => {
            setChosenElo(null);
            write((current) => ({ ...current, limited: value === "limited" }));
          }}
        />
      )}
      {strength.limited && (
        <Group wrap="nowrap">
          <Slider
            flex={1}
            min={range.min}
            max={range.max}
            step={ELO_STEP}
            value={shownElo}
            onChange={setChosenElo}
            onChangeEnd={(elo) => {
              setChosenElo(elo);
              write(() => ({ limited: true, elo }));
            }}
            label={null}
            thumbLabel={t("Engines.Options.UCI_Elo.Label")}
          />
          <Text size="sm" fw="bold" miw="7rem" ta="right">
            {t("Board.Opponent.StrengthElo", { elo: shownElo })}
          </Text>
        </Group>
      )}
    </>
  );
}
