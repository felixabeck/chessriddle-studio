import { useEffect, useRef, useState } from "react";
import type { AiModelSelectionState } from "./AiModelSelection";

/** What is asked: a question held back goes out only while all of this is still the same. */
export type HeldQuestion = {
    conversation: string;
    text: string;
    pictures: readonly string[];
    /** A picture is being read, so the question is about to change. */
    busy: boolean;
};

type Held = HeldQuestion & { selection: AiModelSelectionState["selection"] };

/**
 * Send in a composer whose connection or model list is not there yet: the question stays in the
 * field, the connection is tried again, and the question goes out by itself once a model can
 * answer. It is let go, still in the field, when the player edits it, chooses another model or
 * opens another conversation, and when the connection fails for good; the composer then says why.
 * With nothing to wait for (the player has to choose), Send opens the model menu instead.
 */
export function useSendWhenConnected({
    selection,
    question,
    ready,
    send,
}: {
    selection: AiModelSelectionState;
    question: HeldQuestion;
    /** `send` takes the question now. */
    ready: boolean;
    send: () => void;
}) {
    const [menuOpened, setMenuOpened] = useState(false);
    const [held, setHeld] = useState<Held | null>(null);
    const { conversation, text, pictures, busy } = question;
    const { connecting, reconnect, chosen, selection: stored } = selection;
    const unchanged =
        held !== null &&
        held.conversation === conversation &&
        held.text === text &&
        held.pictures === pictures &&
        held.busy === busy &&
        held.selection === stored;

    const sendRef = useRef(send);
    sendRef.current = send;
    useEffect(() => {
        if (held === null) return;
        if (unchanged && !ready && connecting) return;
        setHeld(null);
        if (unchanged && ready) sendRef.current();
    }, [connecting, held, ready, unchanged]);

    return {
        /** No model can answer: Send goes through `holdOrChoose`. */
        blocked: !chosen.connection || !chosen.model,
        /** A question waits for the connection. */
        waiting: held !== null,
        holdOrChoose: () => {
            if (!connecting && !reconnect) {
                setMenuOpened(true);
                return;
            }
            reconnect?.();
            setHeld({ ...question, selection: stored });
        },
        menu: { opened: menuOpened, onChange: setMenuOpened },
    };
}
