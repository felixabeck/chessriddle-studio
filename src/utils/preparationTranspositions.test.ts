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
import {
    computePreparationView,
    computePreparationViews,
    preparationSelection,
} from "@/utils/opponentPreparation";
import type { OpponentGame } from "@/utils/preparationGames";
import { preparationTargets } from "@/utils/preparationRun";
import {
    BRIDGE_MAX_PLIES,
    INITIAL_BOARD_STATE,
    NO_TICKS,
    preparationLikelihood,
    buildPreparationGraph,
    tickKey,
} from "@/utils/preparationGraph";
import { moveKey } from "@/utils/preparationNotation";

const at = (moves: string) => boardAfter(moves === "" ? [] : moves.split(" "));

function black(chapter: number, moves: MoveSpec[]): IndexedRepertoireChapter {
    return buildChapter({ chapter, headers: { orientation: "black" }, moves }).chapter;
}
function white(chapter: number, moves: MoveSpec[]): IndexedRepertoireChapter {
    return buildChapter({ chapter, headers: { orientation: "white" }, moves }).chapter;
}
const blackFile = (...chapters: MoveSpec[][]) =>
    makeFile(
        "Schw_Hollaendisch",
        chapters.map((moves, index) => black(index, moves)),
    );

/** One of his games as the search returns it, reduced to its main line. */
function game(moves: string): OpponentGame {
    const sans = moves.split(" ");
    return sans.map((san, index) => ({ san, boardState: at(sans.slice(0, index + 1).join(" ")) }));
}

// Felix's file: 1. c4 f5 2. Nc3 Nf6 3. d3 g6 4. g3 Bg7 5. Bg2 O-O.
const dutch = line("c4", "f5", "Nc3", "Nf6", "d3", "g6", "g3", "Bg7", "Bg2", "O-O");
// Poysti–Jakel 2022 reaches it after 5. d3; the 2024 game leaves the files for good.
const JAKEL = "c4 f5 g3 Nf6 Bg2 g6 Nc3 Bg7 d3 O-O";
const LATER = "c4 f5 g3 e6 Bg2 Nf6";
const P = at("c4 f5");
const T = at("c4 f5 Nc3 Nf6 d3 g6 g3 Bg7 Bg2");

const poysti = (minGames: 1 | 2 = 1, games = [game(JAKEL), game(LATER)]) =>
    computePreparationView(
        [blackFile(dutch)],
        "white",
        statsOfGames([
            { moves: JAKEL, year: 2022 },
            { moves: LATER, year: 2024 },
        ]),
        minGames,
        { games },
    );

