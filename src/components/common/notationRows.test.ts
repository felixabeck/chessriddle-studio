import { describe, expect, test } from "vitest";
import { fixtureNode } from "@/tests/treeFixtures";
import {
    buildNotationRows,
    focusTokens,
    foldKeysOnPath,
    hasFoldPoint,
    hiddenParentKeysOnPath,
    lineKeysOnPath,
    linePath,
    NOTATION_ROW_MAX_MOVES,
    pathForNotationNode,
    resolveFocusPath,
    variationCollapseKey,
    widenFocusToCursor,
    type NotationMove,
    type NotationRow,
} from "./notationRows";
import { countSubtrees } from "@/utils/repertoireCounts";
import { createOpenVariationCheck } from "@/state/openVariations";
import { openingLine } from "@/utils/tests/openingLine";
import { defaultTree, getNodeAtPath, type TreeNode } from "@/utils/treeReducer";
import { formatMoveNumber } from "@/utils/format";

function variedTree() {
    const root = defaultTree().root;
    const e4 = fixtureNode("e4");
    const e5 = fixtureNode("e5", { halfMoves: 2 });
    const d4 = fixtureNode("d4");
    const c5 = fixtureNode("c5", { halfMoves: 2 });
    const nf3 = fixtureNode("Nf3", { halfMoves: 3 });
    const nc6 = fixtureNode("Nc6", { halfMoves: 4 });
    const bb5 = fixtureNode("Bb5", { halfMoves: 5 });
    const a6 = fixtureNode("a6", { halfMoves: 6 });
    root.children = [e4, d4];
    e4.children = [e5, c5];
    e5.children = [nf3];
    nf3.children = [nc6];
    nc6.children = [bb5];
    bb5.children = [a6];
    return { root, e4, e5, d4, c5, nf3, nc6, bb5, a6 };
}

function moveNames(rows: NotationRow[]) {
    return rows.flatMap((row) => {
        if (row.type === "moves") return row.moves.map((move) => move.node.san);
        if (row.type === "table") {
            return [row.white?.node.san, row.black?.node.san].filter(
                (san): san is string => san !== undefined,
            );
        }
        return [];
    });
}

/** The fold states with the side lines of these keys folded. */
function folded(...keys: string[]) {
    return { states: new Map(keys.map((key) => [key, true])) };
}

function lineHeads(rows: NotationRow[]) {
    return rows.flatMap((row) => (row.type === "moves" && row.lineHead ? [row.lineHead] : []));
}

