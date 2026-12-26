import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, FileWorkspaceHandle } from "@/bindings";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import { getBoardState } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
    refreshRepertoireIndex: vi.fn(),
    readRepertoireIndex: vi.fn(),
    searchPositionsStats: vi.fn(),
    searchPosition: vi.fn(),
}));

vi.mock("@/state/repertoireIndex", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    refreshRepertoireIndex: mocks.refreshRepertoireIndex,
    readRepertoireIndex: mocks.readRepertoireIndex,
}));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        searchPositionsStats: mocks.searchPositionsStats,
        searchPosition: mocks.searchPosition,
    },
}));

const { runOpponentPreparation } = await import("./opponentPreparation");

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const workspace = { id: { id: "ws" }, kind: "fileWorkspace" } as unknown as FileWorkspaceHandle;
const otb = { file: { id: "mega", kind: "database" } as unknown as DatabaseHandle, playerId: 4 };
const online = {
    file: { id: "online", kind: "database" } as unknown as DatabaseHandle,
    playerId: 9,
};

const snapshot: RepertoireSnapshot = {
    signature: "read-1",
    files: [
        {
            workspaceKey: "file-1",
            label: "White.pgn",
            path: "White.pgn",
            file: {
                name: "White.pgn",
                numGames: 1,
                metadata: { type: "repertoire", tags: [] },
            } as never,
            partial: false,
            chapters: [
                {
                    chapter: 0,
                    headers: { orientation: "white" },
                    nodes: [
                        {
                            boardState: getBoardState(START),
                            parent: -1,
                            san: null,
                            path: [],
                            halfMoves: 0,
                            hasContinuation: false,
                        },
                    ],
                } as never,
            ],
        },
    ],
    partial: false,
    partialReason: null,
};

const run = (readOnly?: boolean) =>
    runOpponentPreparation({
        workspace,
        otb,
        online,
        opponentColor: "black",
        period: null,
        minGames: 1,
        signal: new AbortController().signal,
        ...(readOnly === undefined ? {} : { readOnly }),
    });

