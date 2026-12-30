import { isTrainingPaused } from "@/utils/trainingPause";
import type { FileWorkspaceHandle, WorkspaceEntry } from "@/bindings";
import { type FileMetadata, workspaceEntryToEntry } from "@/components/files/file";
import { childPath, withLabels } from "@/components/library/fileLabels";
import { tauri } from "@/platform/tauri";
import { hasNotes, scanChapterPositions } from "@/state/chapterScan";
import { repertoireColorOf, type RepertoireColor } from "@/state/repertoireColorRule";
import { getMoveText, getPGN, parsePGN } from "@/utils/chess";
import { chapterLabel, repertoireMark } from "@/utils/coach/repertoireLinks";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import { isUserToMove } from "@/utils/practiceScope";
import {
    defaultTree,
    getBoardState,
    locateBoardState,
    type GameHeaders,
    type TreeNode,
} from "@/utils/treeReducer";

/**
 * Where each position occurs in the user's repertoire files.
 *
 * The index holds no game trees: per repertoire file it keeps the file's `FileMetadata`, per
 * chapter the headers and pre-order nodes needed by opponent preparation, and the position map
 * (`getBoardState` → continuing games and paths) used by Coach. It is built one game at a time
 * through the ordinary file commands and the ordinary PGN parser, and a file is read again only
 * when the native side reports another revision for it. Everything is bounded; whenever a bound
 * is hit or a game cannot be read, the index says that it is only partial and why.
 */

/** How much of the repertoire files one index holds. */
export type RepertoireBounds = { files: number; games: number; bytes: number; entries: number };
export const REPERTOIRE_BOUNDS: RepertoireBounds = {
    files: 50,
    games: 2000,
    bytes: 32 * 1024 * 1024,
    entries: 300_000,
};
/** The bound the native side enforces on the repertoire text of a turn. */
export const MAX_COACH_REPERTOIRE_BYTES = 8 * 1024;
/** Repertoire games that are read again for one question. */
const MAX_CONTEXT_GAMES = 3;
/** Below this much room another game's continuation is not started. */
const MIN_ENTRY_BYTES = 256;
/** Places named without their moves in one look-up, and the share of its text they may take. */
const MAX_OTHER_PLACES = 12;
const OTHER_PLACES_SHARE = 1 / 4;
const ELLIPSIS = " …";
const ENTRY_SEPARATOR = "\n\n";
const LATER_DRAWINGS_LEFT_OUT =
    "(Arrows and square marks of the later moves are left out here; look up a later position to read them.)";

const SHORTENED =
    "(Shortened to fit: the repertoire holds more from this position than is shown here.)";

/** Why a settled repertoire index is incomplete. */
export type RepertoirePartialReason = "listing-failed" | "read-failed" | "bound-reached";

/** Chapter headers retained in the repertoire index. */
export type RepertoireChapterHeaders = Pick<
    GameHeaders,
    "orientation" | "start" | "white" | "black" | "event"
>;

/** One node of an indexed repertoire chapter, stored in pre-order. */
export type RepertoireChapterNode = {
    /** `getBoardState` key of this node's position. */
    boardState: string;
    /** Index of the parent node in `chapter.nodes`, or `-1` for the root. */
    parent: number;
    /** Move played to reach this node, or `null` at the root. */
    san: string | null;
    /** Child-index path from the chapter root. */
    path: number[];
    /** Half-move count of this node, anchored to the chapter's root FEN. */
    halfMoves: number;
    /** Whether this node has at least one child in the chapter tree. */
    hasContinuation: boolean;
    /** The node's position name, absent when it has none. */
    name?: string;
    /** Present when the move that leads here is marked as a mistake (`?`, `??`, `?!`). */
    mistake?: true;
    /** Present when training is paused from the move that leads here on. */
    paused?: true;
    /** Present when the node has a comment, arrows or square marks. */
    notes?: true;
};

/** One indexed chapter of a repertoire file. */
export type IndexedRepertoireChapter = {
    /** Zero-based chapter (game) index within the file. */
    chapter: number;
    /**
     * `false` when saving it would lose content: the repertoire's rules do not use it (O2) and its
     * colour does not vote. Absent means usable.
     */
    usable?: boolean;
    /** Present when its `[Training "paused"]` tag leaves it out of automatic training. */
    trainingPaused?: true;
    headers: RepertoireChapterHeaders;
    nodes: readonly RepertoireChapterNode[];
};

/** One indexed repertoire file exposed to readers. */
export type IndexedRepertoireFile = {
    workspaceKey: string;
    file: FileMetadata;
    /** The file's name, or its path when another Library file has the same name. */
    label: string;
    /**
     * The file's path from the Library's root, by the folder names on disk in every language:
     * stored links name a file by its label or path (`repertoireFilesNamed`).
     */
    path: string;
    chapters: readonly IndexedRepertoireChapter[];
    partial: boolean;
};

