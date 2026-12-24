import { describe, beforeEach, expect, test, vi } from "vitest";
import { recognizeGameReferences } from "../gameReferences";
import { parseUci } from "chessops";
import { INITIAL_FEN, makeFen, parseFen } from "chessops/fen";
import { parsePgn } from "chessops/pgn";
import type { NormalizedGame, Token } from "@/bindings";
import { createTreeStore } from "@/state/store/tree";
import { databaseGameToTree } from "../databaseGameTree";
import { serializeStoreTree } from "../tabs";
import {
    ANNOTATION_INFO,
    type Annotation,
    NAG_INFO,
    formatNagGlyphs,
    nagGlyphs,
} from "../annotation";
import {
    getLastMainlinePosition,
    getGameStats,
    getOpening,
    getPGN,
    headersToPGN,
    MAX_PGN_MOVETEXT_LINE_BYTES,
    openingLineFens,
    parsePGN,
    parsePgnTokens,
    parsePGNWithLossReport,
    parseStartHeader,
    replayUciMoves,
    utf8ByteLength,
} from "../chess";
import { positionFromFen } from "../chessops";
import {
    createNode,
    defaultTree,
    getBoardState,
    getMemoizedBoardStateMap,
    getNodeAtPath,
    getEffectiveGameEnd,
    getEffectiveTermination,
    GAME_END_COMMAND,
    GAME_END_PROSE,
    MAX_GAME_END_TERMINATION_LENGTH,
    sanitizeGameEndTermination,
    treeIteratorMainLine,
    type TreeNode,
} from "../treeReducer";

const mocks = vi.hoisted(() => ({ lexPgn: vi.fn(), getOpeningFromFens: vi.fn() }));

test("effective game end resolves the last flagged node on a 20,000-node mainline", () => {
    const tree = defaultTree();
    const move = parseUci("e2e4");
    if (!move) throw new Error("Invalid fixture move");
    let last = tree.root;
    for (let depth = 1; depth <= 20_000; depth++) {
        const child = createNode({ fen: INITIAL_FEN, move, san: "e4", halfMoves: depth });
        last.children = [child];
        last = child;
    }
    last.gameEnd = {};

    const end = getEffectiveGameEnd(tree.root);
    expect(end?.node).toBe(last);
    expect(end?.position).toHaveLength(20_000);
    expect(end?.position).toEqual(Array<number>(20_000).fill(0));
});

test.each([undefined, "Abandoned"])(
    "game-end markers parse on mainline, variation and root: %s",
    async (termination) => {
        mockCommentLexer();
        const command = `[%${GAME_END_COMMAND}${termination ? ` ${termination}` : ""}]`;
        const { tree, losses } = await parsePGNWithLossReport(
            `{${command} ${GAME_END_PROSE}} 1. e4 {${command} ${GAME_END_PROSE}} (1. d4 {${command} ${GAME_END_PROSE}}) e5 *`,
        );
        const expected = termination ? { termination } : {};
        expect(losses).toEqual([]);
        expect(tree.root.gameEnd).toBeUndefined();
        expect(tree.root.commands).toBe(command);
        expect(tree.root.comment).toBe(GAME_END_PROSE);
        expect(tree.root.children[0].gameEnd).toEqual(expected);
        expect(tree.root.children[1].gameEnd).toEqual(expected);
        expect(tree.root.children[0].comment).toBe("");
        expect(tree.root.children[0].commands).toBeUndefined();
        expect(getEffectiveGameEnd(tree.root)?.position).toEqual([0]);
        expect(
            (await parsePGN(getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers }))).root,
        ).toEqual(tree.root);
    },
);

test("duplicate game-end commands on one node report loss across and within comment tokens", async () => {
    mockCommentLexer();
    const { tree, losses } = await parsePGNWithLossReport(
        "1. e4 {[%gameend Abandoned] [%gameend Time forfeit]} {[%gameend]} e5 {[%gameend]} *",
    );
    expect(losses).toEqual(["Multiple game ends on one node", "Multiple game ends on one node"]);
    expect(tree.root.children[0].gameEnd).toEqual({ termination: "Abandoned" });
    expect(tree.root.children[0].children[0].gameEnd).toEqual({});
});

test("game-end prose is dropped only when it is the marker token's entire prose", async () => {
    mockCommentLexer();
    const tree = await parsePGN(
        "1. e4 {Game ended here} {[%gameend] Game ended here} {[%gameend] Game ended here by agreement} {Other text} *",
    );
    expect(tree.root.children[0].comment).toBe(
        "Game ended here Game ended here by agreement Other text",
    );
    const next = await parsePGN(getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers }));
    expect(next.root).toEqual(tree.root);
});

test.each([
    { result: "1-0", later: false, termination: undefined, emit: false },
    { result: "1-0", later: true, termination: undefined, emit: true },
    { result: "*", later: false, termination: undefined, emit: true },
    { result: "1-0", later: false, termination: "Abandoned", emit: true },
] as const)(
    "game-end export omission and round-trip identity: $result, later=$later, termination=$termination",
    async ({ result, later, termination, emit }) => {
        mockCommentLexer();
        const tree = await parsePGN(
            `[Result "${result}"] 1. e4 {[%gameend${termination ? ` ${termination}` : ""}]} ${later ? "e5" : ""} ${result}`,
        );
        let written = getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers });
        expect(written.includes("[%gameend")).toBe(emit);
        for (let pass = 0; pass < 3; pass++) {
            const next = await parsePGN(written);
            expect(next.root).toEqual(tree.root);
            expect(getEffectiveTermination(next)).toBe(termination);
            written = getPGN(next.root, { ...ALL_MARKUPS, headers: next.headers });
        }
        expect(getPGN(tree.root, { ...ALL_MARKUPS, headers: null })).toContain("[%gameend");
        expect(
            getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers, comments: false }),
        ).not.toContain("[%gameend");
    },
);

test.each(["*", "1-0"] as const)(
    "flagged variations stay inert and preserve round-trip identity after promotion: %s",
    async (result) => {
        mockCommentLexer();
        const tree = await parsePGN(`1. e4 (1. d4 {[%gameend Abandoned]} d5) e5 ${result}`);
        expect(getEffectiveGameEnd(tree.root)?.position).toEqual(
            result === "*" ? undefined : [0, 0],
        );
        expect(
            (await parsePGN(getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers }))).root,
        ).toEqual(tree.root);
        const store = createTreeStore(undefined, tree);
        store.getState().promoteToMainline([1]);
        const promoted = store.getState();
        expect(promoted.root.children[0].san).toBe("d4");
        expect(getEffectiveGameEnd(promoted.root)?.position).toEqual([0]);
        expect((await parsePGN(serializeStoreTree(store))).root).toEqual(promoted.root);
    },
);

test.each(["PGN", "database"] as const)(
    "%s load defaults only a finished nonempty unmarked mainline and moves Termination",
    async (boundary) => {
        mockCommentLexer();
        for (const result of ["*", "0-1"] as const) {
            for (const marked of [false, true]) {
                for (const moves of [false, true]) {
                    const movetext = `${moves ? `1. e4 ${marked ? "{[%gameend]}" : ""} e5` : ""} ${boundary === "PGN" ? result : "*"}`;
                    const tree =
                        boundary === "PGN"
                            ? await parsePGN(
                                  `[Result "${result}"] [Termination "Abandoned"] ${movetext}`,
                              )
                            : await databaseGameToTree({ ...gameEndDatabaseRow(movetext), result });
                    const expectedPath =
                        moves && (marked || result !== "*") ? (marked ? [0] : [0, 0]) : undefined;
                    expect(getEffectiveGameEnd(tree.root)?.position).toEqual(expectedPath);
                    expect(getEffectiveTermination(tree)).toBe(
                        boundary === "PGN" ? "Abandoned" : undefined,
                    );
                    expect(tree.headers.other?.Termination).toBe(
                        boundary === "PGN" && !expectedPath ? "Abandoned" : undefined,
                    );
                    expect(tree.dirty).toBe(false);
                }
            }
        }
    },
);

test("an explicit end termination wins over a conflicting header on load and export", async () => {
    mockCommentLexer();
    const tree = await parsePGN(
        '[Result "0-1"] [Termination "Abandoned"] 1. e4 e5 {[%gameend Resigned]} 0-1',
    );
    expect(getEffectiveGameEnd(tree.root)?.node.gameEnd).toEqual({ termination: "Resigned" });
    expect(getEffectiveTermination(tree)).toBe("Resigned");
    expect(tree.headers.other?.Termination).toBe("Abandoned");
    const written = getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers });
    expect(written.match(/^\[Termination .*\]$/gm)).toEqual(['[Termination "Resigned"]']);
    expect(tree.headers.other?.Termination).toBe("Abandoned");
});

function gameEndDatabaseRow(moves: string): NormalizedGame {
    return {
        id: 1,
        fen: INITIAL_FEN,
        event: "Cup",
        event_id: 1,
        site: "Hall",
        site_id: 1,
        white: "White",
        white_id: 1,
        black: "Black",
        black_id: 2,
        result: "1-0",
        moves,
    };
}

test.each([false, true])(
    "database save serialization preserves a marked end and termination with later moves=%s",
    async (later) => {
        mockCommentLexer();
        const tree = await parsePGN(
            `[Result "1-0"] 1. e4 {User comment} {[%gameend Abandoned] Game ended here} ${later ? "e5" : ""} 1-0`,
        );
        tree.headers.other = { Termination: "Stale copy", Annotator: "Player" };
        const store = createTreeStore(undefined, tree);
        const written = serializeStoreTree(store);
        expect(written).toContain("{User comment} {[%gameend Abandoned] Game ended here}");
        expect(written.match(/\[Termination /g)).toHaveLength(1);
        expect(written).toContain('[Termination "Abandoned"]');
        expect(tree.headers.other.Termination).toBe("Stale copy");
        // The database keeps the movetext but replaces arbitrary PGN headers with fixed row columns.
        const movetext = written.split("\n\n").slice(1).join("\n\n").trim();
        expect(movetext).not.toContain("[Termination");
        const loaded = await databaseGameToTree(gameEndDatabaseRow(movetext));
        expect(loaded.root).toEqual(tree.root);
        expect(getEffectiveTermination(loaded)).toBe("Abandoned");
        expect(loaded.headers.other).toBeUndefined();
    },
);

test("game-end termination trims cleaned text and exported markers", async () => {
    expect(sanitizeGameEndTermination("  Abandoned]")).toBe("Abandoned");
    expect(sanitizeGameEndTermination("Time forfeit\n")).toBe("Time forfeit");
    mockCommentLexer();
    const tree = await parsePGN("1. e4 {[%gameend]} *");
    tree.root.children[0].gameEnd = { termination: " Abandoned " };
    const written = getPGN(tree.root, { ...ALL_MARKUPS, headers: null });
    expect(written).toContain("{[%gameend Abandoned] Game ended here}");
});

test("game-end termination export sanitizes command delimiters and bounds text", async () => {
    mockCommentLexer();
    const tree = await parsePGN("1. e4 {[%gameend]} *");
    tree.root.children[0].gameEnd = { termination: "Abandoned]}{\n\r[%other" };
    const written = getPGN(tree.root, { ...ALL_MARKUPS, headers: null });
    expect(written).toContain("{[%gameend Abandoned     [%other] Game ended here}");
    const parsed = await parsePGNWithLossReport(written);
    expect(parsed.losses).toEqual([]);
    expect(parsed.tree.root.children[0].gameEnd?.termination).toBe("Abandoned     [%other");
    expect(
        sanitizeGameEndTermination("x".repeat(MAX_GAME_END_TERMINATION_LENGTH + 1)),
    ).toHaveLength(MAX_GAME_END_TERMINATION_LENGTH);
});

test.each([undefined, "invalid", "White", "white", "black"])(
    "orientation %s preserves the distinction between unset and explicit White",
    async (value) => {
        mocks.lexPgn.mockResolvedValueOnce([
            ...(value === undefined
                ? []
                : [{ type: "Header", value: { tag: "Orientation", value } }]),
            { type: "Outcome", value: "*" },
        ]);
        const tree = await parsePGN("*");
        const expected = value === "white" || value === "black" ? value : undefined;
        expect(tree.headers.orientation).toBe(expected);
        expect(Object.hasOwn(tree.headers, "orientation")).toBe(expected !== undefined);
        expect(headersToPGN(tree.headers).includes("[Orientation")).toBe(expected !== undefined);
        const expectedTag = expected === undefined ? undefined : `[Orientation "${expected}"]`;
        expect(headersToPGN(tree.headers).match(/^\[Orientation .*\]$/m)?.[0]).toBe(expectedTag);
        expect(tree.dirty).toBe(false);
    },
);

const sanToken = (value: string): Token => ({ type: "San", value });
const commentToken = (value: string): Token => ({ type: "Comment", value });
const outcomeToken: Token = { type: "Outcome", value: "*" };

const isolatedLosses: { source: string; tokens: Token[] }[] = [
    {
        source: "1. e4 $x e5 *",
        tokens: [sanToken("e4"), { type: "Unparsed", value: "$x" }, sanToken("e5"), outcomeToken],
    },
    {
        source: "1. e4 ({Keep this}) *",
        tokens: [
            sanToken("e4"),
            { type: "ParenOpen" },
            commentToken("Keep this"),
            { type: "ParenClose" },
            outcomeToken,
        ],
    },
    {
        source: "$1 1. e4 *",
        tokens: [{ type: "Nag", value: "$1" }, sanToken("e4"), outcomeToken],
    },
    {
        source: "1. e4 e5 ($1 1... c5) *",
        tokens: [
            sanToken("e4"),
            sanToken("e5"),
            { type: "ParenOpen" },
            { type: "Nag", value: "$1" },
            sanToken("c5"),
            { type: "ParenClose" },
            outcomeToken,
        ],
    },
    {
        source: "1. e4 ({outer} ({inner} 1. c4) 1. d4) *",
        tokens: [
            sanToken("e4"),
            { type: "ParenOpen" },
            commentToken("outer"),
            { type: "ParenOpen" },
            commentToken("inner"),
            sanToken("c4"),
            { type: "ParenClose" },
            sanToken("d4"),
            { type: "ParenClose" },
            outcomeToken,
        ],
    },
];

test.each(isolatedLosses)("reports an isolated loss for $source", async ({ source, tokens }) => {
    mocks.lexPgn.mockResolvedValue(tokens);
    const { losses } = await parsePGNWithLossReport(source);
    expect(losses.length).toBeGreaterThan(0);
});

test("ordinary move NAG and single variation starting comment remain lossless", async () => {
    mocks.lexPgn.mockResolvedValue([
        sanToken("e4"),
        { type: "Nag", value: "$1" },
        sanToken("e5"),
        { type: "ParenOpen" },
        commentToken("Sicilian"),
        sanToken("c5"),
        { type: "ParenClose" },
        outcomeToken,
    ] satisfies Token[]);
    const { tree, losses } = await parsePGNWithLossReport("1. e4 $1 e5 ({Sicilian} 1... c5) *");
    expect(losses).toEqual([]);
    expect(tree.root.children[0].nags).toEqual([1]);
    expect(tree.root.children[0].children[1].startingComment).toBe("Sicilian");
});

test.each(["brace", "semicolon", "root"])(
    "keeps trailing %s comments without loss",
    async (kind) => {
        const moves = kind === "root" ? [] : [sanToken("e4"), sanToken("e5")];
        const source =
            kind === "semicolon"
                ? "1. e4 e5 1-0 ;White won on time"
                : "1. e4 e5 1-0 {White won on time}";
        mocks.lexPgn.mockResolvedValue([
            ...moves,
            { type: "Outcome", value: "1-0" },
            commentToken("White won on time"),
        ]);
        const { tree, losses } = await parsePGNWithLossReport(source);
        expect(losses).toEqual([]);
        const node = kind === "root" ? tree.root : tree.root.children[0].children[0];
        expect(node.comment).toBe("White won on time");
        expect(getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers })).toContain(
            "White won on time",
        );
    },
);

