import { beforeEach, describe, expect, test, vi } from "vitest";
import { ReviewCacheCommandError } from "@/platform/coach";
import { REVIEW_RULES_VERSION } from "@/utils/gameReview";
import type { ReviewPlatform } from "@/bindings";
import {
    buildGamesDigestFromWindows,
    buildGamesPacket,
    type DigestGameItem,
    formatDigestGameLine,
    formatDigestWindow,
    GAME_ID_LENGTH,
    GAME_LINE_MARKER,
    latestRatings,
    loadGamesDigest,
    loadGamesPacket,
    MAX_GAMES_DIGEST_BYTES,
    MAX_GAMES_PACKET_BYTES,
    MAX_PACKET_GAMES,
    platformLabel,
    ratingGroupLabel,
    shortGameId,
} from "./gamesDigest";
import { computeCoachInsights } from "./insights";
import type { ReviewedGameSummaryDocument } from "./reviewDocuments";
import reviewCacheSource from "../../../src-tauri/src/coach/review_cache.rs?raw";

const mocks = vi.hoisted(() => ({
    reviewCacheQueryReviewedWindow: vi.fn(),
    reviewCacheReportInvalid: vi.fn(),
}));

vi.mock("@/platform/tauri", () => ({
    tauri: {
        reviewCacheQueryReviewedWindow: mocks.reviewCacheQueryReviewedWindow,
        reviewCacheReportInvalid: mocks.reviewCacheReportInvalid,
    },
}));

function makeSummary(
    overrides: Partial<ReviewedGameSummaryDocument> = {},
): ReviewedGameSummaryDocument {
    return {
        state: "reviewed",
        rulesVersion: REVIEW_RULES_VERSION,
        analysisKey: "a".repeat(64),
        date: "2026.11.20",
        dateKey: "20261120",
        time: "12:00:00",
        white: "Me",
        black: "Opponent",
        userSide: "white",
        result: "1-0",
        timeControl: "600+0",
        timeClass: "rapid",
        plyCount: 60,
        accuracy: 82.5,
        phaseAccuracy: { opening: 88, middlegame: 80, endgame: 78 },
        mistakesByKind: {
            allowsMate: 0,
            missesMate: 0,
            losesMaterial: 1,
            missesMaterial: 0,
            missesWin: 0,
            decisive: 1,
            other: 0,
        },
        mistakesByPhase: { opening: 0, middlegame: 1, endgame: 1 },
        clockedMoves: 30,
        timeTroubleMoves: 4,
        timeTroubleMistakes: 1,
        repertoire: { status: "none" },
        ...overrides,
    };
}

const NO_FACTS = { userRating: null, opponentRating: null, platform: null } as const;

let itemCounter = 0;
function makeItem(
    summary: ReviewedGameSummaryDocument,
    facts: Partial<DigestGameItem["facts"]> = {},
    ids: { sourceId?: string; contentId?: string } = {},
): DigestGameItem {
    itemCounter += 1;
    return {
        sourceId: ids.sourceId ?? "database:mine.db3",
        contentId: ids.contentId ?? itemCounter.toString(16).padStart(64, "0"),
        summary,
        facts: { ...NO_FACTS, ...facts },
    };
}

function rated(
    platform: ReviewPlatform,
    rating: number,
    summary: Partial<ReviewedGameSummaryDocument>,
    ids: { sourceId?: string; contentId?: string } = {},
): DigestGameItem {
    return makeItem(makeSummary(summary), { platform, userRating: rating }, ids);
}

beforeEach(() => {
    vi.resetAllMocks();
});

