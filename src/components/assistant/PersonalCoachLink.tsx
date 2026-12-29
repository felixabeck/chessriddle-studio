import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { openControlProps } from "@/utils/openGesture";
import classes from "./AssistantTranscript.module.css";

/** A button in the flow of a Coach answer that opens what the answer names, as an Assistant link. */
export function PersonalCoachLink({
  icon,
  label,
  ariaLabel,
  testId,
  opening,
  onOpen,
  onOpenInBackground,
}: {
  /** Stands before the label where the kind of target needs telling. */
  icon?: ReactNode;
  label: string;
  ariaLabel: string;
  testId: string;
  /** What it names is being opened. */
  opening: boolean;
  onOpen: () => void;
  /** Opens it in a tab behind the shown one; absent when it starts something instead. */
  onOpenInBackground?: () => void;
}) {
  return (
    <button
      type="button"
      className={classes.link}
      data-testid={testId}
      aria-label={ariaLabel}
      aria-busy={opening || undefined}
      {...openControlProps(onOpen, onOpenInBackground)}
    >
      {icon}
      <span>{label}</span>
      <ArrowUpRight size="0.8em" aria-hidden />
    </button>
  );
}