/**
 * The files `name` can mean: the one with that label or path, else every file with that bare name.
 * A stored name may be older than the labels, or than a namesake that came or went since.
 */
export function repertoireFilesNamed(
    files: readonly IndexedRepertoireFile[],
    name: string,
): readonly IndexedRepertoireFile[] {
    const exact = files.find(({ label, path }) => label === name || path === name);
    return exact ? [exact] : files.filter(({ file }) => file.name === name);
}

const indexedColors = new WeakMap<readonly IndexedRepertoireChapter[], RepertoireColor>();

/**
 * The repertoire's colour by the document's rule (O2) over the file's indexed chapters, so a
 * chapter without its own `Orientation` reads as the repertoire's colour, as in the tree.
 */
export function indexedRepertoireColor(
    file: Pick<IndexedRepertoireFile, "chapters">,
): RepertoireColor {
    const known = indexedColors.get(file.chapters);
    if (known) return known;
    const color = repertoireColorOf(
        file.chapters.map((chapter) => ({
            usable: chapter.usable !== false,
            ownColor: chapter.headers.orientation ?? undefined,
        })),
    );
    indexedColors.set(file.chapters, color);
    return color;
}

/** A chapter's colour: its own, else its file's. */
export function indexedChapterColor(
    chapter: IndexedRepertoireChapter,
    file: Pick<IndexedRepertoireFile, "chapters">,
): RepertoireColor {
    return chapter.headers.orientation ?? indexedRepertoireColor(file);
}

/** Per node of a chapter whether it, or a move above it, is one `starts` names. */
export function onLineFrom(
    nodes: readonly RepertoireChapterNode[],
    starts: (node: RepertoireChapterNode, parent: RepertoireChapterNode) => boolean,
): boolean[] {
    const result: boolean[] = [];
    for (const node of nodes) {
        const parent = nodes[node.parent];
        result.push(parent !== undefined && (result[node.parent] || starts(node, parent)));
    }
    return result;
}

/** Per node of a chapter whether its training is paused, by its own mark or one above it. */
export function onPausedLine(nodes: readonly RepertoireChapterNode[]): boolean[] {
    return onLineFrom(nodes, (node) => node.paused === true);
}

/**
 * Per node of a chapter whether it lies on a "why not" line: a move of the user's own side marked
 * as a mistake, or anything below one. No such move is a move of the repertoire.
 */
export function onOwnMistakeLine(
    nodes: readonly RepertoireChapterNode[],
    userColor: RepertoireColor,
): boolean[] {
    return onLineFrom(
        nodes,
        (node, parent) => node.mistake === true && isUserToMove(parent.halfMoves, userColor),
    );
}

/**
 * The file without its paused chapters, for training and preparation; `null` when none is left.
 * Its colour stays the whole file's, so pausing a chapter never turns the others' colour.
 */
export function withoutPausedChapters(file: IndexedRepertoireFile): IndexedRepertoireFile | null {
    if (file.chapters.length === 0) return null;
    if (!file.chapters.some((chapter) => chapter.trainingPaused)) return file;
    const chapters = file.chapters.filter((chapter) => !chapter.trainingPaused);
    if (chapters.length === 0) return null;
    indexedColors.set(chapters, indexedRepertoireColor(file));
    return { ...file, chapters };
}

/** Settled view of the workspace's repertoire index. */
export type RepertoireSnapshot = {
    files: readonly IndexedRepertoireFile[];
    partial: boolean;
    partialReason: RepertoirePartialReason | null;
    /**
     * Names what the files held when they were read, paused chapters included: two snapshots with
     * the same signature hold the same chapters. `null` when a file's revision could not be told.
     */
    signature: string | null;
};

/** Whether the snapshot holds no readable chapter although files may exist. */
export function repertoireUnreadable(snapshot: RepertoireSnapshot | null): boolean {
    return (
        snapshot === null ||
        snapshot.partialReason === "listing-failed" ||
        (snapshot.partial && snapshot.files.every((file) => file.chapters.length === 0))
    );
}

type Occurrence = { game: number; path: number[] };

/** A place in an indexed file that a look-up reads again. */
type FoundPlace = { file: IndexedFile; occurrence: Occurrence };

type IndexedFile = {
    handle: FileWorkspaceHandle;
    name: string;
    metadata: FileMetadata;
    /**
     * The file's native revision when it was read: a change means "read again". `null` when the
     * revision could not be told; such a file is read again at every refresh.
     */
    revision: string | null;
    positions: Map<string, Occurrence[]>;
    chapters: IndexedRepertoireChapter[];
    games: number;
    bytes: number;
    entries: number;
    partial: boolean;
    readFailed: boolean;
    boundReached: boolean;
};

