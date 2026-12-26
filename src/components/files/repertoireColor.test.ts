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

const { repertoireFileColor, repertoireFilesColor, repertoireSharedColor } =
    await import("./repertoireColor");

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
const chapter: IndexedRepertoireChapter = { chapter: 0, headers, nodes: [] };

function indexed(overrides: Partial<IndexedRepertoireFile> = {}): IndexedRepertoireFile {
    return {
        workspaceKey: fileWorkspaceKey(file.handle),
        label: file.name,
        path: file.name,
        file: { ...file, numGames: 1 },
        chapters: [chapter],
        partial: false,
        ...overrides,
    };
}

function serve(files: IndexedRepertoireFile[] | null) {
    index.readRepertoireIndex.mockReturnValue(
        files === null ? null : { files, partial: false, partialReason: null, signature: "read-1" },
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    getDefaultStore().set(fileWorkspaceAtom, workspace);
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