describe("transpositions in his games", () => {
    test("his 2. g3 leads into the file: no longer a whole gap, the line shows his order", () => {
        const view = poysti();
        const bridges = view.graph.positions.get(P)!.bridges;
        expect(bridges).toEqual([
            {
                sans: ["g3", "Nf6", "Bg2", "g6", "Nc3", "Bg7", "d3"],
                to: T,
                fraction: 0.5,
            },
        ]);
        // Half of his 2. g3 games stays a gap: the one that never came back.
        expect(view.gaps.map(({ move, games }) => [move, games])).toEqual([["g3", 1]]);
        // 1. c4 f5 is no line end any more; the line follows his game to its end in the file.
        expect(view.lines.map((line) => line.boardState)).toEqual([at(`${JAKEL}`)]);
        const [shown] = view.lines;
        expect(shown.transposes).toBe(true);
        expect(shown.moves.join(" ")).toBe(JAKEL);
        expect(shown.startHalfMoves).toBe(0);
    });

    test("the chance flows through the transposition at the share of games that took it", () => {
        const view = poysti();
        const stats = statsOfGames([
            { moves: JAKEL, year: 2022 },
            { moves: LATER, year: 2024 },
        ]);
        const { moveShare } = preparationLikelihood(view.graph, stats, null);
        const bridged = view.reach.get(P)! * moveShare(P, "g3") * 0.5;
        // The file's own way there, 5. Bg2, adds what it adds without his games.
        const beforeBg2 = at("c4 f5 Nc3 Nf6 d3 g6 g3 Bg7");
        const own = view.reach.get(beforeBg2)! * moveShare(beforeBg2, "Bg2");
        expect(view.reach.get(T)).toBeCloseTo(bridged + own, 10);
        expect(bridged).toBeGreaterThan(own);
        const gap = view.gaps.find((row) => row.move === "g3")!;
        expect(gap.chance).toBeCloseTo(view.reach.get(P)! * moveShare(P, "g3") * 0.5, 10);
    });

    test("the training takes the positions his game reached after the transposition", () => {
        const selection = preparationSelection(poysti(), NO_TICKS);
        expect(selection.his.has(T)).toBe(true);
        expect(selection.his.has(INITIAL_BOARD_STATE)).toBe(false);
        expect(selection.his.has(at("c4"))).toBe(true);
        // What only the file's own order passes is no position of his.
        expect(selection.his.has(at("c4 f5 Nc3 Nf6"))).toBe(false);
    });

    test("the training card gets his order where his games reach a position only by transposing", () => {
        const view = poysti();
        const hisOrder = "c4 f5 g3 Nf6 Bg2 g6 Nc3 Bg7 d3".split(" ");
        expect(view.transposed.get(T)).toEqual({ moves: hisOrder, startHalfMoves: 0 });
        expect(view.transposed.get(at(JAKEL))?.moves).toEqual(JAKEL.split(" "));
        // Before his 2. g3 his games are still in the file's order.
        expect(view.transposed.has(P)).toBe(false);
        expect(view.transposed.has(at("c4"))).toBe(false);

        const targets = preparationTargets(view, preparationSelection(view, NO_TICKS), "fill");
        const of = (boardState: string) =>
            targets.find((target) => target.boardState === boardState)!;
        expect(of(T).transposed).toEqual({ moves: hisOrder, startHalfMoves: 0 });
        expect(of(at("c4"))).not.toHaveProperty("transposed");
    });

    test("a transposition into a position below the minimum games does not count", () => {
        const view = poysti(2, [game(JAKEL), game(JAKEL)]);
        expect(view.graph.positions.get(P)!.bridges).toEqual([]);
        expect(view.gaps.map(({ move, games }) => [move, games])).toEqual([["g3", 2]]);
        expect(view.lines.some((shown) => shown.transposes)).toBe(false);
    });

    test("two transpositions with the same first move into two lines leave no gap", () => {
        const second = line("c4", "f5", "Nc3", "e6", "g3", "Nf6", "Bg2", "Be7");
        const other = "c4 f5 g3 e6 Bg2 Nf6 Nc3 Be7";
        const view = computePreparationView(
            [blackFile(dutch, second)],
            "white",
            statsOfGames([{ moves: JAKEL }, { moves: other }]),
            1,
            { games: [game(JAKEL), game(other)] },
        );
        const bridges = view.graph.positions.get(P)!.bridges;
        expect(bridges.map(({ to, fraction }) => [to, fraction])).toEqual([
            [T, 0.5],
            [at("c4 f5 Nc3 e6 g3 Nf6 Bg2"), 0.5],
        ]);
        expect(view.gaps).toEqual([]);
        expect(view.lines.filter((shown) => shown.transposes)).toHaveLength(2);
    });

    test("a transposition one move long", () => {
        // 1. c4 Nf6 2. Nf3 is the file's 1. Nf3 Nf6 2. c4.
        const view = computePreparationView(
            [blackFile(line("c4", "Nf6", "g3", "g6"), line("Nf3", "Nf6", "c4", "e6"))],
            "white",
            statsOfGames([{ moves: "c4 Nf6 Nf3 e6" }]),
            1,
            { games: [game("c4 Nf6 Nf3 e6")] },
        );
        expect(view.graph.positions.get(at("c4 Nf6"))!.bridges).toEqual([
            { sans: ["Nf3"], to: at("Nf3 Nf6 c4"), fraction: 1 },
        ]);
        expect(view.gaps).toEqual([]);
    });

    test("a first move outside the files that transposes is a group of its own", () => {
        // 1. g3 f5 2. c4 is the file's 1. c4 f5 2. g3.
        const view = computePreparationView(
            [blackFile(line("c4", "f5", "g3", "Nf6", "Bg2", "g6"))],
            "white",
            statsOfGames([{ moves: "g3 f5 c4 Nf6 Bg2 g6", year: 2025 }]),
            1,
            { games: [game("g3 f5 c4 Nf6 Bg2 g6")] },
        );
        const key = moveKey(INITIAL_BOARD_STATE, "g3");
        expect(view.graph.groupMoves.get(key)).toEqual({
            parent: INITIAL_BOARD_STATE,
            san: "g3",
            child: null,
        });
        const group = view.groups.find((shown) => shown.key === key)!;
        expect(group).toMatchObject({ boardState: null, moves: ["g3"], startHalfMoves: 0 });
        expect(group.games).toBe(1);
        expect(group.lastPlayed).toBe("2025.01.01");
        expect(view.gaps).toEqual([]);
    });

    test("the gap keeps the database's games, scaled by the share of his games that came back", () => {
        // The search's newest games are a sample: 3 of the 10 games with 2. g3, 2 of which
        // come back into the file.
        const view = computePreparationView(
            [blackFile(dutch)],
            "white",
            statsOfGames([
                { moves: JAKEL, year: 2022, count: 4 },
                { moves: LATER, year: 2024, count: 6 },
            ]),
            1,
            { games: [game(JAKEL), game(JAKEL), game(LATER)] },
        );
        expect(view.graph.positions.get(P)!.bridges.map(({ fraction }) => fraction)).toEqual([
            2 / 3,
        ]);
        expect(view.gaps.map(({ move, games }) => [move, games])).toEqual([["g3", 3]]);
    });

    test("where his games also reach the line by the file's own moves, the line keeps them", () => {
        const own = "c4 f5 Nc3 Nf6 d3 g6 g3 Bg7 Bg2 O-O";
        const view = computePreparationView(
            [blackFile(dutch)],
            "white",
            statsOfGames([{ moves: JAKEL }, { moves: own }]),
            1,
            { games: [game(JAKEL), game(own)] },
        );
        expect(view.graph.positions.get(P)!.bridges).toHaveLength(1);
        const [shown] = view.lines;
        expect(shown.transposes).toBe(false);
        expect(shown.moves.join(" ")).toBe(own);
        // The training card names no other order either.
        expect(view.transposed.size).toBe(0);
    });

    test("a line shows the move order of the first move it is listed under", () => {
        // Ten games 1. c4 f5 2. g3 …, one game 1. g3 f5 2. c4 …: both transpose into the file.
        const viaG3 = "g3 f5 Bg2 Nf6 c4 g6 Nc3 Bg7 d3 O-O";
        const view = computePreparationView(
            [blackFile(dutch)],
            "white",
            statsOfGames([
                { moves: JAKEL, year: 2025, count: 10 },
                { moves: viaG3, year: 2015 },
            ]),
            1,
            { games: [game(JAKEL), game(viaG3)] },
        );
        const line = view.lines.find((shown) => shown.boardState === at(JAKEL))!;
        expect(line.group).toBe(moveKey(INITIAL_BOARD_STATE, "c4"));
        expect(line.transposes).toBe(true);
        expect(line.moves.join(" ")).toBe(JAKEL);
    });

    test("a first move outside the files stays listed when its lines show under another one", () => {
        const view = computePreparationView(
            [blackFile(line("c4", "f5", "g3", "Nf6", "Bg2", "g6"))],
            "white",
            statsOfGames([
                { moves: "c4 f5 g3 Nf6 Bg2 g6", year: 2025, count: 10 },
                { moves: "g3 f5 c4 Nf6 Bg2 g6", year: 2025, count: 2 },
            ]),
            1,
            { games: [game("c4 f5 g3 Nf6 Bg2 g6"), game("g3 f5 c4 Nf6 Bg2 g6")] },
        );
        const key = moveKey(INITIAL_BOARD_STATE, "g3");
        const group = view.groups.find((shown) => shown.key === key)!;
        expect(group.lines).toEqual([]);
        expect(group).toMatchObject({ moves: ["g3"], games: 2 });
    });

    test("his first move outside the files after the user's first move is numbered from there", () => {
        // The user has White: 1. d4 Nf6 2. c4 e6; he answers 1... e6 and transposes with 2... Nf6.
        const view = computePreparationView(
            [makeFile("White", [white(0, line("d4", "Nf6", "c4", "e6", "Nc3"))])],
            "black",
            statsOfGames([{ moves: "d4 e6 c4 Nf6 Nc3", year: 2025 }]),
            1,
            { games: [game("d4 e6 c4 Nf6 Nc3")] },
        );
        const group = view.groups.find((shown) => shown.key === moveKey(at("d4"), "e6"))!;
        expect(group).toMatchObject({ boardState: null, moves: ["d4", "e6"], startHalfMoves: 0 });
    });

    test("a transposition that would lead back into its own line is left out, never a file move", () => {
        // 1. Nf3 Nf6 2. Nc3 Nc6 is the file. His game reaches it as 1. Nc3 Nc6 2. Nf3 Nf6 and then
        // goes back with 3. Nb1 Nb8 to the file's 1. Nf3 Nf6, which leads to it again.
        const moves = "Nc3 Nc6 Nf3 Nf6 Nb1 Nb8";
        const graph = buildPreparationGraph(
            [blackFile(line("Nf3", "Nf6", "Nc3", "Nc6"))],
            "white",
            {},
            { games: [game(moves)], played: new Set(game(moves).map((step) => step.boardState)) },
        );
        const C = at("Nf3 Nf6 Nc3 Nc6");
        expect(graph.positions.get(INITIAL_BOARD_STATE)!.bridges.map(({ to }) => to)).toEqual([C]);
        expect(graph.positions.get(C)!.bridges).toEqual([]);
        expect(graph.positions.get(at("Nf3 Nf6"))!.moves.get("Nc3")).toBe(at("Nf3 Nf6 Nc3"));
        expect(graph.order.indexOf(at("Nf3 Nf6"))).toBeLessThan(graph.order.indexOf(C));
    });

    test("a position his games reach only from the middle of the file is no start of a way", () => {
        // A game outside the searched sample reached the file's 4... Bg7 by another way: its
        // file move 5. Bg2 must not hide that his own way to the line is the transposition.
        const beforeBg2 = at("c4 f5 Nc3 Nf6 d3 g6 g3 Bg7");
        const stats = statsOfGames([{ moves: JAKEL, year: 2022 }]);
        stats.set(beforeBg2, [statRow("Bg2", { white: 1 }, "2020.01.01")]);
        const view = computePreparationView([blackFile(dutch)], "white", stats, 1, {
            games: [game(JAKEL)],
        });
        const [shown] = view.lines;
        expect(shown.transposes).toBe(true);
        expect(shown.moves.join(" ")).toBe(JAKEL);
        // Unticking 1. c4 takes the line out: 4... Bg7 starts no way of a first move of its own.
        const unticked = preparationSelection(view, {
            groups: { [tickKey(moveKey(INITIAL_BOARD_STATE, "c4"))]: false },
            lines: {},
        });
        expect(unticked.his.has(T)).toBe(false);
    });

    test("an unchecked transposition never decides about another one", () => {
        // The file: 1. Nf3 Nf6 2. Nc3 Nc6 and 1. Nf3 Nf6 2. Na3 Na6. One game goes from the end of
        // the first line with 3. Nb1 Nb8 4. Na3 into the second; another reaches the second line's
        // end by 1. Na3 Na6 2. Nf3 Nf6 and goes back with 3. Nb1 Nb8 to 1. Nf3 Nf6, which leads to
        // it again. Only that one is left out.
        const first = "Nf3 Nf6 Nc3 Nc6 Nb1 Nb8 Na3";
        const second = "Na3 Na6 Nf3 Nf6 Nb1 Nb8";
        const graph = buildPreparationGraph(
            [blackFile(line("Nf3", "Nf6", "Nc3", "Nc6"), line("Nf3", "Nf6", "Na3", "Na6"))],
            "white",
            {},
            {
                games: [game(first), game(second)],
                played: new Set([...game(first), ...game(second)].map((step) => step.boardState)),
            },
        );
        const A = at("Nf3 Nf6 Nc3 Nc6");
        const B = at("Nf3 Nf6 Na3 Na6");
        expect(graph.positions.get(A)!.bridges.map(({ to }) => to)).toEqual([at("Nf3 Nf6 Na3")]);
        expect(graph.positions.get(B)!.bridges).toEqual([]);
        expect(graph.positions.get(INITIAL_BOARD_STATE)!.bridges.map(({ to }) => to)).toEqual([B]);
    });

    test("a game back at a position it had before is no transposition", () => {
        const back = "c4 f5 Nf3 Nf6 Ng1 Ng8";
        const view = computePreparationView(
            [blackFile(dutch)],
            "white",
            statsOfGames([{ moves: back }]),
            1,
            { games: [game(back)] },
        );
        expect(view.graph.positions.get(P)!.bridges).toEqual([]);
        expect(view.gaps.map(({ move }) => move)).toEqual(["Nf3"]);
    });

    test("only within a few moves after his move", () => {
        const file = [blackFile(dutch)];
        const bridges = (moves: string) =>
            buildPreparationGraph(
                file,
                "white",
                {},
                {
                    games: [game(moves)],
                    played: new Set(game(moves).map((step) => step.boardState)),
                },
            ).positions.get(P)!.bridges;
        // Twelve half-moves after 2. g3 the game is back in the file.
        const detour = "c4 f5 g3 g6 Bh3 Bh6 Bg2 Bg7 Na3 Na6 Nb1 Nb8 Nc3 Nf6 d3";
        expect(BRIDGE_MAX_PLIES).toBe(12);
        expect(bridges(detour).map((bridge) => bridge.sans.length)).toEqual([13]);
        // Four more and it is another game.
        const longer = detour.replace("Bg7 Na3", "Bg7 Nf3 Nh6 Ng1 Ng8 Na3");
        expect(bridges(longer)).toEqual([]);
    });

    test("each source finds its own transpositions", () => {
        const otbStats = statsOfGames([{ moves: LATER, year: 2024 }]);
        const onlineStats = statsOfGames([{ moves: JAKEL, year: 2022 }]);
        const views = computePreparationViews(
            [blackFile(dutch)],
            "white",
            otbStats,
            onlineStats,
            1,
            {},
            { otb: [game(LATER)], online: [game(JAKEL)] },
        );
        expect(views.otb.graph.positions.get(P)!.bridges).toEqual([]);
        expect(views.online!.graph.positions.get(P)!.bridges).toHaveLength(1);
        expect(views.both!.graph.positions.get(P)!.bridges[0].fraction).toBe(0.5);
    });
});

