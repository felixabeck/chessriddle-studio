import { makeFen } from "chessops/fen";
import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle, PersonalToolOutcome, TrainOneMoveRequest } from "@/bindings";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import { treeFromLines } from "@/tests/treeFixtures";
import { parseSanOrUci, positionFromFen } from "@/utils/chessops";
import { defaultTree, getNodeAtPath, type TreeNode } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({ document: vi.fn(), repertoire: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("@/state/repertoireDocument", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    currentRepertoireDocument: mocks.document,
}));
vi.mock("@/state/settledRepertoire", () => ({ settledRepertoire: mocks.repertoire }));

const { buildDocument } = await import("@/state/repertoireDocument");
const { confirmedRepliesAtom, fileWorkspaceAtom } = await import("@/state/atoms");
const { fileWorkspaceKey } = await import("@/utils/pathCapabilities");
const { getBoardState } = await import("@/utils/treeReducer");
const { severalReplies } = await import("@/utils/repertoireLines");
const { lineText, repertoirePlaceOf } = await import("./repertoireLinks");
const { answerPersonalTool } = await import("./personalToolHandlers");
const { MAX_TOOL_ANSWER_BYTES } = await import("./personalToolAnswer");
const { LISTED_POSITIONS, MAX_WRITTEN_CHAPTERS } = await import("./trainOneMoveTool");

const file = { id: { id: "rep" }, kind: "fileWorkspace" } as unknown as FileWorkspaceHandle;
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const OPEN_GAME = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

type Chapter = { lines: string[][]; paused?: boolean; marks?: number[][] };
function documentOf(chapters: Chapter[], color: "white" | "black" = "white") {
    return buildDocument(
        "r",
        chapters.map(({ lines, paused, marks }, index) => {
            const tree = defaultTree();
            tree.root = treeFromLines(lines);
            tree.headers.orientation = color;
            if (paused) tree.headers.other = { Training: "paused" };
            for (const path of marks ?? []) getNodeAtPath(tree.root, path).trainingPaused = true;
            return { index, stamp: `s${index}`, parsed: { tree, losses: [] } };
        }),
        null,
    );
}

let store: ReturnType<typeof createStore>;
beforeEach(() => {
    localStorage.clear();
    mocks.repertoire.mockResolvedValue(null);
    store = createStore();
});
async function ask(document: RepertoireDocument, request: TrainOneMoveRequest) {
    mocks.document.mockResolvedValue(document);
    return answerPersonalTool(
        store,
        { kind: "trainOneMove", file, request },
        new AbortController().signal,
    );
}
const apply = (
    document: RepertoireDocument,
    keep: { fen: string; move: string }[] = [],
    leave: string[] = [],
) => ask(document, { action: "apply", keep, leave });
const textOf = (outcome: PersonalToolOutcome) => {
    if (outcome.kind !== "ok") throw new Error(`no text answer: ${JSON.stringify(outcome)}`);
    return outcome.text;
};
const chaptersOf = (outcome: PersonalToolOutcome) => {
    if (outcome.kind !== "trainingPauses") throw new Error(JSON.stringify(outcome));
    return outcome.chapters;
};

const TWO: Chapter[] = [
    { lines: [["e4", "e5", "Nf3", "Nc6"], ["d4"]] },
    // Its main line is another one: 2. Nc3 is a side line here.
    {
        lines: [
            ["e4", "c5"],
            ["e4", "e5", "Nc3", "Nf6"],
        ],
    },
];

test("list names the positions, their moves with chapters and the main one, and what is left out", async () => {
    const text = textOf(await ask(documentOf(TWO), { action: "list", offset: 0 }));
    expect(text).toContain("1 to 2 of 2");
    expect(text).toContain(`Nf3 (main, chapter 1), Nc3 (chapter 2); FEN ${OPEN_GAME}`);
    expect(text).toMatch(
        /the start position: e4 \(main, chapter 1, 2\), d4 \(chapter 1\); the player's first move/,
    );
});

