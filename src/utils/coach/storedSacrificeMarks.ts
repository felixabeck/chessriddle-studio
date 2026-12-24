import { tauri } from "@/platform/tauri";
import type { BasicAnnotation } from "@/utils/annotation";
import { getPlayedLine } from "@/utils/chess";
import type { DerivedReport } from "@/utils/gameReview";
import { punishesError } from "@/utils/score";
import { type TreeNode, treeIteratorPlayedLine } from "@/utils/treeReducer";

const isSacrificeMark = (mark: BasicAnnotation | null) => mark === "!!" || mark === "!?";

/**
 * Takes `!!` and `!?` off the moves of a stored report that are no sacrifice by today's rule.
 * Reports stored before it called material lost whatever was played a sacrifice.
 * Without the sacrifice `judgeReport` gives `!` or nothing in place of `!!`, and nothing in place
 * of `!?`; the stored evaluations decide it, so the engine does not run again. A report of today's
 * rule comes back unchanged. A failed lookup rejects: the caller decides what uncorrected marks
 * may be used for.
 */
export async function correctStoredSacrificeMarks(
    derived: DerivedReport,
    root: TreeNode,
    readFlags: (fen: string, moves: string[]) => Promise<boolean[]> = (fen, moves) =>
        tauri.reportSacrificeFlags(fen, moves),
): Promise<DerivedReport> {
    if (!derived.marks.some(isSacrificeMark)) return derived;
    const flags = await readFlags(root.fen, getPlayedLine(root));
    const nodes = Array.from(treeIteratorPlayedLine(root), ({ node }) => node);
    const scoreAt = (index: number) => derived.evaluations[index]?.score?.value;
    const marks = derived.marks.map((mark, index) => {
        if (!isSacrificeMark(mark) || flags[index] !== false) return mark;
        const before = scoreAt(index - 1);
        const color = nodes[index].halfMoves % 2 === 1 ? "white" : "black";
        return mark === "!!" && before && punishesError(before, scoreAt(index - 2), color)
            ? "!"
            : null;
    });
    return { ...derived, marks };
}
