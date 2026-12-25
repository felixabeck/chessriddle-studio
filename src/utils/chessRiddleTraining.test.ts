import { makeUci, parseUci } from "chessops";
import { INITIAL_FEN } from "chessops/fen";
import {
    conversionExplanation,
    conversionPuzzle,
    openingBlunderPuzzle,
} from "@/tests/trainingFixtures";
import { expect, test, vi } from "vitest";
import type {
    PracticePuzzleRecord,
    TrainingPuzzle,
    TrainingTreeNode,
    TrainingVerdict,
} from "@/bindings";
import {
    canSubmitTraining,
    explainedAnswer,
    openingVerdictTree,
    recordedPuzzleTree,
    trainingDecision,
    trainingEntranceSquares,
    trainingSubmissionTree,
    trainingLine,
    trainingMoveNotice,
    trainingNeedsConfirmation,
    trainingDepth,
    trainingVerdictTree,
} from "./chessRiddleTraining";
import { createTab } from "./tabs";
import { trainingGameSteps } from "./trainingVisualization";
import { uciLineTree, walkUciLine } from "./uciLine";
import { deserializeStorageValue } from "@/state/store/debouncedStorage";
import { treeIteratorMainLine, type TreeNode, type TreeState } from "./treeReducer";
import { createStore } from "jotai";
import { tabsAtom } from "@/state/atoms";

const trainingTree = (
    puzzle: Pick<TrainingPuzzle, "decisionFen" | "sideToMove">,
    line: readonly string[],
) => uciLineTree(puzzle.decisionFen, line, puzzle.sideToMove);

vi.mock("@/platform/tauri", () => ({
    tauri: {
        lexPgn: () => {
            throw new Error("The lexer must not be called");
        },
    },
}));

const puzzle: TrainingPuzzle = {
    id: 1,
    source: "tactics",
    preEntranceFen: INITIAL_FEN,
    entranceMove: "e2e4",
    decisionFen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    sideToMove: "black",
    puzzleRating: 1500,
    solutionPlyCount: 3,
    kind: "tactic",
    game: null,
    ratedPin: null,
};

test("entrance replay and SAN are anchored to Black and the FEN move number", () => {
    const custom = {
        ...puzzle,
        preEntranceFen: INITIAL_FEN.replace("0 1", "0 19"),
        decisionFen: puzzle.decisionFen.replace("0 1", "0 19"),
    };
    expect(trainingDecision(custom).turn).toBe("black");
    const steps = walkUciLine(custom.decisionFen, ["e7e5", "g1f3", "b8c6"]);
    expect(steps.map(({ turn, fullmoves }) => [turn, fullmoves])).toEqual([
        ["black", 19],
        ["white", 20],
        ["black", 20],
        ["white", 21],
    ]);
    const tree = trainingTree(custom, ["e7e5", "g1f3", "b8c6"]);
    expect([...treeIteratorMainLine(tree.root)].slice(1).map(({ node }) => node.san)).toEqual([
        "e5",
        "Nf3",
        "Nc6",
    ]);
    expect(tree.root.fen).toBe(custom.decisionFen);
});

