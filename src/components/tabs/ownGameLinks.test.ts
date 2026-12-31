import { createStore } from "jotai";
import type { ScopedMutator } from "swr";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { GameLink, GameListQuery, NormalizedGame } from "@/bindings";
import { lex } from "@/state/tests/lexPgn";
import { parsePGN } from "@/utils/chess";

const mocks = vi.hoisted(() => ({
    lexPgn: vi.fn(),
    getGames: vi.fn(),
    insertDbGame: vi.fn(),
    countPgnGames: vi.fn(),
    writeFileGame: vi.fn(),
    publishDatabaseList: vi.fn(),
    downloadInAccountTurn: vi.fn(),
    openDatabaseGame: vi.fn(),
    openedGameOrigin: vi.fn(),
    activateOrOpenTab: vi.fn(),
    warnSafely: vi.fn(),
}));

vi.mock("@/platform/tauri", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/tauri")>()),
    tauri: {
        lexPgn: mocks.lexPgn,
        getGames: mocks.getGames,
        insertDbGame: mocks.insertDbGame,
        countPgnGames: mocks.countPgnGames,
    },
}));
vi.mock("@/platform/errors", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/platform/errors")>()),
    warnSafely: mocks.warnSafely,
}));
vi.mock("@/utils/files", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/files")>()),
    writeFileGame: mocks.writeFileGame,
}));
vi.mock("@/hooks/useDatabaseList", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/hooks/useDatabaseList")>()),
    publishDatabaseList: mocks.publishDatabaseList,
}));
vi.mock("@/state/accountDownload", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/state/accountDownload")>()),
    downloadInAccountTurn: mocks.downloadInAccountTurn,
}));
vi.mock("@/utils/databaseGame", () => ({ openDatabaseGame: mocks.openDatabaseGame }));
vi.mock("@/utils/tabs", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/utils/tabs")>()),
    openedGameOrigin: mocks.openedGameOrigin,
}));
vi.mock("@/components/coach/openReviewedGame", () => ({
    activateOrOpenTab: mocks.activateOrOpenTab,
}));

import { runForAccount } from "@/state/accountDownload";
import { sessionsAtom } from "@/state/atoms";
import { openOwnGameLink, type OwnGameLinkDeps } from "./ownGameLinks";

const lichess: GameLink = { site: "lichess", game_id: "abcdefgh" };
const chessCom: GameLink = { site: "chess-com", game_type: "live", game_id: "123" };

const pgn = (headers: Record<string, string> = {}, moves = "1. e4 e5 2. Nf3") => {
    const all = {
        Site: "https://lichess.org/game/abcdefgh",
        Date: "2026.12.19",
        White: "Me",
        Black: "Rival",
        Result: "1-0",
        ...headers,
    };
    const tags = Object.entries(all).map(([key, value]) => `[${key} "${value}"]`);
    return `${tags.join("\n")}\n\n${moves} ${all.Result}\n`;
};

const row = (fields: Partial<NormalizedGame> = {}) =>
    ({
        id: 7,
        fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
        event: "",
        site: "https://lichess.org/abcdefgh",
        date: "2026.12.19",
        white: "Me",
        black: "Rival",
        result: "1-0",
        moves: "1. e4 e5 2. Nf3",
        ...fields,
    }) as NormalizedGame;

const origin = { kind: "database", gameId: 7 };
const file = { id: { id: "account-file" }, kind: "pgnWorkspace" };
let listing: ReturnType<typeof listed>;
/** What the account's database holds, newest first. */
let stored: NormalizedGame[];
let deps: OwnGameLinkDeps;
let controller: AbortController;

function listed(
    provider: "lichess" | "chesscom",
    { linked = true, games = 10, status = "ready" } = {},
) {
    return {
        databases: [
            {
                type: "success",
                file: { id: { id: "db" }, kind: "database" },
                filename: `me_${provider}.db3`,
                title: "me",
                game_count: games,
                ...(linked
                    ? { collection: { account: { provider, account: "me" }, status, file } }
                    : {}),
            },
        ],
        collections: [],
        unread: [],
    };
}