type FileNames = Pick<IndexedRepertoireFile, "label" | "path">;

type IndexState = {
    workspace: string;
    files: Map<string, IndexedFile>;
    /** Each listed repertoire file's label and path by its key; a kept file can get others. */
    names: Map<string, FileNames>;
    /** A bound cut the list of files, or a file is only partly indexed. */
    partial: boolean;
    /** Why `partial` is true, or `null` when the index is complete. */
    partialReason: RepertoirePartialReason | null;
    /** The refresh that runs now, if any. */
    refreshing: Promise<void> | null;
};

let state: IndexState | null = null;

const encoder = new TextEncoder();

type ListedFile = { entry: WorkspaceEntry; name: string; path: string };

function listedFiles(entries: readonly WorkspaceEntry[], parent = ""): ListedFile[] {
    return entries.flatMap((entry) => {
        const path = childPath(parent, entry.name);
        return entry.kind === "directory"
            ? listedFiles(entry.children, path)
            : [{ entry, name: entry.name, path }];
    });
}

/**
 * The listing's repertoire files, labelled among all its files as in the Library's pickers, but by
 * the folder names on disk (see `IndexedRepertoireFile.path`).
 */
function repertoireFiles(entries: readonly WorkspaceEntry[]): (ListedFile & FileNames)[] {
    return withLabels(listedFiles(entries)).filter(
        ({ entry }) => entry.metadata?.type === "repertoire",
    );
}

/**
 * The native revision of a repertoire file. It follows the file's size and its timestamps below
 * a second, so an edit right after another one is not mistaken for no change.
 */
async function revisionOf(entry: WorkspaceEntry): Promise<string | null> {
    try {
        return await tauri.fileRevision(entry.handle);
    } catch {
        return null;
    }
}

type Budget = { games: number; bytes: number; entries: number };

function fileMetadataOf(entry: WorkspaceEntry, numGames?: number): FileMetadata {
    const converted = workspaceEntryToEntry({
        ...entry,
        gameCount: numGames ?? entry.gameCount ?? 0,
        metadata: entry.metadata ?? { type: "repertoire", tags: [] },
    });
    if (converted.type !== "file") {
        throw new Error("Expected file metadata for repertoire entry");
    }
    return converted;
}

async function indexFile(
    entry: WorkspaceEntry,
    revision: string | null,
    budget: Budget,
    isCurrent: () => boolean,
): Promise<IndexedFile> {
    const listingUnreadable = entry.gameCount === null || entry.readError !== null;
    const file: IndexedFile = {
        handle: entry.handle,
        name: entry.name,
        metadata: fileMetadataOf(entry),
        revision,
        positions: new Map(),
        chapters: [],
        games: 0,
        bytes: 0,
        entries: 0,
        // A file the listing could not read or count is not an empty repertoire.
        partial: listingUnreadable,
        readFailed: listingUnreadable,
        boundReached: false,
    };
    if (listingUnreadable) return file;

    let count: number;
    try {
        count = await tauri.countPgnGames(entry.handle);
    } catch {
        file.partial = true;
        file.readFailed = true;
        return file;
    }
    if (!isCurrent()) {
        file.partial = true;
        return file;
    }
    file.metadata = fileMetadataOf(entry, count);

    let expectedRevision: string | null = revision;
    for (let game = 0; game < count; game++) {
        if (!isCurrent()) {
            file.partial = true;
            break;
        }
        if (budget.games === 0 || budget.bytes <= 0 || budget.entries <= 0) {
            file.partial = true;
            file.boundReached = true;
            break;
        }
        budget.games--;
        file.games++;
        try {
            const {
                pgn,
                present,
                omission,
                revision: gameRevision,
            } = await tauri.readGame(entry.handle, game);
            if (!isCurrent()) {
                file.partial = true;
                break;
            }
            if (expectedRevision === null) {
                expectedRevision = gameRevision;
            } else if (gameRevision !== expectedRevision) {
                // File changed mid-read: stop so chapters from two revisions are not mixed.
                file.partial = true;
                file.readFailed = true;
                break;
            }
            const bytes = encoder.encode(pgn).length;
            // A game the native side left out cannot be read.
            if (!present || omission) {
                file.partial = true;
                file.readFailed = true;
                continue;
            }
            // A game larger than what is left of the byte budget is skipped; smaller ones after
            // it can still fit.
            if (bytes > budget.bytes) {
                file.partial = true;
                file.boundReached = true;
                continue;
            }
            budget.bytes -= bytes;
            file.bytes += bytes;
            const chapterNodes: RepertoireChapterNode[] = [];
            const ancestors: number[] = [];
            let remaining = budget.entries;
            let hitEntriesBound = false;
            const scanResult = await scanChapterPositions(pgn, (occurrence) => {
                if (remaining === 0) {
                    hitEntriesBound = true;
                    return false;
                }
                remaining--;
                const nodeIndex = chapterNodes.length;
                const parent =
                    occurrence.path.length === 0 ? -1 : ancestors[occurrence.path.length - 1];
                ancestors[occurrence.path.length] = nodeIndex;
                chapterNodes.push({
                    boardState: occurrence.boardState,
                    parent,
                    san: occurrence.san,
                    path: occurrence.path,
                    halfMoves: occurrence.halfMoves,
                    hasContinuation: occurrence.hasContinuation,
                    ...(occurrence.positionName !== undefined
                        ? { name: occurrence.positionName }
                        : {}),
                    ...(occurrence.mistake ? { mistake: true as const } : {}),
                    ...(occurrence.paused ? { paused: true as const } : {}),
                    ...(occurrence.notes ? { notes: true as const } : {}),
                });
                return true;
            });
            // A chapter whose start position cannot be set up as a legal position is left out
            // alone so one malformed FEN never poisons a batch statistics request.
            if (!scanResult.validStart) {
                file.partial = true;
                file.readFailed = true;
                continue;
            }
            if (hitEntriesBound) {
                file.partial = true;
                file.boundReached = true;
            }
            budget.entries -= chapterNodes.length;
            file.entries += chapterNodes.length;
            for (const node of chapterNodes) {
                // Coach only asks for positions where the repertoire plays on; leaf nodes stay in
                // `file.chapters` for preparation matching and still count toward `entries`.
                if (!node.hasContinuation) continue;
                const occurrences = file.positions.get(node.boardState);
                if (occurrences) occurrences.push({ game, path: node.path });
                else file.positions.set(node.boardState, [{ game, path: node.path }]);
            }
            file.chapters.push({
                chapter: game,
                ...(scanResult.lossy ? { usable: false } : {}),
                ...(isTrainingPaused(scanResult.headers) ? { trainingPaused: true as const } : {}),
                headers: {
                    orientation: scanResult.headers.orientation,
                    start: scanResult.headers.start,
                    white: scanResult.headers.white,
                    black: scanResult.headers.black,
                    event: scanResult.headers.event,
                },
                nodes: chapterNodes,
            });
        } catch {
            // A game that cannot be read or parsed is left out; the rest stays usable.
            file.partial = true;
            file.readFailed = true;
        }
    }
    return file;
}

