import { Text } from "@mantine/core";
import { type ReactNode, useId } from "react";
import classes from "./ChoiceRow.module.css";

/** A labelled group of segmented choices. */
export default function ChoiceRow({ label, children }: { label: string; children: ReactNode }) {
  const labelId = useId();
  return (
    <div className={classes.choice} role="group" aria-labelledby={labelId}>
      <Text size="sm" fw={500} component="span" id={labelId}>
        {label}
      </Text>
      {children}
    </div>
  );
}
