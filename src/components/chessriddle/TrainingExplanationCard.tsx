import { Button, Paper, Text } from "@mantine/core";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { TrainingExplanation } from "@/bindings";
import { emojiOf } from "@/components/common/iconCatalog";
import { useFormatSan } from "@/hooks/useFormatSan";
import type { explainedAnswer } from "@/utils/chessRiddleTraining";
import { formatSanInText } from "@/utils/moveNotation";
import { walkUciLine } from "@/utils/uciLine";
import TrainingCardHeader from "./TrainingCardHeader";
import classes from "./TrainingExplanationCard.module.css";

/**
 * The website's written explanation of the solved puzzle, above the engine. Its moves are stored
 * with English piece letters and shown in the reader's notation.
 */
export default function TrainingExplanationCard({
  explanation: { text, language, referenceMove },
  decisionFen,
  answer,
  onShowMove,
}: {
  explanation: TrainingExplanation;
  decisionFen: string;
  answer: ReturnType<typeof explainedAnswer>;
  onShowMove: () => void;
}) {
  const { t } = useTranslation();
  const formatSan = useFormatSan();
  const san = useMemo(
    () => referenceMove && walkUciLine(decisionFen, [referenceMove])[1].san,
    [decisionFen, referenceMove],
  );
  return (
    <Paper withBorder className={classes.card} data-training-explanation>
      <TrainingCardHeader glyph={emojiOf("explanation")} title={t("Training.Explanation.Title")}>
        {san && (
          <>
            <Text size="sm" c="dimmed">
              {answer === "own"
                ? t("Training.Explanation.OwnMove")
                : answer === "alternative"
                  ? t("Training.Explanation.AlternativeSolution")
                  : t("Training.Explanation.OneSolution")}
            </Text>
            <Button variant="default" size="compact-sm" onClick={onShowMove}>
              {formatSan(san)}
            </Button>
          </>
        )}
      </TrainingCardHeader>
      {/* Focusable, so that the keyboard can scroll a long text. */}
      <Text
        size="sm"
        className={classes.text}
        lang={language}
        tabIndex={0}
        role="region"
        aria-label={t("Training.Explanation.Title")}
      >
        {formatSanInText(text, formatSan)}
      </Text>
    </Paper>
  );
}
