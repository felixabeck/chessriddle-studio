import { Group, Input, Select, Stack } from "@mantine/core";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { match } from "ts-pattern";
import type { GoMode } from "@/bindings";
import { MAX_GO_NODES, MAX_GO_TIME_OR_DEPTH } from "@/utils/engines";
import DraftNumberInput from "./DraftNumberInput";
import { displayedGoKind } from "./searchLimitHelp";
import TimeInput, { type TimeType } from "./TimeInput";

// Native GoMode::validate rejects a zero limit.
const MIN_LIMIT = 1;

function limit(value: number, max: number): number {
  return Math.min(max, Math.max(MIN_LIMIT, Math.trunc(value)));
}

function GoModeInput({
  goMode,
  setGoMode,
  gameMode,
  timeDefault = 8000,
  timeUnit,
  help,
}: {
  goMode: GoMode | null;
  setGoMode: (v: GoMode) => void;
  gameMode?: boolean;
  timeDefault?: number;
  /** The unit a Time limit is first shown in; milliseconds when omitted. */
  timeUnit?: TimeType;
  /** What the shown limit means in this place, read under the row. */
  help?: ReactNode;
}) {
  const { t } = useTranslation();

  // A game limit is spent before each move, so it reads as thinking time rather than repeating
  // the "Time" of the clock settings around it.
  const timeLabel = gameMode ? t("GoMode.ThinkingTime") : t("GoMode.Time");
  const timeTypes = ["Time", "Depth", "Nodes"];
  if (!gameMode) {
    timeTypes.push("Infinite");
  }

  const row = (
    <Group wrap="nowrap">
      <Select
        aria-label={t("GoMode.Limit")}
        allowDeselect={false}
        data={timeTypes.map((v) => ({
          value: v,
          label: v === "Time" ? timeLabel : t(`GoMode.${v}`),
        }))}
        value={displayedGoKind(goMode, gameMode)}
        onChange={(v) => {
          const newGo = match<string | null, GoMode>(v)
            .with("Depth", () => ({ t: "Depth", c: 20 }))
            .with("Nodes", () => ({ t: "Nodes", c: 1000000 }))
            .with("Time", () => ({ t: "Time", c: timeDefault }))
            .otherwise(() => ({ t: "Infinite" }));

          setGoMode(newGo);
        }}
      />
      {match(goMode || { t: "Infinite" })
        .with({ t: "Depth" }, (v) => (
          <DraftNumberInput
            key="Depth"
            aria-label={t("GoMode.Depth")}
            min={1}
            max={MAX_GO_TIME_OR_DEPTH}
            allowDecimal={false}
            value={v.c}
            onChange={(v) => {
              if (typeof v === "number")
                setGoMode({ t: "Depth", c: limit(v, MAX_GO_TIME_OR_DEPTH) });
            }}
          />
        ))
        .with({ t: "Nodes" }, (v) => (
          <DraftNumberInput
            key="Nodes"
            aria-label={t("GoMode.Nodes")}
            min={1}
            max={MAX_GO_NODES}
            allowDecimal={false}
            value={v.c}
            onChange={(v) => {
              if (typeof v === "number") setGoMode({ t: "Nodes", c: limit(v, MAX_GO_NODES) });
            }}
          />
        ))
        .with({ t: "Time" }, (v) => (
          <TimeInput
            emptyIsNoChange
            value={v.c}
            defaultType={timeUnit}
            ariaLabel={timeLabel}
            unitLabel={t("GoMode.TimeUnit")}
            setValue={(next) =>
              setGoMode(
                next.t === "Time" ? { t: "Time", c: limit(next.c, MAX_GO_TIME_OR_DEPTH) } : next,
              )
            }
          />
        ))
        .otherwise(() => null)}
    </Group>
  );
  if (help == null) return row;
  return (
    <Stack gap={4}>
      {row}
      <Input.Description>{help}</Input.Description>
    </Stack>
  );
}

export default GoModeInput;
