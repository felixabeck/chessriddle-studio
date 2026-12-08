import type { Color, Setup } from "chessops";
import { Chess, IllegalSetup } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import type { BookMoves } from "@/bindings";
import { getCastlingSquare } from "@/utils/chessops";
import { rootHalfMoves } from "@/utils/treeReducer";

/**
 * A chess book's diagram on its way to the board: the placement as printed, then the position the
 * player confirms in the diagram dialog (side to move, castling rights, the board turned around).
 * Pure functions; the dialog holds the state.
 */

/** Upper end of box coordinates on a page: 0..=1000 of its width and height (native `PAGE_UNITS`). */
export const BOOK_PAGE_UNITS = 1000;

/** Below this lowest square certainty the dialog asks the player to check the squares. */
export const LOW_CONFIDENCE = 0.85;

/** The placement turned by 180°: the diagram was printed from Black's side. */
export function turnedPlacement(placement: string): string {
    return placement.split("/").reverse().map(reverseRank).join("/");
}

function reverseRank(rank: string): string {
    return [...rank].reverse().join("");
}

/** A FEN of `placement` with `turn` and no castling, en-passant or move counters of the book. */
function bareFen(placement: string, turn: Color): string {
    return `${placement} ${turn === "white" ? "w" : "b"} - - 0 1`;
}

/**
 * The castling rights a printed position most likely has: a right for every king and rook that
 * still stand on their home squares (e1/h1, e1/a1, e8/h8, e8/a8).
 */
export function presetCastling(placement: string): string {
    const board = parseFen(bareFen(placement, "white"));
    if (board.isErr) return "-";
    const at = (square: number) => board.value.board.get(square);
    const isPiece = (square: number, role: string, color: Color) => {
        const piece = at(square);
        return piece?.role === role && piece.color === color;
    };
    let rights = "";
    if (isPiece(4, "king", "white")) {
        if (isPiece(7, "rook", "white")) rights += "K";
        if (isPiece(0, "rook", "white")) rights += "Q";
    }
    if (isPiece(60, "king", "black")) {
        if (isPiece(63, "rook", "black")) rights += "k";
        if (isPiece(56, "rook", "black")) rights += "q";
    }
    return rights || "-";
}

/** The dialog's position: placement, the turn (White while none is chosen) and castling rights. */
export function dialogFen(placement: string, turn: Color | null, castling: string): string {
    return `${placement} ${turn === "black" ? "b" : "w"} ${castling || "-"} - 0 1`;
}

/** The FEN's placement field. */
export function placementOf(fen: string): string {
    return fen.trim().split(/\s+/)[0] ?? "";
}

/** The FEN's castling field ("-" when absent). */
export function castlingOf(fen: string): string {
    return fen.trim().split(/\s+/)[2] ?? "-";
}

/** Turns the dialog's position around and presets castling again for the turned placement. */
export function turnedDialogFen(fen: string, turn: Color | null): string {
    const placement = turnedPlacement(placementOf(fen));
    return dialogFen(placement, turn, presetCastling(placement));
}

/** Why a position cannot be analysed, or `null` when it can. */
export type PositionProblem =
    | "kings"
    | "backRankPawns"
    | "empty"
    | "oppositeCheck"
    | "impossibleCheck";

function problemOf(setup: Setup): PositionProblem | null {
    const result = Chess.fromSetup(setup);
    if (result.isOk) return null;
    switch (result.error.message) {
        case IllegalSetup.Empty:
            return "empty";
        case IllegalSetup.Kings:
            return "kings";
        case IllegalSetup.PawnsOnBackrank:
            return "backRankPawns";
        case IllegalSetup.OppositeCheck:
            return "oppositeCheck";
        default:
            return "impossibleCheck";
    }
}

/**
 * The problem to show for the dialog's position. Before a side to move is chosen only problems
 * that hold for either side are shown (kings, pawns on the first or last rank, an empty board):
 * a check that is wrong for one side is fine for the other.
 */
export function positionProblem(fen: string, turn: Color | null): PositionProblem | null {
    const parsed = parseFen(fen);
    if (parsed.isErr) return "kings";
    const setup = parsed.value;
    if (turn !== null) return problemOf({ ...setup, turn });
    const asWhite = problemOf({ ...setup, turn: "white" });
    const asBlack = problemOf({ ...setup, turn: "black" });
    return asWhite !== null && asBlack !== null ? asWhite : null;
}