test("list names the main move below another first move, and what a paused move hides", async () => {
    const document = documentOf([
        {
            lines: [
                ["e4", "e5", "Nf3"],
                ["e4", "e5", "Bc4", "Nf6", "d3"],
                ["e4", "e5", "Bc4", "Nf6", "Nc3"],
                ["d4", "d5", "c4"],
                ["d4", "d5", "Nf3"],
            ],
        },
    ]);
    const text = textOf(await ask(document, { action: "list", offset: 0 }));
    expect(text).toContain("c4 (main, chapter 1), Nf3 (chapter 1); FEN");
    expect(text).toContain(
        "d3 (chapter 1), Nc3 (chapter 1); reached only after a move that would be paused",
    );
});

test("list goes on from an offset", async () => {
    // One position with two moves after each of many first moves of Black's.
    const replies = [
        "a6",
        "a5",
        "b6",
        "b5",
        "c6",
        "c5",
        "d6",
        "d5",
        "e6",
        "e5",
        "f6",
        "f5",
        "g6",
        "g5",
        "h6",
        "h5",
        "Na6",
        "Nc6",
        "Nf6",
        "Nh6",
    ];
    const lines = ["Nf3", "Nc3", "e3"].flatMap((first) =>
        replies.flatMap((reply) => [
            [first, reply, "a3"],
            [first, reply, "h3"],
        ]),
    );
    const document = documentOf([{ lines }]);
    const total = 3 * replies.length + 1;
    const first = textOf(await ask(document, { action: "list", offset: 0 }));
    expect(first).toContain(`1 to ${LISTED_POSITIONS} of ${total}`);
    expect(first).toContain(`list with offset ${LISTED_POSITIONS}`);
    const rest = textOf(await ask(document, { action: "list", offset: LISTED_POSITIONS }));
    expect(rest).toContain(`${LISTED_POSITIONS + 1} to ${total} of ${total}`);
    expect(rest).not.toContain("list with offset");
    const seen = [first, rest].flatMap((text) => text.match(/FEN .*/g) ?? []);
    expect(new Set(seen).size).toBe(total);
    expect(textOf(await ask(document, { action: "list", offset: total }))).toContain("offset must");
});

test("apply names the marks per chapter, from 1, with its stamp, and leaves first moves out", async () => {
    const outcome = await apply(documentOf(TWO));
    expect(chaptersOf(outcome)).toEqual([
        {
            chapter: 2,
            stamp: "s1",
            moves: [
                { moveNumber: 1, side: "black", move: "c5", line: ["e5", "Nc3"], paused: true },
            ],
        },
    ]);
    expect(outcome).toMatchObject({
        text: expect.stringMatching(
            /^In all: positions settled 1, moves paused 1, chapters to change 1, positions settled by a pause before them 0; positions left for a chapter's main line 0, left because leave names them 0, left as first moves 1\.\n.*first moves were left.*\n.*Nf3 kept, Nc3 paused$/,
        ),
    });
});

test("a kept move is chosen, resumed first, and a move in a variation comes with its line", async () => {
    const document = documentOf([
        { lines: [["e4", "e5", "Nf3"], ["e4", "e5", "Bc4"], ["d4"]] },
        { lines: [["e4", "e5", "Nc3"]], marks: [[0, 0, 0]] },
    ]);
    // Another spelling of the move, and a FEN with other clocks, name the same.
    const keep = [{ fen: OPEN_GAME.replace("0 2", "3 9"), move: "b1c3" }];
    expect(chaptersOf(await apply(document, keep))).toEqual([
        {
            chapter: 2,
            stamp: "s1",
            moves: [{ moveNumber: 2, side: "white", move: "Nc3", line: [], paused: false }],
        },
        {
            chapter: 1,
            stamp: "s0",
            moves: [
                { moveNumber: 2, side: "white", move: "Nf3", line: [], paused: true },
                { moveNumber: 2, side: "white", move: "Nf3", line: ["Bc4"], paused: true },
            ],
        },
    ]);
    // Named in keep, the first move is settled too; its other lines leave with it.
    expect(chaptersOf(await apply(document, [{ fen: START, move: "d4" }]))).toEqual([
        {
            chapter: 1,
            stamp: "s0",
            moves: [{ moveNumber: 1, side: "white", move: "e4", line: [], paused: true }],
        },
        {
            chapter: 2,
            stamp: "s1",
            moves: [{ moveNumber: 1, side: "white", move: "e4", line: [], paused: true }],
        },
    ]);
});

