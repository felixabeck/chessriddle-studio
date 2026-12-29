import { beforeEach, describe, expect, test, vi } from "vitest";
import type {
    DatabaseHandle,
    DbGameLookup,
    GameListQuery,
    NormalizedGame,
    TrackingSheetEntry,
} from "@/bindings";
import { lex } from "@/state/tests/lexPgn";
import { parsePGN } from "@/utils/chess";
import {
    candidateFor,
    comparableName,
    loadSheetGame,
    matchAndLoad,
    MAX_SHEET_CANDIDATES,
    matchSheetEntries,
    opponentMatches,
    resolveMatch,
    sheetDayKey,
    type SheetGameLoadDeps,
} from "./trackingSheet";

const mocks = vi.hoisted(() => ({ lexPgn: vi.fn() }));

vi.mock("@/platform/tauri", () => ({ tauri: { lexPgn: mocks.lexPgn } }));

beforeEach(() => {
    mocks.lexPgn.mockReset().mockImplementation(async (pgn: string) => lex(pgn));
});

const DATABASE = { kind: "file", path: "/games/mine.db3" } as unknown as DatabaseHandle;
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const ME = new Set(["felix beck"]);

function row(fields: Partial<NormalizedGame> & { id: number }): NormalizedGame {
    return {
        fen: START,
        event: "Vereinsmeisterschaft",
        event_id: 1,
        site: "",
        site_id: 1,
        date: "2026.10.29",
        white: "Prassas, Nikolaos",
        white_id: 1,
        black: "Beck, Felix",
        black_id: 2,
        result: "0-1",
        moves: "e4 c6 d4 d5",
        ...fields,
    } as NormalizedGame;
}

function entry(fields: Partial<TrackingSheetEntry> = {}): TrackingSheetEntry {
    return {
        day: "2026-10-29",
        dateText: "29.10.26",
        opponent: "Prassas 2005",
        color: "black",
        result: "win",
        event: "Vereinsm FOR",
        conclusion: "Zeiteinteilung mittel.",
        takeaways: [],
        shortened: false,
        ...fields,
    };
}

describe("names, days and the player's result (O2)", () => {
    test("the sheet's opponent names the PGN surname; digit words and diacritics do not count", () => {
        expect(opponentMatches("Prassas 2005", "Prassas, Nikolaos")).toBe(true);
        expect(opponentMatches("Prassas", "Nikolaos Prassas")).toBe(true);
        expect(opponentMatches("Müller", "Mueller, Hans")).toBe(false);
        expect(opponentMatches("Muller", "Müller, Hans")).toBe(true);
        expect(opponentMatches("Strauss (1850)", "Strauß, Eva")).toBe(true);
        expect(opponentMatches("van der Berg", "van der Berg, Jan")).toBe(true);
        expect(opponentMatches("Berg", "van der Berg, Jan")).toBe(false);
        expect(opponentMatches("Boos", "Prassas, Nikolaos")).toBe(false);
        expect(opponentMatches("2005", "2005")).toBe(false);
    });

    test("letters that do not decompose are compared as their plain spelling", () => {
        expect(comparableName("ẞßØŁĐÐÞÆŒıİ Жё")).toBe("ssssolddthaeoeii же");
    });

    test("the sheet's day becomes the review date key", () => {
        expect(sheetDayKey("2026-10-29")).toBe("20261029");
        expect(sheetDayKey("29.10.26")).toBeNull();
        expect(sheetDayKey(null)).toBeNull();
    });

    test("the mandate row: 29.10.26 against the PGN date, Black and 0-1 as the player's win", () => {
        expect(candidateFor(entry(), row({ id: 1 }), ME)).toEqual({
            row: row({ id: 1 }),
            side: "black",
        });
    });

    test("a different day, a partial PGN date, the other colour or the other result is no candidate", () => {
        expect(candidateFor(entry(), row({ id: 1, date: "2026.10.30" }), ME)).toBeNull();
        expect(candidateFor(entry(), row({ id: 1, date: "2026.10.??" }), ME)).toBeNull();
        expect(candidateFor(entry(), row({ id: 1, date: null }), ME)).toBeNull();
        expect(candidateFor(entry({ color: "white" }), row({ id: 1 }), ME)).toBeNull();
        expect(candidateFor(entry({ result: "loss" }), row({ id: 1 }), ME)).toBeNull();
        // A row without one of the three results counts as not stated.
        expect(
            candidateFor(entry({ result: "loss" }), row({ id: 1, result: "*" }), ME),
        ).not.toBeNull();
        // Not the player's own game.
        expect(candidateFor(entry(), row({ id: 1, black: "Someone, Else" }), ME)).toBeNull();
        // Nothing stated but the opponent and the day still matches.
        expect(
            candidateFor(entry({ color: null, result: null }), row({ id: 1 }), ME),
        ).not.toBeNull();
    });

    test("one candidate matches, several dated ones are a choice, none or several undated are none", () => {
        const one = { row: row({ id: 1 }), side: "black" as const };
        const many = Array.from({ length: MAX_SHEET_CANDIDATES + 1 }, (_, id) => ({
            row: row({ id }),
            side: "black" as const,
        }));
        expect(resolveMatch(entry(), [one])).toEqual({ kind: "matched", candidate: one });
        expect(resolveMatch(entry(), [])).toEqual({ kind: "none", reason: "notFound" });
        expect(resolveMatch(entry(), many)).toEqual({
            kind: "choose",
            candidates: many.slice(0, MAX_SHEET_CANDIDATES),
            more: true,
        });
        expect(resolveMatch(entry(), many.slice(1))).toMatchObject({ kind: "choose", more: false });
        expect(resolveMatch(entry({ day: null }), [one])).toEqual({
            kind: "matched",
            candidate: one,
        });
        expect(resolveMatch(entry({ day: null }), many.slice(0, 2))).toEqual({
            kind: "none",
            reason: "severalUndated",
        });
    });
});

