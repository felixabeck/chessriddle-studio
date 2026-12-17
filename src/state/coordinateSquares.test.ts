import { describe, expect, test } from "vitest";
import { type CoordinateSquare, randomSquare, squareAt, squareChoices } from "./coordinateSquares";

/** Answers the given values in turn, then 0. */
const scripted = (...values: number[]) => {
    const rest = [...values];
    return () => rest.shift() ?? 0;
};

/** A small repeatable generator, so a property holds over many draws and never flakes. */
const seeded = (seed: number) => {
    let state = seed;
    return () => {
        state = (state * 16807) % 2147483647;
        return state / 2147483647;
    };
};

const ALL = "abcdefgh"
    .split("")
    .flatMap((file) =>
        [1, 2, 3, 4, 5, 6, 7, 8].map((rank) => `${file}${rank}` as CoordinateSquare),
    );

describe("the next square", () => {
    test("leaves out the previous file or the previous rank, whichever the coin says", () => {
        // Without the a-file the first file is b; without the first rank the first rank is 2.
        expect(randomSquare(scripted(0.49, 0, 0), "a1")).toBe("b1");
        expect(randomSquare(scripted(0.5, 0, 0), "a1")).toBe("a2");
        expect(randomSquare(scripted(0.999, 0.999))).toBe("h8");
    });

    test("is never the previous one and reaches the whole board", () => {
        const random = seeded(7);
        const seen = new Set<string>();
        let previous: CoordinateSquare | null = null;
        for (let draw = 0; draw < 2000; draw++) {
            const square = randomSquare(random, previous);
            expect(square).not.toBe(previous);
            seen.add(square);
            previous = square;
        }
        expect(seen.size).toBe(64);
    });
});

test("the six names form a block of neighbours around the answer, on every square", () => {
    const random = seeded(3);
    for (const answer of ALL)
        for (let draw = 0; draw < 20; draw++) {
            const choices = squareChoices(answer, random);
            expect(new Set(choices).size).toBe(6);
            expect(choices).toContain(answer);
            expect(choices.every((choice) => ALL.includes(choice))).toBe(true);
            const files = new Set(choices.map((choice) => choice[0])).size;
            const ranks = new Set(choices.map((choice) => choice[1])).size;
            expect([files, ranks].sort()).toEqual([2, 3]);
        }
});

test("a click names the square under it from either side of the board", () => {
    expect(squareAt(0, 799, 800, "white")).toBe("a1");
    expect(squareAt(450, 350, 800, "white")).toBe("e5");
    expect(squareAt(0, 799, 800, "black")).toBe("h8");
    expect(squareAt(450, 350, 800, "black")).toBe("d4");
    for (const [x, y] of [
        [-1, 5],
        [5, -1],
        [800, 5],
        [5, 800],
    ])
        expect(squareAt(x!, y!, 800, "white")).toBeNull();
    expect(squareAt(0, 0, 0, "white")).toBeNull();
});
