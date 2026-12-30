import { beforeEach, describe, expect, test, vi } from "vitest";
import type { FileWorkspaceHandle, WorkspaceEntry } from "@/bindings";
import { repertoirePlaceOf } from "@/utils/coach/repertoireLinks";
import { lex } from "./tests/lexPgn";

const mocks = vi.hoisted(() => ({
    listFileWorkspace: vi.fn(),
    fileRevision: vi.fn(),
    countPgnGames: vi.fn(),
    readGame: vi.fn(),
    lexPgn: vi.fn(),
}));
vi.mock("@/platform/tauri", () => ({ tauri: mocks }));
vi.mock("@/platform/native", () => ({
    platform: vi.fn(() => "linux"),
    warn: vi.fn(() => Promise.resolve()),
    error: vi.fn(() => Promise.resolve()),
}));

const {
    MAX_COACH_REPERTOIRE_BYTES,
    REPERTOIRE_BOUNDS,
    indexedRepertoireColor,
    onPausedLine,
    readRepertoireIndex,
    refreshRepertoireIndex,
    rereadRepertoireIndex,
    repertoireContext,
    repertoireContextWith,
    resetRepertoireIndexForTests,
    withoutPausedChapters,
} = await import("./repertoireIndex");

const workspace = {
    id: { id: "workspace" },
    kind: "fileWorkspace",
} as unknown as FileWorkspaceHandle;
const AFTER_E4_E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

function file(name: string, type: "repertoire" | "game", gameCount: number | null): WorkspaceEntry {
    return {
        handle: { id: { id: name }, kind: "file" } as unknown as FileWorkspaceHandle,
        kind: "file",
        name,
        children: [],
        metadata: { type, tags: [] },
        readError: null,
        gameCount,
        // The listing's whole-second time never changes here: the index must not depend on it.
        lastModified: 1n,
    };
}

function folder(name: string, children: WorkspaceEntry[]): WorkspaceEntry {
    return {
        handle: { id: { id: name }, kind: "directory" } as unknown as FileWorkspaceHandle,
        kind: "directory",
        name,
        children,
        metadata: null,
        readError: null,
        gameCount: null,
        lastModified: 0n,
    };
}

/** `text` without the codes that link to its places. */
const withoutCodes = (text: string | null) => text?.replace(/ \[\[rep:[^\]]+\]\]/g, "");

/** The games of each file by name; `readGame` serves them by index. */
let games: Record<string, string[]> = {};
/** The native revision of each file by name; a file without one has "r1". */
let revisions: Record<string, string> = {};

function serve(entries: WorkspaceEntry[]) {
    mocks.listFileWorkspace.mockResolvedValue({ entries, unread: [] });
}

beforeEach(() => {
    vi.resetAllMocks();
    resetRepertoireIndexForTests();
    games = {
        "Open games": [
            "1. e4 e5 2. Nf3 {The main move.} Nc6 (2... Nf6 3. Nxe5) 3. Bb5 *",
            "1. d4 d5 *",
        ],
        Vienna: ["1. e4 e5 2. Nc3 Nf6 *"],
        "My games": ["1. e4 e5 2. Ke2 *"],
    };
    mocks.countPgnGames.mockImplementation(
        async (handle: { id: { id: string } }) => games[handle.id.id]?.length ?? 0,
    );
    mocks.readGame.mockImplementation(async (handle: { id: { id: string } }, index: number) => {
        const pgn = games[handle.id.id]?.[index];
        if (pgn === undefined) throw new Error("no such game");
        return {
            pgn,
            stamp: "stamp",
            revision: revisions[handle.id.id] ?? "r1",
            present: true,
        };
    });
    mocks.lexPgn.mockImplementation(async (pgn: string) => lex(pgn));
    revisions = {};
    mocks.fileRevision.mockImplementation(
        async (handle: { id: { id: string } }) => revisions[handle.id.id] ?? "r1",
    );
});

test("repertoire files anywhere in the workspace are indexed; other files are not read", async () => {
    serve([
        file("My games", "game", 1),
        folder("Openings", [file("Open games", "repertoire", 2), file("Vienna", "repertoire", 1)]),
    ]);
    await refreshRepertoireIndex(workspace);
    expect(mocks.readGame.mock.calls.map(([handle]) => handle.id.id)).toEqual([
        "Open games",
        "Open games",
        "Vienna",
    ]);

    mocks.readGame.mockClear();
    const context = await repertoireContext(AFTER_E4_E5.replace("0 2", "7 31"));
    expect(context.partial).toBe(false);
    expect(withoutCodes(context.text)).toContain(
        'Repertoire file "Open games", chapter "Chapter 1":\n2. Nf3 {The main move.} Nc6 (2... Nf6 3. Nxe5) 3. Bb5',
    );
    expect(withoutCodes(context.text)).toContain(
        'Repertoire file "Vienna", chapter "Chapter 1":\n2. Nc3 Nf6',
    );
    expect(context.text).not.toContain("Ke2");
    expect(context.text).not.toContain("[FEN");
    // Only the games in which the position occurs are read again for the question.
    expect(mocks.readGame).toHaveBeenCalledTimes(2);
});