test("a Black move deep in a variation comes with its number, side and whole line", async () => {
    const document = documentOf(
        [
            {
                lines: [
                    ["e4", "c5", "Nf3", "d6", "d4", "cxd4"],
                    ["e4", "c5", "Nc3", "Nc6", "g3", "g6"],
                    ["e4", "c5", "Nc3", "Nc6", "g3", "e6"],
                ],
            },
        ],
        "black",
    );
    expect(chaptersOf(await apply(document))).toEqual([
        {
            chapter: 1,
            stamp: "s0",
            moves: [
                {
                    moveNumber: 2,
                    side: "white",
                    move: "Nf3",
                    line: ["Nc3", "Nc6", "g3", "e6"],
                    paused: true,
                },
            ],
        },
    ]);
    const main = documentOf(
        [
            {
                lines: [
                    ["e4", "c5"],
                    ["e4", "e5"],
                ],
            },
        ],
        "black",
    );
    const fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
    expect(chaptersOf(await apply(main, [{ fen, move: "e5" }]))[0].moves).toEqual([
        { moveNumber: 1, side: "black", move: "c5", line: [], paused: true },
    ]);
});

test("list names every active chapter that holds a move, by any move order", async () => {
    const document = documentOf([
        { lines: [["e4", "e5", "Nf3", "Nc6", "Bb5"]], paused: true },
        {
            lines: [
                ["e4", "e5", "Nf3", "Nc6", "Bb5"],
                ["e4", "e5", "Nf3", "Nc6", "Bc4"],
            ],
        },
        { lines: [["Nf3", "Nc6", "e4", "e5", "Bb5"]] },
    ]);
    const text = textOf(await ask(document, { action: "list", offset: 0 }));
    expect(text).toContain("Bb5 (main, chapter 2, 3), Bc4 (chapter 2)");
});

test("long texts are cut to the bound, and too many marks are refused", async () => {
    const shuffle = ["Nf3", "Nf6", "Ng1", "Ng8"];
    const long = Array.from({ length: 400 }, (_, ply) => shuffle[ply % 4]);
    // A long way to each of a few positions with two moves: every line of the text is long.
    const lines = ["e5", "e6", "d5", "d6", "c5", "c6", "a5", "a6", "b5", "b6", "f5", "f6"].flatMap(
        (reply) => [
            [...long, "e4", reply, "a3"],
            [...long, "e4", reply, "h3"],
        ],
    );
    const outcome = await apply(documentOf([{ lines }]));
    expect(chaptersOf(outcome)[0].moves).toHaveLength(12);
    if (outcome.kind !== "trainingPauses") throw new Error("no marks");
    expect(new TextEncoder().encode(outcome.text).length).toBeLessThanOrEqual(
        MAX_TOOL_ANSWER_BYTES,
    );
    expect(outcome.text).toContain("(cut to fit)");

    const stamp = "s".repeat(1024 * 1024);
    const document = documentOf(TWO);
    const huge = { ...document, games: document.games.map((game) => ({ ...game, stamp })) };
    expect(textOf(await apply(huge))).toContain("too many moves for one call");
});

