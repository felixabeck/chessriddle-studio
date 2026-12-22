import { isPrefix } from "@/utils/misc";
import type { RepertoireColor } from "@/state/repertoireColorRule";
import { getBoardState, getMemoizedBoardStateMap, type TreeNode } from "@/utils/treeReducer";

export type OpenMoveLine = {
    path: readonly number[];
    rootKey: string;
    moveOrder: string;
    chapter?: number;
};

export type OpenChapterOccurrence = {
    path: number[];
    hasContinuation: boolean;
};

export type FileChapterOccurrence = {
    chapter: number;
    chapterName: string;
    path: number[];
    hasContinuation: boolean;
    rootKey: string;
    moveOrder: string;
    /** The chapter's colour: its own, else its file's. */
    color: RepertoireColor;
    /** The game's date and result as its file has them, absent when unknown. */
    date?: string;
    result?: string;
};

export type TranspositionTarget =
    | { scope: "chapter"; path: number[] }
    | { scope: "file"; chapter: number; chapterName: string; path: number[] };

/**
 * Derives the normalized root position key and SAN move sequence along `path` so the target rule
 * can reject shared move orders from the same starting position across chapters.
 */
export function getMoveLine(
    root: TreeNode,
    path: readonly number[],
): { rootKey: string; moveOrder: string } {
    const sans: string[] = [];
    let current = root;
    for (const index of path) {
        const next = current.children[index];
        if (!next) break;
        sans.push(next.san ?? "");
        current = next;
    }
    return {
        rootKey: getBoardState(root.fen),
        moveOrder: sans.join(" "),
    };
}

/**
 * The occurrences a transposition of `move` may lead to, in preference order: the open chapter's
 * occurrences in tree order (excluding the move's own line), then other chapters by chapter number,
 * each in tree order (excluding the open chapter's own number and occurrences reached by the same
 * moves from the same starting position). With `sameMovesColor`, an occurrence reached by the same
 * moves in a chapter of that colour is kept: in a repertoire it continues the same line.
 */
function* transpositionCandidates(
    move: OpenMoveLine,
    openOccurrences: readonly OpenChapterOccurrence[],
    fileOccurrences: readonly FileChapterOccurrence[],
    sameMovesColor?: RepertoireColor,
): Generator<{ target: TranspositionTarget; hasContinuation: boolean }> {
    if (move.path.length === 0) return;
    const movePath = [...move.path];

    for (const candidate of openOccurrences) {
        if (isPrefix(candidate.path, movePath) || isPrefix(movePath, candidate.path)) {
            continue;
        }
        yield {
            target: { scope: "chapter", path: candidate.path },
            hasContinuation: candidate.hasContinuation,
        };
    }

    let orderedFileOccurrences = fileOccurrences;
    for (let i = 1; i < fileOccurrences.length; i++) {
        if (fileOccurrences[i].chapter < fileOccurrences[i - 1].chapter) {
            orderedFileOccurrences = [...fileOccurrences].sort((a, b) => a.chapter - b.chapter);
            break;
        }
    }

    for (const candidate of orderedFileOccurrences) {
        if (move.chapter !== undefined && candidate.chapter === move.chapter) continue;
        if (isSameLine(move, candidate) && candidate.color !== sameMovesColor) continue;
        yield {
            target: {
                scope: "file",
                chapter: candidate.chapter,
                chapterName: candidate.chapterName,
                path: candidate.path,
            },
            hasContinuation: candidate.hasContinuation,
        };
    }
}

/**
 * Picks the transposition target for a move among occurrences in the open chapter and other
 * chapters of the same file, in `transpositionCandidates` order: the first candidate that has a
 * continuation, else the first candidate.
 */
export function getTranspositionTarget(
    move: OpenMoveLine,
    openOccurrences: readonly OpenChapterOccurrence[],
    fileOccurrences: readonly FileChapterOccurrence[] = [],
): TranspositionTarget | undefined {
    let firstCandidate: TranspositionTarget | undefined;
    for (const { target, hasContinuation } of transpositionCandidates(
        move,
        openOccurrences,
        fileOccurrences,
    )) {
        if (hasContinuation) return target;
        firstCandidate ??= target;
    }
    return firstCandidate;
}

/** Whether `occurrence` is reached by the same moves from the same starting position as `move`. */
export function isSameLine(move: OpenMoveLine, occurrence: FileChapterOccurrence): boolean {
    return occurrence.rootKey === move.rootKey && occurrence.moveOrder === move.moveOrder;
}

/**
 * Whether the position a move reaches goes on somewhere its transposition marker can lead: some
 * candidate of `getTranspositionTarget` has a continuation. With `color` (the open game's, in a
 * repertoire file) another chapter of that colour that plays on after the same moves counts too:
 * the line goes on there (f-20261212-07, G5).
 */
export function continuesElsewhere(
    move: OpenMoveLine,
    openOccurrences: readonly OpenChapterOccurrence[],
    fileOccurrences: readonly FileChapterOccurrence[] = [],
    color?: RepertoireColor,
): boolean {
    for (const { hasContinuation } of transpositionCandidates(
        move,
        openOccurrences,
        fileOccurrences,
        color,
    )) {
        if (hasContinuation) return true;
    }
    return false;
}

/** The other chapters' occurrences of a board state, seen from the open chapter `chapter`. */
export type FileOccurrenceLookup = {
    chapter: number;
    occurrences: (boardState: string) => FileChapterOccurrence[];
    /** The open game's colour, in a repertoire file only (the open-variation rule reads it). */
    color?: RepertoireColor;
};

/**
 * The inputs of the transposition rule for the move at `path`: the move's line and every other
 * occurrence of its position in the open chapter and, with `file`, in the file's other chapters.
 */
export function transpositionInputs(
    root: TreeNode,
    path: readonly number[],
    fen: string,
    file?: FileOccurrenceLookup | null,
): {
    move: OpenMoveLine;
    openOccurrences: OpenChapterOccurrence[];
    fileOccurrences: FileChapterOccurrence[];
} {
    const boardState = getBoardState(fen);
    const boardStateMap = getMemoizedBoardStateMap(root);
    const openOccurrences = Object.hasOwn(boardStateMap, boardState)
        ? boardStateMap[boardState].map((entry) => ({
              path: entry.path,
              hasContinuation: entry.node.children.length > 0,
          }))
        : [];
    const fileOccurrences = file ? file.occurrences(boardState) : [];
    // The move order only separates a shared opening in another chapter from a transposition.
    const moveLine =
        fileOccurrences.length > 0 ? getMoveLine(root, path) : { rootKey: "", moveOrder: "" };
    return {
        move: { path, ...moveLine, chapter: file?.chapter },
        openOccurrences,
        fileOccurrences,
    };
}
