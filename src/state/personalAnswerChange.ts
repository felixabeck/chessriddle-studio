import type { PersonalAnswerMessage, PersonalConversation } from "./personalCoach";

/**
 * Changes the answer `messageId` of conversation `conversationId` with `change`, which returns
 * `null` to leave it as it is. Nothing happens when the window's conversation is another one by
 * now (a new or cleared conversation, a restart) or no answer has that id; then the same
 * conversation object is returned.
 */
export function changeAnswer(
    conversation: PersonalConversation,
    conversationId: string,
    messageId: string,
    change: (message: PersonalAnswerMessage) => PersonalAnswerMessage | null,
): PersonalConversation {
    if (conversation.id !== conversationId) return conversation;
    let changed = false;
    const messages = conversation.messages.map((message) => {
        if (message.id !== messageId || message.role !== "assistant") return message;
        const next = change(message);
        if (!next) return message;
        changed = true;
        return next;
    });
    return changed ? { ...conversation, messages } : conversation;
}
