/**
 * A repertoire file's document (f-20261212-09 and f-20261212-08, O2 of the three-views plan): the
 * file's games read at one revision, which of them are usable, the repertoire's colour, which games
 * form the tree, their merge and which games hold each merged node. One document per
 * file while something uses it; parsed games are kept by stamp, so a rebuild parses only the
 * games that changed.
 */
import type { FileWorkspaceHandle } from "@/bindings";
import { isPgnContentError, normalizeError, type AppError } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { REPERTOIRE_BOUNDS } from "@/state/repertoireIndex";
import {
    parsePGNWithLossReport,
    PgnPageError,
    readPgnGamePages,
    utf8ByteLength,
} from "@/utils/chess";
import { positionFromFen } from "@/utils/chessops";
import { fileWorkspaceKey } from "@/utils/pathCapabilities";
import {
    createRepertoireMerger,
    type RepertoireMergeRefusalReason,
} from "@/utils/repertoireImport";
import {
    defaultTree,
    getBoardState,
    longestBoardStatePath,
    type TreeNode,
    type TreeState,
} from "@/utils/treeReducer";
import { INITIAL_FEN } from "chessops/fen";
import { repertoireColorOf, type RepertoireColor } from "@/state/repertoireColorRule";
import { isTrainingPaused } from "@/utils/trainingPause";

export type { RepertoireColor };

/** Why a game takes no part in deciding the colour, the start position and the tree. */
export type UnusableReason = "missing" | "omitted" | "unreadable" | "lossy" | "invalid-start";

export type DocumentGame = {
    index: number;
    stamp: string;
    /** The game's own `Orientation`, when it has one. */
    ownColor: RepertoireColor | undefined;
    /** Its own colour, else the repertoire's. */
    color: RepertoireColor;
    /** Its parsed tree; absent when the game could not be read at all. */
    tree: TreeState | undefined;
    /** Its Start mark (a path into its own tree). */
    start: number[];
    usable: boolean;
    reason?: UnusableReason;
    /** Part of the merged tree. */
    inTree: boolean;
    /** Why a usable game is not part of the tree: the other colour or another start position. */
    outside?: "color" | "start";
    /** Its `[Training "paused"]` tag leaves it out of automatic training (`trainingPause.ts`). */
    trainingPaused: boolean;
};

export type DocumentBound = "games" | "bytes" | RepertoireMergeRefusalReason;

export type NoTree = { reason: "bound"; bound: DocumentBound } | { reason: "starts" };

export type RepertoireDocument =
    | {
          status: "ready";
          revision: string;
          /** The games read, in file order; after a bound stop only those read before it. */
          games: DocumentGame[];
          /** Every game of the file was read. */
          complete: boolean;
          /** The number of games in the file at this revision, also those a bound left unread. */
          gameCount: number;
          /** The UTF-8 bytes of the games read (all of the file's game text when `complete`). */
          bytes: number;
          color: RepertoireColor;
          /** The merged tree of the member games, or why there is none. */
          tree: TreeState | null;
          /**
           * For every node of `tree`, the file indices of the member games that hold it, ascending
           * (f-20261212-08, C1). Present exactly when `tree` is.
           */
          membership?: ReadonlyMap<TreeNode, readonly number[]>;
          noTree?: NoTree;
      }
    | { status: "unavailable"; error: AppError };

/**
 * A game's practice colour: its own `Orientation`, else the repertoire's (O2). Without a ready
 * document the repertoire's colour is unknown and white stands in, as it did before documents.
 */
export function practiceColorOf(
    orientation: RepertoireColor | undefined,
    document: RepertoireDocument | null,
): RepertoireColor {
    return orientation ?? (document?.status === "ready" ? document.color : "white");
}

/** Reads that see the file change are retried this often before the document is unavailable. */
export const DOCUMENT_READ_ATTEMPTS = 3;
const PAGE_SIZE = 100;
const STANDARD_BOARD_STATE = getBoardState(INITIAL_FEN);

type ParsedGame = { tree: TreeState; losses: string[] };