async function refresh(
    target: IndexState,
    workspace: FileWorkspaceHandle,
    bounds: RepertoireBounds,
): Promise<void> {
    const listing = await tauri.listFileWorkspace(workspace);
    if (state !== target) return;
    const listed = repertoireFiles(listing.entries);
    // Set before any file is read: a question asked during the build names the files already read.
    target.names = new Map(
        listed.map(({ entry, label, path }) => [fileWorkspaceKey(entry.handle), { label, path }]),
    );
    const entries = listed.slice(0, bounds.files).map(({ entry }) => entry);
    let boundReached = listed.length > entries.length;
    let readFailed = listing.unread.length > 0;
    let partial = boundReached || readFailed;
    const indexed = new Map<string, IndexedFile>();
    const orderedFiles = () => {
        const ordered = new Map<string, IndexedFile>();
        for (const entry of entries) {
            const key = fileWorkspaceKey(entry.handle);
            const file = indexed.get(key);
            if (file) ordered.set(key, file);
        }
        return ordered;
    };
    const budget: Budget = { games: bounds.games, bytes: bounds.bytes, entries: bounds.entries };
    const stale: { entry: WorkspaceEntry; revision: string | null }[] = [];
    for (const entry of entries) {
        const revision = await revisionOf(entry);
        if (state !== target) return;
        const known = target.files.get(fileWorkspaceKey(entry.handle));
        // A file indexed in full under the same revision is kept; its share of the budget stays
        // spent.
        if (known && revision !== null && known.revision === revision && !known.partial) {
            indexed.set(fileWorkspaceKey(entry.handle), known);
            budget.games -= known.games;
            budget.bytes -= known.bytes;
            budget.entries -= known.entries;
        } else {
            stale.push({ entry, revision });
        }
    }
    budget.games = Math.max(0, budget.games);
    budget.entries = Math.max(0, budget.entries);
    for (const { entry, revision } of stale) {
        const file = await indexFile(entry, revision, budget, () => state === target);
        if (state !== target) return;
        indexed.set(fileWorkspaceKey(entry.handle), file);
        // Published file by file in listing order, so a question asked during the build uses what
        // is there without scrambling file order.
        target.files = orderedFiles();
    }
    const next = orderedFiles();
    for (const file of next.values()) {
        partial ||= file.partial;
        readFailed ||= file.readFailed;
        boundReached ||= file.boundReached;
    }
    target.files = next;
    target.partial = partial;
    target.partialReason = readFailed ? "read-failed" : boundReached ? "bound-reached" : null;
}