async function open(link: GameLink, text: string) {
    return openOwnGameLink({ link, pgn: text, tree: await parsePGN(text) }, deps);
}

beforeEach(() => {
    vi.clearAllMocks();
    mocks.lexPgn.mockImplementation(async (text: string) => lex(text));
    stored = [];
    listing = listed("lichess");
    controller = new AbortController();
    const store = createStore();
    store.set(sessionsAtom, [
        { lichess: { username: "me", account: {} as never }, updatedAt: 1 },
        { chessCom: { username: "me", stats: {} as never }, updatedAt: 1 },
    ]);
    deps = {
        store,
        cache: { get: () => ({ data: listing }) } as never,
        mutate: vi.fn() as unknown as ScopedMutator,
        setTabs: vi.fn(),
        showBoard: vi.fn(),
        signal: controller.signal,
    };
    mocks.publishDatabaseList.mockImplementation(async () => listing);
    mocks.getGames.mockImplementation(async (_database, query: GameListQuery) => ({
        data: query.options?.page === 1 ? stored : [],
        count: null,
    }));
    mocks.countPgnGames.mockResolvedValue(10);
    mocks.openedGameOrigin.mockResolvedValue(origin);
    mocks.activateOrOpenTab.mockImplementation(async ({ open: create }) => {
        await create();
        return { status: "opened", tabId: "tab" };
    });
    mocks.downloadInAccountTurn.mockResolvedValue({ status: "finished" });
});

afterEach(() => {
    vi.useRealTimers();
});

const openedGame = () => mocks.openDatabaseGame.mock.calls.map(([params]) => params.game);

