import { atom } from "jotai";
import type {
    CoachChangeRecord,
    CoachError,
    NotebookError,
    PersonalActivitySource,
    PersonalHistoryMessage,
    PersonalPlanProposal,
} from "@/bindings";
import {
    type AiConversation,
    boundAiConversation,
    completedAiHistory,
    MAX_AI_CONVERSATION_BYTES,
    MAX_AI_CONVERSATION_MESSAGES,
    newAiConversation,
} from "./aiTurnController";
import { createNoticeAcceptedAtom, withNoticeAccepted } from "./utils";

/**
 * Storage key of the personal coach's notice acceptances. Step 3c's notice names the ratings and
 * the training materials it newly sends, so it has a new key and a connection that accepted the
 * earlier text is asked once more; the earlier key is left unread.
 */
export const PERSONAL_COACH_NOTICE_ACCEPTED_KEY = "personal-coach-notice-accepted-v2";

/**
 * The connections for which the user has turned on the personal coach (accepted its C1 notice).
 * Stored separately from the board Coach's and the Assistant's notice acceptances.
 */
export const personalCoachNoticeAcceptedAtom = createNoticeAcceptedAtom(
    PERSONAL_COACH_NOTICE_ACCEPTED_KEY,
    { getOnInit: true },
);

export const withPersonalCoachNoticeAccepted = withNoticeAccepted;

export function withoutPersonalCoachNoticeAccepted(
    accepted: readonly string[],
    connection: string,
): string[] {
    return accepted.filter((handle) => handle !== connection);
}

export const MAX_PERSONAL_MESSAGES = MAX_AI_CONVERSATION_MESSAGES;
export const MAX_PERSONAL_CONVERSATION_BYTES = MAX_AI_CONVERSATION_BYTES;

export type PersonalUserMessage = {
    id: string;
    role: "user";
    text: string;
};

export type PersonalAnswerChangesState =
    | { status: "loading" }
    | { status: "loaded"; changes: CoachChangeRecord[] }
    | { status: "failed" };

export type PersonalAnswerMessage = {
    id: string;
    role: "assistant";
    text: string;
    state: "completed" | "cancelled" | "failed";
    error?: CoachError;
    /** Turn identifier when the native command settled, used to load or retry its changes. */
    turnId?: string;
    /** Coach notebook changes written during this turn (C5, C6). */
    changes?: PersonalAnswerChangesState;
    /** Optional training plan proposed by the Coach during this turn (C4, C6). */
    planProposal?: PersonalPlanProposal | null;
};

/** Result of checking whether the Coach has any non-archived note about the player (C6). */
export type PersonalCoachSetupCheckState =
    | { status: "idle" }
    | { status: "checking" }
    | { status: "needsSetup" }
    | { status: "hasNotes" }
    | { status: "error"; code: NotebookError };

export type PersonalMessage = PersonalUserMessage | PersonalAnswerMessage;

export type PersonalConversation = AiConversation<PersonalMessage>;

export type PersonalRunningActivity = {
    source: PersonalActivitySource;
    text: string | null;
};

export type PersonalRunningTurn = {
    question: string;
    /** The text streamed in the running round. */
    text: string;
    /** Current tool activity of the running personal turn, or `null`. */
    activity: PersonalRunningActivity | null;
    /** A stop was requested; the command has not settled yet. */
    stopping: boolean;
    /** The conversation the turn belonged to was discarded; it only still has to settle. */
    orphaned: boolean;
};

export function newPersonalConversation(): PersonalConversation {
    return newAiConversation<PersonalMessage>();
}

/** In-memory personal Coach conversation of this window. Never persisted to web storage. */
export const personalConversationAtom = atom<PersonalConversation>(newPersonalConversation());

/** The currently running personal Coach turn in this window, if any. */
export const personalRunningTurnAtom = atom<PersonalRunningTurn | null>(null);

/** Composer draft for the personal Coach, kept in window state across page/mode switches. */
export const personalDraftAtom = atom("");

/**
 * In-memory setup-offer check state for the personal Coach (C6).
 * Re-checked on panel mount, on every new conversation, and after each turn.
 */
export const personalSetupCheckAtom = atom<PersonalCoachSetupCheckState>({ status: "idle" });

function messageBytes(message: PersonalMessage): number {
    return message.text.length * 2;
}

/** Bounds the in-memory personal conversation by dropping the oldest messages first. */
export function boundPersonalConversation(
    conversation: PersonalConversation,
): PersonalConversation {
    return boundAiConversation(
        conversation,
        messageBytes,
        MAX_PERSONAL_MESSAGES,
        MAX_PERSONAL_CONVERSATION_BYTES,
    );
}

/**
 * The completed exchanges sent back to the model, oldest first.
 * Exchanges whose turn was cancelled or failed are omitted.
 */
export function personalHistory(conversation: PersonalConversation): PersonalHistoryMessage[] {
    return completedAiHistory<PersonalAnswerMessage, PersonalHistoryMessage>(
        conversation,
        (message): message is PersonalAnswerMessage =>
            message.role === "assistant" && message.state === "completed",
        (user) => ({ role: "user", text: user.text }),
        (answer) => ({ role: "assistant", text: answer.text }),
    );
}
