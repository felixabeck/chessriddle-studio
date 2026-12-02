import type { DatabaseHandle, FileWorkspaceHandle, PersonalBoardInput } from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { reviewPacketFromGame } from "@/utils/coach/reviewPacket";
import { getMainLine } from "@/utils/chess";
import { computeAnalysisKeyFromRoot } from "@/utils/coach/reviewDocuments";
import type { LocalEngine } from "@/utils/engines";
import { compareGameToRepertoire, resolveUserSide } from "@/utils/gameReviewRepertoire";
import type { GameHeaders, ReportSummary, TreeNode } from "@/utils/treeReducer";
import { boardTurnContext } from "./coachBoardContext";
import { matchUserSide } from "./ownGamesIdentity";
import { readRepertoireIndex } from "./repertoireIndex";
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
    /** The tab's review when the question was sent; the packet exists only while it is current. */
    summary: ReportSummary | null;
    /** The user's own names, for the user's side (step 1's rule). */
    ownNames: ReadonlySet<string>;
    /** The files workspace whose repertoire the packet compares the game with. */
    workspace: FileWorkspaceHandle | null;
    /** The turn is the debrief's first message (K3). */
    debrief: boolean;
    /** The analysis key the board part was built with; set when the part is built. */
    analysisKey?: string;
    /**
     * The board part, already built by the start procedure before it asked its question (K5), so
     * a part that cannot be built leaves the conversation as it was.
     */
    prepared?: PersonalBoardInput;
};

/**
 * The longest main line a personal turn carries, the native bound of the board's moves
 * (`MAX_TURN_PLIES` in `src-tauri/src/coach/mod.rs`). A longer one is sent empty: the turn then
 * has no game moves to start a tool call from (step 11b, T1).
 */
export const MAX_PERSONAL_MAINLINE_PLIES = 2000;

/** A main line as a personal turn carries it: none when it is longer than the bound. */
export function boundedMainLine(mainline: string[]): string[] {
    return mainline.length > MAX_PERSONAL_MAINLINE_PLIES ? [] : mainline;
}

/** The review packet of the board's game (K2), or `undefined` when its review is not current. */
function boardReviewPacket(board: PersonalBoardSend): string | undefined {
    // The repertoire comparison needs a side to compare and falls back as the Review panel does
    // (`resolveUserSide`); the packet itself names the user's side only when step 1's rule
    // (`matchUserSide`) knows it, and says "not known" otherwise (K2).
    const snapshot = readRepertoireIndex(board.workspace);
    const repertoire = snapshot
        ? compareGameToRepertoire(
              board.root,
              snapshot,
              resolveUserSide(board.headers, board.ownNames),
          )
        : null;
    return (
        reviewPacketFromGame({
            root: board.root,
            headers: board.headers,
            summary: board.summary,
            userSide: matchUserSide(board.headers.white, board.headers.black, board.ownNames),
            repertoire,
        }) ?? undefined
    );
}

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
    const reviewPacket = boardReviewPacket(board);
    return {
        tab: board.tab,
        ...context,
        // Only the personal Coach starts a tool call from a move of the game; the board Coach's
        // own turn (`boardTurnContext`) does not carry it.
        mainline: boundedMainLine(getMainLine(board.root)),
        ...(analysisKey ? { analysisKey } : {}),
        ...(reviewPacket ? { reviewPacket } : {}),
        debrief: board.debrief,
    };
}
