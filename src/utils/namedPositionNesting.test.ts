import { expect, test } from "vitest";
import { listParents, nestNamedPositions, type NestingNode } from "./namedPositionNesting";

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

test("a leaf that repeats a position of its own line leads on to the other line, not back", () => {
    // The Part's line repeats X and ends there; X also stands in an unnamed line with a name below.
    const nodes = tree([
        [-1, "root"],
        [0, "X"],
        [1, "a", "Part"],
        [2, "X"],
        [1, "b", "Beside the part"],
        [0, "c"],
        [5, "X"],
        [6, "h4", "Reached from the part"],
    ]);
    expect(listed(nodes)).toEqual([
        ["Part", 0],
        ["Reached from the part", 1],
        ["Beside the part", 0],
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

test("ranked siblings come first by rank, the others after them in tree order", () => {
    const nodes = tree([
        [-1, "root"],
        [0, "e4", "King pawn"],
        [1, "e5", "Open"],
        [1, "c5", "Sicilian"],
        [1, "e6", "French"],
        [0, "d4", "Queen pawn"],
        [0, "c4", "English"],
    ]);
    nodes[6].order = 1; // English
    nodes[1].order = 2; // King pawn
    nodes[4].order = 1; // French, ranked inside King pawn's group
    expect(listed(nodes)).toEqual([
        ["English", 0],
        ["King pawn", 0],
        ["French", 1],
        ["Open", 1],
        ["Sicilian", 1],
        ["Queen pawn", 0],
    ]);
    // Equal ranks keep tree order.
    nodes[6].order = 2;
    expect(listed(nodes).map(([name]) => name)).toEqual([
        "King pawn",
        "French",
        "Open",
        "Sicilian",
        "English",
        "Queen pawn",
    ]);
});

test("a name nested through a transposition is ordered among its new siblings", () => {
    // "QGD" has no named ancestor; the leaf of the Queen's pawn part transposes into its line, so
    // it is listed below "Queen pawn" beside "Slav", and its rank orders it there.
    const nodes = tree([
        [-1, "root"],
        [0, "d4", "Queen pawn"],
        [1, "d5"],
        [2, "c4"],
        [3, "c6", "Slav"],
        [3, "X"],
        [0, "c4"],
        [6, "d5"],
        [7, "X"],
        [8, "e6", "QGD"],
    ]);
    expect(listed(nodes)).toEqual([
        ["Queen pawn", 0],
        ["Slav", 1],
        ["QGD", 1],
    ]);
    nodes[9].order = 1;
    expect(listed(nodes)).toEqual([
        ["Queen pawn", 0],
        ["QGD", 1],
        ["Slav", 1],
    ]);
});

test("listParents gives each entry the entry it is listed below", () => {
    expect(
        listParents([{ depth: 0 }, { depth: 1 }, { depth: 2 }, { depth: 1 }, { depth: 0 }]),
    ).toEqual([-1, 0, 1, 0, -1]);
    expect(listParents([])).toEqual([]);
});
