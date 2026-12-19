import type { BoundedGoMode } from "@/utils/engines";
import { formatMoveNumber } from "@/utils/format";
import { formatScore } from "@/utils/score";
import { type ReportSummary, type TreeNode, treeIteratorMainLine } from "@/utils/treeReducer";
import { truncateUtf8CodePoints } from "./reviewDocuments";

/** The bound of the evaluations' text, beside the review packet's own bound. */
export const MAX_REVIEW_EVALUATIONS_BYTES = 4 * 1024;

const encoder = new TextEncoder();
/** An engine is named by the player, at any length. */
const MAX_ENGINE_NAME_BYTES = 128;
const MILLISECONDS_PER_SECOND = 1000;

function limitText(goMode: BoundedGoMode): string {
    switch (goMode.t) {
        case "Time":
            return `${goMode.c / MILLISECONDS_PER_SECOND} s per position`;
        case "Depth":
            return `to depth ${goMode.c} per position`;
        case "Nodes":
            return `${goMode.c} nodes per position`;
    }
}

function median(sorted: readonly number[]): number {
    const middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1
        ? sorted[middle]
        : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

/** What made the review: the engine, its limit per position and the depths it reached. */
function sourceLine(
    nodes: readonly TreeNode[],
    summary: Pick<ReportSummary, "engine" | "goMode">,
): string {
    const depths = nodes
        .map((node) => node.depth)
        .filter((depth): depth is number => depth !== null)
        .sort((a, b) => a - b);
    const reached =
        depths.length > 0
            ? `, typical depth ${median(depths)} (from ${depths[0]} to ${depths[depths.length - 1]})`
            : "";
    return `The review was made by ${truncateUtf8CodePoints(summary.engine, MAX_ENGINE_NAME_BYTES)}, ${limitText(summary.goMode)}${reached}.`;
}

/**
 * The evaluation after every main-line move as the Coach reads it, under a line that says what
 * made the review: in pawns from White's view, mates as `+M3` and `-M3`, a missing value as `–`.
 * `root` is the main line with the review's evaluations. Within `maxBytes` whole moves are left
 * out from the end, and the text says how many.
 */
export function reviewEvaluationsText(
    root: TreeNode,
    summary: Pick<ReportSummary, "engine" | "goMode">,
    maxBytes: number = MAX_REVIEW_EVALUATIONS_BYTES,
): string {
    const nodes = Array.from(treeIteratorMainLine(root)).map(({ node }) => node);
    const value = (node: TreeNode) => (node.score ? formatScore(node.score.value) : "–");
    const head = [
        sourceLine(nodes, summary),
        `Evaluation after each move in pawns from White's view (before the first move ${value(nodes[0])}), White's move first:`,
    ].join("\n");

    const moves: string[] = [];
    for (const node of nodes.slice(1)) {
        if (node.halfMoves % 2 === 1 || moves.length === 0) {
            moves.push(`${formatMoveNumber(node.halfMoves)} ${value(node)}`);
        } else moves[moves.length - 1] += ` ${value(node)}`;
    }
    const write = (kept: number) => {
        const left = moves.length - kept;
        return [
            head,
            moves.slice(0, kept).join(" "),
            ...(left > 0
                ? [`The evaluations of the last ${left} moves were left out to keep this short.`]
                : []),
        ].join("\n");
    };
    let kept = moves.length;
    while (kept > 0 && encoder.encode(write(kept)).length > maxBytes) kept--;
    return write(kept);
}
