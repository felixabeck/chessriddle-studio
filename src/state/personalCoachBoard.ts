import { classifyReviewTimeControl } from "@/utils/timeControl";
import type {
    BoardNoteGameInput,
    DatabaseHandle,
    FileWorkspaceHandle,
    PersonalBoardInput,
} from "@/bindings";
import { warnSafely } from "@/platform/errors";
import { gameClockTimes } from "@/utils/coach/clockTimes";
import { reviewPacketFromGame } from "@/utils/coach/reviewPacket";
import { getMainLine } from "@/utils/chess";
import { cutGameMetaField } from "@/utils/coach/notebook";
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
    /** Which game the tab held when the question was sent (`gameOriginKey`). */
    origin?: string;
    /** The tab's tree store the part is built from; a retired store ends the turn. */
    tree: TreeStore;
    /** The game the store held when the question was sent: stepping keeps the tab and its store. */
    documentId: number;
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

/**
 * The header of the board's game for a game note the Coach writes with game `board` (area 1), cut
 * as the note dialog cuts it; the game itself is the board part's start position and main line.
 */
export function boardNoteGame(headers: GameHeaders): BoardNoteGameInput {
    const timeClass = classifyReviewTimeControl(headers.time_control);
    return {
        white: cutGameMetaField(headers.white),
        black: cutGameMetaField(headers.black),
        date: cutGameMetaField(headers.date ?? ""),
        result: cutGameMetaField(headers.result),
        event: cutGameMetaField(headers.event),
        orientation: headers.orientation === "black" ? "black" : "white",
        ...(timeClass ? { timeClass } : {}),
    };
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
    const clockTimes = gameClockTimes(board.root, board.headers);
    const reviewPacket = boardReviewPacket(board);
    // Without a key the native side cannot check the note's game, so none is offered.
    const noteGame = analysisKey ? boardNoteGame(board.headers) : undefined;
    return {
        tab: board.tab,
        ...context,
        // Only the personal Coach starts a tool call from a move of the game; the board Coach's
        // own turn (`boardTurnContext`) does not carry it.
        mainline: boundedMainLine(getMainLine(board.root)),
        ...(analysisKey ? { analysisKey } : {}),
        ...(clockTimes ? { clockTimes } : {}),
        ...(reviewPacket ? { reviewPacket } : {}),
        debrief: board.debrief,
        ...(noteGame ? { noteGame } : {}),
    };
}
