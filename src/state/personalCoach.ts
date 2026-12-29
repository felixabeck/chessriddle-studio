import { atom } from "jotai";
import type {
    CoachChangeRecord,
    CoachError,
    NotebookError,
    PersonalAnswerGame,
    PersonalActivitySource,
    PersonalTasksProposal,
    PersonalHistoryMessage,
    PersonalPlanProposal,
    PersonalSegment,
} from "@/bindings";
import type { CoachSelection } from "./coach";
import type { PersonalSendRequest } from "./personalCoachTurns";
import {
    type AiConversation,
    type AiRunningTurnIdentity,
    type AiUserMessage,
    boundAiConversation,
    keptAiHistory,
    MAX_AI_CONVERSATION_BYTES,
    MAX_AI_CONVERSATION_MESSAGES,
    newAiConversation,
    userHistoryItem,
} from "./aiTurnController";
import { createChatAttachmentsAtom } from "./chatAttachments";
import type { InsightsFilters } from "@/utils/coach/insights";
import { formatMoveNumber } from "@/utils/format";
import { rootHalfMoves } from "@/utils/treeReducer";
import { createNoticeAcceptedAtom, noticeAcceptedSchema, withNoticeAccepted } from "./utils";

/**
 * Every key the personal coach's notice acceptances have been stored under, oldest first: the
 * unversioned key of step 3, `-v2` of step 3c, `-v3` of step 4, `-v4` of step 4b, `-v5` of step
 * 5a, `-v6` of step 5b, `-v7` of step 5c, `-v8` of step 6, `-v9` of step 8, `-v10` of step 18,
 * whose notice names the profile and the overview sent with every question and the repertoire,
 * practice and database look-ups, `-v11` of step 19, whose notice names the chess background in
 * the profile, `-v12` of step 20, whose notice names the calendar dates and training tasks,
 * `-v13` of step 21, `-v14` of the tracking-sheet import, whose notice names the sheet's text
 * sent part by part, `-v15` of the pictures in the chat, whose notice names the pictures
 * attached to a question, `-v16` of the procedures index, whose notice names the title
 * and when-to-use of each procedure sent with every question, `-v17` of the practice sessions,
 * `-v18` of the lessons from diagrams, whose notice names the pictures of an attached file,
 * `-v19` of the puzzle records, whose notice names the ratings, lines and notes of the puzzles,
 * `-v20` of the training options, whose notice names whether a ChessRiddle account is connected,
 * `-v21` of the coordinates trainer, whose notice names its rounds among the practice sessions,
 * `-v22` of the training sessions, whose notice names their plan, results and rating changes,
 * `-v23` of the account's puzzles, whose notice names the attempts made outside this Studio,
 * `-v24` of the drawings, whose notice names the arrows and marked squares of games and repertoire,
 * `-v25` of the Arenas, whose notice names rated Duels and finished Arenas,
 * `-v26` of full access (d-20261220-20), whose notice names the offline puzzles and the endgame
 * trainer among the practice sessions and Studio's settings,
 * `-v27` of the own games, whose notice names the own names, the connected accounts' names and
 * the sources that count as the player's games,
 * `-v28` of the opening books, whose notice names the ChessBase books in the explorer's list,
 * and `-v29` of the ChessDB check, whose notice names ChessDB's evaluations of the repertoire.
 * The last entry is the current key; a new notice text appends one key here.
 * The earlier keys are read only by `newestEarlierNoticeAcceptance` (step 8b), never written and
 * never removed.
 */
