import type { DatabaseHandle, PersonalBoardInput } from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { computeAnalysisKeyFromRoot } from "@/utils/coach/reviewDocuments";
import type { LocalEngine } from "@/utils/engines";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";
import { boardTurnContext } from "./coachBoardContext";
import type { TreeStore } from "./store/tree";

/**
 * What the Coach in a board panel sends with a question (step 4, K1): the tab and its tree store,
 * the game as it was when the question was sent, the position the question is about, the Coach's
 * engine and the reference database.
 */
export type PersonalBoardSend = {
    tab: string;
    /** The tab's tree store the part is built from; a retired store ends the turn. */
    tree: TreeStore;
    root: TreeNode;
    headers: GameHeaders;
    /** The position the question is about: its FEN and its path in the tree when it was sent. */
    fen: string;
    path: number[];
    engine: LocalEngine;
    referenceDb: DatabaseHandle | null;
};

/**
 * Builds the board part of a personal turn with the board turn's own assembly
 * (`boardTurnContext`) and adds the tab and the game's analysis key. `abandoned` is asked after
 * every wait; `null` means the turn must not start. Loaded on demand, so the window's shell does
 * not carry it.
 */
export async function buildPersonalBoardInput(
    board: PersonalBoardSend,
    abandoned: () => boolean,
): Promise<PersonalBoardInput | null> {
    const context = await boardTurnContext(board, abandoned);
    if (!context) return null;
    // Without a key the game note cannot be looked up; the native side then says so instead of
    // claiming that there is none.
    const analysisKey = await computeAnalysisKeyFromRoot(board.root).catch((cause: unknown) => {
        warnSafely(
            `Personal Coach: the analysis key of the board's game failed (${String(cause)})`,
        );
        return null;
    });
    if (abandoned()) return null;
    return {
        tab: board.tab,
        ...context,
        ...(analysisKey ? { analysisKey } : {}),
    };
}