describe("buildNotationRows", () => {
    test.each([false, true])(
        "hidden engine lines leave no trace beside the player's own lines (table: %s)",
        (tableView) => {
            const tree = variedTree();
            const c4 = fixtureNode("c4");
            c4.reportLine = true;
            tree.root.children.push(c4);
            tree.c5.reportLine = true;
            const names = (showEngineLines?: boolean) =>
                moveNames(
                    buildNotationRows(tree.root, {
                        tableView,
                        showComments: true,
                        showDiagrams: true,
                        showVariations: true,
                        showEngineLines,
                    }).rows,
                );
            expect(names()).toEqual(expect.arrayContaining(["d4", "c4", "c5"]));
            expect(names(false)).toEqual(
                expect.arrayContaining(["e4", "d4", "e5", "Nf3", "Nc6", "Bb5", "a6"]),
            );
            expect(names(false)).not.toContain("c4");
            expect(names(false)).not.toContain("c5");

            // With nothing but engine lines at a move, the rows are those of a game without them.
            const plain = variedTree();
            plain.root.children = [plain.e4];
            plain.e4.children = [plain.e5];
            const only = variedTree();
            only.d4.reportLine = true;
            only.c5.reportLine = true;
            const shape = (root: TreeNode) =>
                buildNotationRows(root, {
                    tableView,
                    showComments: true,
                    showDiagrams: true,
                    showVariations: true,
                    showEngineLines: false,
                }).rows.map((row) => moveNames([row]));
            expect(shape(only.root)).toEqual(shape(plain.root));
        },
    );

    test.each([false, true])(
        "numbers a resumed black move after expanded and collapsed variations (analysis: %s)",
        (analysis) => {
            const tree = variedTree();
            tree.e5.children.push(fixtureNode("Bc4", { halfMoves: 3 }));
            if (analysis) tree.e5.gameEnd = {};
            for (const collapsed of [false, true]) {
                const model = buildNotationRows(tree.root, {
                    tableView: false,
                    showComments: false,
                    showDiagrams: true,
                    showVariations: true,
                    lineFolds: { states: new Map(), foldByDefault: collapsed },
                });
                const row = model.rows[model.rowForNode.get(tree.nc6)!];
                expect(row).toMatchObject({
                    type: "moves",
                    depth: 0,
                    moves: [
                        { node: tree.nc6, first: true, analysis },
                        { node: tree.bb5, first: false },
                        { node: tree.a6, first: false },
                    ],
                });
                if (row.type !== "moves") throw new Error("Expected inline notation");
                const move = row.moves[0];
                expect(
                    `${move.first ? formatMoveNumber(move.node.halfMoves) : ""} ${move.node.san}`,
                ).toBe("2... Nc6");
            }
        },
    );

    test("anchors resumed black numbering to a black-to-move root FEN", () => {
        const root = defaultTree("8/8/8/8/8/8/8/K6k b - - 0 23").root;
        const first = fixtureNode("Kh2", { halfMoves: root.halfMoves + 1 });
        const white = fixtureNode("Ka2", { halfMoves: first.halfMoves + 1 });
        const alternative = fixtureNode("Kb1", { halfMoves: white.halfMoves });
        const resumed = fixtureNode("Kh3", { halfMoves: white.halfMoves + 1 });
        root.children = [first];
        first.children = [white, alternative];
        white.children = [resumed];
        const model = buildNotationRows(root, {
            tableView: false,
            showComments: false,
            showDiagrams: true,
            showVariations: true,
        });
        const row = model.rows[model.rowForNode.get(resumed)!];
        expect(row).toMatchObject({ type: "moves", moves: [{ node: resumed, first: true }] });
        expect(formatMoveNumber(resumed.halfMoves)).toBe("24...");
    });

    test.each([false, true])(
        "places the end after its move, comment and alternatives before analysis (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            tree.e5.gameEnd = { termination: "Abandoned" };
            tree.e5.comment = "Last played move";
            const laterAlternative = fixtureNode("Nc3", { halfMoves: 3 });
            const nestedAlternative = fixtureNode("d3", { halfMoves: 3 });
            tree.e5.children.push(laterAlternative);
            tree.c5.children = [fixtureNode("c3", { halfMoves: 3 }), nestedAlternative];
            const model = buildNotationRows(tree.root, {
                tableView,
                showComments: true,
                showDiagrams: true,
                showVariations: true,
            });
            const boundary = model.rows.findIndex((row) => row.type === "gameEnd");
            expect(model.rows.filter((row) => row.type === "gameEnd")).toEqual([
                expect.objectContaining({ type: "gameEnd", hasAnalysis: true }),
            ]);
            expect(model.rowForNode.get(tree.e5)).toBeLessThan(boundary);
            expect(model.rowForNode.get(tree.c5)).toBeLessThan(boundary);
            expect(model.rowForNode.get(nestedAlternative)).toBeLessThan(boundary);
            expect(model.rowForNode.get(tree.nf3)).toBeGreaterThan(boundary);
            const expectedComments = tableView
                ? [{ type: "comment", comment: "Last played move", annotatedNode: tree.e5 }]
                : [];
            expect(
                model.rows.slice(0, boundary).flatMap((row) =>
                    row.type === "comment"
                        ? [
                              {
                                  type: row.type,
                                  comment: row.comment,
                                  annotatedNode: row.annotatedNode,
                              },
                          ]
                        : [],
                ),
            ).toEqual(expectedComments);
            for (const row of model.rows) {
                const moves =
                    row.type === "moves"
                        ? row.moves
                        : row.type === "table"
                          ? [row.white, row.black].filter((move) => move !== null)
                          : [];
                for (const move of moves) {
                    expect(move.analysis).toBe(
                        [tree.nf3, tree.nc6, tree.bb5, tree.a6, laterAlternative].includes(
                            move.node,
                        ),
                    );
                }
            }
        },
    );

    test.each([false, true])(
        "splits a white end before the black reply even without comments or variations (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            tree.e4.gameEnd = {};
            const model = buildNotationRows(tree.root, {
                tableView,
                showComments: false,
                showDiagrams: true,
                showVariations: false,
            });
            expect(model.rows[1]).toMatchObject({ type: "gameEnd", hasAnalysis: true });
            expect(model.rowForNode.get(tree.e4)).toBe(0);
            expect(model.rowForNode.get(tree.e5)).toBe(2);
            const expectedFirstRow = tableView
                ? {
                      type: "table",
                      white: { node: tree.e4, analysis: false },
                      black: null,
                      splitRow: true,
                  }
                : { type: "moves", moves: [{ node: tree.e4, analysis: false }] };
            expect(model.rows[0]).toMatchObject(expectedFirstRow);
        },
    );

    test.each([false, true])(
        "keeps a leaf end and collapsed alternatives before its boundary (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            tree.e5.gameEnd = {};
            tree.e5.children = [];
            tree.c5.comment = "The Sicilian";
            const model = buildNotationRows(tree.root, {
                tableView,
                showComments: true,
                showDiagrams: true,
                showVariations: true,
                lineFolds: folded("a3 a6 h3", variationCollapseKey(tree.root, [0, 1])),
            });
            expect(model.rows.at(-1)).toMatchObject({ type: "gameEnd", hasAnalysis: false });
            expect(model.rows.at(-2)).toMatchObject({
                type: "moves",
                lineHead: { node: tree.c5, folded: true },
            });
        },
    );

    test.each([false, true])(
        "ignores root and variation flags without an effective end (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            tree.root.gameEnd = {};
            tree.c5.gameEnd = {};
            const model = buildNotationRows(tree.root, {
                tableView,
                showComments: true,
                showDiagrams: true,
                showVariations: true,
            });
            expect(model.rows.some((row) => row.type === "gameEnd")).toBe(false);
            expect(
                model.rows
                    .flatMap((row) =>
                        row.type === "moves"
                            ? row.moves
                            : row.type === "table"
                              ? [row.white, row.black].filter((move) => move !== null)
                              : [],
                    )
                    .some((move) => move.analysis),
            ).toBe(false);
        },
    );

    test("collapses a variation by the full move sequence, not SAN or an index path", () => {
        const root = defaultTree().root;
        const e4 = fixtureNode("e4");
        const e5 = fixtureNode("e5", { halfMoves: 2 });
        const nf3 = fixtureNode("Nf3", { halfMoves: 3 });
        const nc6 = fixtureNode("Nc6", { halfMoves: 4 });
        const bc5 = fixtureNode("Bc5", { halfMoves: 4 });
        const d4 = fixtureNode("d4");
        const d4e5 = fixtureNode("e5", { halfMoves: 2 });
        const d4nf3 = fixtureNode("Nf3", { halfMoves: 3 });
        const d4nc6 = fixtureNode("Nc6", { halfMoves: 4 });
        const d4d6 = fixtureNode("d6", { halfMoves: 4 });
        root.children = [e4, d4];
        e4.children = [e5];
        e5.children = [nf3];
        nf3.children = [nc6, bc5];
        d4.children = [d4e5];
        d4e5.children = [d4nf3];
        d4nf3.children = [d4nc6, d4d6];
        // The same two moves in both lines, with a note each, so both side lines fold.
        bc5.comment = "Italian ideas";
        d4d6.comment = "Italian ideas";
        d4d6.san = "Bc5";

        expect(variationCollapseKey(root, [0, 0, 0])).toBe("e4 e5 Nf3");

        const model = buildNotationRows(root, {
            tableView: false,
            showComments: true,
            showDiagrams: true,
            showVariations: true,
            lineFolds: folded("e4 e5 Nf3 Bc5"),
        });
        expect(lineHeads(model.rows)).toEqual([
            { node: d4, folded: false },
            { node: d4d6, folded: false },
            { node: bc5, folded: true, count: { nodes: 1, lines: 1 } },
        ]);
    });

    test("renders mainline and nested variations in order", () => {
        const tree = variedTree();
        const result = buildNotationRows(tree.root, {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        });

        expect(moveNames(result.rows)).toEqual(["e4", "d4", "e5", "c5", "Nf3", "Nc6", "Bb5", "a6"]);
        // One move each, without a note: nothing to fold.
        expect(lineHeads(result.rows)).toEqual([{ node: tree.d4 }, { node: tree.c5 }]);
    });

    test("honours comment and variation visibility", () => {
        const tree = variedTree();
        tree.root.comment = "root";
        tree.e4.comment = "after e4";

        const hidden = buildNotationRows(tree.root, {
            showVariations: false,
            showComments: false,
            showDiagrams: true,
            tableView: false,
        });
        expect(moveNames(hidden.rows)).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"]);
        expect(hidden.rows.some((row) => row.type === "comment")).toBe(false);

        const shown = buildNotationRows(tree.root, {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        });
        expect(
            shown.rows.filter((row) => row.type === "comment").map((row) => row.comment),
        ).toEqual(["root"]);
        expect(moveNames(shown.rows)).toContain("e4");
        expect(tree.e4.comment).toBe("after e4");
    });

    test("a folded side line keeps one row: its first moves, without their notes, and its size", () => {
        const tree = variedTree();
        // 1...c5 2.Nf3 (2.Nc3) d6 {note} 3.d4 cxd4
        const line = ["Nf3", "d6", "d4", "cxd4"].map((san, index) =>
            fixtureNode(san, { halfMoves: 3 + index }),
        );
        tree.c5.children = [line[0], fixtureNode("Nc3", { halfMoves: 3 })];
        line[0].children = [line[1]];
        line[1].children = [line[2]];
        line[1].comment = "Najdorf or Dragon";
        line[2].children = [line[3]];
        const options = {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        };
        const open = buildNotationRows(tree.root, options);
        expect(lineHeads(open.rows)).toContainEqual({ node: tree.c5, folded: false });
        // Only the line's first row heads it.
        expect(open.rowForNode.has(line[3])).toBe(true);
        expect(lineHeads(open.rows).filter((head) => head.node === tree.c5)).toHaveLength(1);

        const { rows, rowForNode } = buildNotationRows(tree.root, {
            ...options,
            lineFolds: folded(variationCollapseKey(tree.root, [0, 1])),
        });
        const row = rows[rowForNode.get(tree.c5)!];
        if (row.type !== "moves") throw new Error("Expected inline moves");
        expect(row.moves.map((move) => move.node.san)).toEqual(["c5", "Nf3", "d6"]);
        expect(row.moves.every((move) => move.commentsHidden)).toBe(true);
        expect(row.lineHead).toEqual({
            node: tree.c5,
            folded: true,
            count: { nodes: 6, lines: 2 },
        });
        expect(row.guides).toEqual([{ start: true, end: true }]);
        expect(rowForNode.has(line[2])).toBe(false);
        // The main line goes on below it.
        expect(rowForNode.get(tree.nf3)).toBe(rowForNode.get(tree.c5)! + 1);
    });

    test.each([
        ["three plain moves", 3, undefined, false],
        ["a fourth move", 4, undefined, true],
        ["a comment", 1, "comment", true],
        ["a Coach comment", 1, "coachComment", true],
        ["a comment before the move", 1, "startingComment", true],
        ["a diagram", 1, "diagram", true],
    ] as const)("a side line folds when that hides something: %s", (_, length, note, folds) => {
        const tree = variedTree();
        let parent = tree.c5;
        for (let ply = 2; ply <= length; ply += 1) {
            const next = fixtureNode(`m${ply}`, { halfMoves: 1 + ply });
            parent.children = [next];
            parent = next;
        }
        if (note === "diagram") tree.c5.diagram = true;
        else if (note) tree.c5[note] = "A note";
        const { rows } = buildNotationRows(tree.root, {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        });
        expect(lineHeads(rows).find((head) => head.node === tree.c5)).toEqual(
            folds ? { node: tree.c5, folded: false } : { node: tree.c5 },
        );
    });

    test("a short side line folds when a branch or a heading inside it would be hidden", () => {
        const branched = variedTree();
        branched.c5.children = [
            fixtureNode("Nf3", { halfMoves: 3 }),
            fixtureNode("Nc3", { halfMoves: 3 }),
        ];
        const heads = (rows: NotationRow[]) =>
            lineHeads(rows).map((head) => [head.node, head.folded]);
        expect(heads(buildNotationRows(branched.root, FOCUS_OPTIONS).rows)).toContainEqual([
            branched.c5,
            false,
        ]);
        // 1...c5 2.Nf3 d6 with a name on 2.Nf3: its heading row is what folding hides.
        const named = focusTree();
        named.c5.children[0].children = [fixtureNode("d6", { halfMoves: 4 })];
        named.c5.children[0].positionName = "Open Sicilian";
        const options = { ...FOCUS_OPTIONS, folds: foldsFor(named.root) };
        expect(heads(buildNotationRows(named.root, options).rows)).toContainEqual([
            named.c5,
            false,
        ]);
    });

    test("a side line that starts at a named position folds at its heading only", () => {
        const tree = focusTree();
        tree.c5.positionName = "Sicilian";
        tree.c5.comment = "Sharp";
        const options = { ...FOCUS_OPTIONS, lineFolds: { states: new Map(), foldByDefault: true } };
        const withHeadings = buildNotationRows(tree.root, {
            ...options,
            folds: { ...foldsFor(tree.root), foldByDefault: true },
        });
        expect(rowSummary(withHeadings.rows)).toContain("fold@1:Sicilian:1:folded");
        expect(lineHeads(withHeadings.rows)).toContainEqual({ node: tree.c5 });
        // A notation without headings folds it like any other side line.
        const plain = buildNotationRows(tree.root, options);
        expect(lineHeads(plain.rows)).toContainEqual(
            expect.objectContaining({ node: tree.c5, folded: true }),
        );
    });

    test("folding by default folds every side line, also the ones inside an opened one", () => {
        const tree = variedTree();
        const nc3 = fixtureNode("Nc3", { halfMoves: 3 });
        nc3.comment = "Closed";
        tree.c5.children = [fixtureNode("Nf3", { halfMoves: 3 }), nc3];
        const heads = (states: Map<string, boolean>) =>
            lineHeads(
                buildNotationRows(tree.root, {
                    showVariations: true,
                    showComments: true,
                    showDiagrams: true,
                    tableView: false,
                    lineFolds: { states, foldByDefault: true },
                }).rows,
            ).map((head) => [head.node.san, head.folded]);
        expect(heads(new Map())).toEqual([
            ["d4", undefined],
            ["c5", true],
        ]);
        expect(heads(new Map([[variationCollapseKey(tree.root, [0, 1]), false]]))).toEqual([
            ["d4", undefined],
            ["c5", false],
            ["Nc3", true],
        ]);
    });

    test("splits long runs at the named boundary", () => {
        const root = defaultTree().root;
        let parent = root;
        for (let index = 1; index <= NOTATION_ROW_MAX_MOVES * 2 + 1; index += 1) {
            const child = fixtureNode(`m${index}`, { halfMoves: index });
            parent.children = [child];
            parent = child;
        }

        const rows = buildNotationRows(root, {
            showVariations: false,
            showComments: false,
            showDiagrams: true,
            tableView: false,
        }).rows.filter((row) => row.type === "moves");
        expect(rows.map((row) => row.moves.length)).toEqual([
            NOTATION_ROW_MAX_MOVES,
            NOTATION_ROW_MAX_MOVES,
            1,
        ]);
    });

    test("keeps every commented move in one inline run and preserves table comment rows", () => {
        const tree = variedTree();
        const mainline = [tree.e4, tree.e5, tree.nf3, tree.nc6, tree.bb5, tree.a6];
        for (const node of mainline) node.comment = `After ${node.san}`;
        tree.nc6.comment = "After Nc6\n\nA second paragraph";
        const options = {
            showVariations: false,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        };
        const inline = buildNotationRows(tree.root, options);
        expect(inline.rows).toHaveLength(1);
        expect(inline.rows[0]).toMatchObject({
            type: "moves",
            // Every move after the first follows the comment of the move before it.
            moves: mainline.map((node) => ({ node, first: true })),
        });
        for (const node of mainline) expect(inline.rowForNode.get(node)).toBe(0);

        const table = buildNotationRows(tree.root, { ...options, tableView: true });
        expect(table.rows.map((row) => row.type)).toEqual(
            mainline.flatMap(() => ["table", "comment"]),
        );
        expect(
            table.rows.filter((row) => row.type === "comment").map((row) => row.comment),
        ).toEqual(mainline.map((node) => node.comment));
        expect(moveNames(table.rows)).toEqual(mainline.map((node) => node.san));
    });

    describe("the number a Black move repeats after a comment", () => {
        const INLINE = {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        };
        /** The plain game 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6. */
        function plainTree() {
            const tree = variedTree();
            tree.root.children = [tree.e4];
            tree.e4.children = [tree.e5];
            return tree;
        }
        /** The Black moves shown with a number. */
        function numberedReplies(rows: NotationRow[]) {
            return rows.flatMap((row) =>
                row.type === "moves"
                    ? row.moves
                          .filter((move) => move.first && move.node.halfMoves % 2 === 0)
                          .map((move) => move.node.san)
                    : [],
            );
        }

        test("follows prose after White's move, the player's or the Coach's", () => {
            const tree = plainTree();
            expect(numberedReplies(buildNotationRows(tree.root, INLINE).rows)).toEqual([]);
            tree.e4.comment = "[%clk 0:05:00] Best by test.";
            tree.nf3.coachComment = "Attacks e5.";
            expect(numberedReplies(buildNotationRows(tree.root, INLINE).rows)).toEqual([
                "e5",
                "Nc6",
            ]);
        });

        test("not with comments off, a comment of commands only, or one on Black's move", () => {
            const tree = plainTree();
            tree.e4.comment = "[%clk 0:05:00]";
            tree.e5.comment = "Symmetrical.";
            expect(numberedReplies(buildNotationRows(tree.root, INLINE).rows)).toEqual([]);
            tree.e4.comment = "Best by test.";
            expect(
                numberedReplies(
                    buildNotationRows(tree.root, { ...INLINE, showComments: false }).rows,
                ),
            ).toEqual([]);
        });

        test("in the Read line, where a hidden comment adds none", () => {
            const tree = plainTree();
            tree.e4.comment = "Best by test.";
            tree.nf3.comment = "Attacks e5.";
            const read = (commentsAt?: TreeNode) =>
                numberedReplies(
                    buildNotationRows(tree.root, { ...INLINE, line: tree.nc6, commentsAt }).rows,
                );
            expect(read()).toEqual(["e5", "Nc6"]);
            expect(read(tree.nf3)).toEqual(["Nc6"]);
        });

        test("in the Read line, by the line game's comments and not the move's own", () => {
            const tree = plainTree();
            tree.e4.comment = "Best by test.";
            const rows = buildNotationRows(tree.root, {
                ...INLINE,
                line: tree.nc6,
                lineComments: new Map([
                    [tree.e4, { comment: "" }],
                    [tree.nf3, { comment: "The game's own words." }],
                ]),
            }).rows;
            expect(numberedReplies(rows)).toEqual(["Nc6"]);
        });

        test.each([false, true])("across the row limit (Read line: %s)", (readLine) => {
            const root = defaultTree().root;
            // From a Black-to-move start the last move of a full row is White's.
            let parent = root;
            for (let ply = 2; ply <= NOTATION_ROW_MAX_MOVES + 2; ply += 1) {
                const child = fixtureNode(`m${ply}`, { halfMoves: ply });
                parent.children = [child];
                parent = child;
            }
            const lastOfRow = getNodeAtPath(root, Array(NOTATION_ROW_MAX_MOVES).fill(0));
            const options = readLine ? { ...INLINE, line: parent } : INLINE;
            const second = () => buildNotationRows(root, options).rows[1];
            expect(lastOfRow.halfMoves % 2).toBe(1);
            expect(second()).toMatchObject({ moves: [{ node: parent, first: false }] });
            lastOfRow.comment = "A long line.";
            expect(second()).toMatchObject({ moves: [{ node: parent, first: true }] });
        });

        test("follows the game end after White's move", () => {
            const tree = plainTree();
            tree.e4.gameEnd = {};
            const rows = buildNotationRows(tree.root, INLINE).rows;
            expect(rows.map((row) => row.type)).toEqual(["moves", "gameEnd", "moves"]);
            expect(numberedReplies(rows)).toEqual(["e5"]);
        });
    });

    test("table variations keep starting and move comments in one inline run", () => {
        const tree = variedTree();
        tree.root.children = [tree.e4];
        tree.c5.startingComment = "Before c5 [%evp 0,34]";
        tree.c5.comment = "After c5";
        const nc3 = fixtureNode("Nc3", { halfMoves: 3 });
        nc3.comment = "After Nc3";
        tree.c5.children = [nc3];
        const result = buildNotationRows(tree.root, {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: true,
        });

        const variationRows = result.rows.filter((row) => row.type === "moves");
        expect(variationRows).toHaveLength(1);
        expect(variationRows[0]).toMatchObject({
            variationParent: tree.e4,
            moves: [
                { node: tree.c5, first: true, startingComment: "Before c5" },
                // Nc3 follows the comment on c5.
                { node: nc3, first: true },
            ],
        });
        expect(result.rows.some((row) => row.type === "comment")).toBe(false);
    });

    test.each([false, true])(
        "table black variations appear once after their move with next-white alternatives %s",
        (withWhiteAlternative) => {
            const tree = variedTree();
            tree.root.children = [tree.e4];
            tree.nf3.children = [];
            const nc3 = fixtureNode("Nc3", { halfMoves: 3 });
            if (withWhiteAlternative) tree.e5.children.push(nc3);
            const result = buildNotationRows(tree.root, {
                showVariations: true,
                showComments: true,
                showDiagrams: true,
                tableView: true,
            });

            const blackRow = result.rowForNode.get(tree.e5)!;
            expect(result.rows[blackRow + 1]).toMatchObject({
                type: "moves",
                moves: [{ node: tree.c5 }],
                lineHead: { node: tree.c5 },
            });
            expect(moveNames(result.rows)).toEqual(
                withWhiteAlternative ? ["e4", "e5", "c5", "Nf3", "Nc3"] : ["e4", "e5", "c5", "Nf3"],
            );
            expect(lineHeads(result.rows).map((head) => head.node)).toEqual(
                withWhiteAlternative ? [tree.c5, nc3] : [tree.c5],
            );
            expect(result.rows.every((row) => row.type !== "moves" || row.moves.length > 0)).toBe(
                true,
            );
            const whiteRow = result.rowForNode.get(tree.nf3)!;
            expect(result.rows.slice(whiteRow + 1)).toMatchObject(
                withWhiteAlternative ? [{ type: "moves", moves: [{ node: nc3 }] }] : [],
            );
        },
    );

    test("table rows preserve split rows and ellipses around comments and variations", () => {
        const tree = variedTree();
        tree.e4.comment = "white comment";
        const result = buildNotationRows(tree.root, {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: true,
        });
        const tableRows = result.rows.filter((row) => row.type === "table");
        expect(tableRows[0]).toMatchObject({ moveNumber: 1, splitRow: true });
        expect(tableRows[0].white?.node).toBe(tree.e4);
        expect(tableRows[0].black).toBeNull();
        expect(lineHeads(result.rows)).toHaveLength(2);
        expect(tableRows.some((row) => row.black?.node === tree.e5)).toBe(true);
    });

    test("anchors black-to-move numbering to halfMoves", () => {
        const root = defaultTree("8/8/8/8/8/8/8/K6k b - - 0 23").root;
        const blackMove = fixtureNode("...Kh7", { halfMoves: root.halfMoves + 1 });
        root.children = [blackMove];
        const rows = buildNotationRows(root, {
            showVariations: false,
            showComments: false,
            showDiagrams: true,
            tableView: false,
        }).rows;
        expect(rows[0]).toMatchObject({ type: "moves" });
        expect((rows[0] as Extract<NotationRow, { type: "moves" }>).moves[0].first).toBe(true);
        expect(blackMove.halfMoves).toBe(46);
    });

    test.each([false, true])(
        "places a black-to-move start's end before later analysis (tableView: %s)",
        (tableView) => {
            const root = defaultTree("8/8/8/8/8/8/8/K6k b - - 0 23").root;
            const end = fixtureNode("Kh2", { halfMoves: root.halfMoves + 1 });
            const white = fixtureNode("Ka2", { halfMoves: end.halfMoves + 1 });
            const black = fixtureNode("Kh3", { halfMoves: white.halfMoves + 1 });
            root.children = [end];
            end.gameEnd = {};
            end.children = [white];
            white.children = [black];
            const model = buildNotationRows(root, {
                tableView,
                showComments: false,
                showDiagrams: true,
                showVariations: false,
            });
            expect(end.halfMoves).toBe(46);
            expect(model.rowForNode.get(end)).toBe(0);
            expect(model.rows).toHaveLength(3);
            expect(model.rows[1]).toMatchObject({ type: "gameEnd", hasAnalysis: true });
            expect(model.rowForNode.get(white)).toBe(2);
            expect(model.rowForNode.get(black)).toBe(2);
            expect(model.rows[0]).toMatchObject(
                tableView
                    ? {
                          type: "table",
                          moveNumber: 23,
                          white: null,
                          black: { node: end, analysis: false },
                      }
                    : { type: "moves", moves: [{ node: end, first: true, analysis: false }] },
            );
            expect(model.rows[2]).toMatchObject(
                tableView
                    ? {
                          type: "table",
                          moveNumber: 24,
                          white: { node: white, analysis: true },
                          black: { node: black, analysis: true },
                      }
                    : {
                          type: "moves",
                          moves: [
                              { node: white, analysis: true },
                              { node: black, analysis: true },
                          ],
                      },
            );
        },
    );

    test("reconstructs every varied-tree path without storing paths on tokens", () => {
        const tree = variedTree();
        const result = buildNotationRows(tree.root, {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        });
        const expected = new Map<TreeNode, number[]>();
        const stack: { node: TreeNode; path: number[] }[] = [{ node: tree.root, path: [] }];
        while (stack.length > 0) {
            const item = stack.pop()!;
            expected.set(item.node, item.path);
            for (let index = item.node.children.length - 1; index >= 0; index -= 1) {
                stack.push({ node: item.node.children[index], path: [...item.path, index] });
            }
        }
        for (const [node, path] of expected) {
            expect(pathForNotationNode(result.index, node)).toEqual(path);
        }
        const tokens = result.rows.flatMap((row) => (row.type === "moves" ? row.moves : []));
        expect(tokens.every((move) => !Object.hasOwn(move, "path"))).toBe(true);
        expect(getNodeAtPath(tree.root, pathForNotationNode(result.index, tree.c5)!)).toBe(tree.c5);
    });

    test("builds a 25,000-ply line iteratively", () => {
        const root = defaultTree().root;
        let parent = root;
        for (let index = 1; index <= 25_000; index += 1) {
            const child = fixtureNode(`ply-${index}`, { halfMoves: index });
            parent.children = [child];
            parent = child;
        }
        const result = buildNotationRows(root, {
            showVariations: false,
            showComments: false,
            showDiagrams: true,
            tableView: false,
        });
        expect(result.rows.filter((row) => row.type === "moves").length).toBeGreaterThan(700);
        expect(result.rows.some((row) => row.type === "moves" && "path" in row.moves[0])).toBe(
            false,
        );
    });
});