describe("gamesDigest", () => {
    test("formatDigestGameLine renders all game fields including repertoire departure", () => {
        const line = formatDigestGameLine(
            makeSummary({
                date: "2026.11.25",
                userSide: "black",
                white: "Carlsen",
                black: "Me",
                result: "0-1",
                timeClass: "blitz",
                accuracy: 91.4,
                repertoire: {
                    status: "left",
                    ply: 10,
                    moveNumber: 5,
                    played: "Nf6",
                    expected: ["Nc6", "e6"],
                    fileName: "Sicilian.pgn",
                },
            }),
        );
        expect(line).toContain("2026.11.25");
        expect(line).toContain("Black vs Carlsen");
        expect(line).toContain("0-1");
        expect(line).toContain("blitz");
        expect(line).toContain("91.4%");
        expect(line).toContain("2 mistake(s)");
        expect(line).toContain(
            'left repertoire "Sicilian.pgn" on move 5 (played Nf6, expected Nc6/e6)',
        );
    });

    test("formatDigestGameLine says so when the repertoire only marks the played move as a mistake", () => {
        const line = formatDigestGameLine(
            makeSummary({
                repertoire: {
                    status: "left",
                    ply: 5,
                    moveNumber: 3,
                    played: "Qh5",
                    expected: [],
                    fileName: "Open Games.pgn",
                },
            }),
        );
        expect(line).toContain(
            'left repertoire "Open Games.pgn" on move 3 (played Qh5, marked there as a mistake)',
        );
    });

    test("formatDigestWindow names a departure the repertoire only marks as a mistake", () => {
        const left = makeSummary({
            repertoire: {
                status: "left",
                ply: 5,
                moveNumber: 3,
                played: "Qh5",
                expected: [],
                fileName: "Open Games.pgn",
            },
        });
        const insights = computeCoachInsights({
            summaries: Array.from({ length: 6 }, () => left),
            filters: { window: "last30", timeClasses: [], side: "all" },
            cut: false,
            now: new Date(2026, 10, 29),
        });
        expect(formatDigestWindow("Last 30 games", insights)).toContain(
            "(move 3 Qh5 marked as a mistake (Open Games.pgn, 6x))",
        );
    });

    test("formatDigestWindow handles fewer than 5 games and unclocked games", () => {
        const now = new Date(2026, 10, 29);
        const few = computeCoachInsights({
            summaries: [makeSummary(), makeSummary()],
            filters: { window: "last30", timeClasses: [], side: "all" },
            cut: false,
            now,
        });
        const fewText = formatDigestWindow("Last 30 games", few);
        expect(fewText).toContain("2 reviewed game(s)");
        expect(fewText).toContain("fewer than 5");

        const unclocked = computeCoachInsights({
            summaries: Array.from({ length: 6 }, () =>
                makeSummary({ clockedMoves: 0, timeTroubleMoves: 0, timeTroubleMistakes: 0 }),
            ),
            filters: { window: "last30", timeClasses: [], side: "all" },
            cut: false,
            now,
        });
        const unclockedText = formatDigestWindow("Last 30 games", unclocked);
        expect(unclockedText).toContain("Overall accuracy: 82.5%");
        expect(unclockedText).toContain("games have no clock times");
    });

    test("buildGamesDigestFromWindows returns none when empty, includes all 3 windows, and respects 10 KiB bound", () => {
        const now = new Date(2026, 10, 29);
        expect(buildGamesDigestFromWindows([], [], now)).toEqual({ kind: "none" });

        const sixGames = Array.from({ length: 6 }, (_, i) =>
            makeSummary({
                black: `Player ${i}`,
                date: `2026.11.${String(20 + i).padStart(2, "0")}`,
            }),
        );
        const sixItems = sixGames.map((summary) => makeItem(summary));
        const digest = buildGamesDigestFromWindows(
            [
                { window: "last30", items: sixItems, cut: false },
                { window: "last100", items: sixItems, cut: false },
                { window: "last12Months", items: sixItems, cut: false },
            ],
            sixItems,
            now,
        );
        expect(digest.kind).toBe("text");
        const digestText = digest.kind === "text" ? digest.text : "";
        expect(digestText).toContain("Last 30 games");
        expect(digestText).toContain("Last 100 games");
        expect(digestText).toContain("Last 12 months");
        expect(digestText).toContain("Newest 6 reviewed game(s):");
        // The window averages are computed from the items' summaries.
        expect(digestText).toContain("Last 30 games (6 reviewed games):");
        expect(digestText).toContain("Overall accuracy: 82.5%");
        expect(new TextEncoder().encode(digestText).length).toBeLessThanOrEqual(
            MAX_GAMES_DIGEST_BYTES,
        );

        // Oversized opponent names still cut cleanly within 10 KiB.
        const hugeGames = Array.from({ length: 20 }, (_, i) =>
            makeSummary({ black: `LongName_${i}_${"x".repeat(600)}` }),
        );
        const hugeItems = hugeGames.map((summary) => makeItem(summary));
        const cutDigest = buildGamesDigestFromWindows(
            [{ window: "last30", items: hugeItems, cut: false }],
            hugeItems,
            now,
        );
        expect(cutDigest.kind).toBe("text");
        const cutText = cutDigest.kind === "text" ? cutDigest.text : "";
        expect(new TextEncoder().encode(cutText).length).toBeLessThanOrEqual(
            MAX_GAMES_DIGEST_BYTES,
        );
        expect(cutText).toContain("cut to fit size limit");
    });

    test("loadGamesDigest returns none on empty cache, unavailable on query failure, and cancelled whenever any window is cancelled regardless of order", async () => {
        mocks.reviewCacheQueryReviewedWindow.mockResolvedValue({ rows: [], cut: false });
        expect(await loadGamesDigest(new Date(2026, 10, 29))).toEqual({ kind: "none" });

        mocks.reviewCacheQueryReviewedWindow.mockRejectedValueOnce(
            new ReviewCacheCommandError("storage"),
        );
        expect(await loadGamesDigest(new Date(2026, 10, 29))).toEqual({ kind: "unavailable" });

        // First window fails with storage error, second window is cancelled -> cancelled wins.
        mocks.reviewCacheQueryReviewedWindow
            .mockRejectedValueOnce(new ReviewCacheCommandError("storage"))
            .mockRejectedValueOnce(new ReviewCacheCommandError("cancelled"))
            .mockResolvedValueOnce({ rows: [], cut: false });
        expect(await loadGamesDigest(new Date(2026, 10, 29))).toEqual({ kind: "cancelled" });
    });
});