/**
 * Brings the index up to date with the workspace's repertoire files. Calls for the same workspace
 * share the refresh that runs; another workspace starts a new index and the old one is dropped.
 * The promise never rejects: a failed refresh leaves the index partial. `bounds` is what the index
 * may hold; tests pass small ones.
 */
export function refreshRepertoireIndex(
    workspace: FileWorkspaceHandle | null,
    bounds: RepertoireBounds = REPERTOIRE_BOUNDS,
): Promise<void> {
    if (workspace === null) {
        state = null;
        return Promise.resolve();
    }
    const key = fileWorkspaceKey(workspace);
    if (state?.workspace !== key) {
        state = {
            workspace: key,
            files: new Map(),
            names: new Map(),
            partial: true,
            partialReason: null,
            refreshing: null,
        };
    }
    const target = state;
    target.refreshing ??= refresh(target, workspace, bounds)
        .catch(() => {
            target.partial = true;
            target.partialReason = "listing-failed";
        })
        .finally(() => {
            target.refreshing = null;
        });
    return target.refreshing;
}

/**
 * As `refreshRepertoireIndex`, for a caller that must see a file written just now: a refresh that
 * already runs may have read the file before the write, so it is waited for and one more follows.
 * Settles once no refresh of the workspace runs, or once another workspace is indexed.
 */
export async function rereadRepertoireIndex(workspace: FileWorkspaceHandle): Promise<void> {
    const key = fileWorkspaceKey(workspace);
    const running = state?.workspace === key ? state : null;
    if (running?.refreshing) {
        await running.refreshing;
        if (state !== running) return;
    }
    await refreshRepertoireIndex(workspace);
    while (state?.workspace === key && state.refreshing) await state.refreshing;
}

/** How an indexed file is named. */
function namesOf({ names }: IndexState, { handle, name }: IndexedFile): FileNames {
    return names.get(fileWorkspaceKey(handle)) ?? { label: name, path: name };
}

/** `RepertoireSnapshot.signature` of the indexed files, in listing order. */
function signatureOf({ files, names }: IndexState): string | null {
    const parts: unknown[] = [];
    for (const [key, file] of files) {
        if (file.revision === null) return null;
        // A game that could not be read before may be readable under the same revision.
        parts.push([key, names.get(key)?.label, file.revision, file.partial, file.chapters.length]);
    }
    return JSON.stringify(parts);
}

/**
 * Settled snapshot of the indexed repertoire files for `workspace`: each file's `FileMetadata`
 * and workspace key, its indexed chapters and nodes, whether the index is partial and why, and the
 * signature of what was read.
 * Returns `null` when no workspace is given, another workspace is indexed, or a refresh is still
 * running.
 */
export function readRepertoireIndex(
    workspace: FileWorkspaceHandle | null,
): RepertoireSnapshot | null {
    if (workspace === null) return null;
    const index = state;
    if (!index || index.workspace !== fileWorkspaceKey(workspace) || index.refreshing !== null) {
        return null;
    }
    const files: IndexedRepertoireFile[] = [];
    for (const [workspaceKey, file] of index.files) {
        files.push({
            workspaceKey,
            file: file.metadata,
            ...namesOf(index, file),
            chapters: file.chapters,
            partial: file.partial,
        });
    }
    return {
        files,
        partial: index.partial,
        partialReason: index.partialReason,
        signature: signatureOf(index),
    };
}

/** `text` within `bytes` of UTF-8, cut at a space and marked when it did not fit. */
function cut(text: string, bytes: number): string {
    if (encoder.encode(text).length <= bytes) return text;
    const room = bytes - encoder.encode(ELLIPSIS).length;
    let end = Math.min(text.length, room);
    while (end > 0 && encoder.encode(text.slice(0, end)).length > room) end = Math.floor(end * 0.9);
    const boundary = text.lastIndexOf(" ", end);
    return `${text.slice(0, boundary > 0 ? boundary : end)}${ELLIPSIS}`;
}

/**
 * What a repertoire game plays below `node`, as movetext with comments and variations, and with the
 * moves' arrows and square marks (`[%cal]`, `[%csl]`) when `drawings` is set. The node becomes the
 * root of what is written, so move numbers continue from the game's own count.
 */
function continuationText(node: TreeNode, drawings: boolean): string {
    const root: TreeNode = {
        ...defaultTree(node.fen).root,
        fen: node.fen,
        halfMoves: node.halfMoves,
        children: node.children,
    };
    return (
        getPGN(root, {
            headers: null,
            glyphs: true,
            comments: true,
            variations: true,
            extraMarkups: false,
            // The Coach reads this: its own comments as plain prose, apart from the player's.
            coachMarks: "readable",
            drawings,
        })
            // The position is in the turn's context already: its header lines are left out.
            .replace(/^(?:\[[^\n]*\]\n)*/, "")
            .replace(/ {2,}/g, " ")
            .trim()
    );
}

