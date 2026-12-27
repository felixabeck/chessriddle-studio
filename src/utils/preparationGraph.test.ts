import { describe, expect, test } from "vitest";
import type { IndexedRepertoireChapter } from "@/state/repertoireIndex";
import {
    boardAfter,
    buildChapter,
    line,
    makeFile,
    type MoveSpec,
    statRow,
    statsOfGames,
} from "@/tests/preparationFixtures";
import { computePreparationView, preparationSelection } from "@/utils/opponentPreparation";
import {
    buildPreparationGraph,
    type DefenceChoices,
    NO_TICKS,
    opponentToMovePositions,
    preparationLikelihood,
    tickKey,
} from "@/utils/preparationGraph";
import type { TreeStatistics } from "@/utils/repertoire";
import { getBoardState } from "@/utils/treeReducer";
import { moveKey } from "@/utils/preparationNotation";

const at = (moves: string) => boardAfter(moves === "" ? [] : moves.split(" "));

function black(chapter: number, moves: MoveSpec[], fen?: string): IndexedRepertoireChapter {
    return buildChapter({ chapter, fen, headers: { orientation: "black" }, moves }).chapter;
}
const blackFile = (...chapters: MoveSpec[][]) =>
    makeFile(
        "Black",
        chapters.map((moves, index) => black(index, moves)),
    );

function reference(entries: Record<string, Record<string, number>>): TreeStatistics {
    return new Map(
        Object.entries(entries).map(([moves, counts]) => [
            at(moves),
            {
                moves: Object.entries(counts).map(([move, white]) => ({
                    move,
                    white,
                    draw: 0,
                    black: 0,
                })),
                total: Object.values(counts).reduce((sum, count) => sum + count, 0),
            },
        ]),
    );
}

