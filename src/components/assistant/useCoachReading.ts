import { useAtomValue, useStore as useAtomStore } from "jotai";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { warn } from "@/platform/native";
import { tauriSubscriptions } from "@/platform/tauri";
import { coachReadAloudAtom, coachVoiceSpeedAtom } from "@/state/atoms";
import type { PersonalMessage } from "@/state/personalCoach";
import {
    applyPlaybackEvent,
    coachReadingAtom,
    readAnswer,
    shouldReadAloud,
    stopReading,
    syncReadingSpeed,
    voiceQuestionIdsAtom,
} from "./coachReading";
import { voiceInputAtom } from "./coachVoiceInput";

/** The question an answer at `index` replies to: the user message before it. */
export function questionBefore(
    messages: readonly PersonalMessage[],
    index: number,
): PersonalMessage | null {
    for (let at = index - 1; at >= 0; at -= 1) {
        if (messages[at].role === "user") return messages[at];
    }
    return null;
}

/**
 * The Coach's reading while its panel is shown: playback events reach the current job, Esc stops
 * it, a new voice speed applies to it at once, closing the Coach or changing the conversation stops it, and an answer that completes while
 * the panel is shown is read by itself when "Read answers aloud" says so and no question is being
 * dictated.
 */
export function useCoachReading(conversationId: string, messages: readonly PersonalMessage[]) {
    const store = useAtomStore();
    const { i18n } = useTranslation();
    const reading = useAtomValue(coachReadingAtom);

    useEffect(() => {
        let unlisten: (() => void) | null = null;
        let disposed = false;
        tauriSubscriptions
            .speechPlayback((event) => applyPlaybackEvent(store, event.payload))
            .then((stop) => {
                if (disposed) stop();
                else unlisten = stop;
            })
            .catch((error: unknown) => {
                // Without the events a reading cannot show its progress; the speaker still stops it.
                warn(`speech playback events are not available: ${String(error)}`);
            });
        return () => {
            disposed = true;
            unlisten?.();
            stopReading(store);
        };
    }, [store]);

    useEffect(() => {
        if (!reading) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") stopReading(store);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [reading, store]);

    const speed = useAtomValue(coachVoiceSpeedAtom);
    const status = reading?.status;
    useEffect(() => {
        if (status) syncReadingSpeed(store);
    }, [speed, status, store]);

    // Another conversation: what was read belongs to the one left.
    useEffect(() => () => stopReading(store), [conversationId, store]);

    // The answers there already when the panel opened (or the conversation changed) are not read
    // by themselves; only one completing while it is shown.
    const seen = useRef<Set<string> | null>(null);
    useEffect(() => {
        seen.current = null;
    }, [conversationId]);
    useEffect(() => {
        if (seen.current === null) {
            seen.current = new Set(messages.map((message) => message.id));
            return;
        }
        messages.forEach((message, index) => {
            if (seen.current!.has(message.id)) return;
            seen.current!.add(message.id);
            if (message.role !== "assistant" || message.state !== "completed") return;
            const question = questionBefore(messages, index);
            const askedByVoice =
                question !== null && store.get(voiceQuestionIdsAtom).has(question.id);
            if (!shouldReadAloud(store.get(coachReadAloudAtom), askedByVoice)) return;
            // A reading would end the recognition of what was said, or talk into the microphone.
            if (store.get(voiceInputAtom).kind !== "idle") return;
            void readAnswer(
                store,
                message,
                question?.role === "user" ? question.text : null,
                i18n.language,
                true,
            );
        });
    }, [messages, store, i18n.language]);
}