/**
 * What the node itself carries: its comments, arrows and square marks, as a PGN comment. They belong
 * to the position, not to a move below it. Empty without any.
 */
function notesText(node: TreeNode): string {
    return getMoveText(
        {
            ...defaultTree(node.fen).root,
            startingComment: node.startingComment,
            comment: node.comment,
            coachComment: node.coachComment,
            shapes: node.shapes,
        },
        {
            glyphs: false,
            comments: true,
            extraMarkups: false,
            coachMarks: "readable",
            drawings: true,
        },
    ).trim();
}

/** The line that tells a position's own notes, led by a line break; empty without notes. */
function notesLine(notes: string): string {
    return notes === "" ? "" : `\nNotes at this position: ${notes}`;
}

export type RepertoireContext = {
    /**
     * What the repertoire plays from the position, as text; `null` if it does not occur. A text
     * that leaves some of it out says so itself.
     */
    text: string | null;
    /** The repertoire was only partly read, so "not found" is not "not in the repertoire". */
    partial: boolean;
};

/** How much of the repertoire one look-up reads. */
export type RepertoireContextOptions = {
    /** Repertoire games read again for the position. */
    maxGames: number;
    /** UTF-8 bytes of the text. */
    budget: number;
    /** Only chapters played with this colour (the chapter's board orientation). */
    color?: "white" | "black";
    /** Also name where a line of the repertoire ends at the position. */
    lineEnds?: boolean;
};

const BOARD_TURN_CONTEXT: RepertoireContextOptions = {
    maxGames: MAX_CONTEXT_GAMES,
    budget: MAX_COACH_REPERTOIRE_BYTES,
};

/**
 * How a place is named to the Coach: the file, the chapter and the code that links there. Without
 * `path`, when the index does not tell where the place is, it has no code.
 */
function placeHeading(
    index: IndexState,
    file: IndexedFile,
    chapter: IndexedRepertoireChapter,
    path: readonly number[] | null,
): string {
    const nodeIndex = path ? nodeIndexAt(chapter, path) : -1;
    const mark =
        nodeIndex < 0
            ? ""
            : ` ${repertoireMark(fileWorkspaceKey(file.handle), chapter, nodeIndex)}`;
    return `Repertoire file "${namesOf(index, file).label}", chapter "${chapterLabel(chapter)}"${mark}`;
}

/**
 * What the user's repertoire plays from `fen`: for up to `maxGames` games in which the position
 * occurs (only chapters of `color`, when given), the position's own comment, arrows and square marks
 * and the continuation below it as PGN with the file's label, within `budget` bytes. A place whose
 * line ends, or whose moves another game of the file already plays, is told by its own notes, up to
 * `maxGames` too; with `lineEnds` a line's end is also told without notes. When the arrows below the
 * position do not fit, they are left out and the text says so. Every place comes with the code that
 * links to it; chapters that hold the position but are not told, because they only repeat another or
 * are over `maxGames`, are named on one line. What `maxGames` or `budget` leaves out makes the text
 * say that it was shortened; `partial` stays for what could not be read.
 * The games are read again now, so the text is what the files hold at this moment. The promise
 * never rejects.
 */
