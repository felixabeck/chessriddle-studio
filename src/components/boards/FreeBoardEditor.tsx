import { Box, Group, Stack } from "@mantine/core";
import { type Piece, parseSquare } from "chessops";
import { type ReactNode, useRef, useState } from "react";
import { Chessground } from "@/chessground/Chessground";
import PiecesGrid from "@/components/boards/PiecesGrid";
import {
  freeEditingColor,
  withEditedBoard,
  withPlacedPiece,
} from "@/components/boards/freeBoardEdits";

/**
 * A board on which any piece can be set up freely, with the pieces to put on it beside: the
 * database position search and the lesson dialog's "Set up position". Pieces move anywhere, leave
 * the board when dragged off it, and are put on a square from the grid or by selecting a piece and
 * then a square. Every edit goes through `src/components/boards/freeBoardEdits.ts`; the FEN is the holder's.
 */
export function FreeBoardEditor({
  fen,
  onChange,
  orientation = "white",
  belowBoard,
  piecesHeight,
  boardTestId,
}: {
  fen: string;
  onChange: (fen: string) => void;
  orientation?: "white" | "black";
  /** Controls shown under the board. */
  belowBoard?: ReactNode;
  /**
   * The least height of the pieces column, so it lines up with the board. The pieces keep their
   * size at every text size, so the column may be taller, but never runs into what is below.
   */
  piecesHeight?: string;
  boardTestId?: string;
}) {
  const boardRef = useRef<HTMLDivElement | null>(null);
  const [selectedPiece, setSelectedPiece] = useState<Piece | null>(null);

  const edit = (next: string | null) => {
    if (next && next !== fen) onChange(next);
  };

  return (
    <Group>
      <Stack>
        <Box ref={boardRef} data-testid={boardTestId}>
          <Chessground
            fen={fen}
            orientation={orientation}
            coordinates={false}
            lastMove={[]}
            movable={{ free: true, color: freeEditingColor(selectedPiece) }}
            draggable={{ enabled: true, deleteOnDropOff: true }}
            setBoardFen={(boardFen) => edit(withEditedBoard(fen, boardFen))}
            events={{
              select: (key) => {
                const square = parseSquare(key);
                if (square !== undefined && selectedPiece) {
                  edit(withPlacedPiece(fen, square, selectedPiece));
                }
              },
            }}
          />
        </Box>
        {belowBoard}
      </Stack>

      <Box flex={1} style={{ display: "flex", flexDirection: "column" }} mih={piecesHeight}>
        <PiecesGrid
          boardRef={boardRef}
          fen={fen}
          vertical
          orientation={orientation}
          onPut={edit}
          onSelectPiece={setSelectedPiece}
          selectedPiece={selectedPiece}
        />
      </Box>
    </Group>
  );
}