describe("gamesDigest ratings (step 3c)", () => {
    test("formatDigestGameLine with one argument is byte-identical to the line before step 3c", () => {
        const summary = makeSummary();
        const expected =
            "- 2026.11.20 | White vs Opponent | 1-0 | rapid | acc 82.5% | 2 mistake(s)";
        expect(formatDigestGameLine(summary)).toBe(expected);
        expect(formatDigestGameLine(summary, NO_FACTS)).toBe(expected);
        expect(
            formatDigestGameLine(
                makeSummary({
                    date: null,
                    timeClass: null,
                    accuracy: null,
                    repertoire: { status: "followed", lastPly: 12 },
                }),
            ),
        ).toBe(
            "- undated | White vs Opponent | 1-0 | unknown | acc n/a | 2 mistake(s), followed repertoire",
        );
    });

    test("formatDigestGameLine adds both ratings and the platform when it has them", () => {
        expect(
            formatDigestGameLine(makeSummary({ timeClass: null }), {
                userRating: 1850,
                opponentRating: null,
                platform: "lichess",
            }),
        ).toBe(
            "- 2026.11.20 | White (1850) vs Opponent | 1-0 | unknown, Lichess | acc 82.5% | 2 mistake(s)",
        );
        expect(
            formatDigestGameLine(makeSummary({ timeClass: "blitz" }), {
                userRating: 1850,
                opponentRating: 2010,
                platform: "lichess",
            }),
        ).toBe(
            "- 2026.11.20 | White (1850) vs Opponent (2010) | 1-0 | blitz, Lichess | acc 82.5% | 2 mistake(s)",
        );
        expect(
            formatDigestGameLine(
                makeSummary({ userSide: "black", white: "Carlsen", black: "Me" }),
                {
                    userRating: 1500,
                    opponentRating: null,
                    platform: "other",
                },
            ),
        ).toBe(
            "- 2026.11.20 | Black (1500) vs Carlsen | 1-0 | rapid, over the board or another site | acc 82.5% | 2 mistake(s)",
        );
        expect(
            formatDigestGameLine(makeSummary(), {
                userRating: null,
                opponentRating: 1700,
                platform: "chesscom",
            }),
        ).toBe(
            "- 2026.11.20 | White vs Opponent (1700) | 1-0 | rapid, Chess.com | acc 82.5% | 2 mistake(s)",
        );
    });

    test("platformLabel and ratingGroupLabel name the platform and the group in lower case for other", () => {
        expect(platformLabel("lichess")).toBe("Lichess");
        expect(platformLabel("chesscom")).toBe("Chess.com");
        expect(platformLabel("other")).toBe("over the board or another site");
        expect(ratingGroupLabel("lichess", "blitz")).toBe("Lichess blitz");
        expect(ratingGroupLabel("other", null)).toBe(
            "over the board or another site, time control not given",
        );
    });

    test("latestRatings keeps the newest rated game per platform and time class", () => {
        const older = rated("lichess", 1800, { dateKey: "20261101", timeClass: "blitz" });
        const newer = rated("lichess", 1850, { dateKey: "20261120", timeClass: "blitz" });
        const sameDayEarlier = rated("chesscom", 1500, {
            dateKey: "20261115",
            time: "09:00:00",
            timeClass: "rapid",
        });
        const sameDayLater = rated("chesscom", 1520, {
            dateKey: "20261115",
            time: "18:00:00",
            timeClass: "rapid",
        });
        const noClass = rated("lichess", 1700, { dateKey: "20261001", timeClass: null });
        const partialDate = rated("other", 2100, { dateKey: "20261100", timeClass: "classical" });
        const yearOnly = rated("other", 2200, { dateKey: "20260000", timeClass: "classical" });
        const monthUnknown = rated("other", 2300, { dateKey: "20260015", timeClass: "classical" });
        const unrated = makeItem(makeSummary({ dateKey: "20261128", timeClass: "blitz" }), {
            platform: "lichess",
        });
        const noPlatform = makeItem(makeSummary({ dateKey: "20261128", timeClass: "blitz" }), {
            userRating: 2400,
        });
        expect(
            latestRatings([
                older,
                sameDayLater,
                newer,
                noClass,
                sameDayEarlier,
                partialDate,
                yearOnly,
                monthUnknown,
                unrated,
                noPlatform,
            ]),
        ).toEqual([
            { platform: "lichess", timeClass: "blitz", rating: 1850, dateKey: "20261120" },
            { platform: "lichess", timeClass: null, rating: 1700, dateKey: "20261001" },
            { platform: "chesscom", timeClass: "rapid", rating: 1520, dateKey: "20261115" },
        ]);
    });

    test("latestRatings breaks ties by source and content id like the window order, counts a repeated row once, and has at most 15 entries", () => {
        const a = rated(
            "lichess",
            1900,
            { dateKey: "20261120", time: null },
            { sourceId: "a", contentId: "1".repeat(64) },
        );
        const b = rated(
            "lichess",
            1950,
            { dateKey: "20261120", time: null },
            { sourceId: "b", contentId: "0".repeat(64) },
        );
        expect(latestRatings([b, a])[0].rating).toBe(1900);
        expect(latestRatings([a, b])[0].rating).toBe(1900);
        // Same source: the smaller content id wins, whichever order the windows give.
        const c = rated(
            "chesscom",
            1600,
            { dateKey: "20261120", time: "10:00:00" },
            { sourceId: "s", contentId: "0".repeat(64) },
        );
        const d = rated(
            "chesscom",
            1650,
            { dateKey: "20261120", time: "10:00:00" },
            { sourceId: "s", contentId: "9".repeat(64) },
        );
        expect(latestRatings([d, c])[0].rating).toBe(1600);
        expect(latestRatings([c, d])[0].rating).toBe(1600);
        // A game time beats no game time on the same day.
        const timed = rated("other", 1700, { dateKey: "20261120", time: "08:00:00" });
        const untimed = rated("other", 1750, { dateKey: "20261120", time: null });
        expect(latestRatings([untimed, timed])[0].rating).toBe(1700);
        // The same row read by two windows counts once.
        const dup = rated(
            "other",
            1600,
            { dateKey: "20260101" },
            { sourceId: "s", contentId: "2".repeat(64) },
        );
        expect(latestRatings([dup, { ...dup }])).toHaveLength(1);
        const all: DigestGameItem[] = [];
        for (const platform of ["lichess", "chesscom", "other"] as const) {
            for (const timeClass of ["bullet", "blitz", "rapid", "classical", null] as const) {
                all.push(rated(platform, 1500, { dateKey: "20261101", timeClass }));
                all.push(rated(platform, 1400, { dateKey: "20261001", timeClass }));
            }
        }
        const ratings = latestRatings(all);
        expect(ratings).toHaveLength(15);
        expect(ratings.every((entry) => entry.rating === 1500)).toBe(true);
        expect(ratings.map((entry) => `${entry.platform}/${entry.timeClass}`).slice(0, 5)).toEqual([
            "lichess/bullet",
            "lichess/blitz",
            "lichess/rapid",
            "lichess/classical",
            "lichess/null",
        ]);
    });

    test("the digest starts with the rating block, says when no game is rated, and the block survives the cut", () => {
        const now = new Date(2026, 10, 29);
        const ratedGame = rated("lichess", 1850, { dateKey: "20261120", timeClass: "blitz" });
        const digest = buildGamesDigestFromWindows(
            [{ window: "last30", items: [ratedGame], cut: false }],
            [ratedGame],
            now,
        );
        const text = digest.kind === "text" ? digest.text : "";
        expect(
            text.startsWith(
                "Ratings (newest rated reviewed game per platform and time control; scales differ between platforms):\n- Lichess blitz: 1850 (2026-11-20)\n\nLast 30 games",
            ),
        ).toBe(true);

        const unratedGame = makeItem(makeSummary());
        const none = buildGamesDigestFromWindows(
            [{ window: "last30", items: [unratedGame], cut: false }],
            [unratedGame],
            now,
        );
        expect(none.kind === "text" ? none.text : "").toMatch(
            /^Ratings: none of the reviewed games carries a rating\.\n\nLast 30 games/,
        );
        expect(buildGamesDigestFromWindows([], [], now)).toEqual({ kind: "none" });

        const many: DigestGameItem[] = [];
        for (const platform of ["lichess", "chesscom", "other"] as const) {
            for (const timeClass of ["bullet", "blitz", "rapid", "classical", null] as const) {
                many.push(
                    rated(platform, 1500, {
                        dateKey: "20261101",
                        timeClass,
                        black: `Opponent ${"y".repeat(900)}`,
                    }),
                );
            }
        }
        const cut = buildGamesDigestFromWindows(
            [{ window: "last30", items: many, cut: false }],
            many,
            now,
        );
        const cutText = cut.kind === "text" ? cut.text : "";
        expect(new TextEncoder().encode(cutText).length).toBeLessThanOrEqual(
            MAX_GAMES_DIGEST_BYTES,
        );
        expect(cutText).toContain("cut to fit size limit");
        const block = cutText.split("\n\n")[0].split("\n");
        expect(block).toHaveLength(16);
        expect(block[15]).toBe(
            "- Over the board or another site, time control not given: 1500 (2026-11-01)",
        );
    });

    test("loadGamesDigest hands the rows' facts to the game lines and computes the block from all three windows", async () => {
        const row = (
            summary: Partial<ReviewedGameSummaryDocument>,
            contentId: string,
            facts: { userRating?: number; opponentRating?: number; platform?: ReviewPlatform },
        ) => ({
            sourceId: "database:mine.db3",
            contentId: contentId.repeat(64),
            rowNumberHint: 1,
            document: JSON.stringify(makeSummary(summary)),
            ...facts,
        });
        const recent = row({ dateKey: "20261120", timeClass: "blitz" }, "a", {
            userRating: 1850,
            opponentRating: 2010,
            platform: "lichess",
        });
        // Only in the 24-month window (beyond the newest 200 games in this test's terms).
        const monthsOnly = row(
            { dateKey: "20251001", date: "2025.10.01", timeClass: "rapid" },
            "b",
            {
                userRating: 1600,
                platform: "chesscom",
            },
        );
        // Only in the newest-100 window: fully dated and older than 24 months.
        const countOnly = row({ dateKey: "20230115", date: "2023.01.15", timeClass: null }, "c", {
            userRating: 1890,
            platform: "other",
        });
        mocks.reviewCacheQueryReviewedWindow.mockImplementation(
            async (query: { mode: { kind: string; count?: number } }) => {
                if (query.mode.kind === "count" && query.mode.count === 30)
                    return { rows: [recent], cut: false };
                if (query.mode.kind === "count") return { rows: [recent, countOnly], cut: false };
                return { rows: [recent, monthsOnly], cut: false };
            },
        );
        const digest = await loadGamesDigest(new Date(2026, 10, 29));
        const text = digest.kind === "text" ? digest.text : "";
        expect(text.split("\n\n")[0]).toBe(
            [
                "Ratings (newest rated reviewed game per platform and time control; scales differ between platforms):",
                "- Lichess blitz: 1850 (2026-11-20)",
                "- Chess.com rapid: 1600 (2025-10-01)",
                "- Over the board or another site, time control not given: 1890 (2023-01-15)",
            ].join("\n"),
        );
        // Each game line carries the game's identifier (step 4b L4): 12 characters of its content id.
        expect(text).toContain(
            "- [aaaaaaaaaaaa] 2026.11.20 | White (1850) vs Opponent (2010) | 1-0 | blitz, Lichess |",
        );
    });
});

