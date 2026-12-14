import { SegmentedControl, Select, useMantineTheme } from "@mantine/core";
import { fitSelectProps } from "@/components/common/fitSelectProps";

export const LINE_COUNT_OPTIONS = [1, 2, 3, 4, 5];

const LINE_COUNT_DATA = LINE_COUNT_OPTIONS.map((count) => ({
  value: count.toString(),
  label: count.toString(),
}));
const LINE_COUNT_SELECT_FIT = fitSelectProps(LINE_COUNT_DATA);

interface LineCountProps {
  value: number;
  setValue: (v: number) => void;
  ariaLabel?: string;
}

export default function LinesSlider(props: LineCountProps & { color?: string }) {
  const theme = useMantineTheme();

  return (
    <SegmentedControl
      size="xs"
      aria-label={props.ariaLabel}
      color={props.color || theme.primaryColor}
      data={LINE_COUNT_DATA}
      value={props.value.toString()}
      onChange={(v) => props.setValue(Number.parseInt(v))}
    />
  );
}

/** The same line count as a content-sized drop-down, for a header too narrow for the slider. */
export function LinesSelect(props: LineCountProps) {
  return (
    <Select
      size="xs"
      aria-label={props.ariaLabel}
      data={LINE_COUNT_DATA}
      value={props.value.toString()}
      allowDeselect={false}
      onChange={(v) => {
        if (v !== null) props.setValue(Number.parseInt(v));
      }}
      {...LINE_COUNT_SELECT_FIT}
    />
  );
}
