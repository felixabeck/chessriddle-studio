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
