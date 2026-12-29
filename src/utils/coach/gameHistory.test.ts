import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, DbGameLookup, GameListQuery, NormalizedGame } from "@/bindings";
import { lex } from "@/state/tests/lexPgn";
import { parsePGN } from "@/utils/chess";
import {
    commentChars,
    type HistoryScanDeps,
    type HistoryScanOutcome,
    MAX_LOOKED_AT_GAMES,
    MAX_QUALIFYING_GAMES,
    MIN_COMMENT_CHARS,
    readGameKey,
    scanGameHistory,
    withoutComputerAnalysis,
} from "./gameHistory";

const mocks = vi.hoisted(() => ({ lexPgn: vi.fn() }));

vi.mock("@/platform/tauri", () => ({ tauri: { lexPgn: mocks.lexPgn } }));

beforeEach(() => {
    mocks.lexPgn.mockReset().mockImplementation(async (pgn: string) => lex(pgn));
});

const DATABASE = { kind: "file", path: "/games/mine.db3" } as unknown as DatabaseHandle;
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const ME = new Set(["me"]);
/** Move text the scripted parser refuses. */
const UNPARSABLE = "unparsable";

/** The outcome of a listing that ended normally; any other end fails the test. */
function done(outcome: HistoryScanOutcome) {
    if (outcome.status !== "done") throw new Error(`the listing ended ${outcome.status}`);
    return outcome;
}

/** A comment of exactly `chars` characters. */
const words = (chars: number) => "w".repeat(chars);

/** Distinct legal move texts: `index` knight round trips, then 1. e4 e5. */
function moveText(index: number, comment = words(MIN_COMMENT_CHARS)): string {
    const shuffle = "Nf3 Nf6 Ng1 Ng8 ".repeat(index);
    return `${shuffle}e4 {${comment}} e5`;
}

type Row = {
    id: number;
    white?: string;
    black?: string;
    moves?: string;
    load?: "missing" | "throws" | "unparsable" | "cancelled";
};

function normalized(row: Row): NormalizedGame {
    return {
        id: row.id,
        fen: START,
        event: "Club",
        event_id: 1,
        site: "",
        site_id: 1,
        date: "2026.11.01",
        white: row.white ?? "Me",
        white_id: 1,
        black: row.black ?? "Rival",
        black_id: 2,
        result: "1-0",
        moves: row.moves ?? moveText(row.id),
    } as NormalizedGame;
}

/** Scripted listing, loads and note query over `rows` (newest first). */
function deps(
    rows: Row[],
    { withNote = new Set<string>(), notesFail = false } = {},
): HistoryScanDeps & { batches: number[]; loads: number[] } {
    const batches: number[] = [];
    const loads: number[] = [];
    return {
        batches,
        loads,
        getGames: async (_db, query: GameListQuery) => {
            const page = query.options?.page ?? 1;
            const pageSize = query.options?.pageSize ?? 100;
            const start = (page - 1) * pageSize;
            return { data: rows.slice(start, start + pageSize).map(normalized), count: null };
        },
        getDbGame: async (_db, id): Promise<DbGameLookup> => {
            loads.push(id);
            const row = rows.find((item) => item.id === id)!;
            if (row.load === "missing") return { kind: "missing" };
            if (row.load === "throws") throw new Error(`load failed ${id}`);
            if (row.load === "cancelled") throw new DOMException("aborted", "AbortError");
            const game = normalized(row);
            if (row.load === "unparsable")
                return { kind: "found", game: { ...game, moves: UNPARSABLE } };
            return { kind: "found", game };
        },
        parsePgn: async (pgn, fen, options) => {
            if (pgn === UNPARSABLE) throw new Error("the game could not be parsed");
            return parsePGN(pgn, fen, options);
        },
        gameNotesExist: async (keys) => {
            batches.push(keys.length);
            if (notesFail) throw { kind: "notebook", code: "storage" };
            return keys.map((key) => withNote.has(key));
        },
    };
}

