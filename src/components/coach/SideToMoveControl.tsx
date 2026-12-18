import { SegmentedControl, Stack, Text } from "@mantine/core";
import type { Color } from "chessops";
import { useId } from "react";
import { useTranslation } from "react-i18next";
import SideLabel from "@/components/common/SideLabel";
import { swapMove, turnFromFen } from "@/utils/chessops";
import classes from "./SideToMoveControl.module.css";

/**
 * "Side to move" for a position typed or read into a FEN field. While the text is a FEN it rewrites
 * only the side to move (and drops the en-passant square when the turn changes) through
 * `swapMove`, so a position that parses but is refused can be changed back. While it is no FEN at
 * all, the control is disabled, unless its holder keeps a chosen side of its own and allows it
 * (`chosenSide`, `onChosenSideChange` and `choiceWithoutFen`: the lesson dialog while it holds a
 * picture that is not read yet): then it shows and changes that choice. A change while the text is
 * a FEN updates the chosen side too, so clearing the field keeps the side the player last chose.
 *
 * With `selection` (a chess book's diagram) the control shows only the holder's choice, which may
 * be none yet: no side is preselected, and choosing one calls `selection.onSelect`; `fen` is then
 * only the holder's and is not rewritten here. While none is chosen the control is marked as the
 * step that is missing.
 */
export function SideToMoveControl({
  fen,
  onChange,
  disabled = false,
  chosenSide,
  onChosenSideChange,
  choiceWithoutFen = false,
  selection,
  testId,
}: {
  fen: string;
  onChange: (fen: string) => void;
  disabled?: boolean;
  chosenSide?: Color;
  onChosenSideChange?: (side: Color) => void;
  /** Whether the chosen side can be changed while the text is no FEN. */
  choiceWithoutFen?: boolean;
  /** A choice the holder keeps apart from the FEN, unselected (`null`) until the player picks. */
  selection?: { side: Color | null; onSelect: (side: Color) => void; label: string };
  testId?: string;
}) {
  const { t } = useTranslation();
  const labelId = useId();
  const side = turnFromFen(fen);
  const keepsChoice =
    choiceWithoutFen && chosenSide !== undefined && onChosenSideChange !== undefined;
  const sideLabel = (color: Color, name: string) =>
    selection ? <SideLabel color={color} label={name} /> : name;
  return (
    <Stack gap={4}>
      <Text id={labelId} size="sm" fw={500}>
        {selection?.label ?? t("Coach.Notebook.Dialog.SideToMove")}
      </Text>
      <SegmentedControl
        size={selection ? "sm" : "xs"}
        className={selection?.side === null ? classes.missing : undefined}
        data-missing={selection?.side === null || undefined}
        value={selection ? (selection.side ?? "") : (side ?? chosenSide ?? "white")}
        onChange={(value) => {
          const color: Color = value === "black" ? "black" : "white";
          if (selection) {
            selection.onSelect(color);
            return;
          }
          onChosenSideChange?.(color);
          // Only text that parses reaches swapMove, which throws on anything else.
          if (side === undefined || color === side) return;
          onChange(swapMove(fen.trim(), color));
        }}
        data={[
          { value: "white", label: sideLabel("white", t("Fen.White")) },
          { value: "black", label: sideLabel("black", t("Fen.Black")) },
        ]}
        disabled={disabled || (!selection && side === undefined && !keepsChoice)}
        aria-labelledby={labelId}
        data-testid={testId}
      />
    </Stack>
  );
}