test("a settled file lists nothing, and an ended turn answers nothing", async () => {
    const document = documentOf([{ lines: [["e4", "e5", "Nf3"]] }]);
    expect(textOf(await ask(document, { action: "list", offset: 0 }))).toContain("No position has");
    const ended = new AbortController();
    mocks.document.mockImplementation(async () => {
        ended.abort();
        return document;
    });
    const request = { action: "list", offset: 0 } as const;
    expect(
        await answerPersonalTool(store, { kind: "trainOneMove", file, request }, ended.signal),
    ).toEqual({ kind: "error", code: "tooSlow" });
});

test("the totals account for every open position, each under one reason", async () => {
    const document = documentOf([
        {
            lines: [
                ["e4", "e5", "Nf3", "Nc6", "Bb5"],
                ["e4", "e5", "Nf3", "Nc6", "Bc4"],
                // Two moves below one that is paused.
                ["e4", "e5", "Bc4", "Nf6", "d3"],
                ["e4", "e5", "Bc4", "Nf6", "Nc3"],
                ["e4", "c5", "Nf3"],
                ["e4", "c5", "Nc3"],
                ["d4"],
            ],
        },
    ]);
    const sicilian = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    expect(textOf(await ask(document, { action: "list", offset: 0 }))).toContain("1 to 5 of 5");
    expect(await apply(document, [], [sicilian])).toMatchObject({
        text: expect.stringContaining(
            "positions settled 2, moves paused 2, chapters to change 1, positions settled by a pause before them 1; positions left for a chapter's main line 0, left because leave names them 1, left as first moves 1.",
        ),
    });
    // A first move that leave names counts once.
    expect(await apply(document, [], [sicilian, START])).toMatchObject({
        text: expect.stringContaining(
            "positions settled 2, moves paused 2, chapters to change 1, positions settled by a pause before them 1; positions left for a chapter's main line 0, left because leave names them 2, left as first moves 0.",
        ),
    });
});

test("left, confirmed and settled positions are not touched", async () => {
    const document = documentOf(TWO);
    const all = textOf(await apply(document, [], [OPEN_GAME, START]));
    // What leave names is still open.
    expect(all).toContain("Nothing to write: no other position is open.");
    expect(all).toContain("left because leave names them 2, left as first moves 0.");
    const entry = severalReplies(document.tree!.root, "white").find(({ path }) => path.length > 0)!;
    store.set(confirmedRepliesAtom, [entry.key]);
    expect(textOf(await apply(document))).toContain("Nothing to write");
    expect(textOf(await ask(document, { action: "list", offset: 0 }))).toContain("1 to 1 of 1");
    // Leaving a confirmed position changes no count: it was not open.
    expect(textOf(await apply(document, [], [OPEN_GAME]))).toContain(
        "settled by a pause before them 0; positions left for a chapter's main line 0, left because leave names them 0, left as first moves 1.",
    );
    // The player may still ask for one of them.
    const keep = [{ fen: OPEN_GAME, move: "Nf3" }];
    const asked = await apply(document, keep);
    expect(chaptersOf(asked).map(({ chapter }) => chapter)).toEqual([2]);
    expect(asked).toMatchObject({
        text: expect.stringMatching(
            /^In all: positions settled 0, moves paused 1, .*left as first moves 1; positions keep names that were not open 1\.\n/,
        ),
    });
});

test("apply on a file without an open position says that every position is settled", async () => {
    const document = documentOf([{ lines: [["e4", "e5", "Nf3"]] }]);
    expect(textOf(await apply(document))).toContain(
        "Nothing to write: every position is settled.\nIn all: positions settled 0, moves paused 0,",
    );
});

test("a paused chapter is not written, and its move is not kept", async () => {
    const document = documentOf([
        { lines: [["e4", "e5", "Bc4"]], paused: true },
        ...TWO.map((chapter) => ({ ...chapter })),
    ]);
    expect(chaptersOf(await apply(document)).map(({ chapter }) => chapter)).toEqual([3]);
    expect(textOf(await apply(document, [{ fen: OPEN_GAME, move: "Bc4" }]))).toContain(
        "would not be trained",
    );
});