test("tree input gate navigates existing moves and enforces solver, depth and child limits", () => {
    const tree = trainingTree(puzzle, ["e7e5", "g1f3", "b8c6"]);
    expect(trainingMoveNotice(tree, "e7e5", 3)).toEqual({ existing: 0 });
    expect(trainingMoveNotice(tree, "c7c5", 3)).toEqual({ notice: "oneSolverMove" });
    tree.position = [0];
    expect(trainingMoveNotice(tree, "f1c4", 3)).toEqual({ move: parseUci("f1c4") });
    tree.position = [0, 0];
    expect(trainingMoveNotice(tree, "g8f6", 3)).toEqual({ notice: "oneSolverMove" });
    tree.position = [0, 0, 0];
    expect(trainingMoveNotice(tree, "f1c4", 3)).toEqual({ notice: "inputLimit" });
    expect(trainingMoveNotice(tree, "f1c4", 7)).toEqual({ move: parseUci("f1c4") });
    expect(canSubmitTraining(tree, 3)).toBe(true);
    expect(canSubmitTraining(tree, 4)).toBe(false);
    expect(trainingDepth(tree.root)).toBe(3);
    expect(trainingNeedsConfirmation(tree.root)).toBe(false);
    tree.root.children[0].children.push(
        trainingTree({ ...puzzle, decisionFen: tree.root.children[0].fen }, ["f1c4"]).root
            .children[0],
    );
    expect(trainingNeedsConfirmation(tree.root)).toBe(true);
    tree.root.children[0].children = Array(10).fill(tree.root.children[0].children[0]);
    tree.position = [0];
    expect(trainingMoveNotice(tree, "d2d4", 7)).toEqual({ notice: "inputLimit" });
    expect(() => trainingDecision({ ...puzzle, entranceMove: "e2e5" })).toThrow("Illegal move");
    expect(() => trainingDecision({ ...puzzle, decisionFen: INITIAL_FEN })).toThrow(
        "Inconsistent training position",
    );
    const seven = trainingTree(puzzle, ["e7e5", "g1f3", "b8c6", "f1c4", "g8f6", "d2d3", "f8c5"]);
    seven.position = Array(7).fill(0);
    expect(trainingMoveNotice(seven, "e1g1", 7)).toEqual({ notice: "inputLimit" });
});

test("terminal positions enable submit before the cap and solution walking validates legality", () => {
    const before = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";
    const mating = {
        ...puzzle,
        preEntranceFen: "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
        entranceMove: "d8h4",
        decisionFen: before,
        sideToMove: "white" as const,
    };
    // Checkmate after an entered move, starting one ply earlier than the entrance above.
    const short = {
        ...puzzle,
        preEntranceFen: "rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2",
        entranceMove: "g2g4",
        decisionFen: "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2",
    };
    expect(canSubmitTraining({ ...trainingTree(short, ["d8h4"]), position: [0] }, 7)).toBe(true);
    expect(trainingDecision(mating).isCheckmate()).toBe(true);
    expect(walkUciLine(short.decisionFen, ["d8h4"])[1].san).toBe("Qh4#");
    expect(() => walkUciLine(short.decisionFen, ["d8h4", "a2a3"])).toThrow("Illegal move");
});

test("promotions, en passant and castling use chess legality", () => {
    expect(walkUciLine("4k3/P7/8/8/8/8/8/4K3 w - - 0 1", ["a7a8n"])[1].san).toBe("a8=N");
    expect(walkUciLine("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2", ["e5d6"])[1].san).toBe("exd6");
    expect(walkUciLine("4k3/8/8/8/8/8/8/4K2R w K - 0 1", ["e1g1"])[1].san).toBe("O-O");
});

test.each([
    ["4k3/8/8/8/8/8/8/4K2R w K - 0 1", "e1g1", "e1h1"],
    ["4k3/8/8/8/8/8/8/R3K3 w Q - 0 1", "e1c1", "e1a1"],
    ["4k2r/8/8/8/8/8/8/4K3 b k - 0 1", "e8g8", "e8h8"],
    ["r3k3/8/8/8/8/8/8/4K3 b q - 0 1", "e8c8", "e8a8"],
])("castling gestures share canonical tree identity from %s", (fen, standard, rook) => {
    for (const token of [standard, rook]) {
        const tree = trainingTree({ ...puzzle, decisionFen: fen }, [token]);
        expect(makeUci(tree.root.children[0].move!)).toBe(standard);
        for (const gesture of [standard, rook])
            expect(trainingMoveNotice(tree, gesture, 7)).toEqual({ existing: 0 });
        expect(trainingSubmissionTree(tree.root)).toEqual({ move: standard, children: [] });
        // Submission also canonicalizes a tree built by a generic board consumer.
        tree.root.children[0].move = parseUci(rook)!;
        expect(trainingSubmissionTree(tree.root)).toEqual({ move: standard, children: [] });
    }
});

