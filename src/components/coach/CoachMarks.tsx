import classes from "./CoachMarks.module.css";

export type CoachMarkTone = "accuracy" | "mistakes";

/**
 * Shared proportional bar mark used by InsightsCard, MistakeTallyCard and Principles tab counts.
 * A zero or null fraction draws no fill element at all (never a minimum-width sliver).
 * The bar repeats the value shown in text, so it is hidden from assistive technology.
 */
export function ProportionBar({
  fraction,
  tone,
  soft = false,
  track = false,
  reference = null,
  className,
}: {
  /** Bar length as a share (0..1) of the available width; `null` or `<= 0` draws no fill. */
  fraction: number | null;
  tone: CoachMarkTone;
  /** De-emphasised fill for secondary rows. */
  soft?: boolean;
  /** Draws the full scale behind the bar; for bounded measures such as percentages or N of M. */
  track?: boolean;
  /** Position (0..1) of a reference tick on the scale. */
  reference?: number | null;
  className?: string;
}) {
  const width =
    fraction === null || !Number.isFinite(fraction) || fraction <= 0
      ? 0
      : Math.min(1, Math.max(0, fraction));
  return (
    <div
      className={className ? `${classes.bar} ${className}` : classes.bar}
      data-track={track || undefined}
      aria-hidden="true"
    >
      {width > 0 && (
        <div
          className={classes.fill}
          data-bar-fill=""
          data-tone={tone}
          data-soft={soft || undefined}
          style={{ width: `${width * 100}%` }}
        />
      )}
      {reference !== null && (
        <div
          className={classes.reference}
          data-reference=""
          style={{ left: `${Math.min(1, Math.max(0, reference)) * 100}%` }}
        />
      )}
    </div>
  );
}