describe("the games packet of a pattern review (step 4, K5)", () => {
    const filters = {
        window: "last100" as const,
        timeClasses: ["blitz" as const],
        side: "white" as const,
    };
    const now = new Date(2026, 10, 29);

    test("names the filters, gives the section's numbers, then one detailed line per game, newest first", () => {
        const items = Array.from({ length: 6 }, (_, i) =>
            makeItem(
                makeSummary({
                    dateKey: `202611${String(20 - i).padStart(2, "0")}`,
                    date: `2026.11.${String(20 - i).padStart(2, "0")}`,
                    timeClass: "blitz",
                }),
            ),
        );
        const packet = buildGamesPacket(filters, items, false, now);
        const lines = packet.split("\n");
        expect(lines[0]).toBe(
            "Filters: Window: Last 100 games | Time control: Blitz | Color: White",
        );
        // The section's numbers for that window, as the digest writes them.
        const numbers = formatDigestWindow(
            "Last 100 games",
            computeCoachInsights({
                summaries: items.map((item) => item.summary),
                filters,
                cut: false,
                now,
            }),
        );
        expect(packet).toContain(numbers);
        expect(packet).toContain("Reviewed games, newest first (6 of 6):");
        const first = lines.find((line) => line.includes("] 2026.11.20"))!;
        // The identifier, then the digest's own line (step 4b L4).
        expect(first.startsWith(`${GAME_LINE_MARKER}[${shortGameId(items[0].contentId)}] `)).toBe(
            true,
        );
        expect(first).toContain(
            formatDigestGameLine(items[0].summary, items[0].facts).slice(GAME_LINE_MARKER.length),
        );
        expect(first).toContain("phases opening 88%, middlegame 80%, endgame 78%");
        expect(first).toContain("mistakes by kind: losesMaterial 1, decisive 1");
        expect(first).toContain("by phase: middlegame 1, endgame 1");
        expect(first).toContain("4 moves, 1 mistakes in time trouble");
        expect(packet.indexOf("2026.11.20")).toBeLessThan(packet.indexOf("2026.11.15"));
        expect(packet).not.toContain("left out");
    });

    test("fewer than five games still gives their lines, and the numbers say there are too few", () => {
        const items = [makeItem(makeSummary({ clockedMoves: 0, timeClass: "blitz" }))];
        const packet = buildGamesPacket(filters, items, false, now);
        expect(packet).toContain("Reviewed games, newest first (1 of 1):");
        expect(packet).toContain("no clock");
        expect(packet).toContain(
            formatDigestWindow(
                "Last 100 games",
                computeCoachInsights({ summaries: [items[0].summary], filters, cut: false, now }),
            ),
        );
    });

    test("lists only the window's games, not the previous window's the query also returns", () => {
        const last30 = { window: "last30" as const, timeClasses: [], side: "all" as const };
        const items = Array.from({ length: 42 }, () => makeItem(makeSummary()));
        const packet = buildGamesPacket(last30, items, false, now);
        expect(packet).toContain("Reviewed games, newest first (30 of 30):");
        expect(packet.split("\n").filter((line) => line.startsWith("- "))).toHaveLength(30);
        // Filtered out by the section's filters: not listed either.
        const blackOnly = { ...last30, side: "black" as const };
        expect(buildGamesPacket(blackOnly, items, false, now)).toContain("(0 of 0)");
    });

    test("lists at most 100 games within 16 KiB and says how many were left out", () => {
        const yearFilters = {
            window: "last12Months" as const,
            timeClasses: [],
            side: "all" as const,
        };
        const items = Array.from({ length: 130 }, () => makeItem(makeSummary()));
        const packet = buildGamesPacket(yearFilters, items, false, now);
        expect(new TextEncoder().encode(packet).length).toBeLessThanOrEqual(MAX_GAMES_PACKET_BYTES);
        const listed = packet.split("\n").filter((line) => line.startsWith("- ")).length;
        expect(listed).toBeLessThanOrEqual(MAX_PACKET_GAMES);
        expect(packet).toContain(`${130 - listed} more games were left out to keep this short.`);
        const small = buildGamesPacket(yearFilters, items.slice(0, 10), false, now, 1500);
        expect(new TextEncoder().encode(small).length).toBeLessThanOrEqual(1500);
        expect(small).toMatch(/\d+ more games were left out/);
    });

    test("loadGamesPacket reads the window and filters, and answers null when the read is cancelled or fails", async () => {
        mocks.reviewCacheQueryReviewedWindow.mockResolvedValueOnce({
            rows: [
                {
                    sourceId: "database:mine.db3",
                    contentId: "a".repeat(64),
                    rowNumberHint: 1,
                    document: JSON.stringify(makeSummary({ timeClass: "blitz" })),
                },
            ],
            cut: false,
        });
        const loaded = await loadGamesPacket(filters, now);
        expect(loaded).toContain("(1 of 1)");
        const query = mocks.reviewCacheQueryReviewedWindow.mock.calls[0][0];
        expect(query.mode).toMatchObject({ kind: "count", count: 100 });
        expect(query.timeClasses).toEqual(["blitz"]);

        mocks.reviewCacheQueryReviewedWindow.mockRejectedValueOnce(
            new ReviewCacheCommandError("cancelled"),
        );
        expect(await loadGamesPacket(filters, now)).toBeNull();
        mocks.reviewCacheQueryReviewedWindow.mockRejectedValueOnce(
            new ReviewCacheCommandError("storage"),
        );
        expect(await loadGamesPacket(filters, now)).toBeNull();
    });
});

describe("game identifiers", () => {
    test("name a game with as many characters as read_game accepts", () => {
        // `read_game` refuses an identifier of any other length, so the two constants move together.
        expect(reviewCacheSource).toContain(
            `pub(crate) const GAME_ID_LENGTH: usize = ${GAME_ID_LENGTH};`,
        );
        expect(shortGameId("0123456789abcdef0123")).toHaveLength(GAME_ID_LENGTH);
    });
});
