import { Text } from "@mantine/core";
import type { ReactNode } from "react";
import { Emoji } from "@/components/common/Emoji";
import classes from "./TrainingCardHeader.module.css";

/** The website's card header: a round emoji badge, the card title, and optional end content. */
export default function TrainingCardHeader({
  glyph,
  title,
  children,
}: {
  glyph: string;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className={classes.header}>
      <span className={classes.icon}>
        <Emoji glyph={glyph} />
      </span>
      <Text component="h3" fw={600} className={classes.title}>
        {title}
      </Text>
      {children && <div className={classes.end}>{children}</div>}
    </div>
  );
}