function listing(rows: NormalizedGame[], fail = false) {
    return {
        getGames: async (_db: DatabaseHandle, query: GameListQuery) => {
            if (fail) throw new Error("listing failed");
            const page = query.options?.page ?? 1;
            const pageSize = query.options?.pageSize ?? 100;
            const start = (page - 1) * pageSize;
            const inRange = rows.filter(
                ({ date }) =>
                    (!query.startDate || (date ?? "") >= query.startDate) &&
                    (!query.endDate || (date ?? "") <= query.endDate),
            );
            return { data: inRange.slice(start, start + pageSize), count: null };
        },
    };
}

describe("matching over a source (O2)", () => {
    test("each entry gets its game from one walk over the listing", async () => {
        const rows = [
            row({
                id: 3,
                date: "2026.11.15",
                white: "Beck, Felix",
                black: "Boos, Michael",
                result: "1-0",
            }),
            row({ id: 2 }),
            row({ id: 1, date: "2026.10.01", white: "Other, Player" }),
        ];
        const outcome = await matchSheetEntries(
            DATABASE,
            [
                entry(),
                entry({ day: "2026-11-15", opponent: "Boos", color: "white" }),
                entry({ opponent: "Nobody" }),
            ],
            ME,
            listing(rows),
        );
        expect(outcome.status).toBe("done");
        if (outcome.status !== "done") return;
        expect(outcome.matches[0]).toMatchObject({ kind: "matched", candidate: { side: "black" } });
        expect(outcome.matches[0].kind === "matched" && outcome.matches[0].candidate.row.id).toBe(
            2,
        );
        expect(outcome.matches[1].kind === "matched" && outcome.matches[1].candidate.row.id).toBe(
            3,
        );
        expect(outcome.matches[2]).toEqual({ kind: "none", reason: "notFound" });
    });

    test("a dated entry finds its game behind more newer games than one search looks at", async () => {
        // They lie between the two days the sheet names, so one search over both would miss the older.
        const others = Array.from({ length: 2_000 }, (_, index) =>
            row({
                id: index + 10,
                date: "2026.11.10",
                white: "Other, Player",
                black: "Third, Player",
            }),
        );
        const rows = [row({ id: 2, date: "2026.11.15" }), ...others, row({ id: 1 })];
        const outcome = await matchSheetEntries(
            DATABASE,
            [
                entry(),
                entry({ day: null, opponent: "Boos" }),
                entry({ day: "2026-11-15" }),
                entry({ day: "2026-11-10" }),
            ],
            ME,
            listing(rows),
        );
        expect(outcome).toMatchObject({
            status: "done",
            matches: [
                { kind: "matched", candidate: { row: { id: 1 } } },
                { kind: "none", reason: "notAmongSearched", games: 2_000 },
                { kind: "matched", candidate: { row: { id: 2 } } },
                { kind: "none", reason: "notAmongSearched", games: 2_000 },
            ],
        });
    });

    test("a game that cannot be read is named for the entries of its day; the others are matched", async () => {
        const rows = [
            row({ id: 3, date: "2026.11.15" }),
            row({ id: 2, date: "2026.11.14", white: "Other, Player" }),
            row({ id: 4, date: "2026.11.14" }),
            row({ id: 1 }),
        ];
        const readable = listing(rows);
        const deps = {
            getGames: async (database: DatabaseHandle, query: GameListQuery) => {
                const page = await readable.getGames(database, query);
                if (page.data.some(({ id }) => id > 2)) throw new Error("unreadable row");
                return page;
            },
        };
        const days = ["2026-11-15", "2026-11-14", "2026-10-29"].map((day) => entry({ day }));
        const outcome = await matchSheetEntries(DATABASE, days, ME, deps);
        expect(outcome).toMatchObject({
            status: "done",
            matches: [
                { kind: "none", reason: "unreadable" },
                { kind: "none", reason: "unreadable" },
                { kind: "matched", candidate: { row: { id: 1 } } },
            ],
        });
    });

    test("a page that fails while no game is unreadable fails the matching too", async () => {
        const deps = {
            getGames: async (_database: DatabaseHandle, query: GameListQuery) => {
                if (query.options?.pageSize !== 1) throw new Error("busy");
                return { data: [], count: null };
            },
        };
        const outcome = await matchSheetEntries(DATABASE, [entry()], ME, deps);
        expect(outcome.status).toBe("failed");
    });

    test("a source that stops answering fails the matching, so it can be tried again", async () => {
        const readable = listing([row({ id: 1 })]);
        const deps = {
            getGames: async (database: DatabaseHandle, query: GameListQuery) => {
                if (query.startDate === "2026.10.28") throw new Error("the file is gone");
                return readable.getGames(database, query);
            },
        };
        const days = ["2026-10-29", "2026-10-28"].map((day) => entry({ day }));
        const outcome = await matchSheetEntries(DATABASE, days, ME, deps);
        expect(outcome).toMatchObject({ status: "failed", error: new Error("the file is gone") });
    });

    test("a failing listing is a failure, never no game found", async () => {
        const outcome = await matchSheetEntries(DATABASE, [entry()], ME, listing([], true));
        expect(outcome.status).toBe("failed");
    });

    test("a cancelled matching ends as cancelled", async () => {
        const controller = new AbortController();
        controller.abort();
        const outcome = await matchSheetEntries(
            DATABASE,
            [entry()],
            ME,
            listing([row({ id: 1 })]),
            {
                signal: controller.signal,
            },
        );
        expect(outcome).toEqual({ status: "cancelled" });
    });
});

