import { ArrowUpRight } from "lucide-react";
import classes from "./AssistantTranscript.module.css";

/** A button in the flow of a Coach answer that opens what the answer names, as an Assistant link. */
export function PersonalCoachLink({
  label,
  ariaLabel,
  testId,
  opening,
  onOpen,
}: {
  label: string;
  ariaLabel: string;
  testId: string;
  /** What it names is being opened. */
  opening: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      className={classes.link}
      data-testid={testId}
      aria-label={ariaLabel}
      aria-busy={opening || undefined}
      onClick={onOpen}
    >
      <span>{label}</span>
      <ArrowUpRight size="0.8em" aria-hidden />
    </button>
  );
}
