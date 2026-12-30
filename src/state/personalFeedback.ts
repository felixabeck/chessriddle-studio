import type { EarlierFeedback } from "@/bindings";
import { changeAnswer } from "./personalAnswerChange";
import type { PersonalConversation, PersonalFeedbackMessage } from "./personalCoach";

/** The most earlier messages a question carries (`MAX_EARLIER_FEEDBACK` in `studio_help.rs`). */
export const MAX_EARLIER_FEEDBACK = 20;

/**
 * Notes what the player did with the message to the developer under the answer `messageId`. A
 * message that was sent stays sent.
 */
export function answerPersonalFeedback(
    conversation: PersonalConversation,
    conversationId: string,
    messageId: string,
    answer: NonNullable<PersonalFeedbackMessage["answer"]>,
): PersonalConversation {
    return changeAnswer(conversation, conversationId, messageId, (message) =>
        message.feedback && message.feedback.answer !== "sent"
            ? { ...message, feedback: { ...message.feedback, answer } }
            : null,
    );
}

/** The conversation's newest messages to the developer, oldest first, as a question carries them. */
export function earlierFeedback(conversation: PersonalConversation): EarlierFeedback[] {
    return conversation.messages
        .flatMap((message): EarlierFeedback[] =>
            message.role === "assistant" && message.feedback
                ? [{ text: message.feedback.text, answer: message.feedback.answer ?? "open" }]
                : [],
        )
        .slice(-MAX_EARLIER_FEEDBACK);
}
