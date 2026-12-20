import { atom } from "jotai";
import type {
    AssistantFeedbackDraft,
    AssistantHistoryMessage,
    AssistantSegment,
    CoachError,
} from "@/bindings";
import {
    type AiRunningTurnIdentity,
    type AiUserMessage,
    boundAiConversation,
    completedAiHistory,
    MAX_AI_CONVERSATION_BYTES,
    MAX_AI_CONVERSATION_MESSAGES,
    newAiConversation,
    userHistoryItem,
} from "./aiTurnController";
import { createChatAttachmentsAtom } from "./chatAttachments";
import { createNoticeAcceptedAtom, withNoticeAccepted } from "./coach";
import {
    assistantAvailableAtom,
    assistantPanelOpenAtom,
    refreshAssistantAvailabilityAtom,
} from "./coachAvailability";

export { assistantAvailableAtom, assistantPanelOpenAtom, refreshAssistantAvailabilityAtom };

/**
 * The connections for which the user accepted the Assistant's own first-use notice.
 * Separate from the Coach's acceptance; corrupt or oversized stored values count as not accepted.
 * `-v2` since the notice names the pictures attached to a question; acceptances under the
 * earlier key `assistant-notice-accepted` are left unread, so every connection is asked once more.
 */
export const assistantNoticeAcceptedAtom = createNoticeAcceptedAtom(
    "assistant-notice-accepted-v2",
    {
        getOnInit: true,
    },
);

export const withAssistantNoticeAccepted = withNoticeAccepted;

export const MAX_ASSISTANT_MESSAGES = MAX_AI_CONVERSATION_MESSAGES;
export const MAX_ASSISTANT_CONVERSATION_BYTES = MAX_AI_CONVERSATION_BYTES;

export type AssistantUserMessage = AiUserMessage;

export type AssistantLocalError = "topicsLoadFailed";

export type AssistantAnswerMessage = {
    id: string;
    role: "assistant";
    segments: AssistantSegment[];
    state: "completed" | "cancelled" | "failed";
    error?: CoachError;
    /** The model a failed turn asked, so a switch is offered away from that model only. */
    model?: string;
    localError?: AssistantLocalError;
    feedbackDraft?: AssistantFeedbackDraft | null;
};

export type AssistantMessage = AssistantUserMessage | AssistantAnswerMessage;

export type AssistantConversation = {
    id: string;
    messages: AssistantMessage[];
};

export type AssistantRunningTurn = AiRunningTurnIdentity & {
    question: string;
    /** The running question's pictures. */
    pictures?: string[];
    /** The text streamed in the running round. */
    text: string;
    /** Help topic ids the Assistant is currently reading, or `null`. */
    readingTopics: string[] | null;
    /** A stop was requested; the turn's end has not arrived yet. */
    stopping: boolean;
    /** The conversation the turn belonged to was discarded; it only still has to end. */
    orphaned: boolean;
};

export function newAssistantConversation(): AssistantConversation {
    return newAiConversation<AssistantMessage>();
}

/** In-memory conversation of this window. Never persisted to web storage. */
export const assistantConversationAtom = atom<AssistantConversation>(newAssistantConversation());

/** Composer draft for the Assistant, kept in window state while its panel is closed. */
export const assistantDraftAtom = atom("");

/** The pictures beside that draft, kept in window state with it. */
export const assistantAttachmentsAtom = createChatAttachmentsAtom();

/** The currently running Assistant turn in this window, if any. */
export const assistantRunningTurnAtom = atom<AssistantRunningTurn | null>(null);

export function assistantAnswerText(message: AssistantAnswerMessage): string {
    return message.segments
        .map((segment) => (segment.type === "text" ? segment.text : `[[${segment.target}]]`))
        .join("");
}

function messageBytes(message: AssistantMessage): number {
    if (message.role === "user") return message.text.length * 2;
    let chars = assistantAnswerText(message).length;
    if (message.feedbackDraft) chars += message.feedbackDraft.message.length;
    return chars * 2;
}

/** Bounds the in-memory conversation by dropping the oldest messages first. */
export function boundAssistantConversation(
    conversation: AssistantConversation,
): AssistantConversation {
    return boundAiConversation(
        conversation,
        messageBytes,
        MAX_ASSISTANT_MESSAGES,
        MAX_ASSISTANT_CONVERSATION_BYTES,
    );
}

/**
 * The conversation sent back to the model: each question with its completed answer, oldest first.
 * Exchanges whose turn was cancelled or failed are omitted.
 */
export function assistantHistory(conversation: AssistantConversation): AssistantHistoryMessage[] {
    return completedAiHistory<AssistantAnswerMessage, AssistantHistoryMessage>(
        conversation,
        (message): message is AssistantAnswerMessage =>
            message.role === "assistant" && message.state === "completed",
        userHistoryItem,
        (answer) => ({ role: "assistant", text: assistantAnswerText(answer) }),
    );
}
