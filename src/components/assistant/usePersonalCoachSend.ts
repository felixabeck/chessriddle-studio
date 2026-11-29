import { useRouterState } from "@tanstack/react-router";
import { useAtomValue, useStore as useAtomStore } from "jotai";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { AiModelSelectionState } from "@/components/panels/coach/AiModelSelection";
import { personalCoachNoticeAcceptedAtom, personalRunningTurnAtom } from "@/state/personalCoach";
import { sendPersonalCoachMessage } from "@/state/personalCoachTurns";
import { pageKindOf } from "@/utils/coach/pageKind";

export type PersonalCoachSend = {
    /** The chosen connection has the player's agreement for the personal coach. */
    connectionAccepted: boolean;
    /** Connection and model are chosen and agreed to; `send` also waits until no turn is running. */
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
 * errors appear in the panel.
 */
export function usePersonalCoachSend(selection: AiModelSelectionState): PersonalCoachSend {
    const { i18n } = useTranslation();
    const pathname = useRouterState({ select: (state) => state.location.pathname });
    const atoms = useAtomStore();
    const accepted = useAtomValue(personalCoachNoticeAcceptedAtom);
    const running = useAtomValue(personalRunningTurnAtom) !== null;
    const { chosen } = selection;

    const connectionAccepted = Boolean(
        chosen.connection && accepted.includes(chosen.connection.handle),
    );
    const ready = Boolean(chosen.connection && chosen.model && connectionAccepted);
    const connection = chosen.connection?.handle ?? null;
    const model = chosen.model?.id ?? null;
    const { effort } = chosen;
    const language = i18n.language;

    const send = useCallback(
        (text: string) => {
            if (!ready || running || text === "" || !connection || !model) return;
            void sendPersonalCoachMessage(atoms, {
                question: text,
                connection,
                model,
                effort,
                language,
                page: pageKindOf(pathname),
            });
        },
        [atoms, connection, effort, language, model, pathname, ready, running],
    );

    return { connectionAccepted, ready, running, send };
}