describe("variation starting comments", () => {
    test("show their prose before the variation's first move, without commands", () => {
        const tree = variedTree();
        tree.d4.startingComment = "Also good: [%evp 0,34]";
        const result = buildNotationRows(tree.root, {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        });

        expect(result.rows.some((row) => row.type === "comment")).toBe(false);
        const row = result.rows[result.rowForNode.get(tree.d4)!];
        expect(row).toMatchObject({
            type: "moves",
            moves: [{ node: tree.d4, first: true, startingComment: "Also good:" }],
        });
    });

    test("add no row when the starting comment is only commands or comments are hidden", () => {
        const tree = variedTree();
        tree.d4.startingComment = "[%evp 0,34]";
        const options = {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        };
        const commandsOnly = buildNotationRows(tree.root, options);
        expect(commandsOnly.rows.some((r) => r.type === "comment")).toBe(false);
        const commandRow = commandsOnly.rows[commandsOnly.rowForNode.get(tree.d4)!];
        expect(commandRow).toMatchObject({ type: "moves", moves: [{ startingComment: "" }] });

        tree.d4.startingComment = "Also good:";
        const hidden = buildNotationRows(tree.root, { ...options, showComments: false });
        expect(hidden.rows.some((r) => r.type === "comment")).toBe(false);
        const hiddenRow = hidden.rows[hidden.rowForNode.get(tree.d4)!];
        expect(hiddenRow).toMatchObject({ type: "moves", moves: [{ startingComment: "" }] });
    });
});