test("the Coach reads its own comments in a repertoire as plain prose, without the line mark", async () => {
    games["Open games"] = [
        "1. e4 e5 2. Nf3 {Mine. [%crcoach The main move.]} Nc6 (2... Nf6 {[%crcoachline] [%crcoach Petroff.]}) *",
    ];
    serve([file("Open games", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    const context = await repertoireContext(AFTER_E4_E5);
    expect(context.text).toContain(
        "2. Nf3 {Mine. Coach: The main move.} Nc6 (2... Nf6 {Coach: Petroff.}",
    );
    expect(context.text).not.toContain("crcoach");
});

test("a position outside the repertoire has no text, and without a workspace nothing is asked", async () => {
    serve([file("Vienna", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    expect(await repertoireContext("8/8/8/8/8/8/8/K6k w - - 0 1")).toEqual({
        text: null,
        partial: false,
    });
    // The end of a line is in the repertoire, but there is nothing below it to tell.
    const end = "rnbqkb1r/pppp1ppp/5n2/4p3/4P3/2N5/PPPP1PPP/R1BQKBNR w KQkq - 2 3";
    expect((await repertoireContext(end)).text).toBeNull();

    await refreshRepertoireIndex(null);
    expect(await repertoireContext(AFTER_E4)).toEqual({ text: null, partial: false });
});

test("files of the same name are labelled with their folder, also a file that is not read again", async () => {
    games.white = ["1. e4 *"];
    games.black = ["1. e4 c5 *"];
    const sidelines = (id: string, type: "repertoire" | "game" = "repertoire") => ({
        ...file("Sidelines", type, 1),
        handle: { id: { id }, kind: "file" } as unknown as FileWorkspaceHandle,
    });
    const read = async (entries: WorkspaceEntry[]) => {
        serve(entries);
        await refreshRepertoireIndex(workspace);
        const { files, signature } = readRepertoireIndex(workspace)!;
        return {
            labels: files.map(({ label }) => label),
            paths: files.map(({ path }) => path),
            signature,
        };
    };
    const white = folder("Openings", [folder("White", [sidelines("white")])]);
    const vienna = file("Vienna", "repertoire", 1);
    const alone = await read([white, vienna]);
    expect(alone.labels).toEqual(["Sidelines", "Vienna"]);
    expect(alone.paths).toEqual(["Openings / White / Sidelines", "Vienna"]);

    mocks.readGame.mockClear();
    const both = await read([white, folder("Black", [sidelines("black")]), vienna]);
    expect(both.labels).toEqual(["Openings / White / Sidelines", "Black / Sidelines", "Vienna"]);
    expect(mocks.readGame.mock.calls.map(([handle]) => handle.id.id)).toEqual(["black"]);

    // A namesake that is no repertoire counts too, and a preparation kept with the old label is stale.
    const beside = await read([white, sidelines("game", "game"), vienna]);
    expect(beside.labels).toEqual(["Openings / White / Sidelines", "Vienna"]);
    expect(beside.signature).not.toBe(alone.signature);
});

test("the look-up names files of the same name with their folder, a unique name stays bare (f-20261226-06)", async () => {
    games.white = ["1. e4 e5 2. Bc4 *", "1. e4 e5 2. Bc4 *"];
    games.black = ["1. e4 e5 {Mine.} *"];
    const sidelines = (id: string) => ({
        ...file("Sidelines", "repertoire", games[id].length),
        handle: { id: { id }, kind: "file" } as unknown as FileWorkspaceHandle,
    });
    serve([
        folder("White", [sidelines("white")]),
        folder("Black", [sidelines("black")]),
        file("Vienna", "repertoire", 1),
    ]);
    // Asked while the last file is still read: the files read by then have their labels already.
    let during: Promise<{ text: string | null }> | undefined;
    const readGame = mocks.readGame.getMockImplementation()!;
    mocks.readGame.mockImplementation(async (handle: { id: { id: string } }, index: number) => {
        if (handle.id.id === "Vienna") during ??= repertoireContext(AFTER_E4_E5);
        return readGame(handle, index);
    });
    await refreshRepertoireIndex(workspace);
    expect((await during!).text).toContain('Repertoire file "White / Sidelines", chapter');

    const text = withoutCodes((await repertoireContext(AFTER_E4_E5)).text);
    expect(text).toContain('Repertoire file "White / Sidelines", chapter "Chapter 1":');
    expect(text).toContain(
        'The position is also in: Repertoire file "White / Sidelines", chapter "Chapter 2"',
    );
    expect(text).toContain(
        'Repertoire file "Black / Sidelines", chapter "Chapter 1": the line ends here.',
    );
    expect(text).toContain('Repertoire file "Vienna", chapter "Chapter 1":');
    expect(text).not.toContain('"Sidelines"');
});

test("a file is read again only when its revision changed", async () => {
    serve([file("Open games", "repertoire", 2), file("Vienna", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    mocks.readGame.mockClear();
    await refreshRepertoireIndex(workspace);
    expect(mocks.readGame).not.toHaveBeenCalled();

    // An edit in the same second with the same number of games: only the native revision tells.
    games.Vienna = ["1. e4 e5 2. Nc3 Nc6 *"];
    revisions.Vienna = "r2";
    await refreshRepertoireIndex(workspace);
    expect(mocks.readGame.mock.calls.map(([handle]) => handle.id.id)).toEqual(["Vienna"]);
    expect((await repertoireContext(AFTER_E4_E5)).text).toContain("2. Nc3 Nc6");

    // A file whose revision cannot be told is read again every time.
    mocks.readGame.mockClear();
    mocks.fileRevision.mockImplementation(async (handle: { id: { id: string } }) => {
        if (handle.id.id === "Vienna") throw new Error("no revision");
        return "r1";
    });
    await refreshRepertoireIndex(workspace);
    await refreshRepertoireIndex(workspace);
    expect(mocks.readGame.mock.calls.map(([handle]) => handle.id.id)).toEqual(["Vienna", "Vienna"]);
    expect((await repertoireContext(AFTER_E4_E5)).partial).toBe(false);

    // A file that left the workspace leaves the index.
    serve([file("Open games", "repertoire", 2)]);
    await refreshRepertoireIndex(workspace);
    expect((await repertoireContext(AFTER_E4_E5)).text).not.toContain("Vienna");
});

test("an unreadable game is skipped and the answer says the repertoire was partly read", async () => {
    games["Open games"][1] = undefined as unknown as string;
    serve([file("Open games", "repertoire", 2)]);
    await refreshRepertoireIndex(workspace);
    const context = await repertoireContext(AFTER_E4_E5);
    expect(context.text).toContain("2. Nf3");
    expect(context.partial).toBe(true);
});

test("more repertoire files than the bound, or a failed listing, leave the index partial", async () => {
    serve(
        Array.from({ length: REPERTOIRE_BOUNDS.files + 1 }, (_, index) =>
            file(`Empty ${index}`, "repertoire", 0),
        ),
    );
    await refreshRepertoireIndex(workspace);
    expect((await repertoireContext(AFTER_E4)).partial).toBe(true);

    resetRepertoireIndexForTests();
    mocks.listFileWorkspace.mockRejectedValue(new Error("workspace is gone"));
    await refreshRepertoireIndex(workspace);
    expect(await repertoireContext(AFTER_E4)).toEqual({ text: null, partial: true });
});

test("a question asked while the index is still being built says so", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    serve([file("Vienna", "repertoire", 1)]);
    mocks.readGame.mockImplementationOnce(async () => {
        await held;
        return { pgn: games.Vienna[0], stamp: "stamp", revision: "r1", present: true };
    });
    const building = refreshRepertoireIndex(workspace);
    // A second call joins the refresh that runs.
    expect(refreshRepertoireIndex(workspace)).toBe(building);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await repertoireContext(AFTER_E4_E5)).toEqual({ text: null, partial: true });
    release();
    await building;
    expect((await repertoireContext(AFTER_E4_E5)).partial).toBe(false);
});

test("a reread waits for a refresh that may have missed a write, then reads the file again", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    serve([file("Vienna", "repertoire", 1)]);
    const before = games.Vienna[0];
    mocks.readGame.mockImplementationOnce(async () => {
        await held;
        return { pgn: before, stamp: "stamp", revision: "r1", present: true };
    });
    const building = refreshRepertoireIndex(workspace);
    await vi.waitFor(() => expect(mocks.readGame).toHaveBeenCalledOnce());
    // The write lands while the running refresh holds the old text.
    games.Vienna = ["1. e4 e5 2. f4 exf4 *"];
    revisions = { Vienna: "r2" };
    const rereading = rereadRepertoireIndex(workspace);
    release();
    await building;
    await rereading;
    const [vienna] = readRepertoireIndex(workspace)!.files;
    expect(vienna.chapters[0].nodes.map(({ san }) => san)).toEqual([
        null,
        "e4",
        "e5",
        "f4",
        "exf4",
    ]);
});

test("a reread whose workspace was replaced meanwhile leaves the new index alone", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    serve([file("Open games", "repertoire", 2)]);
    mocks.readGame.mockImplementationOnce(async () => {
        await held;
        return { pgn: games["Open games"][0], stamp: "stamp", revision: "r1", present: true };
    });
    void refreshRepertoireIndex(workspace);
    const rereading = rereadRepertoireIndex(workspace);
    await vi.waitFor(() => expect(mocks.readGame).toHaveBeenCalledOnce());
    const other = { id: { id: "other" }, kind: "fileWorkspace" } as unknown as FileWorkspaceHandle;
    serve([file("Vienna", "repertoire", 1)]);
    await refreshRepertoireIndex(other);
    release();
    await rereading;
    expect(readRepertoireIndex(other)?.files.map(({ label }) => label)).toEqual(["Vienna"]);
});

const SHORTENED =
    "(Shortened to fit: the repertoire holds more from this position than is shown here.)";

test("the text stays within its bound and says when it was cut", async () => {
    const long = Array.from(
        { length: 400 },
        (_, index) => `{note ${index} ${"x".repeat(40)}}`,
    ).join(" ");
    games.Vienna = [`1. e4 e5 2. Nc3 ${long} Nf6 *`];
    serve([file("Vienna", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    const context = await repertoireContext(AFTER_E4_E5);
    expect(new TextEncoder().encode(context.text!).length).toBeLessThanOrEqual(
        MAX_COACH_REPERTOIRE_BYTES,
    );
    expect(context.text!.endsWith(` …\n\n${SHORTENED}`)).toBe(true);
    // Cut to fit only: everything was read.
    expect(context.partial).toBe(false);
});

test("a game the native side left out or reports as absent is skipped as unread", async () => {
    serve([file("Open games", "repertoire", 2)]);
    mocks.readGame.mockImplementation(async (_handle: unknown, index: number) => ({
        pgn: index === 0 ? "" : games["Open games"][0],
        stamp: "stamp",
        revision: "r1",
        present: index !== 0,
    }));
    await refreshRepertoireIndex(workspace);
    const context = await repertoireContext(AFTER_E4_E5);
    expect(context.text).toContain('Repertoire file "Open games", chapter "Chapter 2"');
    expect(context.partial).toBe(true);
});

test("another workspace starts a new index and the old build stops writing", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    serve([file("Open games", "repertoire", 2)]);
    mocks.readGame.mockImplementationOnce(async () => {
        await held;
        return { pgn: games["Open games"][0], stamp: "stamp", revision: "r1", present: true };
    });
    const first = refreshRepertoireIndex(workspace);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const other = { id: { id: "other" }, kind: "fileWorkspace" } as unknown as FileWorkspaceHandle;
    serve([file("Vienna", "repertoire", 1)]);
    const second = refreshRepertoireIndex(other);
    release();
    await Promise.all([first, second]);
    const context = await repertoireContext(AFTER_E4_E5);
    expect(context.text).toContain("Vienna");
    expect(context.text).not.toContain("Open games");
    expect(context.partial).toBe(false);
});

test("more than three games with the position are told in part, and the text says so", async () => {
    // Five games that each play on differently: none repeats another (O12).
    games.Vienna = ["a3", "a4", "h3", "h4", "b3"].map((move) => `1. e4 e5 2. Nc3 Nf6 3. ${move} *`);
    serve([file("Vienna", "repertoire", 5)]);
    await refreshRepertoireIndex(workspace);
    const context = await repertoireContext(AFTER_E4_E5);
    // The other two are only named.
    expect(context.text!.match(/^Repertoire file/gm)).toHaveLength(3);
    expect(context.text!.match(/Repertoire file/g)).toHaveLength(5);
    expect(context.text).toContain(SHORTENED);
    expect(context.partial).toBe(false);
});

test("the end of one line does not hide the same position where another line goes on", async () => {
    // After 4. Nc3 the main line ends; the side line reaches the same position by 3. Nc3 and
    // 4. Bc4 and plays on.
    games.Italian = ["1. e4 e5 2. Nf3 Nc6 3. Bc4 (3. Nc3 Nf6 4. Bc4 Bc5 5. d3) 3... Nf6 4. Nc3 *"];
    // Three games that only end in the position must not use up the places of one that goes on.
    games.Ends = [
        "1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Nc3 *",
        "1. e4 e5 2. Nf3 Nc6 3. Nc3 Nf6 4. Bc4 *",
        "1. e4 e5 2. Nc3 Nc6 3. Nf3 Nf6 4. Bc4 *",
        "1. Nf3 Nc6 2. e4 e5 3. Bc4 Nf6 4. Nc3 Bb4 *",
    ];
    serve([file("Ends", "repertoire", 4), file("Italian", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    const context = await repertoireContext(
        "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R b KQkq - 5 4",
    );
    expect(withoutCodes(context.text)).toContain(
        'Repertoire file "Ends", chapter "Chapter 4":\n4... Bb4',
    );
    expect(withoutCodes(context.text)).toContain(
        'Repertoire file "Italian", chapter "Chapter 1":\n4... Bc5 5. d3',
    );
    expect(context.text!.match(/Repertoire file/g)).toHaveLength(2);
    expect(context.partial).toBe(false);
});

test("a file the listing could not read or count is unread, not empty", async () => {
    for (const unreadable of [
        { ...file("Locked", "repertoire", null), readError: "permission" as const },
        file("Uncounted", "repertoire", null),
    ]) {
        resetRepertoireIndexForTests();
        serve([unreadable, file("Vienna", "repertoire", 1)]);
        await refreshRepertoireIndex(workspace);
        const context = await repertoireContext(AFTER_E4_E5);
        expect(context.text).toContain("Vienna");
        expect(context.partial).toBe(true);
        // It stays unread: the next refresh looks again instead of trusting an empty index.
        mocks.fileRevision.mockClear();
        await refreshRepertoireIndex(workspace);
        expect((await repertoireContext("8/8/8/8/8/8/8/K6k w - - 0 1")).partial).toBe(true);
    }
});

test("a game that is gone or left out when the question is asked makes the answer partial", async () => {
    serve([file("Vienna", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    for (const reread of [
        { pgn: "", present: false },
        { pgn: "", present: true, omission: "tooLarge" },
    ]) {
        mocks.readGame.mockResolvedValueOnce({ stamp: "stamp", revision: "revision", ...reread });
        expect(await repertoireContext(AFTER_E4_E5)).toEqual({ text: null, partial: true });
    }
    // A game that was shortened to end in the position has nothing to tell, and that is all.
    mocks.readGame.mockResolvedValueOnce({
        pgn: "1. e4 e5 *",
        stamp: "stamp",
        revision: "revision",
        present: true,
    });
    expect(await repertoireContext(AFTER_E4_E5)).toEqual({ text: null, partial: false });
});

test("each bound of the index stops the reading and leaves it partial", async () => {
    const all = { files: 50, games: 100, bytes: 1_000_000, entries: 10_000 };
    const twoFiles = [file("Open games", "repertoire", 2), file("Vienna", "repertoire", 1)];

    // Games: the first file uses the budget up, the second is not read.
    serve(twoFiles);
    await refreshRepertoireIndex(workspace, { ...all, games: 2 });
    expect(mocks.readGame).toHaveBeenCalledTimes(2);
    let context = await repertoireContext(AFTER_E4_E5);
    expect(context.text).toContain("Open games");
    expect(context.text).not.toContain("Vienna");
    expect(context.partial).toBe(true);

    // Bytes: a game larger than what is left is not parsed; smaller ones after it still are.
    resetRepertoireIndexForTests();
    mocks.lexPgn.mockClear();
    const first = new TextEncoder().encode(games["Open games"][0]).length;
    await refreshRepertoireIndex(workspace, { ...all, bytes: first - 1 });
    expect(mocks.lexPgn).toHaveBeenCalledTimes(2);
    context = await repertoireContext(AFTER_E4_E5);
    expect(context.text).not.toContain("Open games");
    expect(context.text).toContain("Vienna");
    expect(context.partial).toBe(true);

    // Entries: positions are indexed until the budget is spent.
    resetRepertoireIndexForTests();
    await refreshRepertoireIndex(workspace, { ...all, entries: 1 });
    expect((await repertoireContext(AFTER_E4_E5)).text).toBeNull();
    // The one entry is the start position of the first game.
    expect((await repertoireContext(START)).text).toContain("Open games");
    expect((await repertoireContext(START)).partial).toBe(true);

    // With room for everything nothing is partial.
    resetRepertoireIndexForTests();
    await refreshRepertoireIndex(workspace, all);
    expect((await repertoireContext(AFTER_E4_E5)).partial).toBe(false);
});

test("a game the native side marks as left out is not indexed", async () => {
    serve([file("Vienna", "repertoire", 1)]);
    mocks.readGame.mockResolvedValueOnce({
        pgn: games.Vienna[0],
        stamp: "stamp",
        revision: "r1",
        present: true,
        omission: "tooLarge",
    });
    await refreshRepertoireIndex(workspace);
    expect(await repertoireContext(AFTER_E4_E5)).toEqual({ text: null, partial: true });
});

test("readRepertoireIndex returns settled chapters, nodes, FileMetadata, partial and reason", async () => {
    expect(readRepertoireIndex(workspace)).toBeNull();
    expect(readRepertoireIndex(null)).toBeNull();

    games.Sicilian = [
        '[Event "Najdorf"]\n[White "Bg5"]\n[Black "Poisoned Pawn"]\n[Orientation "black"]\n[Start "[0,0]"]\n\n1. e4 c5 2. Nf3 *',
    ];
    serve([file("Sicilian", "repertoire", 1)]);

    let release!: () => void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    mocks.readGame.mockImplementationOnce(async () => {
        await held;
        return { pgn: games.Sicilian[0], stamp: "stamp", revision: "r1", present: true };
    });
    const running = refreshRepertoireIndex(workspace);
    // While a refresh is running the snapshot is not settled yet.
    expect(readRepertoireIndex(workspace)).toBeNull();
    release();
    await running;

    const other = { id: { id: "other" }, kind: "fileWorkspace" } as unknown as FileWorkspaceHandle;
    expect(readRepertoireIndex(other)).toBeNull();

    const snapshot = readRepertoireIndex(workspace);
    expect(snapshot).not.toBeNull();
    expect(snapshot!.partial).toBe(false);
    expect(snapshot!.partialReason).toBeNull();
    expect(snapshot!.files).toHaveLength(1);
    const indexed = snapshot!.files[0];
    expect(indexed.file.name).toBe("Sicilian");
    expect(indexed.file.numGames).toBe(1);
    expect(indexed.file.metadata.type).toBe("repertoire");
    expect(indexed.partial).toBe(false);
    expect(indexed.chapters).toHaveLength(1);
    expect(indexed.chapters[0].chapter).toBe(0);
    expect(indexed.chapters[0].headers).toEqual({
        orientation: "black",
        start: [0, 0],
        white: "Bg5",
        black: "Poisoned Pawn",
        event: "Najdorf",
    });
    expect(
        indexed.chapters[0].nodes.map((node) => ({
            parent: node.parent,
            san: node.san,
            path: node.path,
            halfMoves: node.halfMoves,
            hasContinuation: node.hasContinuation,
        })),
    ).toEqual([
        { parent: -1, san: null, path: [], halfMoves: 0, hasContinuation: true },
        { parent: 0, san: "e4", path: [0], halfMoves: 1, hasContinuation: true },
        { parent: 1, san: "c5", path: [0, 0], halfMoves: 2, hasContinuation: true },
        { parent: 2, san: "Nf3", path: [0, 0, 0], halfMoves: 3, hasContinuation: false },
    ]);
});

test("the entries bound also charges a line's last move", async () => {
    // 1. e4 e5 has 3 nodes: root, e4, and leaf e5.
    games.Short = ["1. e4 e5 *"];
    serve([file("Short", "repertoire", 1)]);

    // Budget of 2 leaves out the leaf move e5 and marks the index partial with bound-reached.
    await refreshRepertoireIndex(workspace, {
        files: 50,
        games: 100,
        bytes: 1_000_000,
        entries: 2,
    });
    const partial = readRepertoireIndex(workspace)!;
    expect(partial.partial).toBe(true);
    expect(partial.partialReason).toBe("bound-reached");
    expect(partial.files[0].chapters[0].nodes).toHaveLength(2);

    // Budget of 3 fits all 3 nodes including the leaf and is complete.
    resetRepertoireIndexForTests();
    await refreshRepertoireIndex(workspace, {
        files: 50,
        games: 100,
        bytes: 1_000_000,
        entries: 3,
    });
    const full = readRepertoireIndex(workspace)!;
    expect(full.partial).toBe(false);
    expect(full.partialReason).toBeNull();
    expect(full.files[0].chapters[0].nodes).toHaveLength(3);
});

test("a file whose game reports another revision is partial and read again on the next refresh", async () => {
    serve([file("Open games", "repertoire", 2)]);
    mocks.readGame
        .mockResolvedValueOnce({
            pgn: games["Open games"][0],
            stamp: "stamp",
            revision: "r1",
            present: true,
        })
        .mockResolvedValueOnce({
            pgn: games["Open games"][1],
            stamp: "stamp",
            revision: "r2",
            present: true,
        });

    await refreshRepertoireIndex(workspace);
    const first = readRepertoireIndex(workspace)!;
    expect(first.partial).toBe(true);
    expect(first.partialReason).toBe("read-failed");
    expect(first.files[0].partial).toBe(true);
    expect(first.files[0].chapters).toHaveLength(1);

    // Next refresh reads the file again even though fileRevision still reports r1.
    mocks.readGame.mockClear();
    await refreshRepertoireIndex(workspace);
    expect(mocks.readGame).toHaveBeenCalledTimes(2);
    const second = readRepertoireIndex(workspace)!;
    expect(second.partial).toBe(false);
    expect(second.partialReason).toBeNull();
    expect(second.files[0].chapters).toHaveLength(2);
});

test("the signature names what was read: it changes with the files' content and is null when a revision is unknown", async () => {
    const both = [file("Open games", "repertoire", 2), file("Vienna", "repertoire", 1)];
    const signature = async (entries = both) => {
        serve(entries);
        await refreshRepertoireIndex(workspace);
        return readRepertoireIndex(workspace)!.signature;
    };
    // A game cannot be read yet.
    mocks.readGame.mockImplementationOnce(async () => {
        throw new Error("busy");
    });
    const partly = await signature();
    const whole = await signature();
    expect(whole).not.toBeNull();
    expect(whole).not.toBe(partly);
    // Nothing changed.
    expect(await signature()).toBe(whole);

    revisions.Vienna = "r2";
    const edited = await signature();
    expect(edited).not.toBe(whole);
    // A file left the workspace.
    expect(await signature(both.slice(0, 1))).not.toBe(edited);

    mocks.fileRevision.mockRejectedValue(new Error("no revision"));
    expect(await signature()).toBeNull();
});

test("a chapter whose start position cannot be set up is left out alone", async () => {
    games.Mixed = ['[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]\n\n*', "1. e4 e5 *"];
    serve([file("Mixed", "repertoire", 2)]);

    await refreshRepertoireIndex(workspace);
    const snapshot = readRepertoireIndex(workspace)!;
    expect(snapshot.partial).toBe(true);
    expect(snapshot.partialReason).toBe("read-failed");
    expect(snapshot.files[0].partial).toBe(true);
    expect(snapshot.files[0].chapters.map((chapter) => chapter.chapter)).toEqual([1]);
    expect(snapshot.files[0].chapters[0].nodes.map((node) => node.san)).toEqual([null, "e4", "e5"]);
});

test("a failed workspace listing is reported with listing-failed", async () => {
    mocks.listFileWorkspace.mockRejectedValueOnce(new Error("disk offline"));
    await refreshRepertoireIndex(workspace);
    const snapshot = readRepertoireIndex(workspace)!;
    expect(snapshot.partial).toBe(true);
    expect(snapshot.partialReason).toBe("listing-failed");
    expect(snapshot.files).toEqual([]);
});

test("re-indexing an edited earlier file keeps the workspace listing order", async () => {
    games.Alpha = ["1. e4 e5 *"];
    games.Beta = ["1. d4 d5 *"];
    serve([file("Alpha", "repertoire", 1), file("Beta", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    expect(readRepertoireIndex(workspace)!.files.map((entry) => entry.file.name)).toEqual([
        "Alpha",
        "Beta",
    ]);

    games.Alpha = ["1. e4 c5 *"];
    revisions.Alpha = "r2";
    await refreshRepertoireIndex(workspace);
    expect(readRepertoireIndex(workspace)!.files.map((entry) => entry.file.name)).toEqual([
        "Alpha",
        "Beta",
    ]);
});

test("parent pointers stay accurate across variations in a chapter", async () => {
    games.Branching = ["1. e4 (1. d4 d5) 1... e5 2. Nf3 *"];
    serve([file("Branching", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    const nodes = readRepertoireIndex(workspace)!.files[0].chapters[0].nodes;
    expect(
        nodes.map((node) => ({
            parent: node.parent,
            san: node.san,
            path: node.path,
        })),
    ).toEqual([
        { parent: -1, san: null, path: [] },
        { parent: 0, san: "e4", path: [0] },
        { parent: 1, san: "e5", path: [0, 0] },
        { parent: 2, san: "Nf3", path: [0, 0, 0] },
        { parent: 0, san: "d4", path: [1] },
        { parent: 4, san: "d5", path: [1, 0] },
    ]);
});

test("countPgnGames rejection makes the file partial, and its count overrides listing gameCount", async () => {
    games.Counted = ["1. e4 e5 *", "1. d4 d5 *"];
    serve([file("Counted", "repertoire", 1)]);

    // Rejected countPgnGames -> partial with read-failed.
    mocks.countPgnGames.mockRejectedValueOnce(new Error("cannot count"));
    await refreshRepertoireIndex(workspace);
    const failed = readRepertoireIndex(workspace)!;
    expect(failed.partial).toBe(true);
    expect(failed.partialReason).toBe("read-failed");
    expect(failed.files[0].partial).toBe(true);
    expect(failed.files[0].chapters).toHaveLength(0);

    // countPgnGames returns 2 while listing reported gameCount 1 -> numGames and chapters read are 2.
    await refreshRepertoireIndex(workspace);
    const counted = readRepertoireIndex(workspace)!;
    expect(counted.partial).toBe(false);
    expect(counted.partialReason).toBeNull();
    expect(counted.files[0].file.numGames).toBe(2);
    expect(counted.files[0].chapters.map((chapter) => chapter.chapter)).toEqual([0, 1]);
});

test("the index keeps each chapter's node names", async () => {
    games = {
        Tree: [
            '[RepertoireLayout "tree"]\n\n1. e4 {[%crname King%20pawn] [%crorder 2]} e5 {[%crname Open]} 2. Nf3 (2. Nc3) *',
        ],
        Chapters: ["1. d4 d5 *"],
    };
    serve([file("Tree", "repertoire", 1), file("Chapters", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    const [tree, chapters] = readRepertoireIndex(workspace)!.files;
    expect(
        tree.chapters[0].nodes.filter((node) => node.name !== undefined).map((node) => node.name),
    ).toEqual(["King pawn", "Open"]);
    expect(chapters.chapters[0].nodes.some((node) => "name" in node)).toBe(false);
});

test("the Coach's look-up reads one colour, names chapters by title and where lines end", async () => {
    games.Vienna = [
        '[Event "Vienna main"]\n\n1. e4 e5 2. Nc3 Nf6 *',
        '[White "Doe"]\n[Black "Roe"]\n\n1. e4 e5 2. Nc3 Nc6 *',
    ];
    games.Defence = ['[Event "Open game as Black"]\n[Orientation "black"]\n\n1. e4 e5 *'];
    serve([file("Vienna", "repertoire", 2), file("Defence", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    const options = { maxGames: 6, budget: 4096 };

    const white = await repertoireContextWith(AFTER_E4_E5, {
        ...options,
        color: "white",
        lineEnds: true,
    });
    expect(withoutCodes(white.text)).toContain(
        'Repertoire file "Vienna", chapter "Vienna main":\n2. Nc3 Nf6',
    );
    expect(withoutCodes(white.text)).toContain(
        'Repertoire file "Vienna", chapter "Doe – Roe":\n2. Nc3 Nc6',
    );
    expect(white.text).not.toContain("Defence");

    const black = await repertoireContextWith(AFTER_E4_E5, {
        ...options,
        color: "black",
        lineEnds: true,
    });
    expect(withoutCodes(black.text)).toBe(
        'Repertoire file "Defence", chapter "Open game as Black": the line ends here.',
    );

    // Without the options: both colours, no line ends.
    const plain = await repertoireContextWith(AFTER_E4_E5, options);
    expect(plain.text).toContain("Vienna main");
    expect(plain.text).not.toContain("the line ends here");
});

test("a chapter that would lose content is marked unusable and its colour does not vote (CR-2)", async () => {
    games = {
        Mixed: [
            // A move after the result: saving would drop it.
            '[Orientation "black"]\n\n1. e4 c5 1-0 2. Nf3 *',
            '[Orientation "black"]\n\n1. d4 d5 1-0 2. c4 *',
            "1. e4 e5 2. Nf3 *",
        ],
    };
    serve([file("Mixed", "repertoire", 3)]);
    await refreshRepertoireIndex(workspace);
    const indexed = readRepertoireIndex(workspace)!.files[0];
    expect(indexed.chapters.map((chapter) => chapter.usable)).toEqual([false, false, undefined]);
    // The usable uncoloured chapter reads White, as the tree does.
    expect(indexedRepertoireColor(indexed)).toBe("white");
});

test("the Coach's look-up of one colour reads an uncoloured chapter with its repertoire's colour (O2)", async () => {
    games = {
        Defence: [
            '[Orientation "black"]\n\n1. e4 c5 *',
            '[Orientation "black"]\n\n1. d4 Nf6 *',
            '[Event "Uncoloured"]\n\n1. e4 e5 2. Nf3 Nc6 *',
        ],
    };
    serve([file("Defence", "repertoire", 3)]);
    await refreshRepertoireIndex(workspace);
    const options = { maxGames: 6, budget: 4096 };
    const black = await repertoireContextWith(AFTER_E4_E5, { ...options, color: "black" });
    expect(withoutCodes(black.text)).toContain(
        'Repertoire file "Defence", chapter "Uncoloured":\n2. Nf3 Nc6',
    );
    const white = await repertoireContextWith(AFTER_E4_E5, { ...options, color: "white" });
    expect(white.text).toBeNull();
});

describe("the Coach's look-up under overlap (f-20261212-07, O12)", () => {
    const options = { maxGames: 1, budget: 4096 };

    test("a game repeating what an earlier game plays below the position is not read", async () => {
        games = {
            Lines: [
                '[Event "First"]\n\n1. e4 e5 2. Nf3 Nc6 *',
                '[Event "Second"]\n\n1. e4 e5 2. Nf3 Nc6 *',
            ],
        };
        serve([file("Lines", "repertoire", 2)]);
        await refreshRepertoireIndex(workspace);
        mocks.readGame.mockClear();
        const answer = await repertoireContextWith(AFTER_E4_E5, options);
        expect(withoutCodes(answer.text)).toBe(
            'Repertoire file "Lines", chapter "First":\n2. Nf3 Nc6\n\n' +
                'The position is also in: Repertoire file "Lines", chapter "Second".',
        );
        expect(answer.partial).toBe(false);
        expect(mocks.readGame).toHaveBeenCalledOnce();
    });

    test("a game adding a position below it is taken", async () => {
        games = {
            Lines: [
                '[Event "First"]\n\n1. e4 e5 2. Nf3 Nc6 *',
                '[Event "Second"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 *',
            ],
        };
        serve([file("Lines", "repertoire", 2)]);
        await refreshRepertoireIndex(workspace);
        // Two games to read, one allowed: the text says so.
        const one = await repertoireContextWith(AFTER_E4_E5, options);
        expect(one.text).toContain(SHORTENED);
        expect(one.partial).toBe(false);
        const both = await repertoireContextWith(AFTER_E4_E5, { ...options, maxGames: 2 });
        expect(both.text).toContain('chapter "First"');
        expect(both.text).toContain('chapter "Second"');
        expect(both.text).not.toContain("Shortened");
        expect(both.partial).toBe(false);
    });

    test("only the part below the position counts, not the game's other lines", async () => {
        games = {
            Lines: [
                '[Event "First"]\n\n1. e4 e5 2. Nf3 Nc6 *',
                // The same below 1. e4 e5, and a line of its own elsewhere.
                '[Event "Second"]\n\n1. e4 (1. d4 d5) e5 2. Nf3 Nc6 *',
            ],
        };
        serve([file("Lines", "repertoire", 2)]);
        await refreshRepertoireIndex(workspace);
        mocks.readGame.mockClear();
        const answer = await repertoireContextWith(AFTER_E4_E5, { ...options, maxGames: 2 });
        expect(answer.text).not.toMatch(/Second"[^\n]*:\n/);
        expect(answer.partial).toBe(false);
        expect(mocks.readGame).toHaveBeenCalledOnce();
    });

    test("a game reaching the position twice is taken where it adds a position", async () => {
        games = {
            Lines: [
                '[Event "First"]\n\n1. e4 e5 2. Nf3 Nc6 *',
                // 1. e4 e5 again (repeating First below it), and the same position after
                // 1. Nf3 Nf6 2. Ng1 Ng8 3. e4 e5, where it goes on with a move First lacks.
                '[Event "Second"]\n\n1. e4 (1. Nf3 Nf6 2. Ng1 Ng8 3. e4 e5 4. Bc4) 1... e5 2. Nf3 Nc6 *',
            ],
        };
        serve([file("Lines", "repertoire", 2)]);
        await refreshRepertoireIndex(workspace);
        const answer = await repertoireContextWith(AFTER_E4_E5, { ...options, maxGames: 2 });
        expect(answer.text).toContain('chapter "First"');
        expect(answer.text).toContain('chapter "Second"');
    });

    test("with no colour asked, a white and a black game sharing the continuation are both read", async () => {
        games = {
            Both: [
                '[Event "As White"]\n[Orientation "white"]\n\n1. e4 e5 2. Nf3 Nc6 *',
                '[Event "As Black"]\n[Orientation "black"]\n\n1. e4 e5 2. Nf3 Nc6 *',
            ],
        };
        serve([file("Both", "repertoire", 2)]);
        await refreshRepertoireIndex(workspace);
        const answer = await repertoireContextWith(AFTER_E4_E5, { ...options, maxGames: 2 });
        expect(answer.text).toContain('chapter "As White"');
        expect(answer.text).toContain('chapter "As Black"');
    });
});

describe("codes that link into the repertoire", () => {
    const options = { maxGames: 1, budget: 4096, lineEnds: true };
    const placesOf = (text: string | null) => {
        const { files } = readRepertoireIndex(workspace)!;
        return [...(text ?? "").matchAll(/\[\[rep:([^\]]+)\]\]/g)].map(([, code]) => {
            const { chapter } = repertoirePlaceOf(files, code)!;
            return [
                chapter!.indexed.headers.event,
                chapter!.indexed.nodes[chapter!.nodeIndex].path,
            ];
        });
    };

    test("each chapter named at a position has the code of that position in it", async () => {
        games = {
            Lines: [
                '[Event "Read"]\n\n1. d4 (1. e4 e5 2. Nf3) *',
                '[Event "Over the bound"]\n\n1. e4 e5 2. Nc3 *',
                '[Event "Repeats"]\n\n1. c4 (1. d4) (1. e4 e5 2. Nf3) *',
                '[Event "Ends"]\n\n1. e4 e5 *',
            ],
        };
        serve([file("Lines", "repertoire", 4)]);
        await refreshRepertoireIndex(workspace);
        const { text } = await repertoireContextWith(AFTER_E4_E5, options);
        expect(placesOf(text)).toEqual([
            ["Read", [1, 0]],
            ["Ends", [0, 0]],
            ["Over the bound", [0, 0]],
            ["Repeats", [2, 0]],
        ]);
    });

    test("a continuation found at another place than the index knows has no code", async () => {
        // The position after 1. d4 Nf6 2. c4 e6, also by 1. c4 e6 2. d4 Nf6.
        const twice = (first: string) =>
            `[Event "Twice"]\n\n1. d4 (1. c4 e6 2. d4 Nf6 3. Nf3) 1... Nf6 2. c4 e6${first} *`;
        games = { Lines: [twice(" 3. Nc3")] };
        serve([file("Lines", "repertoire", 1)]);
        await refreshRepertoireIndex(workspace);
        // Edited after the index was built: the first place ends now, the second goes on.
        games = { Lines: [twice("")] };
        const { text } = await repertoireContextWith(
            "rnbqkb1r/pppp1ppp/4pn2/8/2PP4/8/PP2PPPP/RNBQKBNR w KQkq - 0 3",
            options,
        );
        expect(text).toBe('Repertoire file "Lines", chapter "Twice":\n3. Nf3');
    });

    test("a chapter over the bound still tells its notes", async () => {
        games = {
            Lines: [
                '[Event "Read"]\n\n1. e4 e5 2. Nf3 *',
                '[Event "Over"]\n\n1. e4 e5 {[%cal Yd2d4]} 2. Nc3 *',
            ],
        };
        serve([file("Lines", "repertoire", 2)]);
        await refreshRepertoireIndex(workspace);
        const { text, partial } = await repertoireContextWith(AFTER_E4_E5, options);
        expect(withoutCodes(text)).toBe(
            'Repertoire file "Lines", chapter "Read":\n2. Nf3\n\n' +
                'Repertoire file "Lines", chapter "Over": this chapter reaches the position too.\n' +
                `Notes at this position: {[%cal Yd2d4]}\n\n${SHORTENED}`,
        );
        expect(partial).toBe(false);
    });

    test.each([
        // Its notes are gone, or elsewhere with the same words as told before.
        ["gone", '[Event "B"]\n\n1. d4 (1. e4 e5 2. Nf3) *'],
        ["moved", '[Event "B"]\n\n1. d4 (1. c4) (1. e4 e5 {Same.} 2. Nf3) *'],
    ])(
        "a repeating chapter whose notes are %s now is not named with an old code",
        async (_, now) => {
            const told = '[Event "A"]\n\n1. e4 e5 {Same.} 2. Nf3 *';
            games = { Lines: [told, '[Event "B"]\n\n1. d4 (1. e4 e5 {Same.} 2. Nf3) *'] };
            serve([file("Lines", "repertoire", 2)]);
            await refreshRepertoireIndex(workspace);
            expect(placesOf((await repertoireContextWith(AFTER_E4_E5, options)).text)).toHaveLength(
                2,
            );
            games = { Lines: [told, now] };
            const { text } = await repertoireContextWith(AFTER_E4_E5, options);
            expect(placesOf(text)).toEqual([["A", [0, 0]]]);
        },
    );

    test("a repeating chapter whose notes cannot be read now is partial and not named", async () => {
        const line = (notes: string) => `[Event "${notes}"]\n\n1. e4 e5 {${notes}} 2. Nf3 *`;
        games = { Lines: [line("One."), line("Two.")] };
        serve([file("Lines", "repertoire", 2)]);
        await refreshRepertoireIndex(workspace);
        games = { Lines: [line("One.")] };
        const { text, partial } = await repertoireContextWith(AFTER_E4_E5, {
            ...options,
            maxGames: 2,
        });
        expect(placesOf(text)).toEqual([["One.", [0, 0]]]);
        expect(partial).toBe(true);
    });

    test("named chapters and a long continuation stay within the budget together", async () => {
        const long = `1. e4 e5 2. Nf3 {${"word ".repeat(600)}} *`;
        games = {
            Many: Array.from({ length: 12 }, (_, at) => `[Event "Chapter ${at}"]\n\n${long}`),
        };
        serve([file("Many", "repertoire", 12)]);
        await refreshRepertoireIndex(workspace);
        const { text } = await repertoireContextWith(AFTER_E4_E5, { ...options, budget: 2048 });
        expect(text).toContain("The position is also in: ");
        expect(new TextEncoder().encode(text!).length).toBeLessThanOrEqual(2048);
    });

    test("the chapters only named stay in their share of the text", async () => {
        games = {
            Many: Array.from(
                { length: 40 },
                (_, at) => `[Event "Chapter with a long title ${at}"]\n\n1. e4 e5 2. Nf3 Nc6 *`,
            ),
        };
        serve([file("Many", "repertoire", 40)]);
        await refreshRepertoireIndex(workspace);
        const { text } = await repertoireContextWith(AFTER_E4_E5, { ...options, budget: 2048 });
        const line = text!.split("\n").at(-1)!;
        expect(line).toMatch(/^The position is also in: /);
        expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(512);
        // The chapters not named are counted.
        const named = line.match(/Repertoire file/g)!.length;
        expect(line.endsWith(`]]; and ${39 - named} more chapter(s).`)).toBe(true);
        const wide = await repertoireContextWith(AFTER_E4_E5, { ...options, budget: 16_384 });
        expect(placesOf(wide.text)).toHaveLength(13);
        expect(wide.text!.endsWith("; and 27 more chapter(s).")).toBe(true);
    });
});

test("the index keeps which moves are marked as a mistake", async () => {
    games = { Marked: ["1. e4 f6 $4 (1... c5) 2. d4 $6 (2. Nf3 $1) *"] };
    serve([file("Marked", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    const { nodes } = readRepertoireIndex(workspace)!.files[0].chapters[0];
    expect(nodes.filter((node) => node.mistake).map((node) => node.san)).toEqual(["f6", "d4"]);
});

test("the index keeps the moves whose training is paused, and the Coach's look-up shows the mark", async () => {
    games = { Paused: ["1. e4 c5 (1... e5 {[%crpause] Old} 2. Nf3) 2. d4 *"] };
    serve([file("Paused", "repertoire", 1)]);
    await refreshRepertoireIndex(workspace);
    const { nodes } = readRepertoireIndex(workspace)!.files[0].chapters[0];
    expect(nodes.filter((node) => node.paused).map((node) => node.san)).toEqual(["e5"]);
    expect(nodes.filter((_, index) => onPausedLine(nodes)[index]).map(({ san }) => san)).toEqual([
        "e5",
        "Nf3",
    ]);
    const told = await repertoireContextWith(AFTER_E4, { maxGames: 1, budget: 4096 });
    expect(told.text).toContain("[%crpause] Old");
});

describe("the Coach's look-up tells a position's notes and arrows", () => {
    const options = { maxGames: 6, budget: 4096, lineEnds: true };
    const look = async (chapters: string[], fen: string, change: Partial<typeof options> = {}) => {
        games = { Dutch: chapters };
        serve([file("Dutch", "repertoire", chapters.length)]);
        await refreshRepertoireIndex(workspace);
        return repertoireContextWith(fen, { ...options, ...change });
    };
    /** After 1. d4 f5 2. g3 Nf6 3. Bg2 g6 4. Nf3 Bg7 5. O-O O-O 6. c4 d6 7. Nc3 c6 8. Re1 Na6. */
    const DUTCH = "d4 f5 2. g3 Nf6 3. Bg2 g6 4. Nf3 Bg7 5. O-O O-O 6. c4 d6 7. Nc3 c6 8. Re1 Na6";
    const AFTER_NA6 = "r1bq1rk1/pp2p1bp/n1pp1np1/5p2/2PP4/2N2NP1/PP2PPBP/R1BQR1K1 w - - 2 9";

    test("the position's own arrows lead the entry, with every color and letter as drawn", async () => {
        const { text, partial } = await look(
            [
                `[Event "g3"]\n\n1. ${DUTCH} {[%eval +0.30,26] [%cal Rd8e8,Ra1b1,Yd1b3,Yd8b6,Rd1c2,Bd4d5,Be7e5,Cb2b4] Mine.} 9. a3 {[%csl Ge5][%cal Od8e8]} *`,
            ],
            AFTER_NA6,
        );
        expect(withoutCodes(text)).toBe(
            'Repertoire file "Dutch", chapter "g3":\n' +
                "Notes at this position: {[%cal Rd8e8,Ra1b1,Yd1b3,Yd8b6,Rd1c2,Bd4d5,Be7e5,Cb2b4]Mine.}\n" +
                "9. a3 {[%csl Ge5][%cal Od8e8]}",
        );
        expect(partial).toBe(false);
    });

    test("a line's end is told with its notes, also where plain ends are not asked for", async () => {
        const chapter = `[Event "g3"]\n\n1. ${DUTCH} {[%cal Yd1b3,Yd8b6]} *`;
        const expected =
            'Repertoire file "Dutch", chapter "g3": the line ends here.\nNotes at this position: {[%cal Yd1b3,Yd8b6]}';
        expect(withoutCodes((await look([chapter], AFTER_NA6)).text)).toBe(expected);
        const plain = await look([chapter], AFTER_NA6, { lineEnds: false });
        expect(withoutCodes(plain.text)).toBe(expected);
    });

    test("a chapter that repeats the moves still tells other notes, and equal notes once", async () => {
        const line = (event: string, notes: string) =>
            `[Event "${event}"]\n\n1. e4 e5 {${notes}} 2. Nf3 *`;
        const { text } = await look(
            [line("A", "[%cal Yd2d4]"), line("B", "[%cal Yd2d4]"), line("C", "[%cal Bf2f4]")],
            AFTER_E4_E5,
        );
        expect(withoutCodes(text)).toBe(
            'Repertoire file "Dutch", chapter "A":\nNotes at this position: {[%cal Yd2d4]}\n2. Nf3\n\n' +
                'Repertoire file "Dutch", chapter "C": this chapter reaches the position too.\nNotes at this position: {[%cal Bf2f4]}\n\n' +
                // Nothing of its own to tell, but a link to it.
                'The position is also in: Repertoire file "Dutch", chapter "B".',
        );
    });

    test("another move order to the position brings its notes", async () => {
        const { text } = await look(
            [
                '[Event "A"]\n\n1. d4 d5 2. Nf3 Nf6 3. c4 *',
                '[Event "B"]\n\n1. Nf3 Nf6 2. d4 d5 {[%cal Gc2c4]} 3. c4 *',
            ],
            "rnbqkb1r/ppp1pppp/5n2/3p4/3P4/5N2/PPP1PPPP/RNBQKB1R w KQkq - 2 3",
        );
        expect(withoutCodes(text)).toContain('chapter "B": this chapter reaches the position too.');
        expect(text).toContain("{[%cal Gc2c4]}");
    });

    test("later arrows give way to every chapter's moves and comments, and the text says so", async () => {
        const arrows = "[%cal Ga1a2,Ga1a3,Ga1a4,Ga1a5,Ga1a6,Ga1a7,Ga1a8,Gb1b2,Gb1b3,Gb1b4]";
        const chapters = ["Nf3", "Nc3", "d4"].map(
            (move) =>
                `[Event "${move}"]\n\n1. e4 e5 {[%cal Yd2d4]} 2. ${move} {${arrows.repeat(5)} Keep ${move}.} *`,
        );
        const { text, partial } = await look(chapters, AFTER_E4_E5, { budget: 1000 });
        expect(new TextEncoder().encode(text!).length).toBeLessThanOrEqual(1000);
        for (const move of ["Nf3", "Nc3", "d4"]) expect(text).toContain(`Keep ${move}.`);
        expect(text!.match(/Notes at this position/g)).toHaveLength(3);
        expect(text).toContain("Arrows and square marks of the later moves are left out here");
        expect(partial).toBe(false);
    });

    test("later arrows never take the room of the notes at the position", async () => {
        // The moves and the notes fit, with the arrows too they would not.
        const { text, partial } = await look(
            [
                `[Event "Arrows"]\n\n1. e4 e5 2. Nf3 {${"[%cal Ga1a2,Ga1a3,Ga1a4]".repeat(50)} Keep.} *`,
                `[Event "End"]\n\n1. e4 e5 {${"note ".repeat(600)}last} *`,
            ],
            AFTER_E4_E5,
        );
        expect(text).toContain("Keep.");
        expect(text).toContain("note last}");
        expect(text).toContain("Arrows and square marks of the later moves are left out here");
        expect(text).not.toContain("Shortened");
        expect(partial).toBe(false);
    });

    test("notes keep room beside a long continuation", async () => {
        const { text, partial } = await look(
            [
                `[Event "Long"]\n\n1. e4 e5 2. Nf3 {${"word ".repeat(1500)}} *`,
                '[Event "End"]\n\n1. e4 e5 {[%cal Yd2d4]} *',
            ],
            AFTER_E4_E5,
        );
        expect(withoutCodes(text)).toContain(
            'chapter "End": the line ends here.\nNotes at this position: {[%cal Yd2d4]}',
        );
        expect(text).toContain(SHORTENED);
        expect(partial).toBe(false);
        expect(new TextEncoder().encode(text!).length).toBeLessThanOrEqual(4096);
    });

    test("every line's end is told, also with notes told before, and each file tells its own", async () => {
        const going = '[Event "Goes on"]\n\n1. e4 e5 {Same.} 2. Nf3 *';
        const ending = '[Event "Ends"]\n\n1. e4 e5 {Same.} *';
        const bare = '[Event "Bare"]\n\n1. e4 e5 2. Nf3 *';
        games = { Dutch: [going, ending], Other: [bare, going] };
        serve([file("Dutch", "repertoire", 2), file("Other", "repertoire", 2)]);
        await refreshRepertoireIndex(workspace);
        const { text } = await repertoireContextWith(AFTER_E4_E5, options);
        expect(withoutCodes(text)).toContain(
            'chapter "Ends": the line ends here.\nNotes at this position: {Same.}',
        );
        expect(text!.match(/\{Same\.\}/g)).toHaveLength(3);
        expect(withoutCodes(text)).toContain(
            '"Other", chapter "Goes on": this chapter reaches the position too.\nNotes at this position: {Same.}',
        );
    });

    test("more places with notes than may be read again shorten the text, which says so", async () => {
        const ends = ["One.", "Two.", "Three."].map(
            (note) => `[Event "${note}"]\n\n1. e4 e5 {${note}} *`,
        );
        const { text, partial } = await look(ends, AFTER_E4_E5, { maxGames: 2 });
        expect(text!.match(/the line ends here/g)).toHaveLength(2);
        expect(text).toContain(SHORTENED);
        expect(partial).toBe(false);
        const all = await look(ends, AFTER_E4_E5, { maxGames: 3 });
        expect(all.text).not.toContain("Shortened");
    });

    test("notes of other chapters leave half the room to the moves, and nothing claims missing arrows", async () => {
        const { text } = await look(
            [
                `[Event "Moves"]\n\n1. e4 e5 2. Nf3 {${"move ".repeat(1000)}} *`,
                `[Event "End"]\n\n1. e4 e5 {${"note ".repeat(1000)}} *`,
            ],
            AFTER_E4_E5,
        );
        const [moves, notes] = text!.split("\n\n");
        expect(withoutCodes(moves)).toContain('chapter "Moves":\n2. Nf3 {move');
        expect(moves.length).toBeGreaterThan(1900);
        expect(notes.length).toBeGreaterThan(1900);
        expect(text).not.toContain("Arrows and square marks");
    });

    test("a few later arrows stay when naming them as left out would take more room", async () => {
        const chapters = [
            '[Event "A"]\n\n1. e4 e5 2. Nf3 {[%cal Gf3e5]} *',
            '[Event "B"]\n\n1. e4 e5 2. Nc3 {[%cal Gc3d5]} *',
            `[Event "C"]\n\n1. e4 e5 2. d4 {${"word ".repeat(155)}} *`,
        ];
        const { text, partial } = await look(chapters, AFTER_E4_E5, { budget: 1105 });
        expect(text).toContain("[%cal Gf3e5]");
        expect(text).toContain("[%cal Gc3d5]");
        expect(text).not.toContain("left out here");
        expect(text).not.toContain("…");
        expect(text).not.toContain("Shortened");
        expect(partial).toBe(false);
    });

    test("a repertoire without notes reads as before", async () => {
        const { text } = await look(['[Event "A"]\n\n1. e4 e5 2. Nf3 {Why.} *'], AFTER_E4_E5);
        expect(withoutCodes(text)).toBe('Repertoire file "Dutch", chapter "A":\n2. Nf3 {Why.}');
    });
});

test("a chapter's training tag is indexed from its PGN and follows a new revision", async () => {
    games.Vienna = [
        '[Training "paused"]\n\n1. e4 e5 2. Nc3 Nf6 *',
        '[Training " PAUSED "]\n\n1. e4 e5 2. Nc3 Bc5 *',
        '[Training "later"]\n\n1. e4 e5 2. Nc3 Nc6 *',
        "1. e4 e5 2. Nc3 d6 *",
    ];
    serve([file("Vienna", "repertoire", 4)]);
    await refreshRepertoireIndex(workspace);
    const paused = () =>
        readRepertoireIndex(workspace)!.files[0].chapters.map((chapter) => chapter.trainingPaused);
    expect(paused()).toEqual([true, true, undefined, undefined]);

    games.Vienna = games.Vienna.map((pgn) => pgn.replace(/\[Training "[^"]*"\]\n\n/, ""));
    revisions.Vienna = "r2";
    await refreshRepertoireIndex(workspace);
    expect(paused()).toEqual([undefined, undefined, undefined, undefined]);
});

test("without its paused chapters a file keeps the whole file's colour", async () => {
    games.Mixed = [
        '[Orientation "black"]\n[Training "paused"]\n\n1. e4 c5 *',
        '[Orientation "black"]\n[Training "paused"]\n\n1. d4 Nf6 *',
        '[Orientation "white"]\n\n1. e4 e5 2. Nf3 *',
        "1. e4 c6 *",
    ];
    serve([file("Mixed", "repertoire", 4)]);
    await refreshRepertoireIndex(workspace);
    const indexed = readRepertoireIndex(workspace)!.files[0];
    expect(indexedRepertoireColor(indexed)).toBe("black");

    const active = withoutPausedChapters(indexed)!;
    expect(active.chapters.map((chapter) => chapter.chapter)).toEqual([2, 3]);
    // Alone, the remaining chapters would vote white; the file stays black.
    expect(indexedRepertoireColor(active)).toBe("black");
    expect(withoutPausedChapters({ ...indexed, chapters: indexed.chapters.slice(2) })).toEqual({
        ...indexed,
        chapters: indexed.chapters.slice(2),
    });

    games.Mixed = games.Mixed.slice(0, 2);
    revisions.Mixed = "r2";
    serve([file("Mixed", "repertoire", 2)]);
    await refreshRepertoireIndex(workspace);
    expect(withoutPausedChapters(readRepertoireIndex(workspace)!.files[0])).toBeNull();
    // A file without chapters has none left either.
    expect(withoutPausedChapters({ ...indexed, chapters: [] })).toBeNull();
});