describe("a Lichess game", () => {
    test.each([
        "https://lichess.org/abcdefgh",
        "https://lichess.org/game/abcdefgh",
        "https://lichess.org/abcdefgh/black",
        "https://lichess.org/game/abcdefgh/white",
    ])("stored with the site %s opens without adding it again", async (site) => {
        stored = [row({ id: 8, site: "https://lichess.org/otherone" }), row({ site })];

        expect(await open(lichess, pgn())).toEqual({ status: "handled" });

        expect(openedGame()).toEqual([stored[1]]);
        // The document's own setter: it also makes the new tab the active one.
        expect(mocks.openDatabaseGame.mock.calls[0][0].setTabs).toBe(deps.setTabs);
        // No report is put in front, and a tab that already shows the game is recognised.
        expect(mocks.activateOrOpenTab).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ landing: null, origin }),
        );
        expect(mocks.activateOrOpenTab.mock.calls[0][0]).not.toHaveProperty("onOpened");
        expect(mocks.getGames.mock.calls[0][1].playerName).toBe("Rival");
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
        expect(mocks.downloadInAccountTurn).not.toHaveBeenCalled();
    });

    test("that is missing is added to the account's file, then opened", async () => {
        const text = pgn();
        mocks.writeFileGame.mockImplementation(async () => {
            stored = [row()];
        });

        expect(await open(lichess, text)).toEqual({ status: "handled" });

        expect(mocks.writeFileGame).toHaveBeenCalledExactlyOnceWith(file, 10, text, {
            kind: "append",
        });
        expect(openedGame()).toEqual(stored);
    });

    test("that is missing is added to a plain account database", async () => {
        listing = listed("lichess", { linked: false });
        mocks.insertDbGame.mockImplementation(async () => {
            stored = [row()];
        });

        expect(await open(lichess, pgn())).toEqual({ status: "handled" });

        expect(mocks.insertDbGame).toHaveBeenCalledOnce();
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test("that a running download brings is not added a second time", async () => {
        let finish!: () => void;
        const download = runForAccount("lichess_me", () => new Promise<void>((r) => (finish = r)));
        const opening = open(lichess, pgn());
        await vi.waitFor(() => expect(mocks.getGames).toHaveBeenCalled());
        stored = [row()];
        finish();
        await download;

        expect(await opening).toEqual({ status: "handled" });
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test("against an unnamed player is looked for without a name", async () => {
        stored = [row({ black: "" })];
        await open(lichess, pgn({ Black: "?" }));
        expect(mocks.getGames.mock.calls[0][1]).not.toHaveProperty("playerName");
    });

    test("whose file cannot be written is reported as not added, with the reason logged", async () => {
        mocks.writeFileGame.mockRejectedValue(new Error("disk full"));

        expect(await open(lichess, pgn())).toEqual({ status: "not-added" });

        expect(mocks.warnSafely).toHaveBeenCalledExactlyOnceWith(
            "The linked game lichess abcdefgh of lichess_me was not added: disk full",
        );
        expect(mocks.activateOrOpenTab).not.toHaveBeenCalled();
    });

    test("is given up after the wait and not added later", async () => {
        vi.useFakeTimers();
        let finish!: () => void;
        const download = runForAccount("lichess_me", () => new Promise<void>((r) => (finish = r)));
        const opening = open(lichess, pgn());
        await vi.advanceTimersByTimeAsync(30_000);
        expect(await opening).toEqual({ status: "not-added" });

        finish();
        await download;
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
        expect(mocks.activateOrOpenTab).not.toHaveBeenCalled();
    });

    test("opens nothing and logs nothing once the window's link handling ended", async () => {
        mocks.getGames.mockImplementation(async () => {
            controller.abort();
            return { data: [row()], count: null };
        });

        expect(await open(lichess, pgn())).toEqual({ status: "handled" });

        expect(mocks.activateOrOpenTab).not.toHaveBeenCalled();
        expect(mocks.warnSafely).not.toHaveBeenCalled();
    });

    test("does nothing when the window's link handling ended before", async () => {
        controller.abort();
        expect(await open(lichess, pgn())).toEqual({ status: "handled" });
        expect(mocks.getGames).not.toHaveBeenCalled();
    });

    test("opens nothing when the link handling ends while the stored game is looked up", async () => {
        stored = [row()];
        mocks.openedGameOrigin.mockImplementation(async () => {
            controller.abort();
            return origin;
        });
        expect(await open(lichess, pgn())).toEqual({ status: "handled" });
        expect(mocks.activateOrOpenTab).not.toHaveBeenCalled();
    });

    test("that is stored but cannot be shown keeps its failure", async () => {
        stored = [row()];
        const error = new Error("unreadable");
        mocks.activateOrOpenTab.mockResolvedValue({ status: "failed", error });
        expect(await open(lichess, pgn())).toEqual({ status: "failed", error });
    });
});

describe("a Chess.com game", () => {
    // The single game is dated by its end; its downloaded copy by its start.
    const text = pgn({ Site: "Chess.com", Date: "2026.12.20" });
    const copy = (fields: Partial<NormalizedGame> = {}) => row({ site: "Chess.com", ...fields });

    beforeEach(() => {
        listing = listed("chesscom");
    });

    test("is found by players, day and moves", async () => {
        stored = [
            copy({ id: 1, moves: "1. e4 e5 2. Nc3" }),
            copy({ id: 2, date: "2026.12.18" }),
            copy({ id: 3, white: "Rival", black: "Me" }),
            copy({ id: 4, moves: "1. e4 {my note} e5 (1... c5) 2. Nf3" }),
            copy({ id: 5 }),
        ];

        expect(await open(chessCom, text)).toEqual({ status: "handled" });

        expect(openedGame()).toEqual([stored[3]]);
        expect(mocks.downloadInAccountTurn).not.toHaveBeenCalled();
    });

    test("tagged with the variant name normal is standard chess", async () => {
        const own = pgn({ Site: "Chess.com", Date: "2026.12.20", Variant: "normal" });
        stored = [copy()];

        expect(await open(chessCom, own)).toEqual({ status: "handled" });

        expect(openedGame()).toEqual([stored[0]]);
    });

    test("from another start position is another game", async () => {
        const fen = "brkbqrnn/pppppppp/8/8/8/8/PPPPPPPP/BRKBQRNN w";
        const other = fen.replace("brkbqrnn", "rbkbqrnn").replace("BRKBQRNN", "RBKBQRNN");
        const own = pgn({
            Site: "Chess.com",
            Variant: "Chess960",
            SetUp: "1",
            FEN: `${fen} FBfb - 0 1`,
        });
        stored = [
            copy({ id: 1 }),
            copy({ id: 2, fen: `${other} FBfb - 0 1` }),
            copy({ id: 3, fen: `${fen} KQkq - 0 1` }),
        ];

        expect(await open(chessCom, own)).toEqual({ status: "handled" });

        expect(openedGame()).toEqual([stored[2]]);
    });

    test("that is missing comes with the account download, repeated while the site lags", async () => {
        vi.useFakeTimers();
        mocks.downloadInAccountTurn
            .mockResolvedValueOnce({ status: "finished" })
            .mockImplementationOnce(async () => {
                stored = [copy()];
                return { status: "finished" };
            });

        const opening = open(chessCom, text);
        await vi.advanceTimersByTimeAsync(4_000);

        expect(await opening).toEqual({ status: "handled" });
        expect(mocks.downloadInAccountTurn).toHaveBeenCalledTimes(2);
        // Nobody asked for a download, so it opens no folder picker and shows no failure.
        expect(mocks.downloadInAccountTurn.mock.calls[0][2]).toMatchObject({ quiet: true });
        expect(mocks.writeFileGame).not.toHaveBeenCalled();
    });

    test("is not downloaded again after a failed download", async () => {
        mocks.downloadInAccountTurn.mockRejectedValue(new Error("offline"));
        expect(await open(chessCom, text)).toEqual({ status: "not-added" });
        expect(mocks.downloadInAccountTurn).toHaveBeenCalledOnce();
    });

    test("is not waited for when the download cannot run", async () => {
        mocks.downloadInAccountTurn.mockResolvedValue({ status: "migration-required" });
        expect(await open(chessCom, text)).toEqual({ status: "not-added" });
        expect(mocks.downloadInAccountTurn).toHaveBeenCalledOnce();
    });

    test("the site does not list after three downloads is not added", async () => {
        vi.useFakeTimers();
        const opening = open(chessCom, text);
        await vi.advanceTimersByTimeAsync(12_000);
        expect(await opening).toEqual({ status: "not-added" });
        expect(mocks.downloadInAccountTurn).toHaveBeenCalledTimes(3);
    });

    test("whose download fails after the wait leaves only a log line", async () => {
        vi.useFakeTimers();
        let fail!: () => void;
        mocks.downloadInAccountTurn.mockReturnValue(
            new Promise((_resolve, reject) => (fail = () => reject(new Error("offline")))),
        );
        const opening = open(chessCom, text);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(await opening).toEqual({ status: "not-added" });

        fail();
        await vi.advanceTimersByTimeAsync(0);
        expect(mocks.warnSafely).toHaveBeenLastCalledWith(
            "The late download for chess-com 123 of chesscom_me failed: offline",
        );
    });
});

describe("opens as any other game", () => {
    test.each<[string, GameLink, string]>([
        ["another player's game", lichess, pgn({ White: "Someone" })],
        ["an unfinished game", lichess, pgn({ Result: "*" })],
        ["a variant the downloads leave out", lichess, pgn({ Variant: "Atomic" })],
        ["a game whose account was never downloaded", chessCom, pgn()],
    ])("%s", async (_name, link, text) => {
        expect(await open(link, text)).toEqual({ status: "not-own" });
        expect(mocks.getGames).not.toHaveBeenCalled();
        expect(mocks.warnSafely).not.toHaveBeenCalled();
    });

    test.each([{ games: 0 }, { status: "stale" }])("with the database %o", async (state) => {
        listing = listed("lichess", state);
        expect(await open(lichess, pgn())).toEqual({ status: "not-own" });
    });
});
