import { SegmentedControl, Stack, Text } from "@mantine/core";
import type { Color } from "chessops";
import { parseFen } from "chessops/fen";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { swapMove } from "@/utils/chessops";

/** Whose move the FEN text names, or `null` when the text is no FEN at all (empty included). */
export function sideToMoveOf(fen: string): Color | null {
  const text = fen.trim();
  if (text === "") return null;
  const parsed = parseFen(text);
  return parsed.isOk ? parsed.value.turn : null;
}

/**
 * "Side to move" for a position typed or read into a FEN field. It rewrites only the side to move
 * (and drops the en-passant square when the turn changes) through `swapMove`, and is disabled only
 * while the text is no FEN at all, so a position that parses but is refused can be changed back.
 */
export function SideToMoveControl({
  fen,
  onChange,
  disabled = false,
  testId,
}: {
  fen: string;
  onChange: (fen: string) => void;
  disabled?: boolean;
  testId?: string;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  const side = sideToMoveOf(fen);
  return (
    <Stack gap={4}>
      <Text id={labelId} size="sm" fw={500}>
        {t("Coach.Notebook.Dialog.SideToMove")}
      </Text>
      <SegmentedControl
        size="xs"
        value={side ?? "white"}
        onChange={(value) => {
          const color: Color = value === "black" ? "black" : "white";
          // Only text that parses reaches swapMove, which throws on anything else.
          if (sideToMoveOf(fen) === null || color === side) return;
          onChange(swapMove(fen.trim(), color));
        }}
        data={[
          { value: "white", label: t("Fen.White") },
          { value: "black", label: t("Fen.Black") },
        ]}
        disabled={disabled || side === null}
        aria-labelledby={labelId}
        data-testid={testId}
      />
    </Stack>
  );
}