describe("the sentences of Lichess's computer analysis (step 8, R2.1)", () => {
    // The forms lila writes (modules/tree/src/main/Advice.scala, makeComment; Info.scala,
    // evalComment): optional "(<eval> → <eval>) ", the judgement or mate description and ".",
    // optional " <SAN> was best.".
    test.each([
        ["(0.15 → 0.83) Inaccuracy. Nf3 was best.", ""],
        ["(-0.35 → 2.07) Mistake. Qe2 was best.", ""],
        ["(1.20 → -3.40) Blunder. exd5 was best.", ""],
        ["(-0.80 → Mate in 3) Checkmate is now unavoidable. Kh1 was best.", ""],
        ["(Mate in 4 → 1.50) Lost forced checkmate sequence. Qxf7+ was best.", ""],
        ["(0.40) Inaccuracy.", ""],
        ["Mistake. f4 was best.", ""],
        ["Blunder. O-O was best.", ""],
        ["(0.12 → 1.45) Mistake. Rd1 was best. I saw the pin too late.", "I saw the pin too late."],
        ["Inaccuracy. e8=Q+ was best.\nMy plan was wrong.", "My plan was wrong."],
        // As Studio once saved an edited comment.
        [String.raw`\(0.12 → 1.45\) Mistake. Rd1 was best. Too late.`, "Too late."],
    ])("%j becomes %j", (comment, kept) => {
        expect(withoutComputerAnalysis(comment)).toBe(kept);
    });

    test.each([
        // The player's own words that only resemble a judgement stay.
        "Mistake. I should have castled.",
        "Blunder!",
        "A mistake. f4 was best.",
        "I think (0.15 → 0.83) Inaccuracy. Nf3 was best.",
        // Another language or shape is left alone.
        "Fehler. f4 war besser.",
        "(0,15 → 0,83) Ungenauigkeit. Sf3 war besser.",
        "",
    ])("%j stays as it is", (comment) => {
        expect(withoutComputerAnalysis(comment)).toBe(comment);
    });

    test("the same cleaned text is counted and sent: a game with only analysis sentences does not qualify", async () => {
        const analysis = "(0.15 → 0.83) Inaccuracy. Nf3 was best.";
        // 40 characters of analysis sentence alone: not the player's words, not counted.
        const onlyAnalysis = `e4 {${analysis}} e5 {(0.10 → 1.20) Mistake. Nc3 was best.}`;
        const mine = words(MIN_COMMENT_CHARS);
        const withMine = `Nf3 Nf6 Ng1 Ng8 e4 {${analysis} ${mine}} e5`;
        const outcome = done(
            await scanGameHistory(
                DATABASE,
                ME,
                deps([
                    { id: 1, moves: onlyAnalysis },
                    { id: 2, moves: withMine },
                ]),
            ),
        );
        expect(outcome.counts.noComments).toBe(1);
        expect(outcome.games.map((game) => game.gameId)).toEqual([2]);
        const text = outcome.games[0].text;
        expect(text).toContain(mine);
        expect(text).not.toContain("Inaccuracy");
        expect(text).not.toContain("was best");
        expect(text).not.toContain("→");
    });

    test("a scan with sourceId attaches origin on the snapshot", async () => {
        const mine = words(MIN_COMMENT_CHARS);
        const outcome = done(
            await scanGameHistory(DATABASE, ME, deps([{ id: 4, moves: `e4 {${mine}} e5` }]), {
                sourceId: "database:mine.db3",
            }),
        );
        expect(outcome.games).toHaveLength(1);
        expect(outcome.games[0].snapshot.sourceId).toBe("database:mine.db3");
        expect(outcome.games[0].snapshot.contentId).toMatch(/^[0-9a-f]{64}$/);
        expect(outcome.games[0].snapshot.rowNumberHint).toBe(4);
    });

    test("the Coach's comments and line marks are left out of the player's words", async () => {
        const mine = words(MIN_COMMENT_CHARS);
        const moves = `e4 {[%crcoach Takes the centre.] ${mine}} e5 (c5 {[%crcoachline] [%crcoach Sharper.]}) Nf3`;
        const outcome = done(await scanGameHistory(DATABASE, ME, deps([{ id: 1, moves }])));
        expect(outcome.games.map((game) => game.gameId)).toEqual([1]);
        const text = outcome.games[0].text;
        expect(text).toContain(mine);
        expect(text).not.toMatch(/crcoach|Coach|centre|Sharper/);
    });

    test("a game whose side lines are dropped for size counts the main line's cleaned comments", async () => {
        // The side line's comment makes the whole game too long, so the sent text has the main
        // line only: 39 characters of the player's words beside an analysis sentence.
        const moves = `e4 (d4 {${words(30 * 1024)}}) e5 {(0.10 → 1.20) Mistake. Nc3 was best. ${words(MIN_COMMENT_CHARS - 1)}}`;
        const outcome = done(await scanGameHistory(DATABASE, ME, deps([{ id: 1, moves }])));
        expect(outcome.games).toEqual([]);
        expect(outcome.counts.noComments).toBe(1);
    });
});