test("moves after an outcome are reported and never added", async () => {
    mocks.lexPgn.mockResolvedValue([sanToken("e4"), outcomeToken, sanToken("d4"), outcomeToken]);
    const { tree, losses } = await parsePGNWithLossReport("1. e4 * 1. d4 *");
    expect(losses.length).toBeGreaterThan(0);
    expect(tree.root.children[0].san).toBe("e4");
    expect(tree.root.children[0].children).toEqual([]);
});

const lossyTokens: { name: string; tokens: Token[] }[] = [
    {
        name: "malformed Nf9",
        tokens: [
            sanToken("e4"),
            sanToken("e5"),
            { type: "Unparsed", value: "Nf9" },
            sanToken("Nc6"),
            sanToken("Bb5"),
        ],
    },
    { name: "illegal Nd5", tokens: [sanToken("e4"), sanToken("e5"), sanToken("Nd5")] },
    {
        name: "illegal variation",
        tokens: [sanToken("e4"), { type: "ParenOpen" }, sanToken("Nd5"), { type: "ParenClose" }],
    },
    { name: "invalid NAG", tokens: [sanToken("e4"), { type: "Nag", value: "$9999" }] },
    {
        name: "variation outcome",
        tokens: [
            sanToken("e4"),
            sanToken("e5"),
            { type: "ParenOpen" },
            sanToken("c5"),
            outcomeToken,
            { type: "ParenClose" },
        ],
    },
    {
        name: "unsafe semicolon comment",
        tokens: [sanToken("e4"), outcomeToken, { type: "Unparsed", value: "use } to close" }],
    },
    ...["[%clk 0:05:00]", "[%eval 0.34]"].flatMap((first) => {
        const second = first.includes("clk") ? "[%clk 0:04:59]" : "[%eval 0.50]";
        return [
            {
                name: first + " across comments",
                tokens: [sanToken("e4"), commentToken(first), outcomeToken, commentToken(second)],
            },
            {
                name: first + " within comment",
                tokens: [sanToken("e4"), commentToken(first + " " + second), outcomeToken],
            },
        ];
    }),
    ...([{ type: "Nag", value: "$1" }, { type: "ParenOpen" }, outcomeToken] satisfies Token[]).map(
        (token) => ({
            name: "after result " + token.type,
            tokens: [sanToken("e4"), outcomeToken, token],
        }),
    ),
];

test.each(lossyTokens)("reports loss for $name", async ({ tokens }) => {
    mocks.lexPgn.mockResolvedValue(tokens);
    expect((await parsePGNWithLossReport("source")).losses.length).toBeGreaterThan(0);
});

test("clean variations, NAGs, comments and verbatim starting commands are lossless", async () => {
    mocks.lexPgn.mockResolvedValue([
        sanToken("e4"),
        { type: "Nag", value: "$1" },
        commentToken("Main line [%clk 0:05:00]"),
        sanToken("e5"),
        { type: "ParenOpen" },
        commentToken("[%clk 0:05:00] [%clk 0:04:59] [%eval 0.34] [%eval 0.50]"),
        sanToken("c5"),
        commentToken("Sicilian [%eval 0.34]"),
        { type: "ParenClose" },
        outcomeToken,
    ] satisfies Token[]);
    const { tree, losses } = await parsePGNWithLossReport("source");
    expect(losses).toEqual([]);
    expect(tree.root.children[0].children[1].startingComment).toContain("[%clk 0:04:59]");
});

vi.mock("@/platform/tauri", () => ({
    cancellationError: () => new Error("cancelled"),
    tauri: { lexPgn: mocks.lexPgn, getOpeningFromFens: mocks.getOpeningFromFens },
}));

function tokens(fen: string, san: string): Token[] {
    return [
        { type: "Header", value: { tag: "FEN", value: fen } },
        { type: "San", value: san },
    ];
}

beforeEach(() => {
    mocks.lexPgn.mockReset();
});

test.each([
    { moves: [], ucis: [], sans: [] },
    { moves: ["invalid", "e2e4"], ucis: [], sans: [] },
    { moves: ["e2e5", "e2e4"], ucis: [], sans: [] },
    {
        moves: ["e2e4", "e7e5", "g1f3"],
        ucis: ["e2e4", "e7e5", "g1f3"],
        sans: ["e4", "e5", "Nf3"],
    },
    {
        moves: ["e2e4", "e7e5", "e2e3", "g1f3"],
        ucis: ["e2e4", "e7e5"],
        sans: ["e4", "e5"],
    },
    { moves: ["e2e4", "invalid", "e7e5"], ucis: ["e2e4"], sans: ["e4"] },
])("replayUciMoves keeps only the legal prefix of $moves", ({ moves, ucis, sans }) => {
    const [pos] = positionFromFen(INITIAL_FEN);
    if (!pos) throw new Error("Expected a valid initial position");
    const expected = pos.clone();
    for (const uci of ucis) expected.play(parseUci(uci)!);

    expect(replayUciMoves(pos, moves)).toEqual({ uciMoves: ucis, sanMoves: sans });
    expect(makeFen(pos.toSetup())).toBe(makeFen(expected.toSetup()));
});

test.each([
    {
        fen: "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1",
        move: "e1g1",
        uci: "e1h1",
        san: "O-O",
    },
    {
        fen: "4k3/8/8/8/8/8/8/1R1K1R2 w KQ - 0 1",
        move: "d1b1",
        uci: "d1b1",
        san: "O-O-O",
    },
    {
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23",
        move: "e7e5",
        uci: "e7e5",
        san: "e5",
    },
    { fen: "7k/P7/8/8/8/8/8/4K3 w - - 0 1", move: "a7a8q", uci: "a7a8q", san: "a8=Q+" },
    { fen: "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 8", move: "e5d6", uci: "e5d6", san: "exd6" },
])("replayUciMoves normalizes $move from its supplied position", ({ fen, move, uci, san }) => {
    const [pos] = positionFromFen(fen);
    if (!pos) throw new Error("Expected a valid fixture position");

    expect(replayUciMoves(pos, [move])).toEqual({ uciMoves: [uci], sanMoves: [san] });
});

test.each(
    (["header", "override"] as const).flatMap((source) =>
        ["KQkq e3", "HAha -"].map((rightsAndEp) => ({ source, rightsAndEp })),
    ),
)(
    "renderer PGN $source preserves raw $rightsAndEp while indexing its legal repetition",
    async ({ source, rightsAndEp }) => {
        const board = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b";
        const fen = `${board} ${rightsAndEp} 0 1`;
        mocks.lexPgn.mockResolvedValueOnce([
            {
                type: "Header",
                value: { tag: "FEN", value: source === "header" ? fen : INITIAL_FEN },
            },
            ...["Nf6", "Nf3", "Ng8", "Ng1"].map((value): Token => ({ type: "San", value })),
        ] satisfies Token[]);
        const tree = await parsePGN(
            "ignored by mocked lexer",
            source === "override" ? fen : undefined,
        );
        expect(tree.root.fen).toBe(fen);
        expect(tree.headers.fen).toBe(fen);
        const repeated = getNodeAtPath(tree.root, [0, 0, 0, 0]);
        expect(repeated.fen).toBe(`${board} KQkq - 4 3`);
        expect(repeated.halfMoves).toBe(5);
        expect(
            getMemoizedBoardStateMap(tree.root)[getBoardState(repeated.fen)].map(
                ({ path }) => path,
            ),
        ).toEqual([[], [0, 0, 0, 0]]);
    },
);

test.each([
    {
        name: "initial three-square pawn advance",
        fen: INITIAL_FEN,
        illegal: "e2e5",
        legal: "e2e4",
        san: "e4",
    },
    { name: "wrong side", fen: INITIAL_FEN, illegal: "e7e5", legal: "g1f3", san: "Nf3" },
    {
        name: "exposed king",
        fen: "k3r3/8/8/8/8/8/4R3/4K3 w - - 0 1",
        illegal: "e2f2",
        legal: "e2e3",
        san: "Re3",
    },
    {
        name: "custom Black target",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23",
        illegal: "e2e4",
        legal: "e7e5",
        san: "e5",
    },
])("parsePGN ends the line at illegal UCI: $name", async ({ fen, illegal, legal, san }) => {
    mocks.lexPgn.mockResolvedValueOnce(tokens(fen, illegal));
    const rejected = await parsePGN(`1. ${illegal} *`);
    expect(rejected.root.fen).toBe(fen);
    expect(rejected.root.children).toEqual([]);
    expect(rejected.position).toEqual([]);

    mocks.lexPgn.mockResolvedValueOnce([
        ...tokens(fen, illegal),
        { type: "San", value: "not-a-move" },
        { type: "San", value: legal },
    ] satisfies Token[]);
    const ended = await parsePGN(`1. ${illegal} not-a-move ${legal} *`);
    expect(ended.root.children).toEqual([]);

    mocks.lexPgn.mockResolvedValueOnce(tokens(fen, legal));
    const accepted = await parsePGN(`1. ${legal} *`);
    expect(accepted.root.children).toHaveLength(1);
    expect(accepted.root.children[0]).toMatchObject({
        san,
        move: parseUci(legal),
        halfMoves: rejected.root.halfMoves + 1,
        children: [],
    });
});

test("parsePGN tests UCI legality at the evolving target rather than the initial root", async () => {
    mocks.lexPgn.mockResolvedValueOnce([
        { type: "San", value: "e2e4" },
        { type: "San", value: "e7e5" },
        { type: "San", value: "e2e4" },
        { type: "San", value: "g1f3" },
    ] satisfies Token[]);
    const tree = await parsePGN("1. e2e4 e7e5 2. e2e4 g1f3 *");
    const first = tree.root.children[0];
    expect(first.san).toBe("e4");
    expect(first.children).toHaveLength(1);
    expect(first.children[0]).toMatchObject({ san: "e5", halfMoves: 2, children: [] });
    expect(first.children[0].fen).toBe(
        "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
    );
});

test("parsePGN normalizes FEN headers to match the root", async () => {
    const customFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23";
    for (const { value, expected } of [
        { value: "", expected: INITIAL_FEN },
        { value: "   ", expected: INITIAL_FEN },
        { value: ` ${customFen} `, expected: customFen },
        { value: undefined, expected: INITIAL_FEN },
    ]) {
        mocks.lexPgn.mockResolvedValueOnce(
            value === undefined
                ? []
                : ([{ type: "Header", value: { tag: "FEN", value } }] satisfies Token[]),
        );
        const tree = await parsePGN("ignored by mocked lexer");
        expect(tree.headers.fen).toBe(tree.root.fen);
        expect(tree.headers.fen).toBe(expected);
        expect(tree.root.fen).toBe(expected);
    }

    mocks.lexPgn.mockResolvedValueOnce([{ type: "Header", value: { tag: "FEN", value: "" } }]);
    const emptyTree = await parsePGN("ignored by mocked lexer");
    expect(
        getPGN(emptyTree.root, {
            headers: emptyTree.headers,
            glyphs: false,
            comments: false,
            variations: false,
            extraMarkups: false,
        }),
    ).not.toContain('[FEN ""]');
});

test("parsePGN initialFen override governs legality instead of a conflicting FEN header", async () => {
    const blackFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23";
    mocks.lexPgn.mockResolvedValueOnce(tokens(INITIAL_FEN, "e2e4"));
    expect((await parsePGN("1. e2e4 *", blackFen)).root.children).toEqual([]);

    mocks.lexPgn.mockResolvedValueOnce(tokens(INITIAL_FEN, "e7e5"));
    const tree = await parsePGN("1. e7e5 *", blackFen);
    expect(tree.root.fen).toBe(blackFen);
    expect(tree.headers.fen).toBe(blackFen);
    expect(tree.headers.fen).toBe(tree.root.fen);
    expect(tree.root.children).toHaveLength(1);
    expect(tree.root.children[0]).toMatchObject({ san: "e5", halfMoves: 46, children: [] });
});

test("parsePGN drops an impossible en-passant square from the FEN tag (f-20261115-25)", async () => {
    const tagged = "4k3/8/8/8/4P3/8/8/4K3 b - e6 0 1";
    const installed = "4k3/8/8/8/4P3/8/8/4K3 b - - 0 1";
    mocks.lexPgn.mockResolvedValueOnce([
        { type: "Header", value: { tag: "FEN", value: tagged } },
        { type: "San", value: "Kd7" },
    ] satisfies Token[]);

    const tree = await parsePGN(`[FEN "${tagged}"]\n\n1... Kd7 *`);

    expect(tree.root.fen).toBe(installed);
    expect(tree.headers.fen).toBe(installed);
    expect(tree.root.children[0].san).toBe("Kd7");
    expect(getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers })).toContain(
        `[FEN "${installed}"]`,
    );
});

test("parsePGN initialFen override works without a FEN header", async () => {
    const blackFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23";
    mocks.lexPgn.mockResolvedValueOnce([{ type: "San", value: "e7e5" }] satisfies Token[]);

    const tree = await parsePGN("1. e7e5 *", blackFen);

    expect(tree.root.fen).toBe(blackFen);
    expect(tree.headers.fen).toBe(blackFen);
    expect(tree.root.children[0].san).toBe("e5");
});