describe("runOpponentPreparation", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        mocks.refreshRepertoireIndex.mockResolvedValue(undefined);
        mocks.readRepertoireIndex.mockReturnValue(snapshot);
        mocks.searchPositionsStats.mockResolvedValue([]);
        mocks.searchPosition.mockResolvedValue([[], []]);
    });

    test("a read-only run asks both searches never to build an index", async () => {
        expect((await run(true))?.kind).toBe("ready");
        expect(mocks.searchPositionsStats).toHaveBeenCalledTimes(2);
        for (const [file, , , readOnly] of mocks.searchPositionsStats.mock.calls) {
            expect([otb.file, online.file]).toContain(file);
            expect(readOnly).toBe(true);
        }
        expect(mocks.searchPosition).toHaveBeenCalledTimes(2);
        for (const [file, query] of mocks.searchPosition.mock.calls) {
            expect([otb.file, online.file]).toContain(file);
            expect(query).toMatchObject({ readOnly: true, position: { fen: START } });
        }
    });

    test("the Preparation tab's run may build the index", async () => {
        await run();
        expect(mocks.searchPositionsStats.mock.calls.map((call) => call[3])).toEqual([
            false,
            false,
        ]);
        for (const [, query] of mocks.searchPosition.mock.calls) {
            expect(query).not.toHaveProperty("readOnly");
        }
    });

    test("every search has its own progress id, his games the same filter as the statistics", async () => {
        await run();
        const ids = [
            ...mocks.searchPositionsStats.mock.calls.map((call) => call[4]),
            ...mocks.searchPosition.mock.calls.map((call) => call[2]),
        ];
        expect(new Set(ids).size).toBe(4);
        for (const [file, query] of mocks.searchPosition.mock.calls) {
            const [, , filter] = mocks.searchPositionsStats.mock.calls.find(
                (call) => call[0] === file,
            )!;
            expect(query).toMatchObject({
                player1: filter.player1 ?? null,
                player2: filter.player2 ?? null,
                startDate: filter.startDate ?? null,
                includeUnknownResults: true,
                sampleOrder: "date",
            });
        }
    });

    test("his games come back per source, reduced to their main line", async () => {
        mocks.searchPosition.mockImplementation(async (file: { id: string }) => [
            [],
            file.id === "mega"
                ? [
                      { fen: START, moves: "1. e4 c5?! {Sicilian} (1... e5 2. Nf3) 2. Nf3 *" },
                      // Another start, and no moves: left out.
                      { fen: "8/8/8/8/8/8/8/K6k w - - 0 1", moves: "1. Kb2 *" },
                      { fen: START, moves: "" },
                  ]
                : [{ fen: START, moves: "1. d4 d5 *" }],
        ]);
        const result = await run();
        expect(result?.kind).toBe("ready");
        if (result?.kind !== "ready") return;
        expect(result.games.otb.map((game) => game.map((step) => step.san))).toEqual([
            ["e4", "c5", "Nf3"],
        ]);
        expect(result.games.otb[0][1].boardState).toBe(
            getBoardState("rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2"),
        );
        expect(result.games.online?.map((game) => game.map((step) => step.san))).toEqual([
            ["d4", "d5"],
        ]);
    });

    test("his games failing online drops the online source like its statistics", async () => {
        mocks.searchPosition.mockImplementation(async (file: { id: string }) => {
            if (file.id === "online") throw new Error("disk");
            return [[], []];
        });
        const result = await run();
        expect(result).toMatchObject({ kind: "ready", onlineFailed: true, onlineStats: null });
        expect(result?.kind === "ready" && result.games.online).toBeNull();
    });

    test("when his games fail, the same source's statistics search is stopped", async () => {
        let statsSignal: AbortSignal | undefined;
        mocks.searchPositionsStats.mockImplementation(
            (file: { id: string }, ...rest: unknown[]) => {
                if (file.id !== "online") return Promise.resolve([]);
                const { signal } = rest.at(-1) as { signal: AbortSignal };
                statsSignal = signal;
                return new Promise((_, reject) =>
                    signal.addEventListener("abort", () => reject(new Error("aborted"))),
                );
            },
        );
        mocks.searchPosition.mockImplementation(async (file: { id: string }) => {
            if (file.id === "online") throw new Error("disk");
            return [[], []];
        });
        expect(await run()).toMatchObject({ kind: "ready", onlineFailed: true });
        expect(statsSignal?.aborted).toBe(true);
    });

    test("his games failing in the first source fail the run", async () => {
        mocks.searchPosition.mockImplementation(async (file: { id: string }) => {
            if (file.id === "mega") throw new Error("disk");
            return [[], []];
        });
        expect((await run())?.kind).toBe("search-failed");
    });
});

describe("the automatic period", () => {
    const games = (count: number) => [
        {
            fen: getBoardState(START),
            openings: [
                {
                    move: "e5",
                    white: count,
                    draw: 0,
                    black: 0,
                    unknown: 0,
                    last_played: null,
                    year_counts: [],
                    rating_bands: [],
                    recent: [],
                },
            ],
        },
    ];
    const auto = (signal = new AbortController().signal) =>
        runOpponentPreparation({
            workspace,
            otb,
            online,
            opponentColor: "black",
            period: "auto",
            minGames: 1,
            signal,
        });
    /** Games per source by the search's start date: three years, five years, all. */
    const serve = (byWindow: { otb: number[]; online: number[] }) => {
        const windows: string[] = [];
        mocks.searchPositionsStats.mockImplementation(
            async (file: { id: string }, _fens: string[], filter: { startDate: string | null }) => {
                const key = String(filter.startDate);
                if (!windows.includes(key)) windows.push(key);
                return games(byWindow[file.id === "mega" ? "otb" : "online"][windows.indexOf(key)]);
            },
        );
        return windows;
    };

    beforeEach(() => {
        vi.resetAllMocks();
        mocks.refreshRepertoireIndex.mockResolvedValue(undefined);
        mocks.readRepertoireIndex.mockReturnValue(snapshot);
        mocks.searchPosition.mockResolvedValue([[], []]);
    });

    test("stays with three years from 20 games on, both sources together", async () => {
        const windows = serve({ otb: [12], online: [8] });
        expect(await auto()).toMatchObject({ kind: "ready", period: 3 });
        expect(windows).toHaveLength(1);
    });

    test("reaches further back while there are fewer, and takes all games at last", async () => {
        serve({ otb: [12, 15], online: [7, 10] });
        const five = await auto();
        expect(five).toMatchObject({ kind: "ready", period: 5 });
        // The lists are those of the window taken.
        expect(five?.kind === "ready" && five.views.both?.total).toBe(25);

        const windows = serve({ otb: [0, 0, 3], online: [0, 0, 1] });
        expect(await auto()).toMatchObject({ kind: "ready", period: null });
        expect(windows).toEqual([expect.any(String), expect.any(String), "null"]);
    });

    test("stopping between two windows ends the run", async () => {
        const controller = new AbortController();
        mocks.searchPositionsStats.mockImplementation(async () => {
            controller.abort();
            return games(1);
        });
        expect(await auto(controller.signal)).toBeNull();
        expect(mocks.searchPositionsStats).toHaveBeenCalledTimes(2);
    });

    test("a failed search of any window is a failure", async () => {
        let calls = 0;
        mocks.searchPositionsStats.mockImplementation(async (file: { id: string }) => {
            if (file.id === "mega" && ++calls === 2) throw new Error("disk");
            return games(1);
        });
        expect((await auto())?.kind).toBe("search-failed");
    });
});

