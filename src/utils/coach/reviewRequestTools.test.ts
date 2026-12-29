import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { NormalizedGame, PersonalToolCall } from "@/bindings";
import { ReviewCacheCommandError } from "@/platform/coach";
import {
    backgroundReviewPausedAtom,
    backgroundReviewSettingsAtom,
    backgroundReviewStateAtom,
    backgroundReviewTriggerAtom,
    enginesAtom,
    INITIAL_BACKGROUND_REVIEW_STATE,
    ownGamesIdentityAtom,
    reviewRequestsAtom,
} from "@/state/atoms";
import { MAX_REVIEW_REQUESTS } from "@/state/reviewRequests";
import { defaultTree } from "@/utils/treeReducer";
import { shortGameId } from "./gamesDigest";
import { computeGameContentId, computeStoredAnalysisKey } from "./reviewDocuments";

const mocks = vi.hoisted(() => ({
    getGames: vi.fn(),
    settled: vi.fn(),
    loadGameSources: vi.fn(),
    parsePgn: vi.fn(),
    warn: vi.fn(),
}));

vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    warnSafely: mocks.warn,
}));

vi.mock("@/utils/chess", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    parsePGN: mocks.parsePgn,
}));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        getGames: mocks.getGames,
        reviewCacheSettledGames: mocks.settled,
        reconcileEngineAttachments: vi.fn().mockResolvedValue(undefined),
    },
}));
vi.mock("./gameSources", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    loadGameSources: mocks.loadGameSources,
}));

const { answerReviewTool } = await import("./reviewRequestTools");
const { MAX_TOOL_ANSWER_BYTES } = await import("./personalToolAnswer");

/** Unlike the start position of the games: a request names the moves that were parsed. */
const PARSED_FEN = "4k3/8/8/8/8/8/8/4K3 w - - 0 1";
const NOW = new Date(2026, 11, 19);
const SOURCE = "database:mine.db3";
const ENGINE = {
    type: "local" as const,
    id: "sf",
    name: "Stockfish",
    version: "17",
    handle: { kind: "engine" as const, id: { id: "e1" } },
    filename: "stockfish",
    loaded: true,
};

function game(id: number, over: Partial<NormalizedGame> = {}): NormalizedGame {
    return {
        id,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        event: "Club",
        event_id: 1,
        site: "",
        site_id: 1,
        date: "2026.11.20",
        time: null,
        round: "1",
        white: "Beck, Felix",
        white_id: 1,
        black: `Opponent ${id}`,
        black_id: 2,
        result: "1-0",
        time_control: null,
        eco: null,
        ply_count: 60,
        moves: `${id}`,
        ...over,
    };
}

const database = (filename: string) => ({
    filename,
    file: { id: { id: filename }, kind: "database" },
    title: filename,
    type: "success",
});

function setup(games: NormalizedGame[], byFile: Record<string, NormalizedGame[]> = {}) {
    const files: Record<string, NormalizedGame[]> = { "mine.db3": games, ...byFile };
    mocks.loadGameSources.mockResolvedValue({
        collectionsSupported: false,
        collections: [],
        databases: Object.keys(files).map(database),
        unread: [],
    });
    mocks.getGames.mockImplementation(async (handle, query) => {
        const { page, pageSize } = query.options;
        return { data: files[handle.id.id].slice((page - 1) * pageSize, page * pageSize) };
    });
    mocks.settled.mockResolvedValue([]);
    mocks.parsePgn.mockResolvedValue(defaultTree(PARSED_FEN));
    const atoms = createStore();
    atoms.set(enginesAtom, [ENGINE]);
    atoms.set(backgroundReviewStateAtom, INITIAL_BACKGROUND_REVIEW_STATE);
    atoms.set(backgroundReviewPausedAtom, false);
    atoms.set(backgroundReviewSettingsAtom, {
        enabled: true,
        includeOlderGames: false,
        strength: "quick",
    });
    atoms.set(reviewRequestsAtom, []);
    atoms.set(ownGamesIdentityAtom, {
        names: ["Felix Beck"],
        sources: Object.keys(files).map((fileName) => ({ kind: "database", fileName }) as const),
        excluded: [],
    });
    return atoms;
}

