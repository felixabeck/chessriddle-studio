import { Box, Group } from "@mantine/core";
import { useAtom, useAtomValue } from "jotai";
import {
  boardImageAtom,
  lastMoveHighlightColorAtom,
  lastMoveHighlightOpacityAtom,
} from "@/state/atoms";
import {
  LAST_MOVE_HIGHLIGHT_PRESETS,
  lastMoveHighlightBackground,
} from "@/state/lastMoveHighlight";
import HexColorInput from "./HexColorInput";

const PREVIEW_SQUARE_PX = 24;

/** Two squares of the selected board (a light and a dark one) under the chosen highlight. */
function HighlightPreview({ background }: { background: string }) {
  const boardImage = useAtomValue(boardImageAtom);
  return (
    <Box
      data-testid="last-move-highlight-preview"
      aria-hidden
      style={{
        width: PREVIEW_SQUARE_PX * 2,
        height: PREVIEW_SQUARE_PX,
        flexShrink: 0,
        borderRadius: "var(--mantine-radius-xs)",
        overflow: "hidden",
        backgroundImage: `linear-gradient(${background}, ${background}), url('/board/${boardImage}')`,
        backgroundSize: `100% 100%, ${PREVIEW_SQUARE_PX * 8}px ${PREVIEW_SQUARE_PX * 8}px`,
        backgroundPosition: "0 0, 0 0",
      }}
    />
  );
}

export default function LastMoveHighlightColorInput() {
  const [color, setColor] = useAtom(lastMoveHighlightColorAtom);
  const opacity = useAtomValue(lastMoveHighlightOpacityAtom);

  return (
    <Group gap="sm" wrap="nowrap">
      <HighlightPreview background={lastMoveHighlightBackground(color, opacity)} />
      <HexColorInput color={color} onChange={setColor} presets={LAST_MOVE_HIGHLIGHT_PRESETS} />
    </Group>
  );
}
