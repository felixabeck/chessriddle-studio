import { createStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";
import type { NormalizedGame } from "@/bindings";

const mocks = vi.hoisted(() => ({
    since: vi.fn(),
    log: vi.fn(),
    getGames: vi.fn(),
    sources: vi.fn(),
    warnSafely: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({
    tauri: {
        notebookPlayedGamesSince: mocks.since,
        notebookLogPlayedGames: mocks.log,
        getGames: mocks.getGames,
    },
}));
vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/errors")>()),
    warnSafely: mocks.warnSafely,
}));
vi.mock("@/utils/coach/gameSources", () => ({
    loadGameSources: async () => ({}),
    resolveGameSourceCatalog: mocks.sources,
}));
vi.mock("@/utils/coach/reviewDocuments", () => ({
    computeGameContentId: async (game: NormalizedGame) => `id-${game.id}`,
}));
// The moves' clocks are read elsewhere; here every game took 20 minutes.
vi.mock("@/utils/databaseGameTree", () => ({
    databaseGameToTree: async () => ({ root: {}, headers: {} }),
}));
vi.mock("@/utils/gameReview", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/gameReview")>()),
    getMoveTimeUsage: () => ({
        moves: [{ spent: 700 }, { spent: 500 }, { spent: 90, estimated: true }, {}],
    }),
}));

import { sessionsAtom } from "./atoms";
import { coachNotebookRevisionAtom } from "./coachNotebookRevision";
import type { logPlayedGames as LogPlayedGames } from "./playedGamesLog";

const NOW = Date.UTC(2026, 11, 9, 18);
let logPlayedGames: typeof LogPlayedGames;
let startOfGame: (typeof import("./playedGamesLog"))["startOfGame"];
let store: ReturnType<typeof createStore>;

const game = (id: number, fields: Partial<NormalizedGame> = {}) =>
    ({
        id,
        date: "2026.12.09",
        time: "16:30:00",
        white: "Ann",
        black: "Rival",
        result: "1-0",
        time_control: "900+10",
        ...fields,
    }) as NormalizedGame;
const listed = (...games: NormalizedGame[]) =>
    mocks.getGames.mockResolvedValue({ data: games, count: games.length });

beforeEach(async () => {
    vi.clearAllMocks();
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    vi.resetModules();
    ({ logPlayedGames, startOfGame } = await import("./playedGamesLog"));
    store = createStore();
    const atoms = await import("./atoms");
    store.set(atoms.sessionsAtom as typeof sessionsAtom, [
        { lichess: { username: "Ann", account: {} as never, handle: "h" }, updatedAt: 1 },
    ]);
    mocks.since.mockResolvedValue(Date.UTC(2026, 11, 8));
    mocks.log.mockResolvedValue(1);
    mocks.sources.mockReturnValue([
        { sourceId: "lichess", automatic: true, active: true, database: { id: "db" } },
        { sourceId: "file", automatic: false, active: true, database: { id: "other" } },
    ]);
});

test("sends the player's finished games with their start, time and class, once", async () => {
    listed(
        game(1),
        game(2, { result: "*" }),
        game(3, { white: "Someone" }),
        game(4, { time: null }),
        // A daily game: its clocks run for days.
        game(5, { time_control: "1/259200" }),
        game(6, { time_control: "180+2" }),
        game(7, { date: "2026.12.07" }),
    );
    expect(await logPlayedGames(store)).toEqual({ written: 1, complete: true });
    const sent = mocks.log.mock.calls[0][0];
    expect(sent).toEqual([
        {
            contentId: "id-1",
            startedAt: Date.UTC(2026, 11, 9, 16, 30),
            playedMs: 1_200_000,
            timeClass: "rapid",
            white: "Ann",
            black: "Rival",
        },
        expect.objectContaining({ contentId: "id-6", timeClass: "blitz" }),
    ]);
    expect(mocks.getGames.mock.calls.every(([handle]) => handle.id === "db")).toBe(true);
    const { coachNotebookRevisionAtom: revision } = await import("./coachNotebookRevision");
    expect(store.get(revision as typeof coachNotebookRevisionAtom)).toBe(1);

    expect(await logPlayedGames(store)).toEqual({ written: 0, complete: true });
    expect(mocks.log).toHaveBeenCalledOnce();
});

test("reads no game while automatic logging is off", async () => {
    mocks.since.mockResolvedValue(null);
    expect(await logPlayedGames(store)).toEqual({ written: 0, complete: true });
    expect(mocks.getGames).not.toHaveBeenCalled();
});

test("games of a failed write go out with the next run; the failure is logged once", async () => {
    listed(game(1));
    mocks.log.mockRejectedValueOnce(new Error("busy")).mockRejectedValueOnce(new Error("busy"));
    await expect(logPlayedGames(store)).rejects.toThrow("busy");
    await expect(logPlayedGames(store)).rejects.toThrow("busy");
    expect(mocks.warnSafely).toHaveBeenCalledOnce();
    expect(await logPlayedGames(store)).toEqual({ written: 1, complete: true });

    // A run that worked starts over: the next failure is said again.
    mocks.since.mockRejectedValueOnce(new Error("busy"));
    await expect(logPlayedGames(store)).rejects.toThrow("busy");
    expect(mocks.warnSafely).toHaveBeenCalledTimes(2);
});

test("a source that cannot be read is logged once and leaves the others alone", async () => {
    mocks.sources.mockReturnValue([
        { sourceId: "broken", automatic: true, active: true, database: { id: "broken" } },
        { sourceId: "lichess", automatic: true, active: true, database: { id: "db" } },
    ]);
    mocks.getGames.mockImplementation(async ({ id }: { id: string }) => {
        if (id === "broken") throw new Error("no file");
        return { data: [game(1)], count: 1 };
    });
    expect(await logPlayedGames(store)).toEqual({ written: 1, complete: false });
    await logPlayedGames(store);
    expect(mocks.warnSafely).toHaveBeenCalledOnce();
    expect(mocks.warnSafely.mock.calls[0][0]).toContain("no file");
});

test("a cancelled read of a source leaves the log incomplete", async () => {
    mocks.getGames.mockRejectedValue(new DOMException("stopped", "AbortError"));
    expect(await logPlayedGames(store)).toEqual({ written: 0, complete: false });
});

test("a queued run starts after a failed one and answers with its own failure", async () => {
    listed();
    mocks.since
        .mockRejectedValueOnce(new Error("first"))
        .mockRejectedValueOnce(new Error("second"));
    const first = logPlayedGames(store);
    const second = logPlayedGames(store);
    await expect(first).rejects.toThrow("first");
    await expect(second).rejects.toThrow("second");
});

test("calls during a run share the one run that follows it", async () => {
    let release!: (since: number) => void;
    mocks.since.mockReturnValueOnce(new Promise((resolve) => (release = resolve)));
    listed();
    const first = logPlayedGames(store);
    const second = logPlayedGames(store);
    expect(logPlayedGames(store)).toBe(second);
    release(0);
    await Promise.all([first, second]);
    expect(mocks.since).toHaveBeenCalledTimes(2);
});

test("a game without a full date and time has no start", () => {
    expect(startOfGame({ date: "2026.12.??", time: "10:00:00" })).toBeNull();
    expect(startOfGame({ date: "2026.12.09", time: null })).toBeNull();
    expect(startOfGame({ date: "2026.12.09", time: "10:00:05" })).toBe(
        Date.UTC(2026, 11, 9, 10, 0, 5),
    );
});