describe("the qualifying rule", () => {
    test("comment characters count every comment and starting comment, the variations only when asked", async () => {
        const tree = await parsePGN("{Start} 1. e4 {abc} (1. d4 {in a side line}) e5 {de}", START);
        expect(commentChars(tree.root, false)).toBe("Start".length + 3 + 2);
        expect(commentChars(tree.root, true)).toBe(
            "Start".length + 3 + 2 + "in a side line".length,
        );
    });

    test("another player's game, 39 and 40 characters, a starting comment, and comments only in a dropped variation", async () => {
        const rows: Row[] = [
            { id: 1, white: "Someone", black: "Else" },
            { id: 2, moves: moveText(2, words(MIN_COMMENT_CHARS - 1)) },
            { id: 3, moves: moveText(3, words(MIN_COMMENT_CHARS)) },
            { id: 4, moves: `{${words(MIN_COMMENT_CHARS)}} ${moveText(4, "")}`.replace("{}", "") },
            // The side line's comment fits only in the whole game, which is too long to send.
            {
                id: 5,
                moves: `e4 (d4 {${words(30 * 1024)}}) e5 {${words(MIN_COMMENT_CHARS - 1)}}`,
            },
            { id: 6, white: "Rival", black: "Me" },
        ];
        const outcome = done(await scanGameHistory(DATABASE, ME, deps(rows)));
        expect(outcome.games.map((game) => game.gameId)).toEqual([3, 4, 6]);
        expect(outcome.games.find((game) => game.gameId === 6)?.userSide).toBe("black");
        expect(outcome.games[0].userSide).toBe("white");
        expect(outcome.games[0].text).toContain(words(MIN_COMMENT_CHARS));
        expect(outcome.counts).toMatchObject({
            lookedAt: 6,
            notOwn: 1,
            noComments: 2,
            tooLong: 0,
            unreadable: 0,
        });
    });

    test("a game too long with its own comments is left out as too long, never sent without them", async () => {
        const rows: Row[] = [{ id: 1, moves: moveText(1, words(30 * 1024)) }];
        const outcome = await scanGameHistory(DATABASE, ME, deps(rows));
        expect(outcome).toMatchObject({ status: "done", games: [], counts: { tooLong: 1 } });
    });

    test("a game with a note is left out, and of two games with the same moves the newer is kept", async () => {
        const rows: Row[] = [
            { id: 10, moves: moveText(1) },
            { id: 11, moves: moveText(1, words(60)) },
            { id: 12, moves: moveText(2) },
        ];
        const first = done(await scanGameHistory(DATABASE, ME, deps(rows)));
        expect(first.games.map((game) => game.gameId)).toEqual([10, 12]);
        expect(first.counts.sameMoves).toBe(1);

        const keyOf12 = first.games[1].analysisKey;
        const second = await scanGameHistory(
            DATABASE,
            ME,
            deps(rows, { withNote: new Set([keyOf12]) }),
        );
        expect(done(second)).toMatchObject({ counts: { hasNote: 1 } });
        expect(done(second).games.map((game) => game.gameId)).toEqual([10]);
    });
});