test.each([
    {
        name: "SAN",
        fen: INITIAL_FEN,
        value: "e4",
        san: "e4",
        after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    },
    {
        name: "UCI",
        fen: INITIAL_FEN,
        value: "e2e4",
        san: "e4",
        after: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
    },
    {
        name: "SAN castling",
        fen: "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1",
        value: "O-O",
        san: "O-O",
        after: "4k3/8/8/8/8/8/8/R4RK1 b - - 1 1",
    },
    {
        name: "UCI king-destination castling",
        fen: "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1",
        value: "e1g1",
        san: "O-O",
        after: "4k3/8/8/8/8/8/8/R4RK1 b - - 1 1",
    },
    {
        name: "UCI king-to-rook castling",
        fen: "4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1",
        value: "e1a1",
        san: "O-O-O",
        after: "4k3/8/8/8/8/8/8/2KR3R b - - 1 1",
    },
    {
        name: "Chess960 kingside castling",
        fen: "4k3/8/8/8/8/8/8/1R1K1R2 w KQ - 0 1",
        value: "d1f1",
        san: "O-O",
        after: "4k3/8/8/8/8/8/8/1R3RK1 b - - 1 1",
    },
    {
        name: "Chess960 queenside castling",
        fen: "4k3/8/8/8/8/8/8/1R1K1R2 w KQ - 0 1",
        value: "d1b1",
        san: "O-O-O",
        after: "4k3/8/8/8/8/8/8/2KR1R2 b - - 1 1",
    },
    {
        name: "promotion",
        fen: "7k/P7/8/8/8/8/8/4K3 w - - 0 1",
        value: "a7a8q",
        san: "a8=Q+",
        after: "Q6k/8/8/8/8/8/8/4K3 b - - 0 1",
    },
    {
        name: "SAN underpromotion",
        fen: "7k/P7/8/8/8/8/8/4K3 w - - 0 1",
        value: "a8=N",
        san: "a8=N",
        after: "N6k/8/8/8/8/8/8/4K3 b - - 0 1",
    },
])("parsePGN preserves legal $name", async ({ fen, value, san, after }) => {
    // The renderer receives source-square notation as San tokens from the native lexer.
    mocks.lexPgn.mockResolvedValueOnce(tokens(fen, value));
    const tree = await parsePGN(value);
    expect(tree.root.children).toHaveLength(1);
    expect(tree.root.children[0]).toMatchObject({ san, fen: after, children: [] });
});

test("parsePGN applies legality independently inside SAN/UCI variations", async () => {
    mocks.lexPgn.mockResolvedValueOnce([
        { type: "San", value: "e4" },
        { type: "ParenOpen" },
        { type: "San", value: "d2d4" },
        { type: "San", value: "d5" },
        { type: "San", value: "e2e5" },
        { type: "San", value: "c4" },
        { type: "ParenClose" },
        { type: "San", value: "e7e5" },
    ] satisfies Token[]);
    const tree = await parsePGN("1. e4 (1. d2d4 d5 2. e2e5 c4) e7e5 *");
    expect(tree.root.children.map((node) => node.san)).toEqual(["e4", "d4"]);
    expect(tree.root.children[0].children.map((node) => node.san)).toEqual(["e5"]);
    expect(tree.root.children[1].children.map((node) => node.san)).toEqual(["d5"]);
    expect(tree.root.children[1].children[0].fen).toBe(
        "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2",
    );
    expect(tree.root.children[1].children[0].children).toEqual([]);
});

test("lossless NAG round trip preserves every code and multiplicity", async () => {
    const pgn =
        "1. e4 $8 $8 c6 $11 2. d4 $1 $2 d5 $14 $1 3. Nc3 $220 dxe4 $6 $146 4. Nxe4 $0 Bf5 $255";
    // Token shapes are pinned by Rust's lexer::tests::test_lex_pgn_sync_lossless_nags.
    mocks.lexPgn.mockImplementation(async (source: string) => {
        const result: Token[] = [];
        for (const word of source.split(/\s+/)) {
            if (word.startsWith("$")) result.push({ type: "Nag", value: word });
            else if (/^[a-zA-Z]/.test(word)) {
                const suffix = word.match(/[!?]+$/)?.[0];
                result.push({ type: "San", value: suffix ? word.slice(0, -suffix.length) : word });
                if (suffix)
                    result.push({
                        type: "Nag",
                        value: `$${ANNOTATION_INFO[suffix as Annotation].nag}`,
                    });
            }
        }
        return result;
    });
    const parsed = await parsePGN(pgn);
    const codes = (root: TreeNode) =>
        [...treeIteratorMainLine(root)].slice(1).map(({ node }) => node.nags);
    const expected = [[8, 8], [11], [1, 2], [14, 1], [220], [6, 146], [0], [255]];
    expect(codes(parsed.root)).toEqual(expected);
    const written = getPGN(parsed.root, {
        headers: null,
        glyphs: true,
        comments: true,
        variations: true,
        extraMarkups: true,
    });
    for (const text of [
        "e4 $8 $8",
        "c6 $11",
        "d4! $2",
        "d5! $14",
        "Nc3 $220",
        "dxe4?! $146",
        "Nxe4 $0",
        "Bf5 $255",
    ]) {
        expect(written).toContain(text);
    }
    for (const text of ["d4!?", "$7", "$10"]) expect(written).not.toContain(text);
    expect(codes(parsed.root)).toEqual(expected);
    const reparsed = await parsePGN(written);
    expect(codes(reparsed.root)).toEqual(expected.map((nags) => [...nags].sort((a, b) => a - b)));
    expect(
        getPGN(parsed.root, {
            headers: null,
            glyphs: false,
            comments: false,
            variations: false,
            extraMarkups: false,
        }),
    ).not.toMatch(/\$|[!?]/);
    expect(mocks.lexPgn).toHaveBeenCalledWith(pgn, undefined);
});

test("NAG parser ignores malformed and out-of-range tokens", async () => {
    mocks.lexPgn.mockResolvedValueOnce([
        { type: "San", value: "e4" },
        ...["$256", "$-1", "$1.5", "$", "$1junk", "1", "$NaN", "$0", "$255"].map(
            (value): Token => ({ type: "Nag", value }),
        ),
    ]);
    expect((await parsePGN("tokens from native lexer")).root.children[0].nags).toEqual([0, 255]);
});

test.each([
    [[8], ["□"]],
    [[11], ["="]],
    [
        [14, 8],
        ["□", "⩲"],
    ],
    [[8, 8], ["□"]],
    [[7, 8], ["□"]],
    [[10, 11], ["="]],
    [[220], []],
    [[220, 1], ["!"]],
])("NAG display projection %j yields %j", (nags, glyphs) => {
    expect(nagGlyphs(nags as number[])).toEqual(glyphs);
});

test.each([
    [[], ""],
    [["!"], "!"],
    [["!?"], "!?"],
    [["!", "?"], "! ?"],
    [["!", "!!"], "! !!"],
    [["?", "??"], "? ??"],
    [["=", "∞"], "= ∞"],
])("formatNagGlyphs %j is %j", (glyphs, text) => {
    expect(formatNagGlyphs(glyphs as Annotation[])).toBe(text);
});

test("game stats count every basic NAG including duplicates", () => {
    const root = defaultTree().root;
    let parent = root;
    for (const nags of [[1, 1, 220], [2], [6, 8], []]) {
        parent = addMainlineMove(parent, "move");
        parent.nags = nags;
    }
    const stats = getGameStats(root);
    expect(stats.white.annotations).toEqual({ "!": 2, "?!": 1, "?": 0, "??": 0, "!!": 0, "!?": 0 });
    expect(stats.black.annotations).toEqual({ "!": 0, "?!": 0, "?": 1, "??": 0, "!!": 0, "!?": 0 });
});

function cpScore(value: number) {
    return { value: { type: "cp" as const, value }, wdl: null };
}

test("game stats charge each side against its parent's score", () => {
    const root = defaultTree().root;
    root.score = cpScore(20);
    const ply1 = addMainlineMove(root, "e4");
    ply1.score = cpScore(25);
    const ply2 = addMainlineMove(ply1, "e5");
    ply2.score = cpScore(30);
    const ply3 = addMainlineMove(ply2, "Nf3");
    ply3.score = cpScore(-300);
    const ply4 = addMainlineMove(ply3, "Nc6");
    ply4.score = cpScore(30);

    const stats = getGameStats(root);
    expect(stats.white.acpl).toBe(165);
    expect(stats.black.acpl).toBe(167.5);
});

test("game stats read the saved evaluation, never the live engine score", () => {
    const root = defaultTree().root;
    root.score = cpScore(20);
    const ply1 = addMainlineMove(root, "e4");
    ply1.score = cpScore(25);
    expect(getGameStats(root).white.acpl).toBe(0);

    ply1.engineScore = cpScore(-300);
    root.engineScore = cpScore(900);
    expect(getGameStats(root).white.acpl).toBe(0);
    expect(getGameStats(root).white.accuracy).toBe(100);
});

test("game stats skip a ply whose parent is unscored and do not span it", () => {
    const root = defaultTree().root;
    root.score = cpScore(20);
    const ply1 = addMainlineMove(root, "e4");
    ply1.score = cpScore(25);
    const ply2 = addMainlineMove(ply1, "e5");
    ply2.score = cpScore(30);
    const ply3 = addMainlineMove(ply2, "Nf3");
    const ply4 = addMainlineMove(ply3, "Nc6");
    ply4.score = cpScore(30);

    const stats = getGameStats(root);
    expect(stats.white.acpl).toBe(0);
    expect(stats.black.acpl).toBe(5);
    expect(stats.white.accuracy).toBe(100);
    // One scored move: the harmonic and the weighted mean are the same value.
    expect(stats.black.accuracy).toBeCloseTo(98.95824, 5);
});

test("game stats do not invent a baseline for an unscored set-up root", () => {
    const fen = "4k3/8/8/8/8/8/8/4K2R w K - 0 1";
    const root = defaultTree(fen).root;
    expect(root.fen).not.toBe(INITIAL_FEN);
    let node = root;
    for (let i = 0; i < 4; i++) {
        node = addMainlineMove(node, `move-${i}`);
        node.score = cpScore(-300);
    }

    const unscoredRoot = getGameStats(root);
    expect(unscoredRoot.white.acpl).toBe(0);
    expect(unscoredRoot.black.acpl).toBe(0);

    root.score = cpScore(-300);
    const scoredRoot = getGameStats(root);
    expect(scoredRoot.white.acpl).toBe(0);
    expect(scoredRoot.black.acpl).toBe(0);
});

test("game stats still charge ply 1 of a standard start against INITIAL_SCORE", () => {
    const root = defaultTree().root;
    const ply1 = addMainlineMove(root, "e4");
    ply1.score = cpScore(-300);
    const ply2 = addMainlineMove(ply1, "e5");
    ply2.score = cpScore(-300);

    const stats = getGameStats(root);
    expect(stats.white.acpl).toBe(315);
    expect(stats.black.acpl).toBe(0);
    expect(stats.white.accuracy).toBeCloseTo(30.38523, 5);
    expect(stats.black.accuracy).toBe(100);
});

test("game stats of a one-move game leave the side without a move empty", () => {
    const root = defaultTree().root;
    const ply1 = addMainlineMove(root, "e4");
    ply1.score = cpScore(20);
    const stats = getGameStats(root);
    expect(stats.white.accuracy).not.toBeNull();
    expect(stats.white.acpl).toBe(0);
    expect(stats.black).toEqual({
        accuracy: null,
        acpl: null,
        annotations: { "??": 0, "?": 0, "?!": 0, "!!": 0, "!": 0, "!?": 0 },
    });
    expect(getGameStats(defaultTree().root).white.accuracy).toBeNull();
});

test("game accuracy is the mean of the harmonic and the volatility-weighted mean", () => {
    // Six moves (s = clamp(floor(6 / 10), 2, 8) = 2), White-relative scores after each move:
    // root 0, 0, +4.00, +4.00, +4.00, −1.00, −1.00. White plays moves 1, 3 and 5.
    const root = defaultTree().root;
    root.score = cpScore(0);
    let node = root;
    for (const value of [0, 400, 400, 400, -100, -100]) {
        node = addMainlineMove(node, "move");
        node.score = cpScore(value);
    }
    // Per-move accuracy (existing formula): move 1 0→0 is 100, move 3 +4→+4 is 100, move 5
    // +4→−1 is 103.1668·e^(−0.04354·(81.2207−40.8288)) − 2.1669 = 15.5602.
    // Weights, s = 2: the standard deviation of the win chances of positions k−1 and k, i.e.
    // half their difference, clamped to [0.5, 12]: move 1 0 → 0.5, move 3 0 → 0.5, move 5
    // (81.2207 − 40.8288) / 2 = 20.20 → 12.
    // Harmonic: 3 / (1/100 + 1/100 + 1/15.5602) = 35.6014.
    // Weighted: (100·0.5 + 100·0.5 + 15.5602·12) / 13 = 22.0556.
    // Game accuracy: (35.6014 + 22.0556) / 2 = 28.8285.
    const stats = getGameStats(root);
    expect(stats.white.accuracy).toBeCloseTo(28.8285, 3);
    expect(Math.abs((stats.white.accuracy ?? 0) - 35.6014)).toBeGreaterThan(5);
});

test("the first moves of a game share its opening volatility window", () => {
    // Thirty moves (s = clamp(floor(30 / 10), 2, 8) = 3). White-relative: root +4.00, then −1.00
    // after every move, so only White's move 1 loses (accuracy 15.5602, as above).
    const root = defaultTree().root;
    root.score = cpScore(400);
    let node = root;
    for (let move = 0; move < 30; move++) {
        node = addMainlineMove(node, "move");
        node.score = cpScore(-100);
    }
    // Moves 1 and 2 use the first window, positions 0..2: win chances 81.2207, 40.8288,
    // 40.8288, standard deviation 19.04 → 12. Every later window is flat → 0.5.
    // White's 15 moves: move 1 at 15.5602 (weight 12), 14 at 100 (weight 0.5).
    // Harmonic: 15 / (14/100 + 1/15.5602) = 73.4336.
    // Weighted: (15.5602·12 + 100·0.5·14) / 19 = 46.6696.
    // Game accuracy: (73.4336 + 46.6696) / 2 = 60.0516.
    expect(getGameStats(root).white.accuracy).toBeCloseTo(60.0516, 3);
});

test("game stats count scored mainline positions including root", () => {
    const root = defaultTree().root;
    root.score = cpScore(20);
    const ply1 = addMainlineMove(root, "e4");
    ply1.score = cpScore(15);
    const ply2 = addMainlineMove(ply1, "f6");
    ply2.score = cpScore(120);
    ply2.nags = [6];
    const ply3 = addMainlineMove(ply2, "d4");
    ply3.score = cpScore(110);
    const ply4 = addMainlineMove(ply3, "g5");
    ply4.score = cpScore(900);
    ply4.nags = [4, 146];
    // A variation's marks are not counted on the main line.
    const side = addMainlineMove(ply3, "e5");
    side.nags = [4];
    side.reportLine = true;

    const stats = getGameStats(root);
    expect(stats.scoredPositions).toBe(5);
    expect(stats.black.annotations["?!"]).toBe(1);
    expect(stats.black.annotations["??"]).toBe(1);
    expect(getGameStats(defaultTree().root).scoredPositions).toBe(0);
});

