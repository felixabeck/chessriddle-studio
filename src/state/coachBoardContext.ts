import { getDefaultStore } from "jotai";
import type { DatabaseHandle, EngineOption, EngineHandle } from "@/bindings";
import { normalizeEngineOptions } from "@/components/engines/engineOptions";
import { boardTurnGame } from "@/utils/coachContext";
import type { LocalEngine } from "@/utils/engines";
import type { GameHeaders, TreeNode } from "@/utils/treeReducer";
import { getDatabases } from "@/utils/db";
import { coachLookupAtom } from "./atoms/coachLookup";
import { coachReferenceDb } from "./coachLookup";
import { repertoireContext } from "./repertoireIndex";

/** What a turn at the board is told and asks for, besides its question and history. */
export type BoardTurnContext = {
    startFen: string;
    moves: string[];
    game: string;
    engine: EngineHandle;
    engineId: string;
    uciOptions: EngineOption[];
    referenceDb?: DatabaseHandle;
    repertoire?: string;
    repertoirePartial: boolean;
};

/**
 * The context of a turn at the board, assembled once for the board's own turn and for a personal
 * turn with a board part (step 4, K1): what the repertoire files play from the position the
 * question is about, then the game within the board's 24 KiB, the Coach's engine with its options
 * and the reference database, unless the player switched it off for the Coach (step 18, E).
 * `abandoned` is asked after the waits; `null` means the turn must not start.
 */
export async function boardTurnContext(
    board: {
        root: TreeNode;
        headers: GameHeaders;
        /** The position the question is about: its FEN and its path in the tree. */
        fen: string;
        path: readonly number[];
        engine: LocalEngine;
        referenceDb: DatabaseHandle | null;
    },
    abandoned: () => boolean,
): Promise<BoardTurnContext | null> {
    const [repertoire, referenceDb] = await Promise.all([
        repertoireContext(board.fen),
        coachReferenceDb(
            board.referenceDb,
            getDefaultStore().get(coachLookupAtom),
            async () => (await getDatabases()).databases,
        ),
    ]);
    if (abandoned()) return null;
    return {
        ...boardTurnGame(board.root, board.headers, board.path),
        engine: board.engine.handle,
        engineId: board.engine.id,
        uciOptions: normalizeEngineOptions(board.engine.settings ?? []),
        referenceDb: referenceDb ?? undefined,
        repertoire: repertoire.text ?? undefined,
        repertoirePartial: repertoire.partial,
    };
}
