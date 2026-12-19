import { describe, expect, test } from "vitest";
import type { TreeNode } from "@/utils/treeReducer";
import { MAX_REVIEW_EVALUATIONS_BYTES, reviewEvaluationsText } from "./reviewEvaluations";

type Value = { cp: number } | { mate: number } | null;

/** A main line whose nodes carry `values`, the first for the start position at `startPly`. */
function line(values: readonly Value[], depths: readonly (number | null)[] = [], startPly = 0) {
    const nodes = values.map((value, index) => ({
        halfMoves: startPly + index,
        depth: depths[index] ?? null,
        score:
            value === null
                ? null
                : {
                      value:
                          "cp" in value
                              ? { type: "cp", value: value.cp }
                              : { type: "mate", value: value.mate },
                      wdl: null,
                  },
        children: [] as unknown[],
    }));
    nodes.forEach((node, index) => {
        if (nodes[index + 1]) node.children = [nodes[index + 1]];
    });
    return nodes[0] as unknown as TreeNode;
}

const HALF_SECOND = { engine: "Stockfish 19", goMode: { t: "Time", c: 500 } } as const;
const bytes = (text: string) => new TextEncoder().encode(text).length;

describe("reviewEvaluationsText", () => {
    test("names the engine, its limit and depths, and the evaluation after every move", () => {
        const root = line(
            [{ cp: 20 }, { cp: 35 }, { cp: -110 }, { mate: 3 }, { mate: -2 }, { cp: 0 }],
            [19, 18, 26, 12, 20, null],
        );
        expect(reviewEvaluationsText(root, HALF_SECOND)).toBe(
            [
                "The review was made by Stockfish 19, 0.5 s per position, typical depth 19 (from 12 to 26).",
                "Evaluation after each move in pawns from White's view (before the first move +0.20), White's move first:",
                "1. +0.35 -1.10 2. +M3 -M2 3. 0.00",
            ].join("\n"),
        );
    });

    test("a game that starts with Black's move and a missing value keep the numbering", () => {
        const text = reviewEvaluationsText(line([null, { cp: 10 }, null, { cp: 30 }], [], 21), {
            engine: "E",
            goMode: { t: "Depth", c: 24 },
        });
        expect(text).toContain("The review was made by E, to depth 24 per position.");
        expect(text).toContain("(before the first move –)");
        expect(text.endsWith("11... +0.10 12. – +0.30")).toBe(true);
    });

    test("a limit in nodes is named, and an even number of depths has a whole typical depth", () => {
        expect(
            reviewEvaluationsText(line([{ cp: 1 }, { cp: 1 }], [10, 13]), {
                engine: "E",
                goMode: { t: "Nodes", c: 100_000 },
            }),
        ).toContain("100000 nodes per position, typical depth 12 (from 10 to 13)");
    });

    test("the longest reviewed game fits whole", () => {
        const text = reviewEvaluationsText(
            line(Array.from({ length: 401 }, () => ({ cp: -110 }))),
            HALF_SECOND,
        );
        expect(bytes(text)).toBeLessThanOrEqual(MAX_REVIEW_EVALUATIONS_BYTES);
        expect(text).toContain("200. -1.10 -1.10");
        expect(text).not.toContain("left out");
    });

    test("an engine's name of any length keeps the text within its bound", () => {
        const text = reviewEvaluationsText(line([{ cp: 1 }, { cp: 1 }]), {
            ...HALF_SECOND,
            engine: "Ü".repeat(4000),
        });
        expect(bytes(text)).toBeLessThan(600);
        expect(text).toContain("1. +0.01");
    });

    test("over the bound whole moves are left out from the end, and the text says how many", () => {
        const text = reviewEvaluationsText(
            line(Array.from({ length: 41 }, () => ({ cp: 50 }))),
            HALF_SECOND,
            420,
        );
        expect(bytes(text)).toBeLessThanOrEqual(420);
        const left = Number(/last (\d+) moves were left out/.exec(text)![1]);
        expect(left).toBeGreaterThan(0);
        expect(text).toContain(`${20 - left}. +0.50 +0.50\n`);
        expect(text).not.toContain(`${21 - left}. `);
    });
});