test("a kept move below a pause of its only active chapter is refused, nothing half done", async () => {
    const document = documentOf([
        { lines: [["e4", "e5", "Nf3"]], marks: [[0, 0]] },
        { lines: [["e4", "e5", "Nc3"]] },
    ]);
    expect(textOf(await apply(document, [{ fen: OPEN_GAME, move: "Nf3" }]))).toMatch(
        /Nothing was written: Nf3 after 1\. ?e4 e5 would not be trained/,
    );
});

test("what the call names wrongly is refused in words", async () => {
    const document = documentOf(TWO);
    const sicilian = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    for (const [keep, leave, reason] of [
        [[{ fen: "nonsense", move: "e4" }], [], "is no position of this file"],
        [[], [sicilian], "is no position of this file"],
        [[{ fen: OPEN_GAME, move: "Bc4" }], [], "holds no Bc4"],
        [[{ fen: OPEN_GAME, move: "Nf3" }], [OPEN_GAME], "in keep and in leave"],
        [
            [
                { fen: OPEN_GAME, move: "Nf3" },
                { fen: OPEN_GAME, move: "Nc3" },
            ],
            [],
            "names two moves",
        ],
    ] as const) {
        const text = textOf(await apply(document, [...keep], [...leave]));
        expect(text).toContain("Nothing was written");
        expect(text).toContain(reason);
    }
});

test("a file without one tree or that cannot be read writes nothing", async () => {
    const document = documentOf(TWO);
    const bound = { ...document, tree: null, noTree: { reason: "bound", bound: "games" } } as const;
    expect(textOf(await apply(bound))).toContain("too large");
    const starts = { ...document, tree: null, noTree: { reason: "starts" } } as const;
    expect(textOf(await apply(starts))).toContain("different positions");
    const unavailable = { status: "unavailable", error: { category: "io", message: "x" } } as never;
    expect(await apply(unavailable)).toEqual({ kind: "error", code: "unavailable" });
});

test("more chapters than one answer may write are refused before anything is written", async () => {
    const chapters = Array.from({ length: MAX_WRITTEN_CHAPTERS + 1 }, () => ({
        lines: [
            ["e4", "c5"],
            ["e4", "e5", "Nc3"],
        ],
    }));
    const main = { lines: [["e4", "e5", "Nf3"]] };
    expect(textOf(await apply(documentOf([main, ...chapters])))).toMatch(
        /Nothing was written: this changes 61 chapters/,
    );
    expect(chaptersOf(await apply(documentOf([main, ...chapters.slice(1)])))).toHaveLength(
        MAX_WRITTEN_CHAPTERS,
    );
});

/** The Caro-Kann with 2. Nc3 in two chapters, and a chapter of its own for 2. Nf3. */
const CARO = "rnbqkbnr/pp1ppppp/2p5/8/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
const OWN_CHAPTER: Chapter[] = [
    {
        lines: [
            ["e4", "c6", "Nc3", "d5", "d4"],
            ["e4", "c6", "Nc3", "d5", "d3"],
            ["e4", "c6", "Nc3", "d5", "e5"],
        ],
    },
    { lines: [["e4", "c6", "Nc3", "d6"]] },
    { lines: [["e4", "c6", "Nf3", "d5"]] },
];
function caroKann() {
    const document = documentOf(OWN_CHAPTER);
    document.games[2].tree!.headers.white = "Special\npreparation";
    return document;
}