test("getGameStats computes per-phase accuracy and returns null for phases without scored moves", () => {
    // 1. Game that stays in the opening (short mainline from INITIAL_FEN):
    // middlegame and endgame are never reached -> null.
    const openingOnly = defaultTree().root;
    openingOnly.score = cpScore(15);
    const p1 = addMainlineMove(openingOnly, "e4");
    p1.score = cpScore(15);
    const p2 = addMainlineMove(p1, "e5");
    p2.score = cpScore(-200);
    const openStats = getGameStats(openingOnly);
    expect(openStats.phases).toEqual({ middlegamePly: null, endgamePly: null });
    expect(openStats.phaseAccuracy.white.opening).toBe(openStats.white.accuracy);
    expect(openStats.phaseAccuracy.black.opening).toBe(openStats.black.accuracy);
    expect(openStats.phaseAccuracy.white.middlegame).toBeNull();
    expect(openStats.phaseAccuracy.white.endgame).toBeNull();
    expect(openStats.phaseAccuracy.black.middlegame).toBeNull();
    expect(openStats.phaseAccuracy.black.endgame).toBeNull();

    // 2. Game that crosses opening -> middlegame -> endgame via real board positions:
    // Root: standard position (opening, ply 0).
    // Ply 1 (White): still opening.
    // Ply 2 (Black): sparse backrank / <= 10 majors+minors -> enters middlegame at ply 2.
    // Ply 3 (White): middlegame move (blunder).
    // Ply 4 (Black): <= 6 majors+minors -> enters endgame at ply 4 (Black scored, White has no endgame move).
    const midOnlyFen = "r2qkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/R2QKB1R w KQkq - 0 10"; // 10 majors+minors (> 6, <= 10 -> middlegame, not endgame)
    const endFen = "4k3/pppppppp/8/8/8/8/PPPPPPPP/4K3 w - - 0 20"; // 0 majors+minors (<= 6 -> endgame)
    const phased = defaultTree().root;
    phased.score = cpScore(0);
    const m1 = createNode({
        fen: "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 1,
    });
    m1.score = cpScore(0);
    const m2 = createNode({
        fen: midOnlyFen,
        move: parseUci("e7e5")!,
        san: "e5",
        halfMoves: 2,
    });
    m2.score = cpScore(0);
    const m3 = createNode({
        fen: midOnlyFen,
        move: parseUci("a2a3")!,
        san: "a3",
        halfMoves: 3,
    });
    m3.score = cpScore(-400);
    const m4 = createNode({
        fen: endFen,
        move: parseUci("a7a6")!,
        san: "a6",
        halfMoves: 4,
    });
    m4.score = cpScore(-400);
    phased.children = [m1];
    m1.children = [m2];
    m2.children = [m3];
    m3.children = [m4];

    const phasedStats = getGameStats(phased);
    expect(phasedStats.phases).toEqual({ middlegamePly: 2, endgamePly: 4 });
    // White: ply 1 (opening, 0->0 = 100), ply 3 (middlegame, 0->-400 < 50), no endgame move -> null.
    expect(phasedStats.phaseAccuracy.white.opening).toBe(100);
    expect(phasedStats.phaseAccuracy.white.middlegame).toBeLessThan(50);
    expect(phasedStats.phaseAccuracy.white.endgame).toBeNull();
    // Black: no opening move -> null, ply 2 (middlegame, 0->0 = 100), ply 4 (endgame, -400->-400 = 100).
    expect(phasedStats.phaseAccuracy.black.opening).toBeNull();
    expect(phasedStats.phaseAccuracy.black.middlegame).toBe(100);
    expect(phasedStats.phaseAccuracy.black.endgame).toBe(100);
});

function addMainlineMove(parent: TreeNode, san: string): TreeNode {
    const child = createNode({
        fen: parent.fen,
        move: parseUci("e2e4")!,
        san,
        halfMoves: parent.halfMoves + 1,
    });
    parent.children.push(child);
    return child;
}

test.each([
    { plies: 0, expected: [] },
    { plies: 1, expected: [0] },
    { plies: 3, expected: [0, 0, 0] },
])("last mainline position resolves the leaf after $plies plies", ({ plies, expected }) => {
    const root = defaultTree().root;
    let node = root;
    for (let i = 0; i < plies; i++) {
        node = addMainlineMove(node, `move-${i}`);
    }

    expect(getLastMainlinePosition(root)).toEqual(expected);
});

test("PGN renders each basic and non-basic annotation once", () => {
    const root = defaultTree().root;
    const move = createNode({
        fen: INITIAL_FEN,
        move: parseUci("e2e4")!,
        san: "e4",
        halfMoves: 1,
    });
    move.nags = [1, 4, 13];
    root.children.push(move);

    expect(
        getPGN(root, {
            headers: null,
            glyphs: true,
            comments: false,
            variations: false,
            extraMarkups: false,
        }),
    ).toBe("1. e4! $4 $13");
});

test("NAGs are consistent", () => {
    for (const k of Object.keys(ANNOTATION_INFO)) {
        if (k === "") continue;
        const nag = ANNOTATION_INFO[k as Annotation].nag!;
        expect(NAG_INFO.get(nag)).toBe(k);
    }
});

test("Start headers accept only bounded existing nonnegative paths", () => {
    const tree = defaultTree();
    tree.root.children.push({ ...tree.root, children: [] });
    expect(parseStartHeader([0], tree.root)).toEqual([0]);
    expect(parseStartHeader([-1], tree.root)).toEqual([]);
    expect(parseStartHeader([1], tree.root)).toEqual([]);
    expect(parseStartHeader("[0]", tree.root)).toEqual([]);
    expect(parseStartHeader(Array(513).fill(0), tree.root)).toEqual([]);
});

test("Start headers reject unresolvable nested paths without returning their valid prefix", () => {
    const root = defaultTree().root;
    root.children.push({ ...root, children: [] });

    expect(parseStartHeader([0, 0], root)).toEqual([]);
    expect(parseStartHeader([0, 1.5], root)).toEqual([]);
});

test("Start headers accept nested paths and enforce the bound on a deep enough tree", () => {
    const root = defaultTree().root;
    const first: TreeNode = { ...root, children: [] };
    first.children.push({ ...first, children: [] }, { ...first, children: [] });
    root.children.push(first);
    expect(parseStartHeader([0, 1], root)).toEqual([0, 1]);

    const deepRoot = defaultTree().root;
    let node = deepRoot;
    for (let depth = 0; depth < 513; depth += 1) {
        const childNode: TreeNode = { ...node, children: [] };
        node.children.push(childNode);
        node = childNode;
    }

    const maximumPath = Array(512).fill(0);
    expect(parseStartHeader(maximumPath, deepRoot)).toEqual(maximumPath);
    expect(parseStartHeader(Array(513).fill(0), deepRoot)).toEqual([]);
});

test.each([
    {
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 23",
        san: "e4",
        halfMoves: 45,
        notation: "23. e4",
    },
    {
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23",
        san: "e5",
        halfMoves: 46,
        notation: "23... e5",
    },
])(
    "custom $notation starts retain absolute numbering through parse and PGN output",
    async (entry) => {
        mocks.lexPgn.mockResolvedValueOnce(tokens(entry.fen, entry.san));

        const tree = await parsePGN("ignored by mocked lexer");

        expect(tree.root.children[0].halfMoves).toBe(entry.halfMoves);
        expect(
            getPGN(tree.root, {
                headers: null,
                glyphs: false,
                comments: false,
                variations: false,
                extraMarkups: false,
            }),
        ).toContain(entry.notation);
    },
);

test.each([
    { start: "[0,5]", expected: [] },
    { start: "[0,0]", expected: [0, 0] },
])("an imported Start header $start is stored only as the path that resolves", async (entry) => {
    mocks.lexPgn.mockResolvedValueOnce([
        { type: "Header", value: { tag: "Start", value: entry.start } },
        { type: "San", value: "e4" },
        { type: "San", value: "e5" },
    ]);

    const tree = await parsePGN("ignored by mocked lexer");

    expect(tree.headers.start).toEqual(entry.expected);
    expect(tree.position).toEqual(entry.expected);
});

const ALL_MARKUPS = { glyphs: true, comments: true, variations: true, extraMarkups: true };

test("PGN comment safety: move prose survives a closing brace", () => {
    const root = defaultTree().root;
    const move = addMainlineMove(root, "e4");
    move.comment = "watch } this";

    const written = getPGN(root, { ...ALL_MARKUPS, headers: null });
    expect(written).toContain("{watch  this}");
    const recovered = parsePgn(written)[0].moves.children[0].data.comments?.join(" ");
    expect(recovered).toContain("watch");
    expect(recovered).toContain("this");
});

test("PGN comment safety: variation starting prose survives a closing brace", () => {
    const root = defaultTree().root;
    addMainlineMove(root, "e4");
    const variation = addMainlineMove(root, "d4");
    variation.startingComment = "lead } cut";

    const written = getPGN(root, { ...ALL_MARKUPS, headers: null });
    expect(written).toContain("{lead  cut}");
    const recovered = parsePgn(written)[0].moves.children[1].data.startingComments?.join(" ");
    expect(recovered).toContain("lead");
    expect(recovered).toContain("cut");
});

test("PGN comment safety: opaque commands cannot close the comment body", () => {
    const root = defaultTree().root;
    const move = addMainlineMove(root, "e4");
    move.commands = "[%opaque watch } this]";
    move.comment = "tail";

    const written = getPGN(root, { ...ALL_MARKUPS, headers: null });
    expect(written).toBe("1. e4 {[%opaque watch  this] tail}");
    expect(written.match(/\}/g)).toHaveLength(1);
    expect(parsePgn(written)[0].moves.children[0].data.comments).toEqual([
        "[%opaque watch  this] tail",
    ]);
});

async function parseTokens(value: Token[]) {
    mocks.lexPgn.mockResolvedValueOnce(value);
    return await parsePGN("ignored by the mocked lexer");
}

function comment(value: string): Token {
    return { type: "Comment", value };
}

function san(value: string): Token {
    return { type: "San", value };
}

const LEADING_VARIATIONS = [
    {
        name: "standard White start",
        fen: INITIAL_FEN,
        first: "d4",
        reply: "d5",
        later: "e4",
        pgn: "({Variation lead} 1. d4 $1 {[%clk 0:00:05] Variation body} d5 $2) e4 *",
        plies: [1, 2, 1],
        fens: [
            "rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1",
            "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2",
            "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1",
        ],
        notation: "1. d4! (1. e4) d5?",
        line: "1. d4! d5?",
        laterLine: "1. e4",
        firstColour: "white" as const,
        replyColour: "black" as const,
    },
    {
        name: "custom Black fullmove 23 start",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23",
        first: "d5",
        reply: "d4",
        later: "e5",
        pgn: "({Variation lead} 23... d5 $1 {[%clk 0:00:05] Variation body} 24. d4 $2) e5 *",
        plies: [46, 47, 46],
        fens: [
            "rnbqkbnr/ppp1pppp/8/3p4/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 24",
            "rnbqkbnr/ppp1pppp/8/3p4/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 24",
            "rnbqkbnr/pppp1ppp/8/4p3/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 24",
        ],
        notation: "23... d5! (23... e5) 24. d4?",
        line: "23... d5! 24. d4?",
        laterLine: "23... e5",
        firstColour: "black" as const,
        replyColour: "white" as const,
    },
];

async function parseLeadingVariation(entry: (typeof LEADING_VARIATIONS)[number]) {
    mocks.lexPgn.mockResolvedValueOnce([
        { type: "Header", value: { tag: "FEN", value: entry.fen } },
        { type: "ParenOpen" },
        comment("Variation lead"),
        san(entry.first),
        { type: "Nag", value: "$1" },
        comment("[%clk 0:00:05] Variation body"),
        san(entry.reply),
        { type: "Nag", value: "$2" },
        { type: "ParenClose" },
        san(entry.later),
        { type: "Outcome", value: "*" },
    ] satisfies Token[]);
    return await parsePGN(`[FEN "${entry.fen}"]\n\n${entry.pgn}`);
}

function expectPlyAndFenTurn(node: TreeNode, ply: number) {
    expect(parseFen(node.fen).unwrap()).toMatchObject({
        turn: ply % 2 === 0 ? "white" : "black",
        fullmoves: Math.floor(ply / 2) + 1,
    });
    expect(node.halfMoves).toBe(ply);
}

function normalizePgnSpacing(pgn: string) {
    return pgn.replace(/\s+/g, " ").replace(/\s+\)/g, ")").trim();
}

function setupPgnPrefix(fen: string) {
    return fen === INITIAL_FEN ? "" : `[SetUp "1"] [FEN "${fen}"] `;
}

const PARITY_EXPORT = {
    headers: null,
    glyphs: true,
    comments: false,
    variations: true,
    extraMarkups: false,
};

test.each(LEADING_VARIATIONS)(
    "variation before the first move keeps variation counters consistent with legal FENs at $name",
    async (entry) => {
        const { root } = await parseLeadingVariation(entry);
        expect(root.fen).toBe(entry.fen);
        expect(root.children.map((node) => node.san)).toEqual([entry.first, entry.later]);
        const first = root.children[0];
        expect(first.children.map((node) => node.san)).toEqual([entry.reply]);
        const nodes = [first, first.children[0], root.children[1]];
        expect(nodes.map((node) => node.fen)).toEqual(entry.fens);
        nodes.forEach((node, index) => expectPlyAndFenTurn(node, entry.plies[index]));
        expect(first).toMatchObject({
            startingComment: "Variation lead",
            comment: "Variation body",
            clock: 5,
            nags: [1],
        });
        expect(first.children[0].nags).toEqual([2]);
    },
);

test.each(LEADING_VARIATIONS)(
    "variation before the first move exports correct variation move numbers and parity at $name",
    async (entry) => {
        const { root } = await parseLeadingVariation(entry);
        const prefix = setupPgnPrefix(entry.fen);
        expect(normalizePgnSpacing(getPGN(root, PARITY_EXPORT))).toBe(prefix + entry.notation);
        expect(normalizePgnSpacing(getPGN(root, { ...PARITY_EXPORT, path: [0, 0] }))).toBe(
            prefix + entry.line,
        );
        expect(normalizePgnSpacing(getPGN(root, { ...PARITY_EXPORT, path: [1] }))).toBe(
            prefix + entry.laterLine,
        );
    },
);

test.each(LEADING_VARIATIONS)(
    "variation before the first move retains annotation colours at $name",
    async (entry) => {
        const { root } = await parseLeadingVariation(entry);
        const stats = getGameStats(root);
        expect(stats[entry.firstColour].annotations["!"]).toBe(1);
        expect(stats[entry.replyColour].annotations["?"]).toBe(1);
        expect(stats[entry.replyColour].annotations["!"]).toBe(0);
        expect(stats[entry.firstColour].annotations["?"]).toBe(0);
    },
);