describe("starting comments off a variation's first move", () => {
    function commentBefore(rows: NotationRow[], node: TreeNode) {
        const index = rows.findIndex(
            (row) =>
                (row.type === "moves" && row.moves.some((move) => move.node === node)) ||
                (row.type === "table" && (row.white?.node === node || row.black?.node === node)),
        );
        return rows[index - 1];
    }

    test("inline, a promoted move keeps its comment in front of it mid-line", () => {
        const tree = variedTree();
        tree.nc6.startingComment = "Kept after promotion [%evp 1]";
        const result = buildNotationRows(tree.root, {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: false,
        });

        expect(result.rows.some((row) => row.type === "comment")).toBe(false);
        const row = result.rows.find(
            (r) => r.type === "moves" && r.moves.some((move) => move.node === tree.nc6),
        );
        expect(row?.type === "moves" && row.moves.map((move) => move.node)).toEqual([
            tree.nf3,
            tree.nc6,
            tree.bb5,
            tree.a6,
        ]);
        expect(row?.type === "moves" && row.moves[1]).toMatchObject({
            node: tree.nc6,
            first: true,
            startingComment: "Kept after promotion",
        });
    });

    test.each([
        ["a white move", "bb5", "nc6"],
        ["a black move", "nc6", "nf3"],
    ] as const)("in table view, %s keeps its comment in front of its row", (_, key, parent) => {
        const tree = variedTree();
        tree[key].startingComment = "Before this move";
        const result = buildNotationRows(tree.root, {
            showVariations: true,
            showComments: true,
            showDiagrams: true,
            tableView: true,
        });

        // A comment before a move annotates the position the move is played from.
        expect(commentBefore(result.rows, tree[key])).toMatchObject({
            type: "comment",
            comment: "Before this move",
            annotatedNode: tree[parent],
        });
    });
});

describe("diagram rows", () => {
    const options = {
        showVariations: true,
        showComments: true,
        showDiagrams: true,
        tableView: false,
    };
    const shape = (rows: NotationRow[]) =>
        rows.map((row) => {
            if (row.type === "moves") return row.moves.map((move) => move.node.san).join(" ");
            if (row.type === "table")
                return `${row.white?.node.san ?? "…"}|${row.black?.node.san ?? (row.splitRow ? "…" : "")}`;
            if (row.type === "diagram") return `[${row.node.san ?? "root"}:${row.comment}]`;
            return row.type;
        });

    test("an inline diagram ends its move's row, sits before that move's alternatives and carries the comment", () => {
        const tree = variedTree();
        tree.e5.diagram = true;
        tree.e5.comment = "Key";
        const { rows } = buildNotationRows(tree.root, options);
        expect(shape(rows)).toEqual(["e4", "d4", "e5", "[e5:Key]", "c5", "Nf3 Nc6 Bb5 a6"]);
        const e5Row = rows[2];
        if (e5Row.type !== "moves") throw new Error("expected a moves row");
        // The cell leaves the comment to the diagram row.
        expect(e5Row.moves[0].diagram).toBe(true);
        const resumed = rows[5];
        if (resumed.type !== "moves") throw new Error("expected a moves row");
        expect(resumed.moves[0].first).toBe(true);
        expect(resumed.moves[0].diagram).toBe(false);
    });

    test("a diagram inside a variation keeps the variation's depth, and a leaf diagram closes the line", () => {
        const tree = variedTree();
        tree.c5.diagram = true;
        tree.a6.diagram = true;
        const { rows } = buildNotationRows(tree.root, options);
        expect(shape(rows)).toEqual(["e4", "d4", "e5", "c5", "[c5:]", "Nf3 Nc6 Bb5 a6", "[a6:]"]);
        expect(rows[4]).toMatchObject({ type: "diagram", depth: 1, node: tree.c5 });
        expect(rows[6]).toMatchObject({ type: "diagram", depth: 0, node: tree.a6 });
    });

    test("hidden diagrams leave the rows exactly as without a marker", () => {
        const marked = variedTree();
        marked.e5.diagram = true;
        marked.e5.comment = "Key";
        const plain = variedTree();
        plain.e5.comment = "Key";
        for (const tableView of [false, true]) {
            const hidden = { ...options, tableView, showDiagrams: false };
            expect(shape(buildNotationRows(marked.root, hidden).rows)).toEqual(
                shape(buildNotationRows(plain.root, hidden).rows),
            );
            const flagged = buildNotationRows(marked.root, hidden).rows.flatMap((row) =>
                row.type === "moves" ? row.moves.filter((move) => move.diagram) : [],
            );
            expect(flagged).toEqual([]);
        }
    });

    test("hidden comments keep the board and drop its text", () => {
        const tree = variedTree();
        tree.e5.diagram = true;
        tree.e5.comment = "Key";
        const { rows } = buildNotationRows(tree.root, { ...options, showComments: false });
        expect(shape(rows)).toContain("[e5:]");
    });

    test("table view splits a White move with a diagram and no comment from its Black reply", () => {
        const tree = variedTree();
        tree.e4.children = [tree.e5];
        tree.root.children = [tree.e4];
        tree.e4.diagram = true;
        const { rows } = buildNotationRows(tree.root, { ...options, tableView: true });
        expect(shape(rows).slice(0, 4)).toEqual(["e4|…", "[e4:]", "…|e5", "Nf3|Nc6"]);
    });

    test("table view replaces a marked move's comment row with its diagram row", () => {
        const tree = variedTree();
        tree.e4.children = [tree.e5];
        tree.root.children = [tree.e4];
        tree.e5.diagram = true;
        tree.e5.comment = "Reply";
        tree.nf3.comment = "Plain";
        const { rows } = buildNotationRows(tree.root, { ...options, tableView: true });
        expect(shape(rows)).toEqual(["e4|e5", "[e5:Reply]", "Nf3|…", "comment", "…|Nc6", "Bb5|a6"]);
    });

    test.each([false, true])(
        "a marked root gets a diagram row with or without a comment (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            tree.root.diagram = true;
            const bare = buildNotationRows(tree.root, { ...options, tableView }).rows;
            expect(shape(bare)[0]).toBe("[root:]");
            tree.root.comment = "Start";
            const commented = buildNotationRows(tree.root, { ...options, tableView }).rows;
            expect(shape(commented).slice(0, 2)).toEqual([
                "[root:Start]",
                tableView ? "e4|…" : "e4",
            ]);
        },
    );

    test("a diagram row is not the scroll target of its move", () => {
        const tree = variedTree();
        tree.e5.diagram = true;
        const model = buildNotationRows(tree.root, options);
        expect(model.rows[model.rowForNode.get(tree.e5)!].type).toBe("moves");
    });
});

describe("open variations", () => {
    const shown = (root: TreeNode) => ({
        showComments: false,
        showDiagrams: false,
        showVariations: true,
        openVariations: createOpenVariationCheck(root),
    });

    function openMoves(rows: NotationRow[]) {
        return rows.flatMap((row) => {
            if (row.type === "moves") return row.moves;
            if (row.type === "table") return [row.white, row.black].filter((move) => move !== null);
            return [];
        });
    }

    test.each([false, true])(
        "only a side line one move long carries the flag (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            // 1.e4 (1.d4) e5 (1...c5 2.Nf3 (2.Nc3)) 2.Nf3 Nc6 3.Bb5 a6
            const nc3 = fixtureNode("Nc3", { halfMoves: 3 });
            tree.c5.children = [
                fixtureNode("Nf3", { halfMoves: 3, fen: "sicilian w - - 0 1" }),
                nc3,
            ];
            nc3.comment = "still to analyse";
            nc3.nags = [2];

            const moves = openMoves(
                buildNotationRows(tree.root, { ...shown(tree.root), tableView }).rows,
            );

            expect(moves.filter((move) => move.openVariation).map((move) => move.node)).toEqual([
                tree.d4,
                nc3,
            ]);
            // Every printed move states it, so no consumer can read an absent flag as "not open".
            expect(moves.every((move) => typeof move.openVariation === "boolean")).toBe(true);
            // The last move of the main line and of a longer side line are continuations.
            expect(moves.find((move) => move.node === tree.a6)?.openVariation).toBe(false);
            expect(moves.find((move) => move.node === tree.c5)?.openVariation).toBe(false);

            // A notation that does not ask for the mark gets none: a puzzle solution or a
            // database preview has no line to finish.
            const unmarked = openMoves(
                buildNotationRows(tree.root, {
                    ...shown(tree.root),
                    openVariations: undefined,
                    tableView,
                }).rows,
            );
            expect(unmarked.map((move) => move.openVariation)).toEqual(moves.map(() => false));
        },
    );

    test("a side line that transposes into a line that goes on carries no flag", () => {
        // 1.e4 e5 2.Nf3 Nc6 3.Bb5 and 1.Nf3 Nc6 2.e4 d5 (2...e5): 2...e5 reaches the position
        // after 2...Nc6 of the main line, which goes on.
        const root = openingLine(["e4", "e5", "Nf3", "Nc6", "Bb5"]);
        root.children.push(openingLine(["Nf3", "Nc6", "e4", "d5"]).children[0]);
        const transposing = openingLine(["Nf3", "Nc6", "e4", "e5"]).children[0].children[0]
            .children[0].children[0];
        getNodeAtPath(root, [1, 0, 0]).children.push(transposing);
        const flagged = () =>
            openMoves(buildNotationRows(root, { ...shown(root), tableView: false }).rows)
                .filter((move) => move.openVariation)
                .map((move) => move.node);

        expect(flagged()).toEqual([]);
        getNodeAtPath(root, [0, 0, 0, 0]).children = [];
        expect(flagged()).toEqual([transposing]);
    });

    test("the flag does not depend on the side to move at the root", () => {
        const tree = variedTree();
        const blackToMove = defaultTree(
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        );
        blackToMove.root.children = tree.root.children;

        const moves = openMoves(
            buildNotationRows(blackToMove.root, { ...shown(blackToMove.root), tableView: false })
                .rows,
        );

        expect(moves.filter((move) => move.openVariation).map((move) => move.node)).toEqual([
            tree.d4,
            tree.c5,
        ]);
    });

    test("the keys on a path are those of the side lines that hide its move when folded", () => {
        const tree = variedTree();
        const a6 = fixtureNode("a6", { halfMoves: 4 });
        const nc3 = fixtureNode("Nc3", { halfMoves: 3, children: [a6] });
        a6.children = [fixtureNode("g3", { halfMoves: 5 })];
        const g3 = a6.children[0];
        g3.children = [fixtureNode("g6", { halfMoves: 6 })];
        tree.c5.children = [fixtureNode("Nf3", { halfMoves: 3, fen: "sicilian w - - 0 1" }), nc3];
        const path = [0, 1, 1, 0, 0, 0];
        const g6 = getNodeAtPath(tree.root, path);

        const keys = lineKeysOnPath(tree.root, path);

        expect(keys).toEqual([
            variationCollapseKey(tree.root, [0, 1]),
            variationCollapseKey(tree.root, [0, 1, 1]),
        ]);
        expect(lineKeysOnPath(tree.root, [0, 0, 0])).toEqual([]);
        // Folding either line takes the move out of the rows; folding neither shows it.
        const rowsWith = (keys: string[]) =>
            buildNotationRows(tree.root, {
                ...shown(tree.root),
                tableView: false,
                lineFolds: folded(...keys),
            });
        expect(rowsWith([]).rowForNode.has(g6)).toBe(true);
        for (const key of keys) expect(rowsWith([key]).rowForNode.has(g6)).toBe(false);
    });
});