test("a move that is a chapter's main line is not paused unasked, and the answers name the chapter", async () => {
    const document = caroKann();
    const text = textOf(await ask(document, { action: "list", offset: 0 }));
    expect(text).toContain(
        'Nc3 (main, chapter 1, 2), Nf3 (chapter 3); Nf3 is the main line of chapter 3 "Special preparation": left as it is unless keep names it',
    );

    const outcome = await apply(document);
    // The alternative in chapter 1 is settled all the same.
    expect(chaptersOf(outcome).map(({ chapter, moves }) => [chapter, moves[0].line])).toEqual([
        [1, ["d3"]],
    ]);
    expect(chaptersOf(outcome)[0].moves).toHaveLength(2);
    expect(outcome).toMatchObject({
        text: expect.stringMatching(
            /settled 1, moves paused 2, chapters to change 1, positions settled by a pause before them 0; positions left for a chapter's main line 1, .*\n.*left as it is, Nf3 is the main line of chapter 3 "Special preparation", and the main move is Nc3\n/,
        ),
    });

    // Named by the call, either move is kept.
    expect(await apply(document, [{ fen: CARO, move: "Nf3" }])).toMatchObject({
        text: expect.stringContaining("settled 1, moves paused 1, chapters to change 2, "),
    });
    const chaptersFor = async (move: string) =>
        chaptersOf(await apply(document, [{ fen: CARO, move }], [])).map(({ chapter }) => chapter);
    expect(await chaptersFor("Nc3")).toEqual([1, 3]);
    expect(await chaptersFor("Nf3")).toEqual([1, 2]);
});

test("with only such positions open apply writes nothing and says which", async () => {
    const document = documentOf(OWN_CHAPTER.slice(1));
    const text = textOf(await apply(document));
    expect(text).toContain("Nothing to write");
    expect(text).toContain('Nf3 is the main line of chapter 2 "Chapter 2"');
});

test("each listed position links to its place, a cut main line to its own chapter", async () => {
    // In chapter 3 a paused line and a mistake reach the position first, by other move orders.
    const own = {
        lines: [
            ["Nf3", "Nf6", "Ng1", "Ng8", "e4", "c6", "Nf3"],
            ["Nc3", "Nf6", "Nb1", "Ng8", "e4", "c6", "Nf3"],
            ["e4", "c6", "Nf3", "d5"],
        ],
        marks: [[0]],
    };
    const document = documentOf([...OWN_CHAPTER.slice(0, 2), own]);
    getNodeAtPath(document.games[2].tree!.root, [1]).nags = [4];
    const indexed = (chapter: number) => {
        const { tree } = document.games[chapter];
        const nodes: object[] = [];
        const add = (node: TreeNode, parent: number, path: number[]) => {
            const { san, halfMoves, trainingPaused: paused } = node;
            const mistake = node.nags.includes(4);
            const boardState = getBoardState(node.fen);
            const at =
                nodes.push({ boardState, parent, san, halfMoves, path, paused, mistake }) - 1;
            node.children.forEach((child, index) => add(child, at, [...path, index]));
        };
        add(tree!.root, -1, []);
        return { chapter, headers: tree!.headers, nodes };
    };
    const files = [
        { workspaceKey: "another", chapters: [] },
        { workspaceKey: fileWorkspaceKey(file), chapters: [0, 1, 2].map(indexed) },
    ];
    mocks.repertoire.mockResolvedValue({ files });
    store.set(fileWorkspaceAtom, file);
    const list = { action: "list", offset: 0 } as const;
    const text = textOf(await ask(document, list));
    const placeOf = (before: RegExp, text: string) => {
        const code = new RegExp(`${before.source} \\[\\[rep:([^\\]]+)\\]\\]`).exec(text)?.[1];
        const place = repertoirePlaceOf(files as never, code ?? "")?.chapter;
        return (
            place && [
                place.indexed.chapter,
                lineText(place.indexed, place.nodeIndex).replaceAll("\u00a0", " "),
            ]
        );
    };
    expect(placeOf(/after 1\. ?e4 c6/, text)).toEqual([0, "1. e4 c6"]);
    expect(placeOf(/chapter 3 "Chapter 3"/, text)).toEqual([2, "1. e4 c6"]);
    // Without the first chapter in the index the link goes to the next one that trains the move.
    files[1].chapters.shift();
    const later = textOf(await ask(document, list));
    expect(placeOf(/after 1\. ?e4 c6/, later)).toEqual([1, "1. e4 c6"]);
    // A chapter the index does not hold yet has no link, and the list still answers.
    files[1].chapters.pop();
    expect(textOf(await ask(document, list))).toContain('chapter 3 "Chapter 3": left');
});