describe("a first move he gave up", () => {
    test("fades with a half-life of 1.5 years at his first move, 3 years deeper", () => {
        // agy's case A: about 40 × 1. e4 from 2012 to 2018, 87 × 1. c4 from 2019 to 2025.
        const files = [
            blackFile(line("e4", "c5", "Nf3", "d6"), line("e4", "c5", "c3", "Nf6")),
            blackFile(line("c4", "f5", "Nc3", "Nf6")),
        ];
        const yearly = (moves: string, from: number, to: number, perYear: number) =>
            Array.from({ length: to - from + 1 }, (_, index) => ({
                moves,
                year: from + index,
                count: perYear,
            }));
        const games = [
            ...yearly("e4 c5 Nf3 d6", 2012, 2015, 6),
            ...yearly("e4 c5 c3 Nf6", 2016, 2018, 6),
            ...yearly("c4 f5 Nc3 Nf6", 2019, 2025, 12),
        ];
        const stats = statsOfGames(games);
        const graph = buildPreparationGraph(files, "white");
        const { moveShare } = preparationLikelihood(graph, stats, null);
        const weight = (halfLife: number, moves: string) =>
            games
                .filter((entry) => entry.moves.startsWith(moves))
                .reduce(
                    (sum, entry) => sum + entry.count * 0.5 ** ((2025 - entry.year) / halfLife),
                    0,
                );
        // Without a reference database each of two moves has a prior of one half.
        const e4 = weight(1.5, "e4");
        const c4 = weight(1.5, "c4");
        expect(moveShare(INITIAL_BOARD_STATE, "e4")).toBeCloseTo((e4 + 0.25) / (e4 + c4 + 0.5), 10);
        expect(moveShare(INITIAL_BOARD_STATE, "e4")).toBeLessThan(0.05);
        // Deeper, old games keep the half-life of 3 years.
        const nf3 = weight(3, "e4 c5 Nf3");
        const c3 = weight(3, "e4 c5 c3");
        expect(moveShare(at("e4 c5"), "Nf3")).toBeCloseTo((nf3 + 0.25) / (nf3 + c3 + 0.5), 10);
    });
});

test("a line without a reply names the last move of his own order (f-20261225-13)", () => {
    // The file reaches the position by 1. d4 and 2. c4, his games by 1. c4 and 2. d4.
    const his = "c4 Nf6 d4";
    const view = computePreparationView(
        [blackFile(line("d4", "Nf6", "c4"))],
        "white",
        statsOfGames([{ moves: his, year: 2026, count: 3 }]),
        1,
        { games: [game(his)] },
    );
    expect(view.gaps.map(({ kind, moves, move }) => [kind, ...moves, move].join(" "))).toEqual([
        `noReply ${his}`,
    ]);
});