export const PERSONAL_COACH_NOTICE_KEYS = [
    "personal-coach-notice-accepted",
    "personal-coach-notice-accepted-v2",
    "personal-coach-notice-accepted-v3",
    "personal-coach-notice-accepted-v4",
    "personal-coach-notice-accepted-v5",
    "personal-coach-notice-accepted-v6",
    "personal-coach-notice-accepted-v7",
    "personal-coach-notice-accepted-v8",
    "personal-coach-notice-accepted-v9",
    "personal-coach-notice-accepted-v10",
    "personal-coach-notice-accepted-v11",
    "personal-coach-notice-accepted-v12",
    // Step 21: the background moved to the look-ups, the notebook map and the Coach's wider
    // memory (changes of the player's entries, materials from the player's text) were added.
    "personal-coach-notice-accepted-v13",
    // The tracking-sheet import: the sheet's text, part by part, is sent once the reading starts.
    "personal-coach-notice-accepted-v14",
    // Pictures in the chat: the pictures attached to a question are sent with it.
    "personal-coach-notice-accepted-v15",
    // Procedures: every question carries an index of title and when-to-use.
    "personal-coach-notice-accepted-v16",
    // Practice sessions: the Coach looks up stored Practice and ChessRiddle Training sessions, and
    // "Feedback from the Coach" sends one session (f-20261212-03).
    "personal-coach-notice-accepted-v17",
    // Lessons from diagrams: pictures of an attached document are sent when the Coach reads them.
    "personal-coach-notice-accepted-v18",
    // Puzzle records: ratings, every submitted line and the player's own notes joined the practice
    // sessions.
    "personal-coach-notice-accepted-v19",
    // Training options: the Coach learns whether a ChessRiddle account is connected.
    "personal-coach-notice-accepted-v20",
    // Coordinates: the rounds joined the practice sessions the Coach looks up.
    "personal-coach-notice-accepted-v21",
    // Training sessions: the plan, the results of each part and the rating changes.
    "personal-coach-notice-accepted-v22",
    // The account's puzzles: the Coach looks up attempts made on the website, in the app and in
    // Studio on other computers.
    "personal-coach-notice-accepted-v23",
    // Drawings: the arrows and marked squares of the board's game and of the repertoire.
    "personal-coach-notice-accepted-v24",
    // Rated Duels by name, and the answers in finished Arenas.
    "personal-coach-notice-accepted-v25",
    // Full access: offline puzzles and endgames among the practice sessions, Studio's settings.
    "personal-coach-notice-accepted-v26",
    // Own games: the Coach reads and changes the own names and the sources of the player's games.
    "personal-coach-notice-accepted-v27",
    // Opening books: the Coach looks positions up in the ChessBase books of the explorer's list.
    "personal-coach-notice-accepted-v28",
    // The ChessDB check: the Coach reads ChessDB's evaluations of the repertoire's moves.
    "personal-coach-notice-accepted-v29",
] as const;

/** The effort the personal Coach uses when the user chose none, if the model offers it (step 19, D). */
export const PERSONAL_COACH_DEFAULT_EFFORT = "high";

/** The current notice text's version: its key's position in `PERSONAL_COACH_NOTICE_KEYS`, from 1. */
export const PERSONAL_COACH_NOTICE_VERSION = PERSONAL_COACH_NOTICE_KEYS.length;

/** Storage key of the personal coach's notice acceptances under the current notice text. */
export const PERSONAL_COACH_NOTICE_ACCEPTED_KEY: string =
    PERSONAL_COACH_NOTICE_KEYS[PERSONAL_COACH_NOTICE_VERSION - 1];

/**
 * The connections that accepted the Coach's notice (C1), asked before a connection's first
 * question. Stored separately from the Assistant's notice acceptances.
 */
export const personalCoachNoticeAcceptedAtom = createNoticeAcceptedAtom(
    PERSONAL_COACH_NOTICE_ACCEPTED_KEY,
    { getOnInit: true },
);

export const withPersonalCoachNoticeAccepted = withNoticeAccepted;

