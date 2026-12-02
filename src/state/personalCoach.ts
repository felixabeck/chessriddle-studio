import { atom } from "jotai";
import type {
    CoachChangeRecord,
    CoachError,
    NotebookError,
    PersonalActivitySource,
    PersonalGameNoteProposal,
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
import type { InsightsFilters } from "@/utils/coach/insights";
import { type CoachAnswerMessage, MAX_COACH_SEGMENTS } from "./coachSession";
import { createNoticeAcceptedAtom, withNoticeAccepted } from "./utils";

/**
 * Storage key of the personal coach's notice acceptances. Step 8's notice names that the notes
 * import's comparison sends the titles and beginnings of the notebook's principles, lessons and
 * notes, so it has a new key and a connection that accepted the earlier text
 * (`personal-coach-notice-accepted-v8`, step 6) is asked once more; the earlier keys (`-v7` of
 * step 5c, `-v6` of step 5b, `-v5` of step 5a, `-v4` of step 4b, `-v3` of step 4, `-v2` of step
 * 3c, the unversioned one of step 3) are left unread.
 */
export const PERSONAL_COACH_NOTICE_ACCEPTED_KEY = "personal-coach-notice-accepted-v9";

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

/**
 * What an answer of a turn with a board part keeps besides its text (step 4, K1): the fields a
 * board answer has (`coachSession.ts`): its prose and checked lines, the number of lines that
 * could not be verified, and the position the question was asked about with its path then.
 */
export type PersonalBoardAnswerFields = Pick<
    CoachAnswerMessage,
    "segments" | "failedLines" | "fen" | "path"
>;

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
    /** The checked answer of a turn asked from a board panel; its `text` has the lines in brackets. */
    board?: PersonalBoardAnswerFields;
    /**
     * The game note a debrief proposed (step 4, K4), with the game it was made for: the analysis
     * key of its moves (`null` when it could not be computed) and its names and date. It lives
     * and ends with this message.
     */
    gameNoteProposal?: PersonalGameNoteProposalMessage;
};

export type PersonalGameNoteProposalMessage = {
    note: PersonalGameNoteProposal;
    analysisKey: string | null;
    game: { white: string; black: string; date: string };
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
    /** The line the engine checks or the database is asked about, in SAN (board part only). */
    line?: string[];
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

/** Lifetime of a start request from the Coach page before it is dropped (K5). */
export const PERSONAL_START_REQUEST_MAX_AGE_MS = 30_000;

/**
 * The Coach page's one start request for the window (step 4, K5): a pattern review over the
 * window and filters of "My games", talking one of the newest reviews through, or planning with
 * the Coach from the training plan's setup card (step 8, R3.3). Never
 * persisted; a newer request replaces it, and the dock's body consumes it once.
 */
export type PersonalStartRequestInput = {
    /** The fixed first message, in the interface language. */
    question: string;
} & (
    | { kind: "patternReview"; filters: InsightsFilters }
    | { kind: "reviewTalk" }
    // "Plan it with the Coach" on the training plan's setup card (step 8, R3.3).
    | { kind: "planWithCoach" }
);

export type PersonalStartRequest = PersonalStartRequestInput & {
    id: string;
    /** Click time (`Date.now()`); older than `PERSONAL_START_REQUEST_MAX_AGE_MS` is dropped. */
    clickedAt: number;
};

export const personalStartRequestAtom = atom<PersonalStartRequest | null>(null);

/**
 * In-memory setup-offer check state for the personal Coach (C6).
 * Re-checked on panel mount, on every new conversation, and after each turn.
 */
export const personalSetupCheckAtom = atom<PersonalCoachSetupCheckState>({ status: "idle" });

/** A message's size: its text, and for a board answer its segments, position and path too. */
function messageBytes(message: PersonalMessage): number {
    const board =
        message.role === "assistant" && message.board ? JSON.stringify(message.board) : "";
    return (message.text.length + board.length) * 2;
}

/**
 * A board answer within the stored board answer's segment bound: one with more segments keeps
 * its words as one text and loses its lines, as `boundCoachSession` fits it.
 */
function fittedMessage(message: PersonalMessage): PersonalMessage {
    if (message.role !== "assistant" || !message.board) return message;
    if (message.board.segments.length <= MAX_COACH_SEGMENTS) return message;
    const words = message.board.segments
        .map((segment) => (segment.type === "text" ? segment.text : segment.san.join(" ")))
        .join("");
    return { ...message, board: { ...message.board, segments: [{ type: "text", text: words }] } };
}

/** Bounds the in-memory personal conversation by dropping the oldest messages first. */
export function boundPersonalConversation(
    conversation: PersonalConversation,
): PersonalConversation {
    return boundAiConversation(
        { ...conversation, messages: conversation.messages.map(fittedMessage) },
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