test("verdict marks a canonical castling move reported with its rook gesture", () => {
    const castlingPuzzle = {
        ...puzzle,
        decisionFen: "4k3/8/8/8/8/8/8/4K2R w K - 0 1",
        sideToMove: "white" as const,
    };
    const submittedRoot = trainingTree(castlingPuzzle, ["e1g1"]).root;
    const { tree, marks } = trainingVerdictTree(
        castlingPuzzle,
        submittedRoot,
        {
            isCorrect: false,
            tooShort: false,
            ratingChange: 0,
            playerRating: 1500,
            puzzleRating: 1500,
            rated: true,
            ratingPending: false,
            feedback: { code: "incorrect" },
            correctVariation: [],
            incorrectMove: "e1h1",
            correctMove: "e1f1",
            incorrectMovePath: [-1],
        },
        false,
    );

    expect(tree.root.children[0].nags).toEqual([]);
    expect(marks.get("0")).toBe("incorrect");
    expect(marks.get("1")).toBe("correction");
});

const verdictBase: TrainingVerdict = {
    isCorrect: true,
    tooShort: false,
    ratingChange: 8,
    playerRating: 1508,
    puzzleRating: 1500,
    rated: true,
    ratingPending: false,
    feedback: { code: "correct" },
    correctVariation: [],
    incorrectMove: null,
    correctMove: null,
    incorrectMovePath: null,
};

const allNags = (node: TreeNode): number[] =>
    node.children.flatMap((child) => [...child.nags, ...allNags(child)]);

test("a correct verdict marks every entered move correct and leaves the stored line out", () => {
    // The solver enters two defences of their own, 2.Bc4 Nf6 and 2.d4 exd4; the server's line
    // runs 2.Nf3 Nc6 3.Bb5 and is one solution among several.
    const submittedRoot = trainingTree(puzzle, ["e7e5", "f1c4", "g8f6"]).root;
    submittedRoot.children[0].children.push(
        trainingTree(puzzle, ["e7e5", "d2d4", "e5d4"]).root.children[0].children[0],
    );
    const { tree, marks } = trainingVerdictTree(
        puzzle,
        submittedRoot,
        { ...verdictBase, correctVariation: ["e7e5", "g1f3", "b8c6", "f1b5"] },
        false,
    );

    expect(tree.root.children[0].children.map((child) => child.san)).toEqual(["Bc4", "d4"]);
    expect(Object.fromEntries(marks)).toEqual({
        "0": "correct",
        "0,0": "correct",
        "0,0,0": "correct",
        "0,1": "correct",
        "0,1,0": "correct",
    });
});

test("after Show solution the unplayed stored line is revealed", () => {
    const submittedRoot = trainingTree(puzzle, ["e7e5", "f1c4", "g8f6"]).root;
    submittedRoot.children[0].children.push(
        trainingTree(puzzle, ["e7e5", "d2d4", "e5d4"]).root.children[0].children[0],
    );
    const { tree, marks } = trainingVerdictTree(
        puzzle,
        submittedRoot,
        { ...verdictBase, correctVariation: ["e7e5", "g1f3", "b8c6", "f1b5"] },
        true,
    );

    expect(allNags(tree.root)).toEqual([]);
    expect(tree.root.children[0].children.map((child) => child.san)).toEqual(["Bc4", "d4", "Nf3"]);
    expect(Object.fromEntries(marks)).toEqual({
        "0": "correct",
        "0,0": "correct",
        "0,0,0": "correct",
        "0,1": "correct",
        "0,1,0": "correct",
        "0,2": "revealed",
        "0,2,0": "revealed",
        "0,2,0,0": "revealed",
    });
});

