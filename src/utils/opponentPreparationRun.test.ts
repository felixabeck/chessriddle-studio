import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, FileWorkspaceHandle } from "@/bindings";
import type { RepertoireSnapshot } from "@/state/repertoireIndex";
import { getBoardState } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
    refreshRepertoireIndex: vi.fn(),
    readRepertoireIndex: vi.fn(),
    searchPositionsStats: vi.fn(),
}));

vi.mock("@/state/repertoireIndex", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    refreshRepertoireIndex: mocks.refreshRepertoireIndex,
    readRepertoireIndex: mocks.readRepertoireIndex,
}));
vi.mock("@/platform/tauri", () => ({
    tauri: { searchPositionsStats: mocks.searchPositionsStats },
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
    files: [
        {
            workspaceKey: "file-1",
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
    });

    test("a read-only run asks both searches never to build an index", async () => {
        expect((await run(true))?.kind).toBe("ready");
        expect(mocks.searchPositionsStats).toHaveBeenCalledTimes(2);
        for (const [file, , , readOnly] of mocks.searchPositionsStats.mock.calls) {
            expect([otb.file, online.file]).toContain(file);
            expect(readOnly).toBe(true);
        }
    });

    test("the Preparation tab's run may build the index", async () => {
        await run();
        expect(mocks.searchPositionsStats.mock.calls.map((call) => call[3])).toEqual([
            false,
            false,
        ]);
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
