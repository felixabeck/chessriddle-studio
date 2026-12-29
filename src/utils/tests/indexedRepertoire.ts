import { Chess } from "chessops/chess";
import { makeFen, parseFen } from "chessops/fen";
import { parseSan } from "chessops/san";
import type {
    IndexedRepertoireChapter,
    IndexedRepertoireFile,
    RepertoireChapterNode,
    RepertoireSnapshot,
} from "@/state/repertoireIndex";
import { getBoardState } from "@/utils/treeReducer";

/** A chapter whose main line is the first of `lines`; each further line branches from the start. */
export function indexedChapter(
    index: number,
    lines: string[],
    headers: Partial<IndexedRepertoireChapter["headers"]> = {},
    fen?: string,
): IndexedRepertoireChapter {
    const start = fen ? Chess.fromSetup(parseFen(fen).unwrap()).unwrap() : Chess.default();
    const halfMoves = (start.fullmoves - 1) * 2 + (start.turn === "black" ? 1 : 0);
    const nodes: RepertoireChapterNode[] = [
        {
            boardState: getBoardState(makeFen(start.toSetup())),
            parent: -1,
            san: null,
            path: [],
            halfMoves,
            hasContinuation: lines.length > 0,
        },
    ];
    lines.forEach((line, branch) => {
        const position = start.clone();
        let parent = 0;
        line.split(" ").forEach((san, ply, all) => {
            position.play(parseSan(position, san)!);
            nodes.push({
                boardState: getBoardState(makeFen(position.toSetup())),
                parent,
                san,
                path: [branch, ...Array(ply).fill(0)],
                halfMoves: halfMoves + ply + 1,
                hasContinuation: ply < all.length - 1,
            });
            parent = nodes.length - 1;
        });
    });
    return { chapter: index, headers: headers as IndexedRepertoireChapter["headers"], nodes };
}

/** A readable file whose key, label and path are all `workspaceKey`. */
export function indexedRepertoireFile(
    workspaceKey: string,
    chapters: IndexedRepertoireChapter[],
): IndexedRepertoireFile {
    return {
        workspaceKey,
        file: { name: workspaceKey } as never,
        label: workspaceKey,
        path: workspaceKey,
        chapters,
        partial: false,
    };
}

/** A complete reading of one White repertoire that holds `line`. */
export function whiteRepertoireSnapshot(line: string, signature = "read-1"): RepertoireSnapshot {
    const chapter = indexedChapter(0, [line], { orientation: "white" });
    const files = [indexedRepertoireFile("Sicilian.pgn", [chapter])];
    return { files, partial: false, partialReason: null, signature };
}
