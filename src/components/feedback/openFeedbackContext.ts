import { createContext, useContext } from "react";
import type { FeedbackType } from "@/bindings";

/** The length of a message in characters (`MIN_MESSAGE_CHARS`, `MAX_MESSAGE_CHARS` in `feedback.rs`). */
export const FEEDBACK_MIN_MESSAGE = 10;
export const FEEDBACK_MAX_MESSAGE = 5000;

export type FeedbackDraft = {
    type?: FeedbackType;
    message?: string;
    /** Called when the message has arrived. */
    onSent?: () => void;
};

export const OpenFeedbackContext = createContext<((draft?: FeedbackDraft) => void) | null>(null);

/** Opens the root feedback modal, optionally prefilled with an initial type and message. */
export function useOpenFeedback(): (draft?: FeedbackDraft) => void {
    const open = useContext(OpenFeedbackContext);
    if (!open) throw new Error("useOpenFeedback used outside RootLayout");
    return open;
}
