import type { createStore, PrimitiveAtom } from "jotai";
import { logFailureSafely, safeFailureContext, warnSafely } from "@/platform/errors";
import { tauri } from "@/platform/tauri";

export type Atoms = ReturnType<typeof createStore>;

export const MAX_AI_CONVERSATION_MESSAGES = 60;
/** Matches the native history bound (`MAX_HISTORY_BYTES`): two long questions with their answers. */
export const MAX_AI_CONVERSATION_BYTES = 192 * 1024;

export type AiConversation<TMessage> = {
    id: string;
    messages: TMessage[];
};

export type AiUserMessage = {
    id: string;
    role: "user";
    text: string;
};

export type AiRunningTurnBase = {
    question: string;
    text: string;
    stopping: boolean;
    orphaned: boolean;
};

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
    question: string;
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
 * Extracts completed `(user, assistant)` exchanges from an in-memory conversation, oldest first.
 * Exchanges whose turn was cancelled or failed are omitted.
 */
export function completedAiHistory<TAnswer extends { role: "assistant" }, THistoryItem>(
    conversation: AiConversation<AiUserMessage | TAnswer>,
    isCompletedAnswer: (message: AiUserMessage | TAnswer) => message is TAnswer,
    toUserItem: (user: AiUserMessage) => THistoryItem,
    toAssistantItem: (answer: TAnswer) => THistoryItem,
): THistoryItem[] {
    const history: THistoryItem[] = [];
    const { messages } = conversation;
    for (let index = 0; index + 1 < messages.length; index++) {
        const question = messages[index];
        const answer = messages[index + 1];
        if (question.role === "user" && isCompletedAnswer(answer)) {
            history.push(toUserItem(question));
            history.push(toAssistantItem(answer));
            index++;
        }
    }
    return history;
}

export type AiTurnControllerConfig<
    TRequest extends { question: string },
    TPrepared,
    TAnswer extends { role: "assistant" },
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
    createRunningTurn: (question: string) => TRunning;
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
    onPrepareError?: (atoms: Atoms, active: ActiveAiTurn, cause: unknown) => TAnswer;
    /** Invokes the native turn command and resolves with its terminal update. */
    invokeCommand: (
        atoms: Atoms,
        args: { turnId: string; ticket: string; request: TRequest; prepared: TPrepared },
    ) => Promise<TTerminal>;
    /** Whether a terminal event ends the turn immediately (`true` for Assistant, `false` for personal Coach). */
    endOnTerminalEvent: boolean;
    isTerminalUpdate: (update: TUpdate) => update is TTerminal;
    applyRunningEvent: (turn: TRunning, update: Exclude<TUpdate, TTerminal>) => TRunning;
    answerOf: (update: TTerminal, request: TRequest) => TAnswer;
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
     * Optional hook called right after the native command has settled (fulfilled or rejected).
     * `appended` is `true` when the answer was added to the active conversation, and `false` if
     * the turn had been orphaned or its conversation replaced (C5, C6).
     */
    onCommandSettled?: (
        atoms: Atoms,
        args: { turnId: string; answer: TAnswer; appended: boolean },
    ) => void;
};

export function createAiTurnController<
    TRequest extends { question: string },
    TPrepared,
    TAnswer extends { role: "assistant" },
    TRunning extends AiRunningTurnBase,
    TUpdate,
    TTerminal extends TUpdate,
>(config: AiTurnControllerConfig<TRequest, TPrepared, TAnswer, TRunning, TUpdate, TTerminal>) {
    let activeTurn: ActiveAiTurn | null = null;
    let activeRequest: TRequest | null = null;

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

    function appendExchange(atoms: Atoms, active: ActiveAiTurn, answer: TAnswer): boolean {
        const conversation = atoms.get(config.conversationAtom);
        if (active.orphaned || conversation.id !== active.conversationId) return false;
        const userMessage: AiUserMessage = {
            id: crypto.randomUUID(),
            role: "user",
            text: active.question,
        };
        atoms.set(
            config.conversationAtom,
            config.boundConversation({
                ...conversation,
                messages: [...conversation.messages, userMessage, answer],
            }),
        );
        return true;
    }

    function finish(atoms: Atoms, active: ActiveAiTurn, update: TTerminal, commandSettled = false) {
        if (activeTurn !== active || activeRequest === null) return;
        const request = activeRequest;
        activeTurn = null;
        activeRequest = null;
        publish(atoms, () => null);
        const answer = config.answerOf(update, request);
        const appended = appendExchange(atoms, active, answer);
        if (commandSettled) {
            config.onCommandSettled?.(atoms, {
                turnId: active.turnId,
                answer,
                appended,
            });
        }
    }

    async function send(atoms: Atoms, request: TRequest): Promise<void> {
        if (activeTurn !== null) return;
        const conversation = atoms.get(config.conversationAtom);
        const active: ActiveAiTurn = {
            turnId: crypto.randomUUID(),
            ticket: null,
            reservation: config.reservationOf?.(request) ?? NATIVE_READ_RESERVATION,
            conversationId: conversation.id,
            question: request.question,
            stopRequested: false,
            orphaned: false,
        };
        activeTurn = active;
        activeRequest = request;
        publish(atoms, () => config.createRunningTurn(request.question));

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
                    const answer = config.onPrepareError(atoms, active, cause);
                    activeTurn = null;
                    activeRequest = null;
                    publish(atoms, () => null);
                    appendExchange(atoms, active, answer);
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
        if (active) {
            active.orphaned = true;
            publish(atoms, (turn) => turn && { ...turn, stopping: true, orphaned: true });
            if (!active.stopRequested) requestStop(active);
        }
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
        activeTurnCount,
        resetForTests,
    };
}
