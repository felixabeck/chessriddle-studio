import { expect, test } from "vitest";
import type { RepertoireChapterNode } from "@/state/repertoireIndex";
import { indexedNamedPositions } from "./repertoireCounts";
import {
    isSingleTreeRepertoire,
    nearestPositionName,
    repertoireLayoutOf,
    withSingleTreeLayout,
} from "./repertoireLayout";
import { defaultTree } from "./treeReducer";

test("a file is a single tree only as a repertoire with exactly one game tagged tree", () => {
    expect(isSingleTreeRepertoire({ type: "repertoire", games: 1, layout: "tree" })).toBe(true);
    // Two games with the tag: a second game that reached the file makes it chapters again.
    expect(isSingleTreeRepertoire({ type: "repertoire", games: 2, layout: "tree" })).toBe(false);
    expect(isSingleTreeRepertoire({ type: "repertoire", games: 0, layout: "tree" })).toBe(false);
    // Any other tag value, including another case, is a chapter repertoire.
    expect(isSingleTreeRepertoire({ type: "repertoire", games: 1, layout: "Tree" })).toBe(false);
    expect(isSingleTreeRepertoire({ type: "repertoire", games: 1, layout: "chapters" })).toBe(
        false,
    );
    expect(isSingleTreeRepertoire({ type: "repertoire", games: 1, layout: undefined })).toBe(false);
    expect(isSingleTreeRepertoire({ type: "game", games: 1, layout: "tree" })).toBe(false);
});

test("the tag is read from the unknown header tags", () => {
    const headers = defaultTree().headers;
    expect(repertoireLayoutOf(headers)).toBeUndefined();
    expect(repertoireLayoutOf({ other: { Section: "Main", RepertoireLayout: "tree" } })).toBe(
        "tree",
    );
});

test("marking a game as the single tree keeps its other headers and tags", () => {
    const headers = {
        ...defaultTree().headers,
        event: "Repertoire",
        other: { Section: "Main", RepertoireLayout: "chapters" },
    };
    const marked = withSingleTreeLayout(headers);
    expect(marked.event).toBe("Repertoire");
    expect(marked.other).toEqual({ Section: "Main", RepertoireLayout: "tree" });
    expect(repertoireLayoutOf(marked)).toBe("tree");
    // The input is not changed.
    expect(headers.other.RepertoireLayout).toBe("chapters");
});

test("the Library card lists a name below the named part whose leaf transposes into its line", () => {
    const node = (
        parent: number,
        boardState: string,
        path: number[],
        hasContinuation: boolean,
        name?: string,
    ): RepertoireChapterNode => ({
        boardState,
        parent,
        san: "x",
        path,
        halfMoves: path.length,
        hasContinuation,
        ...(name !== undefined ? { name } : {}),
    });
    const named = indexedNamedPositions([
        node(-1, "root", [], true),
        node(0, "d4", [0], true),
        node(1, "X", [0, 0], true),
        node(2, "h4", [0, 0, 0], false, "5. h4"),
        node(0, "c4", [1], true, "Grünfeld"),
        node(4, "X", [1, 0], false),
    ]);
    expect(named.map(({ name, depth, lines }) => [name, depth, lines])).toEqual([
        ["Grünfeld", 0, 1],
        ["5. h4", 1, 1],
    ]);
});

/** root → e4 [King pawn] → (e5 [Open] → Nf3, Nc3) | c5 ; root → d4 */
function indexedTree(): RepertoireChapterNode[] {
    const node = (
        parent: number,
        san: string | null,
        path: number[],
        name?: string,
    ): RepertoireChapterNode => ({
        boardState: `b${path.join("")}`,
        parent,
        san,
        path,
        halfMoves: path.length,
        hasContinuation: false,
        ...(name !== undefined ? { name } : {}),
    });
    const nodes = [
        node(-1, null, []),
        node(0, "e4", [0], "King pawn"),
        node(1, "e5", [0, 0], "Open"),
        node(2, "Nf3", [0, 0, 0]),
        node(2, "Nc3", [0, 0, 1]),
        node(1, "c5", [0, 1]),
        node(0, "d4", [1]),
    ];
    for (const { parent } of nodes) if (parent >= 0) nodes[parent].hasContinuation = true;
    return nodes;
}

test("named positions of an indexed tree come in tree order with nesting and line counts", () => {
    const named = indexedNamedPositions(indexedTree());
    expect(named).toEqual([
        {
            path: [0],
            boardState: "b0",
            name: "King pawn",
            line: expect.any(Function),
            depth: 0,
            lines: 3,
        },
        {
            path: [0, 0],
            boardState: "b00",
            name: "Open",
            line: expect.any(Function),
            depth: 1,
            lines: 2,
        },
    ]);
    // Each one's moves from the start, followed up the parent indices.
    expect(named[0].line()).toEqual([{ san: "e4", halfMoves: 1 }]);
    expect(named[1].line()).toEqual([
        { san: "e4", halfMoves: 1 },
        { san: "e5", halfMoves: 2 },
    ]);
});

test("a stray name on the root is not listed", () => {
    const nodes = indexedTree();
    nodes[0] = { ...nodes[0], name: "Root" };
    // Nor does it indent the named positions below it.
    expect(indexedNamedPositions(nodes).map((entry) => [entry.name, entry.depth])).toEqual([
        ["King pawn", 0],
        ["Open", 1],
    ]);
});

test("the nearest named position at or above a node titles it", () => {
    const nodes = indexedTree();
    expect(nearestPositionName(nodes, 3)).toBe("Open");
    expect(nearestPositionName(nodes, 2)).toBe("Open");
    expect(nearestPositionName(nodes, 5)).toBe("King pawn");
    expect(nearestPositionName(nodes, 6)).toBeUndefined();
    expect(nearestPositionName(nodes, 0)).toBeUndefined();
    expect(nearestPositionName(nodes, 99)).toBeUndefined();
});

test("a named position's line ends even when a malformed index points a node at itself", () => {
    const nodes = indexedTree();
    // "Open" (index 2) names itself as its parent: the walk stops there instead of looping.
    nodes[2] = { ...nodes[2], parent: 2 };
    const open = indexedNamedPositions(nodes).find((named) => named.name === "Open");
    expect(open?.line()).toEqual([{ san: "e5", halfMoves: 2 }]);
});
