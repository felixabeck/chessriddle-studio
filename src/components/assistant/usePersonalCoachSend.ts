import { useRouterState } from "@tanstack/react-router";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { useCallback, useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { DatabaseHandle, PersonalTurnWork } from "@/bindings";
import type { AiModelSelectionState } from "@/components/panels/coach/AiModelSelection";
import { effectiveOwnNamesAtom, fileWorkspaceAtom, tabsAtom } from "@/state/atoms";
import {
    personalCoachNoticeAcceptedAtom,
    personalRunningTurnAtom,
    personalWaitingQuestionAtom,
} from "@/state/personalCoach";
import {
    addWaitingQuestion,
    retargetWaitingQuestion,
    type PersonalSendRequest,
    sendPersonalCoachMessage,
    type WaitingQuestionRefusal,
} from "@/state/personalCoachTurns";
import type { PersonalBoardSend } from "@/state/personalCoachBoard";
import { shownTree } from "@/state/store/shownTree";
import type { TreeStore } from "@/state/store/tree";
import { pageKindOf } from "@/utils/coach/pageKind";
import type { LocalEngine } from "@/utils/engines";
import { gameOriginKey } from "@/utils/tabs";
import { stopReading } from "./coachReading";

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
    /** As `ready`, except that the chosen connection has not accepted the notice yet. */
    needsNotice: boolean;
    /** A personal Coach turn is running in this window. */
    running: boolean;
    /**
     * Sends `text` into the current conversation and ends the reading of an earlier answer; does
     * nothing unless `ready` and idle. At the board, `debrief` marks the debrief's first message
     * (K3), and `boardSend` is a board part the start procedure already built (K5).
     */
    send: (text: string, options?: PersonalSendOptions) => void;
    /**
     * Lets a question from the composer or from Explain wait for the running answer (2026-12-10);
     * it goes out when that answer ends. Returns why it could not wait, or `null` when it waits,
     * which also ends the reading of an earlier answer. A board question carries the board as it
     * is now, or `boardSend` when it was asked earlier.
     */
    wait: (
        text: string,
        pictures?: string[],
        boardSend?: PersonalBoardSend,
    ) => WaitingQuestionRefusal | "notReady" | null;
};

export type PersonalSendOptions = {
    debrief?: boolean;
    boardSend?: PersonalBoardSend;
    /** The piece of work the first message begins (K5); practice feedback may begin at the board. */
    work?: PersonalTurnWork;
    /** A pattern review's games packet, read before its start question. */
    gamesPacket?: string;
    /** The stored practice session of a `practiceFeedback` start (f-20261212-03). */
    practiceSession?: string;
    /** The question's pictures from the composer, sent with it once. */
    pictures?: string[];
};

/** What a question from a board panel is about: the game and the position as they are now. */
export function personalBoardSend(
    atoms: ReturnType<typeof useAtomStore>,
    board: PersonalCoachBoardContext,
    debrief: boolean,
): PersonalBoardSend | null {
    if (!board.engine) return null;
    const state = board.tree.getState();
    // The game as the board shows it: moves played in Read beside a repertoire included (row 75).
    const shown = shownTree(state);
    const tab = atoms.get(tabsAtom).find((candidate) => candidate.value === board.tab);
    return {
        tab: board.tab,
        ...(tab ? { origin: gameOriginKey(tab.gameOrigin) } : {}),
        tree: board.tree,
        documentId: state.documentId,
        root: shown.root,
        headers: state.headers,
        fen: state.currentNode().fen,
        path: [...shown.position],
        engine: board.engine,
        referenceDb: board.referenceDb,
        summary: state.report.summary ?? null,
        ownNames: atoms.get(effectiveOwnNamesAtom),
        workspace: atoms.get(fileWorkspaceAtom),
        debrief,
    };
}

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
    const chosenComplete = Boolean(chosen.connection && chosen.model && (!board || board.engine));
    const ready = chosenComplete && connectionAccepted;
    // Everything is chosen, but this connection has not accepted the notice yet: a question asks
    // for it first and nothing is sent before it is accepted.
    const needsNotice = chosenComplete && !connectionAccepted;
    const connection = chosen.connection?.handle ?? null;
    const model = chosen.model?.id ?? null;
    const { effort } = chosen;
    const language = i18n.language;

    // A question that waits goes to the model this panel shows, also when it was chosen after
    // asking.
    const waiting = useAtomValue(personalWaitingQuestionAtom);
    const { selection: stored } = selection;
    useEffect(() => {
        if (!waiting || !ready || !connection || !model) return;
        retargetWaitingQuestion(atoms, stored, { connection, model, effort });
    }, [atoms, connection, effort, model, ready, stored, waiting]);

    // The request a question goes out with, sent now or after the running answer.
    const requestOf = useCallback(
        (text: string, options?: PersonalSendOptions): PersonalSendRequest | null => {
            // Pictures alone are a question too.
            const asksSomething = text !== "" || (options?.pictures?.length ?? 0) > 0;
            if (!ready || !asksSomething || !connection || !model) return null;
            let boardSend: PersonalBoardSend | undefined;
            if (board) {
                const built =
                    options?.boardSend ??
                    personalBoardSend(atoms, board, options?.debrief ?? false);
                if (!built) return null;
                boardSend = built;
            }
            return {
                question: text,
                ...(options?.pictures?.length ? { pictures: options.pictures } : {}),
                connection,
                model,
                effort,
                language,
                page: pageKindOf(pathname),
                ...(boardSend ? { board: boardSend } : {}),
                ...(options?.work ? { work: options.work } : {}),
                ...(options?.gamesPacket !== undefined ? { gamesPacket: options.gamesPacket } : {}),
                ...(options?.practiceSession ? { practiceSession: options.practiceSession } : {}),
            };
        },
        [atoms, board, connection, effort, language, model, pathname, ready],
    );

    const send = useCallback(
        (text: string, options?: PersonalSendOptions) => {
            if (running) return;
            const request = requestOf(text, options);
            if (!request) return;
            stopReading(atoms);
            void sendPersonalCoachMessage(atoms, request);
            board?.onSent?.();
        },
        [atoms, board, requestOf, running],
    );

    const wait = useCallback(
        (text: string, pictures?: string[], boardSend?: PersonalBoardSend) => {
            const request = requestOf(text, { pictures, boardSend });
            if (!request) return "notReady" as const;
            const refusal = addWaitingQuestion(atoms, request);
            if (refusal !== null) return refusal;
            stopReading(atoms);
            board?.onSent?.();
            return null;
        },
        [atoms, board, requestOf],
    );

    return { connectionAccepted, ready, needsNotice, running, send, wait };
}
