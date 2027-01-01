import type { PopoverProps } from "@mantine/core";
import { DateInput } from "@mantine/dates";
import { parseTypedFullDate, pgnDateToCalendarDate } from "@/utils/typedPgnDate";
import { useLocalizedCalendarProps } from "./localizedCalendarProps";

/** One bound of a date filter: a clearable field for a complete date, kept as `YYYY.MM.DD`. */
export function PgnDateFilterInput({
  value,
  onChange,
  label,
  placeholder,
  popoverProps,
}: {
  value: string | null | undefined;
  onChange: (date: string | undefined) => void;
  label?: string;
  placeholder: string;
  popoverProps?: PopoverProps;
}) {
  const calendarProps = useLocalizedCalendarProps();
  return (
    <DateInput
      {...calendarProps}
      label={label}
      placeholder={placeholder}
      popoverProps={popoverProps}
      clearable
      valueFormat="YYYY-MM-DD"
      dateParser={parseTypedFullDate}
      value={pgnDateToCalendarDate(value ?? null)}
      onChange={(date) => onChange(date?.replaceAll("-", ".") ?? undefined)}
    />
  );
}
