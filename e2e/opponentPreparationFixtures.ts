import type { Token } from "../src/bindings/generated";
import {
    databaseLayoutCommands,
    filesWorkspaceCommands,
    filesWorkspaceFixture,
    type MockScenario,
} from "./fixtures";

export const repertoireFile = {
    ...filesWorkspaceFixture.pgnFile,
    handle: { id: { id: "prep-repertoire-file" }, kind: "fileWorkspace" as const },
    name: "Black vs e4",
    metadata: { type: "repertoire" as const, tags: [] },
    gameCount: 1,
    readError: null,
};

export const chapter0Pgn =
    '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "Sicilian Najdorf"]\n[Black "Mainline"]\n[Orientation "black"]\n[Result "*"]\n\n1. e4 (1. c4 e5) (1. b3) c5 2. Nf3 (2. Be2 Nf6) d6 3. d4 cxd4 4. Nxd4 *';

export const chapter0Tokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "Sicilian Najdorf" } },
    { type: "Header", value: { tag: "Black", value: "Mainline" } },
    { type: "Header", value: { tag: "Orientation", value: "black" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    { type: "San", value: "e4" },
    { type: "ParenOpen" },
    { type: "San", value: "c4" },
    { type: "San", value: "e5" },
    { type: "ParenClose" },
    { type: "ParenOpen" },
    { type: "San", value: "b3" },
    { type: "ParenClose" },
    { type: "San", value: "c5" },
    { type: "San", value: "Nf3" },
    { type: "ParenOpen" },
    { type: "San", value: "Be2" },
    { type: "San", value: "Nf6" },
    { type: "ParenClose" },
    { type: "San", value: "d6" },
    { type: "San", value: "d4" },
    { type: "San", value: "cxd4" },
    { type: "San", value: "Nxd4" },
    { type: "Outcome", value: "*" },
];

/** The same chapter saved without a color, so it counts as White. */
export const uncoloredChapter0Pgn = chapter0Pgn.replace('[Orientation "black"]\n', "");
export const uncoloredChapter0Tokens: Token[] = chapter0Tokens.filter(
    (token) => !(token.type === "Header" && token.value.tag === "Orientation"),
);

/** A second defence against 1. e4, in a chapter of its own after the Sicilian. */
const openGamePgn =
    '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "Open Game"]\n[Black "Petroff"]\n[Orientation "black"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nf6 *';

const openGameTokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "Open Game" } },
    { type: "Header", value: { tag: "Black", value: "Petroff" } },
    { type: "Header", value: { tag: "Orientation", value: "black" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    ...["e4", "e5", "Nf3", "Nf6"].map((san): Token => ({ type: "San", value: san })),
    { type: "Outcome", value: "*" },
];

/** A course that ends on White's move: the reply to 3. Bb5+ is missing. */
const openEndPgn =
    '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "Sicilian Najdorf"]\n[Black "Mainline"]\n[Orientation "black"]\n[Result "*"]\n\n1. e4 c5 2. Nf3 d6 3. Bb5+ *';

const openEndTokens: Token[] = [
    ...chapter0Tokens.slice(0, 4),
    ...["e4", "c5", "Nf3", "d6", "Bb5+"].map((san): Token => ({ type: "San", value: san })),
    { type: "Outcome", value: "*" },
];

export const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -";
export const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq -";
export const AFTER_E4_C5 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq -";
export const AFTER_NF3 = "rnbqkbnr/pp1ppppp/8/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq -";
export const AFTER_D6 = "rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq -";
const AFTER_BB5 = "rnbqkbnr/pp2pppp/3p4/1Bp5/4P3/5N2/PPPP1PPP/RNBQK2R b KQkq -";

export function stat(
    move: string,
    white: number,
    draw: number,
    black: number,
    last_played: string,
) {
    return {
        move,
        white,
        draw,
        black,
        unknown: 0,
        last_played,
        rating_bands: [],
        year_counts: [],
        recent: [],
    };
}

export function preparationCommands(
    revision = "e2e-opponent-prep-rev-1",
    {
        uncolored = false,
        secondDefence = false,
        openEnd = false,
    }: { uncolored?: boolean; secondDefence?: boolean; openEnd?: boolean } = {},
): NonNullable<MockScenario["commands"]> {
    const [pgn, tokens] = openEnd
        ? [openEndPgn, openEndTokens]
        : uncolored
          ? [uncoloredChapter0Pgn, uncoloredChapter0Tokens]
          : [chapter0Pgn, chapter0Tokens];
    const chapters = [{ pgn, stamp: "a".repeat(64), revision, present: true }];
    if (secondDefence) {
        chapters.push({ pgn: openGamePgn, stamp: "c".repeat(64), revision, present: true });
    }
    const positionRows = [
        {
            fen: START,
            openings: [stat("e4", 12, 4, 3, "2026.09.10"), stat("d4", 4, 2, 1, "2026.06.05")],
        },
        {
            fen: AFTER_E4,
            openings: [stat("c5", 8, 2, 2, "2026.09.10"), stat("e5", 4, 2, 1, "2026.07.02")],
        },
        {
            fen: AFTER_E4_C5,
            openings: [stat("Nf3", 5, 1, 1, "2026.09.10"), stat("Nc3", 2, 1, 1, "2026.08.15")],
        },
        {
            fen: AFTER_NF3,
            openings: [stat("d6", 4, 1, 1, "2026.09.10")],
        },
        {
            fen: AFTER_D6,
            openings: [stat("Bb5+", 4, 1, 1, "2026.09.10")],
        },
        ...(openEnd ? [{ fen: AFTER_BB5, openings: [stat("Bd7", 4, 1, 1, "2026.09.10")] }] : []),
    ];
    return {
        ...databaseLayoutCommands,
        ...filesWorkspaceCommands([[repertoireFile]], {
            list_file_workspace: { result: { entries: [repertoireFile], unread: [] } },
            count_pgn_games: { result: chapters.length },
            read_games: { pgnGames: chapters },
            read_game: { pgnGames: chapters },
            file_revision: { result: revision },
            lex_pgn: {
                pgnTokens: {
                    [pgn]: tokens,
                    [openGamePgn]: openGameTokens,
                },
            },
        }),
        get_progress: { result: null },
        search_positions_stats: { result: positionRows },
        // His own games, read beside the statistics to follow transpositions; none here.
        search_position: { result: [[], []] },
        // The repertoire views read the same rows as counts.
        search_positions_counts: {
            result: positionRows.map(({ fen, openings }) => ({ fen, moves: openings })),
        },
    };
}

/** Felix's case: a Dutch file reached by Poysti's games only through another move order. */
const dutchFile = {
    ...repertoireFile,
    handle: { id: { id: "prep-dutch-file" }, kind: "fileWorkspace" as const },
    name: "Dutch vs c4",
};

const dutchPgn =
    '[Event "?"]\n[Site "?"]\n[Date "????.??.??"]\n[Round "?"]\n[White "1.c4"]\n[Black "3.d3"]\n[Orientation "black"]\n[Result "*"]\n\n1. c4 f5 2. Nc3 Nf6 3. d3 g6 4. g3 Bg7 5. Bg2 O-O *';

const dutchTokens: Token[] = [
    { type: "Header", value: { tag: "White", value: "1.c4" } },
    { type: "Header", value: { tag: "Black", value: "3.d3" } },
    { type: "Header", value: { tag: "Orientation", value: "black" } },
    { type: "Header", value: { tag: "Result", value: "*" } },
    ...["c4", "f5", "Nc3", "Nf6", "d3", "g6", "g3", "Bg7", "Bg2", "O-O"].map(
        (san): Token => ({ type: "San", value: san }),
    ),
    { type: "Outcome", value: "*" },
];

const AFTER_C4 = "rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq -";
const AFTER_C4_F5 = "rnbqkbnr/ppppp1pp/8/5p2/2P5/8/PP1PPPPP/RNBQKBNR w KQkq -";
/** The file's 5. Bg2, his game's 5. d3. */
const DUTCH_JOINED = "rnbqk2r/ppppp1bp/5np1/5p2/2P5/2NP2P1/PP2PPBP/R1BQK1NR b KQkq -";
const DUTCH_CASTLED = "rnbq1rk1/ppppp1bp/5np1/5p2/2P5/2NP2P1/PP2PPBP/R1BQK1NR w KQ -";
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export function dutchPreparationCommands(
    revision = "e2e-opponent-prep-dutch-1",
): NonNullable<MockScenario["commands"]> {
    const chapters = [{ pgn: dutchPgn, stamp: "b".repeat(64), revision, present: true }];
    const positionRows = [
        { fen: START, openings: [stat("c4", 1, 1, 0, "2024.11.10")] },
        { fen: AFTER_C4, openings: [stat("f5", 1, 1, 0, "2024.11.10")] },
        { fen: AFTER_C4_F5, openings: [stat("g3", 1, 1, 0, "2024.11.10")] },
        { fen: DUTCH_JOINED, openings: [stat("O-O", 0, 1, 0, "2022.11.20")] },
        { fen: DUTCH_CASTLED, openings: [stat("*", 0, 1, 0, "2022.11.20")] },
    ];
    return {
        ...databaseLayoutCommands,
        ...filesWorkspaceCommands([[dutchFile]], {
            list_file_workspace: { result: { entries: [dutchFile], unread: [] } },
            count_pgn_games: { result: 1 },
            read_games: { pgnGames: chapters },
            read_game: { pgnGames: chapters },
            file_revision: { result: revision },
            lex_pgn: { pgnTokens: { [dutchPgn]: dutchTokens } },
        }),
        get_progress: { result: null },
        search_positions_stats: { result: positionRows },
        search_positions_counts: {
            result: positionRows.map(({ fen, openings }) => ({ fen, moves: openings })),
        },
        // Poysti–Jakel 2022 reaches the file through 2. g3; the 2024 game leaves it.
        search_position: {
            result: [
                [],
                [
                    {
                        fen: START_FEN,
                        moves: "1. c4 f5 2. g3 Nf6 3. Bg2 g6 4. Nc3 Bg7 5. d3 O-O *",
                    },
                    { fen: START_FEN, moves: "1. c4 f5 2. g3 e6 3. Bg2 Nf6 *" },
                ],
            ],
        },
    };
}
