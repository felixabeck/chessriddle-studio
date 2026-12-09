import { playSound } from "./sound";

/**
 * The sound of a played move, from its SAN: the one mapping for every board that plays moves
 * (the tree store, the puzzle board and the endgame trainer). A checkmate (`#`) sounds as a check, like `+`.
 */
export function playMoveSound(san: string): void {
    playSound(san.includes("x"), san.includes("+") || san.includes("#"));
}