describe("paused chapters", () => {
    /** A chapter of the start and one later position, named by the chapter's index. */
    const chapter = (index: number, orientation: "white" | "black" | null, paused: boolean) =>
        ({
            chapter: index,
            ...(paused ? { trainingPaused: true } : {}),
            headers: { orientation },
            nodes: [
                {
                    boardState: getBoardState(START),
                    parent: -1,
                    san: null,
                    path: [],
                    halfMoves: 0,
                    hasContinuation: true,
                },
                {
                    boardState: `chapter-${index}`,
                    parent: 0,
                    san: "e4",
                    path: [0],
                    halfMoves: 1,
                    hasContinuation: false,
                },
            ],
        }) as never;
    const searched = () => mocks.searchPositionsStats.mock.calls[0][1] as string[];
    const file = (key: string, chapters: never[], partial = false) => ({
        ...snapshot.files[0],
        workspaceKey: key,
        chapters,
        partial,
    });

    beforeEach(() => {
        vi.resetAllMocks();
        mocks.refreshRepertoireIndex.mockResolvedValue(undefined);
        mocks.searchPositionsStats.mockResolvedValue([]);
        mocks.searchPosition.mockResolvedValue([[], []]);
    });

    test("are left out of the files a preparation works on, which keep their colour", async () => {
        // The file is black by its paused majority; its unpaused chapters keep that colour, so
        // the unoriented one stays black and only the white one matches.
        mocks.readRepertoireIndex.mockReturnValue({
            ...snapshot,
            files: [
                file("black-file", [
                    chapter(0, "black", true),
                    chapter(1, "black", true),
                    chapter(2, "white", false),
                    chapter(3, null, false),
                    // A white chapter that is paused: of the user's colour, yet not searched.
                    chapter(4, "white", true),
                    chapter(5, "black", true),
                ]),
                file("wholly-paused", [chapter(0, "white", true)]),
            ],
        });
        // The opponent has Black, so the user's white chapters count.
        const result = await run();
        expect(result?.kind).toBe("ready");
        if (result?.kind !== "ready") return;
        expect(result.files.map((entry) => entry.workspaceKey)).toEqual(["black-file"]);
        expect(
            result.files[0].chapters.map((entry) => (entry as { chapter: number }).chapter),
        ).toEqual([2, 3]);
        // Only the unpaused white chapter's positions are searched; the unoriented one stays black.
        expect(searched()).toContain("chapter-2");
        expect(searched()).not.toContain("chapter-4");
        expect(searched()).not.toContain("chapter-3");
        // The views are built from the same chapters: the paused one has no place in them.
        const { graph } = result.views.otb;
        expect(graph.positions.has("chapter-2")).toBe(true);
        expect(graph.positions.has("chapter-4")).toBe(false);
        const { indexedRepertoireColor } = await import("@/state/repertoireIndex");
        expect(indexedRepertoireColor(result.files[0])).toBe("black");
    });

    test("when only paused chapters match, the reason says paused, also beside a partly read file", async () => {
        mocks.readRepertoireIndex.mockReturnValue({
            ...snapshot,
            partial: true,
            partialReason: "read-failed",
            files: [file("white-file", [chapter(0, "white", true)]), file("unreadable", [], true)],
        });
        expect(await run()).toEqual({ kind: "empty-repertoire", reason: "paused" });
        expect(mocks.searchPositionsStats).not.toHaveBeenCalled();
    });
});
