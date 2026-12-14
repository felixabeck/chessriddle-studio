import type { DrawShape } from "@lichess-org/chessground/draw";
import type { Move } from "chessops";
import type { Chess } from "chessops/chess";
import { makeFen } from "chessops/fen";
import { makeSan } from "chessops/san";
import { match } from "ts-pattern";
import type { FileMetadata } from "@/components/files/file";
import { errorUnlessCancelled, isPgnContentError, normalizeError } from "@/platform/errors";
import { cancellationError, tauri } from "@/platform/tauri";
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

export type RepertoireMergeReport = {
    added: number;
    unplaced: number;
};

export type RepertoireMergeRefusalReason =
    | "max-nodes"
    | "max-depth"
    | "max-bytes"
    | "max-line-bytes";

export type RepertoireMergeResult =
    | { ok: true; tree: TreeState; report: RepertoireMergeReport; changed: boolean }
    | { ok: false; reason: RepertoireMergeRefusalReason; message: string };

export type RepertoireMerger = {
    /**
     * Grafts one game into the merged tree, enforcing `MAX_TREE_NODES` and `MAX_TREE_DEPTH`
     * incrementally. Returns the refusal reason if a limit is exceeded, otherwise `null`.
     * `onPlaced` receives the merged node the game's root was anchored to; it is not called for a
     * game that could not be placed (counted as `unplaced`).
     */
    add: (
        game: TreeState,
        onPlaced?: (anchor: TreeNode) => void,
    ) => RepertoireMergeRefusalReason | null;
    /**
     * Finalizes the merge, running the serialized PGN byte (`PGN_TEXT_MAX`) and physical line
     * (`MAX_PGN_SCANNER_LINE_BYTES`) checks once.
     */
    finish: () => RepertoireMergeResult;
};

type LexedTokens = Parameters<typeof parseGameTokens>[0];

function tooLargeError(reason: RepertoireMergeRefusalReason = "max-nodes"): RepertoireImportError {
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
 * unlexable, illegal moves, or illegal root FEN) increment `skipped` without aborting the batch.
 */