test.each([
    {
        name: "standard White start",
        fen: INITIAL_FEN,
        opening: ["e4", "e5"],
        variation: ["d4", "d5"],
        nested: ["c4", "c5"],
        plies: [1, 2, 1, 2, 1, 2],
        pgn: "1. e4 (1. d4 (1. c4 c5) d5) e5 *",
        notation: "1. e4 (1. d4 d5) (1. c4 c5) e5",
    },
    {
        name: "custom Black fullmove 23 start",
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23",
        opening: ["e5", "e4"],
        variation: ["d5", "d4"],
        nested: ["c5", "c4"],
        plies: [46, 47, 46, 47, 46, 47],
        pgn: "23... e5 (23... d5 (23... c5 24. c4) 24. d4) 24. e4 *",
        notation: "23... e5 (23... d5 24. d4) (23... c5 24. c4) 24. e4",
    },
])(
    "accepted ordinary and nested variations preserve counters and export at $name",
    async (entry) => {
        mocks.lexPgn.mockResolvedValueOnce([
            ...tokens(entry.fen, entry.opening[0]),
            { type: "ParenOpen" },
            san(entry.variation[0]),
            { type: "ParenOpen" },
            san(entry.nested[0]),
            san(entry.nested[1]),
            { type: "ParenClose" },
            san(entry.variation[1]),
            { type: "ParenClose" },
            san(entry.opening[1]),
            { type: "Outcome", value: "*" },
        ] satisfies Token[]);
        const { root } = await parsePGN(`[FEN "${entry.fen}"]\n\n${entry.pgn}`);
        expect(root.children.map((node) => node.san)).toEqual([
            entry.opening[0],
            entry.variation[0],
            entry.nested[0],
        ]);
        expect(root.children.map((node) => node.children.map((child) => child.san))).toEqual([
            [entry.opening[1]],
            [entry.variation[1]],
            [entry.nested[1]],
        ]);
        const nodes = root.children.flatMap((node) => [node, ...node.children]);
        nodes.forEach((node, index) => expectPlyAndFenTurn(node, entry.plies[index]));
        expect(normalizePgnSpacing(getPGN(root, PARITY_EXPORT))).toBe(
            setupPgnPrefix(entry.fen) + entry.notation,
        );
    },
);

function mockCommentLexer() {
    // Match the native Visitor's tokens for these fixtures, including separate brace comments.
    // Only lexing is replaced. parsePGN, splitPgnComment and getPGN stay real on both passes.
    mocks.lexPgn.mockImplementation(async (source: string): Promise<Token[]> => {
        const result: Token[] = [];
        const words = source.matchAll(
            /\[([\w]+) "((?:\\.|[^"\\])*)"\]|\{([^}]*)\}|[^\s(){}]+|[()]/g,
        );
        for (const [word, tag, value, text] of words) {
            if (tag) result.push({ type: "Header", value: { tag, value } });
            else if (text !== undefined) result.push(comment(text));
            else if (word === "(") result.push({ type: "ParenOpen" });
            else if (word === ")") result.push({ type: "ParenClose" });
            else if (/^\$\d+$/.test(word)) result.push({ type: "Nag", value: word });
            else if (["*", "1-0", "0-1", "1/2-1/2"].includes(word)) {
                result.push({ type: "Outcome", value: word });
            } else if (!/^\d+\.(?:\.\.)?$/.test(word)) result.push(san(word));
        }
        return result;
    });
}

test.each([
    { value: "Unknown", expected: "?" },
    { value: "", expected: "?" },
    { value: "?", expected: "?" },
    { value: "Magnus", expected: "Magnus" },
    { value: "unknown", expected: "unknown" },
    { value: "UNKNOWN", expected: "UNKNOWN" },
    { value: " Unknown ", expected: " Unknown " },
])("headersToPGN writes name $value as $expected", ({ value, expected }) => {
    const pgn = headersToPGN({
        ...defaultTree().headers,
        event: value,
        site: value,
        white: value,
        black: value,
        date: "Unknown",
        round: "Unknown",
    });
    for (const tag of ["Event", "Site", "White", "Black"]) {
        expect(pgn).toContain(`[${tag} "${expected}"]\n`);
    }
    expect(pgn).toContain('[Date "Unknown"]\n');
    expect(pgn).toContain('[Round "Unknown"]\n');
});

test.each([
    { value: 'Open "A" Cup', escaped: String.raw`Open \"A\" Cup` },
    { value: "Berlin\\Hall\\", escaped: String.raw`Berlin\\Hall\\` },
    { value: 'Ada \\"Ace" \\ Labs', escaped: String.raw`Ada \\\"Ace\" \\ Labs` },
    { value: "Müller \\\\ Club", escaped: String.raw`Müller \\\\ Club` },
])("PGN header round trip preserves $value", async ({ value, escaped }) => {
    mockCommentLexer();
    const tree = defaultTree();
    addMainlineMove(tree.root, "e4");
    tree.headers = {
        ...tree.headers,
        event: value,
        site: value,
        white: value,
        black: value,
        round: value,
        time_control: value,
        white_time_control: value,
        black_time_control: value,
        eco: value,
        variant: value,
        other: { Annotator: value },
    };
    const expectedTags = [
        "Event",
        "Site",
        "White",
        "Black",
        "Round",
        "TimeControl",
        "WhiteTimeControl",
        "BlackTimeControl",
        "ECO",
        "Variant",
        "Annotator",
    ].map((tag) => `[${tag} "${escaped}"]`);
    const headers = headersToPGN(tree.headers);
    for (const tag of expectedTags) expect(headers).toContain(`${tag}\n`);

    let written = getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers });
    for (let pass = 0; pass < 3; pass++) {
        for (const tag of expectedTags) expect(written).toContain(`${tag}\n`);
        const parsed = await parsePGN(written);
        expect(parsed.headers).toMatchObject({
            event: value,
            site: value,
            white: value,
            black: value,
            round: value,
            time_control: value,
            white_time_control: value,
            black_time_control: value,
            eco: value,
            variant: value,
            other: {
                Annotator: value,
            },
        });
        expect(parsed.headers.other).not.toHaveProperty("WhiteTimeControl");
        expect(parsed.headers.other).not.toHaveProperty("BlackTimeControl");
        expect(parsed.headers.other).not.toHaveProperty("ECO");
        for (const tag of expectedTags) {
            expect(written.split(tag).length - 1).toBe(1);
        }
        expect(parsed.root.children[0].san).toBe("e4");
        written = getPGN(parsed.root, { ...ALL_MARKUPS, headers: parsed.headers });
    }
});

test.each(
    ["1/2", "½-½", " 1/2 ", " ½-½ "].flatMap((result) =>
        ["", "1/2", "½-½", "1/2-1/2"].map((trailing) => ({ result, trailing })),
    ),
)("legacy Result '$result' round-trips with trailing '$trailing'", async ({ result, trailing }) => {
    // The native lexer emits Outcome only for canonical terminators, not legacy draw spellings.
    mockCommentLexer();
    const parsed = await parsePGN(`[Result "${result}"]\n\n1. e4 e5 ${trailing}`);
    expect(parsed.headers.result).toBe("1/2-1/2");
    expect(headersToPGN(parsed.headers)).toContain('[Result "1/2-1/2"]');

    const written = getPGN(parsed.root, { ...ALL_MARKUPS, headers: parsed.headers });
    const reparsed = await parsePGN(written);
    expect(reparsed.headers.result).toBe("1/2-1/2");
    expect(headersToPGN(reparsed.headers)).toContain('[Result "1/2-1/2"]');
    expect(reparsed.root).toEqual(parsed.root);
});

test("a game read from PGN drops a side's FIDE ID once the side is renamed", async () => {
    mocks.lexPgn.mockResolvedValueOnce([
        { type: "Header", value: { tag: "White", value: "Kim, Lee" } },
        { type: "Header", value: { tag: "Black", value: "Park, Su" } },
        { type: "Header", value: { tag: "WhiteFideId", value: "11" } },
        { type: "Header", value: { tag: "BlackFideId", value: "22" } },
        { type: "Outcome", value: "*" },
    ] satisfies Token[]);
    const { headers } = await parsePGN("");
    expect(headersToPGN(headers)).toContain('[WhiteFideId "11"]');
    const renamed = headersToPGN({ ...headers, white: "Smith, John" });
    expect(renamed).not.toContain("WhiteFideId");
    expect(renamed).toContain('[BlackFideId "22"]');
    // A tab saved before the names were recorded keeps writing its IDs.
    const older = { ...headers, fide_names: undefined, white: "Smith, John" };
    expect(headersToPGN(older)).toContain('[WhiteFideId "11"]');
});

test.each([
    ["1-0", "1-0"],
    ["0-1", "0-1"],
    ["1/2-1/2", "1/2-1/2"],
    ["*", "*"],
    [" 1-0 ", "1-0"],
    [" 0-1 ", "0-1"],
    [" 1/2-1/2 ", "1/2-1/2"],
    [" * ", "*"],
    ["0-0", "*"],
    ["?", "*"],
    [" bogus ", "*"],
    ["", "*"],
])("Result '%s' normalizes to '%s' without a trailing outcome", async (result, expected) => {
    mockCommentLexer();
    const parsed = await parsePGN(`[Result "${result}"]\n\n1. e4 e5`);
    expect(parsed.headers.result).toBe(expected);
    expect(headersToPGN(parsed.headers)).toContain(`[Result "${expected}"]`);

    const written = getPGN(parsed.root, { ...ALL_MARKUPS, headers: parsed.headers });
    const reparsed = await parsePGN(written);
    expect(reparsed.headers.result).toBe(expected);
    expect(headersToPGN(reparsed.headers)).toContain(`[Result "${expected}"]`);
});

test.each([
    { outcome: "*", expected: "1/2-1/2" },
    { outcome: "1-0", expected: "1-0" },
    { outcome: "0-1", expected: "0-1" },
    { outcome: "1/2-1/2", expected: "1/2-1/2" },
])(
    "trailing canonical outcome $outcome yields $expected over a legacy Result header",
    async ({ outcome, expected }) => {
        mockCommentLexer();
        const parsed = await parsePGN(`[Result " ½-½ "]\n\n1. e4 e5 ${outcome}`);
        expect(parsed.headers.result).toBe(expected);
        expect(headersToPGN(parsed.headers)).toContain(`[Result "${expected}"]`);
    },
);

test.each([
    {
        name: "no tag and 1-0 outcome",
        tokens: [
            sanToken("e4"),
            sanToken("e5"),
            { type: "Outcome", value: "1-0" },
        ] satisfies Token[],
        expected: "1-0",
    },
    {
        name: "1-0 tag and star outcome",
        tokens: [
            { type: "Header", value: { tag: "Result", value: "1-0" } },
            sanToken("e4"),
            sanToken("e5"),
            { type: "Outcome", value: "*" },
        ] satisfies Token[],
        expected: "1-0",
    },
    {
        name: "0-1 tag and 1-0 outcome",
        tokens: [
            { type: "Header", value: { tag: "Result", value: "0-1" } },
            sanToken("e4"),
            sanToken("e5"),
            { type: "Outcome", value: "1-0" },
        ] satisfies Token[],
        expected: "1-0",
    },
    {
        name: "star tag and 0-1 outcome",
        tokens: [
            { type: "Header", value: { tag: "Result", value: "*" } },
            sanToken("e4"),
            sanToken("e5"),
            { type: "Outcome", value: "0-1" },
        ] satisfies Token[],
        expected: "0-1",
    },
    {
        name: "1-0 outcome inside a variation",
        tokens: [
            sanToken("e4"),
            { type: "ParenOpen" },
            sanToken("d4"),
            { type: "Outcome", value: "1-0" },
            { type: "ParenClose" },
            sanToken("e5"),
            { type: "Outcome", value: "*" },
        ] satisfies Token[],
        expected: "*",
    },
])("getPgnHeaders $name", async ({ tokens, expected }) => {
    mocks.lexPgn.mockResolvedValueOnce(tokens);
    const parsed = await parsePGN("1. e4 e5");
    expect(parsed.headers.result).toBe(expected);
});

test("parsePGN models WhiteTimeControl, BlackTimeControl, ECO and UTCTime", async () => {
    mocks.lexPgn.mockResolvedValueOnce([
        { type: "Header", value: { tag: "WhiteTimeControl", value: "600+5" } },
        { type: "Header", value: { tag: "BlackTimeControl", value: "300+2" } },
        { type: "Header", value: { tag: "ECO", value: "B20" } },
        { type: "Header", value: { tag: "UTCTime", value: "12:34:56" } },
        { type: "Outcome", value: "*" },
    ] satisfies Token[]);
    const parsed = await parsePGN(
        '[WhiteTimeControl "600+5"]\n[BlackTimeControl "300+2"]\n[ECO "B20"]\n[UTCTime "12:34:56"]\n\n*',
    );
    expect(parsed.headers.white_time_control).toBe("600+5");
    expect(parsed.headers.black_time_control).toBe("300+2");
    expect(parsed.headers.eco).toBe("B20");
    expect(parsed.headers.time).toBe("12:34:56");
    expect(parsed.headers.other).not.toHaveProperty("WhiteTimeControl");
    expect(parsed.headers.other).not.toHaveProperty("BlackTimeControl");
    expect(parsed.headers.other).not.toHaveProperty("ECO");
    expect(parsed.headers.other).not.toHaveProperty("UTCTime");
});