describe("linePath", () => {
    test("names the main line by the move the first side line replaces, then every side line entered", () => {
        const tree = variedTree();
        const nc3 = fixtureNode("Nc3", { halfMoves: 3, children: [fixtureNode("d6")] });
        tree.c5.children = [fixtureNode("Nf3", { halfMoves: 3 }), nc3];
        expect(linePath(tree.root, [0, 1, 1, 0])).toEqual([
            { path: [0, 0] },
            { node: tree.c5, path: [0, 1] },
            { node: nc3, path: [0, 1, 1] },
        ]);
        expect(linePath(tree.root, [1])).toEqual([{ path: [0] }, { node: tree.d4, path: [1] }]);
    });

    test("is empty on the main line", () => {
        const tree = variedTree();
        expect(linePath(tree.root, [])).toEqual([]);
        expect(linePath(tree.root, [0, 0, 0])).toEqual([]);
    });
});

describe("hiddenVariations filtering", () => {
    const baseOptions = {
        showVariations: true,
        showComments: false,
        showDiagrams: false,
    };

    test.each([false, true])(
        "hides specified side lines per sibling, reports hiddenCount, and keeps relevant siblings (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            const c4 = fixtureNode("c4");
            const e6 = fixtureNode("e6", { halfMoves: 2 });
            tree.root.children.push(c4);
            tree.e4.children.push(e6);

            const model = buildNotationRows(tree.root, {
                ...baseOptions,
                tableView,
                hiddenVariations: new Set([tree.d4, c4, e6]),
            });

            expect(model.rows.filter((row) => row.type === "hiddenVariations")).toEqual([
                expect.objectContaining({ parent: tree.root, count: 2, depth: 0, sideLine: true }),
                expect.objectContaining({ parent: tree.e4, count: 1, depth: 0, sideLine: true }),
            ]);
            expect(moveNames(model.rows)).toEqual(["e4", "e5", "c5", "Nf3", "Nc6", "Bb5", "a6"]);
            expect(model.rowForNode.has(tree.d4)).toBe(false);
            expect(model.rowForNode.has(c4)).toBe(false);
            expect(model.rowForNode.has(e6)).toBe(false);
            expect(model.rowForNode.has(tree.c5)).toBe(true);
        },
    );

    test.each([false, true])(
        "never hides the main continuation even when named or along an excluded line (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            const bc4 = fixtureNode("Bc4", { halfMoves: 3 });
            tree.e5.children.push(bc4);

            const model = buildNotationRows(tree.root, {
                ...baseOptions,
                tableView,
                hiddenVariations: new Set([tree.e4, tree.e5, tree.nf3, tree.d4, tree.c5, bc4]),
            });

            expect(moveNames(model.rows)).toEqual(["e4", "e5", "Nf3", "Nc6", "Bb5", "a6"]);
            expect(model.rows.filter((row) => row.type === "hiddenVariations")).toEqual([
                expect.objectContaining({ parent: tree.root, count: 1 }),
                expect.objectContaining({ parent: tree.e4, count: 1 }),
                expect.objectContaining({ parent: tree.e5, count: 1 }),
            ]);
        },
    );

    test.each([false, true])(
        "a folded side line and its hidden siblings' count show side by side (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            const e6 = fixtureNode("e6", { halfMoves: 2 });
            tree.e4.children.push(e6);
            tree.c5.comment = "The Sicilian";

            const model = buildNotationRows(tree.root, {
                ...baseOptions,
                showComments: true,
                tableView,
                lineFolds: folded(variationCollapseKey(tree.root, [0, 1])),
                hiddenVariations: new Set([e6]),
            });

            const c5Row = model.rowForNode.get(tree.c5)!;
            expect(model.rows[c5Row]).toMatchObject({ lineHead: { node: tree.c5, folded: true } });
            expect(model.rows[c5Row - 1]).toMatchObject({
                type: "hiddenVariations",
                parent: tree.e4,
                count: 1,
            });
            expect(model.rowForNode.has(e6)).toBe(false);
        },
    );

    test.each([false, true])(
        "leaves row output identical without hiddenVariations (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            const baseline = buildNotationRows(tree.root, { ...baseOptions, tableView });
            const withEmpty = buildNotationRows(tree.root, {
                ...baseOptions,
                tableView,
                hiddenVariations: new Set(),
            });

            expect(baseline.rows).toEqual(withEmpty.rows);
            expect(baseline.rows.some((row) => row.type === "hiddenVariations")).toBe(false);
        },
    );

    test("hiddenParentKeysOnPath names the nodes whose hidden side lines the path enters", () => {
        const tree = variedTree();
        const nc3 = fixtureNode("Nc3", { halfMoves: 3 });
        tree.c5.children = [fixtureNode("Nf3", { halfMoves: 3, fen: "sicilian w - - 0 1" }), nc3];
        const path = [0, 1, 1];

        expect(hiddenParentKeysOnPath(tree.root, path, new Set([nc3]))).toEqual([
            variationCollapseKey(tree.root, [0, 1]),
        ]);
        expect(hiddenParentKeysOnPath(tree.root, path, new Set())).toEqual([]);
    });
});

/**
 * e4 (e5 Nf3 Nc6, alternative Bc4; alternative c5 Nf3), alternative d4 d5. Half-move numbers are
 * offset by `start`, so `start = 1` is a game from a Black-to-move position.
 */
function focusTree(start = 0) {
    const root = defaultTree().root;
    root.halfMoves = start;
    const n = (san: string, ply: number, ...children: TreeNode[]) =>
        fixtureNode(san, { halfMoves: start + ply, children });
    const nc6 = n("Nc6", 4);
    const nf3 = n("Nf3", 3, nc6);
    const bc4 = n("Bc4", 3);
    const e5 = n("e5", 2, nf3, bc4);
    const c5 = n("c5", 2, n("Nf3", 3));
    const e4 = n("e4", 1, e5, c5);
    const d4 = n("d4", 1, n("d5", 2));
    root.children = [e4, d4];
    return { root, e4, e5, c5, d4, nf3, nc6, bc4 };
}

const FOCUS_OPTIONS = {
    showComments: true,
    showDiagrams: true,
    showVariations: true,
    tableView: false,
};

function rowSummary(rows: NotationRow[]): string[] {
    return rows.map((row) => {
        switch (row.type) {
            case "moves":
                return `moves@${row.depth}:${row.moves.map((move) => move.node.san).join(" ")}`;
            case "table": {
                // A shown name is part of the cell, so a fold point that also kept it shows up.
                const cell = (move: NotationMove | null) =>
                    move
                        ? `${move.node.san}${move.positionName ? `[${move.positionName}]` : ""}`
                        : "…";
                return `table:${cell(row.white)} ${cell(row.black)}`;
            }
            case "fold":
                return `fold@${row.depth}:${row.name}:${row.lines}:${row.folded ? "folded" : "open"}`;
            case "comment":
                return `comment:${row.comment}`;
            default:
                return row.type;
        }
    });
}

function foldsFor(root: TreeNode, states: Map<string, boolean> = new Map()) {
    return { counts: countSubtrees(root), states };
}

