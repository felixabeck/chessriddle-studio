import { expect, test, vi } from "vitest";
import { distinguishingLines, type LineMove } from "./namedPositionLines";

/** "e4 c6 d4" from ply `start + 1` on. */
function line(sans: string, start = 0): LineMove[] {
    return sans.split(" ").map((san, index) => ({ san, halfMoves: start + index + 1 }));
}

const entry = (name: string, sans: string, start = 0) => ({
    name,
    line: () => line(sans, start),
});

const sans = (result: ReturnType<typeof distinguishingLines>[number]) =>
    result && { moves: result.moves.map((move) => move.san).join(" "), elided: result.elided };

test("a name the list holds once gets no line and its moves are never asked for", () => {
    const unique = { name: "Sicilian", line: vi.fn(() => line("e4 c5")) };
    expect(distinguishingLines([unique, entry("French", "e4 e6")])).toEqual([null, null]);
    expect(unique.line).not.toHaveBeenCalled();
});

test("equal names on different moves show just their move", () => {
    // "abgelehnt" under the Morra Gambit, as in Felix's White tree.
    const result = distinguishingLines([
        entry("Morra Gambit", "e4 c5 d4 cxd4 c3"),
        entry("abgelehnt", "e4 c5 d4 cxd4 c3 Nf6"),
        entry("abgelehnt", "e4 c5 d4 cxd4 c3 d3"),
        entry("abgelehnt", "e4 c5 d4 e6"),
    ]);
    expect(result.map(sans)).toEqual([
        null,
        { moves: "Nf6", elided: false },
        { moves: "d3", elided: false },
        { moves: "e6", elided: false },
    ]);
    expect(result[1]?.moves).toEqual([{ san: "Nf6", halfMoves: 6 }]);
});

test("equal names on the same move reach back to where their lines part", () => {
    // "Abtausch" twice under the Caro-Kann and "Holländisch" after 1. d4 and 1. Nf3 (Black tree).
    const result = distinguishingLines([
        entry("Abtausch", "e4 c6 d4 d5 exd5"),
        entry("Abtausch", "e4 c6 Nf3 d5 exd5"),
        entry("Holländisch", "d4 f5"),
        entry("Holländisch", "Nf3 f5"),
    ]);
    expect(result.map(sans)).toEqual([
        { moves: "d4 d5 exd5", elided: false },
        { moves: "Nf3 d5 exd5", elided: false },
        { moves: "d4 f5", elided: false },
        { moves: "Nf3 f5", elided: false },
    ]);
});

test("in a group of three, each entry reaches back only as far as it needs", () => {
    const result = distinguishingLines([
        entry("Main line", "e4 c6 d4 d5 e5"),
        entry("Main line", "e4 c6 Nf3 d5 e5"),
        entry("Main line", "e4 c6 d4 d5 exd5"),
    ]);
    expect(result.map(sans)).toEqual([
        { moves: "d4 d5 e5", elided: false },
        { moves: "Nf3 d5 e5", elided: false },
        { moves: "exd5", elided: false },
    ]);
});

test("the same move at another move number already tells two entries apart", () => {
    const result = distinguishingLines([
        entry("Leningrad", "f4 d5 Nf3 g6"),
        entry("Leningrad", "f4 g6"),
    ]);
    expect(result.map(sans)).toEqual([
        { moves: "g6", elided: false },
        { moves: "g6", elided: false },
    ]);
    expect(result.map((item) => item?.moves[0].halfMoves)).toEqual([4, 2]);
});

test("a line that must reach back further than three moves shows its first and last move", () => {
    const result = distinguishingLines([
        entry("Open Sicilian", "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6"),
        entry("Open Sicilian", "e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nf6"),
    ]);
    expect(result.map(sans)).toEqual([
        { moves: "d6 Nf6", elided: true },
        { moves: "e6 Nf6", elided: true },
    ]);
    expect(result[0]?.moves.map((move) => move.halfMoves)).toEqual([4, 8]);
});

