import { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import { createStore } from "jotai";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { DatabaseHandle, FileWorkspaceHandle, PersonalToolCall } from "@/bindings";
import { coachLookupAtom, fileWorkspaceAtom, opponentLinksAtom, tabsAtom } from "@/state/atoms";
import { MAX_BUSY_GAMES } from "@/state/coachGameTabs";
import type { IndexedRepertoireChapter, RepertoireSnapshot } from "@/state/repertoireIndex";
import { repertoireMark } from "@/utils/coach/repertoireLinks";
import { tabStorage } from "@/state/store/tabStorage";
import { defaultTree, getBoardState } from "@/utils/treeReducer";

const mocks = vi.hoisted(() => ({
    refreshRepertoireIndex: vi.fn(),
    readRepertoireIndex: vi.fn(),
    repertoireContextWith: vi.fn(),
    readPracticeDeckPositions: vi.fn(),
    readPracticeEpoch: vi.fn(),
    loadPracticeReviews: vi.fn(),
    listFileWorkspace: vi.fn(),
    getPlayers: vi.fn(),
    runOpponentPreparation: vi.fn(),
    getDatabases: vi.fn(),
    document: vi.fn(),
    trainable: vi.fn(),
    createFile: vi.fn(),
    reconcileWorkspaceListing: vi.fn(),
    openFile: vi.fn(),
}));

vi.mock("@/state/repertoireIndex", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    refreshRepertoireIndex: mocks.refreshRepertoireIndex,
    readRepertoireIndex: mocks.readRepertoireIndex,
    repertoireContextWith: mocks.repertoireContextWith,
}));
vi.mock("@/state/practiceStorage", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    readPracticeDeckPositions: mocks.readPracticeDeckPositions,
    readPracticeEpoch: mocks.readPracticeEpoch,
    loadPracticeReviews: mocks.loadPracticeReviews,
}));
vi.mock("@/platform/tauri", () => ({
    tauri: { getPlayers: mocks.getPlayers, listFileWorkspace: mocks.listFileWorkspace },
}));
vi.mock("@/state/repertoireDocument", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    currentRepertoireDocument: mocks.document,
}));
// What automatic training offers; tested on real documents in runPlanner.test.ts.
vi.mock("@/components/panels/practice/fileDeckSources", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    trainablePositions: (document: unknown, positions: unknown[]) =>
        mocks.trainable(document, positions),
}));
vi.mock("@/utils/opponentPreparation", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    runOpponentPreparation: mocks.runOpponentPreparation,
}));
vi.mock("@/utils/workspaceListing", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    reconcileWorkspaceListing: mocks.reconcileWorkspaceListing,
}));
vi.mock("@/utils/files", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    createFile: mocks.createFile,
}));
vi.mock("@/utils/openFile", () => ({ openFile: mocks.openFile }));
vi.mock("@/utils/db", async (importOriginal) => ({
    ...(await importOriginal<object>()),
    getDatabases: mocks.getDatabases,
}));

const { answerPersonalTool, buildCoachOverview, coachRepertoireFiles, MAX_OVERVIEW_BYTES } =
    await import("./personalToolHandlers");
const { coachToolHostAtom } = await import("@/state/coachToolHost");
const { Result } = await import("@badrap/result");
const { fittingLinks, MAX_TOOL_ANSWER_BYTES } = await import("./personalToolAnswer");

const workspace = { id: { id: "ws" }, kind: "fileWorkspace" } as unknown as FileWorkspaceHandle;
const database: DatabaseHandle = { id: "mega", kind: "database" } as unknown as DatabaseHandle;
const onlineDatabase = { id: "online", kind: "database" } as unknown as DatabaseHandle;
const LINK_ID = "0123abcd-0000-4000-8000-0123456789ab";
const ONLINE_FILE = `opponent-${LINK_ID}-0123abcd.db3`;

/** The FEN of the start position and after each of `san`, played from the start. */
function fensAfter(san: string[]): string[] {
    const position = Chess.default();
    const fens = [makeFen(position.toSetup())];
    for (const move of san) {
        const parsed = parseSan(position, move);
        if (!parsed) throw new Error(`illegal ${move}`);
        position.play(parsed);
        fens.push(makeFen(position.toSetup()));
    }
    return fens;
}

/**
 * A chapter of `san` moves on the main line. From the start position its nodes carry the real
 * board states; from a later root (`startHalfMoves > 0`) the states are placeholders.
 */
function chapter(
    index: number,
    san: string[],
    extra: Partial<IndexedRepertoireChapter["headers"]> = {},
    startHalfMoves = 0,
    names: Record<number, string> = {},
): IndexedRepertoireChapter {
    const states =
        startHalfMoves === 0
            ? fensAfter(san).map(getBoardState)
            : [`root-${index}`, ...san.map((_, ply) => `s${index}-${ply}`)];
    const nodes = [
        {
            boardState: states[0],
            parent: -1,
            san: null,
            path: [],
            halfMoves: startHalfMoves,
            hasContinuation: san.length > 0,
        },
    ];
    san.forEach((move, ply) => {
        nodes.push({
            boardState: states[ply + 1],
            parent: ply,
            san: move,
            path: Array(ply + 1).fill(0),
            halfMoves: startHalfMoves + ply + 1,
            hasContinuation: ply < san.length - 1,
            ...(names[ply] ? { name: names[ply] } : {}),
        } as never);
    });
    return {
        chapter: index,
        headers: { orientation: "white", ...extra },
        nodes,
    } as IndexedRepertoireChapter;
}

function snapshot(chapters: IndexedRepertoireChapter[], partial = false): RepertoireSnapshot {
    return {
        files: [
            {
                workspaceKey: "file-1",
                label: "Sicilian.pgn",
                path: "Sicilian.pgn",
                file: { name: "Sicilian.pgn" } as never,
                chapters,
                partial,
            },
        ],
        partial,
        partialReason: partial ? "bound-reached" : null,
        signature: "read-1",
    };
}

const card = (fen: string, reps: number, due: string, lapses = 0) => ({
    fen,
    answer: "x",
    card: { reps, due, lapses, state: 2 } as never,
});

const review = (fen: string, rating: number, at: string) => ({
    id: `${fen}-${rating}-${at}`,
    entry: JSON.stringify({ fen, rating, review: at }),
});

/** `text` without the codes that link to its places. */
const withoutCodes = (text: string) => text.replace(/ \[\[rep:[^\]]+\]\]/g, "");

const textOf = (outcome: Awaited<ReturnType<typeof answerPersonalTool>>) =>
    outcome.kind === "ok"
        ? outcome.text
        : outcome.kind === "error"
          ? `error ${outcome.code}`
          : outcome.kind;

beforeEach(() => {
    vi.resetAllMocks();
    mocks.refreshRepertoireIndex.mockResolvedValue(undefined);
    mocks.readPracticeDeckPositions.mockResolvedValue([]);
    mocks.readPracticeEpoch.mockResolvedValue({ epoch: "e1" });
    mocks.loadPracticeReviews.mockResolvedValue({ entries: [], nextCursor: null });
    mocks.getDatabases.mockResolvedValue({ databases: [] });
    // Without a readable document nothing counts as paused and every card counts.
    mocks.document.mockRejectedValue(new Error("unreadable"));
    mocks.trainable.mockImplementation((_document: unknown, positions: unknown[]) => positions);
});