/** One game as read from the file: its parse, or why there is none. */
type ReadGame = {
    index: number;
    stamp: string;
    parsed: ParsedGame | null;
    reason?: UnusableReason;
};

class FileChangedError extends Error {}

function ownColorOf(tree: TreeState | undefined): RepertoireColor | undefined {
    const orientation = tree?.headers.orientation;
    return orientation === "white" || orientation === "black" ? orientation : undefined;
}

/** The games, their colour, the start position, membership and merge (pure). */
export function buildDocument(
    revision: string,
    read: readonly ReadGame[],
    stop: DocumentBound | null,
    gameCount: number = read.length,
    bytes = 0,
): Extract<RepertoireDocument, { status: "ready" }> {
    const games: DocumentGame[] = read.map(({ index, stamp, parsed, reason }) => {
        let unusable = reason;
        if (!unusable && parsed) {
            if (parsed.losses.length > 0) unusable = "lossy";
            else if (positionFromFen(parsed.tree.root.fen)[1] !== null) unusable = "invalid-start";
        }
        const tree = parsed?.tree;
        return {
            index,
            stamp,
            ownColor: ownColorOf(tree),
            color: "white",
            tree,
            start: tree?.headers.start ?? [],
            usable: unusable === undefined && tree !== undefined,
            ...(unusable ? { reason: unusable } : {}),
            inTree: false,
            trainingPaused: tree !== undefined && isTrainingPaused(tree.headers),
        };
    });
    const color = repertoireColorOf(games);
    for (const game of games) game.color = game.ownColor ?? color;
    const base = {
        status: "ready" as const,
        revision,
        games,
        complete: stop === null,
        gameCount,
        bytes,
        color,
    };
    if (stop !== null) return { ...base, tree: null, noTree: { reason: "bound", bound: stop } };

    for (const game of games) {
        if (game.usable && game.color !== color) game.outside = "color";
    }
    const candidates = games.filter((game) => game.usable && game.color === color);
    const starts = new Map<string, string>();
    for (const game of candidates) {
        const key = getBoardState(game.tree!.root.fen);
        if (!starts.has(key)) starts.set(key, game.tree!.root.fen);
    }
    let startKey: string;
    let startFen: string;
    if (starts.size === 0 || starts.has(STANDARD_BOARD_STATE)) {
        startKey = STANDARD_BOARD_STATE;
        startFen = INITIAL_FEN;
    } else if (starts.size === 1) {
        [[startKey, startFen]] = [...starts];
    } else {
        return { ...base, tree: null, noTree: { reason: "starts" } };
    }
    const target = defaultTree(startFen);
    target.headers = { ...target.headers, orientation: color };
    const membership = new Map<TreeNode, number[]>();
    let adding = -1;
    const merger = createRepertoireMerger(target, {
        fixedRoot: true,
        onNode: (merged) => {
            const holders = membership.get(merged);
            if (!holders) membership.set(merged, [adding]);
            // A game reaches a merged node at most once per move, but the anchor can repeat.
            else if (holders[holders.length - 1] !== adding) holders.push(adding);
        },
    });
    const members = candidates.filter((game) => {
        if (getBoardState(game.tree!.root.fen) === startKey) return true;
        game.outside = "start";
        return false;
    });
    for (const game of members) {
        adding = game.index;
        const refusal = merger.add(game.tree!);
        if (refusal !== null) return refused(refusal);
        game.inTree = true;
    }
    const merged = merger.finish();
    if (!merged.ok) return refused(merged.reason);
    // Every placed game lands on the root; only a tree without member games has no entry yet.
    if (!membership.has(merged.tree.root)) membership.set(merged.tree.root, []);
    return { ...base, tree: merged.tree, membership };

    /** A refused merge has no tree, so no game is part of one; each keeps its own tree. */
    function refused(bound: DocumentBound): Extract<RepertoireDocument, { status: "ready" }> {
        for (const game of games) game.inTree = false;
        return { ...base, tree: null, noTree: { reason: "bound", bound } };
    }
}