function loads(game: NormalizedGame | "missing" | "throws" | "cancelled"): SheetGameLoadDeps {
    return {
        getDbGame: async (): Promise<DbGameLookup> => {
            if (game === "missing") return { kind: "missing" };
            if (game === "throws") throw new Error("load failed");
            if (game === "cancelled") throw new DOMException("aborted", "AbortError");
            return { kind: "found", game };
        },
        parsePgn: async (pgn, fen, options) => parsePGN(pgn, fen, options),
    };
}

describe("loading a matched game (O2)", () => {
    test("a game without any comment loads, its note seen from the player's side", async () => {
        const game = row({ id: 7, moves: "e4 c6 d4 d5 Nc3 dxe4" });
        const loaded = await loadSheetGame(DATABASE, { row: game, side: "black" }, loads(game));
        expect(loaded.kind).toBe("loaded");
        if (loaded.kind !== "loaded") return;
        expect(loaded.game.snapshot.orientation).toBe("black");
        expect(loaded.game.snapshot.mainlineSan).toEqual(["e4", "c6", "d4", "d5", "Nc3", "dxe4"]);
        expect(loaded.game.snapshot.analysisKey).toMatch(/^[0-9a-f]{64}$/);
    });

    test("loadSheetGame attaches origin when sourceId is given", async () => {
        const game = row({ id: 7, moves: "e4 c6 d4 d5 Nc3 dxe4" });
        const loaded = await loadSheetGame(DATABASE, { row: game, side: "black" }, loads(game), {
            sourceId: "database:mine.db3",
        });
        expect(loaded.kind).toBe("loaded");
        if (loaded.kind !== "loaded") return;
        expect(loaded.game.snapshot.sourceId).toBe("database:mine.db3");
        expect(loaded.game.snapshot.contentId).toMatch(/^[0-9a-f]{64}$/);
        expect(loaded.game.snapshot.rowNumberHint).toBe(7);
    });

    test("a missing or unreadable row cannot be opened; a cancelled load is cancelled", async () => {
        const game = row({ id: 7 });
        expect(
            (await loadSheetGame(DATABASE, { row: game, side: "black" }, loads("missing"))).kind,
        ).toBe("unopenable");
        expect(
            (await loadSheetGame(DATABASE, { row: game, side: "black" }, loads("throws"))).kind,
        ).toBe("unopenable");
        expect(
            (
                await loadSheetGame(
                    DATABASE,
                    { row: game, side: "black" },
                    loads({ ...game, moves: "" }),
                )
            ).kind,
        ).toBe("unopenable");
        expect(
            (await loadSheetGame(DATABASE, { row: game, side: "black" }, loads("cancelled"))).kind,
        ).toBe("cancelled");
    });
});