export async function readRepertoireSource(
    source: RepertoireImportSource,
    options: {
        signal?: AbortSignal;
        onGame: (game: TreeState) => RepertoireMergeRefusalReason | null;
        /** Leaves out a game whose saving would lose content, like an unreadable one. */
        lossless?: boolean;
        /** Told the source's index (from 0) of every game left out. */
        onSkipped?: (index: number) => void;
    },
): Promise<ReadRepertoireSourceResult> {
    const { signal, onGame, lossless = false, onSkipped } = options;
    const usable = (tokens: LexedTokens): TreeState | null => {
        const parsed = parseGameTokens(tokens);
        return parsed && !(lossless && parsed.lossy) ? parsed.tree : null;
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

function mergeAnnotationsOntoExistingNode(target: TreeNode, source: TreeNode): boolean {
    if (
        source.nags.length === 0 &&
        source.shapes.length === 0 &&
        source.comment === "" &&
        source.startingComment === undefined &&
        !source.commands &&
        source.score === null &&
        !source.diagram &&
        source.positionName === undefined &&
        source.folder === undefined &&
        source.coachComment === undefined
    ) {
        return false;
    }

    let changed = false;

    for (const nag of source.nags) {
        if (!target.nags.includes(nag)) {
            target.nags.push(nag);
            changed = true;
        }
    }

    if (source.shapes.length > 0) {
        const seen = new Set(target.shapes.map(shapeKey));
        for (const shape of source.shapes) {
            const key = shapeKey(shape);
            if (!seen.has(key)) {
                seen.add(key);
                target.shapes.push(cloneShape(shape));
                changed = true;
            }
        }
    }

    const incomingComment = source.comment.trim();
    if (incomingComment !== "") {
        const existingComment = target.comment.trim();
        if (existingComment === "") {
            target.comment = incomingComment;
            changed = true;
        } else if (!existingComment.includes(incomingComment)) {
            target.comment = `${existingComment} ${incomingComment}`;
            changed = true;
        }
    }

    if (target.startingComment === undefined && source.startingComment !== undefined) {
        target.startingComment = source.startingComment;
        changed = true;
    }

    // Empty commands ("" from a migrated tab) count as none on either side.
    if (!target.commands && source.commands) {
        target.commands = source.commands;
        changed = true;
    }

    if (target.score === null && source.score !== null) {
        target.score = structuredClone(source.score);
        target.depth = source.depth;
        changed = true;
    }

    if (!target.diagram && source.diagram) {
        target.diagram = true;
        changed = true;
    }

    // An existing name wins; the source names only an unnamed node, its rank going with its name.
    if (target.positionName === undefined && source.positionName !== undefined) {
        target.positionName = source.positionName;
        if (source.positionOrder !== undefined) target.positionOrder = source.positionOrder;
        else delete target.positionOrder;
        changed = true;
    }

    // Likewise an existing folder mark wins: the first game's mark is the node's folder.
    if (target.folder === undefined && source.folder !== undefined) {
        target.folder = source.folder;
        changed = true;
    }

    // Likewise an existing Coach comment wins.
    if (target.coachComment === undefined && source.coachComment !== undefined) {
        target.coachComment = source.coachComment;
        changed = true;
    }

    return changed;
}

function cloneTreeNode(root: TreeNode): TreeNode {
    const shallow = (node: TreeNode): TreeNode => ({
        ...node,
        move: node.move ? { ...node.move } : null,
        children: [],
        score: node.score ? structuredClone(node.score) : null,
        ...(node.engineScore !== undefined
            ? { engineScore: structuredClone(node.engineScore) }
            : {}),
        shapes: node.shapes.map(cloneShape),
        nags: [...node.nags],
        ...(node.gameEnd !== undefined ? { gameEnd: { ...node.gameEnd } } : {}),
    });

    const clonedRoot = shallow(root);
    const stack: Array<{ source: TreeNode; copy: TreeNode }> = [{ source: root, copy: clonedRoot }];
    while (stack.length > 0) {
        const { source, copy } = stack.pop()!;
        for (const child of source.children) {
            const childCopy = shallow(child);
            copy.children.push(childCopy);
            stack.push({ source: child, copy: childCopy });
        }
    }
    return clonedRoot;
}

function cloneTreeState(target: TreeState): TreeState {
    return {
        root: cloneTreeNode(target.root),
        headers: structuredClone(target.headers),
        position: [...target.position],
        dirty: target.dirty,
        sourceStamp: target.sourceStamp,
        appendAttempted: target.appendAttempted,
        ...(target.storeAttempts !== undefined ? { storeAttempts: [...target.storeAttempts] } : {}),
        report: structuredClone(target.report),
        ...(target.puzzleSession !== undefined
            ? { puzzleSession: structuredClone(target.puzzleSession) }
            : {}),
        ...(target.coachSession !== undefined
            ? { coachSession: structuredClone(target.coachSession) }
            : {}),
        ...(target.scoresheetReview !== undefined
            ? { scoresheetReview: structuredClone(target.scoresheetReview) }
            : {}),
    };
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
 * Creates an incremental repertoire merger over a clone of `target`.
 *
 * Clones `target` once, grafts each `add(game)` call with identical anchoring, replay, annotation
 * rules, and node/depth bounds, and runs serialized byte and line-length checks once in
 * `finish()`. A reply that differs from the replies already there is appended beside them and
 * never overwrites them; several replies of the player's own are a normal part of a repertoire, so
 * nothing marks them.
 */
export function createRepertoireMerger(
    target: TreeState,
    options?: {
        /**
         * Keep `target`'s root position even when it is empty: a game from another start position
         * then attaches where that position occurs or is unplaced, instead of becoming the root.
         */
        fixedRoot?: boolean;
        /**
         * Called for every node of an added game with the merged node it landed on: the anchor,
         * a matched move or a new one. Lets a caller record which games hold each merged node.
         */
        onNode?: (merged: TreeNode, source: TreeNode) => void;
    },
): RepertoireMerger {
    const merged = cloneTreeState(target);
    let added = 0;
    let unplaced = 0;
    let changed = false;
    let rootSeeded = options?.fixedRoot === true || merged.root.children.length > 0;
    let refusal: RepertoireMergeRefusalReason | null = null;
    let nodeCount = 0;
    let rootBoardState = getBoardState(merged.root.fen);
    const posCache = new WeakMap<TreeNode, Chess | null>();
    const onNode = options?.onNode;

    const getPosition = (node: TreeNode): Chess | null => {
        if (posCache.has(node)) return posCache.get(node)!;
        const [pos] = positionFromFen(node.fen);
        posCache.set(node, pos);
        return pos;
    };

    for (const { position } of treeIterator(merged.root)) {
        if (position.length > MAX_TREE_DEPTH) {
            refusal = "max-depth";
            break;
        }
        if (++nodeCount > MAX_TREE_NODES) {
            refusal = "max-nodes";
            break;
        }
    }

    const add = (
        game: TreeState,
        onPlaced?: (anchor: TreeNode) => void,
    ): RepertoireMergeRefusalReason | null => {
        if (refusal !== null) return refusal;

        if (game.root.fen === merged.root.fen) {
            if (!getPosition(merged.root)) {
                unplaced++;
                return null;
            }
        } else {
            const [gameRootPos] = positionFromFen(game.root.fen);
            if (!gameRootPos) {
                unplaced++;
                return null;
            }
        }

        if (!rootSeeded && merged.root.children.length === 0) {
            rootSeeded = true;
            const seeded = defaultTree(game.root.fen);
            if (
                seeded.root.fen !== merged.root.fen ||
                seeded.root.halfMoves !== merged.root.halfMoves
            ) {
                copyAnnotationsToNewNode(seeded.root, merged.root);
                merged.root = seeded.root;
                merged.headers = { ...merged.headers, fen: merged.root.fen };
                merged.position = [];
                rootBoardState = getBoardState(merged.root.fen);
                changed = true;
            }
        }

        let anchor: { node: TreeNode; depth: number } | null = null;
        if (game.root.fen === merged.root.fen || getBoardState(game.root.fen) === rootBoardState) {
            anchor = { node: merged.root, depth: 0 };
        } else {
            const gameBoardState = getBoardState(game.root.fen);
            for (const item of treeIterator(merged.root)) {
                if (getBoardState(item.node.fen) === gameBoardState) {
                    anchor = { node: item.node, depth: item.position.length };
                    break;
                }
            }
        }
        if (!anchor) {
            unplaced++;
            return null;
        }
        onPlaced?.(anchor.node);
        onNode?.(anchor.node, game.root);

        if (mergeAnnotationsOntoExistingNode(anchor.node, game.root)) {
            changed = true;
        }

        const stack: Array<{
            targetParent: TreeNode;
            sourceParent: TreeNode;
            targetDepth: number;
        }> = [{ targetParent: anchor.node, sourceParent: game.root, targetDepth: anchor.depth }];

        while (stack.length > 0) {
            const { targetParent, sourceParent, targetDepth } = stack.pop()!;
            const childCount = sourceParent.children.length;
            if (childCount === 0) continue;

            let parentPos: Chess | null | undefined;
            const pushStart = stack.length;

            for (const sourceChild of sourceParent.children) {
                const directMatch =
                    sourceChild.move !== null
                        ? targetParent.children.find((candidate) =>
                              sameNormalMove(candidate.move, sourceChild.move),
                          )
                        : undefined;
                if (directMatch) {
                    onNode?.(directMatch, sourceChild);
                    if (mergeAnnotationsOntoExistingNode(directMatch, sourceChild)) {
                        changed = true;
                    }
                    stack.push({
                        targetParent: directMatch,
                        sourceParent: sourceChild,
                        targetDepth: targetDepth + 1,
                    });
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
                    onNode?.(existing, sourceChild);
                    if (mergeAnnotationsOntoExistingNode(existing, sourceChild)) {
                        changed = true;
                    }
                    stack.push({
                        targetParent: existing,
                        sourceParent: sourceChild,
                        targetDepth: targetDepth + 1,
                    });
                    continue;
                }

                const childDepth = targetDepth + 1;
                if (childDepth > MAX_TREE_DEPTH) {
                    refusal = "max-depth";
                    return refusal;
                }
                if (nodeCount + 1 > MAX_TREE_NODES) {
                    refusal = "max-nodes";
                    return refusal;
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
                onNode?.(newNode, sourceChild);

                targetParent.children.push(newNode);
                nodeCount++;
                added++;
                changed = true;

                stack.push({
                    targetParent: newNode,
                    sourceParent: sourceChild,
                    targetDepth: childDepth,
                });
            }

            // Reverse the slice pushed for this parent so children are visited in pre-order.
            for (let left = pushStart, right = stack.length - 1; left < right; left++, right--) {
                const tmp = stack[left];
                stack[left] = stack[right];
                stack[right] = tmp;
            }
        }

        return null;
    };

    const finish = (): RepertoireMergeResult => {
        if (refusal !== null) {
            return { ok: false, reason: refusal, message: refusalMessage(refusal) };
        }
        const sizeRefusal = repertoireSizeRefusal(merged);
        if (sizeRefusal !== null) {
            return { ok: false, reason: sizeRefusal, message: refusalMessage(sizeRefusal) };
        }

        return {
            ok: true,
            tree: merged,
            report: { added, unplaced },
            changed,
        };
    };

    return {
        add,
        finish,
    };
}

/**
 * Purely merges `games` into a clone of `target`.
 *
 * The input `target` and `games` are never mutated. Existing move order and main line never
 * change; a reply that differs from the existing ones is appended beside them.
 * Refuses without applying if the merged tree exceeds `MAX_TREE_NODES`, `MAX_TREE_DEPTH`,
 * `PGN_TEXT_MAX` serialized UTF-8 bytes, or `MAX_PGN_SCANNER_LINE_BYTES` on any physical line.
 */
export function mergeIntoRepertoire(
    target: TreeState,
    games: readonly TreeState[],
): RepertoireMergeResult {
    const merger = createRepertoireMerger(target);
    for (const game of games) {
        if (merger.add(game) !== null) {
            return merger.finish();
        }
    }
    return merger.finish();
}