async function revisionMoved(handle: FileWorkspaceHandle, revision: string): Promise<boolean> {
    try {
        return (await tauri.fileRevision(handle)) !== revision;
    } catch {
        return false;
    }
}

async function readOnce(
    handle: FileWorkspaceHandle,
    parsedByStamp: Map<string, ParsedGame>,
    signal: AbortSignal | undefined,
): Promise<Extract<RepertoireDocument, { status: "ready" }>> {
    const options = signal ? { signal } : undefined;
    const revision = await tauri.fileRevision(handle, options);
    const total = await tauri.countPgnGames(handle, options);
    const read: ReadGame[] = [];
    let stop: DocumentBound | null = null;
    let bytes = 0;
    if (total > REPERTOIRE_BOUNDS.games) {
        stop = "games";
    } else {
        try {
            pages: for await (const page of readPgnGamePages({
                handle,
                totalGames: total,
                pageSize: PAGE_SIZE,
                signal,
                expectedRevision: revision,
            })) {
                for (const [offset, game] of page.games.entries()) {
                    bytes += utf8ByteLength(game.pgn);
                    if (bytes > REPERTOIRE_BOUNDS.bytes) {
                        stop = "bytes";
                        break pages;
                    }
                    const index = page.start + offset;
                    if (!game.present) {
                        read.push({ index, stamp: game.stamp, parsed: null, reason: "missing" });
                    } else if (game.omission) {
                        read.push({ index, stamp: game.stamp, parsed: null, reason: "omitted" });
                    } else {
                        let parsed = parsedByStamp.get(game.stamp);
                        if (!parsed) {
                            try {
                                parsed = await parsePGNWithLossReport(game.pgn, undefined, {
                                    signal,
                                });
                            } catch (cause) {
                                // One game the lexer refuses is that game's problem, not the file's.
                                if (signal?.aborted || !isPgnContentError(cause)) throw cause;
                                read.push({
                                    index,
                                    stamp: game.stamp,
                                    parsed: null,
                                    reason: "unreadable",
                                });
                                continue;
                            }
                            parsedByStamp.set(game.stamp, parsed);
                        }
                        read.push({ index, stamp: game.stamp, parsed });
                    }
                }
            }
        } catch (error) {
            if (error instanceof PgnPageError) throw new FileChangedError(error.message);
            // A file that shrank after the count refuses the page range: a change, read again.
            if (!signal?.aborted && (await revisionMoved(handle, revision)) && !signal?.aborted) {
                throw new FileChangedError("The file changed while it was read.");
            }
            throw error;
        }
    }
    if ((await tauri.fileRevision(handle, options)) !== revision) {
        throw new FileChangedError("The file changed while it was read.");
    }
    // Keep only the games of this revision.
    const stamps = new Set(read.map((game) => game.stamp));
    for (const stamp of parsedByStamp.keys()) {
        if (!stamps.has(stamp)) parsedByStamp.delete(stamp);
    }
    return buildDocument(revision, read, stop, total, bytes);
}

/**
 * The document the file would have with `added` appended after its games (f-20261212-07, G2), or
 * the document of a new file of these games when `document` is `null` (f-20261224-31):
 * colour, start position, tree bounds and which games join the tree, judged on the file the write
 * produces. Requires a complete document; the games already read are reused, not parsed again.
 * Its `bytes` stay those of the games read: the added games have no file text yet, and the caller
 * measures the text it writes.
 */
export function prospectiveDocument(
    document: Extract<RepertoireDocument, { status: "ready" }> | null,
    added: readonly TreeState[],
): Extract<RepertoireDocument, { status: "ready" }> {
    const read: ReadGame[] = (document?.games ?? []).map((game) => ({
        index: game.index,
        stamp: game.stamp,
        // A lossy game stays lossy; one that could not be read stays without a parse.
        parsed: game.tree
            ? { tree: game.tree, losses: game.reason === "lossy" ? ["lossy"] : [] }
            : null,
        ...(game.reason && game.reason !== "lossy" && game.reason !== "invalid-start"
            ? { reason: game.reason }
            : {}),
    }));
    const first = document?.gameCount ?? 0;
    for (const [offset, tree] of added.entries()) {
        read.push({ index: first + offset, stamp: "", parsed: { tree, losses: [] } });
    }
    return buildDocument(document?.revision ?? "", read, null, read.length, document?.bytes);
}

