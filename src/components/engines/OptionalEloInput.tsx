import { NumberInput, type NumberInputProps } from "@mantine/core";

/** A whole-number Elo that may stay empty; a cleared field reports `undefined`, never text. */
export function OptionalEloInput({
  value,
  onChange,
  ...props
}: Omit<NumberInputProps, "value" | "onChange"> & {
  value?: number | null;
  onChange: (elo: number | undefined) => void;
}) {
  return (
    <NumberInput
      {...props}
      value={value ?? ""}
      min={0}
      allowDecimal={false}
      allowNegative={false}
      allowLeadingZeros={false}
      onChange={(next) => onChange(typeof next === "number" ? next : undefined)}
    />
  );
}