describe("focus", () => {
    test("inline: a plain lead-in with its comments, then the whole part below", () => {
        const tree = focusTree();
        tree.e4.comment = "King's pawn";
        const model = buildNotationRows(tree.root, { ...FOCUS_OPTIONS, focus: tree.e5 });
        expect(rowSummary(model.rows)).toEqual([
            "moves@0:e4 e5",
            "moves@0:Nf3",
            "moves@1:Bc4",
            "moves@0:Nc6",
        ]);
        // No side line of the lead-in (c5, d4) is shown; the lead-in moves are ordinary cells.
        expect(model.rowForNode.has(tree.c5)).toBe(false);
        expect(model.rowForNode.has(tree.d4)).toBe(false);
        expect(model.rowForNode.get(tree.e4)).toBe(0);
        const leadIn = model.rows[0];
        if (leadIn.type !== "moves") throw new Error("Expected inline lead-in");
        expect(leadIn.moves.map((move) => [move.first, move.openVariation])).toEqual([
            [true, false],
            // e5 follows the comment on e4.
            [true, false],
        ]);
        expect(leadIn.moves[0].node.comment).toBe("King's pawn");
    });

    test("table view from a Black-to-move start: lead-in rows, then the part in table rows", () => {
        const tree = focusTree(1);
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            focus: tree.e5,
        });
        // From a Black-to-move start e4 is Black's move and e5 White's.
        expect(rowSummary(model.rows)).toEqual([
            "table:… e4",
            "table:e5 Nf3",
            "moves@1:Bc4",
            "table:Nc6 …",
        ]);
        const first = model.rows[0];
        if (first.type !== "table") throw new Error("Expected a table row");
        expect(first.moveNumber).toBe(Math.ceil(tree.e4.halfMoves / 2));
    });

    test("table view from the standard start pairs lead-in moves, split by a White comment", () => {
        const tree = focusTree();
        const paired = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            focus: tree.nc6,
        });
        expect(rowSummary(paired.rows)).toEqual(["table:e4 e5", "table:Nf3 Nc6"]);
        tree.nf3.comment = "Develops";
        const split = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            focus: tree.nc6,
        });
        expect(rowSummary(split.rows)).toEqual([
            "table:e4 e5",
            "table:Nf3 …",
            "comment:Develops",
            "table:… Nc6",
        ]);
    });

    test("table view: Black's reply completes the row of a White focus", () => {
        const tree = focusTree();
        const options = { ...FOCUS_OPTIONS, tableView: true, focus: tree.nf3 };
        const model = buildNotationRows(tree.root, options);
        expect(rowSummary(model.rows)).toEqual(["table:e4 e5", "table:Nf3 Nc6"]);
        expect(model.rows[1]).toMatchObject({ type: "table", splitRow: false });
        expect(model.rowForNode.get(tree.nc6)).toBe(1);
        // Text after the focus keeps the reply on its own row, and the first row says so.
        tree.nf3.comment = "Develops";
        const split = buildNotationRows(tree.root, options);
        expect(rowSummary(split.rows)).toEqual([
            "table:e4 e5",
            "table:Nf3 …",
            "comment:Develops",
            "table:… Nc6",
        ]);
        expect(split.rows[1]).toMatchObject({ type: "table", splitRow: true });
        // So do the Coach's text, text before the reply, and the end of the game.
        const reply = (change: (changed: ReturnType<typeof focusTree>) => void) => {
            const changed = focusTree();
            change(changed);
            return rowSummary(
                buildNotationRows(changed.root, { ...options, focus: changed.nf3 }).rows,
            ).slice(1);
        };
        expect(reply(({ nf3 }) => (nf3.coachComment = "Pins"))).toEqual([
            "table:Nf3 …",
            "comment:",
            "table:… Nc6",
        ]);
        expect(reply(({ nc6 }) => (nc6.startingComment = "Best"))).toEqual([
            "table:Nf3 …",
            "comment:Best",
            "table:… Nc6",
        ]);
        expect(reply(({ nf3 }) => (nf3.gameEnd = {}))).toEqual(["table:Nf3 …", "table:… Nc6"]);
        // A named reply is titled by its heading alone, not in its cell too.
        const named = focusTree();
        named.nc6.positionName = "Open game";
        named.nc6.children = [fixtureNode("Bb5", { halfMoves: 5 })];
        const folded = buildNotationRows(named.root, {
            ...options,
            focus: named.nf3,
            folds: foldsFor(named.root),
        });
        expect(rowSummary(folded.rows).slice(1, 3)).toEqual([
            "table:Nf3 Nc6",
            "fold@0:Open game:1:open",
        ]);
        // Nothing follows a leaf.
        tree.nf3.children = [];
        const leaf = buildNotationRows(tree.root, options);
        expect(leaf.rows[1]).toMatchObject({ type: "table", splitRow: false });
    });

    test("a Coach comment alone on a White move splits its table row, in the lead-in and below it", () => {
        const tree = focusTree();
        tree.nf3.coachComment = "Develops";
        const leadIn = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            focus: tree.nc6,
        });
        expect(rowSummary(leadIn.rows).slice(0, 4)).toEqual([
            "table:e4 e5",
            "table:Nf3 …",
            "comment:",
            "table:… Nc6",
        ]);
        // A White move with no variation and no diagram (5. Bb5).
        const varied = variedTree();
        varied.bb5.coachComment = "Pins";
        const plain = buildNotationRows(varied.root, { ...FOCUS_OPTIONS, tableView: true });
        const bb5Row = plain.rowForNode.get(varied.bb5)!;
        expect(plain.rows[bb5Row]).toMatchObject({ type: "table", white: { node: varied.bb5 } });
        expect(plain.rows[bb5Row + 1]).toMatchObject({ type: "comment", coachComment: "Pins" });
    });

    test("the root as focus and no focus build the same rows", () => {
        const tree = focusTree();
        const plain = buildNotationRows(tree.root, FOCUS_OPTIONS);
        const rootFocus = buildNotationRows(tree.root, { ...FOCUS_OPTIONS, focus: tree.root });
        expect(rowSummary(rootFocus.rows)).toEqual(rowSummary(plain.rows));
    });

    test("a focus on a leaf shows its lead-in only", () => {
        const tree = focusTree();
        const model = buildNotationRows(tree.root, { ...FOCUS_OPTIONS, focus: tree.nc6 });
        expect(rowSummary(model.rows)).toEqual(["moves@0:e4 e5 Nf3 Nc6"]);
    });

    test("resolveFocusPath follows the move tokens after lines are reordered or deleted", () => {
        const tree = focusTree();
        const tokens = focusTokens(tree.root, [0, 0, 0]);
        expect(tokens).toEqual(["e4", "e5", "Nf3"]);
        expect(resolveFocusPath(tree.root, tokens)).toEqual([0, 0, 0]);
        // Reordered: d4 first, Bc4 before Nf3.
        tree.root.children.reverse();
        tree.e5.children.reverse();
        expect(resolveFocusPath(tree.root, tokens)).toEqual([1, 0, 1]);
        // Nf3 deleted: the deepest node of the sequence that still exists.
        tree.e5.children = tree.e5.children.filter((child) => child !== tree.nf3);
        expect(resolveFocusPath(tree.root, tokens)).toEqual([1, 0]);
        // The whole line deleted: no focus.
        tree.root.children = tree.root.children.filter((child) => child !== tree.e4);
        expect(resolveFocusPath(tree.root, tokens)).toEqual([]);
    });

    test.each([
        { focus: [0, 0], cursor: [0], expected: [0, 0] },
        { focus: [0, 0], cursor: [], expected: [0, 0] },
        { focus: [0, 0], cursor: [0, 0, 1, 0], expected: [0, 0] },
        { focus: [0, 0], cursor: [0, 1, 0], expected: [0] },
        { focus: [0, 0, 0], cursor: [1, 0], expected: [] },
    ])("widenFocusToCursor($focus, $cursor) is $expected", ({ focus, cursor, expected }) => {
        expect(widenFocusToCursor(focus, cursor)).toEqual(expected);
    });
});