describe("buildCoachOverview", () => {
    test("lists each colour's files with chapters' main lines, named positions and practice", async () => {
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([
                chapter(0, ["e4", "c5", "Nf3", "d6", "d4"], { event: "Open Sicilian" }),
                chapter(1, ["e4", "e5"], { orientation: "black" }, 0, { 1: "Open game" }),
                chapter(2, ["Nf6"], { orientation: "black", event: "From the middlegame" }, 23),
                chapter(3, ["d4"], {}),
            ]),
        );
        const now = Date.now();
        const fens = fensAfter(["e4", "c5", "Nf3", "d6"]);
        // One read of the file's deck: White's cards after 1. e4 c5 and 2. Nf3 d6, Black's after
        // 1. e4 (the Open game's own card), and an out-of-scope card.
        mocks.readPracticeDeckPositions.mockResolvedValue([
            card(fens[2], 3, new Date(now - 1000).toISOString()),
            card(fens[4], 2, new Date(now + 86_400_000).toISOString()),
            card(fens[1], 0, new Date(now).toISOString()),
            { ...card(fens[3], 5, new Date(now).toISOString()), outOfScope: true },
        ]);
        const overview = await buildCoachOverview(workspace);
        expect(overview.kind).toBe("text");
        if (overview.kind !== "text") return;
        expect(overview.partial).toBe(false);
        expect(withoutCodes(overview.text)).toContain("White repertoire:");
        expect(withoutCodes(overview.text)).toContain("Black repertoire:");
        expect(withoutCodes(overview.text)).toContain("· Open Sicilian: 1. e4 c5 2. Nf3 d6 3. d4");
        expect(withoutCodes(overview.text)).toContain("· Open game: 1. e4 e5");
        expect(withoutCodes(overview.text)).toContain("· From the middlegame: 12... Nf6");
        // A chapter without event or players is named by its number.
        expect(withoutCodes(overview.text)).toContain("· Chapter 4: 1. d4");
        // Each colour counts only its own chapters' cards; the out-of-scope card is not counted;
        // the due card counts as practised at least once. The file's deck is read once.
        expect(withoutCodes(overview.text)).toContain(
            '"Sicilian.pgn": 2 chapter(s), 7 positions; practice: 1 due, 2 practised at least once, 0 never practised',
        );
        expect(withoutCodes(overview.text)).toContain(
            '"Sicilian.pgn": 2 chapter(s), 5 positions; practice: 0 due, 0 practised at least once, 1 never practised',
        );
        expect(mocks.readPracticeDeckPositions).toHaveBeenCalledExactlyOnceWith({
            file: "file-1",
            deck: "file",
        });
    });

    test("a paused chapter's cards are left out of the counts, and the paused chapters are named", async () => {
        const paused = {
            ...chapter(1, ["d4", "d5", "c4"], { event: "Queen's Gambit" }),
            trainingPaused: true as const,
        };
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([chapter(0, ["e4", "e5", "Nf3"], { event: "Open game" }), paused]),
        );
        const now = Date.now();
        const open = fensAfter(["e4", "e5"]);
        const gambit = fensAfter(["d4", "d5"]);
        mocks.readPracticeDeckPositions.mockResolvedValue([
            card(open[2], 2, new Date(now - 1000).toISOString()),
            card(gambit[2], 2, new Date(now - 1000).toISOString()),
        ]);
        const document = {
            status: "ready",
            complete: true,
            games: [
                { tree: {}, trainingPaused: false },
                { tree: {}, trainingPaused: true },
            ],
        };
        mocks.document.mockResolvedValue(document);
        mocks.trainable.mockImplementation((_document: unknown, positions: { fen: string }[]) =>
            positions.filter((position) => position.fen !== gambit[2]),
        );
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        expect(withoutCodes(overview.text)).toContain(
            'practice: 1 due, 1 practised at least once, 0 never practised; training paused for "Queen\'s Gambit"',
        );
        expect(mocks.document).toHaveBeenCalledOnce();

        // A wholly paused file says so.
        mocks.document.mockResolvedValue({
            ...document,
            games: document.games.map((game) => ({ ...game, trainingPaused: true })),
        });
        mocks.trainable.mockReturnValue([]);
        const all = await buildCoachOverview(workspace);
        if (all.kind !== "text") throw new Error(all.kind);
        expect(withoutCodes(all.text)).toContain(
            `"Sicilian.pgn": 2 chapter(s), 7 positions; training paused: left out of Train openings and preparations`,
        );
    });

    test("a file whose pause cannot be read, or which was read in part, is counted whole and never called paused", async () => {
        const paused = { ...chapter(1, ["d4", "d5", "c4"]), trainingPaused: true as const };
        const now = Date.now();
        mocks.readPracticeDeckPositions.mockResolvedValue([
            card(fensAfter(["d4", "d5"])[2], 2, new Date(now - 1000).toISOString()),
        ]);
        // Unreadable document: the default.
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([chapter(0, ["e4", "e5", "Nf3"]), paused]),
        );
        const unread = await buildCoachOverview(workspace);
        if (unread.kind !== "text") throw new Error(unread.kind);
        expect(withoutCodes(unread.text)).toContain("practice: 1 due");
        expect(unread.text).not.toContain("paused");

        // Read in part: a partial index entry could name the wrong chapters.
        mocks.document.mockResolvedValue({
            status: "ready",
            complete: true,
            games: [
                { tree: {}, trainingPaused: false },
                { tree: {}, trainingPaused: true },
            ],
        });
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([chapter(0, ["e4", "e5", "Nf3"]), paused], true),
        );
        // Were the pause applied, the paused chapter's only card would go.
        mocks.trainable.mockReturnValue([]);
        const partial = await buildCoachOverview(workspace);
        if (partial.kind !== "text") throw new Error(partial.kind);
        expect(withoutCodes(partial.text)).toContain("practice: 1 due");
        expect(partial.text).not.toContain("paused");
        expect(partial).toMatchObject({ partial: true, cut: false });
    });

    test("games sharing their opening count each position once and list a shared line once (f-20261212-07, O12)", async () => {
        const shared = ["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6"];
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([
                chapter(0, shared, { event: "Najdorf" }),
                // The same first ten moves, then one of its own: a position the first does not hold.
                chapter(1, [...shared, "Be3"], { event: "English Attack" }),
                // The same ten moves again and nothing new within the overview's moves.
                chapter(2, shared, { event: "Najdorf again" }),
            ]),
        );
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        // 11 positions of the first game (start included) and one more of the second.
        expect(withoutCodes(overview.text)).toContain(
            '"Sicilian.pgn": 3 chapter(s), 12 positions;',
        );
        expect(withoutCodes(overview.text)).toContain("· Najdorf: 1. e4 c5");
        expect(withoutCodes(overview.text)).not.toContain("Najdorf again");
        // A main line reaching a new position is listed.
        expect(withoutCodes(overview.text)).toContain("· English Attack:");
    });

    test("a line already listed under a name keeps a later chapter's same main line out", async () => {
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([
                chapter(0, ["e4", "c5", "Nf3"], {}, 0, { 1: "Sicilian" }),
                chapter(1, ["e4", "c5"], { event: "Plain Sicilian" }),
            ]),
        );
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        expect(withoutCodes(overview.text)).toContain("· Sicilian: 1. e4 c5");
        expect(withoutCodes(overview.text)).not.toContain("Plain Sicilian");
    });

    test("a name not listed again does not keep out a main line its moves reach", async () => {
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([
                chapter(0, ["Nf3", "d5", "c4"], {}, 0, { 2: "Reti" }),
                // The same position by 1. c4 d5 2. Nf3: the name is listed once.
                chapter(1, ["c4", "d5", "Nf3"], {}, 0, { 2: "Reti" }),
                chapter(2, ["c4", "d5"], { event: "English" }),
            ]),
        );
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        expect(withoutCodes(overview.text).match(/· Reti:/g)).toHaveLength(1);
        // 1. c4 d5 was reached only by the line not listed: the English is listed.
        expect(withoutCodes(overview.text)).toContain("· English: 1. c4 d5");
    });

    test("a named position held by two games is listed once", async () => {
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([
                chapter(0, ["e4", "c5", "Nf3"], {}, 0, { 1: "Sicilian" }),
                chapter(1, ["e4", "c5", "Nc3"], {}, 0, { 1: "Sicilian" }),
            ]),
        );
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        expect(withoutCodes(overview.text).match(/· Sicilian:/g)).toHaveLength(1);
        expect(withoutCodes(overview.text)).toContain('"Sicilian.pgn": 2 chapter(s), 5 positions;');
    });

    test("a chapter without a colour is listed with its repertoire's colour (f-20261212-08, O2)", async () => {
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([
                chapter(0, ["e4", "c5"], { orientation: "black", event: "Sicilian" }),
                chapter(1, ["d4", "Nf6"], { orientation: "black", event: "Indian" }),
                chapter(2, ["c4", "e5"], { orientation: undefined, event: "Uncoloured" }),
            ]),
        );
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        expect(withoutCodes(overview.text)).toContain("Black repertoire:");
        expect(withoutCodes(overview.text)).toContain("· Uncoloured: 1. c4 e5");
        expect(withoutCodes(overview.text)).not.toContain("White repertoire:");
    });

    test("names a file whose practice could not be read and strips control characters", async () => {
        mocks.readRepertoireIndex.mockReturnValue({
            ...snapshot([chapter(0, ["e4"], { event: "Line\u0007one\ntwo" })]),
        });
        mocks.readPracticeDeckPositions.mockRejectedValue(new Error("deck"));
        const overview = await buildCoachOverview(workspace);
        const text = overview.kind === "text" ? overview.text : "";
        expect(text).toContain("the file's practice could not be read");
        expect(withoutCodes(text)).toContain("· Line one two: 1. e4");
        expect([...text].some((char) => char !== "\n" && char.charCodeAt(0) < 0x20)).toBe(false);
    });

    test("stays within its bound and says when it was cut, and each failure has its state", async () => {
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot(
                // Each from its own later position (distinct board states): none repeats another.
                Array.from({ length: 300 }, (_, index) =>
                    chapter(index, ["e4", "c5"], { event: `Chapter title number ${index}` }, 10),
                ),
            ),
        );
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        // Shortened only: every file was read in full.
        expect(overview).toMatchObject({ partial: false, cut: true });
        const bytes = new TextEncoder().encode(overview.text).length;
        expect(bytes).toBeLessThanOrEqual(MAX_OVERVIEW_BYTES);
        // The next line, shorter than 128 bytes, would not fit.
        expect(bytes).toBeGreaterThan(MAX_OVERVIEW_BYTES - 128);

        const listed = overview.text.match(/· Chapter title number/g)?.length ?? 0;
        expect(overview.text).toContain(
            `\n  · ${300 - listed} more line(s) of this file not shown`,
        );

        expect(await buildCoachOverview(null)).toEqual({ kind: "none" });
        mocks.readRepertoireIndex.mockReturnValue({
            files: [],
            partial: false,
            partialReason: null,
        });
        expect(await buildCoachOverview(workspace)).toEqual({ kind: "none" });
        mocks.readRepertoireIndex.mockReturnValue({
            files: [],
            partial: true,
            partialReason: "listing-failed",
        });
        expect(await buildCoachOverview(workspace)).toEqual({
            kind: "unavailable",
            reason: "repertoire",
        });
        // Files without a chapter, read in full: nothing to tell, as without files.
        mocks.readRepertoireIndex.mockReturnValue(snapshot([], false));
        expect(await buildCoachOverview(workspace)).toEqual({ kind: "none" });
        // Files listed, none readable: unavailable, never "no repertoire".
        mocks.readRepertoireIndex.mockReturnValue(snapshot([], true));
        expect(await buildCoachOverview(workspace)).toEqual({
            kind: "unavailable",
            reason: "repertoire",
        });
        mocks.refreshRepertoireIndex.mockRejectedValue(new Error("listing"));
        expect(await buildCoachOverview(workspace)).toEqual({
            kind: "unavailable",
            reason: "repertoire",
        });
    });
});

