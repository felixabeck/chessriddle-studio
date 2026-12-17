import type { Key } from "@lichess-org/chessground/types";

/** A square of the board by its name. */
export type CoordinateSquare = Exclude<Key, "a0">;

const FILES = ["a", "b", "c", "d", "e", "f", "g", "h"] as const;
const RANKS = ["1", "2", "3", "4", "5", "6", "7", "8"] as const;
const BOARD_SIZE = 8;

type Random = () => number;

const pick = <T>(items: readonly T[], random: Random): T =>
    items[Math.floor(random() * items.length)]!;

/**
 * The next square to ask for, chosen as the website and Lichess do: never the previous one, because
 * either its file or its rank is left out, and which of the two is a coin toss.
 */
export function randomSquare(
    random: Random,
    previous: CoordinateSquare | null = null,
): CoordinateSquare {
    const withoutFile = previous !== null && random() < 0.5;
    const files = withoutFile ? FILES.filter((file) => file !== previous[0]) : FILES;
    const ranks =
        previous !== null && !withoutFile ? RANKS.filter((rank) => rank !== previous[1]) : RANKS;
    return `${pick(files, random)}${pick(ranks, random)}`;
}

/**
 * Six names to choose the answer from, as on the website: a window of three by two or two by three
 * squares around it, so every wrong name is a neighbour, in random order.
 */
export function squareChoices(answer: CoordinateSquare, random: Random): CoordinateSquare[] {
    const wide = random() < 0.5;
    const start = (coordinate: number, length: number) => {
        const first = Math.max(0, coordinate - length + 1);
        const last = Math.min(coordinate, BOARD_SIZE - length);
        return first + Math.floor(random() * (last - first + 1));
    };
    const width = wide ? 3 : 2;
    const height = wide ? 2 : 3;
    const firstFile = start(answer.charCodeAt(0) - "a".charCodeAt(0), width);
    const firstRank = start(Number(answer[1]) - 1, height);
    const choices = FILES.slice(firstFile, firstFile + width).flatMap((file) =>
        RANKS.slice(firstRank, firstRank + height).map(
            (rank): CoordinateSquare => `${file}${rank}`,
        ),
    );
    for (let index = choices.length - 1; index > 0; index--) {
        const other = Math.floor(random() * (index + 1));
        [choices[index], choices[other]] = [choices[other]!, choices[index]!];
    }
    return choices;
}

/** The square at a point of the painted board, both measured from its top left corner. */
export function squareAt(
    x: number,
    y: number,
    size: number,
    side: "white" | "black",
): CoordinateSquare | null {
    if (size <= 0 || x < 0 || y < 0 || x >= size || y >= size) return null;
    const column = Math.floor((x / size) * BOARD_SIZE);
    const row = Math.floor((y / size) * BOARD_SIZE);
    const file = FILES[side === "white" ? column : BOARD_SIZE - 1 - column]!;
    const rank = RANKS[side === "white" ? BOARD_SIZE - 1 - row : row]!;
    return `${file}${rank}`;
}