type ReviewCall = Parameters<typeof answerReviewTool>[1];
const list = (over: object = {}): ReviewCall =>
    ({ kind: "unreviewedGames", limit: 10, ...over }) as Extract<
        PersonalToolCall,
        { kind: "unreviewedGames" }
    >;
const ask = (...games: string[]): ReviewCall => ({ kind: "requestReviews", games });
const idOf = async (g: NormalizedGame) => shortGameId(await computeGameContentId(g));

async function answer(
    atoms: ReturnType<typeof createStore>,
    call: ReviewCall,
    signal?: AbortSignal,
) {
    const outcome = await answerReviewTool(atoms, call, signal ?? new AbortController().signal);
    return outcome.kind === "ok"
        ? outcome.text
        : outcome.kind === "error"
          ? `error ${outcome.code}`
          : outcome.kind;
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    return () => vi.useRealTimers();
});

describe("unreviewed_games", () => {
    test("names each open game with its reason, newest first, and counts the reviewed ones", async () => {
        const games = {
            reviewed: game(1),
            waiting: game(2),
            old: game(3, { date: "2024.05.01" }),
            undated: game(4, { date: "????.??.??" }),
            short: game(5, { date: "2026.10.01" }),
            failed: game(6, { date: "2026.09.01" }),
            requested: game(7, { date: "2023.01.01", white: "Else", black: "Felix Beck" }),
            foreign: game(8, { white: "Else", black: "Other" }),
        };
        const atoms = setup(Object.values(games));
        const ids = Object.fromEntries(
            await Promise.all(
                Object.entries(games).map(async ([k, g]) => [k, await computeGameContentId(g)]),
            ),
        ) as Record<keyof typeof games, string>;
        mocks.settled.mockResolvedValue([
            { contentId: ids.reviewed, state: "reviewed" },
            { contentId: ids.short, state: "skipped" },
            { contentId: ids.failed, state: "failed" },
        ]);
        atoms.set(reviewRequestsAtom, [
            { sourceId: SOURCE, contentId: ids.requested, requestedAt: NOW.getTime() },
        ]);
        const lines = (await answer(atoms, list())).split("\n");
        expect(lines[0]).toContain("7 of the player's own games match; 1 of them are reviewed");
        expect(lines[0]).toContain("6 are not.");
        const shown = lines.filter((line) => line.startsWith("- "));
        expect(shown.map((line) => line.slice(3, 15))).toEqual(
            [ids.waiting, ids.short, ids.failed, ids.old, ids.requested, ids.undated].map(
                shortGameId,
            ),
        );
        expect(shown[0]).toBe(
            `- [${shortGameId(ids.waiting)}] 2026.11.20, Beck, Felix – Opponent 2, 1-0 (the player had white): it waits for automatic review`,
        );
        expect(shown[1]).toContain("too short or too long");
        expect(shown[2]).toContain("failed several times");
        expect(shown[3]).toContain("older than the 12 months");
        expect(shown[4]).toContain("(the player had black): a review is requested and waits");
        expect(shown[5]).toContain("no usable date");
        expect(lines.at(-1)).toContain("Automatic review is on");
        expect(mocks.settled.mock.calls[0][2]).not.toContain(ids.foreign);
    });

    test("filters by date and opponent before the store is asked, and says what the limit left out", async () => {
        const wanted = [1, 2, 3].map((n) =>
            game(n, { date: `2024.05.0${n}`, black: "MÜLLER, Hans" }),
        );
        const atoms = setup([
            ...wanted,
            game(4, { date: "2024.06.01", black: "Müller" }),
            game(5, { date: null, black: "Müller" }),
            game(6, { date: "2024.05.02" }),
        ]);
        const text = await answer(
            atoms,
            list({
                startDateKey: "20240501",
                endDateKey: "20240531",
                opponentLower: "müller",
                limit: 2,
            }),
        );
        expect(mocks.settled.mock.calls[0][2]).toEqual(
            await Promise.all(wanted.map(computeGameContentId)),
        );
        expect(text.match(/^- /gm)).toHaveLength(2);
        expect(text).toContain("1 more are not listed");
    });

    test.each([
        ["muller", "Müller, Hans"],
        ["müller", "Muller, Hans"],
        ["ostergaard", "Østergaard, Jens"],
        ["lukasz", "Łukasz Kowalski"],
        ["%", "100% Club"],
        ["hans müller", "Müller, Hans"],
        ["hans muller", "Müller, Hans"],
        ["hans,müller", "Müller, Hans"],
        [",", "Müller, Hans"],
        ["pat obrien", "O'Brien, Pat"],
        ["o’brien", "O'Brien, Pat"],
        ["jean-pierre", "Dupont, Jean Pierre"],
    ])("finds the opponent %s in %s and no other", async (opponentLower, black) => {
        const wanted = game(1, { black });
        const atoms = setup([wanted, game(2, { black: "Smith Hans" })]);
        await answer(atoms, list({ opponentLower }));
        expect(mocks.settled.mock.calls[0][2]).toEqual([await computeGameContentId(wanted)]);
    });

    test("a sign no spelling of a name explains is searched as written", async () => {
        const atoms = setup([game(1, { black: "100 Club" })]);
        const text = await answer(atoms, list({ opponentLower: "100%" }));
        expect(text).toContain("0 of the player's own games match");
    });

    test.each([
        ["20240101", "20241231", ["2024.??.??", "2024.05.??", "2024.05.12"]],
        ["20240501", "20240531", ["2024.05.??", "2024.05.12"]],
        ["20230601", "20240131", []],
        ["20240102", undefined, ["2024.05.??", "2024.05.12"]],
        ["20240502", undefined, ["2024.05.12"]],
        [undefined, "20241230", ["2024.05.??", "2024.05.12", "2023.02.??"]],
        [undefined, "20240530", ["2024.05.12", "2023.02.??"]],
        [undefined, "20230228", ["2023.02.??"]],
        [undefined, "20230227", []],
    ])(
        "from %s to %s it finds a game known by year or month only when all of it lies inside",
        async (startDateKey, endDateKey, dates) => {
            const games = ["2024.??.??", "2024.05.??", "2024.05.12", "2023.02.??", null].map(
                (date, n) => game(n, { date }),
            );
            const atoms = setup(games);
            const text = await answer(atoms, list({ startDateKey, endDateKey }));
            expect(text).toContain(`${dates.length} of the player's own games match`);
            const listed = [...text.matchAll(/^- \[\w+\] (\S+), /gm)].map(([, date]) => date);
            expect(listed.sort()).toEqual([...dates].sort());
        },
    );

    test("says that automatic review is off, and what keeps every review from running", async () => {
        const atoms = setup([game(1)]);
        atoms.set(backgroundReviewSettingsAtom, {
            enabled: false,
            includeOlderGames: false,
            strength: "quick",
        });
        let text = await answer(atoms, list());
        expect(text).toContain(": automatic review is off");
        expect(text).toContain("requested games are reviewed all the same");
        atoms.set(backgroundReviewPausedAtom, true);
        expect(await answer(atoms, list())).toContain("The player paused reviews");
        for (const [phase, words] of [
            ["engineFailed", "The engine failed several times"],
            ["storeUnavailable", "store of reviews is not available"],
            ["startFailed", "could not start"],
        ] as const) {
            atoms.set(backgroundReviewStateAtom, { ...INITIAL_BACKGROUND_REVIEW_STATE, phase });
            expect(await answer(atoms, list())).toContain(words);
        }
        atoms.set(enginesAtom, []);
        text = await answer(atoms, list());
        expect(text).toContain("No chess engine is installed");
    });

    test("names sources that could not be listed whole, and a missing source or name", async () => {
        const atoms = setup([game(1)], { "broken.db3": [] });
        mocks.getGames.mockImplementation(async (handle) => {
            if (handle.id.id === "broken.db3") throw new Error("io");
            return { data: [] };
        });
        expect(await answer(atoms, list())).toMatch(/could be listed.*"broken/);
        atoms.set(ownGamesIdentityAtom, { names: [], sources: [], excluded: [] });
        const text = await answer(atoms, list());
        expect(text).toContain("No game source is chosen");
        expect(text).toContain("does not know the player's name");
    });
});

describe("request_reviews", () => {
    test("queues open games of any age and tells each other identifier why it is not queued", async () => {
        const [old, reviewed, short, waiting] = [
            game(1, { date: "2019.01.01" }),
            game(2),
            game(3),
            game(4),
        ];
        const atoms = setup([old, reviewed, short, waiting]);
        mocks.settled.mockResolvedValue([
            { contentId: await computeGameContentId(reviewed), state: "reviewed" },
            { contentId: await computeGameContentId(short), state: "skipped" },
        ]);
        const before = {
            sourceId: SOURCE,
            contentId: await computeGameContentId(waiting),
            requestedAt: 5,
        };
        atoms.set(reviewRequestsAtom, [before]);
        const trigger = atoms.get(backgroundReviewTriggerAtom);
        const ids = await Promise.all([old, reviewed, short, waiting].map(idOf));
        const lines = (await answer(atoms, ask(...ids, "ffffffffffff"))).split("\n");
        expect(lines[0]).toMatch(/: requested$/);
        expect(lines[1]).toContain("already reviewed");
        expect(lines[2]).toContain("too short or too long");
        expect(lines[3]).toContain("already requested");
        expect(lines[4]).toContain("not found among the player's own games");
        expect(atoms.get(reviewRequestsAtom)).toEqual([
            before,
            {
                sourceId: SOURCE,
                contentId: await computeGameContentId(old),
                requestedAt: NOW.getTime(),
                identity: {
                    rowNumber: 1,
                    dateKey: "20190101",
                    storedAnalysisKey: await computeStoredAnalysisKey(defaultTree(PARSED_FEN).root),
                },
            },
        ]);
        // Of the games that are queued only.
        expect(mocks.parsePgn.mock.calls.map(([moves, fen]) => [moves, fen])).toEqual([
            [old.moves, old.fen],
            [waiting.moves, waiting.fen],
        ]);
        // A reviewer that has not started yet starts now.
        expect(atoms.get(backgroundReviewTriggerAtom)).toBe(trigger + 1);
    });

    test("names the sources a missing game may be in, and what keeps the reviews from running", async () => {
        const one = game(1);
        const atoms = setup([one], { "broken.db3": [] });
        const read = mocks.getGames.getMockImplementation()!;
        mocks.getGames.mockImplementation(async (handle, query) => {
            if (handle.id.id === "broken.db3") throw new Error("io");
            return read(handle, query);
        });
        atoms.set(backgroundReviewPausedAtom, true);
        const text = await answer(atoms, ask(await idOf(one), "ffffffffffff"));
        expect(text).toMatch(/: requested\n/);
        expect(text).toContain("not found among");
        expect(text).toMatch(/could be listed.*"broken/);
        expect(text).toContain("The player paused reviews");
    });

    test("names of any length keep the answer within what the native side takes", async () => {
        const games = Array.from({ length: 20 }, (_, n) =>
            game(n + 1, { black: "Ü".repeat(5000), date: "2026.11.20" }),
        );
        const atoms = setup(games);
        const ids = await Promise.all(games.map(idOf));
        for (const call of [ask(...ids), list({ limit: 20 })]) {
            const text = await answer(atoms, call);
            expect(new TextEncoder().encode(text).length).toBeLessThan(MAX_TOOL_ANSWER_BYTES / 2);
            expect(text).toContain("Automatic review is on");
        }
    });

    test("a game given up after failed tries is queued again", async () => {
        const failed = game(1);
        const atoms = setup([failed]);
        mocks.settled.mockResolvedValue([
            { contentId: await computeGameContentId(failed), state: "failed" },
        ]);
        expect(await answer(atoms, ask(await idOf(failed)))).toMatch(/: requested\n/);
        expect(atoms.get(reviewRequestsAtom)).toHaveLength(1);
    });

    test("a game whose moves cannot be read is queued without its identity, and the log says so", async () => {
        const broken = game(1);
        const atoms = setup([broken]);
        // Also when something else than the end of this call stopped the reading.
        mocks.parsePgn.mockRejectedValue(new DOMException("stopped", "AbortError"));
        expect(await answer(atoms, ask(await idOf(broken)))).toMatch(/: requested\n/);
        expect(atoms.get(reviewRequestsAtom)).toEqual([
            {
                sourceId: SOURCE,
                contentId: await computeGameContentId(broken),
                requestedAt: NOW.getTime(),
            },
        ]);
        expect(mocks.warn).toHaveBeenCalledExactlyOnceWith(
            `personal Coach: a requested game could not be read, ${await idOf(broken)} (unexpected)`,
        );

        // A stopped call queues nothing and logs nothing.
        atoms.set(reviewRequestsAtom, []);
        const controller = new AbortController();
        mocks.parsePgn.mockImplementation(async () => {
            controller.abort();
            throw new DOMException("stopped", "AbortError");
        });
        expect(await answer(atoms, ask(await idOf(broken)), controller.signal)).toBe(
            "error tooSlow",
        );
        expect(atoms.get(reviewRequestsAtom)).toEqual([]);
        expect(mocks.warn).toHaveBeenCalledTimes(1);
    });

    test("a review in another source counts", async () => {
        const both = game(1);
        const atoms = setup([both], { "second.db3": [both] });
        mocks.settled.mockImplementation(async (sourceId: string, _rules, ids: string[]) =>
            sourceId === "database:second.db3"
                ? ids.map((contentId) => ({ contentId, state: "reviewed" }))
                : [],
        );
        expect(await answer(atoms, ask(await idOf(both)))).toContain("already reviewed");
        expect(atoms.get(reviewRequestsAtom)).toEqual([]);
    });

    test("a full queue takes no more and says so", async () => {
        const one = game(1);
        const atoms = setup([one]);
        atoms.set(
            reviewRequestsAtom,
            Array.from({ length: MAX_REVIEW_REQUESTS }, (_, n) => ({
                sourceId: SOURCE,
                contentId: n.toString(16).padStart(64, "0"),
                requestedAt: 1,
            })),
        );
        const trigger = atoms.get(backgroundReviewTriggerAtom);
        expect(await answer(atoms, ask(await idOf(one)))).toContain("not requested: 100");
        expect(atoms.get(reviewRequestsAtom)).toHaveLength(MAX_REVIEW_REQUESTS);
        expect(atoms.get(backgroundReviewTriggerAtom)).toBe(trigger);
    });

    test("queues nothing when the store cannot be read or the call was stopped", async () => {
        const one = game(1);
        const atoms = setup([one]);
        const id = await idOf(one);
        mocks.settled.mockRejectedValueOnce(new ReviewCacheCommandError("unavailable"));
        expect(await answer(atoms, ask(id))).toBe("error reviewsUnavailable");
        const controller = new AbortController();
        mocks.settled.mockImplementationOnce(async () => {
            controller.abort();
            return [];
        });
        expect(await answer(atoms, ask(id), controller.signal)).toBe("error tooSlow");
        expect(atoms.get(reviewRequestsAtom)).toEqual([]);
    });
});
