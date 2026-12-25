import { Checkbox, Group, Select } from "@mantine/core";
import { useTranslation } from "react-i18next";
import type { OpponentTimeControl } from "@/bindings";
import { CheckboxRow } from "@/components/common/CheckboxRow";
import { fitSelectProps } from "@/components/common/fitSelectProps";
import {
  OPPONENT_PERIODS,
  OPPONENT_TIME_CONTROLS,
  type OpponentFilter,
} from "@/state/opponentLinks";
import {
  opponentPeriodOptions,
  opponentPeriodToValue,
  valueToOpponentPeriod,
} from "./opponentPeriod";

/**
 * The period and the time controls an opponent's online games are downloaded for. The last time
 * control stays ticked: a download without one has nothing to ask for.
 */
export function OpponentFilterControls({
  filter,
  onChange,
  disabled = false,
}: {
  filter: OpponentFilter;
  onChange: (filter: OpponentFilter) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const periodOptions = opponentPeriodOptions(OPPONENT_PERIODS, t);
  return (
    <Group gap="md" align="flex-start" wrap="wrap" data-opponent-filter>
      <Select
        size="xs"
        allowDeselect={false}
        label={t("Databases.OpeningTree.Since", { defaultValue: "Since" })}
        disabled={disabled}
        value={opponentPeriodToValue(filter.years)}
        onChange={(value) => {
          if (value == null) return;
          onChange({ ...filter, years: valueToOpponentPeriod(value, filter.years) });
        }}
        data={periodOptions}
        {...fitSelectProps(periodOptions)}
      />
      <Checkbox.Group
        label={t("Databases.Opponent.TimeControls", { defaultValue: "Time controls" })}
        value={filter.timeControls}
        onChange={(value) => {
          if (value.length === 0) return;
          onChange({ ...filter, timeControls: value as OpponentTimeControl[] });
        }}
      >
        <CheckboxRow mt={4}>
          {OPPONENT_TIME_CONTROLS.map((control) => (
            <CheckboxRow.Item
              key={control}
              value={control}
              disabled={disabled}
              label={
                control === "bullet"
                  ? t("TimeControl.Bullet")
                  : control === "blitz"
                    ? t("TimeControl.Blitz")
                    : control === "rapid"
                      ? t("TimeControl.Rapid")
                      : control === "classical"
                        ? t("TimeControl.Classical")
                        : t("TimeControl.Correspondence")
              }
            />
          ))}
        </CheckboxRow>
      </Checkbox.Group>
    </Group>
  );
}