describe("buildPreparationGraph", () => {
    test("a transposition with a lost move keeps its edge", () => {
        // 1. e3 e6 2. e4 e5 reaches the position of 1. e4 e5 two half-moves later.
        const graph = buildPreparationGraph(
            [blackFile(line("e4", "e5", "Nf3"), line("e3", "e6", "e4", "e5"))],
            "white",
        );
        expect(graph.positions.get(at("e3 e6 e4"))!.moves.get("e5")).toBe(at("e4 e5"));
    });

    test("a chapter that starts later keeps the edges of the others", () => {
        const { root } = buildChapter({ moves: line("e4", "c5") });
        const fen = root.children[0].children[0].fen;
        const files = [
            makeFile("Black", [black(0, line("Nf3", "d6"), fen), black(1, line("e4", "c5"))]),
        ];
        const graph = buildPreparationGraph(files, "white");
        expect(graph.positions.get(at("e4"))!.moves.get("c5")).toBe(getBoardState(fen));
        expect(graph.order.indexOf(at("e4"))).toBeLessThan(graph.order.indexOf(getBoardState(fen)));
    });

    test("a repetition ends the walk but still counts as covered", () => {
        const graph = buildPreparationGraph(
            [blackFile(line("Nf3", "Nf6", "Ng1", "Ng8", "Nf3"))],
            "white",
        );
        const last = graph.positions.get(at("Nf3 Nf6 Ng1"))!;
        expect([...last.moves.keys()]).toEqual([]);
        expect([...last.covered]).toEqual(["Ng8"]);
        expect(graph.order).toHaveLength(4);
    });

    test("the user's mistakes are no repertoire moves, the opponent's stay", () => {
        const graph = buildPreparationGraph(
            [
                blackFile([
                    {
                        san: "e4",
                        children: [
                            { san: "f6", nags: [4], children: line("d4") },
                            { san: "c5", children: [{ san: "Qh5", nags: [2] }] },
                        ],
                    },
                ]),
            ],
            "white",
        );
        expect([...graph.positions.get(at("e4"))!.moves.keys()]).toEqual(["c5"]);
        expect(graph.options.size).toBe(0);
        expect(graph.positions.has(at("e4 c5 Qh5"))).toBe(true);
    });

    test("a paused line is not followed nor offered, but its moves count as covered", () => {
        const paused = blackFile(
            [
                {
                    san: "e4",
                    children: [
                        { san: "e5", paused: true, children: line("Nf3", "Nc6") },
                        {
                            san: "c5",
                            children: [{ san: "Qh5", paused: true, children: line("e6") }],
                        },
                    ],
                },
            ],
            // Paused above a move that the first chapter's position after 1. e4 holds too.
            [{ san: "e4", paused: true, children: line("d5") }],
        );
        const graph = buildPreparationGraph([paused], "white");
        const e4 = graph.positions.get(at("e4"))!;
        expect([...e4.moves.keys()]).toEqual(["c5"]);
        expect([...e4.covered].sort()).toEqual(["c5", "d5", "e5"]);
        expect(graph.options.size).toBe(0);
        const c5 = graph.positions.get(at("e4 c5"))!;
        expect([...c5.moves.keys()]).toEqual([]);
        expect([...c5.covered]).toEqual(["Qh5"]);
        expect(graph.positions.has(at("e4 c5 Qh5"))).toBe(false);
        expect(e4.sources.map(({ answers }) => answers)).toEqual([["c5"]]);
        // The order of the chapters does not matter.
        const turned = buildPreparationGraph(
            [{ ...paused, chapters: [...paused.chapters].reverse() }],
            "white",
        );
        expect([...turned.positions.get(at("e4"))!.covered].sort()).toEqual(["c5", "d5", "e5"]);
    });

    test("offers the defences after his first move with their files, whatever is chosen", () => {
        const files = [
            makeFile("Caro", [black(0, line("e4", "c6", "d4", "d5"))]),
            makeFile("Sicilian", [black(0, line("e4", "c5", "Nf3", "d6"))]),
            makeFile("Sicilian 2", [black(0, line("e4", "c5", "Nf3", "Nc6"))]),
        ];
        const build = (choices?: DefenceChoices) => buildPreparationGraph(files, "white", choices);
        const options = [
            [
                at("e4"),
                [
                    { san: "c6", files: ["Caro"] },
                    { san: "c5", files: ["Sicilian", "Sicilian 2"] },
                ],
            ],
        ];
        // Two replies later in the game are no choice.
        expect([...build().options]).toEqual(options);

        const chosen = build({ [at("e4")]: "c5" });
        expect([...chosen.options]).toEqual(options);
        expect([...chosen.removedMoves]).toEqual([moveKey(at("e4"), "c6")]);
        expect(chosen.positions.has(at("e4 c6 d4"))).toBe(false);
        // A move the files no longer hold chooses nothing.
        expect(build({ [at("e4")]: "e5" }).removedMoves.size).toBe(0);
    });

    describe("chapters that start below a move the choice takes out", () => {
        const fenAfter = (moves: string) => {
            let node = buildChapter({ moves: line(...moves.split(" ")) }).root;
            while (node.children.length > 0) node = node.children[0];
            return node.fen;
        };
        const defences = [black(0, line("e4", "c5", "Nf3", "d6")), black(1, line("e4", "e5"))];
        const build = (...later: IndexedRepertoireChapter[]) =>
            buildPreparationGraph([makeFile("Black", [...defences, ...later])], "white", {
                [at("e4")]: "e5",
            });
        const najdorf = black(2, line("d4", "cxd4"), fenAfter("e4 c5 Nf3 d6"));

        test("go with it, also one that starts inside another of them", () => {
            const deeper = black(3, line("Nxd4", "Nf6"), fenAfter("e4 c5 Nf3 d6 d4 cxd4"));
            const graph = build(deeper, najdorf);
            expect([...graph.positions.keys()].sort()).toEqual(
                [at(""), at("e4"), at("e4 e5")].sort(),
            );
        });

        test("stay when a line that is still played reaches them", () => {
            // 1. Nf3 d6 2. e4 c5 comes to the same position by moves nobody took out.
            const other = black(3, line("Nf3", "d6", "e4", "c5"));
            expect(build(najdorf, other).positions.has(at("e4 c5 Nf3 d6 d4"))).toBe(true);
        });

        test("go with it when only a paused line reaches them", () => {
            const reaching = (paused?: true) =>
                black(3, [{ san: "Nf3", paused, children: line("d6", "e4", "c5") }]);
            const kept = (chapter: IndexedRepertoireChapter) =>
                build(najdorf, chapter).positions.has(at("e4 c5 Nf3 d6 d4"));
            expect(kept(reaching())).toBe(true);
            expect(kept(reaching(true))).toBe(false);
        });

        test("go with it when only a line the user marked as a mistake reaches them", () => {
            const mistake = black(3, [
                { san: "Nf3", children: [{ san: "d6", nags: [2], children: line("e4", "c5") }] },
            ]);
            expect(build(najdorf, mistake).positions.has(at("e4 c5 Nf3 d6 d4"))).toBe(false);
            // Nor does a mistake take a chapter out: this start is reached by nothing else.
            const refuted = black(2, line("d4", "cxd4"), fenAfter("e4 c5 a3 d6"));
            const marked = black(3, [
                {
                    san: "e4",
                    children: [
                        { san: "c5", nags: [2], children: [{ san: "a3", children: line("d6") }] },
                    ],
                },
            ]);
            expect(build(refuted, marked).positions.has(at("e4 c5 a3 d6 d4"))).toBe(true);
        });

        test("do not hold each other in the training", () => {
            // Each of the two starts at a position the other one comes to.
            const there = black(2, line("Nc6", "Ng1", "Nb8", "Nf3"), fenAfter("e4 c5 Nf3"));
            const back = black(3, line("Nb8", "Nf3", "Nc6"), fenAfter("e4 c5 Nf3 Nc6 Ng1"));
            expect(build(there, back).positions.size).toBe(3);
        });

        test("a start no other chapter reaches stays, and every one without a choice", () => {
            const own = black(2, line("Nf3", "d5"), fenAfter("d4 Nf6 c4 e6"));
            expect(build(own).positions.has(at("d4 Nf6 c4 e6 Nf3"))).toBe(true);
            const all = buildPreparationGraph([makeFile("Black", [...defences, najdorf])], "white");
            expect(all.positions.has(at("e4 c5 Nf3 d6 d4"))).toBe(true);
        });
    });

    test("a return to the starting position is the repetition, also when a later chapter comes first", () => {
        const { root } = buildChapter({ moves: line("Nf3") });
        const files = [
            makeFile("Black", [
                black(0, line("Nf6", "Ng1", "Ng8"), root.children[0].fen),
                black(1, line("Nf3", "d5")),
            ]),
        ];
        const graph = buildPreparationGraph(files, "white");
        expect([...graph.positions.get(at(""))!.moves.keys()]).toEqual(["Nf3"]);
        expect(graph.positions.get(at(""))!.predecessors.size).toBe(0);
        expect([...graph.groupMoves.keys()]).toEqual([moveKey(at(""), "Nf3")]);
    });

    test("nothing leads to the starting position, and the earlier of two later starts comes first", () => {
        const { root } = buildChapter({ moves: line("Nf3") });
        const back = buildPreparationGraph(
            [
                makeFile("Black", [
                    black(0, line("Nf6", "Ng1", "Ng8"), root.children[0].fen),
                    black(1, line("e4", "c5")),
                ]),
            ],
            "white",
        );
        expect(back.positions.get(at(""))!.predecessors.size).toBe(0);
        expect(back.groupMoves.has(moveKey(at(""), "e4"))).toBe(true);

        const { root: start } = buildChapter({ moves: line("e4", "Nc6") });
        const [e4] = start.children;
        const white = (chapter: number, moves: MoveSpec[], fen: string) =>
            buildChapter({ chapter, fen, headers: { orientation: "white" }, moves }).chapter;
        const graph = buildPreparationGraph(
            [
                makeFile("White", [
                    white(0, line("Nf3", "Nb8", "Ng1"), e4.children[0].fen),
                    white(1, line("Nc6"), e4.fen),
                ]),
            ],
            "black",
        );
        expect([...graph.positions.get(at("e4"))!.moves.keys()]).toEqual(["Nc6"]);
        expect([...graph.positions.get(at("e4 Nc6 Nf3 Nb8"))!.moves.keys()]).toEqual([]);
    });

    test("nothing below a mistake is offered as a choice", () => {
        const { chapter } = buildChapter({
            headers: { orientation: "white" },
            moves: [
                {
                    san: "f3",
                    nags: [4],
                    children: [{ san: "e5", children: [{ san: "g4" }, { san: "Kf2" }] }],
                },
            ],
        });
        expect(buildPreparationGraph([makeFile("White", [chapter])], "black").options.size).toBe(0);
    });

    test("practice asks no position of a chapter it cannot use, nor White's starting position", () => {
        const usable = black(0, line("e4", "c5"));
        const lossy = { ...black(1, line("d4", "d5")), usable: false };
        const graph = buildPreparationGraph([makeFile("Black", [usable, lossy])], "white");
        expect(graph.positions.get(at("e4"))!.sources).toHaveLength(1);
        expect(graph.positions.get(at("d4"))!.sources).toHaveLength(0);

        const { chapter } = buildChapter({
            headers: { orientation: "white" },
            moves: line("e4", "e5", "Nf3"),
        });
        const white = buildPreparationGraph([makeFile("White", [chapter])], "black");
        expect(white.positions.get(at(""))!.sources).toHaveLength(0);
        expect(white.positions.get(at("e4 e5"))!.sources).toHaveLength(1);
    });

    test("a White repertoire offers its first moves and its moves after the first reply", () => {
        const white = (chapter: number, moves: MoveSpec[]) =>
            buildChapter({ chapter, headers: { orientation: "white" }, moves }).chapter;
        const files = [
            makeFile("White", [
                white(0, line("e4", "e5", "Nf3", "Nc6", "Bb5")),
                white(1, line("e4", "e5", "Bc4", "Nc6", "d3")),
                white(2, line("e4", "e5", "Nf3", "Nc6", "Bc4")),
                white(3, line("d4")),
            ]),
        ];
        const graph = buildPreparationGraph(files, "black");
        expect([...graph.options.keys()]).toEqual([at(""), at("e4 e5")]);
        expect([...graph.groupMoves.keys()]).toEqual([moveKey(at("e4"), "e5")]);
        // A choice that takes a line out takes the later choice in it along, but not its own.
        const queen = buildPreparationGraph(files, "black", { [at("")]: "d4" });
        expect([...queen.options.keys()]).toEqual([at("")]);
    });
});

