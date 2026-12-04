import { Box, Text } from "@mantine/core";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import styles from "@/components/common/GameNotation.module.css";

/** The words for a decisive or drawn result; `undefined` for an unfinished game. */
function getResultText(result: string, t: TFunction): string | undefined {
  switch (result) {
    case "1-0":
      return t("Board.Analysis.Tablebase.WhiteWins");
    case "0-1":
      return t("Board.Analysis.Tablebase.BlackWins");
    case "1/2-1/2":
      return t("Board.Analysis.Tablebase.Draw");
    default:
      return undefined;
  }
}

/** The line that ends a game whose last main-line move carries the game end. */
export function GameEndRow({
  result,
  termination,
  hasAnalysis,
}: {
  result: string;
  termination?: string;
  hasAnalysis: boolean;
}) {
  const { t } = useTranslation();
  // "*" means "no result", so it shows no token, like ResultFallback.
  const line = [
    result !== "*" && result,
    getResultText(result, t),
    termination !== "Normal" && termination !== "Unterminated" && termination,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Box data-notation-game-end className={styles.gameEnd}>
      {line && <Text size="sm">{line}</Text>}
      {hasAnalysis && (
        <Text size="xs" c="dimmed">
          {t("Notation.AnalysisAfterGame")}
        </Text>
      )}
    </Box>
  );
}

/**
 * The result under the moves of a game that has a result but no game-end move (one edited in an
 * analysis tab); empty for an unfinished game.
 */
export function ResultFallback({ result }: { result: string }) {
  const { t } = useTranslation();
  if (result === "*") return null;
  return (
    <Text ta="center" data-notation-result>
      {result}
      <br />
      <Text span fs="italic">
        {getResultText(result, t)}
      </Text>
    </Text>
  );
}