/** One stored notice list, read without writing: `null` when absent, unreadable or invalid. */
function readNoticeListWithoutRepair(key: string): string[] | null {
    let stored: string | null;
    try {
        stored = localStorage.getItem(key);
    } catch {
        return null;
    }
    if (stored === null) return null;
    try {
        const parsed = noticeAcceptedSchema.safeParse(JSON.parse(stored));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/**
 * The connections of the newest earlier notice key that holds a valid list, or `null` when no
 * earlier key does (step 8b, D3). An absent, unreadable or invalid value is passed over for the
 * next older key. Reads only: unlike `createZodStorage`, it never repairs, writes or removes a key.
 */
export function newestEarlierNoticeAcceptance(): string[] | null {
    for (let index = PERSONAL_COACH_NOTICE_VERSION - 2; index >= 0; index -= 1) {
        const list = readNoticeListWithoutRepair(PERSONAL_COACH_NOTICE_KEYS[index]);
        if (list !== null) return list;
    }
    return null;
}

/**
 * The earlier notice keys' answer, read once per store: the application never writes those keys,
 * so it cannot change while the window is open.
 */
const personalCoachEarlierNoticeAcceptedAtom = atom<readonly string[] | null>(() =>
    newestEarlierNoticeAcceptance(),
);

/**
 * Whether a connection had accepted the newest earlier notice text this profile has a record of
 * and has not accepted the current text (step 8b): what changed is then the notice.
 */
function isPersonalCoachNoticeChanged(
    connection: string,
    state: { earlier: readonly string[] | null; accepted: readonly string[] },
): boolean {
    return (
        state.earlier !== null &&
        state.earlier.includes(connection) &&
        !state.accepted.includes(connection)
    );
}

/** `isPersonalCoachNoticeChanged` over the stored lists, as one predicate for the components. */
export const isPersonalCoachNoticeChangedAtom = atom((get) => {
    const state = {
        earlier: get(personalCoachEarlierNoticeAcceptedAtom),
        accepted: get(personalCoachNoticeAcceptedAtom),
    };
    return (connection: string) => isPersonalCoachNoticeChanged(connection, state);
});

export const MAX_PERSONAL_MESSAGES = MAX_AI_CONVERSATION_MESSAGES;
export const MAX_PERSONAL_CONVERSATION_BYTES = MAX_AI_CONVERSATION_BYTES;

export type PersonalUserMessage = AiUserMessage;

export type PersonalAnswerChangesState =
    | { status: "loading" }
    | { status: "loaded"; changes: CoachChangeRecord[] }
    | { status: "failed" };

/**
 * What an answer of a turn with a board part keeps besides its text and segments (step 4, K1):
 * the number of lines the model wrote that are not legal (shown as plain text), and the position
 * the question was asked about (its FEN) with its path in the tree then, its tab and its game.
 */
export type PersonalBoardAnswerFields = {
    failedLines?: number;
    fen: string;
    path: number[];
    /** The tab the question was asked in; absent in answers stored before 2026-12-19. */
    tab?: string;
    /** Which game that tab held then (`gameOriginKey`): a tab can step on to another game. */
    origin?: string;
    /**
     * The stored game of that board, when the answer names moves or lines of it: they open it
     * once the board beside the answer shows another one.
     */
    game?: PersonalAnswerGame | null;
};

/**
 * The most segments an answer keeps; one with more keeps its words only. Room for all the native
 * side marks in one answer (80 lines, 80 moves of the game, 60 game links, 12 puzzle links, 12
 * repertoire links) with prose around each.
 */
export const MAX_PERSONAL_SEGMENTS = 500;

export type PersonalAnswerMessage = {
    id: string;
    role: "assistant";
    text: string;
    state: "completed" | "cancelled" | "failed";
    error?: CoachError;
    /** The model a failed turn asked, so a switch is offered away from that model only. */
    model?: string;
    /** Turn identifier when the native command settled, used to load or retry its changes. */
    turnId?: string;
    /** Coach notebook changes written during this turn (C5, C6). */
    changes?: PersonalAnswerChangesState;
    /** Optional training plan proposed by the Coach during this turn (C4, C6). */
    planProposal?: PersonalPlanProposal | null;
    /**
     * What a completed answer shows, in order: prose, checked lines and links to the player's
     * games (step 9, D8). Absent on a cancelled or failed answer, which shows its `text`.
     */
    segments?: PersonalSegment[];
    /**
     * The check of a turn asked from a board panel; its `text` has the lines in brackets and, like
     * every answer's `text`, its game marks as written.
     */
    board?: PersonalBoardAnswerFields;
    /** Tasks for coming days the Coach proposed (step 20, D). Lives and ends with this message. */
    tasksProposal?: PersonalTasksProposalMessage;
};

export type PersonalTasksProposalMessage = PersonalTasksProposal & {
    /**
     * An add of its tasks runs. Kept on the message rather than in the card, so a card that
     * unmounts and mounts again during the add cannot start a second one.
     */
    adding?: true;
    /** The player added tasks from it: how many, and the first day they fall on. Set once. */
    added?: { count: number; firstDay: string };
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
    /** A line from a move of the game: the absolute half-move count it starts at (step 11b). */
    startHalfMoves?: number;
    /** A position of the game with an empty line: the game's move played from it, in SAN. */
    beforeMove?: string;
};

export type PersonalRunningTurn = AiRunningTurnIdentity & {
    question: string;
    /** The running question's pictures. */
    pictures?: string[];
    /** The text streamed in the running round. */
    text: string;
    /** The position its lines start from, for a question asked at a board. */
    board?: { fen: string; path: number[] };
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

/**
 * Changes the answer `messageId` of conversation `conversationId` with `change`, which returns
 * `null` to leave it as it is. Nothing happens when the window's conversation is another one by
 * now (a new or cleared conversation, a restart) or no answer has that id; then the same
 * conversation object is returned.
 */
function changeAnswer(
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

/**
 * Starts (`true`) or ends (`false`) the add of an answer's proposed tasks (step 20, D). Starting
 * changes nothing when an add runs or the tasks were added, so the caller can tell from the
 * returned object whether it may add.
 */
export function setTasksProposalAdding(
    conversation: PersonalConversation,
    conversationId: string,
    messageId: string,
    adding: boolean,
): PersonalConversation {
    return changeAnswer(conversation, conversationId, messageId, (message) => {
        const proposal = message.tasksProposal;
        if (!proposal || proposal.added) return null;
        if (adding) {
            return proposal.adding
                ? null
                : { ...message, tasksProposal: { ...proposal, adding: true } };
        }
        if (!proposal.adding) return null;
        const { adding: _ended, ...rest } = proposal;
        return { ...message, tasksProposal: rest };
    });
}

/** Marks an answer's proposed tasks as added (step 20, D), once, ending its add. */
export function markTasksProposalAdded(
    conversation: PersonalConversation,
    conversationId: string,
    messageId: string,
    added: { count: number; firstDay: string },
): PersonalConversation {
    return changeAnswer(conversation, conversationId, messageId, (message) => {
        const proposal = message.tasksProposal;
        if (!proposal || proposal.added) return null;
        const { adding: _ended, ...rest } = proposal;
        return { ...message, tasksProposal: { ...rest, added } };
    });
}

/** The currently running personal Coach turn in this window, if any. */
export const personalRunningTurnAtom = atom<PersonalRunningTurn | null>(null);

/** Composer draft for the personal Coach, kept in window state across page/mode switches. */
export const personalDraftAtom = atom("");

/** The pictures beside that draft, kept in window state with it. */
export const personalAttachmentsAtom = createChatAttachmentsAtom();

/**
 * A question sent while an answer runs (2026-12-10). It goes out by itself when that answer ends
 * or is stopped (2026-12-22); a failure or a new conversation gives it back to the composer. Questions sent
 * while one waits are added to it, so at most one waits. Window memory only, like the draft.
 */
export type PersonalWaitingQuestion = {
    /** The request as it will be sent: the questions one after another, all their pictures. */
    request: PersonalSendRequest;
    /** The stored model choice `request` was made for; another one is never sent the question. */
    selection: CoachSelection;
    /** Sent after the running turn was orphaned: it goes out however that turn ends. */
    afterOrphan: boolean;
};

export const personalWaitingQuestionAtom = atom<PersonalWaitingQuestion | null>(null);

/**
 * A waiting question was given back to the composer: its pictures (possibly none), which the
 * composer takes once, in place of a failed question's own.
 */
export const personalReturnedPicturesAtom = atom<string[] | null>(null);

/** Lifetime of a start request from the Coach page before it is dropped (K5). */
export const PERSONAL_START_REQUEST_MAX_AGE_MS = 30_000;

/**
 * The Coach page's one start request for the window (step 4, K5): a pattern review over the
 * window and filters of "My games", talking one of the newest reviews through, planning with
 * the Coach from the training plan's setup card (step 8, R3.3), or feedback on a stored practice
 * session from a surface with the dock (f-20261212-03). Never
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
    // "Feedback from the Coach" in ChessRiddle Training (f-20261212-03).
    | { kind: "practiceFeedback"; practiceSession: string }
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

/** A message's size: its text, and for an answer its segments and board part too. */
function messageBytes(message: PersonalMessage): number {
    if (message.role !== "assistant") return message.text.length * 2;
    const segments = message.segments ? JSON.stringify(message.segments) : "";
    const board = message.board ? JSON.stringify(message.board) : "";
    return (message.text.length + segments.length + board.length) * 2;
}

/**
 * The words a segment adds when an answer is reduced to its words: a link adds none, a move
 * of the board's game its number and move, a line that starts elsewhere in the game its number.
 */
function segmentWords(segment: PersonalSegment): string {
    switch (segment.type) {
        case "text":
            return segment.text;
        case "line":
            return (
                (segment.startFen ? formatMoveNumber(rootHalfMoves(segment.startFen) + 1) : "") +
                segment.san.join(" ")
            );
        case "game":
        case "puzzle":
        case "repertoire":
            return "";
        case "gameMove":
            return `${formatMoveNumber(segment.halfMoves)}${segment.san}`;
    }
}

/**
 * An answer within the segment bound: one with more segments keeps its words as one text and
 * loses its lines, game links and move buttons.
 */
function fittedMessage(message: PersonalMessage): PersonalMessage {
    if (message.role !== "assistant" || !message.segments) return message;
    if (message.segments.length <= MAX_PERSONAL_SEGMENTS) return message;
    const words = message.segments.map(segmentWords).join("");
    return { ...message, segments: [{ type: "text", text: words }] };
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

/** Errors that refuse the question itself, its words or its pictures: it is not sent again. */
const REFUSED_QUESTION_ERRORS: ReadonlySet<CoachError> = new Set([
    "contentFiltered",
    "imagesUnsupported",
    "invalidInput",
]);

/**
 * Errors a request may get because of any question it holds: an unknown refusal is
 * `providerFailure`, like an outage, and a request can be too long because of one long question,
 * which another model may take.
 */
const MAYBE_REFUSED_ERRORS: ReadonlySet<CoachError> = new Set([
    "contentFiltered",
    "providerFailure",
    "requestTooLong",
]);

/**
 * Whether the failed answer at `index` is left out of the history with its question: at once when
 * the question itself was refused, else from the second request on that may have been refused
 * because of it, its own included, with none in between that the provider took. One such failure
 * is more often an outage, after which "try again" must still refer to the question. Out is final:
 * later requests do not hold the question, so their answers say nothing about it, and a question
 * the provider never takes cannot make every later one fail.
 *
 * Two such failures also drop a question that was taken before them: a conversation stored by a
 * build that never sent failed questions looks the same, and there it may be one never taken. A
 * failure counts also after some words: a stream can break off mid-answer every time, and taking that
 * for accepted would keep the question for good.
 */
function isFailedExchangeLeftOut(messages: PersonalMessage[], index: number): boolean {
    const failed = messages[index];
    if (failed.role !== "assistant" || failed.state !== "failed") return false;
    if (failed.error && REFUSED_QUESTION_ERRORS.has(failed.error)) return true;
    let maybeRefused = 0;
    for (const message of messages.slice(index)) {
        if (message.role !== "assistant") continue;
        const taken =
            message.state === "completed" ||
            (message.state === "cancelled" && message.text.trim() !== "");
        if (taken) {
            maybeRefused = 0;
        } else if (message.error && MAYBE_REFUSED_ERRORS.has(message.error)) {
            maybeRefused += 1;
            if (maybeRefused === 2) return true;
        }
    }
    return false;
}

/**
 * The exchanges sent back to the model, oldest first: the completed ones, and the ones the player
 * stopped or an error ended, marked as such, so the next question can build on them (2026-12-22,
 * f-20261224-53). A failed one may be left out (`isFailedExchangeLeftOut`).
 */
export function personalHistory(conversation: PersonalConversation): PersonalHistoryMessage[] {
    const leftOut = new Set(
        conversation.messages.filter((_, index) =>
            isFailedExchangeLeftOut(conversation.messages, index),
        ),
    );
    return keptAiHistory<PersonalAnswerMessage, PersonalHistoryMessage>(
        conversation,
        (message): message is PersonalAnswerMessage =>
            message.role === "assistant" && !leftOut.has(message),
        userHistoryItem,
        (answer) => ({
            role: "assistant",
            text: answer.text,
            ...(answer.state === "cancelled" ? { stopped: true } : {}),
            ...(answer.state === "failed" ? { failed: true } : {}),
        }),
    );
}
