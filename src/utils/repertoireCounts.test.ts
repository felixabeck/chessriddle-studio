import { expect, test } from "vitest";
import { fixtureNode } from "@/tests/treeFixtures";
import { countSubtrees } from "./repertoireCounts";
import { defaultTree } from "./treeReducer";

test("countSubtrees counts nodes and lines at and below every node", () => {
    const root = defaultTree().root;
    const nf3 = fixtureNode("Nf3", { halfMoves: 3 });
    const bc4 = fixtureNode("Bc4", { halfMoves: 3 });
    const e5 = fixtureNode("e5", { halfMoves: 2, children: [nf3, bc4] });
    const e4 = fixtureNode("e4", { children: [e5] });
    const d4 = fixtureNode("d4");
    root.children = [e4, d4];

    const counts = countSubtrees(root);
    expect(counts.get(root)).toEqual({ nodes: 6, lines: 3 });
    expect(counts.get(e4)).toEqual({ nodes: 4, lines: 2 });
    expect(counts.get(e5)).toEqual({ nodes: 3, lines: 2 });
    expect(counts.get(nf3)).toEqual({ nodes: 1, lines: 1 });
    expect(counts.get(d4)).toEqual({ nodes: 1, lines: 1 });
    // A root without moves is one line of its own.
    const empty = defaultTree().root;
    expect(countSubtrees(empty).get(empty)).toEqual({ nodes: 1, lines: 1 });
});

test("countSubtrees walks a 20,000-move line without recursion", () => {
    const root = defaultTree().root;
    let node = root;
    for (let ply = 1; ply <= 20_000; ply += 1) {
        const child = fixtureNode(`m${ply}`, { halfMoves: ply });
        node.children = [child];
        node = child;
    }
    expect(countSubtrees(root).get(root)).toEqual({ nodes: 20_001, lines: 1 });
});
