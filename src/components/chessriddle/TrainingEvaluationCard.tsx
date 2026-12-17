import { Paper, Text, TextInput, UnstyledButton } from "@mantine/core";
import { useAtom } from "jotai";
import { ChevronDown } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { evaluationRangesOpenAtom } from "@/state/evaluationRanges";
import { EVALUATION_BANDS, formatEvaluation, parseEvaluation } from "@/utils/trainingEvaluation";
import TrainingCardHeader from "./TrainingCardHeader";
import { evaluationLabel, TYPE_GLYPHS } from "./trainingLabels";
import classes from "./TrainingEvaluationCard.module.css";

/**
 * The website's panel of an evaluation puzzle, in the area the engine takes after the verdict: the
 * estimate as a number, in step with the bar beside the board, and what it means in words.
 */
export default function TrainingEvaluationCard({
  value,
  disabled,
  onChange,
}: {
  value: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const { t } = useTranslation();
  // What is being typed; the field shows the estimate itself once it loses the focus.
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useAtom(evaluationRangesOpenAtom);
  const ranges = useId();
  return (
    <Paper withBorder className={classes.card} data-training-evaluation>
      <TrainingCardHeader glyph={TYPE_GLYPHS.evaluation} title={t("Training.Evaluation.Mode")} />
      <div className={classes.body}>
        <TextInput
          className={classes.field}
          classNames={{ input: classes.input }}
          aria-label={t("Training.Evaluation.Value")}
          inputMode="decimal"
          autoComplete="off"
          disabled={disabled}
          value={draft ?? formatEvaluation(value)}
          onFocus={(event) => {
            setDraft(formatEvaluation(value));
            event.currentTarget.select();
          }}
          onChange={(event) => {
            const text = event.currentTarget.value;
            setDraft(text);
            const parsed = parseEvaluation(text);
            if (parsed !== null) onChange(parsed);
          }}
          onBlur={() => setDraft(null)}
          // The first Enter takes the number over, the next one submits it.
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <Text size="sm" ta="center" c="dimmed" data-evaluation-words>
          {evaluationLabel(value, t)}
        </Text>
        <UnstyledButton
          className={classes.disclosure}
          aria-expanded={open}
          aria-controls={ranges}
          onClick={() => setOpen(!open)}
        >
          {t("Training.Evaluation.Ranges")}
          <ChevronDown size={14} aria-hidden data-open={open || undefined} />
        </UnstyledButton>
        <div id={ranges}>{open && <EvaluationRanges />}</div>
      </div>
    </Paper>
  );
}

/** The website's reference: every wording with its range, White's beside Black's. */
function EvaluationRanges() {
  const { t } = useTranslation();
  const [equal, ...bands] = EVALUATION_BANDS;
  const range = (from: number, below: number, side: 1 | -1) => {
    const inner = formatEvaluation(from * side);
    if (!Number.isFinite(below)) return side === 1 ? `≥ ${inner}` : `≤ ${inner}`;
    const outer = formatEvaluation(below * side);
    return side === 1 ? `${inner} ≤ … < ${outer}` : `${outer} < … ≤ ${inner}`;
  };
  return (
    <div className={classes.ranges}>
      <table>
        <tbody>
          <tr>
            <td colSpan={2} className={classes.equal}>
              {evaluationLabel(0, t)}
              <span>
                {formatEvaluation(-equal.below)} &lt; … &lt; {formatEvaluation(equal.below)}
              </span>
            </td>
          </tr>
          {bands.map(({ below, word }, index) => {
            const from = EVALUATION_BANDS[index].below;
            return (
              <tr key={word}>
                {([1, -1] as const).map((side) => (
                  <td key={side}>
                    {evaluationLabel(from * side, t)}
                    <span>{range(from, below, side)}</span>
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      <Text size="xs" c="dimmed">
        {t("Training.Evaluation.RangesDescription")} {t("Training.Evaluation.RangesPerspective")}
      </Text>
    </div>
  );
}