export async function repertoireContextWith(
    fen: string,
    options: RepertoireContextOptions,
): Promise<RepertoireContext> {
    const index = state;
    if (!index) return { text: null, partial: false };
    let partial = index.partial || index.refreshing !== null;
    const position = getBoardState(fen);
    // A chapter without its own colour has its repertoire's (O2), as everywhere else.
    const colorOfGame = (file: IndexedFile, game: number) =>
        file.chapters.find((chapter) => chapter.chapter === game)?.headers.orientation ??
        indexedRepertoireColor(file);
    const ofColor = (file: IndexedFile, game: number) =>
        options.color === undefined || colorOfGame(file, game) === options.color;
    const heading = (file: IndexedFile, game: number, path: readonly number[] | null) => {
        const chapter = file.chapters.find((item) => item.chapter === game);
        return chapter
            ? placeHeading(index, file, chapter, path)
            : `Repertoire file "${namesOf(index, file).label}"`;
    };
    const games: FoundPlace[] = [];
    // Places told by their own notes only: a line ends there, or its moves are told already.
    const noted: (FoundPlace & { lineEnds: boolean })[] = [];
    // Each chapter's first place that goes on, for the chapters nothing else tells.
    const held: FoundPlace[] = [];
    const ends: string[] = [];
    for (const file of index.files.values()) {
        // The games that hold the position and go on from it (no "line ends here" for them).
        const seen = new Set<number>();
        const read = new Set<number>();
        // Per colour, the board states the games taken so far play below this position: a game
        // that adds none repeats them and is not read (f-20261212-07, O12). A game reaching the
        // position twice is judged at each place until one adds something.
        const taken = new Map<RepertoireColor, Set<string>>();
        for (const occurrence of file.positions.get(position) ?? []) {
            if (read.has(occurrence.game) || !ofColor(file, occurrence.game)) continue;
            seen.add(occurrence.game);
            const chapter = file.chapters.find((item) => item.chapter === occurrence.game);
            const below = chapter ? statesBelow(chapter, occurrence.path) : null;
            // No indexed node below (a bound stopped the chapter's nodes): nothing to compare.
            if (below && below.length > 0) {
                const color = colorOfGame(file, occurrence.game);
                const states = taken.get(color) ?? new Set<string>();
                taken.set(color, states);
                if (below.every((state) => states.has(state))) continue;
                for (const state of below) states.add(state);
            }
            read.add(occurrence.game);
            games.push({ file, occurrence });
        }
        for (const chapter of file.chapters) {
            if (!ofColor(file, chapter.chapter)) continue;
            let bareEnd: readonly number[] | null = null;
            const first = file.positions
                .get(position)
                ?.find((occurrence) => occurrence.game === chapter.chapter);
            if (first) held.push({ file, occurrence: first });
            for (const node of chapter.nodes) {
                if (node.boardState !== position) continue;
                if (node.notes) {
                    noted.push({
                        file,
                        occurrence: { game: chapter.chapter, path: node.path },
                        lineEnds: !node.hasContinuation,
                    });
                } else if (!node.hasContinuation) {
                    bareEnd ??= node.path;
                }
            }
            if (options.lineEnds && bareEnd && !seen.has(chapter.chapter)) {
                ends.push(`${heading(file, chapter.chapter, bareEnd)}: the line ends here.`);
            }
        }
    }
    const written = games.slice(0, options.maxGames);
    // The notes of a place written out lead its entry.
    const notedOnly = noted.filter(
        ({ file, occurrence }) =>
            !written.some(
                (place) =>
                    place.file === file &&
                    place.occurrence.game === occurrence.game &&
                    samePath(place.occurrence.path, occurrence.path),
            ),
    );

    /**
     * The place as its game holds it now, or `null` when it cannot be read or is gone. Its `path` is
     * `null` when the changed game has it elsewhere: the index cannot name that place.
     */
    const readPlace = async (
        { file, occurrence }: FoundPlace,
        accept: (node: TreeNode) => boolean,
    ): Promise<{ node: TreeNode; path: readonly number[] | null } | null> => {
        try {
            const { pgn, present, omission } = await tauri.readGame(file.handle, occurrence.game);
            // The game is gone or was left out since it was indexed: not "the repertoire plays
            // nothing here".
            if (!present || omission) {
                partial = true;
                return null;
            }
            const tree = await parsePGN(pgn);
            // The game may have changed since it was indexed: the position where it goes on.
            const found = locateBoardState(tree.root, occurrence.path, position, accept);
            if (!found) return null;
            const path = samePath(occurrence.path, found.position) ? occurrence.path : null;
            return { node: found.node, path };
        } catch {
            partial = true;
            return null;
        }
    };

    /** Bytes of an entry with the blank line that follows it. */
    const size = (text: string) => encoder.encode(text).length + ENTRY_SEPARATOR.length;
    const entries: { plain: string; drawn: string }[] = [];
    // Per file the notes told so far: a chapter that only repeats them is not told again.
    const told = new Set<string>();
    // Chapters not to name at the end: already told with their code, or not where the index has them.
    const accounted = new Set<string>();
    const chapterKey = ({ file, occurrence }: FoundPlace) =>
        `${fileWorkspaceKey(file.handle)}\0${occurrence.game}`;
    const noteKey = (file: IndexedFile, notes: string) =>
        `${fileWorkspaceKey(file.handle)}\0${notes}`;
    for (const place of written) {
        const read = await readPlace(place, (found) => found.children.length > 0);
        accounted.add(chapterKey(place));
        if (!read) continue;
        const { node, path } = read;
        const notes = notesText(node);
        told.add(noteKey(place.file, notes));
        const head = `${heading(place.file, place.occurrence.game, path)}:${notesLine(notes)}\n`;
        const drawn = `${head}${continuationText(node, true)}`;
        const plain = `${head}${LATER_DRAWINGS_LEFT_OUT}\n${continuationText(node, false)}`;
        // Without arrows, or with so few that saying they are missing takes as much room, they stay.
        entries.push({ drawn, plain: size(drawn) <= size(plain) ? drawn : plain });
    }
    const atPosition: string[] = [];
    for (const place of notedOnly.slice(0, options.maxGames)) {
        const read = await readPlace(
            place,
            (found) => hasNotes(found) && (found.children.length === 0) === place.lineEnds,
        );
        if (!read?.path) accounted.add(chapterKey(place));
        if (!read) continue;
        const notes = notesText(read.node);
        const key = noteKey(place.file, notes);
        if (told.has(key) && !place.lineEnds) continue;
        told.add(key);
        accounted.add(chapterKey(place));
        atPosition.push(
            `${heading(place.file, place.occurrence.game, read.path)}: ${
                place.lineEnds ? "the line ends here." : "this chapter reaches the position too."
            }${notesLine(notes)}`,
        );
    }
    atPosition.push(...ends);

    const others = otherPlaces(
        index,
        held.filter((place) => !accounted.has(chapterKey(place))),
        options.budget * OTHER_PLACES_SHARE,
    );
    const sum = (texts: string[]) => texts.reduce((total, text) => total + size(text), 0);
    const available = options.budget - (others ? size(others) : 0);
    const shortened =
        games.length > written.length ||
        notedOnly.length > options.maxGames ||
        sum(entries.map((entry) => entry.plain)) + sum(atPosition) > available;
    const total = available - (shortened ? size(SHORTENED) : 0);
    // What stands at the position itself keeps its room before the moves below it, up to half.
    const reserved = Math.min(sum(atPosition), Math.floor(total / 2));
    // Every game's moves and comments, and what stands at the position, come before any game's
    // later arrows.
    let spare = total - sum(atPosition) - sum(entries.map((entry) => entry.plain));
    const texts = entries.map(({ plain, drawn }) => {
        const extra = size(drawn) - size(plain);
        if (extra > spare) return plain;
        spare -= extra;
        return drawn;
    });
    const parts: string[] = [];
    let budget = total;
    /** Adds the entry whole, or cut where enough room is left for a useful part of it. */
    const tell = (text: string, room: number): boolean => {
        const fits = size(text) <= room;
        if (!fits && room < MIN_ENTRY_BYTES) return false;
        const shown = fits ? text : cut(text, room - ENTRY_SEPARATOR.length);
        parts.push(shown);
        budget -= size(shown);
        return true;
    };
    for (const text of texts) if (!tell(text, budget - reserved)) break;
    for (const text of atPosition) if (!tell(text, budget)) break;
    if (others) parts.push(others);
    if (shortened) parts.push(SHORTENED);
    return { text: parts.length > 0 ? parts.join(ENTRY_SEPARATOR) : null, partial };
}

