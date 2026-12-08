import { COLORS, type Color } from "chessops";
import FideInfo, { type FideGameTarget } from "./FideInfo";

/**
 * The FIDE cards for a game's two players. At most one is open, so the caller keeps a single
 * `Color | null`. Each colour keeps its own dialog, so a closing card keeps its player's name
 * through the close transition. A colour with a `games` entry opens in game mode, choosing the
 * player for that game; without one the card only links and shows the player.
 */
export function FidePlayerDialogs({
  openColor,
  setOpenColor,
  names,
  games,
}: {
  openColor: Color | null;
  setOpenColor: (color: Color | null) => void;
  names: Record<Color, string>;
  games?: Record<Color, FideGameTarget>;
}) {
  return COLORS.map((color) => (
    <FideInfo
      key={color}
      opened={openColor === color}
      setOpened={(opened) => setOpenColor(opened ? color : null)}
      name={names[color]}
      game={games?.[color]}
    />
  ));
}