describe("the listing", () => {
    test(`ends after ${MAX_LOOKED_AT_GAMES} games looked at`, async () => {
        const rows: Row[] = Array.from({ length: MAX_LOOKED_AT_GAMES + 50 }, (_, index) => ({
            id: index + 1,
            white: "Someone",
            black: "Else",
        }));
        const outcome = await scanGameHistory(DATABASE, ME, deps(rows));
        expect(outcome).toMatchObject({
            status: "done",
            counts: { lookedAt: MAX_LOOKED_AT_GAMES, notOwn: MAX_LOOKED_AT_GAMES },
        });
    });

    test(`ends at ${MAX_QUALIFYING_GAMES} games found, asking for notes in batches that never pass it`, async () => {
        const rows: Row[] = Array.from({ length: MAX_QUALIFYING_GAMES + 5 }, (_, index) => ({
            id: index + 1,
            moves: moveText(index),
        }));
        const scripted = deps(rows);
        const outcome = done(await scanGameHistory(DATABASE, ME, scripted));
        expect(outcome.games).toHaveLength(MAX_QUALIFYING_GAMES);
        expect(outcome.counts.lookedAt).toBe(MAX_QUALIFYING_GAMES);
        expect(scripted.batches).toEqual([MAX_QUALIFYING_GAMES]);
    }, 60_000);

    test("a game that cannot be loaded, is missing or cannot be parsed is counted with the last error", async () => {
        const rows: Row[] = [
            { id: 1 },
            { id: 2, load: "throws" },
            { id: 3, load: "missing" },
            { id: 4 },
        ];
        const outcome = await scanGameHistory(DATABASE, ME, deps(rows));
        expect(outcome).toMatchObject({
            status: "done",
            counts: { unreadable: 2 },
            lastError: { kind: "missing" },
        });
        expect(done(outcome).games.map((game) => game.gameId)).toEqual([1, 4]);

        const unparsable = await scanGameHistory(
            DATABASE,
            ME,
            deps([{ id: 1 }, { id: 2, load: "unparsable" }]),
        );
        expect(unparsable).toMatchObject({ status: "done", counts: { unreadable: 1 } });
    });

    test("ten unreadable games in a row fail the listing with the last error", async () => {
        const rows: Row[] = [
            { id: 1 },
            ...Array.from({ length: 10 }, (_, index) => ({
                id: index + 2,
                load: "throws" as const,
            })),
            { id: 20 },
        ];
        const scripted = deps(rows);
        const outcome = await scanGameHistory(DATABASE, ME, scripted);
        expect(outcome).toMatchObject({ status: "failed", counts: { unreadable: 10 } });
        expect(outcome).toMatchObject({
            error: { kind: "error", error: expect.objectContaining({ message: "load failed 11" }) },
        });
        expect(scripted.loads).not.toContain(20);
    });

    test("a source of three games that loads none fails; a source without games ends normally", async () => {
        const rows: Row[] = [1, 2, 3].map((id) => ({ id, load: "throws" as const }));
        expect(await scanGameHistory(DATABASE, ME, deps(rows))).toMatchObject({
            status: "failed",
            counts: { lookedAt: 3, unreadable: 3 },
        });
        expect(await scanGameHistory(DATABASE, ME, deps([]))).toMatchObject({
            status: "done",
            games: [],
            counts: { lookedAt: 0 },
            lastError: null,
        });
    });

    test("a cancelled load ends the listing as cancelled, and so does an abort", async () => {
        expect(
            await scanGameHistory(
                DATABASE,
                ME,
                deps([{ id: 1 }, { id: 2, load: "cancelled" }, { id: 3 }]),
            ),
        ).toEqual({ status: "cancelled" });

        const controller = new AbortController();
        const scripted = deps([{ id: 1 }, { id: 2 }]);
        const getDbGame = scripted.getDbGame;
        scripted.getDbGame = async (db, id, options) => {
            const answer = await getDbGame(db, id, options);
            controller.abort();
            return answer;
        };
        const progress = vi.fn();
        expect(
            await scanGameHistory(DATABASE, ME, scripted, {
                signal: controller.signal,
                onProgress: progress,
            }),
        ).toEqual({ status: "cancelled" });
        expect(scripted.loads).toEqual([1]);
    });

    test("an abort while the note query runs ends the listing as cancelled", async () => {
        const controller = new AbortController();
        const scripted = deps([{ id: 1 }]);
        scripted.gameNotesExist = async (keys) => {
            controller.abort();
            return keys.map(() => false);
        };
        expect(
            await scanGameHistory(DATABASE, ME, scripted, { signal: controller.signal }),
        ).toEqual({
            status: "cancelled",
        });
    });

    test("rows of a failing page that cannot be read are counted with their error", async () => {
        const scripted = deps([{ id: 1 }, { id: 2 }]);
        const serve = scripted.getGames;
        scripted.getGames = async (db, query, options) => {
            const pageSize = query.options?.pageSize ?? 100;
            const page = query.options?.page ?? 1;
            // The page fails as a whole; read row by row, the second row fails on its own.
            if (pageSize > 1) throw new Error("the page could not be read");
            if (page === 2) throw new Error("row 2 is damaged");
            return serve(db, query, options);
        };
        const outcome = done(await scanGameHistory(DATABASE, ME, scripted));
        expect(outcome.counts.unreadable).toBe(1);
        expect(outcome.counts.lookedAt).toBe(2);
        expect(outcome.lastError).toMatchObject({
            kind: "error",
            error: expect.objectContaining({ message: "row 2 is damaged" }),
        });
        expect(outcome.games.map((game) => game.gameId)).toEqual([1]);
    });

    test("a failed query for existing notes fails the listing and never counts as no note", async () => {
        const outcome = await scanGameHistory(DATABASE, ME, deps([{ id: 1 }], { notesFail: true }));
        expect(outcome).toMatchObject({ status: "notesFailed", counts: { hasNote: 0 } });
    });
});

