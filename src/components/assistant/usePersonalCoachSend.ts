import { useRouterState } from "@tanstack/react-router";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle } from "@/bindings";
import type { AiModelSelectionState } from "@/components/panels/coach/AiModelSelection";
import { personalCoachNoticeAcceptedAtom, personalRunningTurnAtom } from "@/state/personalCoach";
import { sendPersonalCoachMessage } from "@/state/personalCoachTurns";
import type { TreeStore } from "@/state/store/tree";
import { pageKindOf } from "@/utils/coach/pageKind";
import type { LocalEngine } from "@/utils/engines";

/**
 * Where the Coach is shown in a board panel (step 4, K1): the tab and its game, the Coach's engine
 * (`null` when none is usable, `undefined` while the engine list loads) and the reference
 * database. A question sent from there carries the board part.
 */
export type PersonalCoachBoardContext = {
    tab: string;
    tree: TreeStore;
    engine: LocalEngine | null | undefined;
    referenceDb: DatabaseHandle | null;
    /** Called after a question was sent, so the repertoire index is brought up to date. */
    onSent?: () => void;
};

export type PersonalCoachSend = {
    /** The chosen connection has the player's agreement for the personal coach. */
    connectionAccepted: boolean;
    /**
     * Connection and model are chosen and agreed to, and at the board an engine is there; `send`
     * also waits until no turn is running.
     */
    ready: boolean;
    /** A personal Coach turn is running in this window. */
    running: boolean;
    /** Sends `text` into the current conversation; does nothing unless `ready` and idle. */
    send: (text: string) => void;
};

/**
 * The one way a question reaches the personal Coach: the panel's composer and every button that
 * asks the Coach something from a page send through it, into the current conversation, so the
 * agreement check and the running-turn guard are the same everywhere, and the turn's answer and
 * errors appear in the panel. With `board`, the question carries the board part.
 */
export function usePersonalCoachSend(
    selection: AiModelSelectionState,
    board?: PersonalCoachBoardContext,
): PersonalCoachSend {
    const { i18n } = useTranslation();
    const pathname = useRouterState({ select: (state) => state.location.pathname });
    const atoms = useAtomStore();
    const accepted = useAtomValue(personalCoachNoticeAcceptedAtom);
    const running = useAtomValue(personalRunningTurnAtom) !== null;
    const { chosen } = selection;

    const connectionAccepted = Boolean(
        chosen.connection && accepted.includes(chosen.connection.handle),
    );
    const ready = Boolean(
        chosen.connection && chosen.model && connectionAccepted && (!board || board.engine),
    );
    const connection = chosen.connection?.handle ?? null;
    const model = chosen.model?.id ?? null;
    const { effort } = chosen;
    const language = i18n.language;

    const send = useCallback(
        (text: string) => {
            if (!ready || running || text === "" || !connection || !model) return;
            let boardSend;
            if (board) {
                if (!board.engine) return;
                // The game and the position as they are now: the question is about them.
                const state = board.tree.getState();
                boardSend = {
                    tab: board.tab,
                    tree: board.tree,
                    root: state.root,
                    headers: state.headers,
                    fen: state.currentNode().fen,
                    path: [...state.position],
                    engine: board.engine,
                    referenceDb: board.referenceDb,
                };
            }
            void sendPersonalCoachMessage(atoms, {
                question: text,
                connection,
                model,
                effort,
                language,
                page: pageKindOf(pathname),
                ...(boardSend ? { board: boardSend } : {}),
            });
            board?.onSent?.();
        },
        [atoms, board, connection, effort, language, model, pathname, ready, running],
    );

    return { connectionAccepted, ready, running, send };
}