test("an end of exactly three moves is shown whole, one of four already elided", () => {
    const three = distinguishingLines([
        entry("Open Sicilian", "e4 c5 Nf3 d6 d4 cxd4"),
        entry("Open Sicilian", "e4 c5 Nf3 e6 d4 cxd4"),
    ]);
    expect(three.map(sans)).toEqual([
        { moves: "d6 d4 cxd4", elided: false },
        { moves: "e6 d4 cxd4", elided: false },
    ]);
    const four = distinguishingLines([
        entry("Open Sicilian", "e4 c5 Nf3 d6 d4 cxd4 Nxd4"),
        entry("Open Sicilian", "e4 c5 Nf3 e6 d4 cxd4 Nxd4"),
    ]);
    expect(four.map(sans)).toEqual([
        { moves: "d6 Nxd4", elided: true },
        { moves: "e6 Nxd4", elided: true },
    ]);
});

test("plies counted from a Black-to-move start stay as the line gives them", () => {
    const result = distinguishingLines([
        entry("Line", "c5 Nf3 d6", 1),
        entry("Line", "e6 Nf3 d6", 1),
    ]);
    expect(result[0]?.moves).toEqual([
        { san: "c5", halfMoves: 2 },
        { san: "Nf3", halfMoves: 3 },
        { san: "d6", halfMoves: 4 },
    ]);
});

test("two long lines that part and end on the same moves but differ between show their whole end", () => {
    // The first and third part from the others at 2... d6, the second and fourth at 2... e6, and
    // all four end on 5. Nc3: elided, the first two and the last two would read the same.
    const result = distinguishingLines([
        entry("Sicilian", "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3"),
        entry("Sicilian", "e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nf6 Nc3"),
        entry("Sicilian", "e4 c5 Nf3 d6 c3 cxd4 Nxd4 Nf6 Nc3"),
        entry("Sicilian", "e4 c5 Nf3 e6 c3 cxd4 Nxd4 Nf6 Nc3"),
    ]);
    expect(result.map(sans)).toEqual([
        { moves: "d6 d4 cxd4 Nxd4 Nf6 Nc3", elided: false },
        { moves: "e6 d4 cxd4 Nxd4 Nf6 Nc3", elided: false },
        { moves: "d6 c3 cxd4 Nxd4 Nf6 Nc3", elided: false },
        { moves: "e6 c3 cxd4 Nxd4 Nf6 Nc3", elided: false },
    ]);
});

test("elided labels stay short while no other label of the name looks the same", () => {
    const result = distinguishingLines([
        entry("Sicilian", "e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3"),
        entry("Sicilian", "e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nf6 Nc3"),
        entry("Sicilian", "e4 c5 Nf3 d6 c3 cxd4 Nxd4 Nf6 Nc3"),
    ]);
    expect(result.map(sans)).toEqual([
        { moves: "d6 Nc3", elided: true },
        { moves: "e6 Nc3", elided: true },
        { moves: "c3 Nc3", elided: true },
    ]);
});

test("an entry without moves gets no label, and two entries on one line both show it whole", () => {
    const empty = { name: "Root", line: () => [] };
    expect(distinguishingLines([empty, empty])).toEqual([null, null]);
    // A tree never holds one path twice; should it, both show their whole line.
    expect(
        distinguishingLines([entry("Twice", "e4 e5"), entry("Twice", "e4 e5")]).map(sans),
    ).toEqual([
        { moves: "e4 e5", elided: false },
        { moves: "e4 e5", elided: false },
    ]);
    // Also when the line is longer than an elided label would show.
    expect(
        distinguishingLines([
            entry("Twice", "e4 e5 Nf3 Nc6 Bb5"),
            entry("Twice", "e4 e5 Nf3 Nc6 Bb5"),
        ]).map(sans),
    ).toEqual([
        { moves: "e4 e5 Nf3 Nc6 Bb5", elided: false },
        { moves: "e4 e5 Nf3 Nc6 Bb5", elided: false },
    ]);
});
