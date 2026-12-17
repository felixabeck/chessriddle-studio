import type { KeyboardEvent, PointerEvent } from "react";
import { useTranslation } from "react-i18next";
import type { EvaluationVerdict } from "@/bindings";
import { EVALUATION, formatEvaluation, snapEvaluation } from "@/utils/trainingEvaluation";
import { evaluationLabel } from "./trainingLabels";
import classes from "./EvaluationBar.module.css";

const TICKS = Array.from(
  { length: EVALUATION.max - EVALUATION.min + 1 },
  (_, index) => EVALUATION.min + index,
);
const LABELLED: readonly number[] = [EVALUATION.min, 0, EVALUATION.max];

/**
 * The website's answer bar of an evaluation puzzle, beside the board: the side at the bottom of the
 * board fills it from the bottom. After the verdict it only shows the accepted range, the engine's
 * value and the estimate.
 */
export default function EvaluationBar({
  value,
  orientation,
  disabled,
  verdict,
  onChange,
}: {
  value: number;
  orientation: "white" | "black";
  disabled: boolean;
  verdict: EvaluationVerdict | null;
  onChange: (value: number) => void;
}) {
  const { t } = useTranslation();
  const flipped = orientation === "black";
  /** The distance of `pawns` from the top, in percent. */
  const top = (pawns: number) => {
    const share = ((pawns - EVALUATION.min) / (EVALUATION.max - EVALUATION.min)) * 100;
    return flipped ? share : 100 - share;
  };
  const shown = verdict ? (verdict.guess ?? verdict.actual) : value;
  const fromPointer = (event: PointerEvent<HTMLDivElement>) => {
    const { top: start, height } = event.currentTarget.getBoundingClientRect();
    if (!height) return;
    const ratio = Math.min(1, Math.max(0, (event.clientY - start) / height));
    const share = flipped ? ratio : 1 - ratio;
    onChange(snapEvaluation(EVALUATION.min + share * (EVALUATION.max - EVALUATION.min)));
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // Up always moves the handle up, whichever side is at the bottom.
    const up = flipped ? -1 : 1;
    const next = {
      ArrowUp: value + up * EVALUATION.step,
      ArrowDown: value - up * EVALUATION.step,
      ArrowRight: value + up * EVALUATION.step,
      ArrowLeft: value - up * EVALUATION.step,
      PageUp: value + up * EVALUATION.page,
      PageDown: value - up * EVALUATION.page,
      Home: flipped ? EVALUATION.max : EVALUATION.min,
      End: flipped ? EVALUATION.min : EVALUATION.max,
    }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    if (!disabled) onChange(snapEvaluation(next));
  };
  const track = (
    <>
      <span
        className={classes.fill}
        style={{ height: `${flipped ? 100 - top(shown) : top(shown)}%` }}
      />
      <span className={classes.zero} />
    </>
  );
  return (
    <div className={classes.root} data-training-evaluation-bar>
      {verdict ? (
        <div
          className={classes.track}
          data-flipped={flipped || undefined}
          data-answered
          role="img"
          aria-label={[
            verdict.guess !== null &&
              `${t("Training.Evaluation.YourGuess")}: ${formatEvaluation(verdict.guess)}`,
            `${t("Training.Evaluation.Actual")}: ${formatEvaluation(verdict.actual)}`,
            t("Training.Evaluation.AcceptedRange", {
              lower: formatEvaluation(verdict.lower),
              upper: formatEvaluation(verdict.upper),
            }),
          ]
            .filter(Boolean)
            .join(", ")}
        >
          {track}
          <span
            className={classes.range}
            style={{
              top: `${Math.min(top(verdict.lower), top(verdict.upper))}%`,
              height: `${Math.abs(top(verdict.lower) - top(verdict.upper))}%`,
            }}
            data-evaluation-range
          />
          <span
            className={classes.actual}
            style={{ top: `${top(verdict.actual)}%` }}
            data-evaluation-actual
          />
          {verdict.guess !== null && (
            <span
              className={classes.handle}
              style={{ top: `${top(verdict.guess)}%` }}
              data-evaluation-guess
            />
          )}
        </div>
      ) : (
        <div
          className={classes.track}
          data-flipped={flipped || undefined}
          role="slider"
          tabIndex={disabled ? -1 : 0}
          aria-orientation="vertical"
          aria-label={t("Training.Evaluation.Guess")}
          aria-valuemin={EVALUATION.min}
          aria-valuemax={EVALUATION.max}
          aria-valuenow={value}
          aria-valuetext={`${formatEvaluation(value)}, ${evaluationLabel(value, t)}`}
          aria-disabled={disabled || undefined}
          data-evaluation-slider
          onKeyDown={onKeyDown}
          onPointerDown={(event) => {
            if (disabled || event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            fromPointer(event);
          }}
          onPointerMove={(event) => {
            if (!disabled && event.currentTarget.hasPointerCapture(event.pointerId))
              fromPointer(event);
          }}
        >
          {track}
          <span
            className={classes.handle}
            style={{ top: `${top(value)}%` }}
            data-evaluation-guess
          />
        </div>
      )}
      <div className={classes.scale} aria-hidden>
        {TICKS.map((tick) => (
          <span
            key={tick}
            className={classes.tick}
            data-labelled={LABELLED.includes(tick) || undefined}
            style={{ top: `${top(tick)}%` }}
          >
            {LABELLED.includes(tick) && (tick > 0 ? `+${tick}` : tick)}
          </span>
        ))}
      </div>
    </div>
  );
}
