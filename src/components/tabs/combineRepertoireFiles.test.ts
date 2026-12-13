import { Result } from "@badrap/result";
import { createStore } from "jotai";
import { createInstance, type TFunction } from "i18next";
import { beforeEach, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { lex } from "@/state/tests/lexPgn";
import { parseValidGameTokens } from "@/utils/chess";
import type { Position } from "@/utils/practicePosition";
import type { TreeState } from "@/utils/treeReducer";
import type { CombineReport } from "./combineRepertoireFiles";

const fakes = vi.hoisted(() => ({
    /** Chapters per file id; an Error entry makes the read of that file throw it. */
    sources: {} as Record<string, string[] | Error>,
    readsStarted: [] as string[],
    onRead: undefined as (() => void) | undefined,
    /** The post-naming check refuses a tree that carries names and the tag. */
    refuseNamedTree: false,
    /** The post-naming check refuses a tree whose non-root node carries this comment. */
    refuseNodeComment: undefined as string | undefined,
    sizeChecked: [] as TreeState[],
    createFile: vi.fn(),
    openFile: vi.fn(),
    readiness: vi.fn(),
    readDeck: vi.fn(),
    writeDeck: vi.fn(),
    blocking: vi.fn(),
    notify: vi.fn(),
}));

vi.mock("@/utils/repertoireImport", async (original) => {
    const actual = await original<typeof import("@/utils/repertoireImport")>();
    const { treeIterator } = await import("@/utils/treeReducer");
    return {
        ...actual,
        readRepertoireSource: async (
            source: { kind: "file"; file: { handle: { id: { id: string } } } },
            options: { onGame: (game: TreeState) => string | null },
        ) => {
            const id = source.file.handle.id.id;
            fakes.readsStarted.push(id);
            fakes.onRead?.();
            const chapters = fakes.sources[id];
            if (chapters instanceof Error) throw chapters;
            let read = 0;
            for (const pgn of chapters ?? []) {
                const refusal = options.onGame(parseValidGameTokens(lex(pgn))!);
                if (refusal !== null) {
                    throw new actual.RepertoireImportError(
                        "too-large",
                        "too large",
                        undefined,
                        refusal as never,
                    );
                }
                read += 1;
            }
            if (read === 0) throw new actual.RepertoireImportError("no-usable-games", "none");
            return { read, skipped: 0 };
        },
        // The pipeline's check after names: the merger's own check stays the real one.
        repertoireSizeRefusal: (tree: TreeState) => {
            fakes.sizeChecked.push(tree);
            const named = [...treeIterator(tree.root)].some(({ node }) => node.positionName);
            const marker = fakes.refuseNodeComment;
            if (
                marker !== undefined &&
                [...treeIterator(tree.root)].some(
                    ({ node, position }) => position.length > 0 && node.comment.includes(marker),
                )
            ) {
                return "max-bytes";
            }
            return fakes.refuseNamedTree && named && tree.headers.other?.RepertoireLayout === "tree"
                ? "max-line-bytes"
                : actual.repertoireSizeRefusal(tree);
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

function writtenPgn(): string {
    return fakes.createFile.mock.calls[0][0].content.pgn;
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
    fakes.readsStarted = [];
    fakes.onRead = undefined;
    fakes.refuseNamedTree = false;
    fakes.refuseNodeComment = undefined;
    fakes.sizeChecked = [];
    fakes.createFile.mockResolvedValue(Result.ok(created));
    fakes.openFile.mockResolvedValue("tab-1");
    fakes.readiness.mockResolvedValue({ writable: true });
    fakes.readDeck.mockResolvedValue([]);
    fakes.writeDeck.mockResolvedValue({ status: "created", epoch: "new-file-epoch" });
    fakes.blocking.mockReturnValue(null);
});

test("standard-start chapters merge first; a custom-start chapter listed first still attaches", async () => {
    fakes.sources = {
        white: [
            `[FEN "${AFTER_E4_E5}"]\n[White "Vienna"]\n\n2. Nc3 Nf6 *`,
            '[White "Open"]\n\n1. e4 e5 2. Nf3 *',
        ],
        extra: ['[White "Queen pawn"]\n\n1. d4 d5 *'],
    };
    const result = await run();
    expect(result).toMatchObject({ status: "opened", tabId: "tab-1" });
    const pgn = writtenPgn();
    expect(pgn).not.toContain("[FEN");
    expect(pgn).toContain('[RepertoireLayout "tree"]');
    expect(pgn).toContain("Nc3");
    expect(fakes.createFile).toHaveBeenCalledWith(
        expect.objectContaining({ filename: "Combined", filetype: "repertoire", parent: folder }),
    );
    if (result.status !== "opened") throw new Error("not opened");
    expect(result.combine).toMatchObject({
        chaptersMerged: 3,
        unplaced: [],
        skippedForColor: 0,
        // Open, Vienna, Queen pawn, and the White file's shared 1. e4 e5.
        namesCreated: 4,
    });
    // The new file's deck is written before its tab opens.
    expect(fakes.writeDeck.mock.invocationCallOrder[0]).toBeLessThan(
        fakes.openFile.mock.invocationCallOrder[0],
    );
});

test("a custom-start chapter whose position never occurs is reported as not placed", async () => {
    fakes.sources = {
        white: [`[FEN "${AFTER_E4_E5}"]\n[White "Vienna"]\n\n2. Nc3 *`, "1. d4 d5 *"],
    };
    const result = await run({ sources: [white] });
    if (result.status !== "opened") throw new Error("not opened");
    expect(result.combine?.unplaced).toEqual(["White › Vienna"]);
    // The merge report is the final one: it counts the chapter merged after the others.
    expect(result.report.unplaced).toBe(1);
    expect(reportMessage()).toContain("White › Vienna");
});

test("chapters of the other colour are skipped and counted; chapters without a colour are kept", async () => {
    fakes.sources = {
        white: [
            '[Orientation "black"]\n\n1. e4 c5 *',
            "1. d4 d5 *",
            '[Orientation "white"]\n\n1. c4 *',
        ],
    };
    const result = await run({ sources: [white] });
    if (result.status !== "opened") throw new Error("not opened");
    expect(result.combine).toMatchObject({ chaptersMerged: 2, skippedForColor: 1 });
    expect(writtenPgn()).not.toContain("c5");
});

test.each([
    {
        case: "no chapter merged",
        sources: { white: ['[Orientation "black"]\n\n1. e4 c5 *'] },
        message: "Repertoire.Combine.Error.NothingMerged",
    },
    {
        case: "an unreadable source",
        sources: { white: new Error("disk gone") },
        message: "White: disk gone",
    },
])("$case refuses and creates nothing", async ({ sources, message }) => {
    fakes.sources = sources;
    const result = await run({ sources: [white] });
    expect(result).toMatchObject({ status: "refused", stage: "source" });
    expect(result).toMatchObject({ message: expect.stringContaining(message) });
    expect(fakes.createFile).not.toHaveBeenCalled();
    expect(fakes.writeDeck).not.toHaveBeenCalled();
});

test("a source that changes while it is read, or a bound refusal, creates nothing", async () => {
    const { RepertoireImportError } = await import("@/utils/repertoireImport");
    fakes.sources = { white: new RepertoireImportError("file-changed", "changed") };
    expect(await run({ sources: [white] })).toMatchObject({ status: "refused" });
    fakes.sources = {
        white: new RepertoireImportError("too-large", "big", undefined, "max-nodes"),
    };
    expect(await run({ sources: [white] })).toMatchObject({ status: "refused" });
    expect(fakes.createFile).not.toHaveBeenCalled();
});

test("the size check runs on the tree with its names and tag, and refuses before the create", async () => {
    fakes.sources = { white: ['[White "A"]\n\n1. e4 *', '[White "B"]\n\n1. d4 *'] };
    fakes.refuseNamedTree = true;
    const result = await run({ sources: [white] });
    expect(result).toMatchObject({ status: "refused" });
    expect(result).toMatchObject({ message: expect.stringContaining("MaxLineBytes") });
    expect(fakes.sizeChecked).toHaveLength(1);
    expect(fakes.createFile).not.toHaveBeenCalled();
});

test("chapters only from another start position never become the root: nothing merged", async () => {
    fakes.sources = { white: [`[FEN "${AFTER_E4_E5}"]\n[White "Vienna"]\n\n2. Nc3 *`] };
    const result = await run({ sources: [white] });
    expect(result).toMatchObject({
        status: "refused",
        message: expect.stringContaining("Repertoire.Combine.Error.NothingMerged"),
    });
    expect(fakes.createFile).not.toHaveBeenCalled();
});

test("skipped and unplaced chapters take no part in naming", async () => {
    fakes.sources = {
        white: [
            '[White "Alpha"]\n\n1. e4 e5 2. Nf3 *',
            '[White "Beta"]\n[Orientation "black"]\n\n1. e4 e5 2. Nf3 Nc6 *',
        ],
        extra: [
            '[White "Gamma"]\n\n1. d4 d5 *',
            '[FEN "4k3/8/8/8/8/8/8/4K3 w - - 0 1"]\n[SetUp "1"]\n[White "Delta"]\n\n1. Kd2 *',
        ],
    };
    const result = await run();
    expect(result).toMatchObject({ combine: { namesCreated: 2, unplaced: ["Extra › Delta"] } });
    const pgn = writtenPgn();
    // Each file has one merged chapter: no file name, and each chapter names its first move.
    expect(pgn).toMatch(/e4 \{\[%crname Alpha\]/);
    expect(pgn).toMatch(/d4 \{\[%crname Gamma\]/);
    expect(pgn).not.toContain("crname White");
    expect(pgn).not.toContain("crname Extra");
});

test("names use the file names without their shared prefix; chapter comments leave the root", async () => {
    const left = repertoire("left", "Weiß_Königsgambit");
    const right = repertoire("right", "Weiß_Bird");
    fakes.sources = {
        left: [
            '[White "2...exf4"]\n\n{[%cal Ge2e4] Gambit angenommen} 1. e4 e5 2. f4 exf4 3. Nf3 *',
            '[White "2...d5"]\n\n1. e4 e5 2. f4 d5 *',
        ],
        right: ['[White "Leningrad"]\n\n1. f4 g6 *', '[White "From"]\n\n1. f4 e5 *'],
    };
    const result = await run({ sources: [left, right] });
    expect(result).toMatchObject({ status: "opened" });
    const pgn = writtenPgn();
    expect(pgn).toContain("[%crname Königsgambit]");
    expect(pgn).toContain("[%crname Bird]");
    expect(pgn).not.toContain("Weiß_");
    // The comment before the chapter's first move is on 2...exf4, not before 1. e4.
    expect(pgn).toMatch(/exf4 \{\[%crname 2\.\.\.exf4\] ?Gambit angenommen/);
    expect(pgn).not.toMatch(/\{Gambit angenommen\}\s*1\. e4/);
    // The arrow belongs to the start position and stays on the root.
    expect(pgn).toMatch(/\{\[%cal Ge2e4\]\s*\}\s*1\. e4/);
});

test("the size check sees the chapter comments where they were placed", async () => {
    fakes.sources = {
        white: ['[White "A"]\n\n{REFUSE-ME} 1. e4 e5 *', '[White "B"]\n\n1. d4 *'],
    };
    fakes.refuseNodeComment = "REFUSE-ME";
    const result = await run({ sources: [white] });
    expect(result).toMatchObject({ status: "refused" });
    expect(fakes.createFile).not.toHaveBeenCalled();
});

test("comments of a chapter from another position or without moves stay where they were", async () => {
    const left = repertoire("left", "Rep_Main");
    const right = repertoire("right", "Rep_Side");
    fakes.sources = {
        left: ['[White "Main"]\n\n1. e4 e5 2. Nf3 *', '[White "Empty"]\n\n{nothing to play} *'],
        right: [
            `[FEN "${AFTER_E4_E5}"]\n[White "Vienna"]\n\n{after 1...e5} 2. Nc3 *`,
            '[FEN "4k3/8/8/8/8/8/8/4K3 w - - 0 1"]\n[SetUp "1"]\n[White "Lost"]\n\n1. Kd2 *',
        ],
    };
    const result = await run({ sources: [left, right] });
    // The report names files as they are called, not shortened.
    expect(result).toMatchObject({ combine: { unplaced: ["Rep_Side › Lost"] } });
    const pgn = writtenPgn();
    // A chapter without moves keeps its comment on the root, as before.
    expect(pgn).toMatch(/\{nothing to play\}\s*1\. e4/);
    // A chapter from 1. e4 e5 keeps its comment on the position it was attached to.
    expect(pgn).toMatch(/e5 \{after 1\.\.\.e5\}/);
});

// Every own reply counts in practice (2026-12-02): differing replies of two files both stay, with
// no keep or review mark, and the report is plain counts.
test("combining keeps each file's own reply without a mark and reports plain counts", async () => {
    fakes.sources = {
        // White's 2. Nc3 against 1...c6, with 2. d4 as a side line.
        white: ['[White "Main"]\n\n1. e4 c6 2. Nc3 (2. d4) d5 *'],
        // Extra plays 2. Nf3 there, and 1. d4 at the root.
        extra: ['[White "Special"]\n\n1. e4 c6 2. Nf3 d5 *', '[White "QP"]\n\n1. d4 d5 *'],
    };
    const result = await run();
    expect(result).toMatchObject({ status: "opened", combine: { chaptersMerged: 3 } });
    const pgn = writtenPgn();
    expect(pgn).toMatch(/2\. Nc3/);
    expect(pgn).toMatch(/2\. Nf3/);
    expect(pgn).not.toMatch(/crkeep|crreview/);
    if (result.status !== "opened") throw new Error("not opened");
    expect(reportMessage().split("\n")).toEqual(combineReportLines(t, result.combine!));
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
    chaptersMerged: 12,
    lines: 340,
    unplaced: [],
    skippedForColor: 0,
    namesCreated: 9,
    cardsCarried: 128,
    progressNotCarried: [],
    progressBlocked: false,
};

test("the report reads as plain sentences in English and German, singular and plural", async () => {
    const en = await catalogueT("en-US");
    expect(combineReportLines(en, REPORT)).toEqual([
        "12 chapters · 340 lines · 9 named positions",
        "Practice progress carried for 128 positions.",
        "Your original files are unchanged.",
    ]);
    const one = { ...REPORT, chaptersMerged: 1, lines: 1, namesCreated: 1, cardsCarried: 1 };
    expect(combineReportLines(en, one)).toEqual([
        "1 chapter · 1 line · 1 named position",
        "Practice progress carried for 1 position.",
        "Your original files are unchanged.",
    ]);
    // No names and nothing carried: neither is mentioned.
    expect(combineReportLines(en, { ...REPORT, namesCreated: 0, cardsCarried: 0 })).toEqual([
        "12 chapters · 340 lines",
        "Your original files are unchanged.",
    ]);
    expect(
        combineReportLines(en, {
            ...REPORT,
            progressBlocked: true,
            progressNotCarried: ["White"],
            skippedForColor: 2,
            unplaced: ["White › Vienna"],
        }),
    ).toEqual([
        "12 chapters · 340 lines · 9 named positions",
        "No practice progress was carried.",
        "Chapters of the other color skipped: 2",
        "Not placed (1): White › Vienna",
        "Your original files are unchanged.",
    ]);
    // Some files failed while the deck was written: progress from the others, those named, then
    // what was skipped or not placed, in that order.
    expect(
        combineReportLines(en, {
            ...REPORT,
            cardsCarried: 3,
            progressNotCarried: ["Gambits", "QP"],
            skippedForColor: 1,
            unplaced: ["Gambits › Scotch"],
        }),
    ).toEqual([
        "12 chapters · 340 lines · 9 named positions",
        "Practice progress carried for 3 positions.",
        "Progress not carried from: Gambits, QP",
        "Chapters of the other color skipped: 1",
        "Not placed (1): Gambits › Scotch",
        "Your original files are unchanged.",
    ]);
    const de = await catalogueT("de-DE");
    expect(combineReportLines(de, REPORT)).toEqual([
        "12 Kapitel · 340 Varianten · 9 benannte Stellungen",
        "Der Trainingsstand von 128 Stellungen ist übernommen.",
        "Deine ursprünglichen Dateien sind unverändert.",
    ]);
    expect(combineReportLines(de, one)).toEqual([
        "1 Kapitel · 1 Variante · 1 benannte Stellung",
        "Der Trainingsstand von 1 Stellung ist übernommen.",
        "Deine ursprünglichen Dateien sind unverändert.",
    ]);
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
    expect(writtenPgn()).toContain("d4");
});
