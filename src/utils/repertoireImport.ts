import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Move } from "chessops";
import type { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { match } from "ts-pattern";
import type { FileMetadata } from "@/components/files/file";
import { errorUnlessCancelled, isPgnContentError, normalizeError } from "@/platform/errors";
import { cancellationError, tauri } from "@/platform/tauri";
import type { RepertoireColor } from "@/state/repertoireColorRule";
import { MAX_TREE_DEPTH, MAX_TREE_NODES, PGN_TEXT_MAX } from "@/state/store/tabStorage";
import {
    getPGN,
    MAX_PGN_SCANNER_LINE_BYTES,
    parseGameTokens,
    PgnPageError,
    readPgnGamePages,
    utf8ByteLength,
} from "./chess";
import { isSameMove, parseSanOrUci, positionFromFen } from "./chessops";
import {
    createNode,
    defaultTree,
    getBoardState,
    treeIterator,
    type TreeNode,
    type TreeState,
} from "./treeReducer";

export const MAX_REPERTOIRE_IMPORT_GAMES = 2000;
const READ_GAMES_PAGE_SIZE = 100;

export type RepertoireImportSource =
    | { kind: "file"; file: Pick<FileMetadata, "handle"> }
    | { kind: "text"; pgn: string };

export type ReadRepertoireSourceResult = {
    /** Number of usable games delivered to `onGame`. */
    read: number;
    skipped: number;
};

export type RepertoireImportErrorCode =
    | "too-many-games"
    | "too-large"
    | "file-changed"
    | "no-usable-games"
    | "io";

export class RepertoireImportError extends Error {
    readonly code: RepertoireImportErrorCode;
    readonly reason?: RepertoireMergeRefusalReason;

    constructor(
        code: RepertoireImportErrorCode,
        message: string,
        cause?: unknown,
        reason?: RepertoireMergeRefusalReason,
    ) {
        super(message, cause !== undefined ? { cause } : undefined);
        this.name = "RepertoireImportError";
        this.code = code;
        this.reason = reason;
    }
}

export type RepertoireMergeRefusalReason =
    | "max-nodes"
    | "max-depth"
    | "max-bytes"
    | "max-line-bytes";

export type RepertoireMergeResult =
    | { ok: true; tree: TreeState }
    | { ok: false; reason: RepertoireMergeRefusalReason };

type LexedTokens = Parameters<typeof parseGameTokens>[0];

function tooLargeError(reason: RepertoireMergeRefusalReason): RepertoireImportError {
    return new RepertoireImportError("too-large", refusalMessage(reason), undefined, reason);
}

function fileChangedError(cause: unknown): RepertoireImportError {
    return new RepertoireImportError(
        "file-changed",
        "The PGN file changed while being read.",
        cause,
    );
}

function classifySourceError(error: unknown): never {
    if (errorUnlessCancelled(error) === null) throw error;
    if (error instanceof RepertoireImportError) throw error;
    if (error instanceof PgnPageError) {
        throw fileChangedError(error);
    }
    const normalized = normalizeError(error);
    throw new RepertoireImportError("io", normalized.message, error);
}

/**
 * Streams every usable game from a PGN file or pasted PGN text into `onGame` in source order
 * without retaining a list of parsed games in memory.
 *
 * Cancellation propagates as a cancellation error. If `onGame` returns a refusal reason, reading
 * stops immediately and throws `RepertoireImportError("too-large")` carrying that reason.
 * Whole-source failures (I/O, permission, missing or changed file, game cap exceeded, whole-text
 * lexer refusal, or zero usable games) throw `RepertoireImportError`. Per-game failures (omitted,
 * unlexable, illegal moves, illegal root FEN, or content that saving would lose) increment
 * `skipped` without aborting the batch.
 */
export async function readRepertoireSource(
    source: RepertoireImportSource,
    options: {
        signal?: AbortSignal;
        onGame: (game: TreeState) => RepertoireMergeRefusalReason | null;
        /** Told the source's index (from 0) of every game left out. */
        onSkipped?: (index: number) => void;
    },
): Promise<ReadRepertoireSourceResult> {
    const { signal, onGame, onSkipped } = options;
    const usable = (tokens: LexedTokens): TreeState | null => {
        const parsed = parseGameTokens(tokens);
        return parsed && !parsed.lossy ? parsed.tree : null;
    };
    const skip = (index: number) => {
        skipped++;
        onSkipped?.(index);
    };
    if (signal?.aborted) throw cancellationError();

    let read = 0;
    let skipped = 0;

    if (source.kind === "text") {
        let outcome;
        try {
            outcome = await tauri.lexPgnGames(
                source.pgn,
                MAX_REPERTOIRE_IMPORT_GAMES,
                signal ? { signal } : undefined,
            );
        } catch (error) {
            classifySourceError(error);
        }
        if (signal?.aborted) throw cancellationError();

        if (outcome.status === "tooManyGames") {
            throw new RepertoireImportError(
                "too-many-games",
                `This PGN has ${outcome.count} games, which exceeds the import limit of ${MAX_REPERTOIRE_IMPORT_GAMES}.`,
            );
        }

        for (const [index, entry] of outcome.games.entries()) {
            if (signal?.aborted) throw cancellationError();
            const parsed = match(entry)
                .with({ status: "ok" }, ({ tokens }) => usable(tokens))
                .with({ status: "failed" }, () => null)
                .exhaustive();
            if (!parsed) {
                skip(index);
                continue;
            }
            const refusal = onGame(parsed);
            if (refusal !== null) {
                throw tooLargeError(refusal);
            }
            read++;
        }
    } else {
        let expectedRevision: string;
        let totalGames: number;
        try {
            expectedRevision = await tauri.fileRevision(
                source.file.handle,
                signal ? { signal } : undefined,
            );
            if (signal?.aborted) throw cancellationError();
            totalGames = await tauri.countPgnGames(
                source.file.handle,
                signal ? { signal } : undefined,
            );
        } catch (error) {
            classifySourceError(error);
        }
        if (signal?.aborted) throw cancellationError();

        if (totalGames > MAX_REPERTOIRE_IMPORT_GAMES) {
            throw new RepertoireImportError(
                "too-many-games",
                `This PGN has ${totalGames} games, which exceeds the import limit of ${MAX_REPERTOIRE_IMPORT_GAMES}.`,
            );
        }

        try {
            for await (const { start, games: page } of readPgnGamePages({
                handle: source.file.handle,
                totalGames,
                pageSize: READ_GAMES_PAGE_SIZE,
                signal,
                expectedRevision,
            })) {
                for (const [offset, game] of page.entries()) {
                    const index = start + offset;
                    if (signal?.aborted) throw cancellationError();
                    if (!game.present || game.omission != null) {
                        skip(index);
                        continue;
                    }
                    let tokens: LexedTokens;
                    try {
                        tokens = await tauri.lexPgn(game.pgn, signal ? { signal } : undefined);
                    } catch (error) {
                        if (errorUnlessCancelled(error) === null) throw error;
                        if (isPgnContentError(error)) {
                            skip(index);
                            continue;
                        }
                        throw new RepertoireImportError("io", normalizeError(error).message, error);
                    }
                    if (signal?.aborted) throw cancellationError();
                    const parsed = usable(tokens);
                    if (!parsed) {
                        skip(index);
                        continue;
                    }
                    const refusal = onGame(parsed);
                    if (refusal !== null) {
                        throw tooLargeError(refusal);
                    }
                    read++;
                }
            }
        } catch (error) {
            const category = normalizeError(error).backendCategory;
            if (
                category === "invalid-input" ||
                category === "stale-game" ||
                category === "conflict"
            ) {
                throw fileChangedError(error);
            }
            classifySourceError(error);
        }
    }

    if (read === 0) {
        throw new RepertoireImportError(
            "no-usable-games",
            "No usable game could be read from the PGN.",
        );
    }

    return { read, skipped };
}

export function shapeKey(shape: DrawShape): string {
    return `${shape.orig}|${shape.dest ?? shape.orig}|${shape.brush ?? ""}|${
        shape.modifiers?.lineWidth ?? ""
    }`;
}

export function cloneShape(shape: DrawShape): DrawShape {
    return shape.modifiers ? { ...shape, modifiers: { ...shape.modifiers } } : { ...shape };
}

function copyAnnotationsToNewNode(target: TreeNode, source: TreeNode): void {
    target.comment = source.comment;
    if (source.startingComment !== undefined) {
        target.startingComment = source.startingComment;
    }
    target.nags = [...source.nags];
    target.shapes = source.shapes.map(cloneShape);
    if (source.commands !== undefined) {
        target.commands = source.commands;
    }
    if (source.score !== null) {
        target.score = structuredClone(source.score);
        target.depth = source.depth;
    }
    if (source.diagram) {
        target.diagram = true;
    }
    if (source.positionName !== undefined) {
        target.positionName = source.positionName;
        if (source.positionOrder !== undefined) target.positionOrder = source.positionOrder;
    }
    if (source.folder !== undefined) target.folder = source.folder;
    if (source.coachComment !== undefined) {
        target.coachComment = source.coachComment;
    }
}

function mergeAnnotationsOntoExistingNode(target: TreeNode, source: TreeNode): void {
    for (const nag of source.nags) {
        if (!target.nags.includes(nag)) {
            target.nags.push(nag);
        }
    }

    if (source.shapes.length > 0) {
        const seen = new Set(target.shapes.map(shapeKey));
        for (const shape of source.shapes) {
            const key = shapeKey(shape);
            if (!seen.has(key)) {
                seen.add(key);
                target.shapes.push(cloneShape(shape));
            }
        }
    }

    const incomingComment = source.comment.trim();
    if (incomingComment !== "") {
        const existingComment = target.comment.trim();
        if (existingComment === "") {
            target.comment = incomingComment;
        } else if (!existingComment.includes(incomingComment)) {
            target.comment = `${existingComment} ${incomingComment}`;
        }
    }

    if (target.startingComment === undefined && source.startingComment !== undefined) {
        target.startingComment = source.startingComment;
    }

    // Empty commands ("" from a migrated tab) count as none on either side.
    if (!target.commands && source.commands) {
        target.commands = source.commands;
    }

    if (target.score === null && source.score !== null) {
        target.score = structuredClone(source.score);
        target.depth = source.depth;
    }

    if (!target.diagram && source.diagram) {
        target.diagram = true;
    }

    // An existing name wins; the source names only an unnamed node, its rank going with its name.
    if (target.positionName === undefined && source.positionName !== undefined) {
        target.positionName = source.positionName;
        if (source.positionOrder !== undefined) target.positionOrder = source.positionOrder;
        else delete target.positionOrder;
    }

    // Likewise an existing folder mark wins: the first game's mark is the node's folder.
    if (target.folder === undefined && source.folder !== undefined) {
        target.folder = source.folder;
    }

    // Likewise an existing Coach comment wins.
    if (target.coachComment === undefined && source.coachComment !== undefined) {
        target.coachComment = source.coachComment;
    }
}

function refusalMessage(reason: RepertoireMergeRefusalReason): string {
    switch (reason) {
        case "max-depth":
            return `The merged repertoire exceeds the maximum depth of ${MAX_TREE_DEPTH} half-moves.`;
        case "max-nodes":
            return `The merged repertoire exceeds the maximum size of ${MAX_TREE_NODES} positions.`;
        case "max-bytes":
            return `The merged repertoire exceeds the maximum PGN size of ${PGN_TEXT_MAX} bytes.`;
        case "max-line-bytes":
            return `The merged repertoire contains a PGN line reaching the scanner limit of ${MAX_PGN_SCANNER_LINE_BYTES} bytes.`;
    }
}

function sameNormalMove(a: Move | null, b: Move | null): boolean {
    return (
        a !== null &&
        b !== null &&
        "from" in a &&
        "from" in b &&
        a.from === b.from &&
        a.to === b.to &&
        a.promotion === b.promotion
    );
}

/**
 * The serialized-size bounds a repertoire file must meet before it is written: `PGN_TEXT_MAX`
 * UTF-8 bytes in all and no physical line reaching `MAX_PGN_SCANNER_LINE_BYTES`. Returns the
 * refusal reason, or `null` when `tree` fits.
 */
export function repertoireSizeRefusal(
    tree: TreeState,
): Extract<RepertoireMergeRefusalReason, "max-bytes" | "max-line-bytes"> | null {
    const serialized = getPGN(tree.root, {
        headers: tree.headers,
        glyphs: true,
        comments: true,
        variations: true,
        extraMarkups: true,
    });
    if (utf8ByteLength(serialized) > PGN_TEXT_MAX) return "max-bytes";
    for (const line of serialized.split("\n")) {
        if (utf8ByteLength(line) >= MAX_PGN_SCANNER_LINE_BYTES) return "max-line-bytes";
    }
    return null;
}

/**
 * Merges `games` in order into one new tree that starts from `startFen` and is played for `color`.
 *
 * Every game starts from the board state of `startFen` (its move counters may differ) and lands on
 * the root. A reply that differs from the replies already there is appended beside them and never
 * overwrites them; several replies of the player's own are a normal part of a repertoire, so
 * nothing marks them. The games are never mutated. A move is paused for training only where every
 * game holding it pauses it, by its own mark or one above it; the merged tree carries the mark on
 * the topmost move of each such line.
 *
 * `onNode` is called for every node of a game, its root included, with the merged node it landed
 * on (the root, a matched move or a new one), the game's own node and the game's index in `games`.
 *
 * Refuses when the merged tree exceeds `MAX_TREE_NODES`, `MAX_TREE_DEPTH`, `PGN_TEXT_MAX`
 * serialized UTF-8 bytes, or `MAX_PGN_SCANNER_LINE_BYTES` on any physical line. Throws when a
 * game starts from another board state.
 */
export function mergeRepertoireGames(
    startFen: string,
    color: RepertoireColor,
    games: readonly TreeNode[],
    onNode?: (merged: TreeNode, source: TreeNode, index: number) => void,
): RepertoireMergeResult {
    const merged = defaultTree(startFen);
    merged.headers = { ...merged.headers, orientation: color };
    const startState = getBoardState(startFen);
    let nodeCount = 1;
    const posCache = new WeakMap<TreeNode, Chess | null>();
    /** The merged moves some game trains. */
    const trained = new Set<TreeNode>();

    const getPosition = (node: TreeNode): Chess | null => {
        if (posCache.has(node)) return posCache.get(node)!;
        const [pos] = positionFromFen(node.fen);
        posCache.set(node, pos);
        return pos;
    };

    for (const [index, game] of games.entries()) {
        if (getBoardState(game.fen) !== startState) {
            throw new Error("A merged game starts from another position than the repertoire.");
        }
        onNode?.(merged.root, game, index);
        mergeAnnotationsOntoExistingNode(merged.root, game);

        const stack: Array<{
            targetParent: TreeNode;
            sourceParent: TreeNode;
            targetDepth: number;
            /** The source's line is paused at `sourceParent`. */
            paused: boolean;
        }> = [{ targetParent: merged.root, sourceParent: game, targetDepth: 0, paused: false }];

        while (stack.length > 0) {
            const { targetParent, sourceParent, targetDepth, paused } = stack.pop()!;
            const childCount = sourceParent.children.length;
            if (childCount === 0) continue;

            let parentPos: Chess | null | undefined;
            const pushStart = stack.length;
            const pausedAt = (target: TreeNode, sourceChild: TreeNode) => {
                const pausedHere = paused || sourceChild.trainingPaused === true;
                if (!pausedHere) trained.add(target);
                return pausedHere;
            };
            const follow = (existing: TreeNode, sourceChild: TreeNode) => {
                onNode?.(existing, sourceChild, index);
                mergeAnnotationsOntoExistingNode(existing, sourceChild);
                stack.push({
                    targetParent: existing,
                    sourceParent: sourceChild,
                    targetDepth: targetDepth + 1,
                    paused: pausedAt(existing, sourceChild),
                });
            };

            for (const sourceChild of sourceParent.children) {
                const directMatch =
                    sourceChild.move !== null
                        ? targetParent.children.find((candidate) =>
                              sameNormalMove(candidate.move, sourceChild.move),
                          )
                        : undefined;
                if (directMatch) {
                    follow(directMatch, sourceChild);
                    continue;
                }

                if (parentPos === undefined) {
                    parentPos = getPosition(targetParent);
                }
                if (!parentPos) break;

                let move =
                    sourceChild.move && parentPos.isLegal(sourceChild.move)
                        ? sourceChild.move
                        : null;
                if (!move && sourceChild.san) {
                    move = parseSanOrUci(parentPos, sourceChild.san);
                }
                if (!move || !parentPos.isLegal(move)) continue;

                const existing = targetParent.children.find(
                    (candidate) =>
                        candidate.move !== null && isSameMove(parentPos!, candidate.move, move),
                );
                if (existing) {
                    follow(existing, sourceChild);
                    continue;
                }

                const childDepth = targetDepth + 1;
                if (childDepth > MAX_TREE_DEPTH) {
                    return { ok: false, reason: "max-depth" };
                }
                if (nodeCount + 1 > MAX_TREE_NODES) {
                    return { ok: false, reason: "max-nodes" };
                }

                const nextPos = parentPos.clone();
                const san = makeSan(nextPos, move);
                nextPos.play(move);
                const newNode = createNode({
                    fen: makeFen(nextPos.toSetup()),
                    move: { ...move },
                    san,
                    halfMoves: targetParent.halfMoves + 1,
                });
                posCache.set(newNode, nextPos);
                copyAnnotationsToNewNode(newNode, sourceChild);
                onNode?.(newNode, sourceChild, index);

                targetParent.children.push(newNode);
                nodeCount++;

                stack.push({
                    targetParent: newNode,
                    sourceParent: sourceChild,
                    targetDepth: childDepth,
                    paused: pausedAt(newNode, sourceChild),
                });
            }

            // Reverse the slice pushed for this parent so children are visited in pre-order.
            for (let left = pushStart, right = stack.length - 1; left < right; left++, right--) {
                const tmp = stack[left];
                stack[left] = stack[right];
                stack[right] = tmp;
            }
        }
    }

    for (const { node } of treeIterator(merged.root, (_, child) => trained.has(child))) {
        for (const child of node.children) if (!trained.has(child)) child.trainingPaused = true;
    }

    const sizeRefusal = repertoireSizeRefusal(merged);
    return sizeRefusal === null ? { ok: true, tree: merged } : { ok: false, reason: sizeRefusal };
}
