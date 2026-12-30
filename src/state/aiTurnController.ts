import type { createStore, PrimitiveAtom } from "jotai";
import { logFailureSafely, safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";

export type Atoms = ReturnType<typeof createStore>;

export const MAX_AI_CONVERSATION_MESSAGES = 60;
/** Matches the native history bound (`MAX_HISTORY_BYTES`): two long questions with their answers. */
export const MAX_AI_CONVERSATION_BYTES = 192 * 1024;

/** Pictures one question carries at most (the native `MAX_CHAT_PICTURES`). */
export const MAX_CHAT_PICTURES = 3;
/**
 * Picture data a conversation keeps in memory at most, newest first. An older picture's data is
 * dropped; its question keeps its count, which the history sends.
 */
export const MAX_KEPT_CHAT_PICTURES = 12;

export type AiConversation<TMessage> = {
    id: string;
    messages: TMessage[];
};

export type AiUserMessage = {
    id: string;
    role: "user";
    text: string;
    /**
     * The question's pictures as JPEG data URLs, in memory only and never in web storage. An
     * entry is `null` once the conversation's picture bound dropped its data; the length stays the
     * number of pictures the question carried.
     */
    pictures?: (string | null)[];
};

/** What the controller itself keeps on a running turn, the same for every assistant. */
export type AiRunningTurnIdentity = {
    /** The ids its question and answer are saved under: a reader's place in them outlives the end. */
    questionId: string;
    answerId: string;
    /** When the question was asked, counted through the window (`nextAsked`). */
    asked: number;
    /** The texts of its earlier rounds, which stay shown until the answer is finished. */
    earlier: string[];
};

export type AiRunningTurnBase = AiRunningTurnIdentity & {
    question: string;
    text: string;
    stopping: boolean;
    orphaned: boolean;
    /** The running question's pictures. */
    pictures?: string[];
};

let lastAsked = 0;

/** Numbers the questions asked in this window, so the transcript knows a new one from a seen one. */
export function nextAsked(): number {
    return ++lastAsked;
}

/**
 * The running round's text is superseded by what follows. It stays shown above the next round's,
 * so nothing vanishes under a reader (f-20261215-16); only the last round's text is the answer's.
 */
export function startNextRound<TRunning extends AiRunningTurnBase>(turn: TRunning): TRunning {
    if (turn.text.trim() === "") return { ...turn, text: "" };
    return { ...turn, earlier: [...turn.earlier, turn.text], text: "" };
}

/**
 * A question as the history sends it back: the player's words and, when pictures came with it,
 * their count; the native side notes the count, the pictures are not sent again.
 */
export function userHistoryItem(user: AiUserMessage): {
    role: "user";
    text: string;
    pictures?: number;
} {
    // The array keeps its length when the bound drops a picture's data: the count stays right.
    const pictures = user.pictures?.length ?? 0;
    return { role: "user", text: user.text, ...(pictures > 0 ? { pictures } : {}) };
}

/**
 * Keeps the data of at most `max` pictures in a conversation, newest first: every older
 * picture's entry becomes `null`, its question's count unchanged.
 */
export function keepNewestPictures<TMessage extends { role: string }>(
    messages: TMessage[],
    max = MAX_KEPT_CHAT_PICTURES,
): TMessage[] {
    let kept = 0;
    const result = [...messages];
    for (let index = result.length - 1; index >= 0; index--) {
        const message = result[index] as TMessage & AiUserMessage;
        if (message.role !== "user" || !message.pictures) continue;
        const pictures = [...message.pictures];
        let changed = false;
        for (let slot = pictures.length - 1; slot >= 0; slot--) {
            if (pictures[slot] === null) continue;
            if (kept < max) kept++;
            else {
                pictures[slot] = null;
                changed = true;
            }
        }
        if (changed) result[index] = { ...message, pictures };
    }
    return result;
}

/** The one reservation a turn holds: how it is made and how it is given back. */
export type AiTurnReservation = {
    prepare: () => Promise<string>;
    cancel: (ticket: string) => Promise<unknown>;
};

/** A window-owned native read reservation: the reservation of every turn without its own. */
export const NATIVE_READ_RESERVATION: AiTurnReservation = {
    prepare: () => tauri.prepareNativeRead(),
    cancel: (ticket) => tauri.cancelNativeRead(ticket),
};

export type ActiveAiTurn = {
    /** Renderer-minted turn id carried on every turn event. */
    turnId: string;
    /** The turn's reservation ticket; `null` until its reservation succeeds. */
    ticket: string | null;
    /** How the turn's reservation is given back. */
    reservation: AiTurnReservation;
    /** Conversation id that started this turn; a discarded conversation never receives its answer. */
    conversationId: string;
    questionId: string;
    answerId: string;
    question: string;
    /** The question's pictures, sent with it once. */
    pictures: string[];
    stopRequested: boolean;
    orphaned: boolean;
};

export function newAiConversation<TMessage>(): AiConversation<TMessage> {
    return { id: crypto.randomUUID(), messages: [] };
}

/** Bounds an in-memory conversation by dropping the oldest messages first. */
export function boundAiConversation<TMessage>(
    conversation: AiConversation<TMessage>,
    measureBytes: (message: TMessage) => number,
    maxMessages = MAX_AI_CONVERSATION_MESSAGES,
    maxBytes = MAX_AI_CONVERSATION_BYTES,
): AiConversation<TMessage> {
    let messages = conversation.messages.slice(-maxMessages);
    let totalBytes = messages.reduce((sum, message) => sum + measureBytes(message), 0);
    while (messages.length > 1 && totalBytes > maxBytes) {
        totalBytes -= measureBytes(messages[0]);
        messages = messages.slice(1);
    }
    return { ...conversation, messages };
}

/**
 * Extracts the `(user, assistant)` exchanges whose answer `isKeptAnswer` keeps from an in-memory
 * conversation, oldest first. The others are omitted.
 */
export function keptAiHistory<TAnswer extends { role: "assistant" }, THistoryItem>(
    conversation: AiConversation<AiUserMessage | TAnswer>,
    isKeptAnswer: (message: AiUserMessage | TAnswer) => message is TAnswer,
    toUserItem: (user: AiUserMessage) => THistoryItem,
    toAssistantItem: (answer: TAnswer) => THistoryItem,
): THistoryItem[] {
    const history: THistoryItem[] = [];
    const { messages } = conversation;
    for (let index = 0; index + 1 < messages.length; index++) {
        const question = messages[index];
        const answer = messages[index + 1];
        if (question.role === "user" && isKeptAnswer(answer)) {
            history.push(toUserItem(question));
            history.push(toAssistantItem(answer));
            index++;
        }
    }
    return history;
}

/** A request: its question, and when that was asked if it waited before it was sent. */
export type AiTurnRequest = { question: string; pictures?: string[]; asked?: number };

export type AiTurnControllerConfig<
    TRequest extends AiTurnRequest,
    TPrepared,
    TAnswer extends { id: string; role: "assistant" },
    TRunning extends AiRunningTurnBase,
    TUpdate,
    TTerminal extends TUpdate,
> = {
    label: string;
    conversationAtom: PrimitiveAtom<AiConversation<AiUserMessage | TAnswer>>;
    runningTurnAtom: PrimitiveAtom<TRunning | null>;
    boundConversation: (
        conversation: AiConversation<AiUserMessage | TAnswer>,
    ) => AiConversation<AiUserMessage | TAnswer>;
    createRunningTurn: (request: TRequest) => Omit<TRunning, keyof AiRunningTurnIdentity>;
    /**
     * Optional pre-flight check run after every async wait (prepare, reservation) and before
     * invoking the native command (Carried item 1). Returning `false` cancels any held reservation
     * and ends the turn as cancelled.
     */
    checkCanProceed?: (atoms: Atoms, request: TRequest) => boolean;
    /**
     * The reservation a request's turn holds. Absent: a window-owned native read reservation.
     * A personal turn with a board part holds the tab's analysis reservation instead (step 4, K1).
     */
    reservationOf?: (request: TRequest) => AiTurnReservation;
    /** Optional async preparation step (e.g. loading topics or games digest) before the reservation. */
    prepare?: (atoms: Atoms, request: TRequest) => Promise<TPrepared>;
    /** Optional check for whether `prepare`'s resolved value means the turn was cancelled. */
    isPrepareCancelled?: (prepared: TPrepared) => boolean;
    /** Called if `prepare` throws; returns an answer message to append. */
    onPrepareError?: (atoms: Atoms, active: ActiveAiTurn, cause: unknown) => Omit<TAnswer, "id">;
    /** Invokes the native turn command and resolves with its terminal update. */
    invokeCommand: (
        atoms: Atoms,
        args: { turnId: string; ticket: string; request: TRequest; prepared: TPrepared },
    ) => Promise<TTerminal>;
    /** Whether a terminal event ends the turn immediately (`true` for Assistant, `false` for personal Coach). */
    endOnTerminalEvent: boolean;
    isTerminalUpdate: (update: TUpdate) => update is TTerminal;
    applyRunningEvent: (turn: TRunning, update: Exclude<TUpdate, TTerminal>) => TRunning;
    /**
     * The controller saves the answer under the id the running turn was shown with. `turn` is that
     * running turn as it was last shown.
     */
    answerOf: (update: TTerminal, request: TRequest, turn: TRunning | null) => Omit<TAnswer, "id">;
    /**
     * The answer a running turn leaves in its conversation when that is left: the text so far, as
     * stopped. Absent when a left conversation is discarded (the Assistant's).
     */
    leftAnswerOf?: (turn: TRunning, turnId: string) => Omit<TAnswer, "id">;
    cancelledUpdate: (text: string) => TTerminal;
    busyUpdate: () => TTerminal;
    /** Maps a rejected native command call to a terminal update (with the running turn's streamed text). */
    onCommandReject: (args: {
        atoms: Atoms;
        cause: unknown;
        streamedText: string;
        stopRequested: boolean;
        orphaned: boolean;
        request: TRequest;
    }) => TTerminal;
    /**
     * Optional hook called right after the native command has settled (fulfilled or rejected),
     * also when the turn had been orphaned and its answer was added nowhere (C5, C6).
     */
    onCommandSettled?: (atoms: Atoms, args: { turnId: string; answer: TAnswer }) => void;
};

/** How a turn ended: its answer, and whether it was added to the conversation that asked it. */
export type AiTurnOutcome<TAnswer> = { answer: TAnswer; appended: boolean };

export function createAiTurnController<
    TRequest extends AiTurnRequest,
    TPrepared,
    TAnswer extends { id: string; role: "assistant" },
    TRunning extends AiRunningTurnBase,
    TUpdate,
    TTerminal extends TUpdate,
>(config: AiTurnControllerConfig<TRequest, TPrepared, TAnswer, TRunning, TUpdate, TTerminal>) {
    let activeTurn: ActiveAiTurn | null = null;
    let activeRequest: TRequest | null = null;
    // How each turn ended, read by `send` once the turn is over; dropped with the turn.
    const outcomes = new WeakMap<ActiveAiTurn, AiTurnOutcome<TAnswer>>();

    function publish(atoms: Atoms, update: (turn: TRunning | null) => TRunning | null) {
        atoms.set(config.runningTurnAtom, update);
    }

    function requestStop(active: ActiveAiTurn) {
        active.stopRequested = true;
        if (active.ticket === null) return;
        active.reservation.cancel(active.ticket).catch((cause: unknown) => {
            warnSafely(`${config.label} turn could not be cancelled: ${String(cause)}`);
        });
    }

    /** `conversation` with the turn's question and `answer` at its end, within its bounds. */
    function withExchange(
        conversation: AiConversation<AiUserMessage | TAnswer>,
        active: ActiveAiTurn,
        answer: TAnswer,
    ): AiConversation<AiUserMessage | TAnswer> {
        const userMessage: AiUserMessage = {
            id: active.questionId,
            role: "user",
            text: active.question,
            ...(active.pictures.length > 0 ? { pictures: [...active.pictures] } : {}),
        };
        const bounded = config.boundConversation({
            ...conversation,
            messages: [...conversation.messages, userMessage, answer],
        });
        return { ...bounded, messages: keepNewestPictures(bounded.messages) };
    }

    function appendExchange(atoms: Atoms, active: ActiveAiTurn, answer: TAnswer): boolean {
        const conversation = atoms.get(config.conversationAtom);
        if (active.orphaned || conversation.id !== active.conversationId) return false;
        atoms.set(config.conversationAtom, withExchange(conversation, active, answer));
        return true;
    }

    /**
     * The conversation as it stays behind when it is left now: with the running question and the
     * text so far. `null` when no turn runs in it, or a left conversation is discarded.
     */
    function conversationIfLeft(atoms: Atoms): AiConversation<AiUserMessage | TAnswer> | null {
        const active = activeTurn;
        const running = atoms.get(config.runningTurnAtom);
        const conversation = atoms.get(config.conversationAtom);
        if (!config.leftAnswerOf || !active || active.orphaned || !running) return null;
        if (conversation.id !== active.conversationId) return null;
        const answer = {
            ...config.leftAnswerOf(running, active.turnId),
            id: active.answerId,
        } as TAnswer;
        return withExchange(conversation, active, answer);
    }

    function finish(atoms: Atoms, active: ActiveAiTurn, update: TTerminal, commandSettled = false) {
        if (activeTurn !== active || activeRequest === null) return;
        const request = activeRequest;
        activeTurn = null;
        activeRequest = null;
        const turn = atoms.get(config.runningTurnAtom);
        publish(atoms, () => null);
        const answer = {
            ...config.answerOf(update, request, turn),
            id: active.answerId,
        } as TAnswer;
        const appended = appendExchange(atoms, active, answer);
        outcomes.set(active, { answer, appended });
        if (commandSettled) {
            config.onCommandSettled?.(atoms, {
                turnId: active.turnId,
                answer,
            });
        }
    }

    /**
     * Runs one turn and resolves when it is over, with how it ended; `null` when it did not start
     * because another turn is running. The turn is active from the synchronous part of the call on.
     */
    async function send(atoms: Atoms, request: TRequest): Promise<AiTurnOutcome<TAnswer> | null> {
        if (activeTurn !== null) return null;
        const conversation = atoms.get(config.conversationAtom);
        const active: ActiveAiTurn = {
            turnId: crypto.randomUUID(),
            ticket: null,
            reservation: config.reservationOf?.(request) ?? NATIVE_READ_RESERVATION,
            conversationId: conversation.id,
            questionId: crypto.randomUUID(),
            answerId: crypto.randomUUID(),
            question: request.question,
            pictures: request.pictures ?? [],
            stopRequested: false,
            orphaned: false,
        };
        activeTurn = active;
        activeRequest = request;
        publish(atoms, () => {
            const identity: AiRunningTurnIdentity = {
                questionId: active.questionId,
                answerId: active.answerId,
                asked: request.asked ?? nextAsked(),
                earlier: [],
            };
            const running = { ...config.createRunningTurn(request), ...identity } as TRunning;
            return active.pictures.length > 0 ? { ...running, pictures: active.pictures } : running;
        });
        await run(atoms, request, active);
        return outcomes.get(active) ?? null;
    }

    async function run(atoms: Atoms, request: TRequest, active: ActiveAiTurn): Promise<void> {
        const abandoned = () =>
            active.stopRequested ||
            active.orphaned ||
            atoms.get(config.conversationAtom).id !== active.conversationId;

        const cannotProceed = () =>
            abandoned() ||
            (config.checkCanProceed !== undefined && !config.checkCanProceed(atoms, request));

        let prepared: TPrepared;
        if (config.prepare) {
            try {
                prepared = await config.prepare(atoms, request);
            } catch (cause) {
                if (activeTurn !== active) return;
                if (config.onPrepareError) {
                    const answer = {
                        ...config.onPrepareError(atoms, active, cause),
                        id: active.answerId,
                    } as TAnswer;
                    activeTurn = null;
                    activeRequest = null;
                    publish(atoms, () => null);
                    outcomes.set(active, {
                        answer,
                        appended: appendExchange(atoms, active, answer),
                    });
                    return;
                }
                const primaryFailure = safeFailureContext(cause);
                void logFailureSafely(
                    `${config.label} preparation failed: ${primaryFailure.message}`,
                    { operation: "ai-turn-prepare", primaryFailure },
                    "ai-turn-prepare",
                );
                finish(
                    atoms,
                    active,
                    config.onCommandReject({
                        atoms,
                        cause,
                        streamedText: "",
                        stopRequested: active.stopRequested,
                        orphaned: active.orphaned,
                        request,
                    }),
                );
                return;
            }
            if (cannotProceed() || config.isPrepareCancelled?.(prepared)) {
                finish(atoms, active, config.cancelledUpdate(""));
                return;
            }
        } else {
            prepared = undefined as TPrepared;
        }

        let ticket: string;
        try {
            ticket = await active.reservation.prepare();
        } catch {
            finish(atoms, active, config.busyUpdate());
            return;
        }
        active.ticket = ticket;

        if (cannotProceed()) {
            requestStop(active);
            finish(atoms, active, config.cancelledUpdate(""));
            return;
        }

        try {
            const terminal = await config.invokeCommand(atoms, {
                turnId: active.turnId,
                ticket,
                request,
                prepared,
            });
            if (activeTurn === active && config.isTerminalUpdate(terminal)) {
                finish(atoms, active, terminal, true);
            }
        } catch (cause) {
            const streamedText = atoms.get(config.runningTurnAtom)?.text ?? "";
            const wasStopRequested = active.stopRequested;
            const wasOrphaned = active.orphaned;
            // Releasing an already-released ticket is safe.
            requestStop(active);
            if (activeTurn === active) {
                finish(
                    atoms,
                    active,
                    config.onCommandReject({
                        atoms,
                        cause,
                        streamedText,
                        stopRequested: wasStopRequested,
                        orphaned: wasOrphaned,
                        request,
                    }),
                    true,
                );
            }
        }
    }

    function applyEvent(atoms: Atoms, turnId: string, update: TUpdate) {
        const active = activeTurn;
        if (!active || active.turnId !== turnId) return;
        if (config.isTerminalUpdate(update)) {
            if (config.endOnTerminalEvent) {
                finish(atoms, active, update);
            }
            return;
        }
        publish(
            atoms,
            (turn) => turn && config.applyRunningEvent(turn, update as Exclude<TUpdate, TTerminal>),
        );
    }

    function stop(atoms: Atoms) {
        const active = activeTurn;
        if (!active || active.stopRequested) return;
        publish(atoms, (turn) => turn && { ...turn, stopping: true });
        requestStop(active);
    }

    function startNewConversation(atoms: Atoms) {
        const active = activeTurn;
        const left = conversationIfLeft(atoms);
        if (active) {
            active.orphaned = true;
            publish(atoms, (turn) => turn && { ...turn, stopping: true, orphaned: true });
            if (!active.stopRequested) requestStop(active);
        }
        // Set before the new one, for whoever saves the conversation; the turn is orphaned by now,
        // so its own end adds nothing more.
        if (left) atoms.set(config.conversationAtom, left);
        atoms.set(config.conversationAtom, newAiConversation<AiUserMessage | TAnswer>());
    }

    function activeTurnCount(): number {
        return activeTurn ? 1 : 0;
    }

    function resetForTests(): void {
        activeTurn = null;
        activeRequest = null;
    }

    return {
        send,
        applyEvent,
        stop,
        startNewConversation,
        conversationIfLeft,
        activeTurnCount,
        resetForTests,
    };
}