function samePath(a: readonly number[], b: readonly number[]): boolean {
    return a.length === b.length && a.every((step, i) => step === b[i]);
}

/** The line naming `places` within `bytes`, as many as fit, and counting the rest; `null` without any. */
function otherPlaces(
    index: IndexState,
    places: readonly FoundPlace[],
    bytes: number,
): string | null {
    const headings = places.flatMap(({ file, occurrence }) => {
        const chapter = file.chapters.find((item) => item.chapter === occurrence.game);
        return chapter ? [placeHeading(index, file, chapter, occurrence.path)] : [];
    });
    let line: string | null = null;
    for (let named = 1; named <= Math.min(headings.length, MAX_OTHER_PLACES); named += 1) {
        const left = headings.length - named;
        const rest = left > 0 ? `; and ${left} more chapter(s)` : "";
        const next = `The position is also in: ${headings.slice(0, named).join("; ")}${rest}.`;
        if (encoder.encode(next).length > bytes) break;
        line = next;
    }
    return line;
}

/** The index of the chapter's node at `path`, or `-1` when the index has none there. */
function nodeIndexAt(chapter: IndexedRepertoireChapter, path: readonly number[]): number {
    return chapter.nodes.findIndex((node) => samePath(node.path, path));
}

/**
 * The board states of the chapter's nodes below the node at `path` (its descendants, in pre-order),
 * or `null` when the chapter has no node there.
 */
function statesBelow(chapter: IndexedRepertoireChapter, path: readonly number[]): string[] | null {
    const at = nodeIndexAt(chapter, path);
    if (at < 0) return null;
    const depth = chapter.nodes[at].path.length;
    const states: string[] = [];
    for (let index = at + 1; index < chapter.nodes.length; index += 1) {
        if (chapter.nodes[index].path.length <= depth) break;
        states.push(chapter.nodes[index].boardState);
    }
    return states;
}

/**
 * What the user's repertoire plays from `fen` for a turn at the board: up to three games, within
 * `MAX_COACH_REPERTOIRE_BYTES`. The promise never rejects.
 */
export function repertoireContext(fen: string): Promise<RepertoireContext> {
    return repertoireContextWith(fen, BOARD_TURN_CONTEXT);
}

/** Test seam: forgets the index. */
export function resetRepertoireIndexForTests() {
    state = null;
}
