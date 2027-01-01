import { Checkbox, Group, Stack, Text } from "@mantine/core";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import { hasCastlingRight, withCastlingRight } from "@/utils/book";

/**
 * The four castling rights of a position as checkboxes: the Info panel's FEN field and a chess
 * book's diagram dialog. A right whose king or rook cannot castle cannot be set; every change goes
 * back to the holder as a FEN. With `onlyPossible` the rights the position cannot have are left out,
 * and the whole control when it can have none.
 */
export function CastlingRightsControl({
  fen,
  onChange,
  disabled = false,
  onlyPossible = false,
}: {
  fen: string;
  onChange: (fen: string) => void;
  disabled?: boolean;
  onlyPossible?: boolean;
}) {
  const { t } = useTranslation();
  const nameId = useId();
  const box = (color: "w" | "b", side: "k" | "q", label: string) => (
    <Checkbox
      label={label}
      checked={hasCastlingRight(fen, color, side)}
      onChange={(event) => {
        // A right that cannot be set leaves the FEN as it is: no change reaches the holder, which
        // for the Info panel would replace the game's tree.
        const next = withCastlingRight(fen, color, side, event.currentTarget.checked);
        if (next !== fen) onChange(next);
      }}
      disabled={disabled}
    />
  );
  const shown = (color: "w" | "b", side: "k" | "q") =>
    !onlyPossible || hasCastlingRight(withCastlingRight(fen, color, side, true), color, side);
  const sides = (
    [
      ["w", t("Fen.White")],
      ["b", t("Fen.Black")],
    ] as const
  ).filter(([color]) => shown(color, "k") || shown(color, "q"));
  if (sides.length === 0) return null;
  return (
    <Group align="flex-start">
      {sides.map(([color, name]) => (
        <Stack key={color} role="group" aria-labelledby={`${nameId}-${color}`}>
          <Text size="sm" id={`${nameId}-${color}`}>
            {name}
          </Text>
          {shown(color, "k") && box(color, "k", "O-O")}
          {shown(color, "q") && box(color, "q", "O-O-O")}
        </Stack>
      ))}
    </Group>
  );
}