test("SetUp and FEN are emitted once by writePGN and never from other", async () => {
    mockCommentLexer();
    const fen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR b KQkq - 0 23";
    const parsed = await parsePGN(`[SetUp "1"]\n[FEN "${fen}"]\n\n*`);
    const written = getPGN(parsed.root, { ...ALL_MARKUPS, headers: parsed.headers });
    expect(written.match(/\[SetUp "1"\]/g)).toEqual(['[SetUp "1"]']);
    expect(written.match(/\[FEN /g)).toEqual(["[FEN "]);
    const reparsed = await parsePGN(written);
    const rewritten = getPGN(reparsed.root, { ...ALL_MARKUPS, headers: reparsed.headers });
    expect(rewritten.match(/\[SetUp "1"\]/g)).toEqual(['[SetUp "1"]']);
    expect(rewritten.match(/\[FEN /g)).toEqual(["[FEN "]);

    const fromOther = headersToPGN({
        ...defaultTree().headers,
        other: { SetUp: "1", FEN: "x" },
    });
    expect(fromOther).not.toMatch(/SetUp/);
    expect(fromOther).not.toMatch(/\[FEN /);
});

test("unrated and empty Elo tags stay raw instead of becoming NaN", async () => {
    mockCommentLexer();
    const unrated = await parsePGN('[WhiteElo "?"]\n[BlackElo ""]\n\n*');
    expect(unrated.headers.white_elo).toBeUndefined();
    expect(unrated.headers.other?.WhiteElo).toBe("?");
    expect(unrated.headers.black_elo).toBeUndefined();
    expect(unrated.headers.other?.BlackElo).toBeUndefined();
    const unratedPgn = headersToPGN(unrated.headers);
    expect(unratedPgn.match(/\[WhiteElo "[^"]*"\]/g)).toEqual(['[WhiteElo "?"]']);
    expect(unratedPgn).not.toContain("NaN");
    expect(unratedPgn).not.toMatch(/BlackElo/);

    const unratedDash = await parsePGN('[WhiteElo "-"]\n[BlackElo "-"]\n\n*');
    expect(unratedDash.headers.white_elo).toBe(0);
    expect(unratedDash.headers.black_elo).toBe(0);
    expect(unratedDash.headers.other?.WhiteElo).toBeUndefined();
    expect(headersToPGN(unratedDash.headers).match(/\[WhiteElo "[^"]*"\]/g)).toEqual([
        '[WhiteElo "-"]',
    ]);

    const rated = await parsePGN('[WhiteElo "2100"]\n[BlackElo "1800"]\n\n*');
    expect(rated.headers.white_elo).toBe(2100);
    expect(rated.headers.black_elo).toBe(1800);
    expect(rated.headers.other?.WhiteElo).toBeUndefined();
    expect(headersToPGN(rated.headers)).toContain('[WhiteElo "2100"]');

    const opaque = await parsePGN('[WhiteElo "1500?"]\n[BlackElo "abc"]\n\n*');
    expect(opaque.headers.white_elo).toBeUndefined();
    expect(opaque.headers.black_elo).toBeUndefined();
    expect(opaque.headers.other).toEqual({ WhiteElo: "1500?", BlackElo: "abc" });
    expect(headersToPGN(opaque.headers)).toContain('[WhiteElo "1500?"]');
    expect(headersToPGN(opaque.headers)).toContain('[BlackElo "abc"]');
});

test("a typed Elo wins over a raw WhiteElo tag in other", () => {
    const pgn = headersToPGN({
        ...defaultTree().headers,
        white_elo: 1800,
        other: { WhiteElo: "?" },
    });
    expect(pgn.match(/\[WhiteElo "[^"]*"\]/g)).toEqual(['[WhiteElo "1800"]']);
});

test("headersToPGN skips a non-finite WhiteElo", () => {
    const pgn = headersToPGN({
        ...defaultTree().headers,
        white_elo: Number.NaN,
    });
    expect(pgn).not.toMatch(/WhiteElo/);
    expect(pgn).not.toContain("NaN");
});

const SIX_COLOR_SHAPES = [
    { orig: "a1", dest: "a3", brush: "green" },
    { orig: "b1", dest: "b3", brush: "red" },
    { orig: "c1", dest: "c3", brush: "yellow" },
    { orig: "d1", dest: "d3", brush: "blue" },
    { orig: "e1", dest: "e3", brush: "orange" },
    { orig: "f1", dest: "f3", brush: "cyan" },
] as const;

test("drawing regression: six literal color identities survive arrow and square round trips", async () => {
    mockCommentLexer();
    const squares = SIX_COLOR_SHAPES.map((shape) => ({ ...shape, dest: shape.orig }));
    const source =
        "1. e4 {[%cal Ga1a3,Rb1b3,Yc1c3,Bd1d3,Oe1e3,Cf1f3]} " +
        "{[%csl Ga1,Rb1,Yc1,Bd1,Oe1,Cf1]} e5 *";
    let tree = await parsePGN(source);
    const expected = [...SIX_COLOR_SHAPES, ...squares];
    expect(tree.root.children[0].shapes).toEqual(expected);
    for (let pass = 0; pass < 3; pass++) {
        const written = getPGN(tree.root, { ...ALL_MARKUPS, headers: null });
        // Independent of the production mapping and serializer: squares must be csl, length three.
        expect(written).toContain("[%csl Ga1,Rb1,Yc1,Bd1,Oe1,Cf1]");
        expect(written).toContain("[%cal Ga1a3,Rb1b3,Yc1c3,Bd1d3,Oe1e3,Cf1f3]");
        expect(written).not.toContain("[%cal Ga1a1");
        tree = await parsePGN(written);
        expect(tree.root.children[0].shapes).toEqual([...squares, ...SIX_COLOR_SHAPES]);
        expect(tree.root.children[0].commands).toBeUndefined();
    }
});

test("drawing regression: mixed bad entries keep valid neighbors and residual bytes over repeated saves", async () => {
    mockCommentLexer();
    const residualArrows = "[%cal Xa1a2,Ra9a2,broken,$&,, Cb1b2]";
    const residualSquares = "[%csl Qh8,Of9]";
    let tree = await parsePGN(
        "1. e4 {Plan [%cal Ga1a3,Xa1a2,Ra9a2,broken,$&,, Cb1b2,Oe1e3,Cf1f3] " +
            "[%csl Qh8,Rb1,Of9,Cf1] [%timestamp 12] [%eval 0.34,61] [%clk 0:05:00]} *",
    );
    const expected = [
        SIX_COLOR_SHAPES[0],
        SIX_COLOR_SHAPES[4],
        SIX_COLOR_SHAPES[5],
        { orig: "b1", dest: "b1", brush: "red" },
        { orig: "f1", dest: "f1", brush: "cyan" },
    ];
    expect(tree.root.children[0].shapes).toEqual(expected);
    for (let pass = 0; pass < 3; pass++) {
        const node = tree.root.children[0];
        expect(node.comment).toBe("Plan");
        expect(node.commands).toContain(residualArrows);
        expect(node.commands).toContain(residualSquares);
        expect(node.commands).toContain("[%timestamp 12]");
        expect(node).toMatchObject({
            clock: 300,
            depth: 61,
            score: { value: { type: "cp", value: 34 } },
        });
        const written = getPGN(tree.root, { ...ALL_MARKUPS, headers: null });
        const next = await parsePGN(written);
        expect(next.root.children[0].shapes).toHaveLength(5);
        expect(next.root.children[0].commands).toBe(node.commands);
        tree = next;
    }
    const noMarkups = getPGN(tree.root, { ...ALL_MARKUPS, headers: null, extraMarkups: false });
    expect(noMarkups).toContain(residualArrows);
    expect(noMarkups).toContain("Plan");
    expect(noMarkups).not.toContain("Ga1a3");
    const noComments = getPGN(tree.root, { ...ALL_MARKUPS, headers: null, comments: false });
    expect(noComments).toContain("Ga1a3");
    expect(noComments).not.toContain("Xa1a2");
    expect(noComments).not.toContain("Plan");
});

test.each([
    {
        move: "10.Ne4",
        command: "[%cal Bc5b4,Be4d6,Rc7b6,Rd1e2,Oe8g8,Oe4c5,Ob6c5,Ob2b3]",
        expected: [
            { orig: "c5", dest: "b4", brush: "blue" },
            { orig: "e4", dest: "d6", brush: "blue" },
            { orig: "c7", dest: "b6", brush: "red" },
            { orig: "d1", dest: "e2", brush: "red" },
            { orig: "e8", dest: "g8", brush: "orange" },
            { orig: "e4", dest: "c5", brush: "orange" },
            { orig: "b6", dest: "c5", brush: "orange" },
            { orig: "b2", dest: "b3", brush: "orange" },
        ],
    },
    {
        move: "11.Nxe5",
        command: "[%cal Rc7e5,Rd1g4]",
        expected: [
            { orig: "c7", dest: "e5", brush: "red" },
            { orig: "d1", dest: "g4", brush: "red" },
        ],
    },
])(
    "drawing regression: exact Sibirisches System $move command keeps every arrow",
    async ({ command, expected }) => {
        mockCommentLexer();
        // Commands reproduced from the read-only repertoire, independent of move legality.
        const tree = await parsePGN(`1. e4 {${command}} *`);
        expect(tree.root.children[0].shapes).toEqual(expected);
        const written = getPGN(tree.root, { ...ALL_MARKUPS, headers: null });
        expect(written).toContain(command);
        expect((await parsePGN(written)).root.children[0].shapes).toEqual(expected);
    },
);

test("drawing regression: repeated entries retain multiplicity and destination-absent circles use csl", async () => {
    mockCommentLexer();
    const tree = await parsePGN("1. e4 {[%cal Oe2e4,Oe2e4]} {[%csl Cf3,Cf3]} *");
    tree.root.children[0].shapes.push({ orig: "h8", brush: "blue" });
    const written = getPGN(tree.root, { ...ALL_MARKUPS, headers: null });
    expect(written).toContain("[%csl Cf3,Cf3,Bh8]");
    expect(written).toContain("[%cal Oe2e4,Oe2e4]");
    expect((await parsePGN(written)).root.children[0].shapes).toEqual([
        { orig: "f3", dest: "f3", brush: "cyan" },
        { orig: "f3", dest: "f3", brush: "cyan" },
        { orig: "h8", dest: "h8", brush: "blue" },
        { orig: "e2", dest: "e4", brush: "orange" },
        { orig: "e2", dest: "e4", brush: "orange" },
    ]);
});

test("drawing regression: imported four-color square markings save as three-character csl entries", async () => {
    mockCommentLexer();
    const tree = await parsePGN("1. e4 {[%csl Ga1,Rb2,Yc3,Bd4]} *");
    const written = getPGN(tree.root, { ...ALL_MARKUPS, headers: null });
    expect(written).toContain("[%csl Ga1,Rb2,Yc3,Bd4]");
    expect(written).not.toContain("[%cal");
});

test.each([
    { command: "[%clk 0:05:00]", annotation: { clock: 300 } },
    {
        command: "[%eval 0.34,61]",
        annotation: { score: { value: { type: "cp", value: 34 }, wdl: null }, depth: 61 },
    },
    { command: "[%csl Ga1]", annotation: { shapes: [{ orig: "a1", dest: "a1", brush: "green" }] } },
    { command: "[%cal Re2e4]", annotation: { shapes: [{ orig: "e2", dest: "e4", brush: "red" }] } },
    { command: "[%evp 0,34,61]", annotation: { commands: "[%evp 0,34,61]" } },
    { command: "", annotation: {} },
])(
    "prose survives a later command-only comment $command through save and reparse",
    async ({ command, annotation }) => {
        mockCommentLexer();
        const source = `1. e4 {Keep this explanation} {${command}} e5 *`;
        const parsed = await parsePGN(source);
        const e4 = parsed.root.children[0];

        expect(e4.comment).toBe("Keep this explanation");
        expect(e4).toMatchObject(annotation);
        const written = getPGN(parsed.root, { ...ALL_MARKUPS, headers: null });
        expect(written).toContain("Keep this explanation");
        const reparsed = await parsePGN(written);
        expect(reparsed.root.children[0].comment).toBe("Keep this explanation");
        expect(reparsed.root).toEqual(parsed.root);
        expect(mocks.lexPgn).toHaveBeenNthCalledWith(1, source, undefined);
        expect(mocks.lexPgn).toHaveBeenNthCalledWith(2, written, undefined);
    },
);

test("multiple prose comments and annotations retain their placement through save and reparse", async () => {
    mockCommentLexer();
    const source = `[Event "Comment round trip"]
[Site "Fixture"]
[Date "2026.10.10"]
[Annotator "Fixture"]
[Start "[0,1]"]

{Root first} {Root second} 1. e4 $8 {First explanation} {[%clk 0:05:00]}
{Second explanation [%evp 1,2]} {[%eval 0.34,61]} {[%csl Ga1]} {[%cal Re2e4]}
{Third explanation [%emt 0:00:01]} e5 {Reply first} {Reply second}
( {Variation first} {[%evp 0,34] second} 1... c5 {Sicilian first} {Sicilian second} {[%clk 0:04:59]} ) *`;
    const parsed = await parsePGN(source);
    const e4 = parsed.root.children[0];
    expect(parsed.root.comment).toBe("Root first Root second");
    expect(e4.comment).toBe("First explanation Second explanation Third explanation");
    expect(e4).toMatchObject({
        clock: 300,
        score: { value: { type: "cp", value: 34 }, wdl: null },
        depth: 61,
        shapes: [
            { orig: "a1", dest: "a1", brush: "green" },
            { orig: "e2", dest: "e4", brush: "red" },
        ],
        commands: "[%evp 1,2] [%emt 0:00:01]",
        nags: [8],
    });
    expect(e4.children[0].comment).toBe("Reply first Reply second");
    expect(e4.children[1]).toMatchObject({
        san: "c5",
        startingComment: "Variation first [%evp 0,34] second",
        comment: "Sicilian first Sicilian second",
        clock: 299,
    });
    expect(parsed.position).toEqual([0, 1]);
    expect(parsed.headers).toMatchObject({
        event: "Comment round trip",
        other: { Annotator: "Fixture" },
    });

    const written = getPGN(parsed.root, { ...ALL_MARKUPS, headers: parsed.headers });
    expect(written).toContain("First explanation Second explanation Third explanation");
    expect(written).toContain("{Variation first [%evp 0,34] second} 1... c5");
    const reparsed = await parsePGN(written);
    expect(reparsed.root).toEqual(parsed.root);
    expect(reparsed.headers).toEqual(parsed.headers);
    expect(reparsed.position).toEqual(parsed.position);
});

test("citation text and opaque commands survive parse, save and reparse unchanged", async () => {
    mockCommentLexer();
    const citation =
        "0-1 Beerdsen,T (2520)-Bluebaum,M (2651) Elllobregat op 3rd Sant Boi de Llobregat 2022 (3)";
    const comment = `Before **${citation}** ordinary prose. 0-1 Srinath,R (2255)-Deac,B (2690) Titled Tuesday intern op 19th Dec Late Chess.com INT blitz 2023 (6)`;
    const source = `[Event "Citation fixture"]\n[Site "Local"]\n[Date "2022.12.01"]\n\n1. e4 {[%evp 0,34,61] ${comment} [%timestamp 12]} e5 *`;
    const parsed = await parsePGN(source);
    const node = parsed.root.children[0];
    expect(node.comment).toBe(comment);
    expect(node.commands).toBe("[%evp 0,34,61]  [%timestamp 12]");
    expect(recognizeGameReferences(node.comment)).toHaveLength(2);
    const written = getPGN(parsed.root, { ...ALL_MARKUPS, headers: parsed.headers });
    expect(written).toContain(comment);
    expect(written).toContain(node.commands);
    const reparsed = await parsePGN(written);
    expect(reparsed.root).toEqual(parsed.root);
    expect(reparsed.headers).toEqual(parsed.headers);
});

test("an unmodeled command is hidden from the comment and written back on save", async () => {
    const { root } = await parseTokens([comment("[%evp 0,34,61] sofort vertreiben"), san("e4")]);

    expect(root.comment).toBe("sofort vertreiben");
    expect(root.commands).toBe("[%evp 0,34,61]");
    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toBe(
        "{[%evp 0,34,61] sofort vertreiben} 1. e4",
    );
    // They were comment text before the tree modeled them, so they travel with the comments:
    // PgnInput's "Update" from a PGN without extra markups must not drop them.
    expect(getPGN(root, { ...ALL_MARKUPS, extraMarkups: false, headers: null })).toBe(
        "{[%evp 0,34,61] sofort vertreiben} 1. e4",
    );
    expect(getPGN(root, { ...ALL_MARKUPS, comments: false, headers: null })).toBe("1. e4");
});

test("emt and timestamp commands are preserved instead of dropped", async () => {
    const { root } = await parseTokens([san("e4"), comment("[%emt 0:00:05] ok [%timestamp 12]")]);
    const e4 = root.children[0];

    expect(e4.comment).toBe("ok");
    // Concatenated with the whitespace they had, so the result is never longer than its source.
    expect(e4.commands).toBe("[%emt 0:00:05]  [%timestamp 12]");
    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toBe(
        "1. e4 {[%emt 0:00:05]  [%timestamp 12] ok}",
    );
});

test("a malformed modeled command is kept as a command, never shown as prose", async () => {
    const { root } = await parseTokens([san("e4"), comment("[%eval abc] note")]);
    const e4 = root.children[0];

    expect(e4.comment).toBe("note");
    expect(e4.commands).toBe("[%eval abc]");
    expect(e4.score).toBeNull();
});

test("commands from several comments on one move accumulate in order", async () => {
    const { root } = await parseTokens([
        san("e4"),
        comment("[%evp 1,2] first"),
        comment("second [%emt 0:00:01]"),
    ]);
    const e4 = root.children[0];

    expect(e4.comment).toBe("first second");
    expect(e4.commands).toBe("[%evp 1,2] [%emt 0:00:01]");
});

test("commands survive a later plain prose comment on one move", async () => {
    const { root } = await parseTokens([san("e4"), comment("[%evp 1,2] first"), comment("second")]);
    const e4 = root.children[0];

    expect(e4.comment).toBe("first second");
    expect(e4.commands).toBe("[%evp 1,2]");
    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toContain("{[%evp 1,2] first second}");
});

test("modeled commands still parse into the score, clock and shapes", async () => {
    const { root } = await parseTokens([
        san("e4"),
        comment("[%eval 0.34] [%clk 0:05:00] [%csl Ga1] [%cal Re2e4]"),
    ]);
    const e4 = root.children[0];

    expect(e4.score).toEqual({ value: { type: "cp", value: 34 }, wdl: null });
    expect(e4.depth).toBeNull();
    expect(e4.clock).toBe(300);
    expect(e4.shapes).toEqual([
        { orig: "a1", dest: "a1", brush: "green" },
        { orig: "e2", dest: "e4", brush: "red" },
    ]);
    expect(e4.commands).toBeUndefined();
    expect(e4.comment).toBe("");
});

test("an evaluation depth round-trips with its score", async () => {
    const { root } = await parseTokens([san("e4"), comment("[%eval 0.34,61]")]);
    const e4 = root.children[0];

    expect(e4.depth).toBe(61);
    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toBe("1. e4 {[%eval +0.34,61] }");
});

test.each([
    // ChessBase: whole centipawns with a depth, White's view.
    ["40,29", { type: "cp", value: 40 }, 29, "+0.40,29"],
    ["-228,28", { type: "cp", value: -228 }, 28, "-2.28,28"],
    ["0,0", { type: "cp", value: 0 }, 0, "0.00,0"],
    ["31999,20", { type: "cp", value: 31999 }, 20, "+319.99,20"],
    ["32000,20", { type: "mate", value: 767 }, 20, "#767,20"],
    ["32765,20", { type: "mate", value: 2 }, 20, "#2,20"],
    ["-32765,20", { type: "mate", value: -2 }, 20, "#-2,20"],
    ["32766,20", { type: "mate", value: 1 }, 20, "#1,20"],
    // Lichess and Studio: pawns.
    ["0.29,20", { type: "cp", value: 29 }, 20, "+0.29,20"],
    ["40.00,29", { type: "cp", value: 4000 }, 29, "+40.00,29"],
    ["3", { type: "cp", value: 300 }, null, "+3.00"],
    ["#-3,24", { type: "mate", value: -3 }, 24, "#-3,24"],
])("[%%eval %s] is read in its own unit", async (body, value, depth, written) => {
    const { root } = await parseTokens([san("e4"), comment(`Good [%eval ${body}]`)]);
    const e4 = root.children[0];

    expect(e4.score).toEqual({ value, wdl: null });
    expect(e4.depth).toBe(depth);
    expect(e4.comment).toBe("Good");
    expect(e4.commands).toBeUndefined();
    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toBe(`1. e4 {[%eval ${written}] Good}`);
});

test.each(["-32767,0", "32767,0", "32768,0"])(
    "[%%eval %s] states no score and is kept as it stands",
    async (body) => {
        const { root } = await parseTokens([san("e4"), comment(`[%eval ${body}] Good`)]);
        const e4 = root.children[0];

        expect(e4.score).toBeNull();
        expect(e4.commands).toBe(`[%eval ${body}]`);
        expect(e4.comment).toBe("Good");
        expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toContain(`[%eval ${body}]`);
    },
);

test("a comment before a variation's first move stays in front of that move", async () => {
    const { root } = await parseTokens([
        san("e4"),
        { type: "ParenOpen" },
        comment("Also good: [%evp 0,34]"),
        san("d4"),
        san("d5"),
        { type: "ParenClose" },
        san("e5"),
    ]);
    const d4 = root.children[1];

    expect(d4.san).toBe("d4");
    expect(d4.startingComment).toBe("Also good: [%evp 0,34]");
    expect(root.comment).toBe("");
    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toBe(
        "1. e4  ({Also good: [%evp 0,34]} 1. d4  d5) e5",
    );
});

test("a comment of only commands leaves no prose to show", async () => {
    const { root } = await parseTokens([comment("[%evp 0,34,61,53]"), san("e4")]);

    expect(root.comment).toBe("");
    expect(root.commands).toBe("[%evp 0,34,61,53]");
    const pgn = getPGN(root, { ...ALL_MARKUPS, headers: null });

    expect(pgn).toMatch(/\{\[%evp 0,34,61,53\]\s*\}/);
    expect(pgn).not.toContain("{}");
});

test("adjacent commands are kept without growing past their source", async () => {
    const source = "[%timestamp 1][%timestamp 2]";
    const { root } = await parseTokens([san("e4"), comment(source)]);

    expect(root.children[0].commands).toBe(source);
});

test("a mate evaluation keeps its depth", async () => {
    const { root } = await parseTokens([san("e4"), comment("[%eval #-3,24]")]);

    expect(root.children[0].score).toEqual({ value: { type: "mate", value: -3 }, wdl: null });
    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toBe("1. e4 {[%eval #-3,24] }");
});

test("a tablebase evaluation is omitted from PGN %eval", () => {
    const root = defaultTree().root;
    const move = addMainlineMove(root, "e4");
    move.score = { value: { type: "dtz", value: 12 }, wdl: null };

    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).not.toContain("%eval");
});

test("a variation nested at a variation's first move is kept with its starting comment", async () => {
    // 1. e4 e5 (1... c5 ({[%evp 0,34]} 1... e6) 2. Nf3) *
    const { root } = await parseTokens([
        san("e4"),
        san("e5"),
        { type: "ParenOpen" },
        san("c5"),
        { type: "ParenOpen" },
        comment("[%evp 0,34]"),
        san("e6"),
        { type: "ParenClose" },
        san("Nf3"),
        { type: "ParenClose" },
    ]);
    const afterE4 = root.children[0];

    expect(afterE4.children.map((node) => node.san)).toEqual(["e5", "c5", "e6"]);
    expect(afterE4.children[2].startingComment).toBe("[%evp 0,34]");
    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toContain("({[%evp 0,34]} 1... e6");
});

test("kept commands keep their source order through a save", async () => {
    const { root } = await parseTokens([
        san("e4"),
        comment("[%eval abc] [%evp 1] note [%emt 0:00:02]"),
    ]);

    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toBe(
        "1. e4 {[%eval abc] [%evp 1]  [%emt 0:00:02] note}",
    );
});

test("several comments before a variation's first move all survive a save", async () => {
    const { root } = await parseTokens([
        san("e4"),
        { type: "ParenOpen" },
        comment("First"),
        comment("[%evp 0,34] second"),
        san("d4"),
        { type: "ParenClose" },
    ]);

    expect(root.children[1].startingComment).toBe("First [%evp 0,34] second");
    expect(getPGN(root, { ...ALL_MARKUPS, headers: null })).toContain(
        "({First [%evp 0,34] second} 1. d4",
    );
});

test("mixed adjacent opaque and malformed commands stay in order and within their source", async () => {
    const source = "[%evp 1][%eval bad][%evp 2][%eval bad]";
    const { root } = await parseTokens([san("e4"), comment(source)]);

    expect(root.children[0].commands).toBe(source);
});

test.each([
    ["{[#]}", "", "{[#]}"],
    ["{[#] Key position}", "Key position", "{[#] Key position}"],
    ["{Key position [#]}", "Key position", "{[#] Key position}"],
    ["{before [#] after}", "before after", "{[#] before after}"],
])(
    "ChessBase diagram marker %s becomes the node flag and is written back",
    async (source, comment, written) => {
        mockCommentLexer();
        const { tree, losses } = await parsePGNWithLossReport(`1. e4 ${source} e5 *`);
        const marked = tree.root.children[0];
        expect(losses).toEqual([]);
        expect(marked.diagram).toBe(true);
        expect(marked.comment).toBe(comment);
        expect(marked.children[0].diagram).toBeUndefined();
        const pgn = getPGN(tree.root, { ...ALL_MARKUPS, headers: null });
        expect(pgn).toContain(`1. e4 ${written} e5`);
        expect((await parsePGN(pgn)).root).toEqual(tree.root);
    },
);

test("a diagram marker survives beside drawings and on the root, and stays verbatim in a variation's leading comment", async () => {
    mockCommentLexer();
    const tree = await parsePGN("{[#]} 1. e4 {[%cal Ge2e4] [#] Plan} ({[#] before} 1. d4) e5 *");
    const [e4, d4] = tree.root.children;
    expect(tree.root.diagram).toBe(true);
    expect(tree.root.comment).toBe("");
    expect(e4.diagram).toBe(true);
    expect(e4.comment).toBe("Plan");
    expect(e4.shapes).toEqual([{ orig: "e2", dest: "e4", brush: "green" }]);
    expect(d4.diagram).toBeUndefined();
    expect(d4.startingComment).toBe("[#] before");

    const pgn = getPGN(tree.root, { ...ALL_MARKUPS, headers: null });
    expect(pgn).toContain("{[#]} 1. e4 {[%cal Ge2e4] [#] Plan}");
    expect(pgn).toContain("({[#] before} 1. d4");
    expect((await parsePGN(pgn)).root).toEqual(tree.root);
    // The marker is comment content: it travels with the comments, not with the extra markups.
    expect(getPGN(tree.root, { ...ALL_MARKUPS, extraMarkups: false, headers: null })).toContain(
        "1. e4 {[#] Plan}",
    );
    expect(getPGN(tree.root, { ...ALL_MARKUPS, comments: false, headers: null })).not.toContain(
        "[#]",
    );
});

function openingTestTree() {
    const tree = defaultTree();
    const e4 = createNode({ fen: "e4-fen", move: parseUci("e2e4")!, san: "e4", halfMoves: 1 });
    const d4 = createNode({ fen: "d4-fen", move: parseUci("d2d4")!, san: "d4", halfMoves: 1 });
    const e5 = createNode({ fen: "e5-fen", move: parseUci("e7e5")!, san: "e5", halfMoves: 2 });
    e4.children.push(e5);
    tree.root.children.push(e4, d4);
    return tree.root;
}

test("openingLineFens follows the path's variations from the root", () => {
    const root = openingTestTree();
    expect(openingLineFens(root, [])).toEqual([INITIAL_FEN]);
    expect(openingLineFens(root, [0, 0])).toEqual([INITIAL_FEN, "e4-fen", "e5-fen"]);
    expect(openingLineFens(root, [1])).toEqual([INITIAL_FEN, "d4-fen"]);
});

test("openingLineFens stops at the first out-of-range index", () => {
    const root = openingTestTree();
    expect(openingLineFens(root, [2, 0])).toEqual([INITIAL_FEN]);
    expect(openingLineFens(root, [0, 1, 0])).toEqual([INITIAL_FEN, "e4-fen"]);
});

test("getOpening sends exactly the opening line's FENs", async () => {
    const root = openingTestTree();
    mocks.getOpeningFromFens.mockResolvedValueOnce("King's Pawn Game");
    await expect(getOpening(root, [0, 0, 3])).resolves.toBe("King's Pawn Game");
    expect(mocks.getOpeningFromFens).toHaveBeenCalledExactlyOnceWith(openingLineFens(root, [0, 0]));
});

// The retired marks: [%crreview] (released in 1.4.0 and 1.5.0) and a move's [%crkeep] are read
// without effect and gone after the next save; the root's [%crkeep] stays verbatim.
test("old review and keep marks are dropped on read and never written again", async () => {
    mockCommentLexer();
    const parsed = await parsePGN(
        "{[%crreview] [%crkeep] Start} 1. e4 {[%evp 0,34] [%crreview] [%crkeep] Check} (1. d4 {[%crreview] [%crreview]}) e5 *",
    );
    const root = parsed.root;
    const [e4, d4] = root.children;
    expect(root.commands).toBe("[%crkeep]");
    expect(root.comment).toBe("Start");
    expect(e4.commands).toBe("[%evp 0,34]");
    expect(e4.comment).toBe("Check");
    expect(d4.commands).toBeUndefined();
    expect(d4.comment).toBe("");
    for (const node of [root, e4, d4]) {
        expect(Object.keys(node)).not.toEqual(
            expect.arrayContaining([expect.stringMatching(/review|keep/i)]),
        );
    }

    const saved = getPGN(root, { ...ALL_MARKUPS, headers: parsed.headers });
    expect(saved).not.toContain("[%crreview]");
    expect(saved.match(/\[%crkeep\]/g)).toHaveLength(1);
    expect(saved).toContain("{[%crkeep] Start}");
    expect((await parsePGN(saved)).root).toEqual(root);
});

test("the Coach's comments and line marks round-trip; a line mark goes only on a variation's first move", async () => {
    mockCommentLexer();
    const parsed = await parsePGN(
        "{[%crcoach Root]} 1. e4 {[%crcoach Holds the centre.%0ANext: d4.] Mine} (1. d4 {[%crcoachline] [%crcoach Also fine.]} d5 {[%crcoachline]}) e5 {[%crcoachline] [%crcoach a%41] [%crcoach Second.]} *",
    );
    const root = parsed.root;
    const [e4, d4] = root.children;
    expect(root.coachComment).toBeUndefined();
    expect(root.commands).toBe("[%crcoach Root]");
    expect(e4.coachComment).toBe("Holds the centre.\nNext: d4.");
    expect(e4.comment).toBe("Mine");
    expect(e4.coachLine).toBeUndefined();
    expect(d4.coachLine).toBe(true);
    expect(d4.coachComment).toBe("Also fine.");
    // Inside a variation only its first move opens it: a later mark stays verbatim.
    expect(d4.children[0].coachLine).toBeUndefined();
    expect(d4.children[0].commands).toBe("[%crcoachline]");
    // On a main-line move the line mark stays verbatim; an undecodable comment stays, the first
    // decodable one counts.
    const e5 = e4.children[0];
    expect(e5.coachLine).toBeUndefined();
    expect(e5.coachComment).toBe("Second.");
    expect(e5.commands).toBe("[%crcoachline] [%crcoach a%41]");

    const saved = getPGN(root, { ...ALL_MARKUPS, headers: parsed.headers });
    const reparsed = await parsePGN(saved);
    expect(reparsed.root).toEqual(root);
    expect(getPGN(reparsed.root, { ...ALL_MARKUPS, headers: reparsed.headers })).toBe(saved);

    // The variation exported as a line of its own carries no line mark onto its main line.
    const line = getPGN(root, { ...ALL_MARKUPS, headers: null, path: [1] });
    expect(line).toContain("[%crcoach Also fine.]");
    expect(line).not.toContain("[%crcoachline]");
});

test("a variation with no move before it becomes the main move without a Coach line mark", async () => {
    mockCommentLexer();
    const parsed = await parsePGN("(1. e4 {[%crcoachline] [%crcoach Fine.]}) *");
    const [first] = parsed.root.children;
    expect(first.san).toBe("e4");
    expect(first.coachComment).toBe("Fine.");
    expect(first.coachLine).toBeUndefined();
});

test("a second comment token on a move keeps its Coach comment verbatim", async () => {
    mockCommentLexer();
    const parsed = await parsePGN("1. e4 {[%crcoach First.]} {[%crcoach Second.]} *");
    const [e4] = parsed.root.children;
    expect(e4.coachComment).toBe("First.");
    expect(e4.commands).toBe("[%crcoach Second.]");
});

test("position names round-trip through a save; root and undecodable commands stay verbatim", async () => {
    mockCommentLexer();
    const parsed = await parsePGN(
        "{[%crname Root%20name] [%crkeep] Start} 1. e4 {[%crname Open%20%7Bgame%7D%20%5D%25] [%crkeep] [%evp 0,34] Main} (1. d4 {[%crname a%41] [%crreview] Queen}) e5 {[%crname A] [%crname B]} Nf3 {[%crname C]} {[%evp 0,1] [%crname D]} *",
    );
    const root = parsed.root;
    const [e4, d4] = root.children;
    expect(root.positionName).toBeUndefined();
    expect(root.commands).toBe("[%crname Root%20name] [%crkeep]");
    expect(e4.positionName).toBe("Open {game} ]%");
    expect(e4.commands).toBe("[%evp 0,34]");
    expect(e4.comment).toBe("Main");
    expect(d4.positionName).toBeUndefined();
    expect(d4.commands).toBe("[%crname a%41]");
    const e5 = e4.children[0];
    expect(e5.positionName).toBe("A");
    expect(e5.commands).toBe("[%crname B]");
    // A second name in a later comment of the same move stays verbatim, in source order.
    const nf3 = e5.children[0];
    expect(nf3.positionName).toBe("C");
    expect(nf3.commands).toBe("[%evp 0,1] [%crname D]");

    const saved = getPGN(root, { ...ALL_MARKUPS, headers: parsed.headers });
    const reparsed = await parsePGN(saved);
    expect(reparsed.root).toEqual(root);
    expect(getPGN(reparsed.root, { ...ALL_MARKUPS, headers: reparsed.headers })).toBe(saved);

    // A name set in the app is written and read back the same way.
    e5.positionName = "} ] [ { % \\ end";
    delete e5.commands;
    const edited = getPGN(root, { ...ALL_MARKUPS, headers: parsed.headers });
    expect((await parsePGN(edited)).root).toEqual(root);

    // Without comments no name is written.
    expect(getPGN(root, { ...ALL_MARKUPS, comments: false, headers: parsed.headers })).not.toMatch(
        /crname/,
    );
});

test("parsePgnTokens separates move-legality failures from preservation-only losses", () => {
    const tokens: Token[] = [
        { type: "San", value: "e4" },
        { type: "Comment", value: "[%clk 0:05:00] [%clk 0:04:00]" },
        { type: "San", value: "Ke8" },
        { type: "Unparsed", value: "???" },
    ];
    const result = parsePgnTokens(tokens);
    expect(result.moveLegalityFailures.map(({ reason }) => reason)).toEqual([
        "Unplayable move",
        "Unparsed content",
    ]);
    expect(result.losses).toEqual(["Multiple clocks", "Unplayable move", "Unparsed content"]);
    expect(result.moveLegalityFailures[0]).toMatchObject({ text: "Ke8", halfMoves: 2 });

    const preservationOnly = parsePgnTokens([
        { type: "San", value: "e4" },
        { type: "Comment", value: "[%clk 0:05:00] [%clk 0:04:00]" },
    ]);
    expect(preservationOnly.moveLegalityFailures).toEqual([]);
    expect(preservationOnly.losses).toEqual(["Multiple clocks"]);

    // Variation with an illegal move or Unparsed token also reports move-legality failures.
    const illegalVariation = parsePgnTokens([
        { type: "San", value: "e4" },
        { type: "ParenOpen" },
        { type: "San", value: "Ke8" },
        { type: "ParenClose" },
        { type: "San", value: "e5" },
    ]);
    expect(illegalVariation.moveLegalityFailures.map(({ reason }) => reason)).toEqual([
        "Unplayable move",
    ]);
    expect(illegalVariation.moveLegalityFailures[0]).toMatchObject({ text: "Ke8", halfMoves: 1 });

    const unparsedVariation = parsePgnTokens([
        { type: "San", value: "e4" },
        { type: "ParenOpen" },
        { type: "San", value: "d4" },
        { type: "Unparsed", value: "???" },
        { type: "ParenClose" },
    ]);
    expect(unparsedVariation.moveLegalityFailures.map(({ reason }) => reason)).toEqual([
        "Unparsed content",
    ]);
    expect(unparsedVariation.moveLegalityFailures[0]).toMatchObject({ text: "???", halfMoves: 2 });

    // Black to move at move 7: the ply counts from the start position.
    const blackStart = "4k3/8/8/8/8/8/8/4K3 b - - 0 7";
    expect(
        parsePgnTokens([{ type: "San", value: "Ke1" }], blackStart).moveLegalityFailures[0],
    ).toMatchObject({ text: "Ke1", halfMoves: 14 });
});

describe("an unplayable move ends its own line", () => {
    const movetext = (text: string): Token[] =>
        text.split(" ").map((word): Token => {
            if (word === "(") return { type: "ParenOpen" };
            if (word === ")") return { type: "ParenClose" };
            if (word === "*") return { type: "Outcome", value: word };
            if (word.startsWith("{")) return { type: "Comment", value: word.slice(1, -1) };
            if (word.startsWith("$")) return { type: "Nag", value: word };
            if (word === "???") return { type: "Unparsed", value: word };
            return { type: "San", value: word };
        });
    const parse = (text: string) => parsePgnTokens(movetext(text));
    const root = (text: string) => parse(text).tree.root;

    test("a null move that opens a variation leaves no variation", () => {
        const { tree, losses } = parse("d4 Nf6 c4 e6 Nc3 ( -- d5 ) Bb4 *");
        expect(tree.root).toEqual(root("d4 Nf6 c4 e6 Nc3 Bb4 *"));
        expect(losses).toEqual(["Unplayable move", "Content after unplayable move"]);
    });

    test("a variation keeps the moves before the null move and its parent line goes on", () => {
        expect(root("d4 Nf6 c4 e6 Nc3 ( Nf3 -- g3 ( g4 ) {idea} $1 ) Bb4 *")).toEqual(
            root("d4 Nf6 c4 e6 Nc3 ( Nf3 ) Bb4 *"),
        );
    });

    test("the main line ends before its unplayable move, with everything that follows as loss", () => {
        const { tree, losses, moveLegalityFailures } = parse(
            "e4 e5 Nf5 {typo} $1 ( Nf3 Nc6 * ) Nc6 ??? Bb5 *",
        );
        expect(tree.root).toEqual(root("e4 e5 *"));
        expect(losses.filter((loss) => loss === "Content after unplayable move")).toHaveLength(8);
        expect(moveLegalityFailures.map(({ reason }) => reason)).toEqual([
            "Unplayable move",
            "Unparsed content",
        ]);
    });

    test("a failure says whether it cuts the main line short", () => {
        const flags = (text: string) =>
            parse(text).moveLegalityFailures.map(({ mainLine }) => mainLine);
        expect(flags("e4 e5 -- Nc6 *")).toEqual([true]);
        expect(flags("e4 e5 Nf3 ( Bc4 -- ( Qh5 Ke4 ) d3 ) Nc6 *")).toEqual([false]);
        expect(flags("e4 ( d4 ( c4 ??? ) d5 -- ) e5 *")).toEqual([false, false]);
        expect(flags("e4 ( d4 -- ??? ) e5 *")).toEqual([false, false]);
        // A variation that opens a sideline is no main line either.
        expect(flags("e4 ( ( c4 -- ) d4 ) e5 *")).toEqual([false]);
        expect(flags("e4 ??? e5 *")).toEqual([true]);
        // Nothing stands before this variation, so it becomes the main line.
        expect(flags("( e4 -- ) *")).toEqual([true]);
    });

    test("a playable variation and a line with unread text keep their moves", () => {
        const [, d5] = root("d4 Nf6 c4 e6 Nc3 ( d5 ) Bb4 *").children[0].children[0].children[0]
            .children[0].children;
        expect(d5.san).toBe("d5");
        expect(root("e4 ??? e5 *")).toEqual(root("e4 e5 *"));
    });
});

test("utf8ByteLength counts 1-byte, 2-byte, 3-byte, 4-byte surrogate pairs, and lone surrogates", () => {
    expect(utf8ByteLength("abc")).toBe(3);
    expect(utf8ByteLength("é")).toBe(2);
    expect(utf8ByteLength("♔")).toBe(3);
    expect(utf8ByteLength("😀")).toBe(4);
    expect(utf8ByteLength("\ud800")).toBe(3);
    expect(utf8ByteLength("\udc00")).toBe(3);
    expect(utf8ByteLength("aé♔😀\ud800")).toBe(1 + 2 + 3 + 4 + 3);
});

test("writePGN wraps movetext over MAX_PGN_MOVETEXT_LINE_BYTES into lines under the limit and re-parses identically", async () => {
    mockCommentLexer();
    const tree = defaultTree();
    let cur = tree.root;
    const [pos] = positionFromFen(INITIAL_FEN);
    if (!pos) throw new Error("Invalid start");
    const cycle = ["Nf3", "Nf6", "Ng1", "Ng8"];
    // ~1,800 plies with short comments -> > 100 KiB of movetext, well over 64 KiB.
    for (let i = 0; i < 1800; i++) {
        const san = cycle[i % cycle.length];
        const move = parseUci(
            san === "Nf3" ? "g1f3" : san === "Nf6" ? "g8f6" : san === "Ng1" ? "f3g1" : "f6g8",
        )!;
        pos.play(move);
        const child = createNode({
            fen: makeFen(pos.toSetup()),
            move,
            san,
            halfMoves: i + 1,
        });
        child.comment = `note ${i} keeps words together inside comment`;
        cur.children.push(child);
        cur = child;
    }

    const pgn = getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers });
    const [, movetext] = pgn.split("\n\n");
    expect(utf8ByteLength(movetext)).toBeGreaterThan(MAX_PGN_MOVETEXT_LINE_BYTES);

    const lines = movetext.split("\n");
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
        expect(utf8ByteLength(line)).toBeLessThan(MAX_PGN_MOVETEXT_LINE_BYTES);
        // Never breaks inside a comment: brace depth must stay balanced on every line.
        expect(line.split("{").length).toBe(line.split("}").length);
    }

    const reparsed = await parsePGN(pgn);
    expect(reparsed.root).toEqual(tree.root);
});

test("writePGN keeps ordinary games byte-identical without extra movetext newlines", async () => {
    mockCommentLexer();
    const tree = await parsePGN("1. e4 e5 2. Nf3 Nc6 (2... d6 3. d4) 3. Bb5 a6 *");
    const pgn = getPGN(tree.root, { ...ALL_MARKUPS, headers: tree.headers });
    const [, movetext] = pgn.split("\n\n");
    expect(movetext).not.toContain("\n");
    expect(movetext).toBe("1. e4 e5 2. Nf3 Nc6  (2... d6  3. d4) 3. Bb5 a6 *");
});

test("position ranks round-trip beside their names; unnamed and second ranks are dropped", async () => {
    mockCommentLexer();
    const parsed = await parsePGN(
        "1. e4 {[%crname Open] [%crorder 2]} {[%crorder 5] [%crorder x]} (1. d4 {[%crorder 1] Queen}) (1. c4 {[%crorder 3] [%crname English]}) (1. Nf3 {[%crorder 4]} {[%crname Reti]}) *",
    );
    const [e4, d4, c4, nf3] = parsed.root.children;
    expect(e4.positionOrder).toBe(2);
    // A second well-formed rank is dropped; a malformed one stays verbatim and is ignored.
    expect(e4.commands).toBe("[%crorder x]");
    expect(d4.positionOrder).toBeUndefined();
    expect(d4.commands).toBeUndefined();
    expect(d4.comment).toBe("Queen");
    expect(c4.positionName).toBe("English");
    expect(c4.positionOrder).toBe(3);
    // A rank in a comment before the one that names the move counts for nothing.
    expect(nf3.positionName).toBe("Reti");
    expect(nf3.positionOrder).toBeUndefined();

    const saved = getPGN(parsed.root, { ...ALL_MARKUPS, headers: parsed.headers });
    expect(saved).toContain("{[%crname Open] [%crorder 2] [%crorder x] }");
    expect(saved).toContain("{[%crname English] [%crorder 3] }");
    const reparsed = await parsePGN(saved);
    expect(reparsed.root).toEqual(parsed.root);

    // Naming the unranked move gives it no rank: nothing was kept that could become one.
    d4.positionName = "Queen pawn";
    const named = await parsePGN(getPGN(parsed.root, { ...ALL_MARKUPS, headers: parsed.headers }));
    expect(named.root.children[1].positionName).toBe("Queen pawn");
    expect(named.root.children[1].positionOrder).toBeUndefined();

    // A save that leaves the Coach's marks out still carries the rank with the name.
    const withoutCoach = getPGN(parsed.root, {
        ...ALL_MARKUPS,
        headers: parsed.headers,
        coachMarks: "omit",
    });
    expect(withoutCoach).toContain("[%crname English] [%crorder 3]");
});

test("folder marks round-trip; a repeated one is dropped and an unreadable one kept verbatim", async () => {
    mockCommentLexer();
    const parsed = await parsePGN(
        "1. e4 {[%crfolder Smith]} {[%crfolder Jones] [%crfolder Main]} e5 {[%crfolder]} (1... c5 {[%crname Sicilian] [%crfolder Jones]}) *",
    );
    const e4 = parsed.root.children[0];
    const [e5, c5] = e4.children;
    expect(e4.folder).toBe("Smith");
    // A second readable mark of the move is dropped; "Main" is no folder name and stays verbatim.
    expect(e4.commands).toBe("[%crfolder Main]");
    expect(e5.folder).toBe("");
    expect(c5).toMatchObject({ positionName: "Sicilian", folder: "Jones" });
    expect(parsed.root.folder).toBeUndefined();

    const saved = getPGN(parsed.root, { ...ALL_MARKUPS, headers: parsed.headers });
    expect(saved).toContain("{[%crfolder Smith] [%crfolder Main] }");
    expect(saved).toContain("{[%crfolder] }");
    expect(saved).toContain("{[%crname Sicilian] [%crfolder Jones] }");
    const reparsed = await parsePGN(saved);
    expect(reparsed.root).toEqual(parsed.root);

    // A save without the Coach's marks still carries the folder.
    const withoutCoach = getPGN(parsed.root, {
        ...ALL_MARKUPS,
        headers: parsed.headers,
        coachMarks: "omit",
    });
    expect(withoutCoach).toContain("[%crname Sicilian] [%crfolder Jones]");
});