describe("games read before without a stored note (f-20261229-26)", () => {
    const rows: Row[] = [{ id: 1 }, { id: 2 }, { id: 3 }];

    test("are left out and counted; a note of their own counts as that", async () => {
        const first = done(await scanGameHistory(DATABASE, ME, deps(rows))).games;
        const readBefore = new Set([readGameKey(first[0]), readGameKey(first[2])]);
        const outcome = done(
            await scanGameHistory(
                DATABASE,
                ME,
                deps(rows, { withNote: new Set([first[2].analysisKey]) }),
                { readBefore },
            ),
        );
        expect(outcome.games.map((game) => game.gameId)).toEqual([2]);
        expect(outcome.counts).toMatchObject({ lookedAt: 3, readBefore: 1, hasNote: 1 });
    });

    test("a game with a longer comment qualifies again", async () => {
        const [read] = done(await scanGameHistory(DATABASE, ME, deps([{ id: 1 }]))).games;
        const outcome = done(
            await scanGameHistory(
                DATABASE,
                ME,
                deps([{ id: 1, moves: moveText(1, words(MIN_COMMENT_CHARS + 1)) }]),
                { readBefore: new Set([readGameKey(read)]) },
            ),
        );
        expect(outcome.games).toHaveLength(1);
        expect(outcome.counts.readBefore).toBe(0);
    });

    test("the same text read from the other side is another reading", () => {
        expect(readGameKey({ text: "1. e4 e5", userSide: "white" })).not.toBe(
            readGameKey({ text: "1. e4 e5", userSide: "black" }),
        );
    });

    test("they take none of the places of a run", async () => {
        const many: Row[] = Array.from({ length: MAX_QUALIFYING_GAMES + 2 }, (_, index) => ({
            id: index + 1,
            moves: moveText(index),
        }));
        const first = done(await scanGameHistory(DATABASE, ME, deps(many.slice(0, 2)))).games;
        const outcome = done(
            await scanGameHistory(DATABASE, ME, deps(many), {
                readBefore: new Set(first.map(readGameKey)),
            }),
        );
        expect(outcome.games).toHaveLength(MAX_QUALIFYING_GAMES);
        expect(outcome.counts.readBefore).toBe(2);
    }, 60_000);
});