describe("folding named positions", () => {
    test("a folded point shows its move and one row, nothing below it, not even its main continuation", () => {
        const tree = focusTree();
        tree.e5.positionName = "Open game";
        const folded = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            folds: foldsFor(tree.root, new Map([[variationCollapseKey(tree.root, [0, 0]), true]])),
        });
        expect(rowSummary(folded.rows)).toEqual([
            "moves@0:e4",
            "moves@1:d4 d5",
            "moves@0:e5",
            "fold@0:Open game:2:folded",
            "moves@1:c5 Nf3",
        ]);
        expect(folded.rowForNode.has(tree.nf3)).toBe(false);
        // The name is on the fold row, not beside the move.
        const row = folded.rows[2];
        if (row.type !== "moves") throw new Error("Expected inline moves");
        expect(row.moves[0].positionName).toBeUndefined();

        const open = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            folds: foldsFor(tree.root, new Map([[variationCollapseKey(tree.root, [0, 0]), false]])),
        });
        // The heading titles what is below it: its continuation, one level deeper as its own
        // block, comes before the alternatives to the named move (1...c5 2.Nf3).
        expect(rowSummary(open.rows).slice(2)).toEqual([
            "moves@0:e5",
            "fold@0:Open game:2:open",
            "moves@1:Nf3",
            "moves@2:Bc4",
            "moves@1:Nc6",
            "moves@1:c5 Nf3",
        ]);
        // The continuation keeps the main-line look; the alternatives take the side-line look.
        const continuation = open.rows[4];
        const alternative = open.rows.at(-1)!;
        if (continuation.type !== "moves" || alternative.type !== "moves")
            throw new Error("Expected inline moves");
        expect(continuation.sideLine).toBe(false);
        expect(continuation.moves[0].first).toBe(true);
        expect(alternative.sideLine).toBe(true);
        expect(alternative.moves[0].first).toBe(true);
    });

    test("a game end at a named move comes right after its heading, before the folded block", () => {
        const tree = focusTree();
        tree.e5.positionName = "Open game";
        tree.e5.gameEnd = {};
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            folds: foldsFor(tree.root, new Map([[variationCollapseKey(tree.root, [0, 0]), false]])),
        });
        expect(rowSummary(model.rows).slice(2, 6)).toEqual([
            "moves@0:e5",
            "fold@0:Open game:2:open",
            "gameEnd",
            "moves@1:Nf3",
        ]);
        const end = model.rows[4];
        if (end.type !== "gameEnd") throw new Error("Expected the game end");
        // The game end belongs to the move, not to the block its heading folds.
        expect(end).toMatchObject({ depth: 0, sideLine: false, hasAnalysis: true });
    });

    test("a game end inside a heading's block stands in that block", () => {
        const tree = focusTree();
        tree.e4.positionName = "King's pawn";
        tree.nf3.gameEnd = {};
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            folds: foldsFor(tree.root),
        });
        const end = model.rows.find((row) => row.type === "gameEnd");
        // 2.Nf3 lies in the block "King's pawn" folds, one level deeper, with the main line's look.
        expect(end).toMatchObject({ depth: 1, sideLine: false });
        if (end?.type !== "gameEnd") throw new Error("Expected the game end");
        expect(end.guides).toHaveLength(1);
    });

    test("headings inside a side line keep the side-line look and defer the alternatives there too", () => {
        const tree = focusTree();
        const d5 = tree.d4.children[0];
        d5.positionName = "Queen's pawn";
        d5.children = [fixtureNode("c4", { halfMoves: 3 })];
        tree.d4.children.push(fixtureNode("Nf6", { halfMoves: 2 }));
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            folds: foldsFor(tree.root),
        });
        const summary = rowSummary(model.rows);
        const start = summary.indexOf("moves@1:d4 d5");
        expect(summary.slice(start, start + 4)).toEqual([
            "moves@1:d4 d5",
            "fold@1:Queen's pawn:1:open",
            "moves@2:c4",
            "moves@2:Nf6",
        ]);
        for (const row of model.rows.slice(start, start + 4)) {
            if (!("sideLine" in row)) throw new Error("Expected a placed row");
            expect(row.sideLine).toBe(true);
        }
    });

    test("without a name the order stays: alternatives directly after the move, then its continuation", () => {
        const tree = focusTree();
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            folds: foldsFor(tree.root),
        });
        expect(rowSummary(model.rows)).toEqual([
            "moves@0:e4",
            "moves@1:d4 d5",
            "moves@0:e5",
            "moves@1:c5 Nf3",
            "moves@0:Nf3",
            "moves@1:Bc4",
            "moves@0:Nc6",
        ]);
    });

    test("guides: one line per block, two sibling side lines are two blocks, the heading block one", () => {
        const tree = focusTree();
        tree.e5.positionName = "Open game";
        const extra = fixtureNode("Nc3", { halfMoves: 3 });
        tree.e5.children.push(extra);
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            folds: foldsFor(tree.root, new Map([[variationCollapseKey(tree.root, [0, 0]), false]])),
        });
        const summary = rowSummary(model.rows);
        const guidesOf = (label: string) => {
            const row = model.rows[summary.indexOf(label)];
            return "guides" in row ? row.guides : [];
        };
        // The heading row is inside no block; its continuation opens one.
        expect(guidesOf("fold@0:Open game:3:open")).toEqual([]);
        expect(guidesOf("moves@1:Nf3")).toEqual([{ start: true, end: false }]);
        expect(guidesOf("moves@1:Nc6")).toEqual([{ start: false, end: true }]);
        // Inside the heading block, 3.Bc4 and 3.Nc3 are two blocks one level deeper, each with its
        // own start and end.
        expect(guidesOf("moves@2:Bc4")).toEqual([
            { start: false, end: false },
            { start: true, end: true },
        ]);
        expect(guidesOf("moves@2:Nc3")).toEqual([
            { start: false, end: false },
            { start: true, end: true },
        ]);
    });

    test("a named leaf and a named lead-in move are no fold points and show their name", () => {
        const tree = focusTree();
        tree.e4.positionName = "King's pawn";
        tree.nc6.positionName = "Two knights";
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            focus: tree.e5,
            folds: foldsFor(tree.root),
        });
        expect(model.rows.some((row) => row.type === "fold")).toBe(false);
        const names = model.rows.flatMap((row) =>
            row.type === "moves" ? row.moves.map((move) => move.positionName ?? "") : [],
        );
        expect(names).toContain("King's pawn");
        expect(names).toContain("Two knights");
    });

    test("a named position strictly below the focus folds; the focus itself does not", () => {
        const tree = focusTree();
        tree.e5.positionName = "Open game";
        tree.nf3.positionName = "King's knight";
        const states = new Map([
            [variationCollapseKey(tree.root, [0, 0]), true],
            [variationCollapseKey(tree.root, [0, 0, 0]), true],
        ]);
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            focus: tree.e5,
            folds: foldsFor(tree.root, states),
        });
        expect(rowSummary(model.rows)).toEqual([
            "moves@0:e4 e5",
            "moves@0:Nf3",
            "fold@0:King's knight:1:folded",
            "moves@1:Bc4",
        ]);
    });

    test("table view: a folded White move hides Black's reply and everything after it", () => {
        const tree = focusTree();
        tree.nf3.positionName = "King's knight";
        tree.e4.positionName = "King's pawn";
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            folds: foldsFor(
                tree.root,
                new Map([
                    [variationCollapseKey(tree.root, [0]), false],
                    [variationCollapseKey(tree.root, [0, 0, 0]), true],
                ]),
            ),
        });
        // The alternatives of a named main-line move wait until the rest of the main line, last
        // in first out, also when a folded heading ends it.
        expect(rowSummary(model.rows)).toEqual([
            "table:e4 …",
            "fold@0:King's pawn:3:open",
            "table:… e5",
            "moves@1:c5 Nf3",
            "table:Nf3 …",
            "fold@0:King's knight:1:folded",
            "moves@1:Bc4",
            "moves@1:d4 d5",
        ]);
        expect(model.rowForNode.has(tree.nc6)).toBe(false);
    });

    test("fold points start folded only above 400 nodes in the part shown", () => {
        // m1 m2 … m401: 401 nodes below the root, 400 below m1, 399 below m2.
        const root = defaultTree().root;
        const line: TreeNode[] = [];
        let node = root;
        for (let ply = 1; ply <= 401; ply += 1) {
            const child = fixtureNode(`m${ply}`, { halfMoves: ply });
            node.children = [child];
            line.push(child);
            node = child;
        }
        line[1].positionName = "Second";
        const foldOf = (focus?: TreeNode) =>
            buildNotationRows(root, { ...FOCUS_OPTIONS, focus, folds: foldsFor(root) }).rows.find(
                (row) => row.type === "fold",
            );
        expect(foldOf()).toMatchObject({ name: "Second", lines: 1, folded: true });
        // Focused on m1, the part shown holds 400 nodes: unfolded.
        expect(foldOf(line[0])).toMatchObject({ name: "Second", folded: false });
        // A toggled state wins over the default.
        const toggled = buildNotationRows(root, {
            ...FOCUS_OPTIONS,
            folds: foldsFor(root, new Map([[variationCollapseKey(root, [0, 0]), false]])),
        });
        expect(toggled.rows.find((row) => row.type === "fold")).toMatchObject({ folded: false });
    });

    test("table view: a named Black move folds alone, after a White boundary, and paired with White", () => {
        const fold = (named: (tree: ReturnType<typeof focusTree>) => void, folded: boolean) => {
            const tree = focusTree();
            named(tree);
            const key = tree.e5.positionName
                ? variationCollapseKey(tree.root, [0, 0])
                : variationCollapseKey(tree.root, [0, 0, 0, 0]);
            return rowSummary(
                buildNotationRows(tree.root, {
                    ...FOCUS_OPTIONS,
                    tableView: true,
                    folds: foldsFor(tree.root, new Map([[key, folded]])),
                }).rows,
            );
        };
        // e5 after a White boundary (e4 has alternatives): its reply Nf3 is hidden when folded.
        expect(fold((tree) => (tree.e5.positionName = "Open game"), true)).toEqual([
            "table:e4 …",
            "moves@1:d4 d5",
            "table:… e5",
            "fold@0:Open game:2:folded",
            "moves@1:c5 Nf3",
        ]);
        // Nc6 paired with Nf3 in one row; Nc6 is a leaf in focusTree, so give it a continuation.
        const paired = (folded: boolean) =>
            fold((tree) => {
                tree.nc6.positionName = "Knights";
                tree.nc6.children = [fixtureNode("Bb5", { halfMoves: 5 })];
            }, folded);
        expect(paired(true)).toEqual([
            "table:e4 …",
            "moves@1:d4 d5",
            "table:… e5",
            "moves@1:c5 Nf3",
            "table:Nf3 …",
            "moves@1:Bc4",
            "table:… Nc6",
            "fold@0:Knights:1:folded",
        ]);
        expect(paired(false).slice(-2)).toEqual(["fold@0:Knights:1:open", "table:Bb5 …"]);
        // Without Bc4, Nf3 and Nc6 share one row, and the fold row follows it.
        const sharedRow = (folded: boolean) =>
            fold((tree) => {
                tree.e5.children = [tree.nf3];
                tree.nc6.positionName = "Knights";
                tree.nc6.children = [fixtureNode("Bb5", { halfMoves: 5 })];
            }, folded);
        expect(sharedRow(true).slice(-2)).toEqual(["table:Nf3 Nc6", "fold@0:Knights:1:folded"]);
        expect(sharedRow(false).slice(-3)).toEqual([
            "table:Nf3 Nc6",
            "fold@0:Knights:1:open",
            "table:Bb5 …",
        ]);
        // A Black move alone in its row (the start is Black to move) folds the same way.
        const tree = focusTree(1);
        tree.e4.positionName = "Black first";
        const alone = rowSummary(
            buildNotationRows(tree.root, {
                ...FOCUS_OPTIONS,
                tableView: true,
                folds: foldsFor(tree.root, new Map([[variationCollapseKey(tree.root, [0]), true]])),
            }).rows,
        );
        expect(alone).toEqual(["table:… e4", "fold@0:Black first:3:folded", "moves@1:d4 d5"]);
    });

    test("foldKeysOnPath lists the named positions above the cursor and below the focus", () => {
        const tree = focusTree();
        tree.e4.positionName = "King's pawn";
        tree.e5.positionName = "Open game";
        tree.nc6.positionName = "Two knights";
        expect(foldKeysOnPath(tree.root, [0, 0, 0, 0])).toEqual(["e4", "e4 e5"]);
        expect(foldKeysOnPath(tree.root, [0, 0, 0, 0], 1)).toEqual(["e4 e5"]);
        expect(foldKeysOnPath(tree.root, [0, 0])).toEqual(["e4"]);
    });

    test("Collapse all folds every fold point without an entry, also in a small tree; an entry opens one", () => {
        const tree = focusTree();
        tree.e4.positionName = "King's pawn";
        tree.e5.positionName = "Open game";
        const folded = (rows: ReturnType<typeof buildNotationRows>["rows"]) =>
            rows.flatMap((row) => (row.type === "fold" && row.folded ? [row.name] : []));
        // Small tree: headings start open.
        expect(
            folded(
                buildNotationRows(tree.root, { ...FOCUS_OPTIONS, folds: foldsFor(tree.root) }).rows,
            ),
        ).toEqual([]);
        const all = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            folds: { ...foldsFor(tree.root), foldByDefault: true },
        });
        // The outer heading hides the inner one.
        expect(folded(all.rows)).toEqual(["King's pawn"]);
        expect(all.rowForNode.has(tree.e5)).toBe(false);
        const outerOpen = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            folds: {
                ...foldsFor(tree.root, new Map([[variationCollapseKey(tree.root, [0]), false]])),
                foldByDefault: true,
            },
        });
        expect(folded(outerOpen.rows)).toEqual(["Open game"]);
        expect(outerOpen.rowForNode.has(tree.nf3)).toBe(false);
    });

    test("hasFoldPoint finds a named move with a continuation strictly below the part", () => {
        const tree = focusTree();
        expect(hasFoldPoint(tree.root)).toBe(false);
        tree.nc6.positionName = "Leaf name";
        // A named move without a continuation folds nothing.
        expect(hasFoldPoint(tree.root)).toBe(false);
        tree.e5.positionName = "Open game";
        expect(hasFoldPoint(tree.root)).toBe(true);
        // The part's own node is the end of the lead-in.
        expect(hasFoldPoint(tree.e5)).toBe(false);
        expect(hasFoldPoint(tree.e4)).toBe(true);
    });

    test.each([false, true])(
        "carries the Coach's comment in table rows and diagram rows (tableView: %s)",
        (tableView) => {
            const tree = variedTree();
            tree.e4.coachComment = "The centre.";
            tree.nf3.coachComment = "Under the board.";
            tree.nf3.diagram = true;
            const model = buildNotationRows(tree.root, {
                tableView,
                showComments: true,
                showDiagrams: true,
                showVariations: true,
            });
            const diagram = model.rows.find((row) => row.type === "diagram");
            expect(diagram).toMatchObject({ node: tree.nf3, coachComment: "Under the board." });
            const comments = model.rows.filter((row) => row.type === "comment");
            expect(comments.some((row) => row.coachComment === "The centre.")).toBe(tableView);
            const hidden = buildNotationRows(tree.root, {
                tableView,
                showComments: false,
                showDiagrams: true,
                showVariations: true,
            });
            expect(hidden.rows.some((row) => row.type === "comment" && row.coachComment)).toBe(
                false,
            );
            expect(hidden.rows.find((row) => row.type === "diagram")).not.toHaveProperty(
                "coachComment",
            );
        },
    );
});

