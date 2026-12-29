import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle, PersonalToolOutcome, TrainOneMoveRequest } from "@/bindings";
import type { RepertoireDocument } from "@/state/repertoireDocument";
import { treeFromLines } from "@/tests/treeFixtures";
import { defaultTree, getNodeAtPath } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({ document: vi.fn() }));
vi.mock("@/platform/tauri", () => ({ tauri: {} }));
vi.mock("@/state/repertoireDocument", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    currentRepertoireDocument: mocks.document,
}));

const { buildDocument } = await import("@/state/repertoireDocument");
const { confirmedRepliesAtom } = await import("@/state/atoms");
const { severalReplies } = await import("@/utils/repertoireLines");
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
    { lines: [["e4", "e5", "Nc3", "Nf6"]] },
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
            moves: [{ moveNumber: 2, side: "white", move: "Nc3", line: [], paused: true }],
        },
    ]);
    expect(outcome).toMatchObject({
        text: expect.stringMatching(/Nf3 kept, Nc3 paused[^]*first moves were left/),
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

test("left, confirmed and settled positions are not touched", async () => {
    const document = documentOf(TWO);
    expect(textOf(await apply(document, [], [OPEN_GAME]))).toContain("Nothing to write");
    const entry = severalReplies(document.tree!.root, "white").find(({ path }) => path.length > 0)!;
    store.set(confirmedRepliesAtom, [entry.key]);
    expect(textOf(await apply(document))).toContain("Nothing to write");
    expect(textOf(await ask(document, { action: "list", offset: 0 }))).toContain("1 to 1 of 1");
    // The player may still ask for one of them.
    const keep = [{ fen: OPEN_GAME, move: "Nf3" }];
    expect(chaptersOf(await apply(document, keep)).map(({ chapter }) => chapter)).toEqual([2]);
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
        lines: [["e4", "e5", "Nc3"]],
    }));
    const main = { lines: [["e4", "e5", "Nf3"]] };
    expect(textOf(await apply(documentOf([main, ...chapters])))).toMatch(
        /Nothing was written: this changes 61 chapters/,
    );
    expect(chaptersOf(await apply(documentOf([main, ...chapters.slice(1)])))).toHaveLength(
        MAX_WRITTEN_CHAPTERS,
    );
});