/** Whether one castling right is set in the dialog's position. */
export function hasCastlingRight(fen: string, color: "w" | "b", side: "k" | "q"): boolean {
    const parsed = parseFen(fen);
    if (parsed.isErr) return false;
    const square = getCastlingSquare(parsed.value, color, side);
    return square !== undefined && parsed.value.castlingRights.has(square);
}

/** The dialog's position with one castling right switched; unchanged when it cannot exist. */
export function withCastlingRight(
    fen: string,
    color: "w" | "b",
    side: "k" | "q",
    value: boolean,
): string {
    const parsed = parseFen(fen);
    if (parsed.isErr) return fen;
    const square = getCastlingSquare(parsed.value, color, side);
    if (square === undefined) return fen;
    return makeFen({
        ...parsed.value,
        castlingRights: parsed.value.castlingRights.set(square, value),
    });
}

/** The page to show: the stored page within the book, the stored value kept as it is. */
export function effectivePage(stored: number, pageCount: number): number {
    if (pageCount < 1) return 1;
    return Math.min(Math.max(1, Math.floor(stored)), pageCount);
}

/** A box on a page in page units. */
export interface PageArea {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

/** The page box a pointer drag drew, in page units, or `null` when it is too small to hold a board. */
export function dragArea(
    start: { x: number; y: number },
    end: { x: number; y: number },
    width: number,
    height: number,
): PageArea | null {
    if (width <= 0 || height <= 0) return null;
    const toUnits = (value: number, size: number) =>
        Math.round(Math.min(Math.max(value / size, 0), 1) * BOOK_PAGE_UNITS);
    const x0 = toUnits(Math.min(start.x, end.x), width);
    const x1 = toUnits(Math.max(start.x, end.x), width);
    const y0 = toUnits(Math.min(start.y, end.y), height);
    const y1 = toUnits(Math.max(start.y, end.y), height);
    const minimum = 40;
    if (x1 - x0 < minimum || y1 - y0 < minimum) return null;
    return { x0, y0, x1, y1 };
}

/** How far down the page a diagram may end before the book's text may go on on the next page. */
export const NEXT_PAGE_FROM = (BOOK_PAGE_UNITS * 2) / 3;

/** Whether reading a diagram's moves also needs the page after it. */
export function needsNextPage(area: PageArea, page: number, pageCount: number): boolean {
    return area.y1 > NEXT_PAGE_FROM && page < pageCount;
}

/**
 * The book's moves as PGN text from the diagram's position: move numbers from the FEN's move number
 * and side to move, each variation after the move it replaces, and each move the book had but that
 * could not be played as a comment (`unclear` writes it) on the move where its line ends.
 */
export function bookMovesPgn(moves: BookMoves, unclear: (moves: string) => string): string {
    const out: string[] = [`[SetUp "1"]`, `[FEN "${moves.fen}"]`, ""];
    const words: string[] = [];
    // The marks come from the native reader without braces; the sentence around them is ours.
    const comment = (marks: readonly string[]) =>
        `{${unclear(marks.join(", ")).replace(/[{}]/g, "")}}`;
    if (moves.unclearAtStart.length > 0) words.push(comment(moves.unclearAtStart));
    const writeLine = (line: readonly BookMoves["line"][number][], firstPly: number) => {
        let numberNeeded = true;
        line.forEach((node, index) => {
            const ply = firstPly + index;
            const number = Math.floor(ply / 2) + 1;
            if (ply % 2 === 0) words.push(`${number}.`);
            else if (numberNeeded) words.push(`${number}...`);
            words.push(node.san);
            numberNeeded = false;
            if (node.unclear.length > 0) {
                words.push(comment(node.unclear));
                numberNeeded = true;
            }
            for (const variation of node.variations) {
                words.push("(");
                writeLine(variation, ply);
                words.push(")");
                numberNeeded = true;
            }
        });
    };
    writeLine(moves.line, rootHalfMoves(moves.fen));
    words.push("*");
    out.push(words.join(" "));
    return out.join("\n");
}