describe("orientation and stored notes (CR1 repairs)", () => {
    test("a game played as White opens from White's side", async () => {
        const game = row({ id: 8, white: "Beck, Felix", black: "Boos, Michael", result: "1-0" });
        const loaded = await loadSheetGame(DATABASE, { row: game, side: "white" }, loads(game));
        expect(loaded.kind === "loaded" && loaded.game.snapshot.orientation).toBe("white");
    });

    const rows = [row({ id: 1 })];
    const deps = (notes: { exists?: () => Promise<boolean[]>; get?: () => Promise<unknown> }) => ({
        ...listing(rows),
        ...loads(rows[0]),
        gameNotesExist: notes.exists ?? (async (keys: string[]) => keys.map(() => true)),
        getGameNote: (notes.get ?? (async () => ({ conclusion: "Stored" }))) as never,
    });

    test("a stored note goes with its game", async () => {
        const outcome = await matchAndLoad(DATABASE, [entry()], ME, deps({}));
        expect(outcome.status === "done" && outcome.matches[0]).toMatchObject({
            kind: "matched",
            existing: { conclusion: "Stored" },
        });
    });

    test("matchAndLoad forwards sourceId onto the loaded snapshot", async () => {
        const outcome = await matchAndLoad(DATABASE, [entry()], ME, deps({}), {
            sourceId: "database:mine.db3",
        });
        expect(outcome.status).toBe("done");
        if (outcome.status !== "done") return;
        const match = outcome.matches[0];
        expect(match.kind).toBe("matched");
        if (match.kind !== "matched") return;
        expect(match.game.snapshot.sourceId).toBe("database:mine.db3");
        expect(match.game.snapshot.rowNumberHint).toBe(1);
    });

    test("a failing note query or note read fails the matching, never no note", async () => {
        const failing = async () => {
            throw new Error("storage");
        };
        for (const notes of [{ exists: failing }, { get: failing }]) {
            const outcome = await matchAndLoad(DATABASE, [entry()], ME, deps(notes));
            expect(outcome).toMatchObject({ status: "failed", stage: "notes" });
        }
    });
});