describe("preparationLikelihood", () => {
    const sharesSum = (moves: string[], share: (san: string) => number) =>
        moves.reduce((sum, san) => sum + share(san), 0);

    test("multiplies his choices along the line and leaves the user's moves out", () => {
        const graph = buildPreparationGraph(
            [blackFile(line("e4", "c5", "Nf3", "d6"), line("d4", "d5"))],
            "white",
        );
        const { reach } = preparationLikelihood(
            graph,
            statsOfGames([
                { moves: "e4 c5 Nf3 d6", year: 2026, count: 10 },
                { moves: "e4 e5 Nf3", year: 2026, count: 990 },
                { moves: "d4 d5", year: 2026, count: 1000 },
            ]),
            null,
        );
        // Only 10 of 2000 games reach the Sicilian, but the user plays it whenever he plays 1. e4.
        expect(reach.get(at("e4 c5 Nf3"))).toBeCloseTo(0.5, 2);
        expect(reach.get(at("e4 c5 Nf3 d6"))).toBe(reach.get(at("e4 c5 Nf3")));
    });

    test("of the user's ways to a position only the likeliest counts", () => {
        const { reach } = preparationLikelihood(
            buildPreparationGraph(
                [
                    blackFile(
                        line("d4", "Nf6", "c4", "e6", "Nc3", "d5"),
                        line("d4", "d5", "c4", "e6", "Nc3", "Nf6"),
                    ),
                ],
                "white",
            ),
            statsOfGames([
                { moves: "d4 Nf6 c4 e6 Nc3", year: 2026, count: 30 },
                { moves: "d4 Nf6 Nf3", year: 2026, count: 30 },
                { moves: "d4 d5 c4 e6 Nc3", year: 2026, count: 20 },
                { moves: "d4 d5 Nf3", year: 2026, count: 30 },
            ]),
            null,
        );
        const meeting = reach.get(at("d4 Nf6 c4 e6 Nc3 d5"))!;
        expect(meeting).toBe(reach.get(at("d4 Nf6 c4 e6 Nc3")));
        expect(meeting).toBeCloseTo(0.5, 1);
        expect(reach.get(at("d4 d5 c4 e6 Nc3"))).toBeLessThan(meeting);
    });

    test("the user's ways count once also where they meet behind a move of the opponent", () => {
        const { reach } = preparationLikelihood(
            buildPreparationGraph(
                [
                    blackFile(
                        line("d4", "Nf6", "c4", "c5", "d5", "e6"),
                        line("d4", "c5", "d5", "Nf6", "c4", "e6"),
                    ),
                ],
                "white",
            ),
            statsOfGames([
                { moves: "d4 Nf6 c4 c5 d5", year: 2026, count: 30 },
                { moves: "d4 Nf6 Nf3", year: 2026, count: 30 },
                { moves: "d4 c5 d5 Nf6 c4", year: 2026, count: 20 },
                { moves: "d4 c5 d5 Nf6 Nc3", year: 2026, count: 30 },
            ]),
            null,
        );
        // Half by 1...Nf6, two in five by 1...c5; added up they would come to nine in ten.
        expect(reach.get(at("d4 Nf6 c4 c5 d5"))).toBeCloseTo(0.5, 1);
    });

    test("the user's first moves into one position do not add up", () => {
        const white = buildPreparationGraph(
            [
                makeFile("White", [
                    buildChapter({ moves: line("d4", "Nf6", "c4", "e6", "Nc3") }).chapter,
                    buildChapter({ chapter: 1, moves: line("c4", "Nf6", "d4", "e6") }).chapter,
                ]),
            ],
            "black",
        );
        const { reach } = preparationLikelihood(
            white,
            statsOfGames([
                { moves: "d4 Nf6 c4 e6", year: 2026, count: 60 },
                { moves: "d4 d5", year: 2026, count: 40 },
                { moves: "c4 Nf6 d4 e6", year: 2026, count: 40 },
                { moves: "c4 e5", year: 2026, count: 60 },
            ]),
            null,
        );
        expect(reach.get(at("d4 Nf6 c4"))).toBeCloseTo(0.6, 1);
    });

    test("ways that part at his move add up, also behind a move of the user", () => {
        const { reach } = preparationLikelihood(
            buildPreparationGraph(
                [blackFile(line("d4", "Nf6", "c4", "e6"), line("c4", "Nf6", "d4", "e6"))],
                "white",
            ),
            statsOfGames([
                { moves: "d4 Nf6 c4 e6", year: 2026, count: 30 },
                { moves: "c4 Nf6 d4 e6", year: 2026, count: 20 },
                { moves: "e4", year: 2026, count: 50 },
            ]),
            null,
        );
        expect(reach.get(at("d4 Nf6 c4"))).toBeCloseTo(0.5, 1);
    });

    test("newer games count more; undated ones like ten years old", () => {
        const graph = buildPreparationGraph([blackFile(line("e4"), line("d4"))], "white");
        const share = (games: Parameters<typeof statsOfGames>[0]) =>
            preparationLikelihood(graph, statsOfGames(games), null).moveShare(at(""), "e4");
        const balanced = share([
            { moves: "e4", year: 2026, count: 8 },
            { moves: "d4", year: 2026, count: 8 },
        ]);
        expect(balanced).toBeCloseTo(0.5);
        // At his first move a year and a half halve a game, so three years quarter it.
        expect(
            share([
                { moves: "e4", year: 2023, count: 32 },
                { moves: "d4", year: 2026, count: 8 },
            ]),
        ).toBeCloseTo(0.5);
        // An undated game weighs like a ten-year-old one at the ordinary half-life of three
        // years, which his first move reaches after five.
        expect(
            share([
                { moves: "e4", count: 8 },
                { moves: "d4", year: 2026, count: 8 },
            ]),
        ).toBeCloseTo(
            share([
                { moves: "e4", year: 2021, count: 8 },
                { moves: "d4", year: 2026, count: 8 },
            ]),
        );
        // An opponent who stopped playing keeps his proportions.
        expect(
            share([
                { moves: "e4", year: 2003, count: 32 },
                { moves: "d4", year: 2006, count: 8 },
            ]),
        ).toBeCloseTo(0.5);
    });

    test("one more game never lowers a move's share, and the shares stay within 1", () => {
        const graph = buildPreparationGraph([blackFile(line("e4"), line("d4"))], "white");
        const general = reference({ "": { e4: 3, d4: 1, c4: 6 } });
        let before = 0;
        for (let count = 0; count < 5; count++) {
            const { moveShare } = preparationLikelihood(
                graph,
                statsOfGames([
                    ...(count > 0 ? [{ moves: "e4", year: 2024, count }] : []),
                    { moves: "c4", year: 2026, count: 3 },
                ]),
                general,
            );
            const share = moveShare(at(""), "e4");
            expect(share).toBeGreaterThan(before);
            expect(sharesSum(["e4", "d4", "c4"], (san) => moveShare(at(""), san))).toBeLessThan(
                1.0001,
            );
            before = share;
        }
    });

    test("without his games the general frequency decides, and the shares still stay within 1", () => {
        const graph = buildPreparationGraph(
            [blackFile(line("d4", "f5", "g3"), line("d4", "f5", "c4"), line("d4", "f5", "Nc3"))],
            "white",
        );
        const shares = (general: TreeStatistics | null) => {
            const { moveShare } = preparationLikelihood(
                graph,
                statsOfGames([{ moves: "d4 d5", year: 2026, count: 280 }]),
                general,
            );
            return ["g3", "c4", "Nc3"].map((san) => moveShare(at("d4 f5"), san));
        };
        const [g3, c4, nc3] = shares(reference({ "d4 f5": { g3: 60, c4: 30, Nf3: 10 } }));
        expect([g3, c4, nc3]).toEqual([0.6, 0.3, 0.01]);
        for (const share of shares(null)) expect(share).toBeCloseTo(1 / 3);
        // One recorded game: each unrecorded reply would count as much as the recorded one.
        const thin = shares(reference({ "d4 f5": { g3: 1 } }));
        expect(thin.reduce((sum, share) => sum + share, 0)).toBeCloseTo(1);
    });

    test("where he reached the next position by another move order, those games count", () => {
        const graph = buildPreparationGraph(
            [blackFile(line("d4", "f5", "g3"), line("d4", "f5", "c4"))],
            "white",
        );
        const { moveShare } = preparationLikelihood(
            graph,
            statsOfGames([
                { moves: "g3 f5 d4", year: 2026, count: 4 },
                { moves: "d4 d5", year: 2026, count: 10 },
            ]),
            reference({ "d4 f5": { g3: 1, c4: 9 } }),
        );
        expect(moveShare(at("d4 f5"), "g3")).toBeCloseTo((4 + 0.05) / 4.5);
    });

    test("every position of the graph can come up, also below a root he never reached", () => {
        const { root } = buildChapter({ moves: line("b4", "e5") });
        const fen = root.children[0].children[0].fen;
        const files = [
            makeFile("Black", [black(0, line("Bb2", "Bxb4"), fen), black(1, line("e4", "c5"))]),
        ];
        const { reach } = preparationLikelihood(
            buildPreparationGraph(files, "white"),
            statsOfGames([{ moves: "d4 d5", year: 2026, count: 100 }]),
            reference({ "": { d4: 5, e4: 0 } }),
        );
        for (const value of reach.values()) {
            expect(value).toBeGreaterThan(0);
            expect(value).toBeLessThanOrEqual(1);
        }
        expect(reach.size).toBe(6);
    });
});

