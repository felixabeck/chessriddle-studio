import { Box, isLightColor } from "@mantine/core";
import { useAtomValue } from "jotai";
import {
  boardBorderAtom,
  boardBorderColorAtom,
  boardWoodTextureAtom,
  showCoordinatesAtom,
} from "@/state/atoms";
import { type CoordinateMode, WOOD_TEXTURE_IMAGE } from "@/state/boardSurround";
import classes from "./BoardSurround.module.css";

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];
const RANKS = ["1", "2", "3", "4", "5", "6", "7", "8"];

/**
 * The border around a board and the coordinates beside it, or nothing when both are off.
 *
 * Render it before the Chessground board, inside the positioned parent of that board: it is sized
 * from the painted board's `---cg-width`, so it fits the squares exactly. An ancestor with the
 * `boardSurroundHost` class keeps the space free for it.
 *
 * `coordinates` replaces the board setting on a board that decides its coordinates itself.
 */
export default function BoardSurround({
  orientation,
  coordinates,
}: {
  orientation: "white" | "black";
  coordinates?: CoordinateMode;
}) {
  const border = useAtomValue(boardBorderAtom);
  const color = useAtomValue(boardBorderColorAtom);
  const woodTexture = useAtomValue(boardWoodTextureAtom);
  const preference = useAtomValue(showCoordinatesAtom);
  const outside = (coordinates ?? preference) === "outside";
  if (!border && !outside) return null;

  const files = orientation === "white" ? FILES : [...FILES].reverse();
  const ranks = orientation === "white" ? [...RANKS].reverse() : RANKS;
  return (
    <Box
      className={classes.surround}
      data-board-surround={border ? "border" : "coordinates"}
      aria-hidden
      style={
        border
          ? {
              backgroundColor: color,
              backgroundImage: woodTexture ? WOOD_TEXTURE_IMAGE : undefined,
              color: isLightColor(color)
                ? "var(--mantine-color-black)"
                : "var(--mantine-color-white)",
            }
          : undefined
      }
    >
      {outside && (
        <>
          <div className={classes.ranks} data-outside-ranks>
            {ranks.map((rank) => (
              <span key={rank}>{rank}</span>
            ))}
          </div>
          <div className={classes.files} data-outside-files>
            {files.map((file) => (
              <span key={file}>{file}</span>
            ))}
          </div>
        </>
      )}
    </Box>
  );
}

export const boardSurroundHost = classes.host;
