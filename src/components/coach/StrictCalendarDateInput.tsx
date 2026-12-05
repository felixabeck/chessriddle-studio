import { DateInput } from "@mantine/dates";
import { isValidCalendarDate } from "@/utils/coach/week";

function strictCalendarDateParser(input: string): string | null {
  const trimmed = input.trim();
  return isValidCalendarDate(trimmed) ? trimmed : null;
}

/**
 * A `yyyy-mm-dd` date field for the Training dialogs: it accepts only real calendar dates, keeps
 * what the player typed (so a check can name it) and never corrects a date on blur.
 */
export function StrictCalendarDateInput({
  label,
  value,
  onChange,
  error,
  required,
  clearable,
  disabled,
  testId,
}: {
  label: string;
  value: string;
  onChange: (next: string) => void;
  error?: string;
  required?: boolean;
  clearable?: boolean;
  disabled?: boolean;
  testId: string;
}) {
  return (
    <DateInput
      label={label}
      valueFormat="YYYY-MM-DD"
      dateParser={strictCalendarDateParser}
      value={isValidCalendarDate(value) ? value : null}
      onChange={(next) => onChange(next ?? "")}
      onInput={(event) => onChange(event.currentTarget.value)}
      fixOnBlur={false}
      error={error}
      required={required}
      clearable={clearable}
      disabled={disabled}
      data-testid={testId}
    />
  );
}