test("a wrong verdict marks the moves before the mistake correct and adds only the correction", () => {
    // 1...e5 2.Nf3 Nf6? with 2...Nc6 right; 2.Bc4 was entered too but never checked. The stored
    // line 3.Bb5 after the correction stays out: only the move the solver should have entered shows.
    const submitted = trainingTree(puzzle, ["e7e5", "g1f3", "g8f6"]);
    const bishop = trainingTree(puzzle, ["e7e5", "f1c4"]).root.children[0].children[0];
    submitted.root.children[0].children.push(bishop);
    const wrong: TrainingVerdict = {
        ...verdictBase,
        isCorrect: false,
        feedback: { code: "opponentDefenseWeak", sans: ["Nf6"] },
        correctVariation: ["e7e5", "g1f3", "b8c6", "f1b5"],
        incorrectMove: "g8f6",
        correctMove: "b8c6",
        incorrectMovePath: [0, 0],
    };
    const { tree, marks } = trainingVerdictTree(puzzle, submitted.root, wrong, false);

    expect(allNags(tree.root)).toEqual([]);
    expect(tree.root.children[0].children.map((child) => child.san)).toEqual(["Nf3", "Bc4"]);
    expect(tree.root.children[0].children[0].children.map((child) => child.san)).toEqual([
        "Nf6",
        "Nc6",
    ]);
    expect(tree.root.children[0].children[0].children[1].children).toEqual([]);
    expect(Object.fromEntries(marks)).toEqual({
        "0": "correct",
        "0,0": "correct",
        "0,0,0": "incorrect",
        "0,0,1": "correction",
    });

    // A revealed solution continues the line after the correction.
    const revealed = trainingVerdictTree(puzzle, submitted.root, wrong, true);
    expect(revealed.marks.get("0,0,1,0")).toBe("revealed");
});

test.each([
    [puzzle.decisionFen, ["e7e5", "g1f3", "b8c6"], "black"],
    ["4k3/P7/8/8/8/8/8/4K3 w - - 0 19", ["a7a8n", "e8d7"], "white"],
    ["4k3/8/8/8/8/8/8/4K2R w K - 0 19", ["e1g1", "e8d7"], "white"],
] as const)(
    "Analyse creates a real tab with the complete legal mainline from %s",
    async (fen, line, side) => {
        const initialTree = trainingTree({ ...puzzle, decisionFen: fen, sideToMove: side }, line);
        const store = createStore();
        const id = await createTab({
            tab: { name: "Analysis", type: "analysis" },
            setTabs: (value) => store.set(tabsAtom, value),
            initialTree,
        });
        expect(id).not.toBeNull();
        const stored = deserializeStorageValue(sessionStorage.getItem(id!)!) as {
            state: TreeState;
        };
        expect(stored.state.root.fen).toBe(fen);
        expect(stored.state.headers.orientation).toBe(side);
        expect(stored.state.position).toEqual([]);
        const actual = [...treeIteratorMainLine(stored.state.root)];
        const steps = walkUciLine(fen, line);
        expect(actual.map(({ node }) => node.fen)).toEqual(steps.map((step) => step.fen));
        expect(actual.slice(1).map(({ node }) => node.san)).toEqual(
            steps.slice(1).map((step) => step.san),
        );
        expect(actual.map(({ node }) => node.halfMoves)).toEqual(
            steps.map((_step, index) => initialTree.root.halfMoves + index),
        );
    },
);

test("trainingLine is the current branch's moves, castling as the king's destination", () => {
    const castlingPuzzle = {
        ...puzzle,
        decisionFen: "4k3/8/8/8/8/8/8/4K2R w K - 0 1",
        sideToMove: "white" as const,
    };
    const tree = trainingTree(castlingPuzzle, ["e1g1", "e8d7", "f1f7"]);
    // Castling entered with the rook gesture, and a side line 2.Rf8 after 1...Kd7.
    tree.root.children[0].move = parseUci("e1h1")!;
    tree.root.children[0].children[0].children.push(
        trainingTree({ ...castlingPuzzle, decisionFen: tree.root.children[0].children[0].fen }, [
            "f1f8",
        ]).root.children[0],
    );
    expect(trainingLine({ root: tree.root, position: [] })).toEqual([]);
    expect(trainingLine({ root: tree.root, position: [0, 0, 0] })).toEqual([
        "e1g1",
        "e8d7",
        "f1f7",
    ]);
    expect(trainingLine({ root: tree.root, position: [0, 0, 1] })).toEqual([
        "e1g1",
        "e8d7",
        "f1f8",
    ]);
});

