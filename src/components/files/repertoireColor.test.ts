import { getDefaultStore } from "jotai";
import { beforeEach, expect, test, vi } from "vitest";
import type { FileMetadata } from "@/components/files/file";
import { fileWorkspaceAtom } from "@/state/atoms";
import type {
    IndexedRepertoireChapter,
    IndexedRepertoireFile,
    RepertoireSnapshot,
} from "@/state/repertoireIndex";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";

const index = vi.hoisted(() => ({
    refreshRepertoireIndex: vi.fn(async () => undefined),
    readRepertoireIndex: vi.fn((): RepertoireSnapshot | null => null),
}));
vi.mock("@/state/repertoireIndex", async (original) => ({
    ...(await original<typeof import("@/state/repertoireIndex")>()),
    ...index,
}));

const {
    repertoireFileColor,
    repertoireFilesColor,
    repertoireLinesTarget,
    repertoireSharedColor,
    singleTreeChapterOf,
} = await import("./repertoireColor");

const workspace = { id: { id: "workspace" }, kind: "fileWorkspace" } as const;
const file: FileMetadata = {
    type: "file",
    handle: { id: { id: "tree" }, kind: "fileWorkspace" },
    name: "Tree.pgn",
    // Stale on purpose: the index's own count decides.
    numGames: 5,
    metadata: { type: "repertoire", tags: [] },
    lastModified: 1,
};
const headers = { white: "", black: "", event: "" };
const chapter: IndexedRepertoireChapter = { chapter: 0, headers, layout: "tree", nodes: [] };

function indexed(overrides: Partial<IndexedRepertoireFile> = {}): IndexedRepertoireFile {
    return {
        workspaceKey: fileWorkspaceKey(file.handle),
        file: { ...file, numGames: 1 },
        chapters: [chapter],
        partial: false,
        ...overrides,
    };
}

function serve(files: IndexedRepertoireFile[] | null) {
    index.readRepertoireIndex.mockReturnValue(
        files === null ? null : { files, partial: false, partialReason: null },
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    getDefaultStore().set(fileWorkspaceAtom, workspace);
});

test("a fully indexed repertoire with one tagged game is a single tree", async () => {
    serve([indexed()]);
    await expect(singleTreeChapterOf(file)).resolves.toBe(chapter);
    expect(index.refreshRepertoireIndex).toHaveBeenCalledWith(workspace);
});

test.each([
    { case: "the index is not settled", files: null },
    { case: "the file is outside the index", files: [] as IndexedRepertoireFile[] },
    { case: "the file was only partly read", files: [indexed({ partial: true })] },
    {
        case: "the index counted two games",
        files: [indexed({ file: { ...file, numGames: 2 }, chapters: [chapter, chapter] })],
    },
    {
        case: "one game was read of a two-game file",
        files: [indexed({ file: { ...file, numGames: 2 } })],
    },
    {
        case: "the tag reads otherwise",
        files: [indexed({ chapters: [{ ...chapter, layout: "x" }] })],
    },
    {
        case: "the tag is missing",
        files: [indexed({ chapters: [{ chapter: 0, headers, nodes: [] }] })],
    },
])("$case: a chapter repertoire", async ({ files }) => {
    serve(files);
    await expect(singleTreeChapterOf(file)).resolves.toBeNull();
});

test("a game file never asks the index", async () => {
    await expect(
        singleTreeChapterOf({ ...file, metadata: { type: "game", tags: [] } }),
    ).resolves.toBeNull();
    expect(index.refreshRepertoireIndex).not.toHaveBeenCalled();
});

test("the files' colour is the repertoire's: most of their usable coloured chapters (CR-1)", async () => {
    const colored = (orientation: "white" | "black" | undefined, usable = true) => ({
        ...chapter,
        headers: { ...headers, ...(orientation ? { orientation } : {}) },
        ...(usable ? {} : { usable: false }),
    });
    const files = ["a", "b", "c", "d"].map(
        (id): FileMetadata => ({ ...file, handle: { id: { id }, kind: "fileWorkspace" } }),
    );
    const indexedFile = (target: FileMetadata, chapters: IndexedRepertoireChapter[]) =>
        indexed({ workspaceKey: fileWorkspaceKey(target.handle), file: target, chapters });
    // Three black files and one white file: Black.
    serve([
        indexedFile(files[0], [colored("black")]),
        indexedFile(files[1], [colored("black")]),
        indexedFile(files[2], [colored("black"), colored(undefined)]),
        indexedFile(files[3], [colored("white")]),
    ]);
    await expect(repertoireFilesColor(files)).resolves.toBe("black");
    // A file outside the index gives no colour at all.
    serve([]);
    await expect(repertoireFilesColor(files)).resolves.toBeNull();
});

test("a file's colour reads an uncoloured chapter as its tree does; whether a notice shows stays the shared colour", async () => {
    const colored = (orientation: "white" | "black" | undefined, usable = true) => ({
        ...chapter,
        headers: { ...headers, ...(orientation ? { orientation } : {}) },
        ...(usable ? {} : { usable: false }),
    });
    // Three black, one white, one without: the repertoire is Black, its chapters share none.
    serve([
        indexed({
            chapters: [
                colored("black"),
                colored("black"),
                colored("black"),
                colored("white"),
                colored(undefined),
            ],
        }),
    ]);
    await expect(repertoireFileColor(file)).resolves.toBe("black");
    await expect(repertoireSharedColor(file)).resolves.toBeNull();
    // CR-2: two unusable black chapters do not vote; the usable uncoloured one reads White.
    serve([
        indexed({
            chapters: [colored("black", false), colored("black", false), colored(undefined)],
        }),
    ]);
    await expect(repertoireFileColor(file)).resolves.toBe("white");
    // Not in the index: nothing is stamped from a guess.
    serve([]);
    await expect(repertoireFileColor(file)).resolves.toBeNull();
});

test("lines go into the one tree of a single-tree repertoire", async () => {
    serve([indexed()]);
    await expect(repertoireLinesTarget(file)).resolves.toEqual({ kind: "tree" });
});

test("a chapter repertoire offers every game, titled from the chapters the index read", async () => {
    serve([
        indexed({
            file: { ...file, numGames: 3 },
            partial: true,
            chapters: [
                { chapter: 0, headers: { ...headers, white: "Sicilian" }, nodes: [] },
                { chapter: 1, headers: { ...headers, event: "French" }, nodes: [] },
            ],
        }),
    ]);
    await expect(repertoireLinesTarget({ ...file, numGames: 3 })).resolves.toEqual({
        kind: "chapters",
        chapters: [
            { game: 0, title: "Sicilian" },
            { game: 1, title: "French" },
            { game: 2, title: undefined },
        ],
    });
});

test("a repertoire outside the index still offers its games, untitled", async () => {
    serve([]);
    await expect(repertoireLinesTarget({ ...file, numGames: 2 })).resolves.toEqual({
        kind: "chapters",
        chapters: [
            { game: 0, title: undefined },
            { game: 1, title: undefined },
        ],
    });
});