/** What games written to a repertoire file mean for its tree. */
export type WrittenGamesFacts = {
    /** The written games that are not part of the tree, by reason. */
    outside: { color: number; start: number; unusable: number };
    /** Why the file has no tree after the write; `null` when it has one. */
    noTree: NoTree["reason"] | null;
};

/** The facts of the games from index `first` on, in the document the write produces. */
export function writtenGamesFacts(
    after: Extract<RepertoireDocument, { status: "ready" }>,
    first: number,
): WrittenGamesFacts {
    const outside = { color: 0, start: 0, unusable: 0 };
    for (const game of after.games.slice(first)) {
        if (!game.inTree) outside[game.outside ?? "unusable"] += 1;
    }
    return { outside, noTree: after.noTree?.reason ?? null };
}

const gamesByPosition = new WeakMap<
    readonly DocumentGame[],
    ReadonlyMap<string, readonly number[]>
>();
const NO_GAMES: readonly number[] = [];

/**
 * The file indices of the games that hold the position of `fen` (`getBoardState`) anywhere, also in
 * a variation or by another move order, ascending. Games outside the tree count; a game that could
 * not be read does not. The same document and position give the same array.
 */
export function gamesWithPosition(
    document: Extract<RepertoireDocument, { status: "ready" }>,
    fen: string,
): readonly number[] {
    let index = gamesByPosition.get(document.games);
    if (!index) {
        const built = new Map<string, number[]>();
        for (const game of document.games) {
            const pending = game.tree ? [game.tree.root] : [];
            for (let node = pending.pop(); node; node = pending.pop()) {
                const key = getBoardState(node.fen);
                const holders = built.get(key);
                if (!holders) built.set(key, [game.index]);
                else if (holders[holders.length - 1] !== game.index) holders.push(game.index);
                for (const child of node.children) pending.push(child);
            }
        }
        index = built;
        gamesByPosition.set(document.games, index);
    }
    return index.get(getBoardState(fen)) ?? NO_GAMES;
}

/** A move's comment and starting comment as one game of the repertoire has them. */
export type LineComment = { comment: string; startingComment?: string };

/**
 * The comments of the line's game (f-20261212-07, G4): the first game in file order that holds the
 * line's last move. `boardStates` are the board states of the line's moves from the start; the
 * result has one entry per move from the start that the game holds, in order (the longest prefix of
 * the line in the game's own tree), so later moves keep the merged comments. `null` when the line
 * is not a line of the document's tree or no game holds its last move.
 */
export function lineGameComments(
    document: Extract<RepertoireDocument, { status: "ready" }>,
    boardStates: readonly string[],
): LineComment[] | null {
    if (!document.tree || !document.membership || boardStates.length === 0) return null;
    let node = document.tree.root;
    for (const state of boardStates) {
        const next = node.children.find((child) => getBoardState(child.fen) === state);
        if (!next) return null;
        node = next;
    }
    const index = document.membership.get(node)?.[0];
    const game = document.games.find((candidate) => candidate.index === index)?.tree;
    if (!game) return null;
    const comments: LineComment[] = [];
    let current = game.root;
    for (const childIndex of longestBoardStatePath(game.root, boardStates)) {
        current = current.children[childIndex];
        comments.push({
            comment: current.comment,
            ...(current.startingComment !== undefined
                ? { startingComment: current.startingComment }
                : {}),
        });
    }
    return comments;
}

/**
 * Reads the document of the file at one revision: a change seen during the read starts it again,
 * at most `DOCUMENT_READ_ATTEMPTS` times; a failure to read is an `unavailable` document.
 */
