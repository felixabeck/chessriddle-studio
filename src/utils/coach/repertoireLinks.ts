import type {
    IndexedRepertoireChapter,
    IndexedRepertoireFile,
    RepertoireChapterNode,
} from "@/state/repertoireIndex";
import { formatNumberedLine } from "@/utils/format";
import { type LineTitle, lineTitleOf } from "@/utils/lineTitle";

/**
 * Codes that let a Coach answer link into the repertoire. Studio writes one beside each repertoire
 * place it tells the Coach about (`repertoireMark`), the Coach copies it, and the finished answer's
 * codes are looked up again here. A code carries everything needed to check itself, so nothing is
 * remembered in between: `<file>` for a file, `<file>:<chapter>:<node>:<check>` for a place of a
 * chapter (node 0 is its start, which stands for the chapter). The check covers the chapter's
 * title, its start and the moves to the node: after an edit that moved the place, the code names
 * nothing instead of another place.
 */

/** What the inside of a repertoire mark starts with (`REPERTOIRE_MARK_PREFIX` in Rust). */
export const REPERTOIRE_MARK_PREFIX = "rep:";

const CODE_RADIX = 36;
const CODE_DIGITS = 4;
const FNV1A_32_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_32_PRIME = 0x01000193;

type MovesFromRoot = { moves: string[]; startHalfMoves: number };

/** The SAN moves from a chapter's start to node `nodeIndex`, with the start's half-move count. */
export function movesToNode(
    nodes: readonly RepertoireChapterNode[],
    nodeIndex: number,
): MovesFromRoot {
    const reversed: string[] = [];
    let current = nodeIndex;
    let startHalfMoves = nodes[nodeIndex].halfMoves;
    while (current >= 0) {
        const node = nodes[current];
        if (node.san !== null) reversed.push(node.san);
        startHalfMoves = node.halfMoves;
        current = node.parent;
    }
    reversed.reverse();
    return { moves: reversed, startHalfMoves };
}

/** The numbered moves from the chapter's start to the node. */
export function lineText(chapter: IndexedRepertoireChapter, nodeIndex: number): string {
    const { moves, startHalfMoves } = movesToNode(chapter.nodes, nodeIndex);
    return formatNumberedLine(moves, startHalfMoves);
}

/** Four base-36 characters of an FNV-1a hash: short enough to copy, enough to tell a change. */
function shortHash(text: string): string {
    let hash = FNV1A_32_OFFSET_BASIS;
    for (let index = 0; index < text.length; index++) {
        hash = Math.imul(hash ^ text.charCodeAt(index), FNV1A_32_PRIME);
    }
    return ((hash >>> 0) % CODE_RADIX ** CODE_DIGITS)
        .toString(CODE_RADIX)
        .padStart(CODE_DIGITS, "0");
}

/**
 * The chapter's title as the app shows it (`lineTitleOf`): its name (White, else the event) and its
 * idea (Black), else its number.
 */
export function chapterLabel(chapter: IndexedRepertoireChapter): string {
    return titleText(lineTitleOf(chapter.headers), chapter.chapter);
}

/** `title` of the chapter at `index` (from 0) on one line, else `fallback`: the chapter's number. */
export function titleText(
    { name, idea }: LineTitle,
    index: number,
    fallback = `Chapter ${index + 1}`,
): string {
    return [name, idea].filter(Boolean).join(" – ") || fallback;
}

function placeCheck(chapter: IndexedRepertoireChapter, nodeIndex: number): string {
    return shortHash(
        [
            chapterLabel(chapter),
            chapter.nodes[0].boardState,
            ...movesToNode(chapter.nodes, nodeIndex).moves,
        ].join("\n"),
    );
}

/** The mark that links to a repertoire file, or with `chapter` to a place of that chapter. */
export function repertoireMark(
    fileKey: string,
    chapter?: IndexedRepertoireChapter,
    nodeIndex = 0,
): string {
    const place = chapter
        ? `:${chapter.chapter + 1}:${nodeIndex}:${placeCheck(chapter, nodeIndex)}`
        : "";
    return `[[${REPERTOIRE_MARK_PREFIX}${shortHash(fileKey)}${place}]]`;
}

/** A code's parts: the file, and for a place the chapter's number, the node and the check. */
const CODE = /^([0-9a-z]{4})(?::(\d+):(\d+):([0-9a-z]{4}))?$/;

/** A place of the repertoire a code names; without `chapter` the file itself. */
export type RepertoirePlace = {
    file: IndexedRepertoireFile;
    chapter?: { indexed: IndexedRepertoireChapter; nodeIndex: number };
};

/**
 * What `code` (a mark's inside without its prefix) names in `files` now; `null` when it names
 * nothing, or when two files share its file part.
 */
export function repertoirePlaceOf(
    files: readonly IndexedRepertoireFile[],
    code: string,
): RepertoirePlace | null {
    const parts = CODE.exec(code);
    if (!parts) return null;
    const [, fileCode, chapterNumber, node, check] = parts;
    const named = files.filter((file) => shortHash(file.workspaceKey) === fileCode);
    if (named.length !== 1) return null;
    const file = named[0];
    if (chapterNumber === undefined) return { file };
    const indexed = file.chapters.find((chapter) => chapter.chapter + 1 === Number(chapterNumber));
    const nodeIndex = Number(node);
    if (!indexed?.nodes[nodeIndex] || placeCheck(indexed, nodeIndex) !== check) return null;
    return { file, chapter: { indexed, nodeIndex } };
}
