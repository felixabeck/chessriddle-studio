import type {
    AssistantContext,
    AssistantLinkTarget,
    AssistantSetting,
    AssistantTopic,
    AssistantTurnEvent,
    AssistantTurnInput,
    AssistantTurnUpdate,
    CoachError,
} from "@/bindings";
import { loadHelpTopics } from "@/components/assistant/topics";
import { coachErrorCode } from "@/platform/coach";
import { logFailureSafely, safeFailureContext } from "@/platform/errors";
import { tauri } from "@/platform/tauri";
import { type Atoms, createAiTurnController } from "./aiTurnController";
import {
    type AssistantAnswerMessage,
    assistantConversationAtom,
    assistantHistory,
    type AssistantRunningTurn,
    assistantRunningTurnAtom,
    boundAssistantConversation,
} from "./assistant";

type TerminalUpdate = Extract<AssistantTurnUpdate, { type: "completed" | "cancelled" | "failed" }>;

export type AssistantSendRequest = {
    question: string;
    /** The question's pictures (JPEG data URLs), sent with it once. */
    pictures?: string[];
    connection: string;
    model: string;
    /** `null` sends no effort: the provider's default applies. */
    effort: string | null;
    context: AssistantContext;
    settings: AssistantSetting[];
    targets: AssistantLinkTarget[];
    t: (key: string) => string;
};

function isTerminalUpdate(update: AssistantTurnUpdate): update is TerminalUpdate {
    return update.type === "completed" || update.type === "cancelled" || update.type === "failed";
}

function answerOf(update: TerminalUpdate, request: AssistantSendRequest): AssistantAnswerMessage {
    const base = {
        id: crypto.randomUUID(),
        role: "assistant" as const,
    };
    if (update.type === "completed") {
        return {
            ...base,
            segments: update.segments,
            state: "completed",
            feedbackDraft: update.feedbackDraft,
        };
    }
    const segments = update.text ? [{ type: "text" as const, text: update.text }] : [];
    return update.type === "cancelled"
        ? { ...base, segments, state: "cancelled" }
        : { ...base, segments, state: "failed", error: update.error, model: request.model };
}

function failed(error: CoachError): TerminalUpdate {
    return { type: "failed", error, text: "" };
}

const controller = createAiTurnController<
    AssistantSendRequest,
    AssistantTopic[],
    AssistantAnswerMessage,
    AssistantRunningTurn,
    AssistantTurnUpdate,
    TerminalUpdate
>({
    label: "Assistant",
    conversationAtom: assistantConversationAtom,
    runningTurnAtom: assistantRunningTurnAtom,
    boundConversation: boundAssistantConversation,
    createRunningTurn: (question) => ({
        question,
        text: "",
        readingTopics: null,
        stopping: false,
        orphaned: false,
    }),
    prepare: (_atoms, request) => loadHelpTopics(request.t),
    onPrepareError: (_atoms, _active, cause) => {
        const primaryFailure = safeFailureContext(cause);
        void logFailureSafely(
            `Assistant help topics failed to load: ${primaryFailure.message}`,
            { operation: "assistant-topics-load", primaryFailure },
            "assistant-topics-load",
        );
        return {
            id: crypto.randomUUID(),
            role: "assistant",
            segments: [],
            state: "failed",
            localError: "topicsLoadFailed",
        };
    },
    invokeCommand: (atoms, { turnId, ticket, request, prepared }) => {
        const input: AssistantTurnInput = {
            connection: request.connection,
            model: request.model,
            effort: request.effort ?? undefined,
            history: assistantHistory(atoms.get(assistantConversationAtom)),
            message: request.question,
            ...(request.pictures?.length ? { pictures: request.pictures } : {}),
            context: request.context,
            topics: prepared,
            settings: request.settings,
            targets: request.targets,
        };
        return tauri.assistantTurn(turnId, ticket, input) as Promise<TerminalUpdate>;
    },
    // Assistant turns finish on whichever comes first: terminal event or command answer.
    endOnTerminalEvent: true,
    isTerminalUpdate,
    applyRunningEvent: (turn, update) => {
        switch (update.type) {
            case "text":
                return { ...turn, text: turn.text + update.delta, readingTopics: null };
            case "reset":
                return { ...turn, text: "" };
            case "readingTopics":
                return { ...turn, readingTopics: update.topics };
        }
    },
    answerOf,
    cancelledUpdate: (text) => ({ type: "cancelled", text }),
    busyUpdate: () => failed("busy"),
    onCommandReject: ({ cause }) => failed(coachErrorCode(cause)),
});

/**
 * Starts one Assistant turn for this window. Returns immediately if a turn is already running.
 * Loads help topics lazily, reserves a window-owned native read ticket, and cancels it on stop,
 * "New conversation", or command rejection.
 */
export async function sendAssistantMessage(
    atoms: Atoms,
    request: AssistantSendRequest,
): Promise<void> {
    return controller.send(atoms, request);
}

/** Routes one Assistant turn event. Events for unknown or retired turn ids are dropped. */
export function applyAssistantTurnEvent(atoms: Atoms, event: AssistantTurnEvent) {
    controller.applyEvent(atoms, event.turn, event.update);
}

/** Asks the running Assistant turn to stop. Its terminal update delivers any text streamed so far. */
export function stopAssistantTurn(atoms: Atoms) {
    controller.stop(atoms);
}

/** Starts a fresh conversation. Any running turn is stopped and its late answer is discarded. */
export function startNewAssistantConversation(atoms: Atoms) {
    controller.startNewConversation(atoms);
}

/** Test seam: whether an Assistant turn is currently active. */
export function activeAssistantTurnCount(): number {
    return controller.activeTurnCount();
}

/** Test seam: clears any in-flight turn reference between unit tests. */
export function resetAssistantTurnForTests(): void {
    controller.resetForTests();
}