describe("selectPreparation", () => {
    const files = [
        blackFile(
            line("e4", "c5", "Nf3", "d6", "d4", "cxd4"),
            line("e4", "c5", "c3", "Nf6"),
            line("Nf3", "c5", "e4", "d6", "d4", "cxd4"),
        ),
    ];
    const games = (e4Year: number) =>
        statsOfGames([
            { moves: "e4 c5 Nf3 e6", year: e4Year, count: 5 },
            { moves: "Nf3 c5 e4 e6", year: 2026, count: 5 },
        ]);
    const view = (e4Year = 2026) => computePreparationView(files, "white", games(e4Year), 1);
    const group = (moves: string) => {
        const sans = moves.split(" ");
        return moveKey(at(sans.slice(0, -1).join(" ")), sans.at(-1)!);
    };
    const sorted = (positions: Iterable<string>) => [...positions].sort();

    test("trains his positions with the last answer, and the rest as replies", () => {
        const selection = preparationSelection(view(), NO_TICKS);
        expect(sorted(selection.his)).toEqual(sorted([at("e4"), at("Nf3"), at("e4 c5 Nf3")]));
        expect(sorted(selection.replies)).toEqual(sorted([at("e4 c5 c3"), at("e4 c5 Nf3 d6 d4")]));
    });

    test("an unticked first move takes only what no other path reaches", () => {
        const selection = preparationSelection(view(), {
            groups: { [tickKey(group("e4"))]: false },
            lines: {},
        });
        // 1. Nf3 c5 2. e4 still leads to the same position.
        expect(sorted(selection.his)).toEqual(sorted([at("Nf3"), at("e4 c5 Nf3")]));
        expect(sorted(selection.replies)).toEqual([at("e4 c5 Nf3 d6 d4")]);
        expect(selection.isLineTicked(at("e4 c5 Nf3"))).toBe(true);
    });

    test("an old first move starts unticked and can be ticked again", () => {
        const old = view(2006);
        expect(preparationSelection(old, NO_TICKS).isGroupTicked(group("e4"))).toBe(false);
        expect(preparationSelection(old, NO_TICKS).his.has(at("e4"))).toBe(false);
        const ticked = { groups: { [tickKey(group("e4"))]: true }, lines: {} };
        expect(preparationSelection(old, ticked).his.has(at("e4"))).toBe(true);
    });

    test("a first move whose lines are shown under another one stays in the list", () => {
        const { groups, oldGroups } = view(2006);
        expect(
            groups.map(({ key, moves, lines, positions }) => [
                moves.join(" "),
                lines.length,
                positions,
                oldGroups.has(key!),
            ]),
        ).toEqual([
            ["Nf3", 1, 2, false],
            ["e4", 0, 2, true],
        ]);
    });

    test("a line his games reached by an unticked first move is not ticked by a path he never took", () => {
        const only = computePreparationView(
            [
                blackFile(
                    line("e4", "e6", "d4", "d5", "Nc3", "Bb4"),
                    line("d4", "e6", "e4", "d5", "Nc3", "Bb4"),
                ),
            ],
            "white",
            statsOfGames([
                { moves: "e4 e6 d4 d5 Nc3", year: 2006 },
                { moves: "d4 Nf6", year: 2026 },
            ]),
            1,
        );
        const selection = preparationSelection(only, NO_TICKS);
        // 1. d4 e6 2. e4 was never played, but leads to the position his old games reached.
        expect(selection.isLineTicked(at("e4 e6 d4 d5 Nc3"))).toBe(false);
        expect(sorted(selection.his)).toEqual([at("d4")]);
    });

    test("a chapter that starts inside another one's line belongs to that line's first move", () => {
        const { root } = buildChapter({ moves: line("e4", "c5") });
        const fen = root.children[0].children[0].fen;
        const { groups } = computePreparationView(
            [
                makeFile("Black", [
                    black(0, line("Nf3", "d6", "d4", "cxd4"), fen),
                    black(1, line("e4", "c5")),
                ]),
            ],
            "white",
            statsOfGames([{ moves: "e4 c5 Nf3 d6 d4", year: 2026 }]),
            1,
        );
        expect(
            groups.map(({ moves, lines, positions }) => [moves, lines.length, positions]),
        ).toEqual([[["e4"], 1, 3]]);
        // The whole way is shown, although the chapter starts after 1... c5.
        expect(groups[0].lines[0].moves).toEqual(["e4", "c5", "Nf3", "d6", "d4"]);
        expect(groups[0].lines[0].path).toEqual([0, 0, 0]);
    });

    test("a move after a repetition is shown by its own way", () => {
        const { groups } = computePreparationView(
            [blackFile(line("Nf3", "Nf6", "Ng1", "Ng8", "e4", "c5"))],
            "white",
            statsOfGames([{ moves: "e4 c5 d4", year: 2026 }]),
            1,
        );
        expect(groups.map((entry) => [entry.moves, entry.positions])).toEqual([[["e4"], 1]]);
        expect(groups[0].lines[0].moves).toEqual(["e4", "c5"]);
    });

    test("a later start that returns to the starting position goes on from there", () => {
        const { root } = buildChapter({ moves: line("Nf3") });
        const { groups } = computePreparationView(
            [
                makeFile("Black", [
                    black(0, line("Nf6", "Ng1", "Ng8", "e4", "c5"), root.children[0].fen),
                ]),
            ],
            "white",
            statsOfGames([{ moves: "e4 c5 d4", year: 2026 }]),
            1,
        );
        expect(groups.map((entry) => [entry.moves, entry.positions])).toEqual([[["e4"], 1]]);
        expect([groups[0].startHalfMoves, groups[0].lines[0].startHalfMoves]).toEqual([0, 0]);
    });

    test("a line also held by a later start is shown under his move and follows every way's tick", () => {
        const white = (chapter: number, moves: MoveSpec[], fen?: string) =>
            buildChapter({ chapter, fen, headers: { orientation: "white" }, moves }).chapter;
        const { root } = buildChapter({ moves: line("d4", "d5") });
        const files = [
            makeFile("White", [
                white(0, line("Nf3", "d5", "d4")),
                white(1, line("Nf3"), root.children[0].children[0].fen),
            ]),
        ];
        const stats = (laterStart: boolean) =>
            statsOfGames([
                { moves: "Nf3 d5 d4 e6", year: 2026 },
                ...(laterStart ? [{ moves: "d4 d5 Nf3 e6", year: 2026 }] : []),
            ]);
        const d5 = moveKey(at("Nf3"), "d5");
        for (const laterStart of [false, true]) {
            const view = computePreparationView(files, "black", stats(laterStart), 1);
            expect(view.lines.map((entry) => [entry.group, entry.moves])).toEqual([
                [d5, ["Nf3", "d5", "d4"]],
            ]);
            const isTicked = (groups: Record<string, boolean>) =>
                preparationSelection(view, { groups, lines: {} }).isLineTicked(at("Nf3 d5 d4"));
            expect(isTicked({ [tickKey(d5)]: false })).toBe(laterStart);
            expect(isTicked({ [tickKey(d5)]: false, [tickKey(null)]: false })).toBe(false);
            expect(isTicked({ [tickKey(null)]: false })).toBe(true);
        }
    });

    test("a line only another chapter's move order goes on to is shown by the order he played", () => {
        const { groups } = computePreparationView(
            [blackFile(line("Nf3", "d5", "e4", "dxe4"), line("e4", "d5", "Nf3"))],
            "white",
            statsOfGames([{ moves: "e4 d5 Nf3 dxe4", year: 2026 }]),
            1,
        );
        expect(groups.map((entry) => entry.moves)).toEqual([["e4"]]);
        expect(groups[0].lines[0].moves).toEqual(["e4", "d5", "Nf3", "dxe4"]);
    });

    test("without games from the starting position every way ticks a line", () => {
        const { root } = buildChapter({ moves: line("Nf3", "c5") });
        const view = computePreparationView(
            [
                makeFile("Black", [
                    black(0, line("e4", "d6", "d4"), root.children[0].children[0].fen),
                ]),
            ],
            "white",
            new Map([[at("Nf3 c5 e4"), [{ ...statRow("d6", { white: 3 }, "2026.01.01") }]]]),
            1,
        );
        expect(preparationSelection(view, NO_TICKS).isLineTicked(at("Nf3 c5 e4"))).toBe(true);
    });

    test("a chapter from a position he never reached ticks no line of an old first move", () => {
        const { root } = buildChapter({ moves: line("Nf3", "c5") });
        const fen = root.children[0].children[0].fen;
        const old = computePreparationView(
            [
                makeFile("Black", [
                    black(0, line("e4", "c5", "Nf3", "d6")),
                    black(1, line("e4", "d6"), fen),
                ]),
            ],
            "white",
            statsOfGames([
                { moves: "e4 c5 Nf3 d6", year: 2006 },
                { moves: "d4 d5", year: 2026 },
            ]),
            1,
        );
        const selection = preparationSelection(old, NO_TICKS);
        expect(selection.isLineTicked(at("e4 c5 Nf3 d6"))).toBe(false);
        expect(selection.his.size).toBe(0);
    });

    test("lines without a move of the opponent have a group of their own", () => {
        const { chapter } = buildChapter({
            headers: { orientation: "white" },
            moves: line("e4", "e5", "Nf3"),
        });
        const start = computePreparationView(
            [makeFile("White", [chapter])],
            "black",
            statsOfGames([{ moves: "e4 c5", year: 2026 }]),
            1,
        );
        expect(start.groups.map((entry) => entry.key)).toEqual([null]);

        const two = computePreparationView(
            [
                makeFile("White", [
                    chapter,
                    buildChapter({
                        chapter: 1,
                        headers: { orientation: "white" },
                        moves: line("d4", "d5", "c4"),
                    }).chapter,
                ]),
            ],
            "black",
            statsOfGames([
                { moves: "e4 c5", year: 2024, count: 2 },
                { moves: "d4 Nf6", year: 2026, count: 3 },
            ]),
            1,
        ).groups[0];
        expect([two.boardState, two.games, two.lastPlayed]).toEqual([null, 5, "2026.01.01"]);
        expect(preparationSelection(start, NO_TICKS).isLineTicked(at("e4"))).toBe(true);
        const unticked = { groups: { [tickKey(null)]: false }, lines: {} };
        expect(preparationSelection(start, unticked).isLineTicked(at("e4"))).toBe(false);
        expect(start.gaps[0].chance).toBeGreaterThan(0.5);
        expect(start.gaps[0].chance).toBeLessThanOrEqual(1);
    });

    test("an unticked line leaves its position and what follows it out", () => {
        const selection = preparationSelection(view(), {
            groups: {},
            lines: { [tickKey(at("e4 c5 Nf3"))]: false },
        });
        expect(selection.his.size).toBe(0);
        expect(selection.replies.size).toBe(0);
    });

    test("a line ticked under an unticked first move brings its own path back", () => {
        const only = computePreparationView(
            [blackFile(line("e4", "c5", "Nf3", "d6"), line("d4", "d5"))],
            "white",
            statsOfGames([
                { moves: "e4 c5 Nf3", year: 2006 },
                { moves: "d4 d5", year: 2026 },
            ]),
            1,
        );
        const his = (lines: Record<string, boolean>) =>
            sorted(preparationSelection(only, { groups: {}, lines }).his);
        expect(his({})).toEqual([at("d4")]);
        expect(his({ [tickKey(at("e4 c5 Nf3"))]: true })).toEqual(
            sorted([at("d4"), at("e4"), at("e4 c5 Nf3")]),
        );
    });
});

test("the opponent's positions of all chapters are asked for, whatever is chosen", () => {
    expect(
        opponentToMovePositions([blackFile(line("e4", "c6", "d4"), line("e4", "c5"))], "white"),
    ).toEqual([at(""), at("e4 c6")]);
});
