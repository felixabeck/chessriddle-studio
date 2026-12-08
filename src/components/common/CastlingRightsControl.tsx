import { Checkbox, Group, Stack, Text } from "@mantine/core";
import { useTranslation } from "react-i18next";
import { hasCastlingRight, withCastlingRight } from "@/utils/book";

/**
 * The four castling rights of a position as checkboxes: the Info panel's FEN field and a chess
 * book's diagram dialog. A right whose king or rook cannot castle cannot be set; every change goes
 * back to the holder as a FEN.
 */
export function CastlingRightsControl({
  fen,
  onChange,
  disabled = false,
}: {
  fen: string;
  onChange: (fen: string) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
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
  return (
    <Group>
      <Stack>
        <Text size="sm">{t("Fen.White")}</Text>
        {box("w", "k", "O-O")}
        {box("w", "q", "O-O-O")}
      </Stack>
      <Stack>
        <Text size="sm">{t("Fen.Black")}</Text>
        {box("b", "k", "O-O")}
        {box("b", "q", "O-O-O")}
      </Stack>
    </Group>
  );
}
