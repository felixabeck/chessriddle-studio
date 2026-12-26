import { Result } from "@badrap/result";
import { createStore } from "jotai";
import { createInstance, type TFunction } from "i18next";
import { beforeEach, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import type { Position } from "@/utils/practicePosition";
import type { CombineReport } from "./combineRepertoireFiles";

const fakes = vi.hoisted(() => ({
    /** Chapters per file id; an Error entry makes the read of that file fail with it. */
    sources: {} as Record<string, string[] | Error>,
    /** File ids whose document is incomplete (over a bound). */
    incomplete: new Set<string>(),
    readsStarted: [] as string[],
    onRead: undefined as (() => void) | undefined,
    createFile: vi.fn(),
    openFile: vi.fn(),
    readiness: vi.fn(),
    readDeck: vi.fn(),
    writeDeck: vi.fn(),
    blocking: vi.fn(),
    notify: vi.fn(),
}));

vi.mock("@/platform/tauri", async (original) => {
    const actual = await original<typeof import("@/platform/tauri")>();
    const { lex: lexPgn } = await import("@/state/tests/lexPgn");
    return { ...actual, tauri: { ...actual.tauri, lexPgn: async (pgn: string) => lexPgn(pgn) } };
});
vi.mock("@/state/repertoireIndex", async (original) => ({
    ...(await original<typeof import("@/state/repertoireIndex")>()),
    // Small bounds, so a test can pass them.
    REPERTOIRE_BOUNDS: { files: 50, games: 5, bytes: 2_000, entries: 300_000 },
}));
// Each source is read as the document of its file: its games at one revision, its colour.
vi.mock("@/state/repertoireDocument", async (original) => {
    const actual = await original<typeof import("@/state/repertoireDocument")>();
    const { parsePGNWithLossReport } = await import("@/utils/chess");
    return {
        ...actual,
        currentRepertoireDocument: async (handle: { id: { id: string } }) => {
            const id = handle.id.id;
            fakes.readsStarted.push(id);
            fakes.onRead?.();
            const chapters = fakes.sources[id];
            if (chapters instanceof Error)
                return {
                    status: "unavailable",
                    error: { category: "unexpected", message: chapters.message },
                };
            const read = [];
            for (const [index, pgn] of (chapters ?? []).entries()) {
                read.push({
                    index,
                    stamp: `${id}-${index}`,
                    parsed: await parsePGNWithLossReport(pgn),
                });
            }
            return actual.buildDocument(`${id}-r`, read, fakes.incomplete.has(id) ? "games" : null);
        },
    };
});
vi.mock("@/utils/files", async (original) => ({
    ...(await original<typeof import("@/utils/files")>()),
    ensureFileWorkspace: async () => ({ id: { id: "workspace" }, kind: "fileWorkspace" }),
    createFile: fakes.createFile,
}));
vi.mock("@/utils/openFile", () => ({ openFile: fakes.openFile }));
vi.mock("@/utils/fileGameWrite", () => ({ firstBlockingTabOfFile: fakes.blocking }));
vi.mock("@/state/practiceStorage", () => ({
    practiceCarryReadiness: fakes.readiness,
    readPracticeDeckPositions: fakes.readDeck,
    createPracticeFileDeck: fakes.writeDeck,
    fileDeckKey: (file: string) => ({ file, deck: "file" }),
    isFileDeckKey: (identity: object) => "deck" in identity,
    sameDeckIdentity: (
        left: { file: string; game?: number; deck?: string },
        right: { file: string; game?: number; deck?: string },
    ) => left.file === right.file && left.game === right.game && left.deck === right.deck,
}));
vi.mock("@mantine/notifications", () => ({ notifications: { show: fakes.notify } }));

const { combineRepertoireFiles, combineReportLines } = await import("./combineRepertoireFiles");

const t = ((key: string, options?: Record<string, unknown>) =>
    options ? `${key} ${JSON.stringify(options)}` : key) as unknown as TFunction;

function repertoire(id: string, name: string): FileMetadata {
    return {
        type: "file",
        handle: { id: { id }, kind: "fileWorkspace" },
        name: `${name}.pgn`,
        numGames: 2,
        metadata: { type: "repertoire", tags: [] },
        lastModified: 1,
    };
}
const white = repertoire("white", "White");
const extra = repertoire("extra", "Extra");
const folder = { id: { id: "folder" }, kind: "fileWorkspace" } as const;
const created = repertoire("combined", "Combined");
const AFTER_E4_E5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";

function run(
    options: { sources?: FileMetadata[]; signal?: AbortSignal; color?: "white" | "black" } = {},
) {
    return combineRepertoireFiles({
        name: "Combined",
        color: options.color ?? "white",
        files: options.sources ?? [white, extra],
        parent: folder,
        listingCache: { mutate: vi.fn() } as never,
        setTabs: vi.fn(),
        t,
        store: createStore(),
        ...(options.signal ? { signal: options.signal } : {}),
    });
}

/** The games the new file was created with. */
function writtenGames(): string[] {
    const { content } = fakes.createFile.mock.calls[0][0];
    expect(content.kind).toBe("games");
    return content.pgns;
}

function reportMessage(): string {
    const call = fakes.notify.mock.calls.find(([shown]) =>
        String(shown.title).includes("Repertoire.Combine.Report.Title"),
    );
    return String(call?.[0].message ?? "");
}

const reviewed = (fen: string, reps: number, at: string): Position => ({
    fen,
    answer: "?",
    card: { reps, last_review: at } as never,
});

beforeEach(() => {
    vi.clearAllMocks();
    fakes.sources = {};
    fakes.incomplete = new Set();
    fakes.readsStarted = [];
    fakes.onRead = undefined;
    fakes.createFile.mockResolvedValue(Result.ok(created));
    fakes.openFile.mockResolvedValue("tab-1");
    fakes.readiness.mockResolvedValue({ writable: true });
    fakes.readDeck.mockResolvedValue([]);
    fakes.writeDeck.mockResolvedValue({ status: "created", epoch: "new-file-epoch" });
    fakes.blocking.mockReturnValue(null);
});

test("the new file's games are the chapters in file order, each with its colour, the first of each file under its name", async () => {
    fakes.sources = {
        white: [
            '[White "Open"]\n\n1. e4 e5 2. Nf3 *',
            `[FEN "${AFTER_E4_E5}"]\n[White "Vienna"]\n\n2. Nc3 Nf6 *`,
        ],
        extra: ['[White "Queen pawn"]\n[Section "Old"]\n\n1. d4 d5 *'],
    };
    const result = await run();
    expect(result).toMatchObject({ status: "opened", tabId: "tab-1" });
    const games = writtenGames();
    expect(games).toHaveLength(3);
    expect(games[0]).toContain('[Section "White"]');
    expect(games[0]).toContain('[Orientation "white"]');
    // The second game of a file has no Section; its start position is kept.
    expect(games[1]).not.toContain("[Section");
    expect(games[1]).toContain(`[FEN "${AFTER_E4_E5}"]`);
    // A source's own Section is replaced by the file's name on its first game.
    expect(games[2]).toContain('[Section "Extra"]');
    expect(games[2]).not.toContain('"Old"');
    expect(games.join("")).not.toContain("RepertoireLayout");
    expect(fakes.createFile).toHaveBeenCalledWith(
        expect.objectContaining({ filename: "Combined", filetype: "repertoire", parent: folder }),
    );
    if (result.status !== "opened") throw new Error("not opened");
    expect(result.combine).toMatchObject({ games: 3, unusable: [], skippedForColor: 0 });
    // The new file's deck is written before its tab opens.
    expect(fakes.writeDeck.mock.invocationCallOrder[0]).toBeLessThan(
        fakes.openFile.mock.invocationCallOrder[0],
    );
});

test("a chapter that cannot be used is left out and named", async () => {
    fakes.sources = {
        white: ['[White "Broken"]\n[FEN "8/8/8/8/8/8/8/8 w - - 0 1"]\n\n*', "1. d4 d5 *"],
    };
    const result = await run({ sources: [white] });
    if (result.status !== "opened") throw new Error("not opened");
    expect(result.combine?.unusable).toEqual(["White › Broken"]);
    expect(writtenGames()).toHaveLength(1);
    expect(reportMessage()).toContain("White › Broken");
});

test("chapters of the other colour are skipped and counted; chapters without a colour take their file's", async () => {
    fakes.sources = {
        white: [
            '[Orientation "black"]\n\n1. e4 c5 *',
            "1. d4 d5 *",
            '[Orientation "white"]\n\n1. c4 *',
        ],
    };
    const result = await run({ sources: [white] });
    if (result.status !== "opened") throw new Error("not opened");
    expect(result.combine).toMatchObject({ games: 2, skippedForColor: 1 });
    const games = writtenGames();
    expect(games.join("")).not.toContain("c5");
    expect(games[0]).toContain('[Orientation "white"]');
});

test("an uncoloured chapter of a black file taken into a black combine is written as black", async () => {
    fakes.sources = {
        white: [
            '[Orientation "black"]\n\n1. e4 c5 *',
            '[Orientation "black"]\n\n1. d4 Nf6 *',
            "1. c4 e5 *",
        ],
    };
    const result = await run({ sources: [white], color: "black" });
    if (result.status !== "opened") throw new Error("not opened");
    expect(result.combine).toMatchObject({ games: 3, skippedForColor: 0 });
    expect(writtenGames()[2]).toContain('[Orientation "black"]');
});

test.each([
    {
        case: "no chapter taken",
        sources: { white: ['[Orientation "black"]\n\n1. e4 c5 *'] },
        message: "Repertoire.Combine.Error.NothingMerged",
    },
    {
        case: "an unreadable source",
        // The backend's own label never reaches the dialog: a plain reason does.
        sources: { white: new Error("disk gone") },
        message: "White: Repertoire.Combine.Error.Unreadable",
    },
])("$case refuses and creates nothing", async ({ sources, message }) => {
    fakes.sources = sources;
    const result = await run({ sources: [white] });
    expect(result).toMatchObject({ status: "refused", stage: "source" });
    expect(result).toMatchObject({ message: expect.stringContaining(message) });
    expect(fakes.createFile).not.toHaveBeenCalled();
    expect(fakes.writeDeck).not.toHaveBeenCalled();
});

test("a source over a bound, or games over the file's bounds, create nothing", async () => {
    fakes.sources = { white: ["1. e4 *"] };
    fakes.incomplete = new Set(["white"]);
    expect(await run({ sources: [white] })).toMatchObject({
        status: "refused",
        message: expect.stringContaining("Repertoire.Import.Error.TooManyGames"),
    });
    fakes.incomplete = new Set();
    // Six games: one over the (test) bound of five.
    fakes.sources = {
        white: ["1. e4 *", "1. d4 *", "1. c4 *"],
        extra: ["1. Nf3 *", "1. b3 *", "1. g3 *"],
    };
    expect(await run()).toMatchObject({
        status: "refused",
        message: expect.stringContaining("Repertoire.Import.Error.TooManyGames"),
    });
    // Over the (test) byte bound.
    fakes.sources = { white: [`{${"x".repeat(2_100)}} 1. e4 *`] };
    expect(await run({ sources: [white] })).toMatchObject({
        status: "refused",
        message: "Repertoire.Import.Error.MaxBytes",
    });
    expect(fakes.createFile).not.toHaveBeenCalled();
});

test("a game the file's scan refuses is named, and nothing stays created", async () => {
    fakes.sources = { white: ["1. e4 *", "1. d4 *"] };
    const { Result: R } = await import("@badrap/result");
    fakes.createFile.mockResolvedValue(
        R.err({
            category: "validation",
            backendCategory: "invalid-input",
            message: "scan",
            pgnBatch: { game: 1, reason: "unclosedComment" },
        } as unknown as Error),
    );
    const result = await run({ sources: [white] });
    expect(result).toMatchObject({
        status: "refused",
        stage: "create",
        message: expect.stringContaining("Files.PgnBatch.UnclosedComment"),
    });
    expect(result).toMatchObject({ message: expect.stringContaining('"number":2') });
    expect(fakes.writeDeck).not.toHaveBeenCalled();
});

const catalogues = import.meta.glob<{ translation: Record<string, string> }>(
    "../../translation/{en-US,de-DE}.json",
    { eager: true, import: "default" },
);

async function catalogueT(locale: "en-US" | "de-DE"): Promise<TFunction> {
    const instance = createInstance();
    await instance.init({
        lng: locale,
        fallbackLng: false,
        keySeparator: false,
        resources: { [locale]: catalogues[`../../translation/${locale}.json`] },
    });
    return instance.t;
}

const REPORT: CombineReport = {
    games: 12,
    unusable: [],
    skippedForColor: 0,
    cardsCarried: 128,
    progressNotCarried: [],
    progressBlocked: false,
};
const IN_TREE = { outside: { color: 0, start: 0, unusable: 0 }, noTree: null };

test("the report reads as plain sentences in English and German, singular and plural", async () => {
    const en = await catalogueT("en-US");
    expect(combineReportLines(en, REPORT, IN_TREE)).toEqual([
        "12 chapters",
        "Practice progress carried for 128 positions.",
        "Your original files are unchanged.",
    ]);
    const one = { ...REPORT, games: 1, cardsCarried: 1 };
    expect(combineReportLines(en, one, IN_TREE)).toEqual([
        "1 chapter",
        "Practice progress carried for 1 position.",
        "Your original files are unchanged.",
    ]);
    // Nothing carried: not mentioned.
    expect(combineReportLines(en, { ...REPORT, cardsCarried: 0 }, IN_TREE)).toEqual([
        "12 chapters",
        "Your original files are unchanged.",
    ]);
    expect(
        combineReportLines(
            en,
            {
                ...REPORT,
                progressBlocked: true,
                progressNotCarried: ["White"],
                skippedForColor: 2,
                unusable: ["White › Vienna"],
            },
            IN_TREE,
        ),
    ).toEqual([
        "12 chapters",
        "No practice progress was carried.",
        "Chapters of the other color skipped: 2",
        "Could not be used (1): White › Vienna",
        "Your original files are unchanged.",
    ]);
    // Some files failed while the deck was written: progress from the others, those named, then
    // what was skipped or could not be used, in that order.
    expect(
        combineReportLines(
            en,
            {
                ...REPORT,
                cardsCarried: 3,
                progressNotCarried: ["Gambits", "QP"],
                skippedForColor: 1,
                unusable: ["Gambits › Scotch"],
            },
            IN_TREE,
        ),
    ).toEqual([
        "12 chapters",
        "Practice progress carried for 3 positions.",
        "Progress not carried from: Gambits, QP",
        "Chapters of the other color skipped: 1",
        "Could not be used (1): Gambits › Scotch",
        "Your original files are unchanged.",
    ]);
    const de = await catalogueT("de-DE");
    expect(combineReportLines(de, REPORT, IN_TREE)).toEqual([
        "12 Kapitel",
        "Der Trainingsstand von 128 Stellungen ist übernommen.",
        "Deine ursprünglichen Dateien sind unverändert.",
    ]);
    expect(combineReportLines(de, one, IN_TREE)).toEqual([
        "1 Kapitel",
        "Der Trainingsstand von 1 Stellung ist übernommen.",
        "Deine ursprünglichen Dateien sind unverändert.",
    ]);
});

test("the report names the chapters outside the new tree, or why there is none", async () => {
    const en = await catalogueT("en-US");
    const lines = (facts: Parameters<typeof combineReportLines>[2]) =>
        combineReportLines(en, { ...REPORT, cardsCarried: 0 }, facts)[1];
    expect(lines({ ...IN_TREE, outside: { color: 0, start: 2, unusable: 0 } })).toBe(
        "2 chapters start from another position and are not part of the tree. They are listed under Chapters.",
    );
    expect(lines({ ...IN_TREE, noTree: "starts" })).toBe(
        "The repertoire has no tree: its chapters start from different positions. They are listed under Chapters.",
    );
    expect(lines({ ...IN_TREE, noTree: "bound" })).toBe(
        "The repertoire is too large to show as one tree. Its chapters are listed under Chapters.",
    );
});

test("chapters that start elsewhere are reported as outside the new file's tree, as a warning", async () => {
    fakes.sources = {
        white: ["1. e4 e5 2. Nf3 *"],
        extra: [`[FEN "${AFTER_E4_E5}"]\n\n2. Nc3 Nf6 *`, `[FEN "${AFTER_E4_E5}"]\n\n2. Bc4 *`],
    };
    expect(await run()).toMatchObject({ status: "opened" });
    expect(reportMessage()).toContain('Repertoire.Import.OutsideStart {"count":2}');
    expect(fakes.notify).toHaveBeenCalledWith(expect.objectContaining({ color: "warning" }));
});

test("a combine whose chapters all join the tree reports nothing about it", async () => {
    fakes.sources = { white: ["1. e4 *"], extra: ["1. d4 *"] };
    expect(await run()).toMatchObject({ status: "opened" });
    expect(reportMessage()).not.toContain("Repertoire.Import.");
    expect(fakes.notify).toHaveBeenCalledWith(expect.objectContaining({ color: "success" }));
});

test("cancel while the sources are read stops before the next file", async () => {
    const controller = new AbortController();
    fakes.sources = { white: ["1. e4 *"], extra: ["1. d4 *"] };
    fakes.onRead = () => controller.abort();
    expect(await run({ signal: controller.signal })).toEqual({ status: "cancelled" });
    // The first file was read; the second never was, and no deck was read.
    expect(fakes.readsStarted).toEqual(["white"]);
    expect(fakes.readDeck).not.toHaveBeenCalled();
    expect(fakes.createFile).not.toHaveBeenCalled();
});

test("cancel before the create creates nothing", async () => {
    const controller = new AbortController();
    fakes.sources = { white: ["1. e4 *"], extra: ["1. d4 *"] };
    fakes.onRead = () => controller.abort();
    expect(await run({ signal: controller.signal })).toEqual({ status: "cancelled" });
    expect(fakes.createFile).not.toHaveBeenCalled();
});

test("a source tab with unsaved work refuses the run before anything is read", async () => {
    fakes.sources = { white: ["1. e4 *"] };
    fakes.blocking.mockImplementation((_tabs, handle) =>
        handle.id.id === "white"
            ? { value: "t", name: "White › Open", uninspectable: false }
            : null,
    );
    const result = await run();
    expect(result).toMatchObject({ status: "refused" });
    expect(result).toMatchObject({ message: expect.stringContaining("White › Open") });
    expect(fakes.readsStarted).toEqual([]);
    expect(fakes.readiness).not.toHaveBeenCalled();
});

test("progress carries from each source's file deck by most recent review", async () => {
    fakes.sources = { white: ["1. e4 e5 2. Nf3 *", "1. d4 d5 *"], extra: ["1. e4 e5 2. Bc4 *"] };
    const { fileWorkspaceKey } = await import("@/utils/pathCapabilities");
    fakes.readDeck.mockImplementation(async ({ file }: { file: string }) =>
        file === fileWorkspaceKey(white.handle)
            ? [reviewed(AFTER_E4_E5, 2, "2026-01-01T00:00:00Z")]
            : [reviewed(AFTER_E4_E5, 5, "2026-02-01T00:00:00Z")],
    );
    const result = await run();
    if (result.status !== "opened") throw new Error("not opened");
    // One read per source file, through its file deck.
    expect(fakes.readDeck.mock.calls.map(([identity]) => identity)).toEqual([
        { file: fileWorkspaceKey(white.handle), deck: "file" },
        { file: fileWorkspaceKey(extra.handle), deck: "file" },
    ]);
    // The new file's deck is created with no source decks.
    const [fileId, mapEpoch, sources, positions] = fakes.writeDeck.mock.calls[0];
    expect([fileId, mapEpoch, sources]).toEqual([fileWorkspaceKey(created.handle), null, []]);
    const carried = (positions as Position[]).find((position) => position.fen === AFTER_E4_E5);
    expect(carried?.card).toMatchObject({ reps: 5 });
    expect(result.combine).toMatchObject({ cardsCarried: 1, progressBlocked: false });
});

test("every source's file deck is read once and its progress carried", async () => {
    fakes.sources = { white: ["1. e4 e5 2. Nf3 *"], extra: ["1. c4 e5 *"] };
    const { fileWorkspaceKey } = await import("@/utils/pathCapabilities");
    fakes.readDeck.mockResolvedValue([reviewed(AFTER_E4_E5, 2, "2026-01-01T00:00:00Z")]);
    const result = await run();
    if (result.status !== "opened") throw new Error("not opened");
    expect(fakes.readiness).toHaveBeenCalledOnce();
    expect(fakes.readDeck.mock.calls.map(([identity]) => identity.file)).toEqual([
        fileWorkspaceKey(white.handle),
        fileWorkspaceKey(extra.handle),
    ]);
    expect(result.combine).toMatchObject({
        cardsCarried: 1,
        progressNotCarried: [],
        progressBlocked: false,
    });
});

test("an untrusted pass carries nothing, reads no deck and says so; the combine proceeds", async () => {
    fakes.sources = { white: ["1. e4 *", "1. d4 *"] };
    fakes.readiness.mockResolvedValue({ writable: false });
    const result = await run({ sources: [white] });
    if (result.status !== "opened") throw new Error("not opened");
    expect(fakes.readDeck).not.toHaveBeenCalled();
    expect(fakes.writeDeck).not.toHaveBeenCalled();
    expect(result.combine?.progressBlocked).toBe(true);
    expect(reportMessage()).toContain("Repertoire.Combine.Report.NoProgress");
});

test("a source whose file deck cannot be read carries nothing", async () => {
    fakes.sources = { white: ["1. e4 e5 2. Nf3 *", "1. d4 d5 *"] };
    fakes.readDeck.mockRejectedValue(new Error("unreadable deck"));
    const result = await run({ sources: [white] });
    expect(result).toMatchObject({
        combine: { cardsCarried: 0, progressNotCarried: ["White"], progressBlocked: false },
    });
    const positions = fakes.writeDeck.mock.calls[0][3] as Position[];
    expect(positions.every((position) => !(position.card as { reps?: number }).reps)).toBe(true);
});

test("a source deck that cannot be read is skipped and named", async () => {
    fakes.sources = { white: ["1. e4 *"], extra: ["1. d4 *"] };
    fakes.readDeck.mockImplementation(async ({ file }: { file: string }) => {
        if (file.includes("extra")) throw new Error("unreadable deck");
        return [];
    });
    const result = await run();
    if (result.status !== "opened") throw new Error("not opened");
    expect(result.combine?.progressNotCarried).toEqual(["Extra"]);
    expect(fakes.writeDeck).toHaveBeenCalledOnce();
});

test("a deck that cannot be written keeps the file, is not retried and is reported", async () => {
    fakes.sources = { white: ["1. e4 *", "1. d4 *"] };
    fakes.writeDeck.mockRejectedValue(new Error("store refused"));
    const result = await run({ sources: [white] });
    expect(result).toMatchObject({ status: "opened" });
    expect(fakes.writeDeck).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ combine: { progressBlocked: true } });
    expect(reportMessage()).toContain("Repertoire.Combine.Report.NoProgress");
});

test("a new file that already has a deck gets no progress written over it, reported as not written", async () => {
    fakes.sources = { white: ["1. e4 *"] };
    fakes.writeDeck.mockResolvedValue({ status: "exists", epoch: "someone-elses" });
    const result = await run({ sources: [white] });
    expect(result).toMatchObject({ status: "opened", combine: { progressBlocked: true } });
    expect(reportMessage()).toContain("Repertoire.Combine.Report.NoProgress");
});

test("a tab that cannot open ends with the created-in-Library notice and the report", async () => {
    fakes.sources = { white: ["1. e4 *", "1. d4 *"] };
    fakes.openFile.mockResolvedValue(null);
    expect(await run({ sources: [white] })).toEqual({
        status: "created-in-library",
        fileName: "Combined.pgn",
    });
    expect(reportMessage()).toContain("Repertoire.Combine.Report.Originals");
});

test("a ticked file without usable games adds nothing and the run goes on", async () => {
    fakes.sources = { white: [], extra: ["1. d4 *"] };
    const result = await run();
    expect(result).toMatchObject({ status: "opened" });
    expect(writtenGames()).toHaveLength(1);
    expect(writtenGames()[0]).toContain("d4");
});
