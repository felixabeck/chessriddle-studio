/** Where a board names its files and ranks. `outside` puts them beside the squares. */
export const COORDINATE_MODES = ["no", "edge", "all", "outside"] as const;
export type CoordinateMode = (typeof COORDINATE_MODES)[number];

/** The labels Chessground itself draws on the squares; outside labels are `BoardSurround`'s. */
export function coordinatesOnBoard(mode: CoordinateMode) {
    return {
        coordinates: mode === "edge" || mode === "all",
        coordinatesOnSquares: mode === "all",
    };
}

/** The wood grain laid over the board and its border; one tile covers one square. */
export const WOOD_TEXTURE_IMAGE = "url('/board/wood4-square.png')";

/** Brown, bronze, green and grey, after the border colours of ChessRiddle's board settings. */
export const BOARD_BORDER_PRESETS = ["#5d4037", "#6b5010", "#2e7d32", "#424242"] as const;
export const BOARD_BORDER_COLOR_DEFAULT = BOARD_BORDER_PRESETS[0];