const recorded = (verdict: Partial<TrainingVerdict>): PracticePuzzleRecord => ({
    puzzleId: 770261,
    fen: puzzle.decisionFen,
    puzzle: {
        kind: "tactic",
        classifiedAs: null,
        difficulty: 0,
        playerRatingBefore: 1500,
        tree: {
            move: "e7e5",
            children: [
                { move: "g1f3", children: [{ move: "b8c6", children: [] }] },
                { move: "d2d4", children: [{ move: "e5d4", children: [] }] },
            ],
        },
        verdict: {
            isCorrect: false,
            tooShort: false,
            ratingChange: -8,
            playerRating: 1492,
            puzzleRating: 1800,
            rated: true,
            ratingPending: false,
            feedback: { code: "opponentDefenseWeak", sans: ["Nf3"] },
            correctVariation: ["e7e5", "b1c3", "g8f6"],
            incorrectMove: "g1f3",
            correctMove: "f1c4",
            incorrectMovePath: [0],
            ...verdict,
        },
    },
});
const words = { start: "start", correctMove: "correct", solution: "solution" };
/** The tree as nested SAN with comments, to compare whole branches. */
const outline = (node: TreeNode): unknown[] =>
    node.children.map((child) => [
        child.comment ? `${child.san} {${child.comment}}` : child.san,
        ...outline(child),
    ]);

test("a recorded puzzle opens with every branch, the correction and the solution", () => {
    const tree = recordedPuzzleTree(recorded({}), words);
    expect(tree.root.fen).toBe(puzzle.decisionFen);
    expect(tree.root.comment).toBe("start");
    expect(tree.headers.orientation).toBe("black");
    expect(tree.position).toEqual([]);
    expect(outline(tree.root)).toEqual([
        ["e5", ["Nf3", ["Nc6"]], ["d4", ["exd4"]], ["Bc4 {correct}"], ["Nc3 {solution}", ["Nf6"]]],
    ]);
    expect(tree.root.children[0].halfMoves).toBe(2);
});

test("a too short record shows no solution, and a shown solution needs no entered move", () => {
    const short = recordedPuzzleTree(
        recorded({
            tooShort: true,
            incorrectMove: null,
            correctMove: null,
            incorrectMovePath: null,
        }),
        words,
    );
    expect(outline(short.root)).toEqual([["e5", ["Nf3", ["Nc6"]], ["d4", ["exd4"]]]]);
    const shown = recorded({ incorrectMove: null, correctMove: null, incorrectMovePath: null });
    shown.puzzle.tree = { move: "", children: [] };
    expect(outline(recordedPuzzleTree(shown, words).root)).toEqual([
        ["e5 {solution}", ["Nc3", ["Nf6"]]],
    ]);
});

/** An opening blunder's record: the solver named `selectedPly` and entered `line`. */
function recordedOpening(
    selectedPly: number | null,
    line: string[],
    own: Partial<TrainingVerdict>,
) {
    const steps = trainingGameSteps(openingBlunderPuzzle.game!.moves);
    const record = recorded({
        feedback: { code: "incorrect" },
        correctVariation: ["f3e5", "f6e5", "d1h5"],
        incorrectMove: null,
        correctMove: null,
        incorrectMovePath: null,
        ...own,
    });
    record.fen = steps[selectedPly ?? 4].fen;
    record.puzzle.kind = "openingBlunder";
    record.puzzle.opening = { game: openingBlunderPuzzle.game!, selectedPly };
    record.puzzle.tree = line.reduceRight<TrainingTreeNode>(
        (child, move) => ({ move, children: child.move ? [child] : [] }),
        { move: "", children: [] },
    );
    return record;
}