test("a page of long lines ends early, and the next offset skips none", async () => {
    const shuffle = ["Nf3", "Nf6", "Ng1", "Ng8"];
    const long = Array.from({ length: 400 }, (_, ply) => shuffle[ply % 4]);
    const replies = ["e5", "e6", "d5", "d6", "c5", "c6", "a5", "a6", "b5", "b6", "f5", "f6"];
    const document = documentOf([
        {
            lines: replies.flatMap((reply) => [
                [...long, "e4", reply, "a3"],
                [...long, "e4", reply, "h3"],
            ]),
        },
    ]);
    const seen: string[] = [];
    for (let offset: number | undefined = 0, pages = 0; offset !== undefined; pages++) {
        expect(pages).toBeLessThan(replies.length);
        const text = textOf(await ask(document, { action: "list", offset }));
        expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(MAX_TOOL_ANSWER_BYTES);
        expect(text).not.toContain("(cut to fit)");
        seen.push(...(text.match(/FEN .*/g) ?? []));
        const more = /list with offset (\d+)/.exec(text);
        expect(pages > 0 || more !== null).toBe(true);
        offset = more ? Number(more[1]) : undefined;
    }
    // The start position comes back on the way and has two moves too: 1. Nf3 and the late e4.
    expect(seen).toHaveLength(replies.length + 1);
    expect(new Set(seen).size).toBe(replies.length + 1);
});

/** One chapter of `lines`; `again` stands a second time at 2., as a PGN may hold a move twice. */
function documentWithTwice(lines: string[][], again: string[][]) {
    const tree = defaultTree();
    tree.root = treeFromLines(lines);
    tree.headers.orientation = "white";
    const second = treeFromLines(again.map((moves) => ["e4", "e5", ...moves]));
    getNodeAtPath(tree.root, [0, 0]).children.push(getNodeAtPath(second, [0, 0, 0]));
    return buildDocument("r", [{ index: 0, stamp: "s0", parsed: { tree, losses: [] } }], null);
}
const pausesOf = (outcome: PersonalToolOutcome) =>
    chaptersOf(outcome)[0].moves.map(({ move, line, paused }) => [move, line, paused]);

test("a move that stands twice beside another is named by its number in the chapter's text", async () => {
    const document = documentWithTwice(
        [
            ["e4", "e5", "Nf3", "Nc6"],
            ["e4", "e5", "Nc3", "Nf6", "g3"],
            ["e4", "e5", "Bc4", "Nf6"],
        ],
        [["Nc3", "d6"]],
    );
    expect(pausesOf(await apply(document, [{ fen: OPEN_GAME, move: "Nf3" }]))).toEqual([
        ["Nf3", ["Nc3[1]"], true],
        ["Nf3", ["Bc4"], true],
        ["Nf3", ["Nc3[2]"], true],
    ]);
});

test("a variation that repeats the main move is its second, also on the way to a later move", async () => {
    const document = documentWithTwice(
        [
            ["e4", "e5", "Nf3", "Nc6"],
            ["e4", "e5", "Nc3", "Nf6"],
        ],
        [
            ["Nf3", "d6", "d4"],
            ["Nf3", "d6", "Bc4"],
        ],
    );
    expect(pausesOf(await apply(document, [{ fen: OPEN_GAME, move: "Nc3" }]))).toEqual([
        ["Nf3", [], true],
        ["Nf3", ["Nf3[2]"], true],
    ]);
    const [position] = positionFromFen(OPEN_GAME);
    for (const san of ["Nf3", "d6"]) position!.play(parseSanOrUci(position!, san)!);
    const afterD6 = makeFen(position!.toSetup());
    expect(pausesOf(await apply(document, [{ fen: afterD6, move: "d4" }], [OPEN_GAME]))).toEqual([
        ["Nf3", ["Nf3[2]", "d6", "Bc4"], true],
    ]);
});