describe("an overview that does not fit (f-20261224-86)", () => {
    /** `count` chapters of one colour, none repeating another's positions. */
    const chapters = (
        count: number,
        orientation: "white" | "black",
        extra: Partial<IndexedRepertoireChapter> = {},
    ) =>
        Array.from({ length: count }, (_, index) => ({
            ...chapter(
                index,
                ["e4", "c5", "Nf3", "d6"],
                { orientation, event: `${orientation} line ${index}` },
                10,
            ),
            ...extra,
        }));
    const files = (
        ...entries: [name: string, chapters: IndexedRepertoireChapter[]][]
    ): RepertoireSnapshot => ({
        ...snapshot([]),
        files: entries.map(([name, held], index) => ({
            workspaceKey: `file-${index}`,
            label: name,
            path: name,
            file: { name } as never,
            chapters: held,
            partial: false,
        })),
    });
    const overviewOf = async (indexed: RepertoireSnapshot) => {
        mocks.readRepertoireIndex.mockReturnValue(indexed);
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        expect(new TextEncoder().encode(overview.text).length).toBeLessThanOrEqual(
            MAX_OVERVIEW_BYTES,
        );
        return { ...overview, text: withoutCodes(overview.text) };
    };

    test("names every file of both colours and shares the room between them", async () => {
        const { text, partial, cut } = await overviewOf(
            files(
                ["Open.pgn", chapters(80, "white")],
                ["Closed.pgn", chapters(80, "white")],
                ["Defence.pgn", chapters(5, "black")],
            ),
        );
        expect({ partial, cut }).toEqual({ partial: false, cut: true });
        expect(text).toContain('- "Open.pgn": 80 chapter(s)');
        expect(text).toContain('- "Closed.pgn": 80 chapter(s)');
        const black = text.slice(text.indexOf("Black repertoire:"));
        expect(black).toContain('- "Defence.pgn": 5 chapter(s)');
        // The short file is whole; the two long ones share the rest evenly and count what is left.
        expect(black.match(/· black line/g)).toHaveLength(5);
        expect(black).not.toContain("more line(s)");
        const shown = text.match(/· white line/g)?.length ?? 0;
        const more = [...text.matchAll(/· (\d+) more line\(s\)/g)].map(([, count]) =>
            Number(count),
        );
        expect(more).toHaveLength(2);
        expect(more[0] + more[1] + shown).toBe(160);
        expect(Math.abs(more[0] - more[1])).toBeLessThanOrEqual(1);
    });

    test("an overview that fits is sent whole and is not called cut", async () => {
        const { text, partial, cut } = await overviewOf(
            files(["Open.pgn", chapters(3, "white")], ["Defence.pgn", chapters(2, "black")]),
        );
        expect({ partial, cut }).toEqual({ partial: false, cut: false });
        expect(text).toBe(
            [
                "White repertoire:",
                '- "Open.pgn": 3 chapter(s), 15 positions; not practised',
                "  · white line 0: 6. e4 c5 7. Nf3 d6",
                "  · white line 1: 6. e4 c5 7. Nf3 d6",
                "  · white line 2: 6. e4 c5 7. Nf3 d6",
                "Black repertoire:",
                '- "Defence.pgn": 2 chapter(s), 10 positions; not practised',
                "  · black line 0: 6. e4 c5 7. Nf3 d6",
                "  · black line 1: 6. e4 c5 7. Nf3 d6",
            ].join("\n"),
        );
    });

    test("more files than fit are counted per colour, and both colours name some", async () => {
        const name = (color: string, index: number) => `${color} ${index} ${"x".repeat(100)}.pgn`;
        const { text } = await overviewOf(
            files(
                ...Array.from({ length: 40 }, (_, index): [string, IndexedRepertoireChapter[]] => [
                    name("w", index),
                    chapters(1, "white"),
                ]),
                ...Array.from({ length: 10 }, (_, index): [string, IndexedRepertoireChapter[]] => [
                    name("b", index),
                    chapters(1, "black"),
                ]),
            ),
        );
        const [white, black] = text.split("Black repertoire:");
        for (const [part, letter, total] of [
            [white, "w", 40],
            [black, "b", 10],
        ] as const) {
            const named = part.match(new RegExp(`- "${letter} `, "g"))?.length ?? 0;
            const more = Number(/- (\d+) more file\(s\) not listed here/.exec(part)?.[1] ?? 0);
            expect(named).toBeGreaterThan(5);
            expect(named + more).toBe(total);
        }
    });

    test("many paused chapters are counted, so their names do not push the file out", async () => {
        mocks.document.mockResolvedValue({
            status: "ready",
            complete: true,
            games: [
                { tree: {}, trainingPaused: false },
                { tree: {}, trainingPaused: true },
            ],
        });
        const { text } = await overviewOf(
            files(
                [
                    "Open.pgn",
                    [
                        ...chapters(400, "white", { trainingPaused: true }),
                        chapter(400, ["d4"], { event: "Trained" }),
                    ],
                ],
                ["Defence.pgn", chapters(5, "black")],
            ),
        );
        expect(text).toContain("training paused for 400 of these chapter(s)");
        expect(text).toContain('- "Defence.pgn": 5 chapter(s)');
    });
});

describe("links into the repertoire", () => {
    const store = () => {
        const atoms = createStore();
        atoms.set(fileWorkspaceAtom, workspace);
        return atoms;
    };
    const resolve = (codes: string[], atoms = store()) =>
        answerPersonalTool(atoms, { kind: "repertoireLinks", codes }, new AbortController().signal);
    const codesIn = (text: string) =>
        [...text.matchAll(/\[\[rep:([^\]]+)\]\]/g)].map(([, code]) => code);

    test("the overview's codes name its files and chapters", async () => {
        mocks.readRepertoireIndex.mockReturnValue(
            snapshot([
                chapter(0, ["e4", "c5"], { white: "Sicilian", black: "Main", event: "done" }),
                chapter(1, ["d4"], { white: "Queen's pawn", event: "done" }),
            ]),
        );
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        const outcome = await resolve(codesIn(overview.text));
        if (outcome.kind !== "repertoireLinks") throw new Error(outcome.kind);
        expect(outcome.links.map(({ link }) => [link.fileName, link.chapter?.title])).toEqual([
            ["Sicilian.pgn", undefined],
            ["Sicilian.pgn", "Sicilian – Main"],
            ["Sicilian.pgn", "Queen's pawn"],
        ]);
    });

    test("a position's code gives what the link shows and opens; an unknown one is left out", async () => {
        const dutch = chapter(4, ["d4", "f5", "g3"], { white: "1.d4", orientation: "black" });
        mocks.readRepertoireIndex.mockReturnValue(snapshot([dutch]));
        const [code] = codesIn(repertoireMark("file-1", dutch, 2));
        expect(await resolve(["zzzz", code, `${code}x`])).toEqual({
            kind: "repertoireLinks",
            links: [
                {
                    code,
                    link: {
                        fileKey: "file-1",
                        fileName: "Sicilian.pgn",
                        chapter: {
                            number: 5,
                            title: "1.d4",
                            line: ["d4", "f5"],
                            path: [0, 0],
                            halfMoves: 2,
                            fen: "rnbqkbnr/ppppp1pp/8/5p2/3P4/8/PPP1PPPP/RNBQKBNR w KQkq - 0 2",
                            orientation: "black",
                        },
                    },
                },
            ],
        });
    });

    test("the position after a White move keeps White's move number", async () => {
        const dutch = chapter(0, ["d4", "f5"], { white: "1.d4" });
        mocks.readRepertoireIndex.mockReturnValue(snapshot([dutch]));
        const outcome = await resolve(codesIn(repertoireMark("file-1", dutch, 1)));
        if (outcome.kind !== "repertoireLinks") throw new Error(outcome.kind);
        expect(outcome.links[0].link.chapter?.fen).toMatch(/ b KQkq - 0 1$/);
    });

    test("links over the native bound are left out from the end", async () => {
        const wide = chapter(0, ["e4"], { white: "x".repeat(15_000) });
        mocks.readRepertoireIndex.mockReturnValue(snapshot([wide]));
        const codes = [0, 1].map((node) => codesIn(repertoireMark("file-1", wide, node))[0]);
        const outcome = await resolve(codes);
        if (outcome.kind !== "repertoireLinks") throw new Error(outcome.kind);
        expect(outcome.links.map(({ code }) => code)).toEqual([codes[0]]);
        expect(JSON.stringify(outcome.links).length).toBeLessThanOrEqual(MAX_TOOL_ANSWER_BYTES);
    });

    test("links that fill the bound exactly are kept, one byte more is not", () => {
        const link = (code: string, fileName: string) => ({
            code,
            link: { fileKey: "f", fileName, chapter: null },
        });
        const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
        // "ä" takes two bytes.
        const first = link("aaaa", "ä".repeat(5_000));
        const room = MAX_TOOL_ANSWER_BYTES - size([first, link("bbbb", "")]);
        const full = [first, link("bbbb", "x".repeat(room))];
        expect(size(full)).toBe(MAX_TOOL_ANSWER_BYTES);
        expect(fittingLinks("repertoire", full)).toEqual(full);
        expect(fittingLinks("repertoire", [first, link("bbbb", "x".repeat(room + 1))])).toEqual([
            first,
        ]);
    });

    test("without a library or a settled index nothing is resolved", async () => {
        expect(await resolve(["zzzz"], createStore())).toEqual({
            kind: "error",
            code: "noRepertoire",
        });
        const unavailable = { kind: "error", code: "unavailable" };
        mocks.readRepertoireIndex.mockReturnValue(null);
        expect(await resolve(["zzzz"])).toEqual(unavailable);
        // A listing that failed is no empty repertoire.
        mocks.readRepertoireIndex.mockReturnValue({
            files: [],
            partial: true,
            partialReason: "listing-failed",
        });
        expect(await resolve(["zzzz"])).toEqual(unavailable);
    });
});