test.each([
    {
        name: "the right half-move",
        record: recordedOpening(4, ["f3e5", "g7g6"], { isCorrect: true }),
        expected: [
            "e4",
            ["e5", ["Nf3", ["f6 {start}", ["Nxe5", ["g6"], ["fxe5 {solution}", ["Qh5+"]]]]]],
        ],
    },
    {
        // 2.Nf3 is the game's own move, so the entered line joins the game there.
        name: "an earlier half-move",
        record: recordedOpening(2, ["g1f3", "b8c6"], { correctMove: "f3e5" }),
        expected: [
            "e4",
            ["e5", ["Nf3", ["f6 {start}", ["Nxe5 {solution}", ["fxe5", ["Qh5+"]]]], ["Nc6"]]],
        ],
    },
    {
        name: "a later half-move",
        record: recordedOpening(6, ["d2d4"], { correctMove: "f3e5" }),
        expected: [
            "e4",
            [
                "e5",
                [
                    "Nf3",
                    [
                        "f6 {start}",
                        ["Bc4", ["Nc6", ["d4"]]],
                        ["Nxe5 {solution}", ["fxe5", ["Qh5+"]]],
                    ],
                ],
            ],
        ],
    },
    {
        name: "no half-move",
        record: recordedOpening(null, [], {}),
        expected: ["e4", ["e5", ["Nf3", ["f6 {start}", ["Nxe5 {solution}", ["fxe5", ["Qh5+"]]]]]]],
    },
])("a recorded opening blunder opens at the blunder after $name", ({ record, expected }) => {
    const tree = recordedPuzzleTree(record, words);
    expect(outline(tree.root)).toEqual([expected]);
    expect(tree.position).toEqual([0, 0, 0, 0]);
    expect(tree.headers.orientation).toBe("white");
    expect(tree.root.comment).toBe("");
});

test("an opening blunder's marks name the moves of the rebuilt tree", () => {
    const { game } = openingBlunderPuzzle;
    const entered = uciLineTree(openingBlunderPuzzle.decisionFen, ["d2d4", "e5d4"], "white").root;
    const wrong: TrainingVerdict = {
        ...recorded({}).puzzle.verdict,
        incorrectMove: "d2d4",
        correctMove: "f3e5",
        incorrectMovePath: [-1],
    };
    const { marks } = openingVerdictTree({ game: game!, selectedPly: 4 }, entered, wrong, false);
    expect(marks).toEqual(
        new Map([
            ["0,0,0,0,0", "incorrect"],
            ["0,0,0,0,1", "correction"],
        ]),
    );
    // A line from another half-move was not judged; only the missed refutation is marked.
    const elsewhere = uciLineTree(
        trainingGameSteps(game!.moves)[6].fen,
        ["d2d4", "e5d4"],
        "white",
    ).root;
    const later = openingVerdictTree(
        { game: game!, selectedPly: 6 },
        elsewhere,
        { ...wrong, incorrectMove: null, incorrectMovePath: null },
        false,
    );
    expect(later.marks).toEqual(new Map([["0,0,0,0,1", "correction"]]));
    expect(later.tree.position).toEqual([0, 0, 0, 0]);
});

test("the explained move is the solver's own, another solution, or one solution", () => {
    const answer = (token: string, patch: Partial<TrainingVerdict>) =>
        explainedAnswer(
            { ...verdictBase, explanation: conversionExplanation, ...patch },
            uciLineTree(conversionPuzzle.decisionFen, [token], "white").root,
        );
    expect(answer("f3e5", {})).toBe("own");
    expect(answer("d2d4", {})).toBe("alternative");
    expect(answer("d2d4", { isCorrect: false, feedback: { code: "incorrect" } })).toBe("solution");
    expect(answer("f3e5", { isCorrect: false, feedback: { code: "misclassified" } })).toBe("own");
});

test.each(["e1g1", "e1h1"])(
    "the entrance move %s is marked on the king's squares",
    (entranceMove) => {
        const preEntranceFen = "4k3/8/8/8/8/8/8/4K2R w K - 0 1";
        expect(trainingEntranceSquares({ preEntranceFen, entranceMove })).toEqual(["e1", "g1"]);
        expect(trainingEntranceSquares({ preEntranceFen, entranceMove: null })).toBeUndefined();
    },
);
