import cx from "clsx";
import type { Color } from "chessops";
import emoji from "./Emoji.module.css";
import PieceComponent from "./Piece";
import outline from "./pieceOutline.module.css";

/**
 * A side's king beside its name. The king is the board's own piece image: the text symbols ♔ and ♚
 * take the text colour, so on a dark card the white king would be the dark one.
 */
export default function SideLabel({ color, label }: { color: Color; label: string }) {
  // An image has no text baseline: left on the line's own, it would make the row taller than others.
  return (
    <span className={emoji.label} style={{ verticalAlign: "top" }}>
      <span
        aria-hidden="true"
        className={cx(emoji.emoji, color === "black" && outline.blackPieces)}
      >
        <PieceComponent piece={{ color, role: "king" }} size="1.25rem" />
      </span>
      <span className={emoji.labelText}>{label}</span>
    </span>
  );
}