export async function readRepertoireDocument(
    handle: FileWorkspaceHandle,
    parsedByStamp: Map<string, ParsedGame> = new Map(),
    signal?: AbortSignal,
): Promise<RepertoireDocument> {
    let lastError: unknown;
    for (let attempt = 0; attempt < DOCUMENT_READ_ATTEMPTS; attempt += 1) {
        try {
            return await readOnce(handle, parsedByStamp, signal);
        } catch (error) {
            if (signal?.aborted) throw error;
            lastError = error;
            if (!(error instanceof FileChangedError)) break;
        }
    }
    return { status: "unavailable", error: normalizeError(lastError) };
}

/**
 * The document's stamp (C1): SHA-256 over every game's stamp in file order, inside and outside the
 * tree, each followed by a line break; `null` when a bound stopped the read. A tree tab keeps it as
 * its `sourceStamp` and is fresh exactly while the file's games still give the same stamp.
 */
export async function documentStamp(
    document: Extract<RepertoireDocument, { status: "ready" }>,
): Promise<string | null> {
    if (!document.complete) return null;
    return stampOfGameStamps(document.games.map((game) => game.stamp));
}

/** SHA-256 (lowercase hex) over `stamps`, each followed by a line break. */
export async function stampOfGameStamps(stamps: readonly string[]): Promise<string> {
    const bytes = new TextEncoder().encode(stamps.map((stamp) => `${stamp}\n`).join(""));
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

type RegistryEntry = {
    handle: FileWorkspaceHandle;
    users: number;
    parsedByStamp: Map<string, ParsedGame>;
    current: Promise<RepertoireDocument> | null;
};

const registry = new Map<string, RegistryEntry>();

export type RepertoireDocumentLease = {
    /** The current document; reads it when there is none yet or the last read failed. */
    document: () => Promise<RepertoireDocument>;
    /** The document of the file's current revision: reads again only when the file changed. */
    refresh: () => Promise<RepertoireDocument>;
    release: () => void;
};

function build(entry: RegistryEntry): Promise<RepertoireDocument> {
    const run = readRepertoireDocument(entry.handle, entry.parsedByStamp).then((document) => {
        // A failed read is not kept: the next request reads again.
        if (document.status !== "ready" && entry.current === run) entry.current = null;
        return document;
    });
    entry.current = run;
    return run;
}

/**
 * Takes a share of the file's document. Concurrent users share one entry and its in-flight read;
 * the last release drops the entry with its parsed games.
 */
export function acquireRepertoireDocument(handle: FileWorkspaceHandle): RepertoireDocumentLease {
    const key = fileWorkspaceKey(handle);
    let entry = registry.get(key);
    if (!entry) {
        entry = { handle, users: 0, parsedByStamp: new Map(), current: null };
        registry.set(key, entry);
    }
    entry.users += 1;
    const owned = entry;
    let released = false;
    return {
        document: () => owned.current ?? build(owned),
        refresh: async () => {
            const current = owned.current;
            if (!current) return build(owned);
            const document = await current;
            if (owned.current !== current) return owned.current ?? build(owned);
            if (document.status !== "ready") return build(owned);
            let revision: string | null = null;
            try {
                revision = await tauri.fileRevision(owned.handle);
            } catch {
                revision = null;
            }
            if (revision === document.revision) return document;
            if (owned.current !== current) return owned.current ?? build(owned);
            return build(owned);
        },
        release: () => {
            if (released) return;
            released = true;
            owned.users -= 1;
            if (owned.users === 0 && registry.get(key) === owned) registry.delete(key);
        },
    };
}

/** The document of the file's current revision, for a one-off reader (a run being prepared). */
export async function currentRepertoireDocument(
    handle: FileWorkspaceHandle,
): Promise<RepertoireDocument> {
    const lease = acquireRepertoireDocument(handle);
    try {
        return await lease.refresh();
    } finally {
        lease.release();
    }
}

/** For tests: the number of files that currently hold a document. */
export function repertoireDocumentEntriesForTests(): number {
    return registry.size;
}
