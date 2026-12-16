import { Group, Text, Tooltip, VisuallyHidden } from "@mantine/core";
import { Ban, Check } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ANNOTATION_INFO, nagGlyph } from "@/utils/annotation";
import type { Opening } from "@/utils/db";

function annotationGlyph(opening: Opening | undefined) {
  return opening?.annotation == null ? undefined : nagGlyph(opening.annotation);
}

/** Whether a ChessBase book says anything about the move. */
export function hasBookMarks(opening: Opening | undefined): boolean {
  return !!opening?.mark || !!annotationGlyph(opening);
}

/**
 * What a ChessBase book's author set for a move: its annotation and whether it is a main move
 * (green in ChessBase) or not to be played (red). The icons tell the two apart without the colour.
 */
function BookMoveMarks({ opening }: { opening: Opening }) {
  const { t } = useTranslation();
  const symbol = annotationGlyph(opening);
  const label =
    opening.mark === "main"
      ? t("Board.Database.StatsTable.BookMainMove")
      : t("Board.Database.StatsTable.BookAvoidMove");
  const Icon = opening.mark === "main" ? Check : Ban;
  return (
    <Group component="span" gap={2} wrap="nowrap" data-book-marks>
      {symbol && (
        <Text component="span" fz="inherit" fw={600} c={ANNOTATION_INFO[symbol].color}>
          {symbol}
        </Text>
      )}
      {opening.mark && (
        <Tooltip label={label}>
          <Text
            component="span"
            display="inline-flex"
            c={opening.mark === "main" ? "success" : "danger"}
          >
            <Icon size="0.875rem" aria-hidden />
            <VisuallyHidden>{label}</VisuallyHidden>
          </Text>
        </Tooltip>
      )}
    </Group>
  );
}

export default BookMoveMarks;