describe("answerPersonalTool", () => {
    const atoms = () => {
        const store = createStore();
        store.set(fileWorkspaceAtom, workspace);
        return store;
    };
    const signal = () => new AbortController().signal;

    test("names every folder of the workspace by its path on disk", async () => {
        const handle = (id: string) => ({ id: { id }, kind: "fileWorkspace" as const });
        const folder = (name: string, children: unknown[] = []) => ({
            handle: handle(name),
            kind: "directory",
            name,
            children,
        });
        const file = { handle: handle("f"), kind: "file", name: "Pirc", children: [] };
        mocks.listFileWorkspace.mockResolvedValueOnce({
            entries: [folder("Black", [file, folder("Old", [folder("Deep")])]), file],
            unread: [],
        });
        const answer = await answerPersonalTool(atoms(), { kind: "libraryFolders" }, signal());
        expect(answer).toEqual({
            kind: "libraryFolders",
            workspace,
            folders: [
                { folder: handle("Black"), path: "Black" },
                { folder: handle("Old"), path: "Black/Old" },
                { folder: handle("Deep"), path: "Black/Old/Deep" },
            ],
        });
        const none = createStore();
        none.set(fileWorkspaceAtom, null);
        expect(await answerPersonalTool(none, { kind: "libraryFolders" }, signal())).toEqual({
            kind: "error",
            code: "unavailable",
        });
    });

    test("names the games open with unsaved changes as they are when asked", async () => {
        const store = atoms();
        const database: DatabaseHandle = { id: { id: "games-db" }, kind: "database" };
        const tabs = Array.from({ length: MAX_BUSY_GAMES + 1 }, (_, index) => ({
            value: `dddddddd-dddd-4ddd-8ddd-${String(index).padStart(12, "0")}`,
            name: "Game",
            type: "analysis" as const,
            gameOrigin: { kind: "database" as const, database, gameId: index },
        }));
        const ask = () => answerPersonalTool(store, { kind: "busyGames" }, signal());
        const show = (count: number, dirty: boolean) => {
            for (const { value } of tabs.slice(0, count)) {
                tabStorage.seed(value, { ...defaultTree(), dirty });
            }
            store.set(tabsAtom, tabs.slice(0, count));
        };
        try {
            show(1, false);
            expect(await ask()).toEqual({ kind: "busyGames", games: [] });
            show(1, true);
            const busy = { kind: "database", database, gameId: 0 };
            expect(await ask()).toEqual({ kind: "busyGames", games: [busy] });
            show(MAX_BUSY_GAMES, true);
            expect(await ask()).toMatchObject({ games: { length: MAX_BUSY_GAMES } });
            // More than one answer names: the Coach must not take the list for the whole one.
            show(MAX_BUSY_GAMES + 1, true);
            expect(await ask()).toEqual({ kind: "error", code: "unavailable" });
        } finally {
            for (const { value } of tabs) tabStorage.remove(value);
        }
    });

    test("repertoire_lookup reads with colour, line ends and chapter titles, and adds the position's practice card", async () => {
        // White's card after 1. e4 c5 (a continuation follows).
        const fens = fensAfter(["e4", "c5", "Nf3"]);
        mocks.readRepertoireIndex.mockReturnValue(snapshot([chapter(0, ["e4", "c5", "Nf3"])]));
        mocks.readPracticeDeckPositions.mockResolvedValue([
            card(fens[2], 3, new Date(Date.now() - 1000).toISOString(), 1),
        ]);
        mocks.repertoireContextWith.mockResolvedValue({
            text: 'Repertoire file "Sicilian.pgn", Open: 2. Nf3',
            partial: false,
        });
        const outcome = await answerPersonalTool(
            atoms(),
            { kind: "repertoireLookup", fen: fens[2], color: "white" },
            signal(),
        );
        expect(mocks.repertoireContextWith).toHaveBeenCalledWith(
            fens[2],
            expect.objectContaining({ color: "white", lineEnds: true }),
        );
        expect(textOf(outcome)).toContain(
            '"Sicilian.pgn": this position is a practice card (due, 3 reviews, 1 lapses)',
        );

        // A card with an interval of days is named by its training day.
        const DAY_MS = 86_400_000;
        const morning = new Date(2026, 11, 21, 9);
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(morning);
        try {
            for (const [days, state] of [
                [1, "due"],
                [2, "due 2026-12-22"],
            ] as const) {
                // After midnight: the stored due time lies a calendar day after the training day.
                const answered = new Date(2026, 11, 21, 0, 10);
                const learned = card(
                    fens[2],
                    3,
                    new Date(answered.getTime() + days * DAY_MS).toISOString(),
                );
                Object.assign(learned.card, {
                    scheduled_days: days,
                    last_review: answered.toISOString(),
                });
                mocks.readPracticeDeckPositions.mockResolvedValueOnce([learned]);
                const named = await answerPersonalTool(
                    atoms(),
                    { kind: "repertoireLookup", fen: fens[2], color: "white" },
                    signal(),
                );
                expect(textOf(named)).toContain(`practice card (${state}, 3 reviews, 0 lapses)`);
            }
        } finally {
            vi.useRealTimers();
        }

        // Another colour's chapters are not read for practice.
        const black = await answerPersonalTool(
            atoms(),
            { kind: "repertoireLookup", fen: fens[2], color: "black" },
            signal(),
        );
        expect(textOf(black)).not.toContain("Practice:");

        // A card kept after its chapter's start changed is no practice card.
        mocks.readRepertoireIndex.mockReturnValueOnce(
            snapshot([chapter(0, ["e4", "c5", "Nf3"], { start: [0, 0, 0] })]),
        );
        mocks.readPracticeDeckPositions.mockResolvedValueOnce([
            card(fens[2], 3, new Date().toISOString()),
        ]);
        const outOfScope = await answerPersonalTool(
            atoms(),
            { kind: "repertoireLookup", fen: fens[2] },
            signal(),
        );
        expect(textOf(outOfScope)).toContain("this position is no practice card");

        // A position in the file without a card says so (after 1. e4: Black to move).
        const other = await answerPersonalTool(
            atoms(),
            { kind: "repertoireLookup", fen: fens[1] },
            signal(),
        );
        expect(textOf(other)).toContain("this position is no practice card");

        mocks.repertoireContextWith.mockResolvedValue({ text: "", partial: true });
        expect(
            textOf(
                await answerPersonalTool(
                    atoms(),
                    { kind: "repertoireLookup", fen: fens[1] },
                    signal(),
                ),
            ),
        ).toContain("not found in the part of the repertoire that could be read");

        // No line is not the same as unprepared: an arrow at the position before may answer it.
        mocks.repertoireContextWith.mockResolvedValue({ text: null, partial: false });
        expect(
            textOf(
                await answerPersonalTool(
                    atoms(),
                    { kind: "repertoireLookup", fen: fens[1] },
                    signal(),
                ),
            ),
        ).toMatch(/does not mean the player is unprepared.*position before/);

        mocks.readRepertoireIndex.mockReturnValue({
            files: [],
            partial: false,
            partialReason: null,
        });
        expect(
            await answerPersonalTool(atoms(), { kind: "repertoireLookup", fen: "x" }, signal()),
        ).toEqual({ kind: "error", code: "noRepertoire" });
        mocks.readRepertoireIndex.mockReturnValue({
            files: [],
            partial: true,
            partialReason: "listing-failed",
        });
        expect(
            await answerPersonalTool(atoms(), { kind: "repertoireLookup", fen: "x" }, signal()),
        ).toEqual({ kind: "error", code: "unavailable" });
        // A look-up tells every card, paused or not: it reads no document for the pause.
        expect(mocks.document).not.toHaveBeenCalled();
    });

    describe("the look-ups take the cards from the file, not from its deck (f-20261225-48)", () => {
        const fens = fensAfter(["e4", "c5", "Nf3"]);
        const due = () => new Date(Date.now() - 1000).toISOString();
        const lookup = async (
            chapters: IndexedRepertoireChapter[],
            partial = false,
            fen = fens[2],
        ) => {
            mocks.readRepertoireIndex.mockReturnValue(snapshot(chapters, partial));
            mocks.repertoireContextWith.mockResolvedValue({ text: "line", partial: false });
            return textOf(
                await answerPersonalTool(atoms(), { kind: "repertoireLookup", fen }, signal()),
            );
        };
        const results = async (chapters: IndexedRepertoireChapter[], partial = false) => {
            mocks.readRepertoireIndex.mockReturnValue(snapshot(chapters, partial));
            return textOf(
                await answerPersonalTool(atoms(), { kind: "practiceResults", days: 30 }, signal()),
            );
        };
        test("a line the deck does not hold yet is a card never practised", async () => {
            const chapters = [chapter(0, ["e4", "c5", "Nf3"])];
            expect(await lookup(chapters)).toContain(
                "this position is a practice card (never practised); practice: 0 due, 0 practised at least once, 1 never practised",
            );
            expect(await results(chapters)).toContain("1 never practised");
        });

        test("a due card no chapter asks any more is not counted", async () => {
            mocks.readPracticeDeckPositions.mockResolvedValue([
                card(fens[2], 3, due()),
                card(fensAfter(["d4", "d5"])[2], 3, due()),
            ]);
            expect(await results([chapter(0, ["e4", "c5", "Nf3"])])).toContain("practice: 1 due");
            expect(await results([chapter(0, ["e4", "c5"])])).toContain("not practised");
            // A file read in part cannot tell that a card is gone.
            expect(await results([chapter(0, ["e4", "c5", "Nf3"])], true)).toContain(
                "practice: 2 due",
            );
        });

        test("a paused chapter's card is still told", async () => {
            mocks.readPracticeDeckPositions.mockResolvedValue([card(fens[2], 3, due())]);
            const paused = { ...chapter(0, ["e4", "c5", "Nf3"]), trainingPaused: true as const };
            expect(await lookup([paused])).toContain("this position is a practice card (due");
            expect(await results([paused])).toContain("practice: 1 due");
            // The pause is in the document, which would have to be read for each file.
            expect(mocks.document).not.toHaveBeenCalled();
        });

        test("below the player's own marked mistake nothing is a card, below the opponent's it is", async () => {
            const sans = ["e4", "c5", "Nf3", "d6", "d4"];
            const asked = fensAfter(sans)[4];
            const marked = (san: string) => {
                const whole = chapter(0, sans);
                const nodes = whole.nodes.map((node) =>
                    node.san === san ? { ...node, mistake: true as const } : node,
                );
                return [{ ...whole, nodes }];
            };
            expect(await lookup(marked("Nf3"), false, asked)).toContain("no practice card");
            expect(await lookup(marked("c5"), false, asked)).toContain("is a practice card");
        });

        test("below a paused move of either side nothing is a card", async () => {
            const sans = ["e4", "c5", "Nf3", "d6", "d4"];
            const asked = fensAfter(sans)[4];
            for (const san of ["Nf3", "c5"]) {
                const whole = chapter(0, sans);
                const nodes = whole.nodes.map((node) =>
                    node.san === san ? { ...node, paused: true as const } : node,
                );
                expect(await lookup([{ ...whole, nodes }], false, asked)).toContain(
                    "no practice card",
                );
            }
        });

        test("an index read in part neither drops the deck's card nor invents one", async () => {
            // The index ends before the reply to 1... c5, or after a first one that is a mistake.
            const cut = (sans: string[]) => {
                const read = chapter(0, sans);
                const nodes = read.nodes.map((node) => ({
                    ...node,
                    ...(node.san === "c5" ? { hasContinuation: true } : {}),
                    ...(node.san === "Qg4" ? { mistake: true as const } : {}),
                }));
                return [{ ...read, nodes }];
            };
            for (const sans of [
                ["e4", "c5"],
                ["e4", "c5", "Qg4", "d5"],
            ]) {
                expect(await lookup(cut(sans), true)).toContain("no practice card");
                mocks.readPracticeDeckPositions.mockResolvedValueOnce([card(fens[2], 3, due())]);
                expect(await lookup(cut(sans), true)).toContain("is a practice card (due");
            }
        });

        test("a position whose only reply is a marked mistake, or in an unusable game, is no card", async () => {
            const usable = chapter(0, ["e4", "c5", "Nf3"]);
            const nodes = usable.nodes.map((node) =>
                node.san === "Nf3" ? { ...node, mistake: true as const } : node,
            );
            expect(await lookup([{ ...usable, nodes }])).toContain("no practice card");
            expect(await lookup([{ ...usable, usable: false }])).toContain("no practice card");
        });
    });

    test("repertoire_lookup names a future card's due day in the player's local day, not UTC", async () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-10T12:00:00Z"));
        // Runtime TZ is ignored in worker threads (Stryker's runner), so the local
        // calendar fields are stubbed on the due instant instead (same as pgnDate.test.ts).
        const dueUtc = "2026-12-15T02:00:00Z";
        const dueMs = Date.parse(dueUtc);
        const year = Date.prototype.getFullYear;
        const month = Date.prototype.getMonth;
        const date = Date.prototype.getDate;
        vi.spyOn(Date.prototype, "getFullYear").mockImplementation(function (this: Date) {
            return this.getTime() === dueMs ? 2026 : year.call(this);
        });
        vi.spyOn(Date.prototype, "getMonth").mockImplementation(function (this: Date) {
            return this.getTime() === dueMs ? 11 : month.call(this);
        });
        vi.spyOn(Date.prototype, "getDate").mockImplementation(function (this: Date) {
            return this.getTime() === dueMs ? 14 : date.call(this);
        });
        try {
            const fens = fensAfter(["e4", "c5", "Nf3"]);
            mocks.readRepertoireIndex.mockReturnValue(snapshot([chapter(0, ["e4", "c5", "Nf3"])]));
            // Practised at 21:00 in New York: due at 02:00 UTC, which is still the 14th there.
            mocks.readPracticeDeckPositions.mockResolvedValue([card(fens[2], 2, dueUtc)]);
            mocks.repertoireContextWith.mockResolvedValue({ text: "line", partial: false });
            const outcome = await answerPersonalTool(
                atoms(),
                { kind: "repertoireLookup", fen: fens[2], color: "white" },
                signal(),
            );
            expect(textOf(outcome)).toContain(
                "practice card (due 2026-12-14, 2 reviews, 0 lapses)",
            );
        } finally {
            vi.useRealTimers();
            vi.restoreAllMocks();
        }
    });

    test("an answer over its bound is cut to fit and says so", async () => {
        mocks.readRepertoireIndex.mockReturnValue(snapshot([chapter(0, ["e4"])]));
        mocks.repertoireContextWith.mockResolvedValue({
            text: Array.from(
                { length: 2000 },
                (_, index) => `line ${index} ${"x".repeat(20)}`,
            ).join("\n"),
            partial: false,
        });
        const text = textOf(
            await answerPersonalTool(
                atoms(),
                { kind: "repertoireLookup", fen: fensAfter([])[0] },
                signal(),
            ),
        );
        expect(text.endsWith("(cut to fit)")).toBe(true);
        expect(new TextEncoder().encode(text).length).toBeLessThanOrEqual(MAX_TOOL_ANSWER_BYTES);
    });

    test("opponent_preparation finds the exact player, never builds an index, and maps the failures", async () => {
        mocks.getPlayers.mockResolvedValue({ data: [{ id: 42 }] });
        mocks.runOpponentPreparation.mockResolvedValue({
            kind: "search-failed",
            error: { tag: "backend-error", category: "not-indexed", message: "not indexed" },
        });
        const request = {
            kind: "opponentPreparation" as const,
            database,
            player: "Doe, Jane",
            opponentColor: "black" as const,
            periodYears: 3,
            minGames: 4,
        };
        expect(await answerPersonalTool(atoms(), request, signal())).toEqual({
            kind: "error",
            code: "notIndexed",
        });
        expect(mocks.getPlayers).toHaveBeenCalledWith(
            database,
            expect.objectContaining({ name: "Doe, Jane", nameMatch: "exact" }),
        );
        expect(mocks.runOpponentPreparation).toHaveBeenCalledWith(
            expect.objectContaining({
                otb: { file: database, playerId: 42 },
                online: null,
                readOnly: true,
                period: 3,
                minGames: 3,
                opponentColor: "black",
            }),
        );

        mocks.runOpponentPreparation.mockResolvedValue({
            kind: "empty-repertoire",
            reason: "no-files",
        });
        expect(await answerPersonalTool(atoms(), request, signal())).toEqual({
            kind: "error",
            code: "noRepertoire",
        });
        mocks.runOpponentPreparation.mockResolvedValue({
            kind: "empty-repertoire",
            reason: "paused",
        });
        expect(await answerPersonalTool(atoms(), request, signal())).toEqual({
            kind: "error",
            code: "repertoirePaused",
        });
        mocks.runOpponentPreparation.mockResolvedValue({ kind: "repertoire-failed" });
        expect(await answerPersonalTool(atoms(), request, signal())).toEqual({
            kind: "error",
            code: "unavailable",
        });
        mocks.runOpponentPreparation.mockResolvedValue(null);
        expect(await answerPersonalTool(atoms(), request, signal())).toEqual({
            kind: "error",
            code: "tooSlow",
        });
        mocks.getPlayers.mockResolvedValue({ data: [] });
        expect(await answerPersonalTool(atoms(), request, signal())).toEqual({
            kind: "error",
            code: "notFound",
        });
    });

    describe("opponent_preparation's online games", () => {
        const request = (from: DatabaseHandle): PersonalToolCall => ({
            kind: "opponentPreparation",
            database: from,
            player: "Doe, Jane",
            opponentColor: "black",
        });
        const linked = () => {
            const store = atoms();
            store.set(opponentLinksAtom, [
                {
                    id: LINK_ID,
                    playerName: "DOE, Jane",
                    accounts: [{ provider: "lichess", username: "jdoe" }] as never,
                    filter: { years: null, timeControls: [] },
                    database: ONLINE_FILE,
                },
            ]);
            return store;
        };
        beforeEach(() => {
            mocks.getPlayers.mockImplementation(async (from: DatabaseHandle) => ({
                data: [
                    from === onlineDatabase
                        ? { id: 7, name: "jdoe" }
                        : { id: 42, name: "Doe, Jane" },
                ],
            }));
            mocks.getDatabases.mockResolvedValue({
                databases: [{ type: "success", filename: ONLINE_FILE, file: onlineDatabase }],
                unread: [],
            });
            mocks.runOpponentPreparation.mockResolvedValue({ kind: "repertoire-failed" });
        });
        const onlineOf = () => mocks.runOpponentPreparation.mock.calls.at(-1)?.[0].online;

        test("answers from the combined view when the online games were added", async () => {
            const view = (total: number) => ({ lines: [], gaps: [], total });
            mocks.runOpponentPreparation.mockResolvedValue({
                kind: "ready",
                files: [],
                partial: false,
                otbStats: new Map(),
                onlineStats: new Map(),
                onlineFailed: false,
                views: { otb: view(3), online: view(4), both: view(7) },
            });
            const text = textOf(await answerPersonalTool(linked(), request(database), signal()));
            expect(text).toContain("over-the-board and online games");
            expect(text).toContain("starting position: 7.");

            const alone = textOf(await answerPersonalTool(atoms(), request(database), signal()));
            expect(alone).not.toContain("online games");
            expect(alone).toContain("starting position: 3.");
        });

        test("adds the linked opponent's online games", async () => {
            await answerPersonalTool(linked(), request(database), signal());
            expect(onlineOf()).toEqual({ file: onlineDatabase, playerId: 7 });
            expect(mocks.getPlayers).toHaveBeenCalledWith(
                onlineDatabase,
                expect.objectContaining({ name: "jdoe", nameMatch: "exact" }),
                undefined,
            );
        });

        test("never counts the online database twice when it was asked for itself", async () => {
            await answerPersonalTool(linked(), request(onlineDatabase), signal());
            expect(onlineOf()).toBeNull();
        });

        test("leaves out an online database switched off for the Coach, or one that cannot be listed", async () => {
            const store = linked();
            store.set(coachLookupAtom, { off: [{ kind: "opponent", linkId: LINK_ID }] });
            await answerPersonalTool(store, request(database), signal());
            expect(onlineOf()).toBeNull();

            mocks.getDatabases.mockRejectedValue(new Error("listing"));
            await answerPersonalTool(linked(), request(database), signal());
            expect(onlineOf()).toBeNull();
        });

        test("says the online games could not be searched when their database fails, and stops on an abort", async () => {
            const view = { lines: [], gaps: [], total: 3 };
            mocks.runOpponentPreparation.mockResolvedValue({
                kind: "ready",
                files: [],
                partial: false,
                otbStats: new Map(),
                onlineStats: null,
                onlineFailed: false,
                views: { otb: view, online: null, both: null },
            });
            mocks.getDatabases.mockRejectedValue(new Error("listing"));
            expect(
                textOf(await answerPersonalTool(linked(), request(database), signal())),
            ).toContain("The online games could not be searched.");

            mocks.runOpponentPreparation.mockClear();
            const stop = new AbortController();
            mocks.getDatabases.mockImplementation(async () => {
                stop.abort();
                throw new Error("aborted");
            });
            await answerPersonalTool(linked(), request(database), stop.signal);
            expect(mocks.runOpponentPreparation).not.toHaveBeenCalled();
        });
    });

    test("opponent_preparation lists the likely lines and gaps", async () => {
        mocks.getPlayers.mockResolvedValue({ data: [{ id: 42 }] });
        const practised = fensAfter(["e4", "c5"]);
        const line = {
            workspaceKey: "file-1",
            label: "Sicilian.pgn",
            file: { name: "Sicilian.pgn" },
            chapter: 0,
            chapterTitle: { name: "Najdorf", idea: "6. Bg5" },
            path: [0, 0],
            boardState: getBoardState(practised[2]),
            moves: ["e4", "c5"],
            startHalfMoves: 0,
            games: 7,
            lastPlayed: "2025",
            chance: 0.416,
        };
        // Less likely although played more often: the view's order is kept.
        const rare = { ...line, chapterTitle: { name: "Rare" }, games: 30, chance: 0.004 };
        mocks.readPracticeDeckPositions.mockResolvedValue([
            card(practised[2], 0, new Date().toISOString()),
        ]);
        mocks.runOpponentPreparation.mockResolvedValue({
            kind: "ready",
            files: snapshot([chapter(0, ["e4", "c5", "Nf3"])]).files,
            partial: false,
            otbStats: new Map(),
            onlineStats: null,
            onlineFailed: true,
            views: {
                otb: {
                    lines: [line, rare],
                    gaps: [
                        { ...line, kind: "uncovered", move: "c3", games: 2, chance: 0.1 },
                        { ...line, kind: "uncovered", move: "b3", games: 8, chance: 0.02 },
                        { ...line, kind: "noReply", moves: ["e4"], move: "d6", chance: 0.01 },
                    ],
                    total: 9,
                },
                online: null,
                both: null,
            },
        });
        const text = textOf(
            await answerPersonalTool(
                atoms(),
                {
                    kind: "opponentPreparation",
                    database,
                    player: "Doe, Jane",
                    opponentColor: "black",
                },
                signal(),
            ),
        );
        expect(text).toContain(
            '"Sicilian.pgn", Najdorf – 6. Bg5: 1. e4 c5 — chance 42 %, 7 games, last 2025; practice card: never practised',
        );
        expect(text).toContain("after 1. e4 c5: c3 — chance 10 %, 2 games");
        expect(text).toContain(
            "after 1. e4: d6 (in the repertoire, but without a reply) — chance 1 %",
        );
        expect(text).toContain("chance below 1 %, 30 games");
        expect(text).toContain(
            "notes or arrows at the position before, or after a move without a reply, may still cover one",
        );
        expect(text.indexOf("Najdorf")).toBeLessThan(text.indexOf("Rare"));
        expect(text.indexOf(": c3")).toBeLessThan(text.indexOf(": b3"));
        expect(text).toContain("starting position: 9");
        expect(text).toContain("The online games could not be searched.");
    });

    test.each([
        [12, 13, "", ", only the first 12 of 13"],
        [15, 12, ", only the first 12 of 15", ""],
    ])(
        "opponent_preparation with %i lines and %i gaps says which list is cut",
        async (lines, gaps, linesCut, gapsCut) => {
            mocks.getPlayers.mockResolvedValue({ data: [{ id: 42 }] });
            const entry = {
                workspaceKey: "file-1",
                label: "Sicilian.pgn",
                file: { name: "Sicilian.pgn" },
                chapter: 0,
                chapterTitle: { name: "Najdorf" },
                path: [0],
                boardState: "s",
                moves: ["e4"],
                startHalfMoves: 0,
                games: 7,
                lastPlayed: "2025",
                chance: 0.1,
                move: "c5",
            };
            const view = {
                lines: Array(lines).fill(entry),
                gaps: Array(gaps).fill(entry),
                total: 99,
            };
            mocks.runOpponentPreparation.mockResolvedValue({
                kind: "ready",
                files: snapshot([chapter(0, ["e4"])]).files,
                partial: false,
                onlineFailed: false,
                views: { otb: view, online: null, both: null },
            });
            const text = textOf(
                await answerPersonalTool(
                    atoms(),
                    {
                        kind: "opponentPreparation",
                        database,
                        player: "Doe, Jane",
                        opponentColor: "black",
                    },
                    signal(),
                ),
            );
            expect(text.match(/^- "Sicilian/gm)).toHaveLength(24);
            expect(text).toContain(`repertoire lines, most likely first${linesCut} (`);
            expect(text).toContain(`Gaps, most likely first${gapsCut} (`);
        },
    );

    describe("practice_results", () => {
        const fens = fensAfter(["e4", "c5"]);
        const recent = () => new Date().toISOString();
        const old = () => new Date(Date.now() - 200 * 24 * 3600 * 1000).toISOString();
        const run = (call: Partial<Extract<PersonalToolCall, { kind: "practiceResults" }>> = {}) =>
            answerPersonalTool(atoms(), { kind: "practiceResults", days: 30, ...call }, signal());
        beforeEach(() => {
            mocks.readRepertoireIndex.mockReturnValue(snapshot([chapter(0, ["e4", "c5"])]));
        });

        test("counts the period's reviews and names the positions answered wrong by their line", async () => {
            mocks.loadPracticeReviews.mockResolvedValue({
                entries: [
                    review(fens[1], 1, recent()),
                    review(fens[1], 3, recent()),
                    review(fens[1], 1, old()),
                ],
                nextCursor: "more",
            });
            const text = textOf(await run());
            expect(text).toContain('"Sicilian.pgn"');
            expect(text).toContain("2 reviews, 50% answered right");
            expect(text).toContain("· wrong 1×: 1. e4");
            // The older review ends the reading: one page only.
            expect(mocks.loadPracticeReviews).toHaveBeenCalledTimes(1);
            expect(mocks.loadPracticeReviews).toHaveBeenCalledWith(
                { file: "file-1", deck: "file" },
                null,
                100,
                "e1",
            );
            // Results count every card, paused or not: no document is read for the pause.
            expect(mocks.document).not.toHaveBeenCalled();
        });

        test.each([
            [12, []],
            [14, ["  · 2 more position(s) answered wrong"]],
        ])(
            "names at most twelve of %i positions answered wrong and counts the rest",
            async (count, more) => {
                const line = fensAfter(
                    "e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3".split(" "),
                );
                mocks.loadPracticeReviews.mockResolvedValue({
                    // Each a position of its own, the first one wrong twice.
                    entries: [0, ...Array(count).keys()].map((index) =>
                        review(line[index], 1, recent()),
                    ),
                    nextCursor: null,
                });
                const text = textOf(await run());
                expect(text.match(/· wrong 2×/g)).toHaveLength(1);
                expect(text.match(/· wrong 1×/g)).toHaveLength(11);
                expect(text.split("\n").filter((line) => line.includes("more position"))).toEqual(
                    more,
                );
            },
        );

        test("pages through the log and stops at the newest 500 reviews of the file", async () => {
            let page = 0;
            mocks.loadPracticeReviews.mockImplementation(async () => {
                page += 1;
                return {
                    entries: Array.from({ length: 100 }, () => review(fens[2], 3, recent())),
                    nextCursor: `page-${page}`,
                };
            });
            const text = textOf(await run());
            expect(mocks.loadPracticeReviews).toHaveBeenCalledTimes(5);
            expect(mocks.loadPracticeReviews).toHaveBeenNthCalledWith(
                2,
                { file: "file-1", deck: "file" },
                "page-1",
                100,
                "e1",
            );
            expect(text).toContain(
                "500 reviews, 100% answered right (the newest 500 reviews of the file)",
            );
        });

        test("a file of several chapters is read once, and an unreadable deck reads no reviews", async () => {
            mocks.readRepertoireIndex.mockReturnValue(
                snapshot([chapter(0, ["e4", "c5"]), chapter(1, ["d4", "d5"])]),
            );
            mocks.loadPracticeReviews.mockResolvedValue({ entries: [], nextCursor: null });
            await run();
            expect(mocks.loadPracticeReviews).toHaveBeenCalledTimes(1);
            expect(mocks.readPracticeDeckPositions).toHaveBeenCalledTimes(1);

            mocks.loadPracticeReviews.mockClear();
            mocks.readPracticeDeckPositions.mockRejectedValue(new Error("step failed"));
            const text = textOf(await run());
            expect(mocks.loadPracticeReviews).not.toHaveBeenCalled();
            expect(text).toContain("the file's practice could not be read");
            expect(text).toContain("the file's reviews could not be read");
        });

        test("names a file whose reviews or deck could not be read, and a file not found", async () => {
            mocks.readPracticeEpoch.mockRejectedValue(new Error("epoch"));
            expect(textOf(await run())).toContain(
                "0 reviews; the file's reviews could not be read",
            );
            mocks.readPracticeEpoch.mockResolvedValue({ epoch: "e1" });
            mocks.loadPracticeReviews.mockRejectedValue(new Error("log"));
            expect(textOf(await run())).toContain("the file's reviews could not be read");
            mocks.readPracticeDeckPositions.mockRejectedValue(new Error("deck"));
            expect(textOf(await run())).toContain("the file's practice could not be read");

            mocks.readRepertoireIndex.mockReturnValue({
                files: [
                    ...snapshot([chapter(0, ["e4", "c5"])]).files,
                    {
                        workspaceKey: "file-2",
                        label: "Broken.pgn",
                        file: { name: "Broken.pgn" },
                        chapters: [],
                        partial: true,
                    },
                ],
                partial: true,
                partialReason: "read-failed",
            });
            expect(textOf(await run())).toContain('- "Broken.pgn": could not be read');

            expect(await run({ file: "Other.pgn" })).toEqual({ kind: "error", code: "notFound" });
            expect(textOf(await run({ file: "Sicilian.pgn" }))).toContain('"Sicilian.pgn"');
        });
    });

    test("a handler past the deadline answers tooSlow and is aborted; a failure is unavailable", async () => {
        let seen: AbortSignal | undefined;
        mocks.getPlayers.mockResolvedValue({ data: [{ id: 1 }] });
        mocks.runOpponentPreparation.mockImplementation(
            ({ signal: running }: { signal: AbortSignal }) =>
                new Promise(() => {
                    seen = running;
                }),
        );
        const outcome = await answerPersonalTool(
            atoms(),
            { kind: "opponentPreparation", database, player: "A", opponentColor: "white" },
            signal(),
            20,
        );
        expect(outcome).toEqual({ kind: "error", code: "tooSlow" });
        expect(seen?.aborted).toBe(true);

        mocks.refreshRepertoireIndex.mockRejectedValue(new Error("broken"));
        expect(
            await answerPersonalTool(atoms(), { kind: "practiceResults", days: 7 }, signal()),
        ).toEqual({ kind: "error", code: "unavailable" });
    });
});

describe("the Coach's repertoire files", () => {
    test("a turn names each readable file with its colour and chapters", async () => {
        const file = {
            id: { id: "caro" },
            kind: "fileWorkspace",
        } as unknown as FileWorkspaceHandle;
        const read = snapshot([chapter(0, ["e4", "c6"], { orientation: "black" })]);
        mocks.readRepertoireIndex.mockReturnValue({
            ...read,
            files: [
                {
                    ...read.files[0],
                    label: "Caro",
                    file: { name: "Caro", handle: file, numGames: 7 } as never,
                },
            ],
        });
        expect(await coachRepertoireFiles(workspace)).toEqual([
            { handle: file, name: "Caro", color: "black", chapters: 7 },
        ]);
        expect(await coachRepertoireFiles(null)).toEqual([]);
        // An unreadable repertoire names no file, however it fails.
        mocks.readRepertoireIndex.mockReturnValue(null);
        expect(await coachRepertoireFiles(workspace)).toEqual([]);
        mocks.readRepertoireIndex.mockImplementationOnce(() => {
            throw new Error("unreadable");
        });
        expect(await coachRepertoireFiles(workspace)).toEqual([]);
        // At most as many files as a turn may name.
        mocks.readRepertoireIndex.mockReturnValue({
            ...read,
            files: Array.from({ length: 70 }, (_, index) => ({
                ...read.files[0],
                file: { name: `File ${index}`, handle: file, numGames: 1 } as never,
            })),
        });
        expect(await coachRepertoireFiles(workspace)).toHaveLength(64);
    });

    test("open_in_studio finds the repertoire file by its key; an unreadable repertoire is unavailable", async () => {
        const store = createStore();
        store.set(fileWorkspaceAtom, workspace);
        store.set(coachToolHostAtom, {
            listingCache: { cache: new Map(), mutate: vi.fn() } as never,
            navigate: vi.fn(async () => undefined),
        });
        const listed = { name: "Caro", handle: { id: { id: "caro" }, kind: "fileWorkspace" } };
        const read = snapshot([chapter(0, ["e4", "c6"])]);
        mocks.readRepertoireIndex.mockReturnValue({
            ...read,
            files: [{ ...read.files[0], file: { ...listed, numGames: 1 } as never }],
        });
        mocks.openFile.mockResolvedValue("t1");
        // The same file as native code names it: an equal handle, not the same object.
        const ask = (id: string) =>
            answerPersonalTool(
                store,
                {
                    kind: "openInStudio",
                    target: {
                        kind: "repertoireFile",
                        file: {
                            id: { id },
                            kind: "fileWorkspace",
                        } as unknown as FileWorkspaceHandle,
                    },
                },
                new AbortController().signal,
            );
        expect(await ask("caro")).toMatchObject({ kind: "ok" });
        expect(mocks.openFile).toHaveBeenCalledWith(
            expect.objectContaining({ name: "Caro" }),
            expect.any(Function),
            expect.objectContaining({ store }),
        );
        expect(await ask("other")).toEqual({ kind: "error", code: "unknownTarget" });
        mocks.readRepertoireIndex.mockReturnValue(null);
        expect(await ask("caro")).toEqual({ kind: "error", code: "unavailable" });
        expect(mocks.openFile).toHaveBeenCalledTimes(1);
        // The settings go through the same window.
        expect(
            await answerPersonalTool(
                store,
                { kind: "studioSettings", request: { action: "read" } },
                new AbortController().signal,
            ),
        ).toMatchObject({ kind: "ok" });
    });

    test("a new repertoire is created in the Library's root; a taken name creates nothing", async () => {
        const store = createStore();
        store.set(fileWorkspaceAtom, workspace);
        const request: Extract<PersonalToolCall, { kind: "createRepertoire" }> = {
            kind: "createRepertoire",
            name: "Caro-Kann",
            color: "black",
            pgn: '[White "Main"]\n\n1. e4 c6 *\n',
        };
        const ask = () => answerPersonalTool(store, request, new AbortController().signal);
        // Without the app's listing there is nothing to refresh, so nothing is made.
        expect(await ask()).toEqual({ kind: "error", code: "unavailable" });
        expect(mocks.createFile).not.toHaveBeenCalled();

        const listingCache = { cache: new Map(), mutate: vi.fn() } as never;
        store.set(coachToolHostAtom, { listingCache, navigate: vi.fn() });
        mocks.reconcileWorkspaceListing.mockResolvedValue(undefined);
        mocks.createFile.mockResolvedValueOnce(Result.ok({ name: "Caro-Kann" }));
        expect(await ask()).toEqual({ kind: "ok", text: "Caro-Kann" });
        // The Library shows the new file; a refresh that fails leaves the file made.
        expect(mocks.reconcileWorkspaceListing).toHaveBeenCalledWith(workspace, listingCache);
        mocks.reconcileWorkspaceListing.mockRejectedValueOnce(new Error("listing busy"));
        mocks.createFile.mockResolvedValueOnce(Result.ok({ name: "Caro-Kann" }));
        expect(await ask()).toEqual({ kind: "ok", text: "Caro-Kann" });
        expect(mocks.createFile).toHaveBeenCalledWith({
            filename: "Caro-Kann",
            filetype: "repertoire",
            content: { kind: "text", pgn: request.pgn },
            workspace,
            parent: workspace,
            listingCache,
        });
        mocks.createFile.mockResolvedValueOnce(
            // As a command's error reaches the window: its details say the name is taken.
            Result.err(
                Object.assign(new Error("workspace file already exists"), {
                    details: { category: "validation", message: "exists", nameTaken: true },
                }),
            ),
        );
        expect(await ask()).toEqual({ kind: "error", code: "nameTaken" });
        // A refused name made nothing; any other failure may have left the file.
        mocks.createFile.mockResolvedValueOnce(
            Result.err(
                Object.assign(new Error("invalid file name"), {
                    details: {
                        category: "validation",
                        backendCategory: "invalid-input",
                        message: "invalid",
                    },
                }),
            ),
        );
        expect(await ask()).toEqual({ kind: "error", code: "unavailable" });
        // Other refusals of the same broad kind do not promise that nothing was made.
        mocks.createFile.mockResolvedValueOnce(
            Result.err(
                Object.assign(new Error("changed meanwhile"), {
                    details: { category: "validation", backendCategory: "conflict", message: "c" },
                }),
            ),
        );
        expect(await ask()).toEqual({ kind: "error", code: "unconfirmed" });
        mocks.createFile.mockResolvedValueOnce(
            Result.err(
                Object.assign(new Error("created, then its clean-up failed"), {
                    details: { category: "unexpected", message: "cleanup" },
                }),
            ),
        );
        expect(await ask()).toEqual({ kind: "error", code: "unconfirmed" });
        mocks.createFile.mockResolvedValueOnce(
            Result.err(
                Object.assign(new Error("created, then failed"), {
                    details: { category: "applied-despite-error", message: "created" },
                }),
            ),
        );
        expect(await ask()).toEqual({ kind: "error", code: "unconfirmed" });
    });
});

describe("two repertoire files of the same name (f-20261226-06)", () => {
    const WHITE = "White / Sidelines";
    const BLACK = "Black / Sidelines";
    const handleOf = (id: string) =>
        ({ id: { id }, kind: "fileWorkspace" }) as unknown as FileWorkspaceHandle;
    const named = (
        key: string,
        name: string,
        label: string,
        orientation: "white" | "black" = "white",
    ) => ({
        workspaceKey: key,
        label,
        path: label,
        file: { name, handle: handleOf(key), numGames: 1 } as never,
        chapters: [chapter(0, ["e4", "c5", "Nf3"], { orientation })],
        partial: false,
    });
    const files = [
        named("w", "Sidelines", WHITE),
        named("b", "Sidelines", BLACK, "black"),
        named("v", "Vienna", "Vienna"),
    ];
    const atoms = () => {
        const store = createStore();
        store.set(fileWorkspaceAtom, workspace);
        store.set(coachToolHostAtom, {
            listingCache: { cache: new Map(), mutate: vi.fn() } as never,
            navigate: vi.fn(async () => undefined),
        });
        return store;
    };
    const ask = (request: PersonalToolCall) =>
        answerPersonalTool(atoms(), request, new AbortController().signal);
    const practiceOf = async (file?: string) =>
        textOf(await ask({ kind: "practiceResults", days: 30, file }));

    beforeEach(() => {
        mocks.readRepertoireIndex.mockReturnValue({ ...snapshot([]), files });
    });

    test("the overview, the turn's files, links and the look-up name each with its folder", async () => {
        const overview = await buildCoachOverview(workspace);
        if (overview.kind !== "text") throw new Error(overview.kind);
        const lines = withoutCodes(overview.text);
        expect(lines).toContain(`- "${WHITE}": 1 chapter(s)`);
        expect(lines).toContain(`- "${BLACK}": 1 chapter(s)`);
        expect(lines).toContain('- "Vienna": 1 chapter(s)');

        const turn = await coachRepertoireFiles(workspace);
        expect(turn.map(({ name }) => name)).toEqual([WHITE, BLACK, "Vienna"]);

        const code = repertoireMark("b").slice("[[rep:".length, -2);
        expect(await ask({ kind: "repertoireLinks", codes: [code] })).toEqual({
            kind: "repertoireLinks",
            links: [{ code, link: { fileKey: "b", fileName: BLACK, chapter: null } }],
        });

        mocks.repertoireContextWith.mockResolvedValue({ text: "the lines", partial: false });
        const lookup = textOf(
            await ask({ kind: "repertoireLookup", fen: fensAfter(["e4", "c5"])[2] }),
        );
        expect(lookup).toContain(`"${WHITE}": this position`);
        expect(lookup).toContain(`"${BLACK}": this position`);
        expect(lookup).toContain('"Vienna": this position');

        mocks.openFile.mockResolvedValue("t1");
        expect(
            textOf(
                await ask({
                    kind: "openInStudio",
                    target: { kind: "repertoireFile", file: handleOf("b") },
                }),
            ),
        ).toBe(`"${BLACK}" is shown.`);
    });

    test("opponent_preparation's lines and gaps name each with its folder", async () => {
        mocks.getPlayers.mockResolvedValue({ data: [{ id: 42 }] });
        const place = (file: (typeof files)[number]) => ({
            workspaceKey: file.workspaceKey,
            label: file.label,
            file: file.file,
            chapter: 0,
            chapterTitle: { name: "Najdorf" },
            path: [0],
            boardState: "s",
            moves: ["e4"],
            startHalfMoves: 0,
            games: 7,
            lastPlayed: "2025",
            chance: 0.1,
        });
        mocks.runOpponentPreparation.mockResolvedValue({
            kind: "ready",
            files,
            partial: false,
            onlineFailed: false,
            views: {
                otb: {
                    lines: [place(files[0]), place(files[2])],
                    gaps: [{ ...place(files[1]), kind: "uncovered", move: "c5" }],
                    total: 9,
                },
                online: null,
                both: null,
            },
        });
        const text = textOf(
            await ask({
                kind: "opponentPreparation",
                database,
                player: "Doe, Jane",
                opponentColor: "black",
            }),
        );
        expect(text).toContain(`- "${WHITE}", Najdorf`);
        expect(text).toContain('- "Vienna", Najdorf');
        expect(text).toContain(`- "${BLACK}" after 1. e4: c5`);
    });

    test("practice_results answers for the one file asked for", async () => {
        const all = await practiceOf();
        for (const label of [WHITE, BLACK, "Vienna"]) expect(all).toContain(`- "${label}": `);
        mocks.readRepertoireIndex.mockReturnValue({
            ...snapshot([]),
            files: [{ ...files[0], chapters: [], partial: true }, files[1]],
        });
        expect(await practiceOf()).toContain(`- "${WHITE}": could not be read`);
        mocks.readRepertoireIndex.mockReturnValue({ ...snapshot([]), files });

        const white = await practiceOf(WHITE);
        expect(white).toContain(`- "${WHITE}": `);
        expect(white).not.toContain(BLACK);
        expect(mocks.loadPracticeReviews).toHaveBeenLastCalledWith(
            { file: "w", deck: "file" },
            null,
            100,
            "e1",
        );

        // A bare name two files have selects neither; the answer names both.
        mocks.loadPracticeReviews.mockClear();
        expect(await practiceOf("Sidelines")).toBe(
            `Several repertoire files are called "Sidelines": "${WHITE}", "${BLACK}". Ask again with one of these names.`,
        );
        expect(mocks.loadPracticeReviews).not.toHaveBeenCalled();
    });

    test("practice_results takes a bare name that only one repertoire file has", async () => {
        // The other "Sidelines" is no repertoire: the label has the folder, the name is still clear.
        mocks.readRepertoireIndex.mockReturnValue({
            ...snapshot([]),
            files: [files[0], files[2]],
        });
        expect(await practiceOf("Sidelines")).toContain(`- "${WHITE}": `);
        // The file in the Library's root is called by its bare name, also beside a namesake.
        mocks.readRepertoireIndex.mockReturnValue({
            ...snapshot([]),
            files: [named("r", "Sidelines", "Sidelines"), files[0]],
        });
        const root = await practiceOf("Sidelines");
        expect(root).toContain('- "Sidelines": ');
        expect(root).not.toContain(WHITE);
    });
});