describe("Read line", () => {
    test("inline: exactly the moves from the start to the current move, with comments", () => {
        const tree = focusTree();
        tree.e4.comment = "King's pawn";
        tree.bc4.comment = "Italian";
        // The cursor in a side line: its line holds the main-line moves before it and nothing else.
        const model = buildNotationRows(tree.root, { ...FOCUS_OPTIONS, line: tree.bc4 });
        expect(rowSummary(model.rows)).toEqual(["moves@0:e4 e5 Bc4"]);
        for (const hidden of [tree.c5, tree.d4, tree.nf3, tree.nc6]) {
            expect(model.rowForNode.has(hidden)).toBe(false);
        }
        const line = model.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        expect(line.moves.map((move) => move.node)).toEqual([tree.e4, tree.e5, tree.bc4]);
        expect(line.moves.map((move) => move.node.comment)).toEqual(["King's pawn", "", "Italian"]);
    });

    test("moves played beside the tree follow the line as trial moves (row 75)", () => {
        const tree = focusTree();
        const qh5 = fixtureNode("Qh5", { halfMoves: 3 });
        const nc6 = fixtureNode("Nc6", { halfMoves: 4 });
        const inline = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.e5,
            trial: [qh5, nc6],
        });
        expect(rowSummary(inline.rows)).toEqual(["moves@0:e4 e5 Qh5 Nc6"]);
        const row = inline.rows[0];
        if (row.type !== "moves") throw new Error("Expected an inline line");
        expect(row.moves.map((move) => move.trialPly)).toEqual([undefined, undefined, 1, 2]);
        expect(inline.rowForNode.get(nc6)).toBe(0);
        const table = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            line: tree.e5,
            trial: [qh5, nc6],
        });
        expect(rowSummary(table.rows)).toEqual(["table:e4 e5", "table:Qh5 Nc6"]);
        const pair = table.rows[1];
        if (pair.type !== "table") throw new Error("Expected a table row");
        expect([pair.white?.trialPly, pair.black?.trialPly]).toEqual([1, 2]);
        // Without a line there are no trial moves to show.
        const tree2 = buildNotationRows(tree.root, { ...FOCUS_OPTIONS, trial: [qh5] });
        expect(tree2.rowForNode.has(qh5)).toBe(false);
    });

    test("a line takes the place of a focus and of folds", () => {
        const tree = focusTree();
        tree.e5.positionName = "Open game";
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            focus: tree.e4,
            folds: foldsFor(tree.root),
            line: tree.nc6,
        });
        expect(rowSummary(model.rows)).toEqual(["moves@0:e4 e5 Nf3 Nc6"]);
    });

    test("table view from a Black-to-move start numbers the line from the start position", () => {
        const tree = focusTree(1);
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            line: tree.nf3,
        });
        expect(rowSummary(model.rows)).toEqual(["table:… e4", "table:e5 Nf3"]);
    });

    test("the line game's comments take the place of the merged ones (f-20261212-07, G4)", () => {
        const tree = focusTree();
        tree.e4.comment = "Merged e4";
        tree.e5.comment = "Merged e5";
        tree.nf3.startingComment = "Merged lead";
        const lineComments = new Map([
            [tree.e4, { comment: "Game e4" }],
            [tree.e5, { comment: "" }],
            [tree.nf3, { comment: "Game Nf3", startingComment: "Game lead" }],
        ]);
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.nc6,
            lineComments,
        });
        const line = model.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        // Nc6 has no entry (the line's game does not hold it): it keeps its own comment.
        expect(line.moves.map((move) => move.comment ?? move.node.comment)).toEqual([
            "Game e4",
            "",
            "Game Nf3",
            "",
        ]);
        expect(line.moves[2].startingComment).toBe("Game lead");
        expect(line.moves[3].comment).toBeUndefined();

        // A line game without a starting comment shows none, though the merged move has one.
        const cleared = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.nc6,
            lineComments: new Map([[tree.nf3, { comment: "Game Nf3" }]]),
        }).rows[0];
        if (cleared.type !== "moves") throw new Error("Expected an inline line");
        expect(cleared.moves[2].startingComment).toBe("");
    });

    test("a diagram on the line shows the line game's comment under its board", () => {
        const tree = focusTree();
        tree.e5.diagram = true;
        tree.e5.comment = "Merged e5";
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.e5,
            lineComments: new Map([[tree.e5, { comment: "Game e5" }]]),
        });
        const diagram = model.rows.find((row) => row.type === "diagram");
        expect(diagram?.type === "diagram" && diagram.comment).toBe("Game e5");
    });

    test("table view: an empty line-game comment shows no row and keeps the moves paired", () => {
        const tree = focusTree();
        tree.e4.comment = "Merged e4";
        const merged = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            line: tree.e5,
        });
        expect(rowSummary(merged.rows)).toEqual(["table:e4 …", "comment:Merged e4", "table:… e5"]);
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            line: tree.e5,
            lineComments: new Map([
                [tree.e4, { comment: "" }],
                [tree.e5, { comment: "Game e5" }],
            ]),
        });
        expect(rowSummary(model.rows)).toEqual(["table:e4 e5", "comment:Game e5"]);
    });

    test("at the start position the line holds no move, only the start comment", () => {
        const tree = focusTree();
        tree.root.comment = "Start";
        const model = buildNotationRows(tree.root, { ...FOCUS_OPTIONS, line: tree.root });
        expect(rowSummary(model.rows)).toEqual(["comment:Start"]);
    });
});

describe("Read line with only the current move's comment (sheet row 74)", () => {
    function commented() {
        const tree = focusTree();
        tree.root.comment = "Start";
        tree.e4.comment = "King's pawn";
        tree.e4.coachComment = "Coach on e4";
        tree.e5.startingComment = "Before e5";
        tree.nf3.comment = "Knight out";
        tree.nc6.comment = "Defends e5";
        return tree;
    }

    test("inline: the current move's comments show, earlier moves carry a marker instead", () => {
        const tree = commented();
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.nc6,
            commentsAt: tree.nc6,
        });
        // No start comment row: the cursor is not at the start.
        expect(rowSummary(model.rows)).toEqual(["moves@0:e4 e5 Nf3 Nc6"]);
        const line = model.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        expect(line.moves.map((move) => move.hiddenComment)).toEqual([
            "King's pawn Coach on e4",
            "Before e5",
            "Knight out",
            undefined,
        ]);
        expect(line.moves.map((move) => move.commentsHidden)).toEqual([
            true,
            true,
            true,
            undefined,
        ]);
        // The hidden starting comment is not shown before its move.
        expect(line.moves[1].startingComment).toBe("");
    });

    test("at the start position the start comment shows", () => {
        const tree = commented();
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.root,
            commentsAt: tree.root,
        });
        expect(rowSummary(model.rows)).toEqual(["comment:Start"]);
    });

    test("the starting comment of the current move shows before it", () => {
        const tree = commented();
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.e5,
            commentsAt: tree.e5,
        });
        const line = model.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        expect(line.moves[1].startingComment).toBe("Before e5");
        expect(line.moves[1].hiddenComment).toBeUndefined();
    });

    test("table view: hidden comments add no row and let the moves pair", () => {
        const tree = commented();
        tree.e5.startingComment = undefined;
        const all = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            line: tree.nc6,
        });
        expect(rowSummary(all.rows)).toEqual([
            "comment:Start",
            "table:e4 …",
            "comment:King's pawn",
            "table:… e5",
            "table:Nf3 …",
            "comment:Knight out",
            "table:… Nc6",
            "comment:Defends e5",
        ]);
        const current = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            tableView: true,
            line: tree.nc6,
            commentsAt: tree.nc6,
        });
        expect(rowSummary(current.rows)).toEqual([
            "table:e4 e5",
            "table:Nf3 Nc6",
            "comment:Defends e5",
        ]);
        const first = current.rows[0];
        if (first.type !== "table") throw new Error("Expected a table row");
        expect(first.white?.hiddenComment).toBe("King's pawn Coach on e4");
    });

    test("a comment of commands or blanks only is hidden too, with no marker", () => {
        const tree = commented();
        tree.e4.comment = "[%clk 0:05:00]";
        tree.e4.coachComment = "   ";
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.e5,
            commentsAt: tree.e5,
        });
        const line = model.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        expect(line.moves[0].commentsHidden).toBe(true);
        expect(line.moves[0].hiddenComment).toBeUndefined();
    });

    test("a diagram on the current move keeps its comment and the Coach's under the board", () => {
        const tree = commented();
        tree.nf3.diagram = true;
        tree.nf3.coachComment = "Coach on Nf3";
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.nf3,
            commentsAt: tree.nf3,
        });
        const diagram = model.rows.find((row) => row.type === "diagram");
        expect(diagram).toMatchObject({ comment: "Knight out", coachComment: "Coach on Nf3" });
    });

    test("a marker carries the line game's starting comment, not the merged one", () => {
        const tree = commented();
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.nf3,
            commentsAt: tree.nf3,
            lineComments: new Map([
                [tree.e5, { comment: "Game e5", startingComment: "Game lead" }],
                [tree.e4, { comment: "Game e4" }],
            ]),
        });
        const line = model.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        expect(line.moves[1].hiddenComment).toBe("Game lead Game e5");
        // A line game without a starting comment drops the merged one ("Before e5") as well.
        const without = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.nf3,
            commentsAt: tree.nf3,
            lineComments: new Map([[tree.e5, { comment: "Game e5" }]]),
        }).rows[0];
        if (without.type !== "moves") throw new Error("Expected an inline line");
        expect(without.moves[1].hiddenComment).toBe("Game e5");
    });

    test("a cut marker never splits a character outside the BMP", () => {
        const tree = commented();
        tree.e4.coachComment = undefined;
        tree.e4.comment = `${"x".repeat(298)}😀😀😀`;
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.e5,
            commentsAt: tree.e5,
        });
        const line = model.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        expect(line.moves[0].hiddenComment).toBe(`${"x".repeat(298)}😀…`);
    });

    test("a diagram on an earlier move keeps its board without the comment", () => {
        const tree = commented();
        tree.e4.diagram = true;
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.nf3,
            commentsAt: tree.nf3,
        });
        const diagram = model.rows.find((row) => row.type === "diagram");
        expect(diagram?.type === "diagram" && diagram.comment).toBe("");
        expect(diagram).not.toHaveProperty("coachComment");
    });

    test("the line game's comment is what an earlier move's marker carries", () => {
        const tree = commented();
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.nf3,
            commentsAt: tree.nf3,
            lineComments: new Map([[tree.e4, { comment: "Game e4" }]]),
        });
        const line = model.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        expect(line.moves[0].hiddenComment).toBe("Game e4 Coach on e4");
    });

    test("a long comment is cut for the marker; commands never show", () => {
        const tree = commented();
        tree.e4.comment = `[%clk 0:05:00] ${"x".repeat(400)}`;
        tree.e4.coachComment = undefined;
        const model = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            line: tree.e5,
            commentsAt: tree.e5,
        });
        const line = model.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        const marker = line.moves[0].hiddenComment!;
        expect(marker.length).toBe(300);
        expect(marker.endsWith("…")).toBe(true);
        expect(marker).not.toContain("%clk");
    });

    test("comments off: no marker; without a line, commentsAt changes nothing", () => {
        const tree = commented();
        const off = buildNotationRows(tree.root, {
            ...FOCUS_OPTIONS,
            showComments: false,
            line: tree.nc6,
            commentsAt: tree.nc6,
        });
        const line = off.rows[0];
        if (line.type !== "moves") throw new Error("Expected an inline line");
        expect(line.moves.every((move) => move.hiddenComment === undefined)).toBe(true);

        const whole = buildNotationRows(tree.root, { ...FOCUS_OPTIONS, commentsAt: tree.nc6 });
        expect(whole.rows[0]).toMatchObject({ type: "comment", comment: "Start" });
        const moves = whole.rows.flatMap((row) => (row.type === "moves" ? row.moves : []));
        expect(moves.every((move) => move.hiddenComment === undefined)).toBe(true);
    });
});
