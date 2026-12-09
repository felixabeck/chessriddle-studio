import { expect, test } from "vitest";
import { nestNamedPositions, type NestingNode } from "./namedPositionNesting";

/** A pre-order node list from `[parent, boardState, name?]` rows; continuations are derived. */
function tree(rows: readonly (readonly [number, string, string?])[]): NestingNode[] {
    const nodes: NestingNode[] = rows.map(([parent, boardState, name]) => ({
        parent,
        boardState,
        hasContinuation: false,
        ...(name !== undefined ? { name } : {}),
    }));
    for (const node of nodes) if (node.parent >= 0) nodes[node.parent].hasContinuation = true;
    return nodes;
}

const listed = (nodes: NestingNode[]) =>
    nestNamedPositions(nodes).map(({ index, depth }) => [nodes[index].name, depth]);

test("without a transposition, names nest by their own path in tree order", () => {
    const nodes = tree([
        [-1, "root"],
        [0, "e4", "King pawn"],
        [1, "e5", "Open"],
        [2, "Nf3"],
        [0, "d4", "Queen pawn"],
    ]);
    expect(listed(nodes)).toEqual([
        ["King pawn", 0],
        ["Open", 1],
        ["Queen pawn", 0],
    ]);
});

test("a name in an unnamed line is listed below the named part whose leaf transposes into it", () => {
    // Row 69: the analysed line (1.d4 … X …) comes first and carries no name; the Grünfeld part
    // ends in a leaf on X, so "5. h4", named in the analysed line, belongs to the Grünfeld part.
    const nodes = tree([
        [-1, "root"],
        [0, "d4"],
        [1, "X"],
        [2, "h4", "5. h4"],
        [3, "after-h4"],
        [2, "Bg2"],
        [0, "c4", "Grünfeld"],
        [6, "X"],
    ]);
    expect(listed(nodes)).toEqual([
        ["Grünfeld", 0],
        ["5. h4", 1],
    ]);
});

test("the transposition is found from any position above the name, and the name's own part follows", () => {
    const nodes = tree([
        [-1, "root"],
        [0, "d4"],
        [1, "X"],
        [2, "Nf3"],
        [3, "h4", "5. h4"],
        [4, "h5", "5. h4 h5"],
        [0, "c4", "Grünfeld"],
        [6, "g6", "Grünfeld g6"],
        [7, "X"],
    ]);
    expect(listed(nodes)).toEqual([
        ["Grünfeld", 0],
        ["Grünfeld g6", 1],
        ["5. h4", 2],
        ["5. h4 h5", 3],
    ]);
});

test("a leaf that transposes into the named position itself nests it", () => {
    const nodes = tree([
        [-1, "root"],
        [0, "d4"],
        [1, "X", "X named"],
        [2, "h4"],
        [0, "c4", "Grünfeld"],
        [4, "X"],
    ]);
    expect(listed(nodes)).toEqual([
        ["Grünfeld", 0],
        ["X named", 1],
    ]);
});

test("a name inside a named part keeps that part even when a leaf transposes into its line", () => {
    const nodes = tree([
        [-1, "root"],
        [0, "c4", "English"],
        [1, "X"],
        [2, "h4", "5. h4"],
        [0, "d4", "Grünfeld"],
        [4, "X"],
    ]);
    expect(listed(nodes)).toEqual([
        ["English", 0],
        ["5. h4", 1],
        ["Grünfeld", 0],
    ]);
});

test("a leaf that is not in a named part, or lies inside the name's own part, nests nothing", () => {
    const nodes = tree([
        [-1, "root"],
        [0, "d4"],
        [1, "X"],
        [2, "h4", "5. h4"],
        // A repetition below the name leads back to X: inside the name's own part.
        [3, "back", "Back"],
        [4, "X"],
        // A leaf on X in an unnamed line.
        [0, "c4"],
        [6, "X"],
    ]);
    expect(listed(nodes)).toEqual([
        ["5. h4", 0],
        ["Back", 1],
    ]);
});

test("a nesting cycle through repetitions puts the later name at the top level", () => {
    const nodes = tree([
        [-1, "root"],
        [0, "PA"],
        [1, "QA", "A"],
        [2, "PB"],
        [0, "PB"],
        [4, "QB", "B"],
        [5, "PA"],
    ]);
    expect(listed(nodes)).toEqual([
        ["B", 0],
        ["A", 1],
    ]);
});

test("a leaf transposes only into the first continuing occurrence of its position", () => {
    const nodes = tree([
        [-1, "root"],
        [0, "a"],
        [1, "X"],
        [2, "x1"],
        [0, "b"],
        [4, "X"],
        [5, "h4", "Second X"],
        [0, "c", "Part"],
        [7, "X"],
    ]);
    // The leaf continues at the first X with moves (under "a"), not at the second one.
    expect(listed(nodes)).toEqual([
        ["Second X", 0],
        ["Part", 0],
    ]);
});

test("the root's name is never listed and never counts as a part", () => {
    const nodes = tree([
        [-1, "root", "Root"],
        [0, "e4", "King pawn"],
    ]);
    expect(listed(nodes)).toEqual([["King pawn", 0]]);
});
